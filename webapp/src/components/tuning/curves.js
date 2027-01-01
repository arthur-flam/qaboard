// Curves: a vector or a matrix (a tone curve, gains per frequency band, a lens-shading grid, a color matrix) that an automated
// tuning changes as a whole, through a few points on it. Here for the form's preview and the plots of the results.
// How it works, and why: qaboard/tuning/curves.py, which makes the values the runs get. Same answers, on
// tests/fixtures/curves.json.
import { is_number, is_object } from '../../utils/types';
import { closest_name } from './batchSearch';

/** What goes between the points (`curve:`), the default first, with a line for people to choose. `points`: whether it has a number of points to choose;
 * `vector_only`: not for matrices; `monotonic`: false when it can't keep a curve that only goes up */
export const CURVE_FAMILIES = [
  { id: 'smooth', label: 'Smooth', description: 'Through its points, and never beyond them', points: true },
  { id: 'linear', label: 'Straight lines', description: 'Between its points, like hardware that interpolates a table', points: true },
  { id: 'cubic', label: 'Cubic spline', description: 'Through its points, rounder, may overshoot between them', points: true, monotonic: false },
  { id: 'bezier', label: 'Bézier', description: 'Pulled by control points: each one moves the whole curve', points: true },
  { id: 'bspline', label: 'B-spline', description: 'Pulled by control points: each one moves its part of the curve', points: true },
  { id: 'tone', label: 'Tone', description: 'Mid-tones and contrast: 2 numbers, for curves that only go up, or down', points: false, vector_only: true },
  { id: 'basis', label: 'Your own basis', description: 'A mix of vectors you give, like the main ways your tables differ', points: false },
];
const FAMILIES = CURVE_FAMILIES.map(f => f.id);
export const DEFAULT_AROUND = 0.3;
export const DEFAULT_POINTS = 4;
const DEFAULT_MONOTONIC_POINTS = 5;
const DEFAULT_GRID_POINTS = 3;
const EACH_VECTOR = 5, EACH_MATRIX = 9;
export const MAX_KNOBS = 32;
const AUTO_MONOTONIC = 16;
const REALS = 2, CODES = 32;
const HALF_WAY = 0.48;
const CONTROL_POINTS = ['bezier', 'bspline'];
const POINTLESS = ['tone', 'basis'];
const MAX_TONE = 0.9, SCRATCH_TONE = 0.8;
export const KEYS = ['value', 'size', 'shape', 'curve', 'points', 'around', 'min', 'max', 'step', 'integer', 'monotonic', 'change', 'fixed_ends', 'keep_sum', 'log', 'basis'];
const IGNORED = ['name', 'key', 'type', 'unit', 'description', 'default', 'group', 'source', 'structural', 'readonly', 'categories'];

const is_count = v => is_number(v) && Number.isInteger(v);
const half_up = x => Math.floor(x + 0.5);
const digits = (x, n = 6) => Number(x.toPrecision(n)) + 0; // no -0
const product = list => list.reduce((a, b) => a * b, 1);
const clip = (v, low, high) => Math.min(high, Math.max(low, v));
const range = n => Array.from({ length: n }, (_, i) => i);
const given = spec => Object.fromEntries(Object.entries(spec).filter(([, v]) => v !== null && v !== undefined));

// how Python writes a value in messages
const json = v => Array.isArray(v) ? `[${v.map(json).join(', ')}]` : is_object(v) ? `{${Object.entries(v).map(([k, x]) => `"${k}": ${json(x)}`).join(', ')}}` : JSON.stringify(v) ?? 'null';
const py = v => {
  const text = typeof v === 'string' ? v : json(v);
  return text.length <= 40 ? text : `${text.slice(0, 38)}…`;
};

const shape_of = value => {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (value.every(is_number)) return [value.length];
  if (value.every(row => Array.isArray(row) && row.length > 0 && row.length === value[0].length && row.every(is_number))) return [value.length, value[0].length];
  return null;
};
const axes_of = shape => range(shape.length).filter(i => shape[i] > 1);

const direction_of = flat => {
  if (flat[0] === flat.at(-1)) return null;
  const pairs = range(flat.length - 1);
  return pairs.every(i => flat[i + 1] >= flat[i]) ? 'increasing' : pairs.every(i => flat[i + 1] <= flat[i]) ? 'decreasing' : null;
};
const auto_monotonic = (flat, axes) => axes.length === 1 && flat.length >= AUTO_MONOTONIC && direction_of(flat) !== null;
const default_change = flat => {
  const one_sign = flat.every(v => v >= 0) || flat.every(v => v <= 0);
  const zeros = flat.filter(v => v === 0).length;
  return one_sign && zeros < (flat.length > EACH_MATRIX ? flat.length / 2 : 1) ? 'gain' : 'offset';
};
// Whether entries are integers, when the spec doesn't say. null: it can't be told
const guessed_integer = (flat, spec) => {
  const values = flat ?? [spec.min, spec.max];
  if (!values.every(Number.isInteger)) return false;
  if (spec.step !== undefined) return Number.isInteger(spec.step);
  if (flat === null) return spec.max - spec.min <= REALS ? false : null;
  const top = highest(flat.map(Math.abs));
  return top <= REALS ? false : flat.length >= AUTO_MONOTONIC && top >= CODES ? true : null;
};
// (no Math.max(...flat): tables can be long)
const lowest = flat => flat.reduce((a, b) => Math.min(a, b));
const highest = flat => flat.reduce((a, b) => Math.max(a, b));
const index_of_largest = list => list.reduce((best, v, i) => Math.abs(v) > Math.abs(list[best]) ? i : best, 0);

/** A curve's spec from what params() says of a parameter with a `shape`, and what the configuration says of it, which wins */
export const from_description = (description, spec = {}) => {
  const from = Object.fromEntries(['value', 'min', 'max', 'step', 'curve', 'basis'].filter(k => description[k] !== null && description[k] !== undefined).map(k => [k, description[k]]));
  if (from.value === undefined && description.shape?.length) from.shape = [...description.shape];
  if (['Integer', 'Real'].includes(description.type)) from.integer = description.type === 'Integer';
  // who chooses another kind of curve, or its points, doesn't have to undo the project's choice
  if (![undefined, null, 'basis'].includes(spec.curve) || (spec.points ?? null) !== null) {
    delete from.basis;
    if (POINTLESS.includes(from.curve)) delete from.curve;
  }
  if (spec.basis) delete from.curve;
  return { ...from, ...spec };
};

const check_positions = (positions, length) => {
  if (positions.length < 1 || !positions.every(p => is_count(p) && p >= 0 && p < length)) return `must be entries of the curve, from 0 to ${length - 1}`;
  return positions.some((p, i) => i > 0 && positions[i - 1] >= p) ? 'must be in increasing order' : null;
};

export const family_of = spec => spec.curve ?? (spec.basis ? 'basis' : 'smooth');
const is_each = (spec, count, axes) => spec.points === undefined
  ? family_of(spec) === 'smooth' && count <= (axes.length === 2 ? EACH_MATRIX : EACH_VECTOR)
  : spec.points === 'each';
const change_of = (spec, flat) => spec.change ?? (family_of(spec) === 'basis' ? 'offset' : default_change(flat));

const check_family = (at, spec, shape, axes) => {
  const family = family_of(spec);
  const { points, basis } = spec;
  if (!FAMILIES.includes(family)) return `${at}'s \`curve\` must be one of ${FAMILIES.join(', ')}, not ${py(family)}.`;
  if (basis !== undefined) {
    if (family !== 'basis') return `${at} has its own \`basis\`: remove \`curve: ${family}\`, or the \`basis\`.`;
    const of = shape.length === 1 ? `${shape[0]} numbers` : `${shape[0]} rows of ${shape[1]} numbers`;
    if (!Array.isArray(basis) || basis.length === 0 || basis.some(b => json(shape_of(b)) !== json(shape)))
      return `${at}'s \`basis\` must be a list of vectors like its value: ${of} each.`;
    const zeros = basis.findIndex(b => b.flat().every(v => v === 0));
    if (zeros >= 0) return `${at}'s \`basis\` has only zeros in its vector ${zeros + 1}: it changes nothing.`;
    if (spec.value === undefined) return `${at} uses \`basis\`, which needs its current \`value\`.`;
    if (spec.fixed_ends) return `${at} uses \`fixed_ends\` with its own \`basis\`: give vectors that are 0 at both ends instead.`;
  } else if (family === 'basis') return `${at} uses \`curve: basis\`: give the \`basis\`, a list of vectors like its value.`;
  if (POINTLESS.includes(family) && points !== undefined) return `${at} uses \`curve: ${family}\`, which has no points: remove \`points\`.`;
  if (family === 'tone') {
    if (axes.length !== 1) return `${at} is a matrix: \`curve: tone\` is for vectors.`;
    if (spec.change !== undefined) return `${at} uses \`curve: tone\`: remove \`change\`, it has its own.`;
  }
  if (CONTROL_POINTS.includes(family) && Array.isArray(points) && (axes.length === 1 || points.some(Array.isArray)))
    return `${at} uses \`curve: ${family}\`, whose control points are evenly spaced: say how many \`points\`, not where.`;
  if (family !== 'smooth' && points === 'each') return `${at} uses \`points: each\`, which moves each entry on its own: remove \`curve: ${family}\`.`;
  return null;
};

/** What's wrong with a curve, with the messages of qaboard/tuning/curves.py: [] when nothing is */
export const check_curve = (name, raw) => {
  const at = `\`${name}\``;
  if (!is_object(raw)) return [`${at} is a curve: give its settings as a mapping, like \`{type: Curve, points: 4, around: 0.2}\`.`];
  const spec = given(raw);
  const unknown = Object.keys(spec).find(k => !KEYS.includes(k) && !IGNORED.includes(k));
  if (unknown !== undefined) {
    const close = closest_name(unknown, KEYS);
    return [`${at} has an unknown setting \`${unknown}\`${close ? `: did you mean \`${close}\`?` : '.'} A curve has: ${KEYS.join(', ')}.`];
  }

  const { value } = spec;
  let { shape } = spec;
  let current_shape;
  if (value !== undefined) {
    current_shape = shape_of(value);
    if (current_shape === null) return [`${at}'s \`value\` must be a list of numbers, or a matrix: a list of rows with as many numbers each.`];
    const long = list => JSON.stringify(list.filter(n => n !== 1));
    if (shape !== undefined && (!Array.isArray(shape) || long(shape) !== long(current_shape))) return [`${at}'s \`value\` has a shape of ${json(current_shape)}, not ${py(shape)}.`];
    if (spec.size !== undefined && spec.size !== product(current_shape)) return [`${at}'s \`value\` has ${product(current_shape)} entries, not ${py(spec.size)}.`];
    if (spec.log) return [`${at} uses \`log\`, which is for curves without a current \`value\`: \`change: gain\` already moves small and large values alike.`];
  } else {
    if (shape === undefined) {
      if (spec.size === undefined) return [`${at} is a curve: give its current \`value\`, or its \`size\` with \`min\` and \`max\` to search it from scratch.`];
      shape = [spec.size];
    }
    if (!Array.isArray(shape) || shape.length < 1 || shape.length > 2 || !shape.every(n => is_count(n) && n >= 1))
      return [`${at} must be a vector (\`size: 64\`) or a matrix (\`shape: [13, 17]\`), not ${py(shape)}.`];
    current_shape = shape;
  }
  const count = product(current_shape);
  if (count < 2) return [`${at} has a single entry: tune it as a number.`];
  const axes = axes_of(current_shape);

  const family_problem = check_family(at, spec, current_shape, axes);
  if (family_problem) return [family_problem];
  const family = family_of(spec);

  const { min: low, max: high } = spec;
  for (const key of ['min', 'max', 'step', 'around'])
    if (key in spec && !is_number(spec[key])) return [`${at}'s \`${key}\` must be a number, not ${py(spec[key])}.`];
  for (const key of ['integer', 'fixed_ends', 'keep_sum', 'log'])
    if (key in spec && typeof spec[key] !== 'boolean') return [`${at}'s \`${key}\` must be \`true\` or \`false\`, not ${py(spec[key])}.`];
  if (low !== undefined && high !== undefined && low >= high) return [`${at}'s \`min\` (${py(low)}) must be smaller than its \`max\` (${py(high)}).`];
  if (spec.step !== undefined && spec.step <= 0) return [`${at}'s \`step\` must be above 0.`];
  if (value === undefined) {
    if (low === undefined || high === undefined) return [`${at} has no current \`value\`: give the \`min\` and \`max\` of its entries.`];
    for (const key of ['around', 'change'])
      if (key in spec) return [`${at} uses \`${key}\`, which needs its current \`value\`.`];
    if (spec.log && low <= 0) return [`${at} uses \`log\`, so its \`min\` (${py(low)}) must be above 0.`];
  }

  const flat = value === undefined ? null : value.flat();
  if (flat !== null) {
    if (![undefined, 'gain', 'offset'].includes(spec.change)) return [`${at}'s \`change\` must be \`gain\` (the points multiply the curve) or \`offset\` (they add to it), not ${py(spec.change)}.`];
    const change = family === 'tone' ? 'gain' : change_of(spec, flat);
    const around = spec.around ?? DEFAULT_AROUND;
    const zeros = flat.every(v => v === 0);
    if (around <= 0) return [`${at}'s \`around\` must be above 0, like 0.2 for 20% around the current curve.`];
    if (family === 'tone' && around > MAX_TONE) return [`${at}'s \`around\` is at most ${MAX_TONE} with \`curve: tone\`, not ${py(around)}.`];
    if (change === 'gain' && around > 1) return [`${at}'s \`around\` is at most 1 (from nothing to twice the current values), not ${py(around)}: use \`change: offset\` to go further.`];
    if (change === 'gain' && family !== 'tone' && zeros) return [`${at} is all zeros, which a gain can't change: use \`change: offset\`.`];
    if (change === 'offset' && zeros && (low === undefined || high === undefined)) return [`${at} is all zeros: give \`min\` and \`max\`, so that \`around\` means something.`];
  }

  const { monotonic, points } = spec;
  if (![undefined, true, false, 'increasing', 'decreasing'].includes(monotonic)) return [`${at}'s \`monotonic\` must be \`true\`, \`false\`, \`increasing\` or \`decreasing\`, not ${py(monotonic)}.`];
  if (monotonic && axes.length !== 1) return [`${at} is a matrix: \`monotonic\` is for vectors.`];
  if (monotonic && flat !== null) {
    const direction = direction_of(flat);
    if (direction === null || ![true, direction].includes(monotonic))
      return [`${at} is \`monotonic\`, and its current value isn't${typeof monotonic === 'string' ? ` ${monotonic}` : ''}: fix it, or remove \`monotonic\`.`];
  }
  const is_monotonic = !!monotonic || (monotonic === undefined && flat !== null && auto_monotonic(flat, axes));
  if (family === 'tone' && (monotonic === false || (flat !== null && direction_of(flat) === null)))
    return [`${at} uses \`curve: tone\`, which is for curves that only go up, or down${monotonic === false ? ': remove `monotonic: false`' : ', and its current value is not one'}.`];
  if (family === 'cubic' && is_monotonic)
    return [`${at} only goes up or down, and \`curve: cubic\` can overshoot between its points: use \`curve: smooth\`, or say \`monotonic: false\`.`];

  const lengths = axes.map(i => current_shape[i]);
  const list = Array.isArray(points);
  let each = false;
  const bad_count = (n, length) => is_count(n) && n >= 1 && n <= length ? null : `must be from 1 to its ${length} entries`;
  if (points === undefined || points === 'each') {
    each = is_each(spec, count, axes);
    if (each && count > MAX_KNOBS) return [`${at} has ${count} entries: \`points: each\` is for ${MAX_KNOBS} at most. Give a number of points, like \`points: ${DEFAULT_POINTS}\`.`];
  } else {
    if (axes.length === 1) {
      const problem = list ? check_positions(points, lengths[0]) : bad_count(points, lengths[0]);
      if (problem) return [`${at}'s \`points\`, ${py(points)}, ${problem}.`];
    } else {
      const pair = list ? points : [points, points];
      if (pair.length !== 2) return [`${at} is a matrix: \`points\` is a number, or one for its rows and one for its columns, like \`[3, 4]\`, not ${py(points)}.`];
      for (const [i, n] of pair.entries()) {
        const problem = Array.isArray(n) ? check_positions(n, lengths[i]) : bad_count(n, lengths[i]);
        if (problem) return [`${at}'s \`points\`, ${py(n)}, ${problem}.`];
      }
    }
    if (is_monotonic && flat !== null && list)
      for (let i = 1; i < points.length; i++)
        if (flat[points[i - 1]] === flat[points[i]])
          return [`${at} has the same value at entries ${points[i - 1]} and ${points[i]}: a monotonic curve can't move them apart, keep one in \`points\`.`];
  }
  if (spec.fixed_ends) {
    if (axes.length !== 1) return [`${at} is a matrix: \`fixed_ends\` is for vectors.`];
    if (value === undefined && !is_monotonic) return [`${at} uses \`fixed_ends\`: without a current \`value\`, it needs \`monotonic\`, which says the ends are its \`min\` and \`max\`.`];
    if (list && (points[0] !== 0 || points.at(-1) !== lengths[0] - 1)) return [`${at} uses \`fixed_ends\`: its \`points\` must include its first and last entries, 0 and ${lengths[0] - 1}.`];
  }
  if (value === undefined && is_monotonic && !POINTLESS.includes(family) && (points === 1 || (list && points.length === 1))) return [`${at} is \`monotonic\`: give it 2 \`points\` at least.`];
  if (spec.keep_sum) {
    if (!each) return [`${at} uses \`keep_sum\`, which needs \`points: each\`.`];
    if (value === undefined || is_monotonic) return [`${at} uses \`keep_sum\`, which needs a current \`value\` that isn't \`monotonic\`.`];
  }
  const not_whole = flat !== null && !flat.every(Number.isInteger);
  if (spec.integer && (not_whole || !Number.isInteger(spec.step ?? 1)))
    return [`${at} says \`integer: true\`, and its ${not_whole ? 'current value' : '`step`'} isn't made of whole numbers.`];
  if (spec.integer === undefined && guessed_integer(flat, spec) === null)
    return [`${at} has only whole numbers: say \`integer: true\` if your code needs them whole, else \`integer: false\`.`];
  const knobs = curve_knobs(name, normalized(spec));
  if (knobs.length === 0) return [`${at} has nothing to tune: \`min\`, \`max\` or \`fixed_ends\` leave no room to its ${POINTLESS.includes(family) ? 'knobs' : 'points'}.`];
  if (knobs.length > MAX_KNOBS) return [`${at} would have ${knobs.length} knobs: ${MAX_KNOBS} at most, and a search finds more with under 10. Use fewer ${family === 'basis' ? 'vectors' : '`points`'}.`];
  return [];
};

const even_positions = (n, length) => n === 1 ? [Math.floor((length - 1) / 2)] : [...new Set(range(n).map(i => half_up(i * (length - 1) / (n - 1))))];

const monotonic_positions = (n, flat) => {
  if (n === 1) return [Math.floor((flat.length - 1) / 2)];
  const up = flat.at(-1) > flat[0] ? flat : flat.map(v => -v);
  const positions = [];
  for (let i = 0; i < n; i++) {
    const even = i * (flat.length - 1) / (n - 1);
    const by_value = i === n - 1 ? flat.length - 1 : i === 0 ? 0 : Math.max(0, up.findIndex(v => v >= up[0] + (up.at(-1) - up[0]) * i / (n - 1)));
    const position = half_up((even + by_value) / 2);
    if (positions.length === 0 || up[position] > up[positions.at(-1)]) positions.push(position);
  }
  return positions;
};

// The entry where each control point acts most, to name and show it. `by_value`: control points are evenly spaced along its values
const control_positions = (family, n, length, by_value = null) => {
  if (n === 1) return [Math.floor((length - 1) / 2)];
  let positions;
  if (by_value === null) positions = centers(family, n).map(c => half_up(c * (length - 1)));
  else {
    const up = by_value.at(-1) > by_value[0] ? by_value : by_value.map(v => -v);
    positions = centers(family, n).map((c, i) => i === n - 1 ? length - 1 : Math.max(0, up.findIndex(v => v >= up[0] + (up.at(-1) - up[0]) * c)));
  }
  for (let i = 1; i < n; i++) positions[i] = Math.max(positions[i], positions[i - 1] + 1);
  for (let i = n - 1; i >= 0; i--) positions[i] = Math.min(positions[i], length - n + i);
  return positions;
};

const normalized = raw => {
  const spec = given(raw);
  const { value, points, step } = spec;
  const shape = value !== undefined ? shape_of(value) : spec.shape ?? [spec.size];
  const axes = axes_of(shape);
  const lengths = axes.map(i => shape[i]);
  const flat = value === undefined ? null : value.flat();
  let { monotonic } = spec;
  if (flat !== null) {
    if (monotonic || (monotonic === undefined && auto_monotonic(flat, axes))) monotonic = direction_of(flat);
  } else if (monotonic === true) monotonic = 'increasing';
  monotonic ||= null;

  const family = family_of(spec);
  const control = CONTROL_POINTS.includes(family);
  if (family === 'tone') monotonic ??= flat === null ? 'increasing' : direction_of(flat);
  const each = is_each(spec, product(shape), axes);
  let positions;
  if (each) positions = lengths.map(range);
  else if (POINTLESS.includes(family)) positions = [];
  else if (axes.length === 1) {
    const n = Math.min(lengths[0], Array.isArray(points) ? Infinity : points ?? (monotonic ? DEFAULT_MONOTONIC_POINTS : DEFAULT_POINTS) + (family === 'bspline' ? 1 : 0)); // (a B-spline of 4 is a Bézier curve)
    positions = [Array.isArray(points) ? [...points] : control ? control_positions(family, n, lengths[0], monotonic ? flat : null) : monotonic && flat !== null ? monotonic_positions(n, flat) : even_positions(n, lengths[0])];
  } else {
    const pair = Array.isArray(points) ? points : [points, points];
    positions = pair.map((n, i) => {
      if (Array.isArray(n)) return [...n];
      const count = Math.min(lengths[i], n ?? DEFAULT_GRID_POINTS);
      return control ? control_positions(family, count, lengths[i]) : even_positions(count, lengths[i]);
    });
  }

  const top = flat === null ? null : highest(flat.map(Math.abs));
  const integer = spec.integer ?? !!guessed_integer(flat, spec);
  // codes on 8, 10, 12 bits...: going above the largest would overflow in people's code. `max` says otherwise
  const high = spec.max ?? (integer && monotonic && flat !== null ? highest(flat) : null);
  const described = {
    value: value ?? null, shape: [...shape], curve: family, positions, each, min: spec.min ?? null, max: high, step: step ?? null, integer,
    monotonic, fixed_ends: spec.fixed_ends ?? false,
  };
  if (flat === null) return { ...described, log: spec.log ?? false };
  const change = family === 'tone' ? null : change_of(spec, flat);
  const around = { change, around: spec.around ?? DEFAULT_AROUND, scale: change !== 'offset' ? null : top || (spec.max - spec.min) / 2, keep_sum: spec.keep_sum ?? false };
  if (family !== 'basis') return { ...described, ...around };
  const vectors = spec.basis.map(b => b.flat());
  const largest = highest(vectors.map(b => highest(b.map(Math.abs))));
  return { ...described, ...around, basis: vectors.map(b => b.map(v => digits(v / largest))) };
};

/** The curve of a spec, as `describe()` in curves.py gives it to the web app: what the functions below read. Throws what's wrong. */
export const parse_curve = (name, spec) => {
  const [error] = check_curve(name, spec);
  if (error) throw new Error(error);
  const curve = normalized(spec);
  return { ...curve, knobs: curve_knobs(name, curve) };
};

const bounds_of = (curve, flat) => {
  const low = curve.min ?? -Infinity, high = curve.max ?? Infinity;
  return flat === null ? [low, high] : [Math.min(low, lowest(flat)), Math.max(high, highest(flat))];
};
const columns_of = (curve, flat) => axes_of(curve.shape).length === 2 ? curve.shape[1] : flat.length;

// The values that the points at these entries move. Of a monotonic curve, control points are evenly spaced values
const values_at = (curve, flat, at) => {
  if (!CONTROL_POINTS.includes(curve.curve) || !curve.monotonic || at.length === 1) return at.map(entry => flat[entry]);
  return centers(curve.curve, at.length).map(c => flat[0] + c * (flat.at(-1) - flat[0]));
};

const curve_knobs = (name, curve) => {
  const { positions, shape, monotonic, around } = curve;
  const reaching = (labels, reach) => labels.map(label => ({ name: `${name}[${label}]`, at: null, low: -reach, high: reach }));
  if (curve.curve === 'tone') return reaching(['midtones', 'contrast'], around ?? SCRATCH_TONE);
  if (curve.curve === 'basis') return reaching(curve.basis.map((_, i) => `basis ${i + 1}`), digits(around * (curve.change === 'gain' ? 1 : curve.scale)));
  const axes = axes_of(shape);
  const flat = curve.value === null ? null : curve.value.flat();
  let entries = axes.length === 1 ? positions[0].map(p => [p, `[${p}]`]) : positions[0].flatMap(r => positions[1].map(c => [r * shape[1] + c, `[${r},${c}]`]));
  if (entries.length === 1) entries = [[entries[0][0], '[level]']];
  const fixed = new Set(curve.fixed_ends ? [0, product(shape) - 1] : []);
  if (flat === null) {
    const [low, high] = monotonic ? [0, 1] : [curve.min, curve.max];
    return entries.filter(([at]) => !fixed.has(at)).map(([at, label]) => ({ name: `${name}${label}`, at, low, high }));
  }
  const [low, high] = bounds_of(curve, flat);
  const gain = curve.change === 'gain';
  if (curve.keep_sum) {
    const columns = columns_of(curve, flat);
    for (let start = 0; start < flat.length; start += columns) fixed.add(start + index_of_largest(flat.slice(start, start + columns)));
  }
  const current = values_at(curve, flat, entries.map(([at]) => at));
  return entries.map(([at, label], i) => {
    const v = current[i];
    const unit = gain ? Math.abs(v) : curve.scale;
    let down = Math.min(around * unit, v - low), up = Math.min(around * unit, high - v);
    if (monotonic) {
      let before = i > 0 ? current[i - 1] : null, after = i + 1 < entries.length ? current[i + 1] : null;
      if (monotonic === 'decreasing') [before, after] = [after, before];
      if (before !== null) down = Math.min(down, HALF_WAY * (v - before));
      if (after !== null) up = Math.min(up, HALF_WAY * (after - v));
    }
    const reach = !gain ? [-down, up]
      : v === 0 ? (monotonic || curve.each ? [0, 0] : [-around, around])
      : v > 0 ? [-down / v, up / v] : [-up / -v, down / -v];
    return { name: `${name}${label}`, at, low: digits(reach[0]), high: digits(reach[1]), moves: !fixed.has(at) && reach[1] - reach[0] > 1e-9 };
  }).filter(k => k.moves).map(({ moves: _moves, ...knob }) => knob);
};

const end_slope = (h0, h1, s0, s1) => {
  const d = ((2 * h0 + h1) * s0 - h0 * s1) / (h0 + h1);
  if (d * s0 <= 0) return 0;
  return s0 * s1 <= 0 && Math.abs(d) > 3 * Math.abs(s0) ? 3 * s0 : d;
};

/** Monotone cubic interpolation: a function of one number, that stays between the values of the points around it */
export const pchip = (x, y) => {
  const last = x.length - 1;
  if (last === 0) return () => y[0];
  const h = range(last).map(i => x[i + 1] - x[i]);
  const slope = range(last).map(i => (y[i + 1] - y[i]) / h[i]);
  const d = last === 1 ? [slope[0], slope[0]] : x.map((_, i) => {
    if (i === 0) return end_slope(h[0], h[1], slope[0], slope[1]);
    if (i === last) return end_slope(h[last - 1], h[last - 2], slope[last - 1], slope[last - 2]);
    if (slope[i - 1] * slope[i] <= 0) return 0;
    const w1 = 2 * h[i] + h[i - 1], w2 = h[i] + 2 * h[i - 1];
    return (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
  });
  return raw => {
    const at = clip(raw, x[0], x[last]);
    let i = 0;
    while (i < last - 1 && at >= x[i + 1]) i++;
    const t = at - x[i];
    const c = (3 * slope[i] - 2 * d[i] - d[i + 1]) / h[i];
    const b = (d[i] + d[i + 1] - 2 * slope[i]) / h[i] ** 2;
    return y[i] + t * (d[i] + t * (c + t * b));
  };
};

// The degree and the knots of a cubic B-spline of n control points over [0, 1], that ends on the first and the last
const knots_of = n => {
  const degree = Math.min(3, n - 1);
  const inside = n - degree;
  return [degree, [...Array(degree).fill(0), ...range(inside + 1).map(i => i / inside), ...Array(degree).fill(1)]];
};
// Where the control points are along [0, 1]: with these values the curve is a straight line
const centers = (family, n) => {
  if (family === 'bezier') return range(n).map(i => i / (n - 1));
  const [degree, knots] = knots_of(n);
  return range(n).map(i => knots.slice(i + 1, i + degree + 1).reduce((a, b) => a + b, 0) / degree);
};

/** How much of each of the n control points there is at a number of [0, 1]: positive numbers whose sum is 1 */
export const control_weights = (family, n) => {
  if (n === 1) return () => [1];
  const [degree, knots] = family === 'bspline' ? knots_of(n) : [n - 1, [...Array(n).fill(0), ...Array(n).fill(1)]];
  const last = knots.length - degree - 2;
  return raw => {
    const u = clip(raw, 0, 1);
    let interval = degree;
    while (interval < last && knots[interval + 1] <= u) interval++;
    let weights = range(knots.length - 1).map(i => i === interval ? 1 : 0);
    for (let d = 1; d <= degree; d++)
      weights = weights.map((w, i) => {
        if (i >= knots.length - 1 - d) return 0;
        const left = knots[i + d] - knots[i], right = knots[i + d + 1] - knots[i + 1];
        return (left > 0 ? (u - knots[i]) / left * w : 0) + (right > 0 ? (knots[i + d + 1] - u) / right * weights[i + 1] : 0);
      });
    return weights.slice(0, n);
  };
};

const linear = (x, y) => raw => {
  const at = clip(raw, x[0], x.at(-1));
  let i = 0;
  while (i < x.length - 2 && at >= x[i + 1]) i++;
  return y[i] + (y[i + 1] - y[i]) * (at - x[i]) / (x[i + 1] - x[i]);
};

const natural_cubic = (x, y) => {
  const n = x.length;
  if (n < 3) return pchip(x, y);
  const h = range(n - 1).map(i => x[i + 1] - x[i]);
  const slope = range(n - 1).map(i => (y[i + 1] - y[i]) / h[i]);
  const diagonal = range(n - 2).map(i => 2 * (h[i] + h[i + 1])), right = range(n - 2).map(i => 6 * (slope[i + 1] - slope[i]));
  for (let i = 1; i < n - 2; i++) {
    const w = h[i] / diagonal[i - 1];
    diagonal[i] -= w * h[i];
    right[i] -= w * right[i - 1];
  }
  const m = Array(n).fill(0);
  for (let i = n - 3; i >= 0; i--) m[i + 1] = (right[i] - h[i + 1] * m[i + 2]) / diagonal[i];
  return raw => {
    const at = clip(raw, x[0], x[n - 1]);
    let i = 0;
    while (i < n - 2 && at >= x[i + 1]) i++;
    const a = x[i + 1] - at, b = at - x[i];
    return (m[i] * a ** 3 + m[i + 1] * b ** 3) / (6 * h[i]) + (y[i] / h[i] - m[i] * h[i] / 6) * a + (y[i + 1] / h[i] - m[i + 1] * h[i] / 6) * b;
  };
};

// The curve of these points, a function of one number. Control points are evenly spaced from the first `x` to the last
const through = (family, x, y) => {
  if (x.length === 1) return () => y[0];
  if (family === 'linear') return linear(x, y);
  if (family === 'cubic') return natural_cubic(x, y);
  if (!CONTROL_POINTS.includes(family)) return pchip(x, y);
  const weights = control_weights(family, y.length);
  return at => weights((at - x[0]) / (x.at(-1) - x[0])).reduce((sum, w, i) => sum + w * y[i], 0);
};

// From [0, 1] to itself, always going up: see tone() in curves.py
const tone = (midtones, contrast) => {
  const gamma = Math.log(0.5 * (1 + midtones)) / Math.log(0.5);
  return raw => {
    const t = clip(raw, 0, 1) ** gamma;
    const a = t ** (1 + contrast), b = (1 - t) ** (1 + contrast);
    return a / (a + b);
  };
};

const entries_of = curve => {
  const { positions, shape } = curve;
  return axes_of(shape).length === 1 ? positions[0] : positions[0].flatMap(r => positions[1].map(c => r * shape[1] + c));
};

const interpolated = (curve, values) => {
  const { positions, shape, each } = curve;
  if (each) return values;
  if (axes_of(shape).length === 1) return range(product(shape)).map(through(curve.curve, positions[0], values));
  const [rows, columns] = shape;
  const n = positions[1].length;
  const wide = positions[0].map((_, r) => range(columns).map(through(curve.curve, positions[1], values.slice(r * n, (r + 1) * n))));
  const along = range(columns).map(c => through(curve.curve, positions[0], wide.map(row => row[c])));
  return range(rows).flatMap(r => along.map(f => f(r)));
};

const rounded = (curve, flat, current) => {
  const [low, high] = bounds_of(curve, current);
  const step = curve.step ?? (curve.integer ? 1 : null);
  if (step === null) return flat.map(v => digits(clip(v, low, high)));
  const origin = curve.integer && !Number.isInteger(curve.min ?? 0) ? 0 : curve.min ?? 0;
  const [lo, hi] = curve.integer ? [Math.ceil(low), Math.floor(high)] : [low, high];
  return flat.map(v => clip(digits(origin + half_up((clip(v, low, high) - origin) / step) * step, 12), lo, hi));
};

const around_current = (curve, knobs) => {
  const flat = curve.value.flat();
  const pointless = POINTLESS.includes(curve.curve);
  const at = pointless ? [] : entries_of(curve);
  const by_entry = new Map(curve.knobs.map(k => [k.at, Number(knobs[k.name] ?? 0)]));
  const moves = pointless ? curve.knobs.map(k => Number(knobs[k.name] ?? 0)) : at.map(entry => by_entry.get(entry) ?? 0);
  if (moves.every(m => m === 0)) return flat;
  const apply = (v, m) => curve.change === 'gain' ? v * (1 + m) : v + m;
  let changed;
  if (curve.curve === 'tone') {
    const first = lowest(flat), size = highest(flat) - first;
    const f = tone(...moves);
    changed = flat.map(v => first + size * f((v - first) / size));
  } else if (curve.curve === 'basis') {
    const change = flat.map((_, i) => curve.basis.reduce((sum, b, k) => sum + moves[k] * b[i], 0));
    changed = flat.map((v, i) => apply(v, change[i]));
    if (curve.monotonic) {
      // half way between what only goes up from the left, and from the right
      const sign = curve.monotonic === 'increasing' ? 1 : -1;
      const up = changed.map(v => sign * v), down = [...up];
      for (let i = 1; i < up.length; i++) up[i] = Math.max(up[i - 1], up[i]);
      for (let i = down.length - 2; i >= 0; i--) down[i] = Math.min(down[i + 1], down[i]);
      changed = flat.map((v, i) => change[i] === 0 ? v : sign * (up[i] + down[i]) / 2);
    }
  } else if (curve.monotonic && !curve.each) {
    const points = values_at(curve, flat, at).map((v, i) => [v, apply(v, moves[i])]);
    if (curve.monotonic === 'decreasing') points.reverse();
    const x = points.map(p => p[0]), y = points.map(p => p[1]);
    const inside = through(curve.curve, x, y);
    const first = x[0], last = x.at(-1);
    changed = flat.map(v => v < first ? v + y[0] - first : v > last ? v + y.at(-1) - last : inside(v));
  } else {
    const change = interpolated(curve, moves);
    changed = flat.map((v, i) => apply(v, change[i]));
  }
  // entries that don't move keep their digits, whatever the step...
  const same = 1e-12 * highest(flat.map(Math.abs));
  const result = rounded(curve, changed, flat).map((v, i) => Math.abs(changed[i] - flat[i]) <= same ? flat[i] : v);
  if (curve.monotonic) {
    // ...and next to them, what was rounded still only goes up
    const further = curve.monotonic === 'increasing' ? Math.max : Math.min;
    for (let i = 1; i < result.length; i++) result[i] = further(result[i - 1], result[i]);
  }
  if (curve.keep_sum) {
    const columns = columns_of(curve, flat);
    const [low, high] = bounds_of(curve, flat);
    const sum = list => list.reduce((a, b) => a + b, 0);
    for (let start = 0; start < flat.length; start += columns) {
      const before = flat.slice(start, start + columns);
      const largest = start + index_of_largest(before);
      result[largest] = clip(digits(sum(before) - (sum(result.slice(start, start + columns)) - result[largest]), 12), low, high);
    }
  }
  return result;
};

const from_scratch = (curve, knobs) => {
  const { monotonic, log } = curve;
  const [low, high] = log ? [Math.log(curve.min), Math.log(curve.max)] : [curve.min, curve.max];
  if (curve.curve === 'tone') {
    const n = product(curve.shape);
    const f = tone(...curve.knobs.map(k => Number(knobs[k.name] ?? 0)));
    const flat = range(n).map(i => low + (monotonic === 'increasing' ? f(i / (n - 1)) : 1 - f(i / (n - 1))) * (high - low));
    return rounded(curve, log ? flat.map(Math.exp) : flat, null);
  }
  const by_entry = new Map(curve.knobs.map(k => [k.at, knobs[k.name]]));
  const points = entries_of(curve).map(entry => by_entry.get(entry));
  let values;
  if (monotonic) {
    const fraction = points.map(f => Number(f ?? 0.5));
    const last = points.length - 1;
    const up = points.map(() => 0);
    up[0] = curve.fixed_ends ? 0 : 0.5 * fraction[0];
    up[last] = curve.fixed_ends ? 1 : 0.5 + 0.5 * fraction[last];
    const parts = [[0, last]];
    while (parts.length) {
      const [a, b] = parts.pop();
      if (b - a < 2) continue;
      const middle = Math.floor((a + b) / 2);
      up[middle] = up[a] + fraction[middle] * (up[b] - up[a]);
      parts.push([a, middle], [middle, b]);
    }
    values = up.map(u => low + (monotonic === 'increasing' ? u : 1 - u) * (high - low));
  } else values = points.map(v => v === undefined ? (low + high) / 2 : log ? Math.log(v) : Number(v));
  const flat = interpolated(curve, values);
  return rounded(curve, log ? flat.map(Math.exp) : flat, null);
};

/**
 * The whole vector or matrix for these knobs ({name: value}): what the runs get. `curve`: from parse_curve, or an entry of the
 * batch's search space. Knobs left out stay where they are.
 */
export const decode = (curve, knobs = {}) => {
  const flat = curve.value === null ? from_scratch(curve, knobs) : around_current(curve, knobs);
  if (curve.shape.length === 1) return flat;
  const [rows, columns] = curve.shape;
  return range(rows).map(r => flat.slice(r * columns, (r + 1) * columns));
};

/**
 * What a form shows of a curve: {curve, current: the value now or null, low and high: what each entry can reach, samples: a few
 * curves the search may try, points: [{name, at, value}] where the knobs are, none for `tone` and `basis`}. Same nesting as the value. Throws like parse_curve.
 */
export const preview = (name, spec) => {
  const curve = parse_curve(name, spec);
  const { knobs, shape } = curve;
  const set = f => Object.fromEntries(knobs.map((k, i) => [k.name, k.low + clip(f(i), 0, 1) * (k.high - k.low)]));
  const nested = flat => shape.length === 1 ? flat : range(shape[0]).map(r => flat.slice(r * shape[1], (r + 1) * shape[1]));
  // a tilt each way, a bump, and waves: always the same ones, the form doesn't jump as people type
  const t = i => knobs.length === 1 ? 0.5 : i / (knobs.length - 1);
  const samples = [i => 0.9 - 0.8 * t(i), i => 0.1 + 0.8 * t(i), i => 0.1 + 0.8 * Math.sin(Math.PI * t(i)), i => 0.5 + 0.4 * Math.cos(2.5 * i)];
  const sets = samples.map(f => decode(curve, set(f)));
  // one knob at a time too: where the sum is kept, or some gains are of negative values, all up isn't the highest
  // knobs that each move the whole curve: every mix of their ends
  const corners = POINTLESS.includes(curve.curve) && knobs.length <= 5 ? range(2 ** knobs.length).map(mix => decode(curve, set(i => mix >> i & 1))) : [];
  const extremes = [0, 1].flatMap(end => [set(() => end), ...knobs.map(k => ({ [k.name]: end ? k.high : k.low }))]).map(s => decode(curve, s)).concat(corners, sets).map(v => v.flat());
  const envelope = pick => nested(extremes[0].map((_, i) => extremes.reduce((best, e) => pick(best, e[i]), curve.value?.flat()[i] ?? extremes[0][i])));
  const shown = curve.value?.flat() ?? decode(curve).flat();
  return {
    curve,
    current: curve.value,
    low: envelope(Math.min),
    high: envelope(Math.max),
    samples: sets,
    points: knobs.filter(k => k.at !== null).map(k => ({ name: k.name, at: k.at, value: shown[k.at] })),
  };
};
