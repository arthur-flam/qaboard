"""
What "better" means: the configuration's `objective` and `constraints`, and from an evaluation's runs to its score.

The score is the change from the reference, the baseline (the current values): for each metric, how much worse it got relative to its value
there, weighted. 0 is as good as today, -0.05 is 5% better. Metrics of any unit add up, without people scaling them by hand.

We keep what each run measured (`Measures`), not scores: another objective can be computed on the same evaluations.
"""
from __future__ import annotations

import math
import statistics
from dataclasses import dataclass, field
from typing import Any

from .space import ConfigError, is_number, unknown_field


GOALS = {'max': 'max', 'maximize': 'max', 'min': 'min', 'minimize': 'min', 'target': 'target'}
# How the batch's runs make one number. `worst`: the run furthest from the goal
OVER = ('mean', 'median', 'worst')
OBJECTIVE_FIELDS = ('goal', 'weight', 'target', 'over')
CONSTRAINT_FIELDS = ('min', 'max', 'over')
PREVIOUS = {
  'loss': "a score is the change from the current values, and limits go in `constraints`",
  'margin': "limits go in `constraints`",
  'reduce': "it's `over: mean`, `median` or `worst`",
}


def parse_objective_metric(metric: str, options: Any) -> dict[str, Any]:
  """One metric of the objective: {goal, weight, target, over}. `goal` is None when the configuration doesn't say"""
  at = f"`objective.{metric}`"
  if options is None:
    options = {}
  elif isinstance(options, str):
    options = {'goal': options}
  if not isinstance(options, dict):
    raise ConfigError(f"{at} must be `max`, `min`, or a mapping (e.g. `goal: max` and `weight: 2`), not `{options}`.")
  for key in options:
    if key in PREVIOUS:
      raise ConfigError(f"{at} says `{key}`, which is gone: {PREVIOUS[key]}.")
    if key not in OBJECTIVE_FIELDS:
      raise ConfigError(unknown_field(at, key, OBJECTIVE_FIELDS))
  goal, target = options.get('goal'), options.get('target')
  if goal is not None and str(goal).lower() not in GOALS:
    raise ConfigError(f"{at} says `{goal}`: expected `max` (higher is better), `min` (lower is better) or `target`.")
  goal = GOALS[str(goal).lower()] if goal is not None else 'target' if target is not None else None
  if target is not None and not is_number(target):
    raise ConfigError(f"`objective.{metric}.target` must be a number, not `{target}`.")
  if goal == 'target' and target is None:
    raise ConfigError(f"{at} aims at a target: say which with `target: <number>`.")
  if goal in ('max', 'min') and target is not None:
    raise ConfigError(f"{at} has a `target` and `goal: {goal}`: to get close to the target, `goal: target`. To stay under or over a value, use `constraints`.")
  weight = options.get('weight', 1)
  if not is_number(weight) or weight <= 0:
    raise ConfigError(f"`objective.{metric}.weight` must be a positive number, not `{weight}`.")
  over = options.get('over', 'mean')
  if over not in OVER:
    raise ConfigError(f"`objective.{metric}.over` is `{over}`, expected {', '.join(OVER[:-1])} or {OVER[-1]}.")
  return {'goal': goal, 'weight': weight, 'target': target, 'over': over}


def parse_constraint(metric: str, options: Any) -> dict[str, Any]:
  """A limit on a metric: {min, max, over}"""
  at = f"`constraints.{metric}`"
  if not isinstance(options, dict):
    raise ConfigError(f"{at} must be a mapping with `max` or `min`, like `{{max: 20}}`, not `{options}`.")
  for key in options:
    if key not in CONSTRAINT_FIELDS:
      raise ConfigError(unknown_field(at, key, CONSTRAINT_FIELDS))
  low, high = options.get('min'), options.get('max')
  if low is None and high is None:
    raise ConfigError(f"{at} needs `max` or `min`.")
  for key, bound in (('min', low), ('max', high)):
    if bound is not None and not is_number(bound):
      raise ConfigError(f"`constraints.{metric}.{key}` must be a number, not `{bound}`.")
  if low is not None and high is not None and low > high:
    raise ConfigError(f"{at}'s `min` ({low:g}) is above its `max` ({high:g}).")
  over = options.get('over', 'worst')
  if over not in OVER:
    raise ConfigError(f"`constraints.{metric}.over` is `{over}`, expected {', '.join(OVER[:-1])} or {OVER[-1]}.")
  return {'min': low, 'max': high, 'over': over}


def _each(section: Any, parse) -> dict[str, dict[str, Any]]:
  parsed, errors = {}, []
  for metric, options in section.items():
    try:
      parsed[metric] = parse(metric, options)
    except ConfigError as e:
      errors.extend(e.messages)
  if errors:
    raise ConfigError(*errors)
  return parsed


def parse_objective(objective: Any) -> dict[str, dict[str, Any]]:
  if not objective or not isinstance(objective, dict):
    raise ConfigError("The configuration must say what to optimize in `objective`, from your project's metrics.")
  return _each(objective, parse_objective_metric)


def parse_constraints(constraints: Any) -> dict[str, dict[str, Any]]:
  if constraints is None:
    return {}
  if not isinstance(constraints, dict):
    raise ConfigError(f"`constraints` must be a mapping of metrics to their limits, like `latency_ms: {{max: 20}}`, not `{constraints}`.")
  return _each(constraints, parse_constraint)


# ---- from runs to a score

@dataclass
class Measures:
  """What an evaluation's runs returned: for each test (its input, configurations, platform), {metric: value}, or None if it crashed"""
  tests: dict[str, dict[str, float] | None] = field(default_factory=dict)

  @property
  def succeeded(self) -> set[str]:
    return {test for test, metrics in self.tests.items() if metrics is not None}

  def missing(self, metrics, tests) -> dict[str, str]:
    """{test: why it can't be scored}, among those"""
    problems = {}
    for test in tests:
      values = self.tests.get(test)
      if values is None:
        problems[test] = 'crashed' if test in self.tests else 'missing'
      elif absent := [m for m in metrics if not is_number(values.get(m))]:
        problems[test] = f"no {', '.join(absent)}"
    return problems

  def values(self, metric: str, tests) -> list[float]:
    return [float((self.tests[t] or {})[metric]) for t in tests]


def reduce(values: list[float], over: str, furthest) -> float:
  """`furthest`: how bad a value is, for `worst`"""
  if over == 'median':
    return statistics.median(values)
  if over == 'worst':
    return max(values, key=furthest)
  return math.fsum(values) / len(values)


def _badness(options: dict[str, Any]):
  """How bad a value is, in the metric's unit: lower is better"""
  goal, target = options['goal'], options['target']
  if goal == 'max':
    return lambda v: -v
  return (lambda v: abs(v - target)) if goal == 'target' else (lambda v: v)


@dataclass
class Score:
  losses: dict[str, float]                 # each metric's change from the reference, positive is worse
  score: float
  violations: dict[str, float]             # by how much each limit is broken, in the metric's unit: <= 0 is within
  metrics: dict[str, float]                # the number each metric came down to

  @property
  def feasible(self) -> bool:
    return all(v <= 0 for v in self.violations.values())

  @property
  def rank(self) -> tuple:
    """Lower is better: what respects the limits first, then what breaks them the least"""
    return (0, self.score) if self.feasible else (1, sum(max(0.0, v) for v in self._relative.values()))

  _relative: dict[str, float] = field(default_factory=dict, repr=False)


class Scorer:
  """Scores evaluations against a reference, on the tests that work there"""
  def __init__(self, objective: dict[str, dict[str, Any]], constraints: dict[str, dict[str, Any]], reference: Measures, tests: set[str]):
    self.objective, self.constraints = objective, constraints
    self.metrics = list(dict.fromkeys([*objective, *constraints]))
    self.tests = sorted(tests)
    self.reference = {m: reduce(reference.values(m, self.tests), o['over'], _badness(o)) for m, o in objective.items()}
    self.scales: dict[str, float] = {}
    for m, o in objective.items():
      # relative to its value now; near a target, to the target. At 0 there's nothing to be relative to: in the metric's unit.
      unit = abs(o['target']) if o['goal'] == 'target' and o['target'] else abs(self.reference[m])
      self.scales[m] = unit if unit > 1e-12 else 1.0

  def score(self, measures: Measures) -> Score:
    losses, metrics = {}, {}
    for m, o in self.objective.items():
      badness = _badness(o)
      value = reduce(measures.values(m, self.tests), o['over'], badness)
      metrics[m] = value
      losses[m] = (badness(value) - badness(self.reference[m])) / self.scales[m]
    weights = sum(o['weight'] for o in self.objective.values())
    violations, relative = {}, {}
    for m, o in self.constraints.items():
      over_by = lambda v, o=o: max(v - o['max'] if o['max'] is not None else -math.inf, o['min'] - v if o['min'] is not None else -math.inf)
      value = reduce(measures.values(m, self.tests), o['over'], over_by)
      violations[m] = over_by(value)
      limit = max(abs(b) for b in (o['min'], o['max']) if b is not None)
      relative[m] = violations[m] / (limit or 1.0)
      metrics.setdefault(m, value)
    return Score(losses, sum(self.objective[m]['weight'] * v for m, v in losses.items()) / weights, violations, metrics, relative)
