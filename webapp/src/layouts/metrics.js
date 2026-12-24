// The metrics of a run in Rows and in the tiles without images: values and changes like the cards' tags
import { format_metric, tolerance_text } from "../components/metrics";
import { relative_text } from "../attention/text";
import { metric_change, misses_target } from "../selectors/attention";
import { shown_metric_keys } from "../keyMetrics";
import { metric_info } from "../utils";
import { is_number } from "../utils/compare";
import { is_notable } from "../utils/tolerance";

// The metrics worth a column: those the project chose, else the first few, that these runs have
const max_metrics = 6;
export const list_metrics = ({ metrics, outputs }) => {
  const used = new Set(outputs.flatMap(output => Object.keys(output.metrics ?? {}).filter(key => key !== 'is_failed' && is_number(output.metrics[key]))));
  return shown_metric_keys(metrics, used, max_metrics).map(key => metric_info(metrics?.available_metrics, key));
};

// Changes within the metric's tolerance, else up to 1%, aren't colored, as in the cards' tags. Metrics with a pass/fail target: any change is
const neutral_change = 0.01;

// { value, misses, change, tone, title }, null when the run doesn't have the metric.
// change: "-5%", "=" when it's the same, null without a reference. tone: 'worse', 'better', 'same', or null
export const metric_cell = (output, output_ref, metric, reference = 'reference') => {
  const value = output.metrics?.[metric.key];
  if (!is_number(value)) return null;
  const text = format_metric(value, metric);
  const title = `${metric.label ?? metric.key}: ${text}`;
  const cell = { value: text, misses: misses_target(value, metric), change: null, tone: null, title };
  const compared = output_ref && output_ref.id !== output.id ? metric_change(metric.key, value, output_ref.metrics?.[metric.key], metric) : null;
  if (!compared) return cell;
  const { delta, delta_relative, direction, tolerated } = compared;
  cell.title = `${title}\n${reference}: ${format_metric(output_ref.metrics[metric.key], metric)}`;
  if (delta === 0) return { ...cell, change: '=', tone: 'same' };
  if (tolerated) cell.title += `\nWithin the tolerance of ${tolerance_text(metric)}`;
  return {
    ...cell,
    change: relative_text(compared) ?? 'from 0',
    tone: is_notable(value, output_ref.metrics[metric.key], delta_relative, metric, metric.target_passfail ? 0 : neutral_change) ? direction : null,
  };
};

// How wide a metric's column must be for its values and changes, in px: they're drawn with tabular numbers
const digit = 7.3;
const change_width = 58;
export const metric_width = (metric, outputs) => {
  const longest = outputs.reduce((max, output) => {
    const value = output.metrics?.[metric.key];
    return is_number(value) ? Math.max(max, format_metric(value, metric).length) : max;
  }, 0);
  return Math.ceil(Math.max(longest * digit + 6 + change_width, Math.min(150, metric.short_label.length * 7)));
};
