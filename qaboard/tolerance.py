"""
A metric's tolerance: how much it may change before anyone cares. Smaller changes are neither better nor worse.

A decision people make, not the metric's noise: `Metric(value, tolerance="2%")` in code, or the project's owners in the
web app, who win. Two forms:
- "2%": relative to the reference's value
- 0.05: in the metric's own unit (before `scale`), like `target`. For values close to 0, or in dB.

It says which changes to look at. It never makes the quality gate pass: a commit could raise it, only limits block.
The web app has the same rule, webapp/src/utils/tolerance.js, tested on tests/fixtures/tolerance.json.
Design: "Tolerance, not noise" in docs/rfcs/metrics.md
"""
import math
from typing import Any, Mapping

# 1.1 is within 10% of 1, though 1.1 - 1 is 0.10000000000000009
ROUNDING = 1e-9


def _is_number(value: Any) -> bool:
  return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def clean_tolerance(value: Any) -> float | str | None:
  """"2%" or 0.05 as we keep them, None when it isn't a tolerance. Numbers as texts are read as numbers."""
  if isinstance(value, str):
    text = value.strip()
    try:
      number = float(text.removesuffix('%'))
    except ValueError:
      return None
    if not math.isfinite(number) or number < 0:
      return None
    # '2 %' and '2.0%' are 2%
    return f'{number:g}%' if text.endswith('%') else number
  return value if _is_number(value) and value >= 0 else None


def tolerance_of(definition: Mapping[str, Any] | None) -> float | str | None:
  return clean_tolerance((definition or {}).get('tolerance'))


def allowed_change(tolerance: Any, ref: float) -> float | None:
  """The largest change from `ref` that is within the tolerance, None without one"""
  tolerance = clean_tolerance(tolerance)
  if tolerance is None:
    return None
  if isinstance(tolerance, str):
    return float(tolerance[:-1]) / 100 * abs(ref)
  return tolerance


def within_tolerance(new: Any, ref: Any, definition: Mapping[str, Any] | None) -> bool:
  """Whether the change is too small to matter. False without a tolerance, whatever the change."""
  if not _is_number(new) or not _is_number(ref):
    return False
  allowed = allowed_change((definition or {}).get('tolerance'), ref)
  return allowed is not None and abs(new - ref) <= allowed + ROUNDING * max(abs(new), abs(ref))
