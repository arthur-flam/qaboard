"""
A knob: one number or one choice the search moves. A parameter is one knob, a curve is a few (curves.py).
Searches work in [0, 1], where every knob has the same size: `to_unit` and `from_unit` go there and back.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any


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
    if self.log:
      return (math.log(max(float(value), 1e-300)) - math.log(self.low)) / (math.log(self.high) - math.log(self.low))
    return (float(value) - self.low) / (self.high - self.low)

  def from_unit(self, unit: float) -> Any:
    """The closest value the knob can have"""
    unit = min(1.0, max(0.0, float(unit)))
    value = math.exp(math.log(self.low) + unit * (math.log(self.high) - math.log(self.low))) if self.log else self.low + unit * (self.high - self.low)
    step = self.step or (1 if self.kind == 'integer' else None)
    if step is not None:
      n = min((self.count or 1) - 1, max(0, round((value - self.low) / step)))
      value = self.low + n * step
    value = min(self.high, max(self.low, value))
    if self.kind == 'integer':
      return int(round(value))
    # 0.1 + 2 * 0.1: no 0.30000000000000004 in people's configurations
    return float(f"{value:.12g}") if step is not None else float(f"{value:.6g}")
