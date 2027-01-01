"""
What the search may try: the configuration's `search_space` ({name: fields}), completed by what the project's params(context) says
of each parameter (qaboard/params_contract.py), as the knobs to move; and back, from knobs to what run() gets.
"""
from __future__ import annotations

import difflib
import math
import re
from dataclasses import dataclass, field, replace
from typing import Any

from .knobs import Knob


TYPES = ('Integer', 'Real', 'Bool', 'Categorical', 'Curve')
NUMBER_FIELDS = ('min', 'max', 'step', 'log', 'value', 'around', 'focus')
# curves.KEYS (imported late, it needs numpy)
CURVE_FIELDS = ('value', 'size', 'shape', 'curve', 'points', 'around', 'min', 'max', 'step', 'integer', 'monotonic', 'change', 'fixed_ends', 'keep_sum', 'log', 'basis')
FIELDS = ('type', *NUMBER_FIELDS, 'categories', *(f for f in CURVE_FIELDS if f not in NUMBER_FIELDS))
# What we take of a parameter's description: the others (unit, group, source...) are for people
DESCRIBED = ('type', 'min', 'max', 'step', 'categories', 'shape', 'value')
# The previous dialect: `- Real: {name: x, low: 0, high: 1}`
PREVIOUS = {'low': 'min', 'high': 'max', 'prior': 'log: true'}


# A range that goes further than this many times the current value is one a search would mostly waste: 0 to 65535 for a register at 220.
# We then search mostly near the current value (knobs.Knob.focus), as `focus: true`
FOCUS_BEYOND = 10
# ... which a range of a few values doesn't need
FOCUS_MIN_COUNT = 20


class ConfigError(ValueError):
  """A problem in the configuration, in words for the person who wrote it. `messages`: one per problem"""
  def __init__(self, *messages: str):
    super().__init__('\n'.join(messages))
    self.messages = list(messages)


def is_number(v: Any) -> bool:
  return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def is_whole(v: Any) -> bool:
  return is_number(v) and float(v).is_integer()


def unknown_field(at: str, name: str, known) -> str:
  close = difflib.get_close_matches(str(name), known, 1)
  return f"{at} has an unknown setting, `{name}`. " + (f"Did you mean `{close[0]}`?" if close else f"Expected: {', '.join(known)}.")


def no_value_to_focus(at: str) -> str:
  return f"{at} has a `focus` on its current value, and nothing says what it is: give it as `value`."


def no_current_value(at: str) -> str:
  return f"{at} is searched `around` its current value, and nothing says what it is: give it as `value`, or a range with `min` and `max`."


# ---- what the project says

@dataclass
class Described:
  """A parameter as params() describes it, over the batch's configurations"""
  fields: dict[str, Any]
  value: Any = None        # the one most tests have
  agreed: bool = True      # all the tests have it
  tests: int = 0


def read_descriptions(answer: dict | None) -> dict[str, Described]:
  """{name: Described} from what `qa batch --list-params` answers (params_contract.describe). {} without the hook."""
  found: dict[str, Described] = {}
  values: dict[str, list[tuple[Any, int]]] = {}
  configurations = (answer or {}).get('configurations') or []
  total = sum(c.get('tests', 0) for c in configurations if not c.get('error'))
  for configuration in configurations:
    tests = configuration.get('tests', 0)
    for p in configuration.get('params') or []:
      known = found.setdefault(p['key'], Described(fields=dict(p)))
      known.tests += tests
      # the range every configuration allows
      if known.fields.get('min') is not None and p.get('min') is not None:
        known.fields['min'] = max(known.fields['min'], p['min'])
      if known.fields.get('max') is not None and p.get('max') is not None:
        known.fields['max'] = min(known.fields['max'], p['max'])
      seen = values.setdefault(p['key'], [])
      for i, (value, n) in enumerate(seen):
        if value == p.get('value'):
          seen[i] = (value, n + tests)
          break
      else:
        seen.append((p.get('value'), tests))
  for name, known in found.items():
    known.value = max(values[name], key=lambda v: v[1])[0]
    known.agreed = len(values[name]) == 1 and known.tests >= total
  return found


# ---- parameters

@dataclass
class Parameter:
  name: str
  knobs: list[Knob]
  spec: dict[str, Any]                # what it came down to: the fields the search uses
  curve: Any = None                   # curves.Curve
  described: dict[str, Any] = field(default_factory=dict)

  def decode(self, values: dict[str, Any]) -> Any:
    return self.curve.decode({k.name: values[k.name] for k in self.knobs}) if self.curve else values[self.name]

  def describe(self) -> dict[str, Any]:
    """For the web app, as JSON"""
    about = {k: self.described[k] for k in ('unit', 'description') if self.described.get(k)}
    if self.curve:
      return {"name": self.name, "type": "curve", "curve": self.curve.describe(), **about}
    knob = self.knobs[0]
    value = {"value": self.spec['value']} if self.spec.get('value') is not None else {}
    if knob.kind == 'categorical':
      return {"name": self.name, "type": "categorical", "choices": list(knob.categories), **value, **about}
    return {
      "name": self.name, "type": knob.kind, "low": knob.low, "high": knob.high, "log": knob.log,
      **({"step": knob.step} if knob.step else {}), **({"focus": self.spec['focus']} if knob.focus else {}), **value, **about,
    }


@dataclass
class Space:
  parameters: list[Parameter]
  notes: list[str]                    # what people should know before hours of runs: guesses, ranges that look wrong

  @property
  def knobs(self) -> list[Knob]:
    return [k for p in self.parameters for k in p.knobs]

  def decode(self, values: dict[str, Any] | None) -> dict[str, Any]:
    """What run() gets. None: the baseline, nothing."""
    return {p.name: p.decode(values) for p in self.parameters} if values is not None else {}

  def baseline_knobs(self) -> dict[str, Any] | None:
    """Where the current values are, when we know them all"""
    values = {k.name: k.value for k in self.knobs}
    return None if any(v is None for v in values.values()) else values

  def describe(self) -> list[dict[str, Any]]:
    return [p.describe() for p in self.parameters]


def _type(at: str, spec: dict[str, Any]) -> str:
  """Its type: what it says, else what can't be anything else"""
  type_ = spec.get('type')
  if type_ is not None:
    if spec.get('shape') and type_ in ('Real', 'Integer'):  # params()' vectors
      return 'Curve'
    if type_ == 'String':  # params()' texts: only among some
      return 'Categorical'
    if type_ not in TYPES:
      close = difflib.get_close_matches(str(type_).capitalize(), TYPES, 1)
      raise ConfigError(f"{at} has an unknown `type: {type_}`. " + (f"Did you mean `{close[0]}`?" if close else f"Expected one of: {', '.join(TYPES)}."))
    return type_
  if spec.get('categories') is not None:
    return 'Categorical'
  if isinstance(spec.get('value'), list) or any(k in spec for k in ('points', 'size', 'shape', 'monotonic', 'curve', 'basis')):
    return 'Curve'
  if isinstance(spec.get('value'), bool):
    return 'Bool'
  if any(isinstance(spec.get(k), float) for k in ('min', 'max', 'step', 'value')):
    return 'Real'
  if spec.get('around') is not None and spec.get('value') is None:
    raise ConfigError(no_current_value(at))
  bounds = f"from {spec.get('min')} to {spec.get('max')}" if 'min' in spec and 'max' in spec else "only whole numbers"
  raise ConfigError(f"{at} has {bounds}: say `type: Integer` to try whole numbers only, or `type: Real`." if any(k in spec for k in ('min', 'max', 'value'))
                    else f"{at} needs a range (`min` and `max`) or a list of `categories`.")


def _categorical(at: str, name: str, spec: dict[str, Any], bool_: bool) -> Knob:
  if bool_ and spec.get('categories') is None:
    categories: Any = [False, True]
  else:
    categories = spec.get('categories')
  if not isinstance(categories, list) or not categories:
    raise ConfigError(f"{at} needs a list of `categories`.")
  if not all(c is None or isinstance(c, (bool, int, float, str)) for c in categories):
    raise ConfigError(f"{at}'s categories must be numbers, strings or booleans.")
  if len(categories) < 2:
    raise ConfigError(f"{at} has a single category: set it in `preset_params` instead of tuning it.")
  if len({repr(c) for c in categories}) != len(categories):
    raise ConfigError(f"{at} lists the same category twice.")
  value = spec.get('value')
  return Knob(name, 'categorical', categories=tuple(categories), value=value if any(repr(value) == repr(c) for c in categories) else None, parameter=name)


def _bounds(at: str, spec: dict[str, Any], given: dict[str, Any], integer: bool, notes: list[str]) -> tuple[Any, Any]:
  """The range: what the configuration says, else `around` the current value, else what the project says, else a guess"""
  value, around = spec.get('value'), spec.get('around')
  low, high = spec.get('min'), spec.get('max')
  for key, bound in (('min', low), ('max', high)):
    if bound is not None and not is_number(bound):
      raise ConfigError(f"{at} needs a number for `{key}`, not `{bound}`.")
  if value is not None and not is_number(value):
    raise ConfigError(f"{at}'s `value` must be a number, not `{value}`.")
  if around is not None:
    if not is_number(around) or around <= 0:
      raise ConfigError(f"{at}'s `around` must be a positive number, like 0.3 for within 30% of the current value, not `{around}`.")
    if value is None:
      raise ConfigError(no_current_value(at))
    reach = abs(value) * around if value else (high - low) * around / 2 if low is not None and high is not None else None
    if not reach:
      raise ConfigError(f"{at} is 0 now: {round(around * 100)}% around it is nothing. Give a range with `min` and `max`.")
    reach = max(1, reach) if integer else reach
    near_low, near_high = value - reach, value + reach
    if integer:
      near_low, near_high = math.floor(near_low), math.ceil(near_high)
    low = near_low if low is None else max(low, near_low)
    high = near_high if high is None else min(high, near_high)
  elif (low is None or high is None) and value:
    guess_low, guess_high = sorted((value / 2, value * 2))
    if integer:
      guess_low, guess_high = math.floor(guess_low), max(math.ceil(guess_high), math.floor(guess_low) + 2)
    low, high = guess_low if low is None else low, guess_high if high is None else high
    notes.append(f"{at} has no range: it's searched from {low:g} to {high:g}, from half to twice its current value. Set `min` and `max` to choose.")
  if low is None or high is None:
    raise ConfigError(f"{at} needs both `min` and `max`" + (", or `around`: its project's params() gives no range, and it's 0 now." if value == 0 else "."))
  if low >= high:
    raise ConfigError(f"{at}'s `min` ({low:g}) must be smaller than its `max` ({high:g}).")
  return low, high


def _focus(at: str, spec: dict[str, Any], low: float, high: float, integer: bool, log: bool) -> float | None:
  """The `focus` of a number: mostly within this share of its current value. Automatic when its range is much wider than its value"""
  focus, value, around = spec.get('focus'), spec.get('value'), spec.get('around')
  if focus is not None and not isinstance(focus, bool) and (not is_number(focus) or focus <= 0):
    raise ConfigError(f"{at}'s `focus` must be `true`, `false`, or a positive number, like 0.5 to search mostly within 50% of the current value, not `{focus}`.")
  if focus is False:
    return None
  if focus is None:
    step = spec.get('step') or (1 if integer else None)
    wide = value and around is None and not log and max(high - value, value - low) > FOCUS_BEYOND * abs(value)
    return 1.0 if wide and low <= value <= high and (step is None or (high - low) / step >= FOCUS_MIN_COUNT) else None
  if around is not None:
    raise ConfigError(f"{at} has both `around`, a limit, and `focus`, a preference: keep one of them.")
  if value is None:
    raise ConfigError(no_value_to_focus(at))
  # 0 says nothing of the scale: a share of the range then, like `around`
  return float(focus) if focus is not True else 1.0 if value else 0.1


def _number(at: str, name: str, spec: dict[str, Any], given: dict[str, Any], integer: bool, notes: list[str]) -> Knob:
  low, high = _bounds(at, spec, given, integer, notes)
  if integer and not (is_whole(low) and is_whole(high)):
    raise ConfigError(f"{at} is an Integer: its bounds must be whole numbers, not {low:g} and {high:g}.")
  step, log = spec.get('step'), spec.get('log', False)
  if not isinstance(log, bool):
    raise ConfigError(f"{at}'s `log` must be `true` or `false`, not `{log}`.")
  if log and low <= 0:
    raise ConfigError(f"{at} uses `log: true`, so its `min` ({low:g}) must be above 0.")
  if step is not None:
    if not is_number(step) or step <= 0:
      raise ConfigError(f"{at}'s `step` must be a positive number, not `{step}`.")
    if integer and not is_whole(step):
      raise ConfigError(f"{at} is an Integer: its `step` must be a whole number, not {step:g}.")
    if step > high - low:
      raise ConfigError(f"{at}'s `step` ({step:g}) is larger than its range.")
  value = spec.get('value')
  if value is not None and not low <= value <= high:
    notes.append(f"{at} is {value:g} now, outside of the range searched ({low:g} to {high:g}).")
  kind = 'integer' if integer else 'real'
  convert = int if integer else float
  focus = _focus(at, spec, low, high, integer, log)
  place = None
  if focus:
    center = min(high, max(low, value or 0))
    near = math.log1p(focus) if log else max(focus * abs(value) if value else focus * (high - low) / 2, step or (1 if integer else 0))
    place = (float(center), float(near))
    spec['focus'] = focus
  else:
    spec.pop('focus', None)
  return Knob(name, kind, convert(low), convert(high), log=log, step=convert(step) if step and not (integer and step == 1) else None,
              value=value if value is None else convert(value), parameter=name, focus=place)


def parse_parameter(name: str, given: Any, described: Described | None, notes: list[str]) -> Parameter:
  """One parameter, from its fields in the configuration and what the project says of it. Raises ConfigError."""
  at = f"`{name}`"
  given = {} if given is None else given
  spec = {k: v for k, v in (described.fields if described else {}).items() if k in DESCRIBED and v is not None}
  spec.pop('value', None)
  if described and described.value is not None:
    spec['value'] = described.value
  # a range or options of our own replace the project's, whatever its type
  if 'categories' in given and 'type' not in given:
    spec.pop('type', None)
  if described and described.fields.get('readonly') is True:
    raise ConfigError(f"{at} is read-only: the project says it can't be changed.")
  spec.update(given)
  type_ = _type(at, spec)
  allowed = {'Categorical': ('type', 'categories', 'value'), 'Bool': ('type', 'categories', 'value'), 'Curve': ('type', *CURVE_FIELDS)}.get(type_, ('type', *NUMBER_FIELDS))
  for key in given:
    if key not in allowed:
      raise ConfigError(f"{at} is a {type_}: `{key}` doesn't apply to it.")
  if described:
    fields = described.fields
    if not described.agreed and 'value' not in given:
      notes.append(f"{at} doesn't have the same value in all the tests: each evaluation gives them all the same one.")
    for key, beyond in (('min', lambda v, limit: v < limit), ('max', lambda v, limit: v > limit)):
      if is_number(given.get(key)) and is_number(fields.get(key)) and beyond(given[key], fields[key]):
        notes.append(f"{at} is searched beyond what the project allows: its {key} is {fields[key]:g}.")
  if type_ == 'Curve':
    from .curves import check_curve, from_description, parse_curve
    curve_spec = {k: v for k, v in given.items() if k in CURVE_FIELDS and v is not None}
    if described:
      # its value may not be the first configuration's
      curve_spec = from_description({**described.fields, 'value': described.value}, curve_spec)
    if problems := check_curve(name, curve_spec):
      raise ConfigError(*problems)
    curve = parse_curve(name, curve_spec)
    knobs = curve.knobs()
    if described and not described.agreed and 'value' not in given:
      knobs = [replace(k, value=None) for k in knobs]
    return Parameter(name, knobs, curve_spec, curve, described.fields if described else {})
  if type_ in ('Categorical', 'Bool'):
    knob = _categorical(at, name, spec, type_ == 'Bool')
  else:
    knob = _number(at, name, spec, given, type_ == 'Integer', notes)
  # the search knows where the baseline is only when all the tests are there
  if described and not described.agreed and 'value' not in given:
    knob = replace(knob, value=None)
  return Parameter(name, [knob], spec, None, described.fields if described else {})


def check_fields(name: str, given: Any) -> list[str]:
  """What is wrong with a parameter's fields, whatever the project says of it"""
  at = f"`{name}`"
  if given is None or given is False:
    return []
  if not isinstance(given, dict):
    return [f"{at} must be a mapping, like `{{min: 0.0, max: 1.0}}`, not `{given}`."]
  for key in given:
    if key in PREVIOUS:
      return [f"{at} says `{key}`: it's written `{PREVIOUS[key]}` now."]
    if key not in FIELDS:
      return [unknown_field(at, key, FIELDS)]
  return []


def matches(pattern: str, name: str) -> bool:
  return re.fullmatch('.*'.join(re.escape(part) for part in pattern.split('*')), name) is not None


def expand(search_space: dict[str, Any], described: dict[str, Described], preset_params: dict[str, Any], notes: list[str]) -> dict[str, Any]:
  """The search space with its patterns (`denoise.*`) replaced by the numbers and choices they match; `name: false` leaves one out"""
  expanded: dict[str, Any] = {}
  for name, given in search_space.items():
    if '*' not in name:
      if given is not False:
        expanded[name] = given
      continue
    names = [n for n in described if matches(name, n)]
    if not names:
      raise ConfigError(f"`{name}` matches no parameter. " + ("The project's params() describes none with such a name." if described
                        else "Patterns need the project to describe its parameters with params(context)."))
    numbers_only = any(k in (given or {}) for k in NUMBER_FIELDS)
    vectors = []
    for n in names:
      fields = described[n].fields
      if n in search_space or n in preset_params or fields.get('readonly') or fields.get('structural'):
        continue
      if fields.get('shape') or isinstance(described[n].value, list):
        vectors.append(n)
      elif fields['type'] in ('Integer', 'Real') or not numbers_only and (fields['type'] == 'Bool' or fields.get('categories')):
        expanded.setdefault(n, given)
    if vectors:
      notes.append(f"`{name}` leaves out its vectors ({', '.join(vectors[:5])}{'...' if len(vectors) > 5 else ''}): name them to tune them as curves.")
  return expanded


def check_space(search_space: Any) -> list[str]:
  """What is wrong with a search space, without what the project says: what's missing may come from it"""
  if not search_space:
    return ["The configuration must list the parameters to tune in `search_space`."]
  if isinstance(search_space, list):
    return ["`search_space` is a mapping now: `name: {min: 0.0, max: 1.0}` or `name: {categories: [a, b]}`, instead of a list of `- Real:`, `- Integer:` and `- Categorical:`."]
  if not isinstance(search_space, dict):
    return [f"`search_space` must be a mapping of parameters, like `threshold: {{min: 0.0, max: 1.0}}`, not `{search_space}`."]
  errors = []
  for name, given in search_space.items():
    if not isinstance(name, str) or not name:
      errors.append(f"`search_space` has a parameter whose name isn't a text: `{name}`.")
      continue
    problems = check_fields(name, given)
    # complete by itself: checked in full. Else the project's description may have the rest.
    if not problems and given and '*' not in name and ({'min', 'max'} <= set(given) or 'categories' in given or isinstance(given.get('value'), list)):
      try:
        parse_parameter(name, given, None, [])
      except ConfigError as e:
        # an Integer or a Real? the project may say
        unknown = ('type' not in given and 'say `type: Integer`' in str(e)) or str(e) in (no_current_value(f"`{name}`"), no_value_to_focus(f"`{name}`"))
        problems = [] if unknown else e.messages
    errors.extend(problems)
  return errors


def parse_space(search_space: Any, answer: dict | None = None, preset_params: dict[str, Any] | None = None) -> Space:
  """
  The parameters to tune. `answer`: what `qa batch --list-params` says of the project's, None when it says nothing.
  Raises ConfigError with every problem.
  """
  if errors := check_space(search_space):
    raise ConfigError(*errors)
  described = read_descriptions(answer)
  notes: list[str] = []
  parameters = []
  for name, given in expand(search_space, described, preset_params or {}, notes).items():
    unknown = []
    if described and name not in described:
      close = difflib.get_close_matches(name, described, 1)
      unknown = [f"`{name}` isn't among the parameters the project describes" + (f": did you mean `{close[0]}`?" if close else ".")]
      notes.extend(unknown)
    try:
      parameters.append(parse_parameter(name, given, described.get(name), notes))
    except ConfigError as e:
      if not described and not given:
        errors.append(f"`{name}` needs a range (`min` and `max`) or a list of `categories`: the project doesn't describe its parameters with params(context).")
      else:
        # (what it misses is often what the project would have said)
        errors.extend([*unknown, *e.messages])
  if errors:
    raise ConfigError(*errors)
  if not parameters:
    raise ConfigError("The `search_space` leaves no parameter to tune.")
  return Space(parameters, list(dict.fromkeys(notes)))
