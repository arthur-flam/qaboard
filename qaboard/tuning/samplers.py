"""
Who picks the next values (`solver.sampler`): our Gaussian processes (bayesian.py), one of Optuna's samplers (optuna_backend.py), or
chance, to compare with them. They all answer from the same history, so resuming, limits and trade-offs work with any.
"""
from __future__ import annotations

from typing import Any

from .knobs import Knob


def check_solver(solver: dict[str, Any], pareto: bool = False) -> None:
  """Raises ConfigError, before anything runs, if the sampler can't work here"""
  if solver['sampler'] in ('gp', 'random'):
    return
  from .optuna_backend import check_installed
  check_installed(solver, pareto)


def startup_trials(solver: dict[str, Any], knobs: list[Knob]) -> int:
  """How many evaluations explore before the model aims, the baseline included"""
  from .bayesian import recommended_startup
  return solver['n_startup_trials'] or recommended_startup(knobs)


def suggest(solver: dict[str, Any], knobs: list[Knob], done: list[Any], pending: list[dict[str, Any]], noisy: bool = False):
  """bayesian.Suggestion, or None when every combination was tried. The same for the same history, but with people's own samplers."""
  from . import bayesian
  n_startup, sampler = startup_trials(solver, knobs), solver['sampler']
  if sampler == 'random':
    return bayesian.explore(knobs, done, pending, solver['seed'], around=False)
  if sampler == 'gp':
    return bayesian.suggest(knobs, done, pending, seed=solver['seed'], n_startup=n_startup, noisy=noisy)
  from . import optuna_backend
  return optuna_backend.suggest(solver, knobs, done, pending, n_startup, noisy)
