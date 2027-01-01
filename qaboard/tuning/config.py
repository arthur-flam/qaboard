"""
The configuration of an automated tuning, checked whole before anything runs: by `qa optimize`, by QA-Board's server when people start
one there, and by the web app as they type (webapp/src/components/tuning/optimize_config.js, same messages: tests/fixtures/tuning-config.json).
"""
from __future__ import annotations

import os
from typing import Any

from .objective import parse_constraints, parse_objective
from .space import ConfigError, check_space, unknown_field


DEFAULT_SEED = int(os.environ.get('QA_SEED', 101))
DOCS = "https://samsung.github.io/qaboard/docs/auto-optimization"
SETTINGS = ('objective', 'constraints', 'search_space', 'evaluations', 'preset_params', 'baseline', 'parallel_sampling', 'early_stopping',
            'pareto', 'noisy', 'solver', 'resume', 'keep_all_best_iters')
# gp: ours (bayesian.py). The others with "optuna" are Optuna's (optuna_backend.py)
SAMPLERS = ('auto', 'gp', 'optuna', 'optuna-tpe', 'optuna-gp', 'optuna-cmaes', 'random')
# what `auto` is
AUTO = 'gp'


def read_yaml(text: str) -> Any:
  """The configuration's YAML. PyYAML reads `1e-3` as a text: here it's a number, as people mean and as the web app reads it"""
  import re
  import yaml
  class Loader(yaml.SafeLoader):
    pass
  Loader.add_implicit_resolver('tag:yaml.org,2002:float', re.compile(r'^[-+]?[0-9]+(\.[0-9]*)?[eE][-+]?[0-9]+$'), list('-+0123456789'))
  return yaml.load(text, Loader=Loader)


def _whole(config: dict[str, Any], key: str, default: int | None, at: str | None = None) -> int | None:
  value = config.get(key, default)
  if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < 1):
    raise ConfigError(f"`{at or key}` must be a positive whole number, not `{value}`.")
  return value


def _switch(config: dict[str, Any], key: str, default: bool) -> bool:
  value = config.get(key, default)
  if not isinstance(value, bool):
    raise ConfigError(f"`{key}` must be `true` or `false`, not `{value}`.")
  return value


def parse_solver(solver: Any) -> dict[str, Any]:
  """
  {sampler, seed, n_startup_trials: None for the recommended number}. From Python, the sampler may be one of Optuna's objects, or people's
  own: then `sampler` is its name, and `instance` the object.
  """
  solver = {} if solver is None else solver
  if not isinstance(solver, dict):
    raise ConfigError(f"`solver` must be a mapping, e.g. `sampler: random`, not `{solver}`.")
  known = ('sampler', 'seed', 'n_startup_trials')
  for key in solver:
    if key not in known:
      raise ConfigError(unknown_field("`solver`", key, known))
  sampler = solver.get('sampler', 'auto')
  instance = sampler if hasattr(sampler, 'sample_relative') and not isinstance(sampler, type) else None
  if instance is None and (not isinstance(sampler, str) or sampler not in SAMPLERS):
    raise ConfigError(f"Unknown `solver.sampler: {sampler}`. Expected one of: {', '.join(SAMPLERS)}.")
  seed = solver.get('seed', DEFAULT_SEED)
  if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
    raise ConfigError(f"`solver.seed` must be a whole number, not `{seed}`.")
  return {
    'sampler': type(instance).__name__ if instance is not None else AUTO if sampler == 'auto' else sampler, 'seed': seed,
    'n_startup_trials': _whole(solver, 'n_startup_trials', None, 'solver.n_startup_trials'),
    **({'instance': instance} if instance is not None else {}),
  }


def parse_early_stopping(early_stopping: Any) -> bool | int | None:
  """`true`: when the model expects to win nothing more (search.py). `{patience: 20}`, or just 20: after as many without improvement"""
  if isinstance(early_stopping, bool):
    return early_stopping or None
  if isinstance(early_stopping, dict):
    for key in early_stopping:
      if key != 'patience':
        raise ConfigError(unknown_field("`early_stopping`", key, ('patience',)))
    early_stopping = early_stopping.get('patience')
  return _whole({'patience': early_stopping}, 'patience', None, 'early_stopping.patience')


def parse_options(config: Any) -> dict[str, Any]:
  """
  Everything but the search space (space.parse_space: it needs the project's description). Raises ConfigError with all the problems.
  `evaluations` and the solver's `n_startup_trials` are None when left to us.
  """
  if not isinstance(config, dict):
    raise ConfigError("The configuration must be a YAML mapping, with at least an `objective` and a `search_space`.")
  errors = [unknown_field("The configuration", key, SETTINGS) for key in config if key not in SETTINGS]
  def read(parse, *args):
    try:
      return parse(*args)
    except ConfigError as e:
      errors.extend(e.messages)
  objective = read(parse_objective, config.get('objective'))
  constraints = read(parse_constraints, config.get('constraints'))
  options = {
    'objective': objective or {},
    'constraints': constraints or {},
    'evaluations': read(_whole, config, 'evaluations', None),
    'parallel_sampling': read(_whole, config, 'parallel_sampling', 1) or 1,
    'early_stopping': read(parse_early_stopping, config.get('early_stopping')),
    'pareto': read(_switch, config, 'pareto', False),
    'noisy': read(_switch, config, 'noisy', False),
    'baseline': read(_switch, config, 'baseline', True),
    'resume': read(_switch, config, 'resume', True),
    'keep_all_best_iters': read(_switch, config, 'keep_all_best_iters', False),
    'solver': read(parse_solver, config.get('solver')),
  }
  if options['pareto'] and objective is not None and not 2 <= len(objective) <= 3:
    errors.append("`pareto: true` needs two or three metrics in the `objective`: with one, there is no trade-off to explore." if len(objective) < 2
                  else "`pareto: true` supports at most three metrics in the `objective`.")
  preset = config.get('preset_params')
  if preset is not None and not isinstance(preset, dict):
    errors.append(f"`preset_params` must be a mapping of parameters to their values, not `{preset}`.")
    preset = {}
  options['preset_params'] = preset or {}
  if errors:
    raise ConfigError(*errors)
  return options


def check_config(config: Any, docs: str = DOCS) -> list[str]:
  """
  What's wrong with a configuration, as messages for people: an empty list if nothing. What the project's params() may complete
  isn't a problem here: `qa optimize` says it, before running anything.
  """
  errors = []
  try:
    parse_options(config)
  except ConfigError as e:
    errors.extend(e.messages)
  if not isinstance(config, dict):
    return errors
  errors.extend(check_space(config.get('search_space')))
  if not errors:
    both = [name for name in config['search_space'] if name in (config.get('preset_params') or {}) and config['search_space'][name] is not False]
    if both:
      errors.append(f"{', '.join(f'`{n}`' for n in both)} is both in `preset_params` and in the `search_space`: keep it in one of them.")
  if any('is a mapping now' in e or 'which is gone' in e for e in errors):
    errors.append(f"The configuration's format changed: see {docs}")
  return errors
