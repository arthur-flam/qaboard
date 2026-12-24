// The metrics of a run in Rows and in the tiles without images: values and changes like the cards' tags
import { delta_text, format_metric, from_text, within_noise_text } from "../components/metrics";
import { relative_text } from "../attention/text";
import { metric_change, misses_target } from "../selectors/attention";
import { metric_info, with_undeclared_metrics } from "../utils";
import { change_direction, is_absolute, is_number } from "../utils/compare";

// The metrics worth a column: the project's main ones, else the first few, that these runs have
const max_metrics = 6;
export const list_metrics = ({ metrics, outputs }) => {
  const used = new Set(outputs.flatMap(output => Object.keys(output.metrics ?? {}).filter(key => key !== 'is_failed' && is_number(output.metrics[key]))));
  const { main_metrics, available_metrics = {} } = metrics ?? {};
  const has_main = main_metrics?.length > 0;
  const keys = (has_main ? main_metrics : Object.keys(with_undeclared_metrics(available_metrics, [...used]))).filter(key => used.has(key));
  return (has_main ? keys : keys.slice(0, max_metrics)).map(key => metric_info(available_metrics, key));
};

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
  const { delta } = compared;
  const direction = change_direction(compared, metric);
  cell.title = `${title}\n${reference}: ${format_metric(output_ref.metrics[metric.key], metric)}`;
  if (delta === 0) return { ...cell, change: '=', tone: 'same' };
  const noise = within_noise_text(compared, metric);
  if (noise) cell.title += `\nThe change is ${noise}`;
  return {
    ...cell,
    change: is_absolute(metric) ? delta_text(delta, metric) : relative_text(compared, metric) ?? from_text(output_ref.metrics[metric.key], metric, { unit: false }),
    // changes within the metric's noise, or up to 1%, aren't colored, as in the cards' tags
    tone: direction === 'better' || direction === 'worse' ? direction : null,
  };
};

// How wide a metric's column must be for its values and changes, in px: they're drawn with tabular numbers
const digit = 7.3;
const change_width = metric => is_absolute(metric) ? 74 : 58;
export const metric_width = (metric, outputs) => {
  const longest = outputs.reduce((max, output) => {
    const value = output.metrics?.[metric.key];
    return is_number(value) ? Math.max(max, format_metric(value, metric).length) : max;
  }, 0);
  return Math.ceil(Math.max(longest * digit + 6 + change_width(metric), Math.min(150, metric.short_label.length * 7)));
};
