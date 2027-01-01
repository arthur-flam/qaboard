"""
Checks the regions of inputs that clients send: of an annotation (annotations.py), or of a member of a collection (collections.py). What each type has is in
qaboard/regions.py, that the SDK and runs read too. It raises what the caller gives as `error`: CollectionError, or its AnnotationError.
"""
from typing import TYPE_CHECKING, Optional, Tuple, Type

from qaboard.regions import BOX, LINES, MAX_TIME, REGION_TYPES, SIZE, TIMES, TYPES, outline_of, type_of
from qaboard.text_lines import MAX_QUOTE

if TYPE_CHECKING:
  from .collections import CollectionError

# images are never this big, and it stays far from integer overflows
MAX_COORDINATE = 1_000_000
MAX_LINE = 1_000_000_000


def clean_times(value: dict, current: Optional[dict], where: str, error: Type['CollectionError']) -> dict:
  """An interval's {start, end}, in seconds, 0 <= start < end, kept to the microsecond: those sent, else those of `current`"""
  times = {}
  for key in TIMES:
    item = value.get(key)
    if item is None:
      if current is None:
        raise error(f"`{where}.{key}` is required: an interval has a start and an end, in seconds from the start of the file", reason='invalid_region')
      item = current[key]
    # not NaN either: it's between no numbers
    if isinstance(item, bool) or not isinstance(item, (int, float)) or not 0 <= item <= MAX_TIME:
      raise error(f"`{where}.{key}` must be a number of seconds from 0 to {MAX_TIME:,}", reason='invalid_region')
    # always floats (+ 0.0: not -0.0 either): the same interval is always written the same way
    times[key] = round(float(item), 6) + 0.0
  if times['start'] >= times['end']:
    raise error(f"`{where}.end` must be after `{where}.start`: {times['start']:g} to {times['end']:g} s is empty", reason='invalid_region')
  return times


def clean_pixels(item, key: str, where: str, error: Type['CollectionError']):
  """
  x, y, w or h: a number of pixels, w and h > 0, kept to 1/100th: boxes of datasets (COCO...) and of models aren't on whole pixels.
  Always written the same way: 12, never 12.0
  """
  # not NaN either: it's between no numbers
  if isinstance(item, bool) or not isinstance(item, (int, float)) or not 0 <= item <= MAX_COORDINATE:
    raise error(f"`{where}.{key}` must be a number of the input's pixels from 0 to {MAX_COORDINATE:,}", reason='invalid_region')
  pixels: float = round(float(item), 2)
  if key in ('w', 'h') and not pixels:
    raise error(f"`{where}.{key}` must be more than 0", reason='invalid_region')
  return int(pixels) if pixels == int(pixels) else pixels


def clean_outline(points, where: str, error: Type['CollectionError']) -> dict:
  """An outline's {points, x, y, w, h}: its points kept like a box's numbers, and the box around them, that we compute whatever was sent (qaboard.regions.outline_of)"""
  try:
    return outline_of(points, lambda value, name: clean_pixels(value, name, where, error))
  except error:
    raise
  except ValueError as e:
    raise error(str(e), reason='invalid_region')


def clean_lines(value: dict, current: Optional[dict], where: str, error: Type['CollectionError']) -> dict:
  """
  {first_line, last_line, quote?} of a text, from 1, both included: those sent, else those of `current`. `quote`: the start of these lines when they
  were marked. When only the lines change, it was other lines': it goes
  """
  lines: dict = {}
  for key in LINES:
    item = value.get(key)
    if item is None:
      if current is None:
        raise error(f"`{where}.{key}` is required: the first and last lines, from 1", reason='invalid_region')
      item = current[key]
    if isinstance(item, float) and item.is_integer():
      item = int(item)
    if isinstance(item, bool) or not isinstance(item, int) or not 1 <= item <= MAX_LINE:
      raise error(f"`{where}.{key}` must be a line's number, from 1 to {MAX_LINE:,}", reason='invalid_region')
    lines[key] = item
  if lines['first_line'] > lines['last_line']:
    raise error(f"`{where}.last_line` can't be before `{where}.first_line`: {lines['first_line']:,} to {lines['last_line']:,}", reason='invalid_region')
  quote = value.get('quote')
  if 'quote' not in value and current is not None and all(lines[key] == current[key] for key in LINES):
    quote = current.get('quote')
  if quote is not None and not isinstance(quote, str):
    raise error(f"`{where}.quote` must be text: the start of these lines", reason='invalid_region')
  # it only helps people: what PostgreSQL can't keep is dropped (null characters, half of an emoji that a client cut), and what's too long
  quote = (quote or '')[:MAX_QUOTE].replace('\x00', '').encode('utf-8', 'ignore').decode()
  return {**lines, 'quote': quote} if quote.strip() else lines


def clean_size(value: dict, where: str, error: Type['CollectionError']) -> dict:
  """{image_width, image_height} of the picture it was drawn on: both or none"""
  sizes = {}
  for key in SIZE:
    item = value.get(key)
    if item is None:
      continue
    # True is an int in Python, not a size; 3.0 is fine
    if isinstance(item, float) and item.is_integer():
      item = int(item)
    if isinstance(item, bool) or not isinstance(item, int) or not 1 <= item <= MAX_COORDINATE:
      raise error(f"`{where}.{key}` must be an integer from 1 to {MAX_COORDINATE:,}", reason='invalid_region')
    sizes[key] = item
  if len(sizes) == 1:
    raise error(f"`{where}`: send both `image_width` and `image_height`, or neither", reason='invalid_region')
  return sizes


def goes_out(region: dict, width: float, height: float) -> bool:
  """Whether a box, an outline or a point goes out of an image of this size. Each number is rounded: their sum can be 1/100th more"""
  return round(region['x'] + region.get('w', 0) - width, 2) > 0.01 or round(region['y'] + region.get('h', 0) - height, 2) > 0.01


def check_inside(region: dict, width: Optional[int], height: Optional[int], where: str, error: Type['CollectionError']):
  if width is not None and height is not None and goes_out(region, width, height):
    name, sums = {'point': ("point", "x and y"), 'polygon': ("outline", "its points")}.get(region.get('type') or 'bbox', ("box", "x + w and y + h"))
    raise error(f"The {name} of `{where}` goes out of the image ({width}x{height}): {sums} are at most its width and height", reason='invalid_region')


def clean_region(value, current: Optional[dict] = None, *, where: str = 'region', error: Type['CollectionError']) -> dict:
  """
  {type: 'bbox', x, y, w, h} (w, h > 0) and {image_width, image_height} (both or none) from `value`: all of x, y, w, h,
  or with `current` (the region edited) those sent; edits keep the size it was drawn on. Inside the image when its
  size is known.
  {type: 'interval', start, end} (seconds) the same way, with or without a box: x, y, w, h all null take it off.
  {type: 'polygon', points}: all its points, also in an edit. Its x, y, w, h are computed (clean_outline).
  {type: 'point', x, y}, {type: 'lines', first_line, last_line, quote?}: the same way as a box.
  Without a `type`, its keys say which it is, like in the SDK (qaboard.regions.type_of).
  """
  if not isinstance(value, dict):
    raise error(f"`{where}` must be {{x, y, w, h}} in the input's pixels, or another type: {{type: 'interval', start, end}} in seconds, {{type: 'lines', first_line, last_line}}...", reason='invalid_region')
  kind = value.get('type') or (type_of(value) if current is None else current.get('type') or 'bbox')
  if kind not in REGION_TYPES:
    raise error(f"`{where}.type` is one of: {', '.join(REGION_TYPES)}", reason='unknown_region_type')
  if current is not None and kind != (current.get('type') or 'bbox'):
    raise error(f"This region is of type {current.get('type') or 'bbox'}: a region's type doesn't change, add another region", reason='invalid_region')
  keys = TYPES[kind].keys
  if unknown := [str(k) for k in value if k not in ('type', *keys)]:
    raise error(f"`{where}` has unknown keys: {', '.join(unknown[:5])}. A region of type {kind} has {', '.join(keys)}", reason='invalid_region')
  region: dict = {'type': kind}
  if kind == 'lines':
    return {**region, **clean_lines(value, current, where, error)}
  coordinates: Tuple[str, ...] = TYPES[kind].required
  if kind == 'polygon':
    region.update(clean_outline(value.get('points'), where, error))
    coordinates = ()
  elif kind == 'interval':
    region.update(clean_times(value, current, where, error))
    coordinates = BOX
    sent, removed = [key for key in BOX if value.get(key) is not None], [key for key in BOX if key in value and value[key] is None]
    if current is not None and removed and len(removed) < len(BOX):
      raise error("Send `x`, `y`, `w`, `h` all null to take the box off, else only those that change", reason='invalid_region')
    if current is not None and (removed or current.get('x') is None):
      current = None  # its box goes, or is new
    if not sent and current is None:
      return region  # the whole picture: no size to say
  for key in coordinates:
    if value.get(key) is not None:
      region[key] = clean_pixels(value[key], key, where, error)
    elif current is not None:
      region[key] = current[key]
    else:
      hint = ", or none of them for the whole picture" if kind == 'interval' else ". For a point, leave out `w` and `h`" if kind == 'bbox' and key in ('w', 'h') and value.get('w') is value.get('h') is None else ""
      raise error(f"`{where}.{key}` is required: {', '.join(coordinates)} in the input's pixels{hint}", reason='invalid_region')
  region.update(clean_size(value, where, error) if current is None else {key: current[key] for key in SIZE if current.get(key) is not None})
  check_inside(region, region.get('image_width'), region.get('image_height'), where, error)
  return region
