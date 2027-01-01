"""
The regions of inputs, by type: a box, an outline or a point of a picture, some time of a sound or a video, lines of a text (docs/design/data-pages.md).
What each type has is in one table, TYPES: for the SDK, for runs (run_annotations.py, matching.py) and for the server (backend/backend/inputs/regions.py), that imports this.
Only what it's made of: how runs about them are compared and what they're called is in matching.py.
"""
import json
import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, TypeGuard

BOX = ('x', 'y', 'w', 'h')
TIMES = ('start', 'end')
LINES = ('first_line', 'last_line')
# the size of the picture it was drawn on
SIZE = ('image_width', 'image_height')

MIN_POINTS = 3
MAX_POINTS = 1000
# seconds: 115 days, where floats still have the microseconds
MAX_TIME = 10_000_000


@dataclass(frozen=True)
class RegionType:
  """The keys of a type of regions"""
  # without them it isn't a region
  required: tuple[str, ...]
  # all of them or none: the box of an interval
  optional: tuple[str, ...] = ()
  # from the required ones, whatever is sent: the box around an outline
  computed: tuple[str, ...] = ()
  # said of it: they don't tell which region it is
  said: tuple[str, ...] = SIZE

  @property
  def place(self) -> tuple[str, ...]:
    """What tells which region it is: two with the same are the same one"""
    return (*self.required, *self.optional, *self.computed)

  @property
  def keys(self) -> tuple[str, ...]:
    return (*self.place, *self.said)


# A key that says less of the input than the others alone (an angle, a frame, a mask) comes with a new type: those that don't know it stop, instead of using too much of the input (knows_region)
TYPES = {
  # in the input's pixels as shown. Of a video: during all of it
  'bbox': RegionType(BOX),
  # [[x, y], ...], and the whole pixels around them
  'polygon': RegionType(('points',), computed=BOX),
  'point': RegionType(('x', 'y')),
  # in seconds, in the whole picture or in a box
  'interval': RegionType(TIMES, optional=BOX),
  # from 1, both included. `quote`: the start of what they said
  'lines': RegionType(LINES, said=('quote',)),
}
REGION_TYPES = tuple(TYPES)
# What tells which region it is, whatever its type. The digests of the annotations that runs got read it: with other keys, they aren't those that runs saved (run_annotations.DIGEST_VERSION)
PLACE = tuple(dict.fromkeys(key for kind in TYPES.values() for key in kind.place))
SAID = tuple(dict.fromkeys(key for kind in TYPES.values() for key in kind.said))


def _has_numbers(value: Mapping, keys: tuple[str, ...]) -> bool:
  return all(isinstance(value.get(key), (int, float)) and not isinstance(value.get(key), bool) for key in keys)

def is_box(value) -> TypeGuard[Mapping]:
  """{x, y, w, h}: where in the picture. Intervals can have one too"""
  return isinstance(value, Mapping) and _has_numbers(value, BOX)

def is_interval(value) -> TypeGuard[Mapping]:
  """{type: 'interval', start, end}, in seconds, and maybe a box"""
  return isinstance(value, Mapping) and value.get('type') == 'interval' and _has_numbers(value, TIMES)

def is_point(value) -> TypeGuard[Mapping]:
  """{type: 'point', x, y}: without a size"""
  return isinstance(value, Mapping) and value.get('type') == 'point' and _has_numbers(value, ('x', 'y'))

def is_lines(value) -> TypeGuard[Mapping]:
  """{type: 'lines', first_line, last_line} of a text, from 1, both included"""
  return isinstance(value, Mapping) and value.get('type') == 'lines' and _has_numbers(value, LINES)

def is_region(value) -> TypeGuard[Mapping]:
  """A box ({type?, x, y, w, h}), an outline (a box with points), a point, an interval or lines: else `input_region` is a project's own parameter"""
  return is_interval(value) or is_point(value) or is_lines(value) or (is_box(value) and value.get('type') not in ('interval', 'point', 'lines'))

def knows_region(value) -> bool:
  """Whether we know what the region is: a newer server can have other types, that say more than their box"""
  return isinstance(value, Mapping) and (value.get('type') or 'bbox') in REGION_TYPES


def place_of(region: Mapping) -> tuple:
  """What tells which region it is, to compare two of them: its type, then the values of its `place`. Of a type we don't know, its box"""
  kind = region.get('type') or 'bbox'
  known = TYPES[kind] if kind in REGION_TYPES else RegionType(BOX, computed=('points',))
  optional = known.optional if all(region.get(key) is not None for key in known.optional) else ()
  values = (region.get(key) for key in (*known.required, *optional, *known.computed))
  return (kind, *(json.dumps(value) if isinstance(value, (list, tuple)) else value for value in values if value is not None))


def type_of(region: Mapping) -> str:
  """What a region written without a `type` is, from what it has: {x, y, w, h}, {start, end}, {points}, {first_line, last_line}, or {x, y} alone, a point. Not with a `w` or an `h` that has no value: it's a box that misses it"""
  has = lambda keys: any(region.get(key) is not None for key in keys)  # noqa: E731
  if has(TIMES):
    return 'interval'
  if has(('points',)):
    return 'polygon'
  if has(LINES):
    return 'lines'
  return 'point' if region.get('x') is not None and region.get('y') is not None and 'w' not in region and 'h' not in region else 'bbox'


# ---------------------------------------------------------------------------- as we write them: the region is part of a run's parameters, so of its identity

def pixels(value, name: str = 'a coordinate') -> int | float:
  """A coordinate, to 1/100th of a pixel: 12 and not 12.0"""
  try:
    number = math.nan if isinstance(value, (bool, str)) else round(float(value), 2)
  except (TypeError, OverflowError):
    number = math.nan
  if not math.isfinite(number):
    raise ValueError(f"{name} must be a number, not {value!r}")
  return int(number) if number % 1 == 0 else number


def outline_of(points, read: Callable[[Any, str], int | float] = pixels) -> dict[str, Any]:
  """
  {points, x, y, w, h} of an outline: the box is the whole pixels around its points, so that code that crops a box (image[y:y+h, x:x+w]) crops an outline.
  Tools often close an outline with its first point again: it's left out, the same outline is written the same way. `read`: what makes a coordinate of a value, or refuses it.
  """
  if not isinstance(points, list | tuple) or not all(isinstance(point, list | tuple) and len(point) == 2 for point in points):
    raise ValueError("`points` must be a list of points, [[x, y], ...], in the input's pixels")
  # before reading each
  if len(points) > MAX_POINTS + 1:
    raise ValueError(f"An outline has at most {MAX_POINTS:,} points: {len(points):,} were sent")
  kept = [[read(value, f"points[{index}][{i}]") for i, value in enumerate(point)] for index, point in enumerate(points)]
  if len(kept) > 1 and kept[0] == kept[-1]:
    kept.pop()
  if not MIN_POINTS <= len(kept) <= MAX_POINTS:
    raise ValueError(f"An outline has {MIN_POINTS} to {MAX_POINTS:,} points: this one has {len(kept):,}")
  xs, ys = [x for x, _ in kept], [y for _, y in kept]
  if min(*xs, *ys) < 0:
    raise ValueError("This outline goes out of the picture: its points are at 0 or more")
  if min(xs) == max(xs) or min(ys) == max(ys):
    raise ValueError("This outline has no area: its points are on a line")
  x, y = math.floor(min(xs)), math.floor(min(ys))
  return {'points': kept, 'x': x, 'y': y, 'w': math.ceil(max(xs)) - x, 'h': math.ceil(max(ys)) - y}


def read_region(region: Mapping) -> dict[str, Any]:
  """
  A region as runs get it, always written the same way: {type: 'bbox', x, y, w, h} (the input's pixels), {type: 'interval', start, end} in seconds, with x, y, w, h when it has a box,
  {type: 'polygon', points, x, y, w, h}, {type: 'point', x, y} or {type: 'lines', first_line, last_line}. Without a `type`, its keys say which it is (type_of).
  Raises ValueError, that says what's wrong.
  """
  kind = region.get('type') or type_of(region)
  known = TYPES[kind] if kind in REGION_TYPES else TYPES['bbox']
  optional = known.optional if any(region.get(key) is not None for key in known.optional) else ()
  if missing := [key for key in (*known.required, *optional) if region.get(key) is None]:
    raise ValueError(f"{' and '.join(f'`{key}`' for key in missing)} {'is' if len(missing) == 1 else 'are'} missing: a region of type {kind} has {', '.join(known.required)}")
  written: dict[str, Any] = {'type': kind}
  if kind == 'polygon':
    return {**written, **outline_of(region['points'])}
  if kind == 'lines':
    for key in LINES:
      number = round(pixels(region[key], f"`{key}`"))
      if number != region[key]:
        raise ValueError(f"`{key}` must be a whole number, not {region[key]!r}")
      written[key] = number
    if not 1 <= written['first_line'] <= written['last_line']:
      raise ValueError(f"lines go from 1, and `last_line` can't be before `first_line`: {written['first_line']} to {written['last_line']}")
    return written
  if kind == 'interval':
    for key in TIMES:
      if not _has_numbers(region, (key,)) or not 0 <= region[key] <= MAX_TIME:
        raise ValueError(f"`{key}` must be a number of seconds from 0 to {MAX_TIME:,}, not {region[key]!r}")
      # always floats: 15.0 and not 15
      written[key] = round(float(region[key]), 6)
    if written['start'] >= written['end']:
      raise ValueError(f"`end` must be after `start`: {written['start']:g} to {written['end']:g} s is empty")
  for key in optional if kind == 'interval' else known.required:
    written[key] = pixels(region[key], f"`{key}`")
    if written[key] < 0 or (key in ('w', 'h') and not written[key]):
      raise ValueError(f"`{key}` must be {'more than 0' if key in ('w', 'h') else '0 or more'}, not {region[key]!r}")
  return written


def region_of(region) -> dict[str, Any] | None:
  """A region as runs get it (read_region). None for a whole input, and for what isn't a region"""
  if not isinstance(region, dict):
    return None
  try:
    return read_region(region)
  except ValueError:
    return None
