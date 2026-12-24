// The metrics to show where there isn't room for all of them: one order for every page. The server's emails and lists,
// and `qa mcp`, have the same rule: qaboard/key_metrics.py, tested on tests/fixtures/key-metrics.json.
// What isn't here: the metrics that decide which runs regressed (attention_metrics in selectors/attention.js), and the
// Trends page's own lists (dashboard_metrics, dashboard_evolution_metrics). Design: docs/rfcs/metrics.md
import { compositionKeys } from "./metricGroups";

// Every run has them: they say nothing about its results
export const automatic_metrics = new Set(['is_failed', 'compute_time']);

const names = list => (Array.isArray(list) ? list : []).filter(key => typeof key === 'string' && !key.startsWith('.'));
const is_number = value => typeof value === 'number' && Number.isFinite(value);

// What the project lists: its default metric first, then its main metrics, else those of its summary
const listed_metrics = metrics => [metrics?.main_metrics, metrics?.summary_metrics].map(names).find(list => list.length > 0) ?? [];
export const chosen_metrics = metrics => {
  const listed = listed_metrics(metrics);
  return listed.length > 0 ? [...new Set([...names([metrics.default_metric]), ...listed])] : [];
};

// Those a run can miss, those with a goal, those that say which way is better, the other declared ones, and undeclared
// ones. Last, the many that groups have (the benchmarks of `qa upload`): not their totals, nor what these add up.
const tiers = { undeclared: 4, grouped: 5 };
const tiers_cache = new WeakMap();
const tiers_of = available_metrics => {
  if (!tiers_cache.has(available_metrics)) {
    const composition = new Set(compositionKeys(available_metrics));
    tiers_cache.set(available_metrics, new Map(Object.entries(available_metrics).map(([key, info]) => {
      if (info?.declared === false) return [key, tiers.undeclared];
      if (info?.group && !composition.has(key)) return [key, tiers.grouped];
      const has_direction = info?.smaller_is_better !== null;
      if (is_number(info?.target) && has_direction) return [key, info.target_passfail === true ? 0 : 1];
      return [key, has_direction ? 2 : 3];
    })));
  }
  return tiers_cache.get(available_metrics);
};

// What trainings log: validation, then training, then the rest, learning rates and the machine's load last
const interest = key => {
  if (/^(val|valid|validation|eval|test)[/_]/i.test(key)) return 0;
  if (/^(train|training)[/_]/i.test(key)) return 1;
  if (/^(system|sys|gpu|cpu)[/_]|(^|[/_])(lr|learning_rate|step|epoch)$/i.test(key)) return 3;
  return 2;
};
const compare_names = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const group = key => key.includes('/') ? key.slice(0, key.indexOf('/')) : '';

// Metrics in the order to pick them, whatever the project lists.
// changes: Map(key => how much it changed): among metrics as important, those that changed most come first
const no_metrics = {};
const ordered = (keys, available_metrics, changes) => {
  const tier = tiers_of(available_metrics);
  const rank = key => tier.get(key) ?? tiers.undeclared;
  return [...keys].sort((a, b) => rank(a) - rank(b) || (changes?.get(b) ?? 0) - (changes?.get(a) ?? 0) || interest(a) - interest(b)
    || compare_names(group(a), group(b)) || compare_names(a, b));
};

/**
 * The metrics to show, the most important first. Places take the first ones they have room for, and show all those the
 * project chose (chosen_metrics) unless they only have room for a few.
 * - metrics: the metrics file with those declared in code: { default_metric, main_metrics, summary_metrics, available_metrics }
 * - used: Set of the metrics the runs have. Without it only declared metrics are known, and the many of groups are left out.
 */
export const key_metrics = (metrics, { used, changes } = {}) => {
  const has = key => !used || used.has(key);
  const chosen = chosen_metrics(metrics).filter(has);
  // a default metric alone doesn't say which others matter
  if (listed_metrics(metrics).some(has)) return chosen;
  const available_metrics = metrics?.available_metrics ?? no_metrics;
  const first = names([metrics?.default_metric]).filter(has);
  const others = names([...new Set([...Object.keys(available_metrics), ...(used ?? [])])])
    .filter(key => !automatic_metrics.has(key) && !first.includes(key) && has(key)
      && (used || tiers_of(available_metrics).get(key) !== tiers.grouped));
  return [...first, ...ordered(others, available_metrics, changes)];
};

// All those the project chose, else the first `max`: where a few more don't matter, e.g. run cards
export const shown_metric_keys = (metrics, used, max) => {
  const keys = key_metrics(metrics, { used });
  return listed_metrics(metrics).some(key => used.has(key)) ? keys : keys.slice(0, max);
};

// Those lists of commits ask the server to aggregate, and so those their rows and charts can show: all those the project
// chose, else a few, then its totals (the tests of `qa upload`).
const max_automatic = 6;
export const MAX_LIST_METRICS = 10;
// Kept per project: every row asks, and projects can have thousands of benchmarks
const list_cache = new WeakMap();
export const list_metric_keys = metrics => {
  if (!metrics) return [];
  if (!list_cache.has(metrics)) {
    const chosen = chosen_metrics(metrics);
    list_cache.set(metrics, [...new Set([
      ...(chosen.length > 0 ? chosen : key_metrics(metrics).slice(0, max_automatic)),
      ...compositionKeys(metrics.available_metrics ?? {}).slice(0, MAX_LIST_METRICS),
    ])]);
  }
  return list_cache.get(metrics);
};
