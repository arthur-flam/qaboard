"""
The search loop: what runs next, how many at once, when to stop, and who is the best. It knows nothing of QA-Board: `qa optimize`
(qaboard/optimize.py) gives it `evaluate`, that runs a batch, and `on_evaluation`, that reports it.

Evaluation 1 is the baseline: the batch as it is, without tuned parameters. What works there is what every evaluation is scored on:
- a test that fails in the baseline too says nothing of the parameters, it's left out;
- an evaluation that breaks a test that works is a failure, not a good score on the tests that are left.
Without a baseline (`baseline: false`, or it failed), the tests that fail in every evaluation are left out.
"""
from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any
from collections.abc import Callable

from .history import Evaluation, History
from .objective import Measures, Score, Scorer
from .space import Space


# A search whose first evaluations all fail has a broken setup, not bad luck
GIVE_UP_AFTER = 5

# `early_stopping: true`. The model expects the next evaluation to win less than this share of what was won so far, this many times in a row.
# On the problems of tests/scripts/bench_tuning.py it saves 16 to 18% of 50 evaluations, and loses a good result in 1 to 6% of searches.
CONVERGED_SHARE, CONVERGED_AFTER, CONVERGED_MIN = 0.01, 5, 15
# when nothing was won: a change of 0.05% of the metrics
CONVERGED_GAIN = 0.0005


class SearchError(Exception):
  """The search can't go on, in words for people"""


@dataclass
class Report:
  """A finished evaluation, for whoever follows the search"""
  evaluation: Evaluation
  params: dict[str, Any]
  score: Score | None
  failure: str | None      # why it has no score
  is_best: bool


def failure_text(problems: dict[str, str], n_tests: int) -> str:
  """"crashed on 2 of 40 tests that work with other parameters" """
  kinds: dict[str, int] = {}
  for why in problems.values():
    kinds[why] = kinds.get(why, 0) + 1
  said = {'crashed': 'crashed', 'missing': 'never ran'}
  return ', '.join(f"{said.get(why, f'returned {why}')} on {n} of {n_tests} test{'s' if n_tests != 1 else ''}" for why, n in kinds.items())


def _knobs_meaning(parameter: dict[str, Any]) -> dict[str, Any] | None:
  """What gives a curve's knobs their meaning. Around a current value, how far they go doesn't: a wider range goes on"""
  curve = parameter.get('curve')
  ranges = ('around', 'knobs', 'min', 'max') if curve and curve['value'] is not None else ()
  return {k: v for k, v in curve.items() if k not in ranges} if curve else None


class Search:
  def __init__(self, space: Space, options: dict[str, Any], history: History, evaluate: Callable[[int, dict[str, Any] | None, dict[str, Any]], Measures | None],
               on_evaluation: Callable[[Report], None] | None = None, log: Callable[[str], None] = lambda message: None,
               baseline_params: dict[str, Any] | None = None):
    """`baseline_params`: what the baseline gets, nothing for code that has its own current values"""
    self.baseline_params = baseline_params or {}
    self.space, self.options, self.history = space, options, history
    self.evaluate, self.on_evaluation, self.log = evaluate, on_evaluation, log
    self.scorer: Scorer | None = None
    self.scores: dict[int, Score] = {}
    self.failures: dict[int, str] = {}
    self.expected_gain: float | None = None
    self._small_gains = 0
    self.space_id = ''
    self._lock = threading.Lock()
    self._stop: str | None = None      # why: "patience", "converged", "exhausted", "stopped", "error"
    self._pending: dict[int, dict[str, Any] | None] = {}
    self._since_improvement = 0
    self.rescore()
    self._unusable = self._count_unusable()

  # ---- scores

  @property
  def metrics(self) -> list[str]:
    return list(dict.fromkeys([*self.options['objective'], *self.options['constraints']]))

  def rescore(self):
    """Every evaluation's score. Again after each one: without a baseline, the reference and the tests that count can change"""
    self.scores, self.failures, self.scorer = {}, {}, None
    measured = [(e, e.measures) for e in self.history.evaluations if e.measures is not None]
    works = {e.number: {t for t in m.tests if not m.missing(self.metrics, [t])} for e, m in measured}
    baseline = next(((e, m) for e, m in measured if e.baseline and works[e.number]), None)
    tests = works[baseline[0].number] if baseline else set().union(*works.values())
    reference = baseline[1] if baseline else next((m for e, m in measured if tests and works[e.number] >= tests), None)
    if reference is not None and all(o['goal'] for o in self.options['objective'].values()):
      self.scorer = Scorer(self.options['objective'], self.options['constraints'], reference, tests)
    for e in self.history.evaluations:
      if e.measures is None:
        self.failures[e.number] = "its batch gave no results"
      elif problems := e.measures.missing(self.metrics, tests or e.measures.tests):
        self.failures[e.number] = failure_text(problems, len(tests or e.measures.tests))
      elif self.scorer:
        self.scores[e.number] = self.scorer.score(e.measures)
      else:
        self.failures[e.number] = "nothing to compare it with"

  @property
  def reference(self) -> Evaluation | None:
    """What scores are relative to"""
    baseline = next((e for e in self.history.evaluations if e.baseline and e.number in self.scores), None)
    return baseline or next((e for e in self.history.evaluations if e.number in self.scores), None)

  def best(self, among=None) -> Evaluation | None:
    """Within the limits if any is, else the closest to them. The first one when several are as good: the baseline wins ties."""
    scored = [e for e in self.history.evaluations if e.number in self.scores and (among is None or e.number in among)]
    return min(scored, key=lambda e: (self.scores[e.number].rank, e.number), default=None)

  def front(self) -> list[Evaluation]:
    """Pareto: the evaluations within the limits that no other beats on every metric"""
    scored = [(e, tuple(self.scores[e.number].losses.values())) for e in self.history.evaluations if e.number in self.scores and self.scores[e.number].feasible]
    return [e for e, losses in scored if not any(all(a <= b for a, b in zip(other, losses)) and other != losses for _, other in scored)]

  # ---- what the model learns from

  def _comparable(self, evaluation: Evaluation) -> bool:
    """A curve whose shape changed since has other knobs, or the same ones that mean something else"""
    if evaluation.knobs is None or evaluation.space == self.space_id:
      return True
    before = {p['name']: p for p in self.history.spaces.get(evaluation.space, [])}
    now = {p['name']: p for p in self.history.spaces.get(self.space_id, self.space.describe())}
    return all(_knobs_meaning(before[name]) == _knobs_meaning(p) for name, p in now.items() if name in before)

  def _count_unusable(self) -> int:
    return sum(1 for e in self.history.evaluations if not self._comparable(e))

  def observations(self) -> list[Any]:
    """The history as bayesian.py reads it"""
    from .bayesian import Evaluation as Observation
    known = {k.name for k in self.space.knobs}
    observed = []
    for e in self.history.evaluations:
      if not self._comparable(e):
        continue
      score = self.scores.get(e.number)
      knobs = self.space.baseline_knobs() if e.baseline else {k: v for k, v in (e.knobs or {}).items() if k in known}
      if score is None:
        # (a baseline that fails says nothing of the parameters: the code may need them. Nor does a batch that gave nothing)
        if not e.baseline and e.measures is not None:
          observed.append(Observation(knobs, None, []))
        continue
      losses = list(score.losses.values()) if self.options['pareto'] else [score.score]
      observed.append(Observation(knobs, losses, list(score._relative.values())))
    return observed

  def suggest(self, number: int) -> tuple[dict[str, Any] | None, str] | None:
    """(knobs, why) of the next evaluation, or None when there's nothing left to try"""
    # first, again when it was interrupted. Not when another thread runs it
    if self.options['baseline'] and not self.history.evaluations and None not in self._pending.values():
      return None, 'baseline'
    from .samplers import suggest
    suggestion = suggest(self.options['solver'], self.space.knobs, self.observations(), [k for k in self._pending.values() if k is not None])
    if suggestion is None:
      return None
    if suggestion.expected_gain is not None:
      self.expected_gain = suggestion.expected_gain
      best = self.best()
      won = max(0.0, -self.scores[best.number].score) if best else 0.0
      self._small_gains = self._small_gains + 1 if suggestion.expected_gain < max(CONVERGED_SHARE * won, CONVERGED_GAIN) else 0
    return suggestion.knobs, suggestion.why

  def stop(self, why: str):
    """No new evaluation: run() returns once those running end"""
    self._stop = self._stop or why

  def _params(self, knobs: dict[str, Any] | None) -> dict[str, Any]:
    return dict(self.baseline_params) if knobs is None else self.space.decode(knobs)

  # ---- the loop

  def run(self) -> str:
    """
    Runs evaluations until the budget is spent. Returns how it ended: "done", "stopped_early" (no better for a while), "exhausted"
    (every combination was tried), "stopped" (by stop()). The budget counts what the history has: running again continues.
    """
    self.space_id = self.history.use_space(self.space.describe())
    self._since_improvement = self._evaluations_since_improvement()
    unusable = self._count_unusable()
    if unusable:
      self.log(f"{unusable} past evaluation{'s' if unusable > 1 else ''} searched a curve through other knobs: their scores count, the model doesn't learn from them.")
    self._without_results = 0
    self._reported: set[int] = {e.number for e in self.history.evaluations}
    self._unreported: dict[int, Evaluation] = {}
    self._next_report = self.history.next_number()
    parallel = self.options['parallel_sampling']
    if parallel == 1:
      self._worker()
    else:
      with ThreadPoolExecutor(max_workers=parallel) as executor:
        futures = [executor.submit(self._worker) for _ in range(parallel)]
      errors = [e for f in futures if (e := f.exception()) is not None]
      if errors:
        raise errors[0]
    return {'patience': 'stopped_early', 'converged': 'stopped_early', 'exhausted': 'exhausted', 'stopped': 'stopped'}.get(self._stop or '', 'done')

  def _evaluations_since_improvement(self) -> int:
    scored = sorted(self.scores)
    if self.options['pareto']:
      return 0
    best = self.best()
    return sum(1 for n in scored if best and n > best.number)

  def _worker(self):
    while self._run_one():
      pass

  def _run_one(self) -> bool:
    with self._lock:
      if self._stop or len(self.history.evaluations) + len(self._pending) >= self.options['evaluations']:
        return False
      number = self.history.next_number()
      try:
        suggestion = self.suggest(number)
      except BaseException:
        self._stop = 'error'
        raise
      if suggestion is None:
        # (with evaluations still running, nothing is left to try either)
        self.log("Every combination of the search space was tried.")
        self._stop = 'exhausted'
        return False
      if self.options['early_stopping'] is True and self._small_gains >= CONVERGED_AFTER and len(self.scores) >= CONVERGED_MIN:
        self.log("Stopping early: more evaluations are unlikely to find much better.")
        self._stop = 'converged'
        return False
      knobs, why = suggestion
      self.history.start(number)
      self._pending[number] = knobs
    try:
      measures = self.evaluate(number, knobs, self._params(knobs))
    except BaseException:
      with self._lock:
        self._pending.pop(number, None)
        self._stop = 'error'  # the others finish what runs and stop
      raise
    with self._lock:
      self._pending.pop(number, None)
      evaluation = Evaluation(number, knobs, why, measures, self.space_id, baseline=why == 'baseline')
      self.history.end(evaluation)
      self.rescore()
      # In order: QA-Board's server cleans up the iterations up to the one reported, an earlier one may still run
      self._unreported[number] = evaluation
      while self._next_report in self._unreported:
        try:
          self._report(self._unreported.pop(self._next_report))
        except BaseException:
          self._stop = 'error'
          raise
        self._next_report += 1
    return True

  def _report(self, evaluation: Evaluation):
    number = evaluation.number
    previous, front = self.best(self._reported), {e.number for e in self.front() if e.number in self._reported}
    self._reported.add(number)
    best = self.best(self._reported)
    is_best = best is not None and best.number == number
    improved = is_best or self.options['pareto'] and any(e.number == number for e in self.front()) and number not in front
    if number in self.scores:
      self._since_improvement = 0 if improved or previous is None else self._since_improvement + 1
    patience = self.options['early_stopping']
    if patience is not None and patience is not True and self._since_improvement >= patience and not self._stop:
      self.log(f"Stopping early: {patience} evaluations in a row without improvement.")
      self._stop = 'patience'
    if self.on_evaluation:
      self.on_evaluation(Report(evaluation, self._params(evaluation.knobs), self.scores.get(number), self.failures.get(number), is_best))
    self._without_results = self._without_results + 1 if evaluation.measures is None else 0
    if self._without_results >= GIVE_UP_AFTER:
      # not the parameters' fault: the server refuses us, the disk is full...
      raise SearchError(f"{self._without_results} evaluations in a row gave no results. Stopping here rather than spend the budget: run it again to continue once it's fixed.")
    if not self.scores and len(self._reported) >= GIVE_UP_AFTER:
      raise SearchError(f"The first {len(self._reported)} evaluations all failed: the last one {self.failures.get(number, 'gave nothing')}. Stopping here rather than spend the budget.")
