"""
Who picks the next values: our Gaussian processes (bayesian.py), or chance, to compare with them (`solver.sampler: random`).
"""
from __future__ import annotations

from typing import Any

from .knobs import Knob


def startup_trials(solver: dict[str, Any], knobs: list[Knob]) -> int:
  """How many evaluations explore before the model aims, the baseline included"""
  from .bayesian import recommended_startup
  return solver['n_startup_trials'] or recommended_startup(knobs)


def suggest(solver: dict[str, Any], knobs: list[Knob], done: list[Any], pending: list[dict[str, Any]]):
  """bayesian.Suggestion, or None when every combination was tried. The same for the same history."""
  from . import bayesian
  n_startup = startup_trials(solver, knobs)
  return bayesian.suggest(knobs, done, pending, seed=solver['seed'], n_startup=n_startup if solver['sampler'] == 'gp' else 10**9)
