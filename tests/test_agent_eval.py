"""scripts/agent_eval/run.py: what agents answered and read, and its answers still name what's in the code. No agent runs."""
import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("agent_eval", ROOT / "scripts" / "agent_eval" / "run.py")
assert spec and spec.loader
agent_eval = importlib.util.module_from_spec(spec)
spec.loader.exec_module(agent_eval)


def said(*content):
  return json.dumps({"type": "assistant", "message": {"content": list(content)}})


class TestAgentEval(unittest.TestCase):
  def test_answers_are_in_the_code(self):
    """You renamed something? Change tasks.yaml too: `old|new` to compare the versions before and after"""
    tasks = agent_eval.load_tasks()
    self.assertEqual(len({t["id"] for t in tasks}), len(tasks))
    self.assertEqual(agent_eval.missing_names(tasks, ROOT), [])

  def test_score(self):
    task = {"expect": ["normalize_output", r"\bparams\b"]}
    self.assertEqual(agent_eval.score(task, {"names": ["normalize_output"], "explanation": "extra_params"}), (0.5, [r"\bparams\b"]))
    self.assertEqual(agent_eval.score(task, {"names": ["normalize_output"], "explanation": "it sets params"}), (1, []))
    self.assertEqual(agent_eval.score(task, None)[0], 0)

  def test_what_an_agent_did(self):
    read = {"type": "tool_use", "name": "Read", "input": {"file_path": "/v/a.py"}}
    found = agent_eval.read_events([
      "not json",
      said(read, {"type": "tool_use", "name": "Grep", "input": {"pattern": "x"}}),
      json.dumps({"type": "user", "message": {"content": [{"type": "tool_result", "content": "12345"}, {"type": "tool_result", "content": [{"type": "text", "text": "678"}]}]}}),
      said(read, {"type": "tool_use", "name": "StructuredOutput", "input": {}}),
      json.dumps({"type": "result", "subtype": "success", "structured_output": {"names": []}, "duration_ms": 2000, "total_cost_usd": 0.5,
                  "usage": {"input_tokens": 1, "cache_read_input_tokens": 10, "output_tokens": 3}}),
    ])
    self.assertIsNone(found["error"])
    self.assertEqual((found["calls"], found["files_opened"], found["characters_read"]), (3, 1, 8))
    self.assertEqual((found["input_tokens"], found["output_tokens"], found["seconds"]), (11, 3, 2))

  def test_reading_elsewhere(self):
    version = ROOT / "webapp"
    for path in ("src", str(version / "src" / "hooks.js"), "src/**/*.js", "/no/such/folder", "/root/.claude/projects/x/tool-results/toolu_1.txt"):
      self.assertFalse(agent_eval.is_outside(path, version), path)
    for path in (str(ROOT / "scripts" / "agent_eval" / "tasks.yaml"), str(ROOT), "../scripts", f"{ROOT}/**/*.yaml"):
      self.assertTrue(agent_eval.is_outside(path, version), path)

  def test_difference(self):
    def results(ref, *calls):
      return [{"task": "t", "ref": ref, "calls": n} for n in calls]
    calls = lambda r: r["calls"]  # noqa: E731
    self.assertEqual(agent_eval.difference(results("old", 10, 10) + results("new", 5, 5), calls, "new", "old"), "-50% (-50% to -50%)")
    self.assertEqual(agent_eval.difference(results("old", 10) + results("new", 5), calls, "new", "old"), "", "one answer each says nothing of the noise")

  def test_an_agent_that_changes_code_needs_no_answer(self):
    done = json.dumps({"type": "result", "subtype": "success"})
    self.assertIsNone(agent_eval.read_events([done], answers=False)["error"])

  def test_the_cases_to_replay(self):
    """Their patches apply to the code they were made from: `replay.py check` says whether they still do, CI has no history for it"""
    folder = ROOT / "scripts" / "agent_eval" / "cases"
    cases = [agent_eval.yaml.safe_load(file.read_text()) for file in folder.glob("*.yaml")]
    self.assertGreaterEqual(len(cases), 10)
    for case in cases:
      with self.subTest(case["id"]):
        patches = [f"{case['id']}.diff", *(case.get("patches") or {}).values()]
        for patch in patches:
          self.assertIn("diff --git ", (folder / patch).read_text())
        self.assertTrue(case["ask"] and case["places"] and any(case["tests"].values()))

  def test_refused_commands_and_wake_ups(self):
    refused = {"type": "tool_result", "is_error": True, "content": "Permission to use Bash has been denied"}
    done = [json.dumps({"type": "result", "subtype": "success", "duration_ms": ms, "total_cost_usd": cost}) for ms, cost in ((2000, 0.5), (1000, 0.6))]
    found = agent_eval.read_events([
      said({"type": "tool_use", "name": "Bash", "input": {"command": "uv run pytest"}}),
      json.dumps({"type": "user", "message": {"content": [refused, {"type": "tool_result", "is_error": True, "content": "exit 1"}]}}), *done], answers=False)
    self.assertEqual((found["commands"], found["refused"], found["seconds"], found["cost_usd"]), (["uv run pytest"], 1, 3, 0.6))

  def test_without_an_answer(self):
    self.assertEqual(agent_eval.read_events([])["error"], "no result")
    self.assertEqual(agent_eval.read_events([json.dumps({"type": "result", "subtype": "error_max_turns", "is_error": True})])["error"], "error_max_turns")


if __name__ == "__main__":
  unittest.main()
