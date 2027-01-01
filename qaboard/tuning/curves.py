"""
Curves: a vector or a matrix (a tone curve, gains per frequency band, a lens-shading grid, a color matrix) that `qa optimize`
tunes as a whole. The search moves a few knobs; `run()` gets the whole vector, under the parameter's name.

A knob is a point *on* the curve: what it says is what happens there ("20% up at entry 16"), and between points the
change is interpolated with monotone cubics (PCHIP), that never overshoot: the curve stays within `around` of the current
one. All the knobs at 0 give the current value back, exactly. Why points, and not Bezier curves, splines' coefficients or cosines:
docs/design/auto-tuning.md, "Curves".

How a point moves the curve:
- `change: gain` multiplies it (values that are all of one sign: a zero stays a zero), `change: offset` adds to it.
- a curve that only goes up (or down) stays so: points move at most half way to their neighbors, and the values in between
  follow with a monotone function *of the values*. No set of knobs is refused, nor makes flat parts that weren't there.
- without a current value (`size`, `min`, `max`), points are the curve's values.
What goes between the points, or instead of them, is people's choice (`curve:`), the knobs' meaning is the same:
- `linear`, `cubic` (natural splines): through the points too.
- `bezier`, `bspline`: the points are control points, evenly spaced, that pull the change toward them. They are never beyond the
  control points, and go up when these do.
- `tone`: mid-tones and contrast, two functions of the values that keep their order and their ends.
- `basis`: the project's own vectors, the knobs say how much of each.
Small vectors (weights, a 3x3 color matrix) have a knob per entry, `points: each`.

The web app computes the same, for its form's preview: webapp/src/components/tuning/curves.js. Same answers on
tests/fixtures/curves.json.
"""
from __future__ import annotations

import difflib
import math
from typing import Any

import numpy as np

from .knobs import Knob

DEFAULT_AROUND = 0.3
DEFAULT_POINTS = 4             # for a vector
DEFAULT_MONOTONIC_POINTS = 5   # a tone curve needs one more, for its shadows
DEFAULT_GRID_POINTS = 3        # for each axis of a matrix
# `points: each` is the default up to that many entries, and refused above MAX_KNOBS
EACH_VECTOR, EACH_MATRIX = 5, 9
MAX_KNOBS = 32
# a table this long that only goes up is a tone curve or the like: it stays so unless people say `monotonic: false`
AUTO_MONOTONIC = 16
# Whole numbers up to there are reals written short ([1, 0, 0]: a color matrix). In a long table that goes above CODES, they are codes.
# Anything else, people say: a threshold of 70.4 crashes what reads integers, and rounding gains loses what the search finds
REALS, CODES = 2, 32
# how far a point goes toward its neighbor in a monotonic curve. Below one half: they never meet
HALF_WAY = 0.48

# what the web app calls them: CURVE_FAMILIES in curves.js
FAMILIES = ('smooth', 'linear', 'cubic', 'bezier', 'bspline', 'tone', 'basis')
CONTROL_POINTS = ('bezier', 'bspline')
POINTLESS = ('tone', 'basis')
# mid-tones at 1 or a slope of 0 would be a flat curve
MAX_TONE, SCRATCH_TONE = 0.9, 0.8

KEYS = ('value', 'size', 'shape', 'curve', 'points', 'around', 'min', 'max', 'step', 'integer', 'monotonic', 'change', 'fixed_ends', 'keep_sum', 'log', 'basis')
# params()'s other fields say nothing of the curve's form
IGNORED = ('name', 'key', 'type', 'unit', 'description', 'default', 'group', 'source', 'structural', 'readonly', 'categories')


def _is_number(v: Any) -> bool:
  return not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(v)


def _is_count(v: Any) -> bool:
  return _is_number(v) and v == int(v)


def _half_up(x):
  """Rounds like JavaScript"""
  return np.floor(np.asarray(x, dtype=float) + 0.5)


def _digits(x: float, digits: int = 6) -> float:
  return float(f"{x:.{digits}g}") + 0.0  # no -0.0


def _shape_of(value: Any) -> list[int] | None:
  """[n] or [rows, columns], or None for what isn't a vector nor a matrix of numbers"""
  if not isinstance(value, (list, tuple)) or not value:
    return None
  if all(_is_number(v) for v in value):
    return [len(value)]
  if all(isinstance(row, (list, tuple)) and len(row) == len(value[0]) and row and all(_is_number(v) for v in row) for row in value):
    return [len(value), len(value[0])]
  return None


def _axes(shape: list[int]) -> list[int]:
  """The axes along which the value changes: [1, 9] is a vector"""
  return [i for i, n in enumerate(shape) if n > 1]


def _direction(flat: np.ndarray) -> str | None:
  steps = np.diff(flat)
  if flat[0] == flat[-1]:
    return None
  return 'increasing' if np.all(steps >= 0) else 'decreasing' if np.all(steps <= 0) else None


def from_description(description: dict[str, Any], spec: dict[str, Any] | None = None) -> dict[str, Any]:
  """
  A curve's spec from what params() says of a parameter with a `shape` (qaboard/params_contract.py): its value, bounds and step, and
  whether its entries are integers. What the configuration says (`spec`) wins.
  """
  default = {k: description[k] for k in ('value', 'min', 'max', 'step', 'curve', 'basis') if description.get(k) is not None}
  if default.get('value') is None and description.get('shape'):
    default['shape'] = list(description['shape'])
  if description.get('type') in ('Integer', 'Real'):
    default['integer'] = description['type'] == 'Integer'
  # who chooses another kind of curve, or its points, doesn't have to undo the project's choice
  spec = spec or {}
  if spec.get('curve') not in (None, 'basis') or spec.get('points') is not None:
    default.pop('basis', None)
    if default.get('curve') in POINTLESS:
      del default['curve']
  if spec.get('basis') is not None:
    default.pop('curve', None)
  return {**default, **spec}


def check_curve(name: str, spec: Any) -> list[str]:
  """What's wrong with a curve, for people. The web app has the same messages."""
  at = f"`{name}`"
  if not isinstance(spec, dict):
    return [f"{at} is a curve: give its settings as a mapping, like `{{type: Curve, points: 4, around: 0.2}}`."]
  spec = {k: v for k, v in spec.items() if v is not None}
  unknown = [k for k in spec if k not in KEYS and k not in IGNORED]
  if unknown:
    close = difflib.get_close_matches(str(unknown[0]), KEYS, 1)
    return [f"{at} has an unknown setting `{unknown[0]}`{f': did you mean `{close[0]}`?' if close else '.'} A curve has: {', '.join(KEYS)}."]

  # the value, or its size
  value, shape = spec.get('value'), spec.get('shape')
  if value is not None:
    current_shape = _shape_of(value)
    if current_shape is None:
      return [f"{at}'s `value` must be a list of numbers, or a matrix: a list of rows with as many numbers each."]
    if shape is not None and (not isinstance(shape, (list, tuple)) or [n for n in shape if n != 1] != [n for n in current_shape if n != 1]):
      return [f"{at}'s `value` has a shape of {current_shape}, not {_py(shape)}."]
    if 'size' in spec and spec['size'] != math.prod(current_shape):
      return [f"{at}'s `value` has {math.prod(current_shape)} entries, not {_py(spec['size'])}."]
    if 'log' in spec and spec['log']:
      return [f"{at} uses `log`, which is for curves without a current `value`: `change: gain` already moves small and large values alike."]
  else:
    if shape is None:
      if 'size' not in spec:
        return [f"{at} is a curve: give its current `value`, or its `size` with `min` and `max` to search it from scratch."]
      shape = [spec['size']]
    if not isinstance(shape, (list, tuple)) or not 1 <= len(shape) <= 2 or not all(_is_count(n) and n >= 1 for n in shape):
      return [f"{at} must be a vector (`size: 64`) or a matrix (`shape: [13, 17]`), not {_py(shape)}."]
    current_shape = [int(n) for n in shape]
  count = math.prod(current_shape)
  if count < 2:
    return [f"{at} has a single entry: tune it as a number."]
  axes = _axes(current_shape)

  problem = _check_family(at, spec, current_shape, axes)
  if problem:
    return [problem]
  family = _family(spec)

  low, high = spec.get('min'), spec.get('max')
  for key in ('min', 'max', 'step', 'around'):
    if key in spec and not _is_number(spec[key]):
      return [f"{at}'s `{key}` must be a number, not {_py(spec[key])}."]
  for key in ('integer', 'fixed_ends', 'keep_sum', 'log'):
    if key in spec and not isinstance(spec[key], bool):
      return [f"{at}'s `{key}` must be `true` or `false`, not {_py(spec[key])}."]
  if low is not None and high is not None and low >= high:
    return [f"{at}'s `min` ({_py(low)}) must be smaller than its `max` ({_py(high)})."]
  if 'step' in spec and spec['step'] <= 0:
    return [f"{at}'s `step` must be above 0."]
  if value is None:
    if low is None or high is None:
      return [f"{at} has no current `value`: give the `min` and `max` of its entries."]
    for key in ('around', 'change'):
      if key in spec:
        return [f"{at} uses `{key}`, which needs its current `value`."]
    if spec.get('log') and low <= 0:
      return [f"{at} uses `log`, so its `min` ({_py(low)}) must be above 0."]

  change = spec.get('change')
  flat = None if value is None else np.array(value, dtype=float).ravel()
  if flat is not None:
    if change not in (None, 'gain', 'offset'):
      return [f"{at}'s `change` must be `gain` (the points multiply the curve) or `offset` (they add to it), not {_py(change)}."]
    change = 'gain' if family == 'tone' else change or _change_of(spec, flat)
    around = spec.get('around', DEFAULT_AROUND)
    if around <= 0:
      return [f"{at}'s `around` must be above 0, like 0.2 for 20% around the current curve."]
    if family == 'tone' and around > MAX_TONE:
      return [f"{at}'s `around` is at most {MAX_TONE} with `curve: tone`, not {_py(around)}."]
    if change == 'gain' and around > 1:
      return [f"{at}'s `around` is at most 1 (from nothing to twice the current values), not {_py(around)}: use `change: offset` to go further."]
    if change == 'gain' and family != 'tone' and not flat.any():
      return [f"{at} is all zeros, which a gain can't change: use `change: offset`."]
    if change == 'offset' and not flat.any() and (low is None or high is None):
      return [f"{at} is all zeros: give `min` and `max`, so that `around` means something."]

  # monotonic
  monotonic = spec.get('monotonic')
  if monotonic not in (None, True, False, 'increasing', 'decreasing') or (monotonic is not None and not isinstance(monotonic, (bool, str))):
    return [f"{at}'s `monotonic` must be `true`, `false`, `increasing` or `decreasing`, not {_py(monotonic)}."]
  if monotonic and len(axes) != 1:
    return [f"{at} is a matrix: `monotonic` is for vectors."]
  if monotonic and flat is not None:
    direction = _direction(flat)
    if direction is None or monotonic not in (True, direction):
      return [f"{at} is `monotonic`, and its current value isn't{f' {monotonic}' if isinstance(monotonic, str) else ''}: fix it, or remove `monotonic`."]
  is_monotonic = bool(monotonic) or (monotonic is None and flat is not None and _auto_monotonic(flat, axes))
  if family == 'tone' and (monotonic is False or flat is not None and _direction(flat) is None):
    return [f"{at} uses `curve: tone`, which is for curves that only go up, or down{': remove `monotonic: false`' if monotonic is False else ', and its current value is not one'}."]
  if family == 'cubic' and is_monotonic:
    return [f"{at} only goes up or down, and `curve: cubic` can overshoot between its points: use `curve: smooth`, or say `monotonic: false`."]

  # the points
  points = spec.get('points')
  lengths = [current_shape[i] for i in axes]
  if points is None or points == 'each':
    each = _is_each(spec, count, axes)
    if each and count > MAX_KNOBS:
      return [f"{at} has {count} entries: `points: each` is for {MAX_KNOBS} at most. Give a number of points, like `points: {DEFAULT_POINTS}`."]
  else:
    each = False
    if len(axes) == 1:
      if isinstance(points, (list, tuple)):
        problem = _check_positions(points, lengths[0])
      else:
        problem = None if _is_count(points) and 1 <= points <= lengths[0] else f"must be from 1 to its {lengths[0]} entries"
      if problem:
        return [f"{at}'s `points`, {_py(points)}, {problem}."]
    else:
      pair = points if isinstance(points, (list, tuple)) else [points, points]
      if len(pair) != 2:
        return [f"{at} is a matrix: `points` is a number, or one for its rows and one for its columns, like `[3, 4]`, not {_py(points)}."]
      for n, length in zip(pair, lengths):
        problem = _check_positions(n, length) if isinstance(n, (list, tuple)) else None if _is_count(n) and 1 <= n <= length else f"must be from 1 to its {length} entries"
        if problem:
          return [f"{at}'s `points`, {_py(n)}, {problem}."]
    if is_monotonic and flat is not None and isinstance(points, (list, tuple)):
      for a, b in zip(points, points[1:]):
        if flat[a] == flat[b]:
          return [f"{at} has the same value at entries {a} and {b}: a monotonic curve can't move them apart, keep one in `points`."]
  if spec.get('fixed_ends'):
    if len(axes) != 1:
      return [f"{at} is a matrix: `fixed_ends` is for vectors."]
    if value is None and not is_monotonic:
      return [f"{at} uses `fixed_ends`: without a current `value`, it needs `monotonic`, which says the ends are its `min` and `max`."]
    if isinstance(points, (list, tuple)) and (points[0] != 0 or points[-1] != lengths[0] - 1):
      return [f"{at} uses `fixed_ends`: its `points` must include its first and last entries, 0 and {lengths[0] - 1}."]
  if value is None and is_monotonic and family not in POINTLESS and points is not None and (points == 1 or isinstance(points, (list, tuple)) and len(points) == 1):
    return [f"{at} is `monotonic`: give it 2 `points` at least."]
  if spec.get('keep_sum'):
    if not each:
      return [f"{at} uses `keep_sum`, which needs `points: each`."]
    if value is None or is_monotonic:
      return [f"{at} uses `keep_sum`, which needs a current `value` that isn't `monotonic`."]
  if spec.get('integer') and (flat is not None and np.any(flat != np.floor(flat)) or spec.get('step', 1) != int(spec.get('step', 1))):
    return [f"{at} says `integer: true`, and its {'current value' if flat is not None and np.any(flat != np.floor(flat)) else '`step`'} isn't made of whole numbers."]
  if spec.get('integer') is None and _guessed_integer(flat, spec) is None:
    return [f"{at} has only whole numbers: say `integer: true` if your code needs them whole, else `integer: false`."]
  curve = Curve(name, _normalized(spec))
  if not curve.knobs():
    return [f"{at} has nothing to tune: `min`, `max` or `fixed_ends` leave no room to its {'knobs' if family in POINTLESS else 'points'}."]
  if len(curve.knobs()) > MAX_KNOBS:
    return [f"{at} would have {len(curve.knobs())} knobs: {MAX_KNOBS} at most, and a search finds more with under 10. Use fewer {'vectors' if family == 'basis' else '`points`'}."]
  return []


def _family(spec: dict[str, Any]) -> str:
  return spec.get('curve') or ('basis' if spec.get('basis') is not None else 'smooth')


def _is_each(spec: dict[str, Any], count: int, axes: list[int]) -> bool:
  """Whether each entry has its knob. Who chooses what goes between points wants points"""
  if spec.get('points') is None:
    return _family(spec) == 'smooth' and count <= (EACH_MATRIX if len(axes) == 2 else EACH_VECTOR)
  return spec['points'] == 'each'


def _change_of(spec: dict[str, Any], flat: np.ndarray) -> str:
  """People's vectors are usually differences between tables (principal components): they add up"""
  return spec.get('change') or ('offset' if _family(spec) == 'basis' else _default_change(flat))


def _check_family(at: str, spec: dict[str, Any], shape: list[int], axes: list[int]) -> str | None:
  family, points = _family(spec), spec.get('points')
  if family not in FAMILIES:
    return f"{at}'s `curve` must be one of {', '.join(FAMILIES)}, not {_py(family)}."
  if spec.get('basis') is not None:
    if family != 'basis':
      return f"{at} has its own `basis`: remove `curve: {family}`, or the `basis`."
    basis = spec['basis']
    of = f"{math.prod(shape)} numbers" if len(shape) == 1 else f"{shape[0]} rows of {shape[1]} numbers"
    if not isinstance(basis, (list, tuple)) or not basis or any(_shape_of(b) != shape for b in basis):
      return f"{at}'s `basis` must be a list of vectors like its value: {of} each."
    for i, vector in enumerate(basis):
      if not np.any(np.array(vector, dtype=float)):
        return f"{at}'s `basis` has only zeros in its vector {i + 1}: it changes nothing."
    if spec.get('value') is None:
      return f"{at} uses `basis`, which needs its current `value`."
    if spec.get('fixed_ends'):
      return f"{at} uses `fixed_ends` with its own `basis`: give vectors that are 0 at both ends instead."
  elif family == 'basis':
    return f"{at} uses `curve: basis`: give the `basis`, a list of vectors like its value."
  if family in POINTLESS and points is not None:
    return f"{at} uses `curve: {family}`, which has no points: remove `points`."
  if family == 'tone':
    if len(axes) != 1:
      return f"{at} is a matrix: `curve: tone` is for vectors."
    if spec.get('change') is not None:
      return f"{at} uses `curve: tone`: remove `change`, it has its own."
  if family in CONTROL_POINTS:
    if isinstance(points, (list, tuple)) and (len(axes) == 1 or any(isinstance(n, (list, tuple)) for n in points)):
      return f"{at} uses `curve: {family}`, whose control points are evenly spaced: say how many `points`, not where."
  if family != 'smooth' and points == 'each':
    return f"{at} uses `points: each`, which moves each entry on its own: remove `curve: {family}`."
  return None


def _py(value: Any) -> str:
  """A value in a message: short, and like the web app writes it"""
  import json
  if isinstance(value, float) and value == int(value):
    value = int(value)
  text = value if isinstance(value, str) else json.dumps(value, default=str)
  return text if len(text) <= 40 else f"{text[:38]}…"


def _check_positions(positions: Any, length: int) -> str | None:
  if len(positions) < 1 or not all(_is_count(p) and 0 <= p < length for p in positions):
    return f"must be entries of the curve, from 0 to {length - 1}"
  if any(a >= b for a, b in zip(positions, positions[1:])):
    return "must be in increasing order"
  return None


def _default_change(flat: np.ndarray) -> str:
  """A gain keeps the curve's form and its zeros: for values of one sign. A matrix around 0 (a color matrix) is moved by offsets"""
  one_sign = np.all(flat >= 0) or np.all(flat <= 0)
  zeros = int(np.sum(flat == 0))
  # (in a few entries, a zero is a value people tune. In a long table it's usually its start, that must stay)
  return 'gain' if one_sign and zeros < (len(flat) / 2 if len(flat) > EACH_MATRIX else 1) else 'offset'


def _guessed_integer(flat: np.ndarray | None, spec: dict[str, Any]) -> bool | None:
  """Whether entries are integers, when the spec doesn't say. None: it can't be told"""
  whole = [float(v) for v in (flat if flat is not None else (spec['min'], spec['max']))]
  if any(v != math.floor(v) for v in whole):
    return False
  if spec.get('step') is not None:
    return spec['step'] == int(spec['step'])
  if flat is None:
    return False if spec['max'] - spec['min'] <= REALS else None
  top = max(abs(v) for v in whole)
  return False if top <= REALS else True if len(whole) >= AUTO_MONOTONIC and top >= CODES else None


def _auto_monotonic(flat: np.ndarray, axes: list[int]) -> bool:
  return len(axes) == 1 and len(flat) >= AUTO_MONOTONIC and _direction(flat) is not None


def _even_positions(n: int, length: int) -> list[int]:
  if n == 1:
    return [(length - 1) // 2]
  return sorted({int(_half_up(i * (length - 1) / (n - 1))) for i in range(n)})


def _monotonic_positions(n: int, flat: np.ndarray) -> list[int]:
  """
  Half way between points evenly spaced along the entries and along the values: a tone curve rises fast in the shadows, that even
  points would leave to one of them
  """
  if n == 1:
    return [(len(flat) - 1) // 2]
  up = flat if flat[-1] > flat[0] else -flat
  positions = []
  for i in range(n):
    even = i * (len(flat) - 1) / (n - 1)
    by_value = len(flat) - 1 if i == n - 1 else 0 if i == 0 else int(np.argmax(up >= up[0] + (up[-1] - up[0]) * i / (n - 1)))
    position = int(_half_up((even + by_value) / 2))
    # points with the same value couldn't move
    if not positions or up[position] > up[positions[-1]]:
      positions.append(position)
  return positions


def _count(n: Any, length: int) -> int:
  return min(length, int(n) if n is not None else DEFAULT_GRID_POINTS)


def _control_positions(family: str, n: int, length: int, by_value: np.ndarray | None = None) -> list[int]:
  """
  The entry where each control point acts most, to name and show it. When the curve is changed as a function of its values
  (`by_value`: it's monotonic), control points are evenly spaced along the values.
  """
  if n == 1:
    return [(length - 1) // 2]
  if by_value is None:
    positions = [int(_half_up(c * (length - 1))) for c in _centers(family, n)]
  else:
    up = by_value if by_value[-1] > by_value[0] else -by_value
    positions = [int(np.argmax(up >= up[0] + (up[-1] - up[0]) * c)) for c in _centers(family, n)]
    positions[-1] = length - 1
  # each its own
  for i in range(1, n):
    positions[i] = max(positions[i], positions[i - 1] + 1)
  for i in range(n - 1, -1, -1):
    positions[i] = min(positions[i], length - n + i)
  return positions


def _normalized(spec: dict[str, Any]) -> dict[str, Any]:
  """The spec with its defaults, as JSON: `Curve.describe()`, what the web app decodes from. The spec was checked."""
  spec = {k: v for k, v in spec.items() if v is not None and k in KEYS}
  value = spec.get('value')
  shape = _shape_of(value) if value is not None else [int(n) for n in spec.get('shape') or [spec['size']]]
  assert shape is not None
  axes = _axes(shape)
  lengths = [shape[i] for i in axes]
  flat = None if value is None else np.array(value, dtype=float).ravel()

  monotonic = spec.get('monotonic')
  if flat is not None:
    if monotonic or (monotonic is None and _auto_monotonic(flat, axes)):
      monotonic = _direction(flat)
  elif monotonic is True:
    monotonic = 'increasing'
  monotonic = monotonic or None

  points = spec.get('points')
  count = math.prod(shape)
  family = _family(spec)
  if family == 'tone':
    monotonic = monotonic or ('increasing' if flat is None else _direction(flat))
  each = _is_each(spec, count, axes)
  if each:
    positions = [list(range(n)) for n in lengths]
  elif family in POINTLESS:
    positions = []
  elif len(axes) == 1:
    if isinstance(points, (list, tuple)):
      positions = [[int(p) for p in points]]
    else:
      # (a B-spline of 4 is a Bezier curve)
      default = (DEFAULT_MONOTONIC_POINTS if monotonic else DEFAULT_POINTS) + (family == 'bspline')
      n = min(lengths[0], int(points) if points is not None else default)
      positions = [_control_positions(family, n, lengths[0], flat if monotonic else None) if family in CONTROL_POINTS
                   else _monotonic_positions(n, flat) if monotonic and flat is not None else _even_positions(n, lengths[0])]
  else:
    pair = points if isinstance(points, (list, tuple)) else [points, points]
    positions = [[int(i) for i in n] if isinstance(n, (list, tuple)) else (_control_positions(family, _count(n, length), length) if family in CONTROL_POINTS else _even_positions(_count(n, length), length))
                 for n, length in zip(pair, lengths)]

  step, integer = spec.get('step'), spec.get('integer')
  if integer is None:
    integer = bool(_guessed_integer(flat, spec))
  high = spec.get('max')
  if high is None and integer and monotonic and flat is not None:
    # codes on 8, 10, 12 bits...: going above the largest would overflow in people's code. `max` says otherwise
    high = int(flat.max())
  described: dict[str, Any] = {
    "value": value, "shape": shape, "curve": family, "positions": positions, "each": each,
    "min": spec.get('min'), "max": high, "step": step, "integer": integer,
    "monotonic": monotonic, "fixed_ends": spec.get('fixed_ends', False),
  }
  if flat is not None:
    change = None if family == 'tone' else _change_of(spec, flat)
    top = float(np.max(np.abs(flat)))
    described.update({
      "change": change, "around": spec.get('around', DEFAULT_AROUND),
      # what an offset of 1 is: the largest value
      "scale": None if change != 'offset' else top or float(spec['max'] - spec['min']) / 2,
      "keep_sum": spec.get('keep_sum', False),
    })
  else:
    described["log"] = spec.get('log', False)
  if family == 'basis':
    # the largest number of all is 1: knobs say by how much they change the curve at most, and vectors keep their proportions
    vectors = np.array([np.array(b, dtype=float).ravel() for b in spec['basis']])
    described["basis"] = [[_digits(v) for v in b] for b in vectors / np.max(np.abs(vectors))]
  return described


def parse_curve(name: str, spec: dict[str, Any]) -> Curve:
  """The curve of a spec. Raises ValueError with what's wrong (check_curve)."""
  errors = check_curve(name, spec)
  if errors:
    raise ValueError(errors[0])
  return Curve(name, _normalized(spec))


def pchip(x: np.ndarray, y: np.ndarray, at: np.ndarray) -> np.ndarray:
  """
  Monotone cubic interpolation through (x, y), like scipy's PchipInterpolator: between two points it stays between their values.
  The values of the first and last points go on outside of them.
  """
  x, y, at = np.asarray(x, dtype=float), np.asarray(y, dtype=float), np.clip(np.asarray(at, dtype=float), x[0], x[-1])
  if len(x) == 1:
    return np.full(at.shape, y[0])
  h = np.diff(x)
  slope = np.diff(y) / h
  if len(x) == 2:
    return y[0] + slope[0] * (at - x[0])
  d = np.zeros(len(x))
  for i in range(1, len(x) - 1):
    if slope[i - 1] * slope[i] > 0:
      w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
      d[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i])
  d[0], d[-1] = _end_slope(h[0], h[1], slope[0], slope[1]), _end_slope(h[-1], h[-2], slope[-1], slope[-2])
  i = np.clip(np.searchsorted(x, at, side='right') - 1, 0, len(x) - 2)
  t = at - x[i]
  c = (3 * slope[i] - 2 * d[i] - d[i + 1]) / h[i]
  b = (d[i] + d[i + 1] - 2 * slope[i]) / h[i] ** 2
  return y[i] + t * (d[i] + t * (c + t * b))


def _end_slope(h0: float, h1: float, s0: float, s1: float) -> float:
  d = ((2 * h0 + h1) * s0 - h0 * s1) / (h0 + h1)
  if d * s0 <= 0:
    return 0.0
  if s0 * s1 <= 0 and abs(d) > 3 * abs(s0):
    return 3 * s0
  return d


def _knots(n: int) -> tuple[int, list[float]]:
  """The degree and the knots of a cubic B-spline of n control points over [0, 1], that ends on the first and the last"""
  degree = min(3, n - 1)
  inside = n - degree
  return degree, [0.0] * degree + [i / inside for i in range(inside + 1)] + [1.0] * degree


def _centers(family: str, n: int) -> list[float]:
  """Where the control points are along [0, 1]: with these values the curve is a straight line"""
  if family == 'bezier':
    return [i / (n - 1) for i in range(n)]
  degree, knots = _knots(n)
  return [sum(knots[i + 1:i + degree + 1]) / degree for i in range(n)]


def control_weights(family: str, n: int, u: np.ndarray) -> np.ndarray:
  """How much of each of the n control points there is at `u`, within [0, 1]: a row per u, positive numbers whose sum is 1"""
  u = np.clip(np.asarray(u, dtype=float), 0.0, 1.0)
  if n == 1:
    return np.ones((len(u), 1))
  # both by degrees, from a constant per interval: a Bezier curve is a B-spline with a single interval
  degree, knots = _knots(n) if family == 'bspline' else (n - 1, [0.0] * n + [1.0] * n)
  last = len(knots) - degree - 2
  interval = np.array([max(i for i in range(degree, last + 1) if knots[i] <= v) for v in u], dtype=int) if family == 'bspline' else np.full(len(u), degree)
  weights = np.zeros((len(u), len(knots) - 1))
  weights[np.arange(len(u)), interval] = 1.0
  for d in range(1, degree + 1):
    following = np.zeros_like(weights)
    for i in range(len(knots) - 1 - d):
      left, right = knots[i + d] - knots[i], knots[i + d + 1] - knots[i + 1]
      if left > 0:
        following[:, i] += (u - knots[i]) / left * weights[:, i]
      if right > 0:
        following[:, i] += (knots[i + d + 1] - u) / right * weights[:, i + 1]
    weights = following
  return weights[:, :n]


def natural_cubic(x: np.ndarray, y: np.ndarray, at: np.ndarray) -> np.ndarray:
  """The smoothest curve through (x, y), its second derivative goes on at the points. It may go beyond them"""
  x, y, at = np.asarray(x, dtype=float), np.asarray(y, dtype=float), np.asarray(at, dtype=float)
  n = len(x)
  if n < 3:
    return pchip(x, y, at)
  h, slope = np.diff(x), np.diff(y) / np.diff(x)
  # the second derivatives: 0 at both ends
  diagonal, right = 2 * (h[:-1] + h[1:]), 6 * np.diff(slope)
  for i in range(1, n - 2):
    w = h[i] / diagonal[i - 1]
    diagonal[i] -= w * h[i]
    right[i] -= w * right[i - 1]
  m = np.zeros(n)
  for i in range(n - 3, -1, -1):
    m[i + 1] = (right[i] - h[i + 1] * m[i + 2]) / diagonal[i]
  # flat outside of the points, like the others
  at = np.clip(at, x[0], x[-1])
  i = np.clip(np.searchsorted(x, at, side='right') - 1, 0, n - 2)
  a, b = x[i + 1] - at, at - x[i]
  return (m[i] * a ** 3 + m[i + 1] * b ** 3) / (6 * h[i]) + (y[i] / h[i] - m[i] * h[i] / 6) * a + (y[i + 1] / h[i] - m[i + 1] * h[i] / 6) * b


def through(family: str, x: Any, y: Any, at: np.ndarray) -> np.ndarray:
  """The curve of these points at `at`. Control points are evenly spaced from the first `x` to the last: their own are not read"""
  if len(x) == 1:
    return np.full(np.shape(at), float(y[0]))
  if family == 'linear':
    return np.interp(at, x, y)
  if family == 'cubic':
    return natural_cubic(x, y, at)
  if family in CONTROL_POINTS:
    return control_weights(family, len(y), (np.asarray(at, dtype=float) - x[0]) / (x[-1] - x[0])) @ np.asarray(y, dtype=float)
  return pchip(x, y, at)


def tone(t: np.ndarray, midtones: float, contrast: float) -> np.ndarray:
  """
  From [0, 1] to itself, always going up: a gamma that puts the middle at 0.5 * (1 + midtones), then an S around the middle
  whose slope there is 1 + contrast
  """
  t = np.clip(t, 0.0, 1.0) ** (math.log(0.5 * (1 + midtones)) / math.log(0.5))
  a, b = t ** (1 + contrast), (1 - t) ** (1 + contrast)
  return a / (a + b)


class Curve:
  """A vector or a matrix, and the knobs that change it. Made by `parse_curve`; `described` is its JSON (`describe`)."""
  def __init__(self, name: str, described: dict[str, Any]):
    self.name = name
    self.described = described
    value = described['value']
    self.flat = None if value is None else np.array(value, dtype=float).ravel()
    self.shape: list[int] = described['shape']
    self.axes = _axes(self.shape)
    self.family = described['curve']
    self._points = self._reach()

  # ---- the knobs

  def _bounds(self) -> tuple[float, float]:
    """What entries may be. The project's current values are never refused, whatever `min` and `max` say"""
    low = -math.inf if self.described['min'] is None else float(self.described['min'])
    high = math.inf if self.described['max'] is None else float(self.described['max'])
    if self.flat is not None:
      low, high = min(low, float(self.flat.min())), max(high, float(self.flat.max()))
    return low, high

  def _current(self, at: list[int]) -> list[float]:
    """The values that the points move. Of a monotonic curve, control points are evenly spaced values"""
    assert self.flat is not None
    if self.family not in CONTROL_POINTS or not self.described['monotonic'] or len(at) == 1:
      return [float(self.flat[i]) for i in at]
    first, last = float(self.flat[0]), float(self.flat[-1])
    return [first + c * (last - first) for c in _centers(self.family, len(at))]

  def _reach(self) -> list[dict[str, Any]]:
    """Each point: {name, at: its entry (flat), low, high, moves: whether it's a knob}"""
    d, flat = self.described, self.flat
    positions = d['positions']
    if self.family == 'tone':
      reach = SCRATCH_TONE if flat is None else d['around']
      return [{"name": f"{self.name}[{what}]", "at": None, "low": -reach, "high": reach, "moves": True} for what in ('midtones', 'contrast')]
    if self.family == 'basis':
      reach = _digits(d['around'] * (1 if d['change'] == 'gain' else d['scale']))
      return [{"name": f"{self.name}[basis {i + 1}]", "at": None, "low": -reach, "high": reach, "moves": True} for i in range(len(d['basis']))]
    if len(self.axes) == 1:
      entries = [(p, f"[{p}]") for p in positions[0]]
    else:
      entries = [(r * self.shape[1] + c, f"[{r},{c}]") for r in positions[0] for c in positions[1]]
    if len(entries) == 1:
      entries = [(entries[0][0], '[level]')]
    last = math.prod(self.shape) - 1
    fixed = {0, last} if d['fixed_ends'] else set()
    if flat is None:
      bounds = (0.0, 1.0) if d['monotonic'] else (d['min'], d['max'])
      return [{"name": f"{self.name}{label}", "at": at, "low": bounds[0], "high": bounds[1], "moves": at not in fixed} for at, label in entries]

    low, high = self._bounds()
    around = d['around']
    if d['keep_sum']:
      # the largest entry of each row takes what the others lose
      columns = self.shape[-1] if len(self.axes) == 2 else len(flat)
      fixed |= {row * columns + int(np.argmax(np.abs(flat[row * columns:(row + 1) * columns]))) for row in range(len(flat) // columns)}
    points = []
    current = self._current([at for at, _ in entries])
    for i, (at, label) in enumerate(entries):
      v = current[i]
      # by how much the curve may move there
      unit = abs(v) if d['change'] == 'gain' else d['scale']
      down, up = min(around * unit, v - low), min(around * unit, high - v)
      if d['monotonic']:
        before = current[i - 1] if i > 0 else None
        after = current[i + 1] if i + 1 < len(entries) else None
        if d['monotonic'] == 'decreasing':
          before, after = after, before
        down = down if before is None else min(down, HALF_WAY * (v - before))
        up = up if after is None else min(up, HALF_WAY * (after - v))
      if d['change'] == 'gain':
        # a point on a zero doesn't move it, but moves what's around (not in a monotonic curve, which moves values)
        reach = (-around, around) if v == 0 and not d['monotonic'] and not d['each'] else (0.0, 0.0) if v == 0 else (-down / v, up / v) if v > 0 else (-up / -v, down / -v)
      else:
        reach = (-down, up)
      points.append({"name": f"{self.name}{label}", "at": at, "low": _digits(reach[0]), "high": _digits(reach[1]),
                     "moves": at not in fixed and reach[1] - reach[0] > 1e-9})
    return points

  def knobs(self) -> list[Knob]:
    """What the search moves. Around a current value they are 0 there: a gain (0.2: 20% more) or what is added"""
    value = None if self.flat is None else 0.0
    return [Knob(name=p['name'], kind='real', low=float(p['low']), high=float(p['high']), value=value, parameter=self.name,
                 log=bool(self.described.get('log')) and not self.described['monotonic'])
            for p in self._points if p['moves']]

  def describe(self) -> dict[str, Any]:
    """The curve as JSON, for the web app: `decode` of curves.js reads it"""
    return {**self.described, "knobs": [{k: p[k] for k in ('name', 'at', 'low', 'high')} for p in self._points if p['moves']]}

  # ---- from knobs to the value

  def decode(self, knobs: dict[str, float]) -> list:
    """The whole vector or matrix for these knobs. Those that aren't given stay where they are"""
    flat = self._from_scratch(knobs) if self.flat is None else self._around_current(knobs)
    return [[self._entry(v) for v in row] for row in flat.reshape(self.shape)] if len(self.shape) == 2 else [self._entry(v) for v in flat]

  def _entry(self, v: float) -> int | float:
    return int(v) if self.described['integer'] else float(v)

  def _rounded(self, flat: np.ndarray) -> np.ndarray:
    d = self.described
    low, high = self._bounds()
    step = d['step'] or (1 if d['integer'] else None)
    flat = np.clip(flat, low, high)
    if step is None:
      return np.array([_digits(v) for v in flat])
    origin = d['min'] or 0
    if d['integer'] and origin != math.floor(origin):
      origin = 0
    flat = np.array([_digits(v, 12) for v in origin + _half_up((flat - origin) / step) * step])
    return np.clip(flat, math.ceil(low) if math.isfinite(low) else low, math.floor(high) if math.isfinite(high) else high) if d['integer'] else np.clip(flat, low, high)

  def _interpolated(self, values: np.ndarray) -> np.ndarray:
    """The points' values, over all the entries"""
    positions = self.described['positions']
    if self.described['each']:
      return values
    if len(self.axes) == 1:
      return through(self.family, positions[0], values, np.arange(math.prod(self.shape)))
    rows, columns = self.shape
    grid = values.reshape(len(positions[0]), len(positions[1]))
    wide = np.array([through(self.family, positions[1], row, np.arange(columns)) for row in grid])
    return np.array([through(self.family, positions[0], wide[:, c], np.arange(rows)) for c in range(columns)]).T.ravel()

  def _around_current(self, knobs: dict[str, float]) -> np.ndarray:
    d, flat = self.described, self.flat
    assert flat is not None
    moves = np.array([float(knobs.get(p['name'], 0.0)) if p['moves'] else 0.0 for p in self._points])
    if not moves.any():
      return flat.copy()
    at = [p['at'] for p in self._points]
    gain = d['change'] == 'gain'
    if self.family == 'tone':
      first, last = float(flat.min()), float(flat.max())
      changed = first + (last - first) * tone((flat - first) / (last - first), *moves)
    elif self.family == 'basis':
      change = moves @ np.array(d['basis'])
      changed = flat * (1 + change) if gain else flat + change
      if d['monotonic']:
        # people's vectors can make it go back: half way between what only goes up from the left, and from the right
        sign = 1 if d['monotonic'] == 'increasing' else -1
        up = sign * changed
        changed = np.where(change == 0, flat, sign * (np.maximum.accumulate(up) + np.minimum.accumulate(up[::-1])[::-1]) / 2)
    elif d['monotonic'] and d['each']:
      changed = flat * (1 + moves) if gain else flat + moves
    elif d['monotonic']:
      current = np.array(self._current(at))
      moved = current * (1 + moves) if gain else current + moves
      # a function of the values: outside of the points, the change of the first and last go on
      by_value = np.argsort(current, kind='stable')
      x, y = current[by_value], moved[by_value]
      changed = np.where(flat < x[0], flat + y[0] - x[0], np.where(flat > x[-1], flat + y[-1] - x[-1], through(self.family, x, y, flat)))
    else:
      change = self._interpolated(moves)
      changed = flat * (1 + change) if gain else flat + change
    result = self._rounded(changed)
    # entries that don't move (but for the last digits of floats) keep their digits, whatever the step...
    result = np.where(np.abs(changed - flat) <= 1e-12 * np.max(np.abs(flat)), flat, result)
    if d['monotonic']:
      # ...and next to them, what was rounded still only goes up
      result = np.maximum.accumulate(result) if d['monotonic'] == 'increasing' else np.minimum.accumulate(result)
    if d['keep_sum']:
      columns = self.shape[-1] if len(self.axes) == 2 else len(flat)
      low, high = self._bounds()
      for start in range(0, len(flat), columns):
        row = slice(start, start + columns)
        largest = start + int(np.argmax(np.abs(flat[row])))
        rest = float(np.sum(flat[row])) - (float(np.sum(result[row])) - result[largest])
        result[largest] = min(high, max(low, _digits(rest, 12)))
    return result

  def _from_scratch(self, knobs: dict[str, float]) -> np.ndarray:
    d = self.described
    low, high = float(d['min']), float(d['max'])
    log = bool(d.get('log'))
    if log:
      low, high = math.log(low), math.log(high)
    points = self._points
    if self.family == 'tone':
      n = math.prod(self.shape)
      up = tone(np.arange(n) / (n - 1), *(float(knobs.get(p['name'], 0.0)) for p in points))
      flat = low + (up if d['monotonic'] == 'increasing' else 1 - up) * (high - low)
      return self._rounded(np.exp(flat) if log else flat)
    if d['monotonic']:
      # each point is a fraction of the way between those already placed: the ends first, then the middles. Any fractions give
      # a curve that only goes up, and 0.5 everywhere a straight line
      n = len(points)
      fraction = [float(knobs.get(p['name'], 0.5)) for p in points]
      up = [0.0] * n
      if d['fixed_ends']:
        up[0], up[-1] = 0.0, 1.0
      else:
        # the first in the lower half, the last in the upper one
        up[0], up[-1] = 0.5 * fraction[0], 0.5 + 0.5 * fraction[-1]
      parts = [(0, n - 1)]
      while parts:
        a, b = parts.pop()
        if b - a < 2:
          continue
        middle = (a + b) // 2
        up[middle] = up[a] + fraction[middle] * (up[b] - up[a])
        parts += [(a, middle), (middle, b)]
      values = np.array(up if d['monotonic'] == 'increasing' else [1 - u for u in up])
      values = low + values * (high - low)
    else:
      values = np.array([float(knobs.get(p['name'], math.exp((low + high) / 2) if log else (low + high) / 2)) if p['moves'] else d['min'] for p in points])
      values = np.log(values) if log else values
    flat = self._interpolated(values)
    return self._rounded(np.exp(flat) if log else flat)
