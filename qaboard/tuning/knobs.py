"""
A knob: one number or one choice the search moves. A parameter is one knob, a curve is a few (curves.py).
Searches work in [0, 1], where every knob has the same size: `to_unit` and `from_unit` go there and back.

`focus`: a prior around the current value. A register that allows 0 to 65535 and is at 220 is likely best near 220: its values near 220
take most of [0, 1], and the others what's left, the more the closer. So any search tries mostly those, models them finely, and can
still go anywhere. (Each value's place is the prior's cumulated probability.)
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any


# `focus`: how much of [0, 1] goes to the values near the current one (a Cauchy distribution), the rest to each order of magnitude further.
# Chosen with the `wide_*` and `range*` problems of tests/scripts/bench_tuning.py, like space.FOCUS_BEYOND.
MOSTLY = 0.3


@dataclass(frozen=True)
class Knob:
  name: str
  kind: str = 'real'              # real, integer, categorical
  low: float = 0.0
  high: float = 1.0
  log: bool = False
  step: float | None = None       # from `low`; integers have a step of 1 at least
  categories: tuple = ()
  value: Any = None               # the current one, when we know it
  parameter: str = ''             # the parameter it belongs to: its name, but for curves
  focus: tuple[float, float] | None = None  # (a value, how far from it is near), in the same unit as `low`. In log scale: the log of a ratio

  @property
  def count(self) -> int | None:
    """How many values it can have, None for a continuous one"""
    if self.kind == 'categorical':
      return len(self.categories)
    step = self.step or (1 if self.kind == 'integer' else None)
    return None if step is None else int(math.floor((self.high - self.low) / step + 1e-9)) + 1

  def to_unit(self, value: Any) -> float:
    """Where a number is in the range: 0 at `low`, 1 at `high`, beyond them outside of it (a range that was narrowed since)"""
    if self.kind == 'categorical':
      raise TypeError(f"{self.name} is a choice, it has no order")
    low, high, x = self._line(self.low), self._line(self.high), self._line(value)
    if self.focus is None or not low <= x <= high:
      return (x - low) / (high - low)
    return self._focused(x, low, high)

  def _line(self, value: Any) -> float:
    return math.log(max(float(value), 1e-300)) if self.log else float(value)

  def _focused(self, x: float, low: float, high: float) -> float:
    assert self.focus is not None
    center, near = self._line(self.focus[0]), self.focus[1]
    place = lambda f: (f((x - center) / near) - f((low - center) / near)) / (f((high - center) / near) - f((low - center) / near))
    # mostly near the value, then as much for each time further: 1000 away is as likely as 100 away is
    return MOSTLY * place(math.atan) + (1 - MOSTLY) * place(math.asinh)

  def _from_focused(self, unit: float, low: float, high: float) -> float:
    if unit <= 0 or unit >= 1:
      return low if unit <= 0 else high
    first, last = low, high
    for _ in range(64):
      middle = (first + last) / 2
      if self._focused(middle, low, high) < unit:
        first = middle
      else:
        last = middle
    return (first + last) / 2

  def from_unit(self, unit: float) -> Any:
    """The closest value the knob can have"""
    unit = min(1.0, max(0.0, float(unit)))
    low, high = self._line(self.low), self._line(self.high)
    x = low + unit * (high - low) if self.focus is None else self._from_focused(unit, low, high)
    value = math.exp(x) if self.log else x
    step = self.step or (1 if self.kind == 'integer' else None)
    if step is not None:
      n = min((self.count or 1) - 1, max(0, round((value - self.low) / step)))
      value = self.low + n * step
    value = min(self.high, max(self.low, value))
    if self.kind == 'integer':
      return int(round(value))
    # 0.1 + 2 * 0.1: no 0.30000000000000004 in people's configurations
    return float(f"{value:.12g}") if step is not None else float(f"{value:.6g}")
