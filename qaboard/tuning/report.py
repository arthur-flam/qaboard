"""
What QA-Board is told of a search, as data: `qa optimize` (qaboard/optimize.py) and `qaboard.tune()` (qaboard/active_tuning.py) send the
same. What each field is: docs/design/auto-tuning.md, "What the web app gets". Nothing here talks to the server.
"""
from __future__ import annotations

import datetime
import json
import logging
from typing import Any

from .history import Evaluation
from .search import Report, Search

logger = logging.getLogger(__name__)


def now() -> str:
  return datetime.datetime.now(datetime.UTC).isoformat()


class Progress:
  """
  `goals`: {metric: max, min, target or None} when the objective doesn't say, as known now. `about`: what else describes the search
  (`optimization_config`). `preset_params`: what all the evaluations get besides the tuned parameters.
  """
  def __init__(self, search: Search, goals=lambda: {}, about: dict[str, Any] | None = None):
    self.search, self.space, self.options = search, search.space, search.options
    self.goals, self.about = goals, about or {}
    self._described: dict[str, Any] = {}

  def params_of(self, evaluation: Evaluation) -> dict[str, Any]:
    """The values its runs got. (its knobs may be from before the search space changed: then, what it still has)"""
    preset = self.options['preset_params']
    if evaluation.knobs is None:
      return {**preset, **self.search.baseline_params}
    return {**preset, **{p.name: p.decode(evaluation.knobs) for p in self.space.parameters if all(k.name in evaluation.knobs for k in p.knobs)}}

  def means(self, evaluation: Evaluation) -> dict[str, float]:
    """Each metric's mean over the tests that count, also of metrics that aren't in the objective: what else the parameters change"""
    if evaluation.measures is None:
      return {}
    tests = self.search.scorer.tests if self.search.scorer else evaluation.measures.succeeded
    values: dict[str, list[float]] = {}
    for test in tests:
      for metric, value in (evaluation.measures.tests.get(test) or {}).items():
        values.setdefault(metric, []).append(value)
    return {metric: sum(v) / len(v) for metric, v in values.items()}

  def best_metrics(self, evaluation: Evaluation) -> dict[str, float]:
    score = self.search.scores[evaluation.number]
    return {"objective": score.score, **self.means(evaluation), **score.metrics}

  def describe(self) -> dict[str, Any]:
    """`optimization_config`"""
    from .samplers import startup_trials
    options, scorer, goals = self.options, self.search.scorer, self.goals()
    drop_none = lambda settings: {k: v for k, v in settings.items() if v is not None}
    return {
      "search_space": self.space.describe(),
      # with which way is better for each metric: when the code declares it, after a run
      "objective": {m: {**drop_none(o), "goal": o['goal'] or goals.get(m)} for m, o in options['objective'].items()},
      "constraints": {m: drop_none(o) for m, o in options['constraints'].items()},
      "reference": scorer.reference if scorer else {},
      "pareto": options['pareto'],
      "noisy": bool(options.get('noisy')),
      "sampler": options['solver']['sampler'],
      # the first evaluations explore
      "n_startup_trials": startup_trials(options['solver'], self.space.knobs),
      "parallel_sampling": options['parallel_sampling'],
      "early_stopping": options['early_stopping'],
      "preset_params": options['preset_params'],
      "notes": self.space.notes,
      **self.about,
    }

  def noise(self) -> dict[str, Any] | None:
    """
    With `noisy: true`. `identical`: the same values always gave the same, so it isn't noisy. Of the best: `measured`, its score, `expected`, its
    change from the reference without the luck of either, and `evaluations`, those that ran its values.
    """
    search = self.search
    if not self.options.get('noisy'):
      return None
    best, reference = search.best(), search.reference
    if not search.noisy or self.options['pareto'] or best is None or reference is None:
      return {"identical": search.not_noisy}
    expected = search.believed[best.number][0][0] - search.believed[reference.number][0][0]
    same = next((group for group in search.repeats().values() if best in group), [best])
    return {"identical": False, "best": {"iteration": best.number, "measured": search.scores[best.number].score, "expected": expected, "evaluations": [e.number for e in same]}}

  def summary(self) -> dict[str, Any]:
    search = self.search
    data: dict[str, Any] = {"evaluations_completed": len(search.scores), "evaluations_failed": len(search.failures)}
    if self.options['pareto']:
      data["pareto_front"] = [{"iteration": e.number, "params": self.params_of(e), "losses": search.scores[e.number].losses} for e in search.front()]
    if noise := self.noise():
      data["optimization_noise"] = noise
    try:
      from .bayesian import explain
      learned = explain(self.space.knobs, search.observations())
    except Exception:
      # what it explains is a plus, never worth stopping a search
      logger.warning("could not explain the search", exc_info=True)
      learned = None
    if learned:
      data["importances"] = learned["importances"]
      data["optimization_model"] = {"effects": learned["effects"], "expected_gain": learned["expected_gain"]}
    return data

  # ---- the batch's data, when the search starts, after each evaluation, and when it ends

  def started(self) -> dict[str, Any]:
    search, self._described = self.search, self.describe()
    data: dict[str, Any] = {}
    if search.history.evaluations:
      # the objective may have changed since: their scores as they are now
      data["optimization_scores"] = {str(n): {"objective": s.score, "feasible": s.feasible, "violations": s.violations} for n, s in search.scores.items()}
      if best := search.best():
        data.update(best_iter=best.number, best_params=self.params_of(best), best_metrics=self.best_metrics(best))
    return {
      "optimization": True,
      # what a previous search left in the batch is deleted: its evaluations would mix with ours
      **({} if search.history.evaluations else {"starts_over": True}),
      # the server cleans up the iterations up to this one
      "iteration": max(1, search.history.last_started),
      "iterations": self.options['evaluations'],
      "optimization_status": "running",
      "optimization_started_at": now(),
      "optimization_config": self._described,
      "optimization_error": None,
      **data, **self.summary(),
    }

  def evaluated(self, report: Report) -> dict[str, Any]:
    described = self.describe()
    # the baseline's values, which way is better for metrics the code declares: known after a run
    config = {"optimization_config": described} if described != self._described else {}
    self._described = described
    return {"optimization": True, "iteration": report.evaluation.number, **config, **self.summary()}

  def ended(self, status: str, reason: str | None, error: str | None) -> dict[str, Any]:
    return {
      "optimization": True,
      "iteration": max(1, max(self.search.scores.keys() | self.search.failures.keys(), default=1)),
      "optimization_status": status,
      **({"optimization_stop_reason": reason} if reason else {}),
      **({"optimization_error": error} if error else {}),
      "optimization_ended_at": now(),
      **self.summary(),
    }

  # ---- the run that stands for an evaluation

  def iteration_run(self, report: Report) -> dict[str, Any]:
    evaluation, score = report.evaluation, report.score
    first = next((group[0].number for group in self.search.repeats().values() if evaluation in group[1:]), None)
    return {
      "input_type": 'optim_iteration',  # the web app leaves those out of its tables
      "extra_parameters": {**self.options['preset_params'], **report.params},
      "is_pending": False,
      "is_failed": score is None,
      "metrics": {"iteration": evaluation.number, **self.means(evaluation), **({"objective": score.score, **score.metrics} if score else {})},
      "data": {"tuning": {
        "why": evaluation.why, "baseline": evaluation.baseline,
        # with noisy metrics: the evaluation that ran these values first
        **({"repeats": first} if first is not None else {}),
        **({"feasible": score.feasible, "violations": score.violations} if score else {"failure": report.failure}),
      }},
    }


# ---- in words, for terminals

def describe_parameter(p: dict[str, Any]) -> str:
  value = f", now {p['value']}" if p.get('value') is not None else ''
  if p['type'] == 'categorical':
    return f"{', '.join(str(c) for c in p['choices'])}{value}"
  if p['type'] == 'curve':
    curve = p['curve']
    size = ' x '.join(str(n) for n in curve['shape'])
    how = "within {:g}% of its current values".format(curve['around'] * 100) if curve['value'] is not None else f"from {curve['min']:g} to {curve['max']:g}"
    only = f", always {curve['monotonic']}" if curve['monotonic'] else ''
    return f"{size} values through {len(curve['knobs'])} points, {how}{only}"
  near = " (searched mostly near it)" if p.get('focus') else ''
  step = f" by {p['step']:g}" if p.get('step') else ''
  return f"{p['type']} from {p['low']:g} to {p['high']:g}{step}{', log scale' if p['log'] else ''}{value}{near}"


def describe_metrics(metrics: dict[str, float]) -> str:
  return ', '.join(f"{m}: {v:.6g}" for m, v in metrics.items())


def describe_violations(violations: dict[str, float]) -> str:
  return ', '.join(f"{v:.4g} for {m}" for m, v in violations.items() if v > 0)


def describe_score(score, reference) -> str:
  than = "the current values" if reference is not None and reference.baseline else f"evaluation {reference.number}" if reference is not None else "before"
  change = -100 * score.score
  return f"{abs(change):.3g}% {'better' if change >= 0 else 'worse'} than {than}"


def plan_lines(space, options: dict[str, Any]) -> list[str]:
  """What people should check before hours of runs"""
  parallel = options['parallel_sampling']
  return [
    "Search space:",
    *(f"  {p['name']}: {describe_parameter(p)}" for p in space.describe()),
    *([f"Fixed: {json.dumps(options['preset_params'], default=str)}"] if options['preset_params'] else []),
    f"Up to {options['evaluations']} evaluations{f', {parallel} at a time' if parallel > 1 else ''}.",
  ]


def evaluation_line(search: Search, report: Report) -> str | None:
  """What to say of an evaluation that worked, None when there is nothing to say"""
  score = report.score
  if score is None:
    return None
  if report.evaluation.baseline:
    return f"Baseline: {describe_metrics(score.metrics)}"
  if report.is_best:
    return f"New best, evaluation {report.evaluation.number}: {describe_score(score, search.reference)}  {describe_metrics(score.metrics)}"
  return None


def result_lines(progress: Progress) -> list[str]:
  """What the search found. Some evaluations have a score."""
  search = progress.search
  best, reference = search.best(), search.reference
  assert best is not None and reference is not None
  score = search.scores[best.number]
  if search.options['pareto']:
    front = search.front()
    return [f"Best trade-offs: {len(front)} evaluations that no other beats on every metric",
            *(f"  evaluation {e.number}: {describe_metrics(search.scores[e.number].metrics)}  {json.dumps(progress.params_of(e), default=str)[:1000]}" for e in front)]
  lines = [] if score.feasible else [f"No parameters respect your limits: the closest are over by {describe_violations(score.violations)}."]
  if best.baseline:
    return [*lines, "Nothing beat the current values."]
  noise, luck = progress.noise(), ''
  if noise and (about := noise.get('best')):
    change, times = -100 * about['expected'], len(about['evaluations'])
    luck = f" as measured. Without luck, probably {abs(change):.2g}% {'better' if change >= 0 else 'worse'}" + (f": these values ran {times} times" if times > 1 else '')
  return [
    *lines,
    f"Best: evaluation {best.number}, {describe_score(score, reference)}{luck}",
    *(f"  {metric}: {search.scores[reference.number].metrics[metric]:.6g} → {value:.6g}" for metric, value in score.metrics.items()),
    f"Its parameters: {json.dumps(progress.params_of(best), default=str)}",
  ]
