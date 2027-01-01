// The automated tuning's configuration, as the guided form edits it. Pure functions, for OptimizeSetup.jsx.
//
// The YAML text stays the source of truth: it is what users can also edit by hand, what is sent to the server, and what
// `qa optimize` reads. The form reads it, and edits it in place with yaml's Document API: comments users wrote are kept.
// The checks mirror qaboard/tuning/config.py, with the same messages (tests/fixtures/tuning-config.json): the server checks again before
// starting, and the form shows once what both say. What is in the search space: search_space.js.
import { parseDocument, isMap, isScalar, visit } from "yaml";
import { with_undeclared_metrics } from "../../metrics/metricDefinitions";
import { key_metrics } from "../../metrics/keyMetrics";
import { is_number, is_object } from "../../utils/types";
import { py, g, unknown_field } from "./python_text";
import { check_space, read_space, read_parameter, space_knobs, recommended_evaluations } from "./search_space";

export const SAMPLERS = ['auto', 'gp', 'optuna', 'optuna-tpe', 'optuna-gp', 'optuna-cmaes', 'random'];
// How the batch's runs make one number. `worst`: the run furthest from the goal
export const OVER = ['mean', 'median', 'worst'];
const SETTINGS = ['objective', 'constraints', 'search_space', 'evaluations', 'preset_params', 'baseline', 'parallel_sampling', 'early_stopping',
  'pareto', 'noisy', 'solver', 'resume', 'keep_all_best_iters'];
const OBJECTIVE_FIELDS = ['goal', 'weight', 'target', 'over'];
const CONSTRAINT_FIELDS = ['min', 'max', 'over'];
const SOLVER_FIELDS = ['sampler', 'seed', 'n_startup_trials'];
const PREVIOUS_OBJECTIVE = {
  loss: "a score is the change from the current values, and limits go in `constraints`",
  margin: "limits go in `constraints`",
  reduce: "it's `over: mean`, `median` or `worst`",
};
// The page that explains the settings, on this server's docs (`docs_root`), absolute: it's shown as text
const docs_url = (docs_root = '/') => {
  const url = `${docs_root}docs/auto-optimization`;
  try {
    return new URL(url, globalThis.location?.href).href;
  } catch {
    return url;
  }
};

const is_int = x => typeof x === 'number' && Number.isInteger(x);
const is_given = x => x !== undefined && x !== null;


// The template of a new automated tuning: short, the guided form explains the rest. It starts with the project's
// main metric when its code or metrics file says which way is better.
export const template = (metrics, docs_root) => {
  const metric = [...key_metrics(metrics), ...Object.keys(metrics?.available_metrics ?? {})].find(m => ['higher', 'lower'].includes(metric_direction(m, metrics)));
  const objective = metric ? `\n  ${metric}: ${metric_direction(metric, metrics) === 'higher' ? 'max' : 'min'}` : ' {}';
  return `# Automated tuning: QA-Board runs the batch as it is, then with parameters from search_space,
# and searches for the ones that improve the objective the most.
# Settings: ${docs_url(docs_root)}
objective:${objective}
search_space: {}
`;
};


/**
 * {config, errors, decimals}. `decimals`: the parameters with a number written like 1.0. It says they aren't whole numbers, and
 * JavaScript reads 1.
 */
export const parse = text => {
  const doc = parseDocument(text ?? '');
  const errors = doc.errors.map(e => e.message.split('\n')[0]);
  let config = null;
  const decimals = new Set();
  if (errors.length === 0) {
    try {
      config = doc.toJS();
      const space = doc.get('search_space');
      if (isMap(space))
        for (const { key, value } of space.items)
          if (isMap(value) && value.items.some(i => ['min', 'max', 'step', 'value'].includes(String(i.key)) && isScalar(i.value) && is_number(i.value.value) && /[.e]/i.test(i.value.source ?? '')))
            decimals.add(String(key));
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { config: config ?? null, errors, decimals };
};

// Python's YAML reads 1e-7 as text: it wants 1.0e-7
const for_python = text => text.replace(/(?<=[\s[{,]-?\d)(?=e[-+]?\d+(?:[\s,\]}]|$))/gm, '.0');
const write = doc => for_python(doc.toString({ lineWidth: 0, flowCollectionPadding: false }));
// A parameter's fields and lists of values on one line: {min: 0, max: 1}
const as_node = (doc, value) => {
  const node = doc.createNode(value);
  visit(node, { Collection: (_, collection) => { collection.flow = true; } });
  return node;
};

// Edits the YAML in place: comments and the order of keys are kept
const edit = (text, change) => {
  const doc = parseDocument(text ?? '');
  if (doc.errors.length) return text;
  if (!isMap(doc.contents)) doc.contents = doc.createNode({});
  change(doc);
  return write(doc);
};

// undefined deletes, and the section with it when nothing is left in it
export const set = (text, path, value) => edit(text, doc => {
  if (value !== undefined) {
    // `solver:` left empty: a section to fill, not a value
    for (let i = 1; i < path.length; i++) if (!isMap(doc.getIn(path.slice(0, i)))) doc.setIn(path.slice(0, i), doc.createNode({}));
    const node = as_node(doc, value), before = doc.getIn(path, true);
    // what people wrote next to it stays
    if (isScalar(node) && isScalar(before)) node.comment = before.comment;
    return doc.setIn(path, node);
  }
  doc.deleteIn(path);
  const parent = path.length > 1 ? doc.getIn(path.slice(0, -1)) : null;
  if (path[0] !== 'objective' && isMap(parent) && parent.items.length === 0) doc.deleteIn(path.slice(0, -1));
});


// ---- the search space: {name: fields}

const space_of = doc => {
  const space = doc.get('search_space');
  if (isMap(space)) {
    space.flow = false;
    return space;
  }
  doc.set('search_space', doc.createNode({}));
  return doc.get('search_space');
};
const clean_fields = fields => {
  const kept = Object.fromEntries(Object.entries(fields ?? {}).filter(([, v]) => v !== undefined));
  return Object.keys(kept).length ? kept : null;
};

/** The fields of a parameter, that replace those it has. Nothing to say: the project's description says all */
export const setParameter = (text, name, fields) => edit(text, doc => space_of(doc).set(name, fields === false ? false : as_node(doc, clean_fields(fields))));
/** Changes some of its fields: undefined removes one */
export const changeParameter = (text, name, changes) => {
  const { config } = parse(text);
  const given = config?.search_space?.[name];
  return setParameter(text, name, { ...(is_object(given) ? given : {}), ...changes });
};
/** {name: fields}, next to those it has */
export const addParameters = (text, parameters) => edit(text, doc => {
  const space = space_of(doc);
  for (const [name, fields] of Object.entries(parameters)) if (!space.has(name)) space.set(name, as_node(doc, clean_fields(fields)));
});
export const renameParameter = (text, from, to) => edit(text, doc => {
  const space = space_of(doc);
  const pair = space.items.find(i => String(i.key) === from);
  // (the name of another one: theirs would be lost)
  if (pair && !space.has(to)) pair.key = doc.createNode(to);
});
export const removeParameter = (text, name) => edit(text, doc => doc.deleteIn(['search_space', name]));
/** A pattern replaced by the parameters it takes: {name: fields} */
export const expandPattern = (text, row) => edit(text, doc => {
  const space = space_of(doc);
  space.delete(row.name);
  for (const p of row.parameters) space.set(p.name, as_node(doc, clean_fields(row.given)));
});

/** Another type for a parameter people describe themselves: what still makes sense is kept */
export const change_type = (row, type) => {
  const { value, categories } = row.spec;
  const number = is_number(value) ? { value } : {};
  if (type === 'Bool') return { type };
  if (type === 'Categorical') return { categories: categories ?? [] };
  if (type === 'Curve') return { type, ...(Array.isArray(value) ? { value } : {}) };
  const integer = type === 'Integer';
  const bound = (v, fallback) => is_number(v) ? (integer ? Math.round(v) : v) : fallback;
  return { type, min: bound(row.spec.min, 0), max: bound(row.spec.max, integer ? 10 : 1), ...(row.log ? { log: true } : {}), ...number };
};


// ---- the objective and the limits

export const objectiveMetrics = config => Object.keys(is_object(config?.objective) ? config.objective : {});

// Each metric of the objective says which way is better: `psnr: max`, or `psnr: {goal: max, weight: 2}`
export const GOALS = { max: 'max', maximize: 'max', min: 'min', minimize: 'min', target: 'target' };
const as_goal = goal => Object.hasOwn(GOALS, py(goal).toLowerCase()) ? GOALS[py(goal).toLowerCase()] : null;

// A metric's settings as a mapping, whether the YAML has `psnr: max`, `psnr:` or `psnr: {goal: max}`
export const objective_options = (config, metric) => {
  const options = is_object(config?.objective) ? config.objective[metric] : undefined;
  if (typeof options === 'string') return { goal: options };
  return is_object(options) ? options : {};
};

// The shortest YAML for these settings: `max` when the goal is all there is
const objective_value = ({ goal, weight, over, ...rest }) => {
  const options = {
    ...(goal ? { goal } : {}), ...(weight !== undefined && weight !== 1 ? { weight } : {}), ...(over && over !== 'mean' ? { over } : {}),
    ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
  };
  return Object.keys(options).length === 0 ? null : Object.keys(options).length === 1 && options.goal ? options.goal : options;
};

export const setObjectiveMetric = (text, metric, options) => edit(text, doc => {
  const objective = doc.get('objective');
  if (!isMap(objective)) doc.set('objective', doc.createNode({}));
  doc.get('objective').flow = false;
  doc.get('objective').set(metric, as_node(doc, objective_value(options)));
});
// Another metric in the same row: its goal is the new metric's. (a target is in the unit of the metric)
export const renameObjectiveMetric = (text, from, to, goal) => {
  const { goal: _goal, target: _target, ...options } = objective_options(parse(text).config, from);
  return setObjectiveMetric(set(text, ['objective', from], undefined), to, { ...options, goal: goal ?? undefined });
};

// Which way is better for a metric of the objective: what the configuration says, else what the code that computes it
// or the metrics file declares. {goal: 'max', 'min', 'target' or null, from: 'config', 'declared' or null}
export const objective_goal = (config, metric, metrics) => {
  const { goal, target } = objective_options(config, metric);
  if (is_given(goal)) return { goal: as_goal(goal), from: 'config' };
  if (is_given(target)) return { goal: 'target', from: 'config' };
  const direction = metric_direction(metric, metrics);
  if (direction === 'higher' || direction === 'lower') return { goal: direction === 'higher' ? 'max' : 'min', from: 'declared' };
  return { goal: null, from: null };
};

/** The limits as rows: {metric, side: 'max' | 'min', limit, over, both (min and max: the YAML's)} */
export const constraint_rows = config => Object.entries(is_object(config?.constraints) ? config.constraints : {}).map(([metric, options]) => {
  const o = is_object(options) ? options : {};
  const side = is_given(o.min) && !is_given(o.max) ? 'min' : 'max';
  return { metric, side, limit: o[side], over: o.over ?? 'worst', both: is_given(o.min) && is_given(o.max), min: o.min };
});
export const setConstraint = (text, metric, { side, limit, over }) =>
  set(text, ['constraints', metric], { [side]: limit ?? null, ...(over && over !== 'worst' ? { over } : {}) });
export const renameConstraint = (text, from, to, constraint) => setConstraint(set(text, ['constraints', from], undefined), to, constraint);

/** What the runs of the commit's CI measure today, before any tuning: {metric: {n, mean, min, max}} */
export const measured_now = commit => {
  const values = {};
  for (const output of Object.values(commit?.batches?.default?.outputs ?? {})) {
    if (output.output_type === 'optim_iteration' || output.is_failed || output.is_pending) continue;
    for (const [metric, value] of Object.entries(output.metrics ?? {})) if (is_number(value)) (values[metric] ??= []).push(value);
  }
  return Object.fromEntries(Object.entries(values).map(([metric, v]) => [metric, {
    n: v.length, mean: v.reduce((a, b) => a + b, 0) / v.length,
    min: v.reduce((a, b) => Math.min(a, b)), max: v.reduce((a, b) => Math.max(a, b)),
  }]));
};

// The metrics to choose from: those declared in code or in the metrics file, then the others the commit's runs returned
export const metrics_to_choose = (metrics, commit) => {
  const returned = new Set();
  for (const batch of Object.values(commit?.batches ?? {}))
    for (const output of Object.values(batch.outputs ?? {}))
      if (output.output_type !== 'optim_iteration')
        for (const key of Object.keys(output.metrics ?? {})) returned.add(key);
  return with_undeclared_metrics(metrics?.available_metrics ?? {}, returned);
};

// Which way is better for a metric, from its definition (the code that computes it, or the metrics file): like
// qaboard/gate/command.py's smaller_is_better
export const metric_direction = (metric, metrics) => {
  const definition = metrics?.available_metrics?.[metric];
  // a guess from its name isn't enough to spend hours on: `qa optimize` asks too
  if (definition === undefined || definition?.direction_guessed) return 'undeclared';
  if (!('smaller_is_better' in (definition ?? {}))) return 'lower';
  if (definition.smaller_is_better === null) return 'none';
  return definition.smaller_is_better === false || String(definition.smaller_is_better).toLowerCase() === 'false' ? 'higher' : 'lower';
};


// ---- checks: [{path, message}], with qaboard/tuning/'s messages

const check_objective_metric = (config, metric, metrics) => {
  const at = `\`objective.${metric}\``;
  const raw = config.objective[metric];
  if (is_given(raw) && typeof raw !== 'string' && !is_object(raw))
    return [[], `${at} must be \`max\`, \`min\`, or a mapping (e.g. \`goal: max\` and \`weight: 2\`), not \`${py(raw)}\`.`];
  const options = objective_options(config, metric);
  for (const key of Object.keys(options)) {
    if (Object.hasOwn(PREVIOUS_OBJECTIVE, key)) return [[key], `${at} says \`${key}\`, which is gone: ${PREVIOUS_OBJECTIVE[key]}.`];
    if (!OBJECTIVE_FIELDS.includes(key)) return [[key], unknown_field(at, key, OBJECTIVE_FIELDS)];
  }
  const { target, weight = 1, over = 'mean' } = options;
  if (is_given(options.goal) && !as_goal(options.goal)) return [['goal'], `${at} says \`${py(options.goal)}\`: expected \`max\` (higher is better), \`min\` (lower is better) or \`target\`.`];
  const goal = is_given(options.goal) ? as_goal(options.goal) : is_given(target) ? 'target' : null;
  if (is_given(target) && !is_number(target)) return [['target'], `\`objective.${metric}.target\` must be a number, not \`${py(target)}\`.`];
  if (goal === 'target' && !is_given(target)) return [['target'], `${at} aims at a target: say which with \`target: <number>\`.`];
  if ((goal === 'max' || goal === 'min') && is_given(target))
    return [['target'], `${at} has a \`target\` and \`goal: ${goal}\`: to get close to the target, \`goal: target\`. To stay under or over a value, use \`constraints\`.`];
  if (!is_number(weight) || weight <= 0) return [['weight'], `\`objective.${metric}.weight\` must be a positive number, not \`${py(weight)}\`.`];
  if (!OVER.includes(over)) return [['over'], `\`objective.${metric}.over\` is \`${py(over)}\`, expected mean, median or worst.`];
  // Without a goal, which way is better must be declared: by the code that computes the metric, or the metrics file
  if (metrics && !objective_goal(config, metric, metrics).goal) return [[], `Say whether higher or lower values of ${metric} are better: \`${metric}: max\` or \`${metric}: min\`.`];
  return null;
};

const check_constraint = (metric, options) => {
  const at = `\`constraints.${metric}\``;
  if (!is_object(options)) return `${at} must be a mapping with \`max\` or \`min\`, like \`{max: 20}\`, not \`${py(options)}\`.`;
  for (const key of Object.keys(options)) if (!CONSTRAINT_FIELDS.includes(key)) return unknown_field(at, key, CONSTRAINT_FIELDS);
  const { min, max, over = 'worst' } = options;
  if (!is_given(min) && !is_given(max)) return `${at} needs \`max\` or \`min\`.`;
  for (const [key, bound] of [['min', min], ['max', max]])
    if (is_given(bound) && !is_number(bound)) return `\`constraints.${metric}.${key}\` must be a number, not \`${py(bound)}\`.`;
  if (is_given(min) && is_given(max) && min > max) return `${at}'s \`min\` (${g(min)}) is above its \`max\` (${g(max)}).`;
  if (!OVER.includes(over)) return `\`constraints.${metric}.over\` is \`${py(over)}\`, expected mean, median or worst.`;
  return null;
};

const check_solver = solver => {
  if (!is_given(solver)) return null;
  if (!is_object(solver)) return `\`solver\` must be a mapping, e.g. \`sampler: random\`, not \`${py(solver)}\`.`;
  for (const key of Object.keys(solver)) if (!SOLVER_FIELDS.includes(key)) return unknown_field('`solver`', key, SOLVER_FIELDS);
  const { sampler = 'auto', seed = 101, n_startup_trials } = solver;
  if (!SAMPLERS.includes(sampler)) return `Unknown \`solver.sampler: ${py(sampler)}\`. Expected one of: ${SAMPLERS.join(', ')}.`;
  if (!is_int(seed) || seed < 0) return `\`solver.seed\` must be a whole number, not \`${py(seed)}\`.`;
  return whole('solver.n_startup_trials', n_startup_trials);
};

const whole = (name, value) => is_given(value) && (!is_int(value) || value < 1) ? `\`${name}\` must be a positive whole number, not \`${py(value)}\`.` : null;
const switched = (config, key) => key in config && typeof config[key] !== 'boolean' ? `\`${key}\` must be \`true\` or \`false\`, not \`${py(config[key])}\`.` : null;

const check_options = (config, metrics) => {
  const errors = [];
  const error = (path, message) => message && errors.push({ path, message });
  for (const key of Object.keys(config)) if (!SETTINGS.includes(key)) error([key], unknown_field('The configuration', key, SETTINGS));
  const names = objectiveMetrics(config);
  if (names.length === 0) error(['objective'], "The configuration must say what to optimize in `objective`, from your project's metrics.");
  const before = errors.length;
  for (const metric of names) {
    const problem = check_objective_metric(config, metric, metrics);
    if (problem) error(['objective', metric, ...problem[0]], problem[1]);
  }
  const objective_read = errors.length === before;
  const { constraints, early_stopping: early, pareto, preset_params } = config;
  if (is_given(constraints) && !is_object(constraints))
    error(['constraints'], `\`constraints\` must be a mapping of metrics to their limits, like \`latency_ms: {max: 20}\`, not \`${py(constraints)}\`.`);
  else for (const [metric, options] of Object.entries(constraints ?? {})) error(['constraints', metric], check_constraint(metric, options));
  error(['evaluations'], whole('evaluations', config.evaluations));
  error(['parallel_sampling'], whole('parallel_sampling', config.parallel_sampling));
  const unknown = is_object(early) ? Object.keys(early).find(key => key !== 'patience') : undefined;
  error(['early_stopping'], unknown !== undefined ? unknown_field('`early_stopping`', unknown, ['patience']) : typeof early === 'boolean' ? null : whole('early_stopping.patience', is_object(early) ? early.patience : early));
  for (const key of ['pareto', 'noisy', 'baseline', 'resume', 'keep_all_best_iters']) error([key], switched(config, key));
  error(['solver'], check_solver(config.solver));
  if (pareto === true && objective_read && names.length === 1) error(['pareto'], '`pareto: true` needs two or three metrics in the `objective`: with one, there is no trade-off to explore.');
  if (pareto === true && objective_read && names.length > 3) error(['pareto'], '`pareto: true` supports at most three metrics in the `objective`.');
  if (is_given(preset_params) && !is_object(preset_params)) error(['preset_params'], `\`preset_params\` must be a mapping of parameters to their values, not \`${py(preset_params)}\`.`);
  return errors;
};

/**
 * What's wrong with a configuration: [{path, message}].
 * metrics: the metrics' definitions (the code's and the metrics file's), to check that the objective says which way is better for each.
 * catalog: the parameters the project describes (params.js), when it answered. decimals: see `parse`. Without them, it isn't checked.
 */
export const check = (config, { metrics, docs_root, catalog, decimals } = {}) => {
  if (!is_object(config))
    return [{ path: [], message: "The configuration must be a YAML mapping, with at least an `objective` and a `search_space`." }];
  const errors = [...check_options(config, metrics), ...check_space(config, { catalog, decimals })];
  if (errors.length === 0 && is_object(config.preset_params)) {
    const both = Object.keys(config.search_space).filter(name => name in config.preset_params && config.search_space[name] !== false);
    if (both.length) errors.push({ path: ['preset_params'], message: `${both.map(n => `\`${n}\``).join(', ')} is both in \`preset_params\` and in the \`search_space\`: keep it in one of them.` });
  }
  if (errors.some(({ message }) => message.includes('is a mapping now') || message.includes('which is gone')))
    errors.push({ path: [], message: `The configuration's format changed: see ${docs_url(docs_root)}` });
  return errors;
};

/** How many evaluations it runs, the baseline included: what it says, else what's recommended for its knobs. null when that's unknown yet */
export const planned_evaluations = (config, options) => {
  if (is_given(config?.evaluations)) return is_int(config.evaluations) ? config.evaluations : null;
  const rows = read_space(config, options);
  // (a parameter whose description we wait for has no knobs yet)
  if (!rows.length || rows.some(row => !row.left_out && !row.knobs.length)) return null;
  return recommended_evaluations(space_knobs(rows), config.noisy === true);
};


// ---- from other batches, and back

const from_config = config => {
  const doc = parseDocument('');
  const { search_space, ...rest } = config;
  doc.contents = doc.createNode({ ...rest, search_space: {} });
  const space = space_of(doc);
  space.flow = false;
  for (const [name, fields] of Object.entries(search_space ?? {})) space.set(name, fields === false ? false : as_node(doc, fields));
  if (is_object(rest.preset_params)) for (const [name, value] of Object.entries(rest.preset_params)) doc.setIn(['preset_params', name], as_node(doc, value));
  return write(doc);
};

/** Whether a batch's configuration is one this version reads. The ones of before December 2026 listed their parameters: they can't be continued. */
export const is_readable = config => is_object(config) && is_object(config.search_space);

/**
 * To continue an automated tuning, or start from it: its configuration, from the batch's data. `change(config)` gives the one to write,
 * e.g. with other ranges. null when there is none, or one of a previous version.
 */
export const from_batch = (batch, { evaluations, change = config => config } = {}) => {
  const config = batch?.data?.optimization_config?.config;
  if (!is_readable(config)) return null;
  // without `resume: false`: it would start over instead of continuing
  const { solver, preset_params, constraints, resume: _resume, ...rest } = config;
  const filled = (key, section) => is_object(section) && Object.keys(section).length ? { [key]: section } : {};
  return from_config(change({ ...rest, ...filled('solver', solver), ...filled('constraints', constraints), ...filled('preset_params', preset_params), ...(evaluations ? { evaluations } : {}) }));
};

// An automated tuning that starts from values tried by hand, in a batch or in the Manual form: the parameters
// ({name: fields}), the objective ({metric: 'max' | 'min' | null}), and the parameters to fix
export const from_space = (search_space, objective = {}, preset_params = {}) =>
  from_config({ objective, search_space: search_space ?? {}, ...(Object.keys(preset_params ?? {}).length ? { preset_params } : {}) });

/** The evaluations recommended for {name: fields} */
export const evaluations_for = search_space => recommended_evaluations(Object.entries(search_space).flatMap(([name, fields]) => read_parameter(name, fields).knobs));

// The lists of values of a grid as a search space: numbers become a range, the rest choices, and parameters with one
// value are fixed. {search_space, preset_params}, or null when it isn't one grid of values (a list of sets, a function's result...)
export const grid_to_space = grid => {
  if (!is_object(grid) || Object.keys(grid).length === 0) return null;
  const search_space = {}, preset_params = {};
  for (const [name, list] of Object.entries(grid)) {
    const values = Array.isArray(list) ? list : [list];
    const distinct = [...new Map(values.map(v => [JSON.stringify(v), v])).values()];
    if (distinct.length < 2) {
      if (distinct.length === 1) preset_params[name] = distinct[0];
    } else if (distinct.every(is_number)) {
      const min = Math.min(...distinct), max = Math.max(...distinct);
      const integer = distinct.every(Number.isInteger);
      // 0 and 1 are a switch, not a range
      if (integer && max - min === 1) search_space[name] = { categories: distinct };
      else search_space[name] = { type: integer ? 'Integer' : 'Real', min, max, ...(!integer && min > 0 && max / min >= 100 ? { log: true } : {}) };
    } else if (distinct.every(v => v === null || typeof v !== 'object')) search_space[name] = { categories: distinct };
    // vectors: a curve around the first one (several of them aren't choices)
    else if (distinct.every(Array.isArray)) search_space[name] = { type: 'Curve', value: distinct[0] };
    else return null;
  }
  return Object.keys(search_space).length ? { search_space, preset_params } : null;
};

// Starting with the label of an existing automated tuning continues it (qa optimize resumes). It only searches further
// with more evaluations than it already did. {batch, done, error, previous (it can't be continued)} or null.
export const continuation = (commit, label, config, evaluations = config?.evaluations) => {
  const batch = commit?.batches?.[label];
  if (!label || !batch?.data?.optimization) return null;
  if (!is_readable(batch.data.optimization_config?.config))
    return { batch, done: 0, previous: true, error: `${label} was tuned by a previous version of QA-Board, that can't be continued: use another batch label.` };
  const done = batch.data.evaluations_completed !== undefined
    ? batch.data.evaluations_completed + (batch.data.evaluations_failed ?? 0)
    : (batch.data.iteration ?? 0);
  const error = is_int(evaluations) && evaluations <= done && config?.resume !== false
    ? `${label} already did ${done} evaluations: set more than ${done} to search further, or use another batch label to start over.`
    : null;
  return { batch, done: config?.resume === false ? 0 : done, error };
};

// The parameters the commit's runs were tuned with: names to suggest
export const known_parameters = commit => {
  const names = new Set();
  for (const batch of Object.values(commit?.batches ?? {}))
    for (const output of Object.values(batch.outputs ?? {}))
      for (const name of Object.keys(output.extra_parameters ?? {})) names.add(name);
  return [...names].sort();
};


// The parameters the commit's runs were tuned with, to add in one click: {name, fields, tried}. The range of the values they
// tried, or around the one value they tried, so people who don't know the names or a sensible range have a start
export const suggested_parameters = commit => {
  const seen = new Map();
  for (const batch of Object.values(commit?.batches ?? {}))
    for (const output of Object.values(batch.outputs ?? {}))
      for (const [name, value] of Object.entries(output.extra_parameters ?? {})) {
        if (!seen.has(name)) seen.set(name, new Map());
        const values = seen.get(name);
        // (one vector is enough to start a curve: a tuning tried hundreds of them)
        if (!Array.isArray(value) || values.size === 0) values.set(JSON.stringify(value), value);
      }
  const found = [];
  for (const [name, by_key] of [...seen.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const values = [...by_key.values()];
    const add = (fields, tried = values.length) => found.push({ name, fields, tried });
    if (Array.isArray(values[0]) && values[0].length >= 4 && values[0].flat().every(is_number)) add({ type: 'Curve', value: values[0] });
    // lists and objects aren't one value to search
    else if (!values.every(v => is_number(v) || typeof v === 'string' || typeof v === 'boolean')) continue;
    else if (values.length > 1) {
      const fields = grid_to_space({ [name]: values })?.search_space[name];
      if (fields) add(fields);
    } else if (is_number(values[0])) {
      const v = values[0];
      const integer = Number.isInteger(v);
      const [min, max] = v === 0 ? [0, integer ? 10 : 1] : [v / 2, v * 2].sort((a, b) => a - b);
      add({ type: integer ? 'Integer' : 'Real', min: integer ? Math.floor(min) : min, max: integer ? Math.ceil(max) : max, value: v });
    } else if (typeof values[0] === 'boolean') add({ type: 'Bool', value: values[0] });
    // one text says nothing of the others: people add them
    else add({ categories: values });
  }
  return found;
};
