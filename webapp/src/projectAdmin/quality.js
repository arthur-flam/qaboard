// The table of the project's Quality page: a row per metric, with what the owners set (the form), what its code says
// and how its reference branch does (GET /api/v1/project/metrics), and the gate's rules about it. Pure.
// Design: docs/rfcs/metrics.md
import { metrics_fill_defaults, metric_info } from "../utils";
import { format_metric } from "../components/metrics";
import { default_aggregate, is_regression_kind, limit_text, rule_rows, scope_text } from "./rules";


// What owners edit. key: the metrics shown first, in order, null when they leave it to the code.
// directions: { metric: true | false | null (neither is better) } for those they decide
export const form_from_metrics = metrics => ({
  key: metrics?.key?.length > 0 ? metrics.key : null,
  directions: Object.fromEntries(Object.entries(metrics?.definitions ?? {}).map(([key, definition]) => [key, definition?.smaller_is_better ?? null])),
});
export const metrics_from_form = ({ key, directions }) => ({
  key: key ?? [],
  definitions: Object.fromEntries(Object.entries(directions).map(([metric, smaller_is_better]) => [metric, { smaller_is_better }])),
});

// The metrics with a star: the owners', else those the code or the metrics file choose. Those QA-Board picks have none
export const starred = (form, default_key) => form.key ?? (default_key.source === 'automatic' ? [] : default_key.metrics);

export const toggle_star = (form, default_key, metric) => {
  const current = starred(form, default_key);
  const key = current.includes(metric) ? current.filter(m => m !== metric) : [...current, metric];
  return { ...form, key: key.length > 0 ? key : null };
};

// Puts a starred metric where another one is
export const move_star = (form, default_key, metric, index) => {
  const others = starred(form, default_key).filter(m => m !== metric);
  const to = Math.max(0, Math.min(index, others.length));
  return { ...form, key: [...others.slice(0, to), metric, ...others.slice(to)] };
};

// smaller_is_better: undefined follows the code
export const set_direction = (form, metric, smaller_is_better) => {
  const { [metric]: _previous, ...others } = form.directions;
  return { ...form, directions: smaller_is_better === undefined ? others : { ...others, [metric]: smaller_is_better } };
};

export const direction_text = smaller_is_better => smaller_is_better === true ? 'lower' : smaller_is_better === false ? 'higher' : 'not declared';


// "median 31.2 dB", "94% pass", "ship 16 · hold 2"
export const latest_text = (measured, info) => {
  if (!measured) return null;
  if (measured.kind === 'check') return `${Number((measured.value * 100).toFixed(1))}% pass`;
  if (measured.kind === 'label') return measured.values
    ? measured.values.slice(0, 3).map(({ value, runs }) => `${value} ${runs}`).join(' · ') + (measured.values.length > 3 ? ` · ${measured.values.length - 3} more` : '')
    : `${measured.distinct} different texts`;
  if (measured.value === null || measured.value === undefined) return null;
  return format_metric(measured.value, info);
};

// When a rule blocks a change: "if worse by 1%", "if over 2 s"
export const blocks_text = (rule, info) => {
  const aggregate = !rule.aggregate || rule.aggregate === default_aggregate ? '' : `${rule.aggregate} `;
  const scope = scope_text(rule);
  const limit = is_regression_kind(rule.kind) || !Number.isFinite(Number(rule.limit)) ? limit_text(rule.kind, rule.limit) : format_metric(Number(rule.limit), info);
  const text = {
    max_regression: `if ${aggregate}worse by over ${limit}`,
    per_test_max_regression: `if a test is worse by over ${limit}`,
    min: `if ${aggregate}under ${limit}`,
    max: `if ${aggregate}over ${limit}`,
  }[rule.kind];
  return scope ? `${text}, ${scope}` : text;
};

const has_number = value => typeof value === 'number' && Number.isFinite(value);

const problems_of = ({ measured, complete, starred_by, rank, code, direction, is_set, info, rules }) => {
  const problems = [];
  // the runs looked at are those of one batch: rules about others may well be right
  if (!measured && complete && (rank !== null || rules.some(rule => !scope_text(rule))))
    problems.push('No run returned it in these results.');
  if (typeof code === 'boolean' && is_set && direction !== code)
    problems.push(`The code says ${direction_text(code)} is better.`);
  if (direction === null && rules.some(rule => is_regression_kind(rule.kind)))
    problems.push('Its rule about getting worse needs to know which way is better: the gate fails until then.');
  else if (direction === null && !is_set && rank !== null && (measured?.kind ?? 'number') === 'number')
    problems.push('Say which way is better: until then no change counts as a regression.');
  if (has_number(info.target)) {
    const looser = rules.find(({ kind, limit }) => (kind === 'min' && direction === false && Number(limit) < info.target) || (kind === 'max' && direction === true && Number(limit) > info.target));
    if (looser) problems.push('Its limit is looser than its target.');
  }
  if (starred_by === 'owners' && rank === null && info.is_key)
    problems.push("The code marks it as a key metric, the project doesn't.");
  return problems;
};

/**
 * [{ metric, info, rank, measured, code, direction, is_set, rules, problems }], the metrics with a star first, then the server's order
 * - rank: the position among those with a star, or null. info: its definition, with the owners' direction.
 * - code: the direction the code says (true: lower is better), null when it doesn't. is_set: the owners decide it.
 * - rules: the gate's about it, as in rule_rows, with their `source`: 'project' or 'yaml'
 */
export const quality_rows = ({ recap, form, gate, reference }) => {
  const stars = starred(form, recap.default_key);
  const measured = new Map(recap.metrics.map(m => [m.metric, m]));
  const rules = [
    ...rule_rows(gate?.rules).map(rule => ({ ...rule, source: 'project' })),
    ...(reference?.rules ?? []).map(rule => ({ ...rule, source: 'yaml' })),
  ];
  const definitions = metrics_fill_defaults(Object.fromEntries(recap.metrics.filter(m => m.definition).map(m => [m.metric, m.definition])));
  const names = new Set([...stars, ...measured.keys(), ...rules.map(rule => rule.metric), ...Object.keys(form.directions)]);
  // without results, or with more metrics than the server lists, we don't know which are missing
  const complete = !!recap.batch && recap.total <= recap.metrics.length;
  return [...names].filter(metric => metric !== '').map(metric => {
    const code = metric_info(definitions, metric).smaller_is_better;
    const is_set = form.directions[metric] !== undefined;
    const direction = is_set ? form.directions[metric] : code;
    const row = {
      metric, code, is_set, direction,
      info: { ...metric_info(definitions, metric), smaller_is_better: direction },
      rank: stars.includes(metric) ? stars.indexOf(metric) : null,
      measured: measured.get(metric) ?? null,
      rules: rules.filter(rule => rule.metric === metric),
    };
    return { ...row, problems: problems_of({ ...row, complete, starred_by: form.key ? 'owners' : 'code' }) };
  });
};
