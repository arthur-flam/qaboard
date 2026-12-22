// Why a run is where it is, in words: what attention_of (selectors/attention.js) found, for the cards, the run pane,
// the tiles, the rows and the sections' headers. Numbers read like the cards' metrics: same scale, precision and unit.
import { attention_kinds } from "../selectors/attention";
import { format_metric } from "../components/metrics";
import { metric_info } from "../utils";

const signed = text => text.startsWith('-') ? text : `+${text}`;

// "-1.8 dB". Percentages change by points: "+5% (+80%)" would be two different things.
export const delta_text = (change, metric) => {
  const percentage = metric.suffix?.trim() === '%';
  return signed(format_metric(change.delta, metric, { unit: !percentage })) + (percentage ? ' pts' : '');
};

// "-5%", "-0.3%", or null from 0, where a relative change means nothing
export const relative_text = ({ delta_relative }) => {
  if (delta_relative === null) return null;
  const percent = 100 * delta_relative;
  if (Math.abs(percent) < 0.05) return percent === 0 ? '0%' : `${percent < 0 ? '-' : '+'}<0.1%`;
  return signed(`${Number(percent.toFixed(Math.abs(percent) < 1 ? 1 : 0)).toLocaleString('en-US')}%`);
};

/**
 * { label, text, detail }
 * - label: the kind, "Regressed"
 * - text: what decided, in a few words that fit a tile: "PSNR -1.8 dB". '' when the label says it all.
 * - detail: the rest, for places with room: "-5%, now misses its target ≥ 30 dB, 2 other metrics worse". '' without any.
 * `reference`: what the page calls the reference compared.
 */
export const attention_text = (attention, available_metrics, reference = 'the reference') => {
  const { kind, change, others, missed, like_reference, fixed } = attention;
  const { label } = attention_kinds[kind];
  if (kind === 'failed') return { label, text: like_reference ? `Fails in ${reference} too` : '', detail: '' };
  if (fixed) return { label: 'Fixed', text: `Failed in ${reference}`, detail: '' };
  if (!change) return { label, text: '', detail: '' };
  const metric = metric_info(available_metrics, change.key);
  const target = missed && `now misses its target ${metric.smaller_is_better ? '≤' : '≥'} ${format_metric(metric.target, metric)}`;
  const how = { regressed: 'worse', improved: 'better' }[kind] ?? 'changed';
  return {
    label,
    text: `${metric.short_label} ${delta_text(change, metric)}`,
    detail: [
      relative_text(change),
      target,
      others > 0 && `${others} other metric${others === 1 ? '' : 's'} ${how}`,
    ].filter(Boolean).join(', '),
  };
};

// In one sentence, for tooltips and screen readers: "Regressed: PSNR -1.8 dB (-5%)"
export const attention_sentence = (attention, available_metrics, reference) => {
  const { label, text, detail } = attention_text(attention, available_metrics, reference);
  return `${label}${text && `: ${text}`}${detail && ` (${detail})`}`;
};
