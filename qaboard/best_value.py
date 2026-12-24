"""
Metrics whose best value isn't an end: `best: 0` for a signed error (a bias in mm, ms late), `best: 1` for a frequency
bias, `best: 5` for expected exceedances. What is good or bad is how far they are from it, whichever side; what people read
is still the signed value.

- `best` in a metric's definition wins over its `smaller_is_better`, which we then answer as None everywhere (compare.py,
  gate.smaller_is_better): code that doesn't know `best` shows neutral colors, rather than the wrong way.
- The distance is always "smaller is better": where values are compared, compare `distance(value, best)`.
- The distance of a median or an average is the distance of the number people see. Errors on both sides cancel out in it:
  what must not (the gate's per-test limits, qa optimize's losses) takes each run's distance.
- Changes are in the metric's unit unless the definition says otherwise: a percentage of a signed error means nothing.
The web app does the same: webapp/src/utils/better.js. Both are tested on tests/fixtures/metrics/best-value.json.

Standard library only: the backend imports it.
"""
import math
from collections.abc import Mapping
from typing import Any


def best_of(definition: Any) -> float | None:
  """The best value a metric's definition gives, None when it's an end (smaller_is_better), or unknown"""
  best = definition.get('best') if isinstance(definition, Mapping) else None
  if isinstance(best, bool) or not isinstance(best, (int, float)) or not math.isfinite(best):
    return None
  return best


def distance(value: float, best: float) -> float:
  return abs(value - best)


def within(value: float, target: float, best: float) -> bool:
  """Whether a value is as close to the best one as the target is. The target says how far is fine, on both sides"""
  allowed = distance(target, best)
  # 0.9 is as far from 1 as 1.1, but not in floating point
  return distance(value, best) <= allowed + 1e-9 * max(allowed, abs(best))


def change_of(definition: Any) -> str | None:
  """How the metric's changes are shown (`change`): in its unit by default when it has a best value"""
  change = definition.get('change') if isinstance(definition, Mapping) else None
  return change or ('absolute' if best_of(definition) is not None else None)
