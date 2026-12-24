"""
The metrics to show where there isn't room for all of them: one order for the web app's pages (webapp/src/keyMetrics.js),
the server's emails and lists of batches, and `qa mcp`. Tested on the same cases: tests/fixtures/key-metrics.json.
Design: docs/rfcs/metrics.md
"""
import math
import re
from collections.abc import Collection, Mapping
from typing import Any

# every run has them: they say nothing about its results
AUTOMATIC_METRICS = ('is_failed', 'compute_time')

UNDECLARED, GROUPED = 4, 5


def _names(value: Any) -> list[str]:
  return [name for name in value if isinstance(name, str) and name and not name.startswith('.')] if isinstance(value, (list, tuple)) else []


def _definitions(metrics: Mapping[str, Any]) -> dict[str, Any]:
  available = metrics.get('available_metrics')
  return {key: definition if isinstance(definition, Mapping) else {} for key, definition in available.items()} if isinstance(available, Mapping) else {}


def _listed(metrics: Mapping[str, Any]) -> list[str]:
  return _names(metrics.get('main_metrics')) or _names(metrics.get('summary_metrics'))


def chosen_metrics(metrics: Mapping[str, Any] | None) -> list[str]:
  """What the project lists: its default metric first, then its main metrics, else those of its summary"""
  metrics = metrics if isinstance(metrics, Mapping) else {}
  listed = _listed(metrics)
  return list(dict.fromkeys([*_names([metrics.get('default_metric')]), *listed])) if listed else []


def _tiers(definitions: Mapping[str, Mapping[str, Any]]) -> dict[str, int]:
  """
  Those a run can miss, those with a goal, those that say which way is better, the other declared ones, and undeclared
  ones. Last, the many that groups have (the benchmarks of `qa upload`): not their totals, nor what these add up.
  """
  totals = {d['part_of'] for d in definitions.values() if d.get('part_of')}
  total_groups = {definitions[key].get('group') for key in totals if key in definitions} - {None, ''}
  tiers = {}
  for key, definition in definitions.items():
    in_total = key in totals or definition.get('part_of') in totals or (definition.get('group') in total_groups and definition.get('aggregation'))
    has_direction = definition.get('smaller_is_better', True) is not None
    target = definition.get('target')
    has_target = isinstance(target, (int, float)) and not isinstance(target, bool) and math.isfinite(target)
    if definition.get('declared') is False:
      tiers[key] = UNDECLARED
    elif definition.get('group') and not in_total:
      tiers[key] = GROUPED
    elif has_target and has_direction:
      tiers[key] = 0 if definition.get('target_passfail') is True else 1
    else:
      tiers[key] = 2 if has_direction else 3
  return tiers


def _interest(key: str) -> int:
  """What trainings log: validation, then training, then the rest, learning rates and the machine's load last"""
  if re.match(r'(val|valid|validation|eval|test)[/_]', key, re.IGNORECASE):
    return 0
  if re.match(r'(train|training)[/_]', key, re.IGNORECASE):
    return 1
  if re.search(r'^(system|sys|gpu|cpu)[/_]|(^|[/_])(lr|learning_rate|step|epoch)$', key, re.IGNORECASE):
    return 3
  return 2


def key_metrics(metrics: Mapping[str, Any] | None, used: Collection[str] | None = None) -> list[str]:
  """
  The metrics to show, the most important first: take the first ones there is room for.
  - metrics: the metrics file with those declared in code: {default_metric, main_metrics, summary_metrics, available_metrics}
  - used: the metrics the runs have. Without it only declared metrics are known, and the many of groups are left out.
  """
  metrics = metrics if isinstance(metrics, Mapping) else {}
  has = lambda key: used is None or key in used  # noqa: E731
  if any(has(key) for key in _listed(metrics)):
    return [key for key in chosen_metrics(metrics) if has(key)]
  # a default metric alone doesn't say which others matter
  first = [key for key in _names([metrics.get('default_metric')]) if has(key)]
  definitions = _definitions(metrics)
  tiers = _tiers(definitions)
  others = [key for key in _names([*dict.fromkeys([*definitions, *(used or [])])])
            if key not in AUTOMATIC_METRICS and key not in first and has(key) and (used is not None or tiers[key] != GROUPED)]
  others.sort(key=lambda key: (tiers.get(key, UNDECLARED), _interest(key), key.split('/')[0] if '/' in key else '', key))
  return [*first, *others]
