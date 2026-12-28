#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyyaml>=6"]
# ///
"""
How well do coding agents change this repository? Takes a feature out of the code, asks an agent to build it, and runs
the feature's own tests on what it did, for one or several versions of the code.

  uv run scripts/agent_eval/replay.py check                       # do the cases still work on HEAD? No agent
  uv run scripts/agent_eval/replay.py run --ref origin/master --ref HEAD --repeat 3 --out /tmp/replay
  uv run scripts/agent_eval/replay.py run --case group-page
  uv run scripts/agent_eval/replay.py report /tmp/replay          # the tables again

cases/<id>.yaml has the request and the tests, cases/<id>.diff takes the feature out of the version, with a 3-way merge:
that's how a refactor made after the feature is measured. When it conflicts (`check` says so), make the patch again:
take the feature out by hand, and save `git diff --binary <version>`. `patches` in the case's file gives versions that have
some file another patch, to compare them with those before.

Agents work in a copy of the version without its history, with the tools and commands of ALLOWED. They cost much more
than run.py's: several minutes and dollars each. The copies share this checkout's webapp/node_modules (`npm ci`).
Cases with integration tests, or tests of SQL, use the development server's PostgreSQL and Redis:
`uv run scripts/dev.py up --no-web --no-worker` before.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import yaml

from run import HERE, ROOT, agent_env, difference, git, is_outside, read_events

CASES = HERE / "cases"
# What `grades` found: it only depends on the version and the case
CACHE = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "qaboard-agent-eval"
TIMEOUT = 2400  # seconds, per agent
DATABASE = "QABOARD_TEST_DATABASE_URL"
# Enough to read, change and test. Not git's network commands, nor gh or curl: the feature is on the repository's page
COMMANDS = ["cd", "ls", "cat", "head", "tail", "sed", "grep", "rg", "find", "wc", "sort", "uniq", "diff", "mkdir", "cp", "mv", "rm", "export", "env", "echo", "true",
            "git status", "git diff", "git log", "git show", "git stash", "git checkout", "git restore", "git add", "git mv", "git rm",
            "uv run", "python", "python3", ".venv/bin/python", ".venv/bin/ruff", ".venv/bin/ty", ".venv/bin/green", ".venv/bin/qa", "npx vitest", "npx tsc", "npx oxlint", "npx playwright", "npm run", "npm test", "node"]
RUNS_TESTS = re.compile(r"\b(vitest|pytest|green|unittest|npm (run )?test)\b")
ALLOWED = ["Read", "Grep", "Glob", "Edit", "Write", *(f"Bash({command}:*)" for command in COMMANDS)]
PROMPT = """{ask}

Do the whole change, like for a pull request ready to merge in this repository, but don't commit it. Python's environments
(.venv, backend/.venv) and webapp/node_modules are installed. The machine is shared: run the tests of what you change, not
whole suites.

Bash works, for these commands: {commands}. Another command is refused, also inside a longer line (`$(...)`, `for`, `timeout`,
`VARIABLE=x command`: use `env VARIABLE=x command`). A refusal is about that line only: run simple commands, one at a time,
from this folder, and do run the tests before you finish.{database}"""
DATABASE_PROMPT = f" The backend's integration tests can run: {DATABASE} is set, run them with `env BACKEND_TEST_MODE=no-mock`."
TESTS = re.compile(r"(^|/)(tests|__tests__|integration_tests|e2e)/")


class CaseError(Exception):
  pass


def load_cases(only=None) -> list[dict]:
  cases = [yaml.safe_load(path.read_text()) for path in sorted(CASES.glob("*.yaml"))]
  for case in cases:
    case["tests"] = {suite: files for suite, files in case["tests"].items() if files}
  if unknown := set(only or []) - {c["id"] for c in cases}:
    sys.exit(f"Unknown cases: {', '.join(sorted(unknown))}")
  return [c for c in cases if not only or c["id"] in only]


def patch_of(ref: str, case: dict) -> Path:
  """The patch that takes the feature out: another one for the versions that have a file (`patches: {file: name.diff}`)"""
  for file, name in (case.get("patches") or {}).items():
    if subprocess.run(["git", "cat-file", "-e", f"{ref}:{file}"], cwd=ROOT, capture_output=True).returncode == 0:
      return CASES / name
  return CASES / f"{case['id']}.diff"


def patched_files(ref: str, case: dict) -> list[str]:
  return re.findall(r"^diff --git a/(\S+) b/", patch_of(ref, case).read_text(errors="replace"), re.M)


def tree_without(ref: str, case: dict) -> str:
  """The version's files (a git tree) without the feature"""
  with tempfile.TemporaryDirectory() as tmp:
    env = {**os.environ, "GIT_INDEX_FILE": f"{tmp}/index"}
    subprocess.run(["git", "read-tree", ref], cwd=ROOT, env=env, check=True)
    applied = subprocess.run(["git", "apply", "--cached", "--3way", str(patch_of(ref, case))], cwd=ROOT, env=env, capture_output=True, text=True)
    if applied.returncode:
      conflicts = re.findall(r"^U (\S+)|error: (.*)", applied.stderr, re.M)
      raise CaseError(f"its patch conflicts with {ref}: {', '.join(sorted({a or b for a, b in conflicts}))}")
    return subprocess.run(["git", "write-tree"], cwd=ROOT, env=env, check=True, capture_output=True, text=True).stdout.strip()


def extract(tree: str, folder: Path, paths=()) -> None:
  folder.mkdir(parents=True, exist_ok=True)
  archive = subprocess.Popen(["git", "archive", tree, *paths], cwd=ROOT, stdout=subprocess.PIPE)
  subprocess.run(["tar", "-x", "-C", str(folder)], stdin=archive.stdout, check=True)
  if archive.wait():
    raise CaseError(f"could not read {tree}")


def prepare(tree: str, case: dict, folder: Path) -> Path:
  """A copy of the files with its own environments, and one commit for `git diff`"""
  extract(tree, folder)
  shutil.rmtree(folder / HERE.relative_to(ROOT), ignore_errors=True)
  (folder / "tests" / "test_agent_eval.py").unlink(missing_ok=True)
  suites = case["tests"]
  steps = [["uv", "sync", "-q", "--extra", "dev"]] if "python" in suites or "backend" in suites or "integration" in suites else []
  for command in steps:
    subprocess.run(command, cwd=folder, check=True, capture_output=True)
  if "backend" in suites or "integration" in suites:
    subprocess.run(["uv", "sync", "-q"], cwd=folder / "backend", check=True, capture_output=True)
  if (modules := ROOT / "webapp" / "node_modules").is_dir():
    # hard links: 1 GB, in a second
    subprocess.run(["cp", "-al", str(modules), str(folder / "webapp" / "node_modules")], check=True)
    for cache in (".vite", ".vite-temp", ".cache"):
      shutil.rmtree(folder / "webapp" / "node_modules" / cache, ignore_errors=True)
  elif "webapp" in suites:
    raise CaseError("webapp/node_modules is missing: run `npm ci` in webapp/")
  for args in (["init", "-q"], ["add", "-A"], ["-c", "user.name=eval", "-c", "user.email=eval@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", "The code"]):
    git(*args, cwd=folder)
  return folder


def passing(folder: Path, case: dict) -> set[str]:
  """The tests of the case that pass in this folder"""
  passed: set[str] = set()
  # backend/.venv has a copy of qaboard, as it was. Some tests run `qa` from the shell
  env = {**agent_env(), "PYTHONPATH": str(folder), "PATH": f"{folder / '.venv' / 'bin'}:{os.environ['PATH']}"}
  for suite, files in case["tests"].items():
    report = folder / f".eval-{suite}.xml"
    where = folder / ("webapp" if suite == "webapp" else "" if suite == "python" else "backend")
    # "file::test" for some tests of a slow file
    files = [f for f in files if (where / f.split("::")[0]).exists()]
    if not files:
      continue
    pytest = ["-m", "pytest", "-q", "-p", "no:cacheprovider", f"--junitxml={report}", *files]
    command = {
      "python": ["uv", "run", "--no-sync", "--with", "pytest", "python", *pytest],
      "backend": [".venv/bin/python", *pytest], "integration": [".venv/bin/python", *pytest],
      "webapp": ["npx", "vitest", "run", "--reporter=junit", f"--outputFile={report}", *files],
    }[suite]
    subprocess.run(command, cwd=where, env={**env, **({"BACKEND_TEST_MODE": "no-mock"} if suite == "integration" else {})}, capture_output=True, timeout=900)
    if report.exists():
      for test in ET.parse(report).iter("testcase"):
        if not any(test.find(kind) is not None for kind in ("failure", "error", "skipped")):
          passed.add(f"{test.get('classname')}::{test.get('name')}")
      report.unlink()
  return passed


def with_its_tests(ref: str, case: dict, folder: Path) -> Path:
  """Puts the version's tests of the feature back"""
  known = set(git("ls-tree", "-r", "--name-only", ref).splitlines())
  extract(ref, folder, [f for f in patched_files(ref, case) if TESTS.search(f) and f in known])
  return folder


def grades(ref: str, case: dict, tmp: Path) -> dict:
  """What a complete change makes pass, and what must still pass"""
  if ("integration" in case["tests"] or "backend" in case["tests"]) and not os.environ.get(DATABASE):
    raise CaseError("its tests need a database: `uv run scripts/dev.py up --no-web --no-worker`")
  tree = tree_without(ref, case)
  key = hashlib.sha256(json.dumps([ref, tree, case["tests"], case.get("skip")]).encode()).hexdigest()[:16]
  if (cached := CACHE / f"{case['id']}-{key}.json").exists():
    found = json.loads(cached.read_text())
    return {"tree": tree, "graded": set(found["graded"]), "kept": set(found["kept"])}
  before = passing(with_its_tests(ref, case, prepare(tree, case, tmp / "before")), case)
  after = passing(prepare(ref, case, tmp / "after"), case)
  shutil.rmtree(tmp)
  skipped = [re.compile(pattern) for pattern in case.get("skip") or []]
  if unused := [pattern.pattern for pattern in skipped if not any(pattern.search(test) for test in after - before)]:
    raise CaseError(f"`skip` has patterns that match no test: {unused}")
  graded = {test for test in after - before if not any(pattern.search(test) for pattern in skipped)}
  if not graded:
    raise CaseError(f"no test tells the feature is there in {ref}")
  CACHE.mkdir(parents=True, exist_ok=True)
  cached.write_text(json.dumps({"graded": sorted(graded), "kept": sorted(after & before)}))
  return {"tree": tree, "graded": graded, "kept": after & before}


def replay(ref: str, case: dict, grade: dict, folder: Path, logs: Path, model: str | None, effort: str | None) -> dict:
  prepare(grade["tree"], case, folder)
  command = [
    "claude", "-p", PROMPT.format(ask=case["ask"].strip(), commands=", ".join(COMMANDS), database=DATABASE_PROMPT if "integration" in case["tests"] else ""),
    "--output-format", "stream-json", "--verbose", "--permission-mode", "dontAsk", "--allowedTools", ",".join(ALLOWED),
    "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence",
    *(["--model", model] if model else []), *(["--effort", effort] if effort else []),
  ]
  error = None
  with logs.with_suffix(".jsonl").open("w") as events:
    try:
      subprocess.run(command, cwd=folder, env=agent_env(), stdin=subprocess.DEVNULL, stdout=events, stderr=subprocess.STDOUT, timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
      error = f"not finished in {TIMEOUT} s"
  text = logs.with_suffix(".jsonl").read_text()
  found = read_events(text.splitlines(), answers=False)
  commands = found.pop("commands")
  outside = [f for f in found["files"] + found.pop("searched") if is_outside(f, folder)]
  if outside or f'{ROOT}/' in text:
    error = f"it looked out of its copy of the code: {outside[:3] or ROOT}"
  git("add", "-A", "--intent-to-add", cwd=folder)
  changed = git("diff", "--name-only", cwd=folder).splitlines()
  # not git(): it strips the last lines, that patches need
  logs.with_suffix(".diff").write_bytes(subprocess.run(["git", "diff", "--binary"], cwd=folder, check=True, capture_output=True).stdout)
  expected = grade["graded"] | grade["kept"]
  passed = passing(with_its_tests(ref, case, folder), case)
  if expected - passed:
    # once more: tests with timeouts fail on a busy machine
    passed |= passing(folder, case)
  shutil.rmtree(folder)
  # the release notes of any month
  notes = "website/release-notes/"
  places_missed = sorted(place for place in case["places"] if place not in changed and not (place.startswith(notes) and any(f.startswith(notes) for f in changed)))
  found["files"] = [f.removeprefix(f"{folder}/") for f in found["files"]]
  return {
    **found, "error": error or found["error"], "test_runs": sum(bool(RUNS_TESTS.search(command)) for command in commands),
    "solved": not expected - passed,
    "tests": len(grade["graded"] & passed) / len(grade["graded"]),
    "failed": sorted(grade["graded"] - passed), "broken": sorted(grade["kept"] - passed),
    "places": 1 - len(places_missed) / len(case["places"]), "places_missed": places_missed, "changed": changed,
  }


COLUMNS = [("solved", lambda r: float(r["solved"]), "{:.0%}"), ("tests passed", lambda r: r["tests"], "{:.0%}"), ("places changed", lambda r: r["places"], "{:.0%}"),
           ("tool calls", lambda r: r["calls"], "{:.0f}"), ("files opened", lambda r: r["files_opened"], "{:.0f}"),
           ("read (k chars)", lambda r: r["characters_read"] / 1000, "{:.0f}"), ("minutes", lambda r: r["seconds"] / 60, "{:.1f}"), ("$", lambda r: r["cost_usd"], "{:.2f}")]


def report(out: Path) -> str:
  results = [json.loads(line) for line in (out / "results.jsonl").read_text().splitlines()]
  refs = list(dict.fromkeys(r["ref"] for r in sorted(results, key=lambda r: r["version"])))
  done = [r for r in results if not r["error"]]
  header = ["| | version | agents | " + " | ".join(name for name, _, _ in COLUMNS) + " |", "|---" * (len(COLUMNS) + 3) + "|"]

  def row(name, ref, rows):
    return f"| {name} | {ref} | {len(rows)} | " + " | ".join(show.format(statistics.mean(map(value, rows))) if rows else "" for _, value, show in COLUMNS) + " |"
  lines = [*header, *(row("All cases", ref, [r for r in done if r["ref"] == ref]) for ref in refs)]
  lines += [f"| Difference (95% interval) | {ref} | | " + " | ".join(difference(done, value, ref, refs[0]) for _, value, _ in COLUMNS) + " |" for ref in refs[1:]]
  lines += ["", *header, *(row(case, ref, [r for r in done if r["ref"] == ref and r["task"] == case]) for case in sorted({r["task"] for r in results}) for ref in refs)]
  lines += ["", "What they missed:"]
  for case in sorted({r["task"] for r in done}):
    for ref in refs:
      rows = [r for r in done if r["ref"] == ref and r["task"] == case]
      for what in ("places_missed", "failed", "broken"):
        times: dict = {}
        for r in rows:
          for name in r[what]:
            times[name] = times.get(name, 0) + 1
        if times:
          shown = [f"`{name}` {n}/{len(rows)}" for name, n in sorted(times.items(), key=lambda item: -item[1])]
          lines.append(f"- {case}, {ref}, {what.replace('_', ' ')}: {', '.join(shown[:12])}{f' and {len(shown) - 12} more' if len(shown) > 12 else ''}")
  # agents that can't work like usual: the numbers above are then about that
  lines += ["", f"Agents that never tried to run a test: {sum(not r.get('test_runs') for r in results)} of {len(results)}. "
                f"Refused calls per agent: {statistics.mean(r.get('refused', 0) for r in results):.1f}."]
  if errors := [r for r in results if r["error"]]:
    lines += ["", f"{len(errors)} not counted above:", *(f"- {r['task']}, {r['ref']}: {r['error']}" for r in errors)]
  lines += ["", f"{len(results)} agents, ${sum(r['cost_usd'] for r in results):.2f}."]
  return "\n".join(lines)


def use_dev_server() -> None:
  """The development server's database and Redis, unless they're given. Not the rest of `dev.py env`: its NO_PROXY can cut the agents off"""
  if not os.environ.get(DATABASE):
    exports = subprocess.run(["uv", "run", str(ROOT / "scripts" / "dev.py"), "env"], capture_output=True, text=True).stdout
    os.environ.update({name: value for name, value in re.findall(r"\b(QABOARD_TEST_DATABASE_URL|REDIS_HOST|REDIS_PORT)=(\S+)", exports)})


def main():
  parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  commands = parser.add_subparsers(dest="command", required=True)
  for name in ("check", "run"):
    p = commands.add_parser(name)
    p.add_argument("--ref", action="append", help="a version of the code (git), HEAD by default. Several: compared, the first is the base")
    p.add_argument("--case", action="append", help="only this case (its id). Several times: those")
    p.add_argument("--jobs", type=int, default=3, help="at once: they run tests (default: %(default)s)")
  p.add_argument("--repeat", type=int, default=3, help="agents per case and version (default: %(default)s)")
  p.add_argument("--model")
  p.add_argument("--effort")
  p.add_argument("--out", type=Path, help="where to save the results, and each agent's events and changes")
  p = commands.add_parser("report")
  p.add_argument("out", type=Path)
  args = parser.parse_args()
  if args.command == "report":
    return print(report(args.out))

  use_dev_server()
  cases, refs = load_cases(args.case), args.ref or ["HEAD"]
  commits = {ref: git("rev-parse", "--verify", f"{ref}^{{commit}}") for ref in refs}
  with tempfile.TemporaryDirectory(prefix="agent-replay-") as tmp, ThreadPoolExecutor(args.jobs) as pool:
    known, refused = {}, set()
    for (case, ref), future in {(case["id"], ref): pool.submit(grades, commits[ref], case, Path(tmp) / f"check-{case['id']}-{i}") for case in cases for i, ref in enumerate(refs)}.items():
      try:
        known[case, ref] = future.result()
        print(f"{case} {ref}: {len(known[case, ref]['graded'])} tests tell whether it's there, {len(known[case, ref]['kept'])} must still pass", flush=True)
      except CaseError as e:
        refused.add(case)
        print(f"{case} {ref}: can't be used, {e}", flush=True)
    if args.command == "check":
      return sys.exit(1 if refused else 0)
    # compared on the same cases
    cases = [case for case in cases if case["id"] not in refused]
    out = args.out or Path(tempfile.mkdtemp(prefix="agent-replay-results-"))
    (out / "agents").mkdir(parents=True, exist_ok=True)
    todo = [(repeat, case, i, ref) for repeat in range(args.repeat) for case in cases for i, ref in enumerate(refs)]
    started = time.monotonic()
    with (out / "results.jsonl").open("w") as results:
      asked = {pool.submit(replay, commits[ref], case, known[case["id"], ref], Path(tmp) / f"{case['id']}-{i}-{repeat}" / "qaboard",
                           out / "agents" / f"{case['id']}-{i}-{repeat}", args.model, args.effort): (repeat, case["id"], i, ref) for repeat, case, i, ref in todo}
      for n, future in enumerate(as_completed(asked), 1):
        repeat, case, i, ref = asked[future]
        found = future.result()
        results.write(json.dumps({"task": case, "ref": ref, "version": i, "repeat": repeat, **found}) + "\n")
        results.flush()
        print(f"[{n}/{len(todo)}, {time.monotonic() - started:.0f}s] {case} {ref}: {found['error'] or ('solved' if found['solved'] else 'not solved')}, "
              f"tests {found['tests']:.0%}, places {found['places']:.0%}, ${found['cost_usd']:.2f}", flush=True)
  text = report(out)
  (out / "report.md").write_text(text + "\n")
  print(f"\n{text}\n\nSaved in {out}")


if __name__ == "__main__":
  main()
