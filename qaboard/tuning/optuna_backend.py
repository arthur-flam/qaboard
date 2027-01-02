"""
Optuna's samplers, behind the same questions as ours (bayesian.py): given the evaluations that ended and those that run, what's next?
`solver.sampler: optuna-tpe`..., or any `optuna.samplers.BaseSampler` in `qaboard.tune(solver={"sampler": ...})`, OptunaHub's too.

Its study is made again from the history each time: resuming, ranges that changed and several evaluations at once need nothing more. Samplers
that keep a state of their own (CMA-ES, people's) have one study for the whole process (`LIVE`); after a restart, they only know the results.

Optuna is optional (the extra `optuna`): import it in the functions that use it, once `check_installed` said it's here.

What we say to Optuna that it doesn't do by itself:
- The first evaluations are ours (bayesian.py): the current values, then points that cover the ranges, half of them around the best.
- Parameters set that crash count as the worst result so far: Optuna ignores failed trials, and would try them again.
- Values already tried are asked again: most of its samplers don't mind repeating.
"""
from __future__ import annotations

import math
import warnings
from contextlib import contextmanager
from typing import Any, Sequence

import numpy as np

from .bayesian import Evaluation, Suggestion, _key, _levels, _taken, explore
from .knobs import Knob
from .space import ConfigError


LIVE = ('optuna-cmaes',)
# how many times we ask for something new
RETRIES = 8


INSTALL = 'pip install "qaboard[optuna]"'
MIN_VERSION = 5


def check_installed(solver: dict[str, Any], pareto: bool = False) -> None:
  """
  Raises ConfigError, before anything runs, when the sampler can't work here. People who start searches from the web app read it there, maybe
  without knowing where the search ran: it says what to install, in which Python, and what works without it.
  """
  import sys
  from importlib.util import find_spec
  sampler = solver['sampler']
  missing, how = None, f"`{INSTALL}`"
  if find_spec('optuna') is None:
    missing = "Optuna, an optional package that isn't installed"
  elif (installed := _version()) and int(installed.split('.')[0]) < MIN_VERSION:
    missing = f"Optuna {MIN_VERSION} or later, and {installed} is installed"
  elif 'instance' in solver:
    pass
  elif sampler == 'optuna-cmaes' and find_spec('cmaes') is None:
    missing = "`cmaes`, an optional package that isn't installed"
  elif sampler == 'optuna-gp' and find_spec('torch') is None:
    missing, how = "PyTorch, that isn't installed", "`pip install torch` (add `--index-url https://download.pytorch.org/whl/cpu` for the smaller one, without GPU)"
  if missing:
    raise ConfigError(f"`solver.sampler: {sampler}` needs {missing} where this search runs, in the environment of `{sys.executable}`. Install it there: {how}. "
                      "Or use what we recommend, which needs nothing more: `sampler: auto`, in the web app \"Learn from each evaluation\".")
  if sampler == 'optuna-cmaes' and pareto:
    raise ConfigError("`solver.sampler: optuna-cmaes` has a single objective: it can't explore trade-offs (`pareto: true`). Use `sampler: auto`.")


def _version() -> str | None:
  from importlib.metadata import PackageNotFoundError, version
  try:
    return version('optuna')
  except PackageNotFoundError:
    return None


def _in_range(knob: Knob) -> bool:
  """Whether Optuna moves the value itself. Else its place in [0, 1]: Optuna has no steps in log scale, nor our `focus`"""
  return knob.focus is None and not (knob.log and knob.step)


def _distribution(knob: Knob):
  from optuna.distributions import CategoricalDistribution, FloatDistribution, IntDistribution
  if knob.kind == 'categorical':
    return CategoricalDistribution(knob.categories)
  if not _in_range(knob):
    return FloatDistribution(0.0, 1.0)
  if knob.kind == 'integer':
    step = int(knob.step or 1)
    return IntDistribution(int(knob.low), int(knob.low) + ((knob.count or 1) - 1) * step, log=knob.log, step=step)
  if knob.step:
    return FloatDistribution(knob.low, float(f"{knob.low + ((knob.count or 1) - 1) * knob.step:.12g}"), step=knob.step)
  return FloatDistribution(knob.low, knob.high, log=knob.log)


def _to_optuna(knobs: Sequence[Knob], values: dict[str, Any], distributions: dict[str, Any]) -> dict[str, Any] | None:
  """None when a value isn't one Optuna can place: outside of a range narrowed since, a choice removed since, a knob added since"""
  params = {}
  for knob in knobs:
    value = values.get(knob.name, knob.value)
    if value is None and not (knob.kind == 'categorical' and None in knob.categories):
      return None
    try:
      params[knob.name] = value if knob.kind == 'categorical' or _in_range(knob) else knob.to_unit(value)
      if knob.kind == 'categorical':
        if not any(_key({'': value}) == _key({'': c}) for c in knob.categories):
          return None
      elif not distributions[knob.name]._contains(params[knob.name]):
        return None
    except (TypeError, ValueError):
      return None
  return params


def _from_optuna(knobs: Sequence[Knob], params: dict[str, Any]) -> dict[str, Any]:
  return {k.name: params[k.name] if k.kind == 'categorical' else k.from_unit(k.to_unit(params[k.name]) if _in_range(k) else params[k.name]) for k in knobs}


def _sampler(name: str, knobs: Sequence[Knob], best: dict[str, Any] | None, seed: int):
  """(the first evaluations are ours: they model from their first one)"""
  from optuna import samplers
  if name in ('optuna', 'optuna-tpe'):
    return samplers.TPESampler(seed=seed, n_startup_trials=1, multivariate=True, constant_liar=True)
  if name == 'optuna-gp':
    return samplers.GPSampler(seed=seed, n_startup_trials=1)
  # from the best so far
  return samplers.CmaEsSampler(seed=seed, x0={k.name: best[k.name] for k in knobs if k.kind != 'categorical'} if best else None, n_startup_trials=1)


@contextmanager
def _quiet():
  """Optuna logs each trial, and warns of experimental features, of choices CMA-ES leaves to chance...: once per evaluation"""
  import optuna
  level = optuna.logging.get_verbosity()
  optuna.logging.set_verbosity(optuna.logging.ERROR)
  try:
    with warnings.catch_warnings():
      warnings.simplefilter('ignore')
      yield
  finally:
    optuna.logging.set_verbosity(level)


class Study:
  """An Optuna study that has our evaluations"""
  def __init__(self, sampler, knobs: Sequence[Knob], n_losses: int):
    import optuna
    self.optuna, self.knobs = optuna, list(knobs)
    self.distributions = {k.name: _distribution(k) for k in knobs}
    self.study = optuna.create_study(directions=['minimize'] * n_losses, sampler=sampler)
    self.n_losses = n_losses
    self.told: list[list[float] | None] = []
    self.asked: dict[tuple, Any] = {}    # our knobs -> the trial that gave them, while it runs
    self.assumed: set[tuple] = set()     # those running that we didn't ask for

  def results(self, done: Sequence[Evaluation], e: Evaluation) -> tuple[list[float], list[float]] | None:
    if e.losses:
      return [*e.losses], [*e.violations]
    worked = [o for o in done if o.losses and len(o.losses) == self.n_losses]
    if not worked:
      return None
    n_limits = max(len(o.violations) for o in worked)
    return [max(o.losses[i] for o in worked if o.losses) for i in range(self.n_losses)], [max(o.violations[i] for o in worked if len(o.violations) == n_limits) for i in range(n_limits)]

  def tell(self, done: Sequence[Evaluation]):
    """What ended since the last time"""
    states = self.optuna.trial.TrialState
    for e in done[len(self.told):]:
      self.told.append(e.losses)
      if e.knobs is None or e.losses and len(e.losses) != self.n_losses:
        continue
      results = self.results(done, e)
      trial = self.asked.pop(_key(e.knobs), None)
      if trial is not None:
        if results is None:
          self.study.tell(trial, state=states.FAIL)
          continue
        for i, violation in enumerate(results[1]):
          trial.set_constraint(str(i), violation)
        self.study.tell(trial, results[0])
      elif results is not None and (params := _to_optuna(self.knobs, e.knobs, self.distributions)) is not None:
        self.study.add_trial(self.optuna.trial.create_trial(
          params=params, distributions=self.distributions, values=results[0],
          constraints={str(i): v for i, v in enumerate(results[1])}))

  def running(self, pending: Sequence[dict[str, Any]]):
    """Those another process, or the previous study, asked for"""
    for values in pending:
      if _key(values) not in self.asked and _key(values) not in self.assumed and (params := _to_optuna(self.knobs, values, self.distributions)) is not None:
        self.assumed.add(_key(values))
        self.study.add_trial(self.optuna.trial.create_trial(state=self.optuna.trial.TrialState.RUNNING, params=params, distributions=self.distributions))

  def ask(self, taken: set[tuple], results: dict[tuple, tuple[list[float], list[float]]]) -> dict[str, Any] | None:
    """None when it only repeats itself. `results`: what to answer for the values it already tried, for samplers that need it"""
    for _ in range(RETRIES):
      trial = self.study.ask(self.distributions)
      values = _from_optuna(self.knobs, trial.params)
      if _key(values) not in taken:
        self.asked[_key(values)] = trial
        return values
      if known := results.get(_key(values)):
        # (CMA-ES waits for as many results as it asked for: failing it doesn't count)
        for i, violation in enumerate(known[1]):
          trial.set_constraint(str(i), violation)
        self.study.tell(trial, known[0])
      else:
        self.study.tell(trial, state=self.optuna.trial.TrialState.FAIL)
    return None


def suggest(solver: dict[str, Any], knobs: Sequence[Knob], done: Sequence[Evaluation], pending: Sequence[dict[str, Any]], n_startup: int,
            noisy: bool = False) -> Suggestion | None:
  """Like bayesian.suggest. `solver['sampler']` is one of config.SAMPLERS, or `solver['instance']` is a sampler."""
  name, instance, seed = solver['sampler'], solver.get('instance'), solver['seed']
  live = instance is not None or name in LIVE
  number = len(done) + len(pending)
  worked = [e for e in done if e.losses]
  # nothing is near a choice: when metrics are noisy, only trying it again says more
  repeats = noisy and all(_levels(k) is not None for k in knobs)
  # people's samplers have their own first evaluations
  if instance is None and number < n_startup or not worked:
    suggestion = explore(knobs, done, pending, seed)
    if suggestion or not worked:
      return suggestion
  n_losses = max(len(e.losses or []) for e in worked)
  study: Study | None = solver.get('study')
  with _quiet():
    if study is None or study.knobs != list(knobs) or study.n_losses != n_losses or study.told != [e.losses for e in done[:len(study.told)]]:
      feasible = [e for e in worked if e.knobs and all(v <= 0 for v in e.violations)] or [e for e in worked if e.knobs]
      best = min(feasible, key=lambda e: math.fsum(e.losses or []), default=None)
      sampler = instance or _sampler(name, knobs, _to_optuna(knobs, best.knobs or {}, {k.name: _distribution(k) for k in knobs}) if best else None,
                                     int(np.random.default_rng([abs(seed), number]).integers(2**31)))
      study = Study(sampler, knobs, n_losses)
      if live:
        solver['study'] = study
    study.tell(done)
    study.running(pending)
    taken = set() if repeats else _taken(knobs, done, pending)
    # (a Gaussian process would answer the same again. TPE asks for what it has the most of: telling it more makes it worse)
    known = {_key(e.knobs): results for e in done if e.knobs is not None and (results := study.results(done, e))} if live or name == 'optuna-gp' else {}
    values = study.ask(taken, known)
  return Suggestion(values, 'model') if values is not None else explore(knobs, done, pending, seed)
