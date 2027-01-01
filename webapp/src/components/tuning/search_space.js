// What an automated tuning may try: its configuration's `search_space` ({name: fields}), completed by what the project's params() says of each
// parameter (params.js). The same rules and messages as qaboard/tuning/space.py (tests/fixtures/tuning-config.json): a change in one goes in
// the other. Pure functions, for optimize_config.js and the form.
import { is_number, is_object } from '../../utils/types';
import { KEYS as CURVE_FIELDS, check_curve, from_description, parse_curve } from './curves';
import { py, g, close_match, unknown_field } from './python_text';

export const TYPES = ['Integer', 'Real', 'Bool', 'Categorical', 'Curve'];
export const TYPE_LABELS = { Real: 'Number', Integer: 'Whole number', Bool: 'On / off', Categorical: 'Choice', Curve: 'Curve' };
const NUMBER_FIELDS = ['min', 'max', 'step', 'log', 'value', 'around', 'focus'];
// A range that goes further than this many times the current value is searched mostly near it, as with `focus: true`. Not a range of a few values
const FOCUS_BEYOND = 10, FOCUS_MIN_COUNT = 20;
const FIELDS = ['type', ...NUMBER_FIELDS, 'categories', ...CURVE_FIELDS.filter(f => !NUMBER_FIELDS.includes(f))];
// what we take of a parameter's description: the others (unit, group, source...) are for people
const DESCRIBED = ['type', 'min', 'max', 'step', 'categories', 'shape', 'curve', 'basis'];
const PREVIOUS = { low: 'min', high: 'max', prior: 'log: true' };

const is_whole = v => is_number(v) && Number.isInteger(v);
const is_given = v => v !== undefined && v !== null;

// What stops the reading of a parameter
class Problem extends Error {
  constructor(...messages) {
    super(messages.join('\n'));
    this.messages = messages;
  }
}

/**
 * What the project says of a parameter for a search: {param, fields, value (what most tests have), agreed (all have it)}. The range is
 * the one every configuration allows (`narrowest`), while the form for values takes what any of them does.
 */
export const description_of = (catalog, name) => {
  const param = catalog?.params?.get(name);
  if (!param) return null;
  const fields = Object.fromEntries(DESCRIBED.filter(k => is_given(param[k])).map(k => [k, param[k]]));
  if (is_number(param.narrowest?.min)) fields.min = param.narrowest.min;
  if (is_number(param.narrowest?.max)) fields.max = param.narrowest.max;
  const values = [...param.values].sort((a, b) => b.tests - a.tests);
  return { param, fields, value: values[0]?.value, agreed: values.length <= 1 && !param.partial };
};

const no_value_to_focus = at => `${at} has a \`focus\` on its current value, and nothing says what it is: give it as \`value\`.`;
const no_current_value = at => `${at} is searched \`around\` its current value, and nothing says what it is: give it as \`value\`, or a range with \`min\` and \`max\`.`;

// Its type: what it says, else what can't be anything else. `decimal`: one of its numbers was written like 1.0
const type_of = (at, spec, decimal) => {
  const { type } = spec;
  if (is_given(type)) {
    if (spec.shape?.length && (type === 'Real' || type === 'Integer')) return 'Curve';
    if (type === 'String') return 'Categorical';
    if (!TYPES.includes(type)) {
      const text = py(type);
      const close = close_match(text.charAt(0).toUpperCase() + text.slice(1).toLowerCase(), TYPES);
      throw new Problem(`${at} has an unknown \`type: ${text}\`. ${close ? `Did you mean \`${close}\`?` : `Expected one of: ${TYPES.join(', ')}.`}`);
    }
    return type;
  }
  if (is_given(spec.categories)) return 'Categorical';
  if (Array.isArray(spec.value) || ['points', 'size', 'shape', 'monotonic', 'curve', 'basis'].some(k => k in spec)) return 'Curve';
  if (typeof spec.value === 'boolean') return 'Bool';
  if (decimal || ['min', 'max', 'step', 'value'].some(k => is_number(spec[k]) && !Number.isInteger(spec[k]))) return 'Real';
  if (is_given(spec.around) && !is_given(spec.value)) throw new Problem(no_current_value(at));
  const bounds = 'min' in spec && 'max' in spec ? `from ${py(spec.min)} to ${py(spec.max)}` : 'only whole numbers';
  throw new Problem(['min', 'max', 'value'].some(k => k in spec)
    ? `${at} has ${bounds}: say \`type: Integer\` to try whole numbers only, or \`type: Real\`.`
    : `${at} needs a range (\`min\` and \`max\`) or a list of \`categories\`.`);
};

const categories_of = (at, spec, bool) => {
  const categories = bool && !is_given(spec.categories) ? [false, true] : spec.categories;
  if (!Array.isArray(categories) || categories.length === 0) throw new Problem(`${at} needs a list of \`categories\`.`);
  if (!categories.every(c => c === null || ['boolean', 'number', 'string'].includes(typeof c))) throw new Problem(`${at}'s categories must be numbers, strings or booleans.`);
  if (categories.length < 2) throw new Problem(`${at} has a single category: set it in \`preset_params\` instead of tuning it.`);
  if (new Set(categories.map(c => JSON.stringify(c))).size !== categories.length) throw new Problem(`${at} lists the same category twice.`);
  return categories;
};

// The range: what the configuration says, else `around` the current value, else what the project says, else a guess
const bounds_of = (at, spec, integer, notes) => {
  const { value, around } = spec;
  let low = spec.min ?? null, high = spec.max ?? null;
  for (const [key, bound] of [['min', low], ['max', high]])
    if (bound !== null && !is_number(bound)) throw new Problem(`${at} needs a number for \`${key}\`, not \`${py(bound)}\`.`);
  if (is_given(value) && !is_number(value)) throw new Problem(`${at}'s \`value\` must be a number, not \`${py(value)}\`.`);
  if (is_given(around)) {
    if (!is_number(around) || around <= 0) throw new Problem(`${at}'s \`around\` must be a positive number, like 0.3 for within 30% of the current value, not \`${py(around)}\`.`);
    if (!is_given(value)) throw new Problem(no_current_value(at));
    let reach = value ? Math.abs(value) * around : low !== null && high !== null ? (high - low) * around / 2 : 0;
    if (!reach) throw new Problem(`${at} is 0 now: ${Math.round(around * 100)}% around it is nothing. Give a range with \`min\` and \`max\`.`);
    if (integer) reach = Math.max(1, reach);
    const [near_low, near_high] = integer ? [Math.floor(value - reach), Math.ceil(value + reach)] : [value - reach, value + reach];
    low = low === null ? near_low : Math.max(low, near_low);
    high = high === null ? near_high : Math.min(high, near_high);
  } else if ((low === null || high === null) && value) {
    let [guess_low, guess_high] = [value / 2, value * 2].sort((a, b) => a - b);
    if (integer) {
      guess_low = Math.floor(guess_low);
      guess_high = Math.max(Math.ceil(guess_high), guess_low + 2);
    }
    low ??= guess_low;
    high ??= guess_high;
    notes.push({ kind: 'guessed', text: `${at} has no range: it's searched from ${g(low)} to ${g(high)}, from half to twice its current value. Set \`min\` and \`max\` to choose.` });
  }
  if (low === null || high === null)
    throw new Problem(`${at} needs both \`min\` and \`max\`${value === 0 ? ", or `around`: its project's params() gives no range, and it's 0 now." : '.'}`);
  if (low >= high) throw new Problem(`${at}'s \`min\` (${g(low)}) must be smaller than its \`max\` (${g(high)}).`);
  return [low, high];
};

// {focus: mostly within this share of the current value, or null, far_wider: how many times the value the range goes to, when it's why it has one
// by default}
const focus_of = (at, { focus, value, around }, low, high, by, log) => {
  if (is_given(focus) && typeof focus !== 'boolean' && (!is_number(focus) || focus <= 0))
    throw new Problem(`${at}'s \`focus\` must be \`true\`, \`false\`, or a positive number, like 0.5 to search mostly within 50% of the current value, not \`${py(focus)}\`.`);
  const wide = value && !is_given(around) && !log && Math.max(high - value, value - low) > FOCUS_BEYOND * Math.abs(value)
    && low <= value && value <= high && (by === null || (high - low) / by >= FOCUS_MIN_COUNT);
  const far_wider = wide ? Math.max(Math.abs(high), Math.abs(low)) / Math.abs(value) : null;
  if (focus === false) return { focus: null, far_wider };
  if (!is_given(focus)) return { focus: wide ? 1 : null, far_wider };
  if (is_given(around)) throw new Problem(`${at} has both \`around\`, a limit, and \`focus\`, a preference: keep one of them.`);
  if (!is_given(value)) throw new Problem(no_value_to_focus(at));
  return { focus: focus === true ? (value ? 1 : 0.1) : focus, far_wider };
};

const number_of = (at, spec, integer, notes) => {
  const [low, high] = bounds_of(at, spec, integer, notes);
  if (integer && !(is_whole(low) && is_whole(high))) throw new Problem(`${at} is an Integer: its bounds must be whole numbers, not ${g(low)} and ${g(high)}.`);
  const { step, value } = spec;
  const log = 'log' in spec ? spec.log : false;
  if (typeof log !== 'boolean') throw new Problem(`${at}'s \`log\` must be \`true\` or \`false\`, not \`${py(log)}\`.`);
  if (log && low <= 0) throw new Problem(`${at} uses \`log: true\`, so its \`min\` (${g(low)}) must be above 0.`);
  if (is_given(step)) {
    if (!is_number(step) || step <= 0) throw new Problem(`${at}'s \`step\` must be a positive number, not \`${py(step)}\`.`);
    if (integer && !is_whole(step)) throw new Problem(`${at} is an Integer: its \`step\` must be a whole number, not ${g(step)}.`);
    if (step > high - low) throw new Problem(`${at}'s \`step\` (${g(step)}) is larger than its range.`);
  }
  if (is_number(value) && (value < low || value > high))
    notes.push({ kind: 'outside', text: `${at} is ${g(value)} now, outside of the range searched (${g(low)} to ${g(high)}).` });
  const by = step ?? (integer ? 1 : null);
  return { low, high, log, ...focus_of(at, spec, low, high, by, log), step: step ?? null, count: by === null ? null : Math.floor((high - low) / by + 1e-9) + 1 };
};

/**
 * One parameter of the search, from its fields in the configuration and what the project says of it:
 * {name, given, described, type, spec, low, high, log, focus, far_wider, step, categories, curve, knobs: [{name, count, choices}], errors, notes: [{kind, text}]}.
 * What can't be read has `errors`, and what was read before them.
 */
export const read_parameter = (name, given, { described = null, decimal = false } = {}) => {
  const at = `\`${name}\``;
  const notes = [];
  const fields = given ?? {};
  const spec = { ...described?.fields };
  if (is_given(described?.value)) spec.value = described.value;
  // options of our own replace the project's, whatever its type
  if ('categories' in fields && !('type' in fields)) delete spec.type;
  Object.assign(spec, fields);
  const row = { name, given: given ?? null, described, type: null, spec, knobs: [], errors: [], notes };
  try {
    if (described?.param.readonly === true) throw new Problem(`${at} is read-only: the project says it can't be changed.`);
    const type = type_of(at, spec, decimal);
    row.type = type;
    const allowed = type === 'Categorical' || type === 'Bool' ? ['type', 'categories', 'value'] : type === 'Curve' ? ['type', ...CURVE_FIELDS] : ['type', ...NUMBER_FIELDS];
    for (const key of Object.keys(fields))
      if (!allowed.includes(key)) throw new Problem(`${at} is a ${type}: \`${key}\` doesn't apply to it.`);
    if (described) {
      if (!described.agreed && !('value' in fields))
        notes.push({ kind: 'disagree', text: `${at} doesn't have the same value in all the tests: each evaluation gives them all the same one.` });
      for (const [key, beyond] of [['min', (v, limit) => v < limit], ['max', (v, limit) => v > limit]])
        if (is_number(fields[key]) && is_number(described.fields[key]) && beyond(fields[key], described.fields[key]))
          notes.push({ kind: 'beyond', text: `${at} is searched beyond what the project allows: its ${key} is ${g(described.fields[key])}.` });
    }
    if (type === 'Curve') {
      const own = Object.fromEntries(CURVE_FIELDS.filter(k => is_given(fields[k])).map(k => [k, fields[k]]));
      row.curve = described ? from_description({ ...described.fields, value: described.value }, own) : own;
      const problems = check_curve(name, row.curve);
      if (problems.length) throw new Problem(...problems);
      row.knobs = parse_curve(name, row.curve).knobs.map(k => ({ name: k.name, count: null }));
    } else if (type === 'Categorical' || type === 'Bool') {
      row.categories = categories_of(at, spec, type === 'Bool');
      row.knobs = [{ name, count: row.categories.length, choices: row.categories.length }];
    } else {
      Object.assign(row, number_of(at, spec, type === 'Integer', notes));
      row.knobs = [{ name, count: row.count }];
    }
  } catch (e) {
    if (!(e instanceof Problem)) throw e;
    row.errors.push(...e.messages);
  }
  return row;
};

// What is wrong with a parameter's fields, whatever the project says of it
const check_fields = (name, given) => {
  const at = `\`${name}\``;
  if (!is_given(given) || given === false) return [];
  if (!is_object(given)) return [`${at} must be a mapping, like \`{min: 0.0, max: 1.0}\`, not \`${py(given)}\`.`];
  for (const key of Object.keys(given)) {
    if (key in PREVIOUS) return [`${at} says \`${key}\`: it's written \`${PREVIOUS[key]}\` now.`];
    if (!FIELDS.includes(key)) return [unknown_field(at, key, FIELDS)];
  }
  return [];
};

export const is_pattern = name => name.includes('*');
export const matches = (pattern, name) =>
  new RegExp(`^${pattern.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's').test(name);

const is_vector = param => !!param.shape?.length || Array.isArray(param.values[0]?.value);

// The parameters a pattern takes: numbers and choices, that nothing else says something of
const expand = (pattern, given, search_space, catalog, preset_params) => {
  const numbers_only = NUMBER_FIELDS.some(k => k in (given ?? {}));
  const names = [], vectors = [];
  let matched = 0;
  for (const [name, p] of catalog.params) {
    if (!matches(pattern, name)) continue;
    matched++;
    if (name in search_space || name in preset_params || p.readonly || p.structural) continue;
    if (is_vector(p)) vectors.push(name);
    else if (['Integer', 'Real'].includes(p.type) || (!numbers_only && (p.type === 'Bool' || p.categories?.length))) names.push(name);
  }
  return { names, vectors, matched };
};

/**
 * The search space as rows, one per entry of the configuration: read_parameter's, or for a pattern (`denoise.*`) {name, pattern: true,
 * given, parameters: [read_parameter's], vectors, knobs, errors, notes}. `name: false` has `left_out`.
 * `catalog`: what the project describes. undefined when we don't know (yet): what it may complete isn't an error then.
 */
export const read_space = (config, { catalog, decimals } = {}) => {
  const search_space = is_object(config?.search_space) ? config.search_space : {};
  const preset_params = is_object(config?.preset_params) ? config.preset_params : {};
  const taken = new Set();
  return Object.entries(search_space).map(([name, given]) => {
    const empty = { name, given, type: null, spec: {}, knobs: [], notes: [], errors: check_fields(name, given) };
    if (empty.errors.length) return empty;
    if (given === false) return { ...empty, left_out: true };
    const decimal = !!decimals?.has(name);
    if (is_pattern(name)) {
      const row = { ...empty, pattern: true, spec: given ?? {}, parameters: [], vectors: [] };
      if (!catalog) return row;
      const found = expand(name, given, search_space, catalog, preset_params);
      if (!found.matched)
        row.errors.push(`\`${name}\` matches no parameter. ${catalog.params.size ? "The project's params() describes none with such a name." : 'Patterns need the project to describe its parameters with params(context).'}`);
      row.vectors = found.vectors;
      if (found.vectors.length)
        row.notes.push({ kind: 'vectors', text: `\`${name}\` leaves out its vectors (${found.vectors.slice(0, 5).join(', ')}${found.vectors.length > 5 ? '...' : ''}): name them to tune them as curves.` });
      for (const matched of found.names) {
        if (taken.has(matched)) continue;
        taken.add(matched);
        const parameter = read_parameter(matched, given, { described: description_of(catalog, matched), decimal });
        row.parameters.push(parameter);
        row.knobs.push(...parameter.knobs);
        row.errors.push(...parameter.errors);
      }
      return row;
    }
    const row = read_parameter(name, given, { described: description_of(catalog, name), decimal });
    if (!catalog) {
      // what the project may complete isn't a problem yet
      const complete = is_given(given) && (('min' in given && 'max' in given) || 'categories' in given || Array.isArray(given.value));
      const waits = ('around' in (given ?? {}) || row.type === 'Curve') && !('value' in given) && !('size' in given);
      const unfocused = 'focus' in (given ?? {}) && row.errors.includes(no_value_to_focus(`\`${name}\``));
      if (!complete || waits || unfocused || (!('type' in given) && row.errors.some(e => e.includes('say `type: Integer`')))) return { ...row, errors: [] };
    } else if (!catalog.params.size && (!given || Object.keys(given).length === 0)) {
      return { ...row, errors: [`\`${name}\` needs a range (\`min\` and \`max\`) or a list of \`categories\`: the project doesn't describe its parameters with params(context).`] };
    } else if (catalog.params.size && !row.described && !catalog.updating) {
      const suggestion = close_match(name, [...catalog.params.keys()]);
      row.notes.push({ kind: 'unknown', suggestion, text: `\`${name}\` isn't among the parameters the project describes${suggestion ? `: did you mean \`${suggestion}\`?` : '.'}` });
    }
    return row;
  });
};

/** What is wrong with the search space: [{path, message}] */
export const check_space = (config, options) => {
  const search_space = config?.search_space;
  const error = (name, message) => ({ path: name === null ? ['search_space'] : ['search_space', name], message });
  if (!search_space || (typeof search_space === 'object' && Object.keys(search_space).length === 0))
    return [error(null, 'The configuration must list the parameters to tune in `search_space`.')];
  if (Array.isArray(search_space))
    return [error(null, '`search_space` is a mapping now: `name: {min: 0.0, max: 1.0}` or `name: {categories: [a, b]}`, instead of a list of `- Real:`, `- Integer:` and `- Categorical:`.')];
  if (!is_object(search_space)) return [error(null, `\`search_space\` must be a mapping of parameters, like \`threshold: {min: 0.0, max: 1.0}\`, not \`${py(search_space)}\`.`)];
  const rows = read_space(config, options);
  const errors = rows.flatMap(row => row.errors.map(message => error(row.name, message)));
  if (!errors.length && options?.catalog && !rows.some(row => row.pattern ? row.parameters.length : !row.left_out))
    errors.push(error(null, 'The `search_space` leaves no parameter to tune.'));
  return errors;
};

/** What the search really moves: a number or a choice each, and a few for a curve */
export const space_knobs = rows => rows.flatMap(row => row.knobs);

// ---- what to recommend, like qaboard/tuning/bayesian.py

/** How many evaluations to plan, the baseline included. Not more than there are combinations, unless trying them again says more: `noisy` */
export const recommended_evaluations = (knobs, noisy = false) => {
  const more_choices = knobs.reduce((n, k) => n + Math.max(0, (k.choices ?? 0) - 3), 0);
  const budget = Math.min(100, 15 + 5 * knobs.length + 2 * more_choices);
  const combinations = !noisy && knobs.length && knobs.every(k => is_number(k.count)) ? knobs.reduce((n, k) => n * k.count, 1) : Infinity;
  return Math.max(1, Math.min(budget, combinations));
};
/** How many of them cover the ranges before the model picks, the baseline included */
export const recommended_startup = knobs => Math.min(12, Math.max(4, 3 + knobs.length));

/** A range over orders of magnitude is better searched on a log scale */
export const suggest_log = row => ['Real', 'Integer'].includes(row.type) && !row.errors.length && !row.log && !row.step && row.low > 0 && row.high / row.low >= 100;
