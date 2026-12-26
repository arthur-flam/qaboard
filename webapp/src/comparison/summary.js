// The Metrics' Summary with several results shown: one number per result and metric, over the result's runs.
// Each new run is compared with its own run in each reference (side_runs), like on the cards and in the Metrics table: a
// reference's runs that no new run matches don't count, and one that several match counts once in the numbers.
import { change_direction, diff_cell, is_number, metric_values, misses_target, summary_aggregation, summary_stats } from "../utils/compare";
import { metric_cells, side_runs } from "./sides";

// outputs_new: the finished runs the Summary aggregates (summary_outputs)
// => [{ ...side, runs, distinct, nb_matched }], runs: for each new run, the side's finished run or undefined.
//    distinct: those runs, each once. nb_matched: how many new runs have one
export const summary_sides = (sides, outputs_new, ref_batch) => {
  const rows = outputs_new.map(output => side_runs(sides, output, ref_batch?.outputs?.[output.reference_id])
    .map(({ output }) => output && !output.is_pending ? output : undefined));
  return sides.map((side, index) => {
    const runs = rows.map(row => row[index]);
    const matched = runs.filter(Boolean);
    return { ...side, runs, distinct: [...new Set(matched)], nb_matched: matched.length };
  });
};

// A metric's cells, one per side: metric_cells' (value, is_best, delta, change...), of the aggregated values, with
//   count, is_partial: how many runs have a value, whether other results have more. An average over fewer runs can't be
//     the best, nor be said better or worse: the runs missing may be the hard ones.
//   worse: how many runs got worse than the baseline's though the number didn't. An average hides them. null: it doesn't
//   misses: how many runs miss the metric's target
export const summary_cells = (sides, metric) => {
  const values = sides.map(side => metric_values(side.distinct, metric.key));
  // for how many of the new runs
  const covered = sides.map(side => metric_values(side.runs.filter(Boolean), metric.key).length);
  const most = Math.max(...covered);
  const aggregated = sides.map((side, i) => ({
    ...side,
    output: { metrics: { [metric.key]: values[i].length > 0 ? summary_stats(values[i], [], metric).new_value : undefined } },
  }));
  const is_partial = i => covered[i] < most;
  // the best of those with all their runs
  const best = new Set();
  const complete = aggregated.map((_, i) => i).filter(i => !is_partial(i));
  metric_cells(complete.map(i => aggregated[i]), metric).forEach((cell, i) => { if (cell.is_best) best.add(complete[i]); });
  const base = sides.findIndex(side => side.is_base);
  return metric_cells(aggregated, metric).map((cell, i) => {
    const change = cell.change && (is_partial(i) || is_partial(base)) && cell.change !== 'same' ? 'changed' : cell.change;
    return {
      ...cell,
      change,
      is_best: best.has(i),
      count: values[i].length,
      is_partial: is_partial(i) && values[i].length > 0,
      worse: change === 'worse' || i === base ? null : nb_worse(sides[i].runs, sides[base].runs, metric) || null,
      misses: values[i].filter(value => misses_target(value, metric)).length,
    };
  });
};

const nb_worse = (runs, base_runs, metric) => runs.filter((run, i) => {
  const value = run?.metrics?.[metric.key], base_value = base_runs[i]?.metrics?.[metric.key];
  return is_number(value) && is_number(base_value) && change_direction(diff_cell(value, base_value, metric), metric) === 'worse';
}).length;

// What the numbers are: "average", or null when the metrics have different ones
export const common_aggregation = metrics => {
  const aggregations = new Set(metrics.map(summary_aggregation));
  return aggregations.size === 1 ? [...aggregations][0] : null;
};
