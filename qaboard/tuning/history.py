"""
The evaluations of a search, saved as they start and end, in a file of JSON lines: running the same tuning again reads it and goes on.
It has what was tried and measured, not scores (objective.py): ranges, weights and limits can change in between.

  {"tests": {"id": "a1b2", "names": ["[\"images/a.jpg\", ...]", ...]}}    the tests, once: evaluations give their values in this order
  {"space": {"id": "c3d4", "parameters": [...]}}                          how parameters were searched (Space.describe)
  {"started": 3}
  {"evaluation": 3, "knobs": {"x": 0.2}, "why": "model", "space": "c3d4", "tests": "a1b2", "metrics": {"psnr": [31.2, null, ...]}, "crashed": [1]}

`knobs: null` is the baseline, when we don't know the current values. Only one `qa optimize` writes it at a time.
"""
from __future__ import annotations

import hashlib
import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .objective import Measures


FILENAME = 'tuning-history.jsonl'


@dataclass
class Evaluation:
  number: int                          # 1-based: the iteration's label
  knobs: dict[str, Any] | None
  why: str                             # baseline, explore, model
  measures: Measures | None = None     # None: its batch gave nothing
  space: str = ''                      # which search space it was tried in
  baseline: bool = False


def _id(value: Any) -> str:
  return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()[:8]


def _short(value: Any) -> Any:
  """6 digits are plenty to compare runs, and agents send the file to QA-Board"""
  return None if value is None else float(f"{float(value):.6g}")


class History:
  def __init__(self, path: Path | None = None):
    self.path = path
    self.evaluations: list[Evaluation] = []
    self.spaces: dict[str, list[dict]] = {}
    self.last_started = 0
    self._tests: dict[str, list[str]] = {}
    if path is not None and path.exists():
      self._read(path)

  @property
  def empty(self) -> bool:
    return not self.evaluations and not self.last_started

  def next_number(self) -> int:
    """Never one that was used, even by an evaluation that was interrupted: its runs are still in its batch"""
    return max([self.last_started, *(e.number for e in self.evaluations)]) + 1

  def _read(self, path: Path):
    for index, line in enumerate(path.read_text(encoding='utf-8').splitlines()):
      if not line.strip():
        continue
      try:
        entry = json.loads(line)
        self._read_entry(entry)
      except (ValueError, KeyError, TypeError, AttributeError, IndexError):
        # the last line of a search that was killed as it wrote
        if index > 0:
          continue
        raise ValueError(f"{path} isn't the history of an automated tuning this version of qa can read. Remove it, or give another --checkpoint, to start over.") from None

  def _read_entry(self, entry: dict[str, Any]):
    if 'tests' in entry and isinstance(entry['tests'], dict):
      self._tests[entry['tests']['id']] = entry['tests']['names']
    elif 'space' in entry and isinstance(entry['space'], dict):
      self.spaces[entry['space']['id']] = entry['space']['parameters']
    elif 'started' in entry:
      self.last_started = max(self.last_started, int(entry['started']))
    else:
      names = self._tests.get(entry.get('tests'), [])
      measures = None
      if entry.get('metrics') is not None:
        crashed = set(entry.get('crashed') or [])
        measures = Measures({
          name: None if i in crashed else {m: values[i] for m, values in entry['metrics'].items() if values[i] is not None}
          for i, name in enumerate(names)
        })
      number = int(entry['evaluation'])
      # two searches wrote the same history, from two terminals: QA-Board has the last one's results too
      self.evaluations = [e for e in self.evaluations if e.number != number]
      self.evaluations.append(Evaluation(
        number=number, knobs=entry['knobs'], why=entry.get('why', 'explore'), measures=measures,
        space=entry.get('space', ''), baseline=bool(entry.get('baseline')),
      ))

  def _write(self, *entries: dict[str, Any]):
    if self.path is None:
      return
    # a line cut short by a crash must not swallow the next one
    with self.path.open('ab+') as last:
      size = last.seek(0, os.SEEK_END)
      cut = size > 0 and (last.seek(size - 1), last.read(1))[1] != b'\n'
    with self.path.open('a', encoding='utf-8') as f:
      f.write(('\n' if cut else '') + ''.join(json.dumps(e, separators=(',', ':'), allow_nan=False) + '\n' for e in entries))
      f.flush()
      os.fsync(f.fileno())

  def use_space(self, parameters: list[dict]) -> str:
    """Says how the next evaluations search. Returns its id."""
    parameters = json.loads(json.dumps(parameters))
    space = _id(parameters)
    if space not in self.spaces:
      self.spaces[space] = parameters
      self._write({"space": {"id": space, "parameters": parameters}})
    return space

  def start(self, number: int):
    self.last_started = max(self.last_started, number)
    self._write({"started": number})

  def end(self, evaluation: Evaluation):
    self.evaluations.append(evaluation)
    entry: dict[str, Any] = {"evaluation": evaluation.number, "knobs": evaluation.knobs, "why": evaluation.why, "space": evaluation.space}
    if evaluation.baseline:
      entry["baseline"] = True
    entries = []
    if evaluation.measures is not None:
      names = sorted(evaluation.measures.tests)
      tests = _id(names)
      if tests not in self._tests:
        self._tests[tests] = names
        entries.append({"tests": {"id": tests, "names": names}})
      results = [evaluation.measures.tests[name] for name in names]
      metrics = dict.fromkeys(m for r in results if r for m in r)
      entry.update({
        "tests": tests,
        "metrics": {m: [_short((r or {}).get(m)) for r in results] for m in metrics},
        "crashed": [i for i, r in enumerate(results) if r is None],
      })
    self._write(*entries, entry)
