#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyyaml>=6"]
# ///
"""
How easily do coding agents find their way in this repository? Asks agents the questions of tasks.yaml about one or
several versions of the code, and compares how right they are and how much they had to read.

  uv run scripts/agent_eval/run.py check                          # do the answers' names exist in the code? No agent
  uv run scripts/agent_eval/run.py run --ref origin/master --ref HEAD --repeat 3
  uv run scripts/agent_eval/run.py run --task web-run-fields --out /tmp/eval   # one task, on HEAD
  uv run scripts/agent_eval/run.py report /tmp/eval               # the tables again

Runs cost tokens (the report says how much). Compare versions within one run: agents change, so numbers from another day
don't compare. Agents already answer nearly everything right: what can improve is how much they read, and differences under
10% are mostly noise with --repeat 3. It asks where things are: replay.py tells how well agents change the code. Each agent is a headless `claude` in a checkout of the version without this folder, with only tools that
read: it can't change anything, nor see the answers.
"""
import argparse
import json
import os
import random
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import yaml

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
TOOLS = "Read,Grep,Glob"
TIMEOUT = 900  # seconds, per agent
SCHEMA = {
  "type": "object",
  "additionalProperties": False,
  "required": ["names", "files", "explanation"],
  "properties": {
    # limited: naming everything isn't knowing
    "names": {"type": "array", "items": {"type": "string"}, "maxItems": 10, "description": "Functions, components, fields, settings... that answer the question"},
    "files": {"type": "array", "items": {"type": "string"}, "maxItems": 10, "description": "Their files, from the root of the repository"},
    "explanation": {"type": "string", "maxLength": 1000, "description": "The answer, in a few sentences"},
  },
}
PROMPT = "{ask}\n\nDon't change anything. Read the code until you're sure, then answer: be exact, and only name what answers the question."


def git(*args, cwd=ROOT) -> str:
  return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


def load_tasks(only=None) -> list[dict]:
  tasks = yaml.safe_load((HERE / "tasks.yaml").read_text())
  if unknown := set(only or []) - {t["id"] for t in tasks}:
    sys.exit(f"Unknown tasks: {', '.join(sorted(unknown))}")
  return [t for t in tasks if not only or t["id"] in only]


def checkout(ref: str, folder: Path) -> Path:
  """The version's files without git nor this folder: no history to look in, no answers"""
  folder.mkdir(parents=True)
  archive = subprocess.Popen(["git", "archive", ref], cwd=ROOT, stdout=subprocess.PIPE)
  subprocess.run(["tar", "-x", "-C", str(folder)], stdin=archive.stdout, check=True)
  if archive.wait():
    sys.exit(f"Could not read the version {ref}")
  shutil.rmtree(folder / HERE.relative_to(ROOT), ignore_errors=True)
  return folder


def missing_names(tasks: list[dict], folder: Path) -> list[str]:
  """What the answers name that this version doesn't have, in its code or its files' names"""
  files = [p for top in ("qaboard", "backend", "webapp/src", "tests") for p in (folder / top).rglob("*") if p.suffix in (".py", ".js", ".jsx", ".ts", ".tsx", ".json")]
  code = "\n".join([str(p.relative_to(folder)) for p in files] + [p.read_text(errors="replace") for p in files])
  return [f"{task['id']}: {name}" for task in tasks for name in task["expect"] if not re.search(name, code)]


def score(task: dict, answer: dict | None) -> tuple[float, list[str]]:
  text = json.dumps(answer or {}, ensure_ascii=False)
  missed = [name for name in task["expect"] if not re.search(name, text)]
  return 1 - len(missed) / len(task["expect"]), missed


def size_of(content) -> int:
  return len(content) if isinstance(content, str) else sum(len(part.get("text", "")) for part in content or [] if isinstance(part, dict))


def read_events(lines, answers: bool = True) -> dict:
  """What an agent did, from its events (--output-format stream-json). `answers`: it had to give a structured answer"""
  files, searched, commands, calls, characters, refused, seconds, result = [], [], [], {}, 0, 0, 0, None
  for line in lines:
    try:
      event = json.loads(line)
    except ValueError:
      continue
    content = (event.get("message") or {}).get("content") if isinstance(event.get("message"), dict) else None
    for part in content if isinstance(content, list) else []:
      if part.get("type") == "tool_use" and part["name"] != "StructuredOutput":
        calls[part["name"]] = calls.get(part["name"], 0) + 1
        if part["name"] == "Read":
          files.append(part["input"].get("file_path", ""))
        elif part["name"] == "Bash":
          commands.append(part["input"].get("command", ""))
        elif part["name"] in ("Grep", "Glob"):
          searched += [str(part["input"][k]) for k in ("path", "pattern") if part["input"].get(k) and (k == "path" or part["name"] == "Glob")]
      elif part.get("type") == "tool_result":
        characters += size_of(part.get("content"))
        refused += bool(part.get("is_error")) and "Permission to use" in json.dumps(part.get("content"))
    if event.get("type") == "result":
      # several when what it left in the background woke it up: each has its own duration, and the cost so far
      result = event
      seconds += (event.get("duration_ms") or 0) / 1000
  usage = (result or {}).get("usage") or {}
  return {
    "answer": (result or {}).get("structured_output"),
    "error": None if result and not result.get("is_error") and (result.get("structured_output") or not answers) else (result or {}).get("subtype") or "no result",
    "calls": sum(calls.values()), "calls_by_tool": calls, "files_opened": len(set(files)), "files": sorted(set(files)), "searched": sorted(set(searched)),
    "commands": commands, "refused": refused,
    "characters_read": characters,
    "input_tokens": sum(usage.get(k) or 0 for k in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")),
    "output_tokens": usage.get("output_tokens") or 0,
    "cost_usd": (result or {}).get("total_cost_usd") or 0,
    "seconds": seconds,
  }


def is_outside(path: str, folder: Path) -> bool:
  """
  Whether an agent read or searched something out of its version. Not a path that doesn't exist (a typo), nor the long
  results of its own searches, that `claude` saves in files for it to read.
  """
  place = Path(os.path.normpath(folder / path.split("*")[0]))  # os.path.exists: False for what we may not look at
  return os.path.exists(place) and not place.is_relative_to(folder) and place.parent.name != "tool-results"


def agent_env() -> dict[str, str]:
  """
  Without the effort of the session that runs this (ask with --effort), access to the repository on GitHub, nor what makes
  `qa` and the tests behave differently: a server, a CI... But the database and Redis of the integration tests.
  """
  hidden = re.compile(r"CLAUDE_EFFORT|CLAUDE_(CODE_)?ADDITIONAL_DIRECTORIES.*|GH_TOKEN|GITHUB_.*|CI|QA_.*|BACKEND_TEST_MODE|QABOARD_(?!TEST_DATABASE_URL).*")
  return {k: v for k, v in os.environ.items() if not hidden.fullmatch(k)}


def ask(task: dict, folder: Path, events: Path, model: str | None, effort: str | None) -> dict:
  command = [
    "claude", "-p", PROMPT.format(ask=task["ask"].strip()), "--output-format", "stream-json", "--verbose",
    "--json-schema", json.dumps(SCHEMA), "--tools", TOOLS,
    # the repository's instructions (CLAUDE.md), not the person's own settings, memory and MCP servers
    "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence", "--permission-mode", "dontAsk",
    *(["--model", model] if model else []), *(["--effort", effort] if effort else []),
  ]
  try:
    done = subprocess.run(command, cwd=folder, env=agent_env(), stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=TIMEOUT)
  except subprocess.TimeoutExpired:
    return {**read_events([]), "error": f"no answer in {TIMEOUT} s"}
  events.write_text(done.stdout)
  found = read_events(done.stdout.splitlines())
  found.pop("commands")
  if found["error"] and done.stderr.strip():
    found["error"] += f": {done.stderr.strip()[-300:]}"
  # a right answer read elsewhere (another checkout, with tasks.yaml) would count for nothing
  outside = [f for f in found["files"] + found.pop("searched") if is_outside(f, folder)]
  found["files"] = [f.removeprefix(f"{folder}/") for f in found["files"]]
  if outside:
    found["error"] = f"it tried to read outside of the version: {outside[:3]}"
  return found


def difference(results: list[dict], value, ref: str, base: str) -> str:
  """
  How much more or less than with `base`, over the tasks both answered twice or more, and the 95% interval if the same agents
  were drawn again (bootstrap within each task). An interval with 0 in it: no difference shown.
  """
  values: dict = {}
  for r in results:
    values.setdefault(r["task"], {}).setdefault(r["ref"], []).append(value(r))
  pairs = [(v[ref], v[base]) for v in values.values() if len(v.get(ref, [])) > 1 and len(v.get(base, [])) > 1]
  if not pairs or not sum(statistics.mean(old) for _, old in pairs):
    return ""

  def change(draw):
    return sum(statistics.mean(draw(new)) for new, _ in pairs) / sum(statistics.mean(draw(old)) for _, old in pairs) - 1
  rng = random.Random(0)
  drawn = sorted(change(lambda v: rng.choices(v, k=len(v))) for _ in range(2000))
  return f"{change(lambda v: v):+.0%} ({drawn[50]:+.0%} to {drawn[1949]:+.0%})"


def report(out: Path) -> str:
  results = [json.loads(line) for line in (out / "results.jsonl").read_text().splitlines()]
  refs = list(dict.fromkeys(r["ref"] for r in sorted(results, key=lambda r: r["version"])))  # as asked: the first is the base
  tasks = list(dict.fromkeys(r["task"] for r in sorted(results, key=lambda r: (r["documented"], r["order"]))))
  answered = [r for r in results if not r["error"]]
  columns = [("right", lambda r: r["score"], lambda v: f"{v:.0%}"), ("tool calls", lambda r: r["calls"], lambda v: f"{v:.1f}"),
             ("files opened", lambda r: r["files_opened"], lambda v: f"{v:.1f}"), ("read (k chars)", lambda r: r["characters_read"] / 1000, lambda v: f"{v:.0f}"),
             ("seconds", lambda r: r["seconds"], lambda v: f"{v:.0f}")]
  lines = []

  def row(name, ref, rows):
    if not rows:
      return f"| {name} | {ref} | 0 |" + " |" * len(columns)
    return f"| {name} | {ref} | {len(rows)} | " + " | ".join(show(statistics.mean(map(value, rows))) for _, value, show in columns) + " |"
  header = ["| | version | answers | " + " | ".join(name for name, _, _ in columns) + " |", "|---" * (len(columns) + 3) + "|"]
  lines += [*header]
  for name, keep in (("All tasks", lambda r: True), ("Not in the docs", lambda r: not r["documented"]), ("In a CLAUDE.md", lambda r: r["documented"])):
    lines += [row(name, ref, [r for r in answered if r["ref"] == ref and keep(r)]) for ref in refs]
  lines += [f"| Difference (95% interval) | {ref} | | | " + " | ".join(difference(answered, value, ref, refs[0]) for _, value, _ in columns[1:]) + " |" for ref in refs[1:]]
  lines += ["", *header]
  lines += [row(task, ref, [r for r in answered if r["ref"] == ref and r["task"] == task]) for task in tasks for ref in refs]
  missed: dict = {}
  for r in answered:
    for name in r["missed"]:
      missed[(r["task"], name, r["ref"])] = missed.get((r["task"], name, r["ref"]), 0) + 1
  if missed:
    lines += ["", "Not named: " + ", ".join(f"`{name}` ({task}, {ref}: {n}x)" for (task, name, ref), n in sorted(missed.items()))]
  if failed := [r for r in results if r["error"]]:
    lines += ["", f"{len(failed)} without an answer, not counted above:", *(f"- {r['task']}, {r['ref']}: {r['error']}" for r in failed)]
  lines += ["", f"{len(results)} agents, ${sum(r['cost_usd'] for r in results):.2f}."]
  return "\n".join(lines)


def main():
  parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  commands = parser.add_subparsers(dest="command", required=True)
  for name in ("check", "run"):
    p = commands.add_parser(name)
    p.add_argument("--ref", action="append", help="a version of the code (git), HEAD by default. Several: compared")
    p.add_argument("--task", action="append", help="only this task (its id). Several times: those")
  p.add_argument("--repeat", type=int, default=3, help="agents per task and version: their answers vary (default: %(default)s)")
  p.add_argument("--jobs", type=int, default=4, help="agents at once (default: %(default)s)")
  p.add_argument("--model")
  p.add_argument("--effort")
  p.add_argument("--out", type=Path, help="where to save the results and what each agent did")
  p = commands.add_parser("report")
  p.add_argument("out", type=Path)
  args = parser.parse_args()
  if args.command == "report":
    return print(report(args.out))

  tasks, refs = load_tasks(args.task), args.ref or ["HEAD"]
  with tempfile.TemporaryDirectory(prefix="agent-eval-") as tmp:
    folders = {ref: checkout(git("rev-parse", "--verify", f"{ref}^{{commit}}"), Path(tmp) / f"v{i}" / "qaboard") for i, ref in enumerate(refs)}
    if missing := [f"{ref}: {name}" for ref in refs for name in missing_names(tasks, folders[ref])]:
      sys.exit("The answers name what isn't in the code. Update tasks.yaml:\n- " + "\n- ".join(missing))
    print(f"{len(tasks)} tasks, their answers are in the code of {', '.join(refs)}")
    if args.command == "check":
      return
    out = args.out or Path(tempfile.mkdtemp(prefix="agent-eval-results-"))
    (out / "events").mkdir(parents=True, exist_ok=True)
    # versions take turns: what slows agents down at some point slows both
    todo = [(repeat, order, task, i, ref) for repeat in range(args.repeat) for order, task in enumerate(tasks) for i, ref in enumerate(refs)]
    started = time.monotonic()
    with (out / "results.jsonl").open("w") as results, ThreadPoolExecutor(args.jobs) as pool:
      asked = {pool.submit(ask, task, folders[ref], out / "events" / f"{task['id']}.{i}.{repeat}.jsonl", args.model, args.effort): (repeat, order, task, ref)
               for repeat, order, task, i, ref in todo}
      for n, future in enumerate(as_completed(asked), 1):
        repeat, order, task, ref = asked[future]
        found = future.result()
        right, missed = score(task, found["answer"])
        results.write(json.dumps({"task": task["id"], "order": order, "documented": bool(task.get("documented")), "ref": ref, "version": refs.index(ref), "repeat": repeat,
                                  "score": right, "missed": missed, **found}) + "\n")
        results.flush()
        print(f"[{n}/{len(todo)}, {time.monotonic() - started:.0f}s] {task['id']} {ref}: {found['error'] or f'{right:.0%}'}, {found['calls']} calls", flush=True)
  text = report(out)
  (out / "report.md").write_text(text + "\n")
  print(f"\n{text}\n\nSaved in {out}")


if __name__ == "__main__":
  main()
