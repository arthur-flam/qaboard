// The Tuning analysis view of an automated tuning (`qa optimize`, `qaboard.tune()`): how the search went, the best parameters next to
// the current ones, what to do next, and plots to understand why. Written for people who aren't optimization experts: every plot says how to read it.
// The logic is in optimization.js.
import { useEffect, useMemo, useState } from "react";
import {
  Button, ButtonGroup, Card, Classes, Colors, HTMLTable, Icon, Intent,
  ProgressBar, SegmentedControl, Spinner, Tag, Tooltip,
} from "@blueprintjs/core";

import Plot from "../Plot";
import { format } from "../../utils/numbers";
import { useIsDark } from "../../design/theme";
import { updateSelected } from "../../routing/selection";
import { useRefreshCommit } from "../../hooks/commits";
import { useSiteConfig } from "../../hooks/server";
import { usePrefsStore } from "../../stores/prefs";
import { formatDuration } from "../../activity/format";
import {
  iterations as get_iterations, search_space, summarize, insights as get_insights, also_worse, pareto_iterations,
  metric_bests, objective_definitions, as_number, change_text, current_value, fix, narrow, widen, widened,
} from "./optimization";
import { from_batch, is_readable } from "./optimize_config";
import { is_matrix, is_numbers } from "./curve_plot";
import { Heatmaps, Key, Legend, Lines } from "./CurvePlot";
import { runs_path } from "../../runs/state";
import { experiment_of } from "../../runs/tree";
import { is_number } from "../../utils/types";
import { untried_ci_tests } from "./analysis";
import { plot_config, num, value_text, short_value, category_labels, distinct_labels, hover_lines, hover_params, ParamValue, Code, metric_label, metric_value, Report, Header, Tiles, Columns, Small, Wide, Scroll, ParamTable, RangeBar, ImportanceBar, useTryParameters, CopyMenu, InsightList, intents, untried_tests_content } from "./report";
import Learn from "./learn";
import ParallelCoordinatesPlot from "./ParallelCoordinatesPlot";
import { Callout } from "../headings";
import { plural } from "../../utils/plural";
import { evaluation_of } from "../../utils/batchName";

// `code` in qa optimize's messages
const WithCode = ({ text }) => String(text).split(/`([^`]+)`/).map((part, i) => i % 2 ? <code key={i}>{part}</code> : part);

const StatusTag = ({ status }) => {
  const tags = {
    running: { intent: Intent.PRIMARY, icon: <Spinner size={12}/>, text: 'Running' },
    done: { intent: Intent.SUCCESS, icon: 'tick-circle', text: 'Done' },
    stopped_early: { intent: Intent.SUCCESS, icon: 'tick-circle', text: 'Stopped early' },
    failed: { intent: Intent.DANGER, icon: 'error', text: 'Failed' },
    interrupted: { intent: Intent.WARNING, icon: 'pause', text: 'Interrupted' },
  };
  const tag = tags[status];
  if (!tag) return null;
  return <Tag intent={tag.intent} icon={tag.icon} minimal round size="large" data-testid="optimization-status">{tag.text}</Tag>;
};

const sampler_names = { random: 'random search', optuna: 'Optuna', 'optuna-tpe': 'Optuna', 'optuna-gp': 'Optuna, Gaussian processes', 'optuna-cmaes': 'Optuna, CMA-ES' };

const duration = (start, end) => {
  if (!start) return null;
  const seconds = ((end ? new Date(end) : new Date()) - new Date(start)) / 1000;
  return Number.isFinite(seconds) && seconds > 0 ? formatDuration(seconds) : null;
};


// The form of Search automatically, with this search's configuration and its label: `qa optimize` goes on from its evaluations.
// (change, more) => opens it, with what `change` makes of the configuration. null when it can't be: an old batch, a script's search.
const useSearchAgain = (project, batch, done) => {
  const updateTuning = usePrefsStore(state => state.updateTuning);
  const { config, batches, sdk } = batch?.data?.optimization_config ?? {};
  if (sdk || !is_readable(config)) return null;
  return (change, more = Math.max(10, Math.round(done / 2))) => {
    updateTuning(project, {
      search_type: 'optimize',
      optimize_mode: 'guided',
      experiment_name: batch.label,
      parameter_search_auto: from_batch(batch, { evaluations: done + more, ...(change ? { change } : {}) }),
      ...(batches?.[0] ? { selected_group: batches.join(', ') } : {}),
    });
    updateSelected({ selected_views: 'tuning' });
  };
};

// The batches evaluations have while they run, and that the failed ones keep: {number: label}
const evaluation_batches = (commit, label) => Object.fromEntries(Object.entries(commit?.batches ?? {})
  .map(([name, batch]) => [evaluation_of(batch), name])
  .filter(([evaluation]) => evaluation?.experiment === label)
  .map(([{ number }, name]) => [number, name]));
// "in the last evaluation", "in the last 7 evaluations"
const evaluations_since = n => n === 1 ? 'evaluation' : plural(n, 'evaluation');
const open_logs_of = batch => updateSelected({ selected_batch_new: batch, selected_views: 'logs' });

const list_of = names => names.map((n, i) => <span key={n}>{i > 0 && (i === names.length - 1 ? ' and ' : ', ')}<Code>{n}</Code></span>);

// What an insight says: {icon, title, text, action}. optimization.js decides which apply. Each says what to do, and when a click
// can do it, has the button. `again`: useSearchAgain(). `sdk`: a script's search, that only the script continues
const insight_content = (insight, { batches, onRunBest, again, sdk, space, summary, available_metrics }) => {
  const { kind } = insight;
  const button = (icon, text, change) => again && <Button size="small" icon={icon} text={text} onClick={() => again(change)} data-testid={`do-${kind}`}/>;
  const how_to_go_on = sdk && <> To go on, run your script again with more <Code>evaluations</Code>: it starts from these.</>;
  const curves = space.some(d => d.type === 'curve');
  const can_narrow = summary.best && !summary.pareto && space.some(d => ['integer', 'real'].includes(d.type));
  if (kind === 'untried_tests') return untried_tests_content(insight, onRunBest);
  if (kind === 'failed') {
    const n = insight.iterations.length;
    const why = [...new Set((insight.failures ?? []).map(f => f.failure))];
    return {
      icon: 'error', title: `${plural(n, 'evaluation')} failed`,
      text: <>Evaluation{n > 1 ? 's' : ''} {insight.iterations.slice(0, 8).join(', ')}{n > 8 ? '…' : ''}: the search keeps away from such values.
        {why.length > 0 && <> {why.slice(0, 2).map(text => <span key={text} style={{ display: 'block' }}><WithCode text={text}/></span>)}{why.length > 2 && `…and ${why.length - 2} other reasons.`}</>}</>,
      action: insight.iterations.some(number => batches[number]) && <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {insight.iterations.filter(number => batches[number]).slice(-3).map(number => <Button key={number} size="small" icon="console" text={`Logs of evaluation ${number}`} onClick={() => open_logs_of(batches[number])}/>)}
      </span>,
    };
  }
  if (kind === 'also_worse') return {
    icon: 'trending-down', title: 'The best values make other metrics worse',
    text: <>{insight.metrics.slice(0, 4).map(({ metric, change, from, to }, i) => <span key={metric}>{i > 0 && ', '}{metric_label(available_metrics, metric)} is <strong>{change_text(change)}</strong> ({metric_value(available_metrics, metric, from)} → {metric_value(available_metrics, metric, to)})</span>)}.
      If that's not fine, set a limit: the search then keeps within it.</>,
    action: again && <Button size="small" icon="disable" text="Limit them…" data-testid="do-also_worse"
      onClick={() => again(config => ({ ...config, constraints: { ...config.constraints, ...Object.fromEntries(insight.metrics.map(({ metric, from }) => [metric, { [available_metrics?.[metric]?.smaller_is_better === false ? 'min' : 'max']: Number(from.toPrecision(4)), over: 'mean' }])) } }))}/>,
  };
  if (kind === 'not_noisy') return {
    icon: 'repeat', title: "These metrics aren't noisy",
    text: <>Running the same values again gave exactly the same metrics.{!insight.running && <> Without <strong>My metrics are noisy</strong>, the next search spends all its evaluations on new values.</>}</>,
    action: button('repeat', 'Search without it…', ({ noisy: _noisy, ...config }) => config),
  };
  if (kind === 'over_limits') return {
    icon: 'warning-sign', title: 'Nothing respects your limits yet',
    text: <>The closest is over by {Object.entries(insight.violations).filter(([, v]) => v > 0).map(([metric, v], i) => <span key={metric}>{i > 0 && ', '}{num(v)} for {metric_label(available_metrics, metric)}</span>)}.
      {!insight.running && ' The limits may be out of reach in these ranges: relax them, widen the ranges, or search more.'}{how_to_go_on}</>,
    action: button('edit', 'Change the limits…', undefined),
  };
  if (kind === 'nothing_better') return {
    icon: 'equals', title: `Nothing beat the current values${insight.running ? ' yet' : ''}`,
    text: <>{plural(insight.tried, 'evaluation')} tried other values, and none is better: {insight.running ? 'the search goes on.' : "the current ones are good in these ranges, or what you tune doesn't change much these metrics."}</>,
  };
  if (kind === 'exhausted') return {
    icon: 'tick-circle', title: 'Every combination was tried',
    text: <>There is nothing left to try in these ranges: the best is the best of them all. Widen the ranges or add parameters to search further.</>,
  };
  const better = insight.pareto ? 'new best trade-off' : 'better values';
  if (kind === 'stopped_early') return {
    icon: 'tick-circle', title: 'It stopped early',
    text: <>{summary.early_stopping === true ? 'More evaluations were unlikely to find much better' : `No ${better} in the last ${evaluations_since(insight.since)}`}, so it didn't use its whole budget.{how_to_go_on}</>,
    action: can_narrow && button('zoom-in', 'Narrow the ranges…', narrow(space, summary.best)),
  };
  const expected = is_number(insight.expected_gain) && insight.expected_gain > 0 ? <> The model expects the next evaluation to win about {num(Number((insight.expected_gain * 100).toPrecision(2)))}% more.</> : null;
  const when = insight.best === insight.last ? 'the last one' : `evaluation ${insight.best} of ${insight.last}`;
  if (kind === 'still_improving') return insight.running
    ? { icon: 'trending-up', title: 'Still improving', text: <>The latest {insight.pareto ? 'best trade-off' : 'best'} is {when}.{expected}</> }
    : {
        icon: 'trending-up', title: 'More evaluations would likely help',
        text: <>The {insight.pareto ? 'latest best trade-off' : 'best values'} came at {when}.{expected}{how_to_go_on}</>,
        action: button('history', 'Continue…', undefined),
      };
  if (kind === 'converged') return {
    icon: 'tick-circle', title: 'It has likely found the best of these ranges',
    text: <>{insight.since > 0 && <>No {better} in the last {evaluations_since(insight.since)}. </>}More evaluations are unlikely to help much{insight.expected_gain !== null && ', says its model'}.
      {can_narrow && !insight.running && !sdk && <> To refine, narrow the ranges around the best values{curves && ' (curves stay as they are)'}.</>}</>,
    action: !insight.running && can_narrow && button('zoom-in', 'Narrow the ranges…', narrow(space, summary.best)),
  };
  if (kind === 'slowing') return {
    icon: 'trending-down', title: 'Improvements are slowing down',
    text: <>The {insight.pareto ? 'latest best trade-off' : 'best'} came at {when}.{expected} A few more evaluations could still help a little.{how_to_go_on}</>,
    action: button('history', 'Continue…', undefined),
  };
  if (kind === 'edge') {
    const { name, side, value, dimension } = insight;
    const [low, high] = widened(dimension, side);
    return {
      icon: 'arrows-horizontal', title: <>The best <Code>{name}</Code> is at the edge of its range</>,
      text: <>{value_text(value, dimension)} is at the {side === 'low' ? 'bottom' : 'top'} of the range searched ({num(dimension.low)} to {num(dimension.high)}): better values may be {side === 'low' ? 'below' : 'above'}, if they make sense for your code.</>,
      action: button('arrows-horizontal', `Search ${num(low)} to ${num(high)}…`, widen(dimension, side)),
    };
  }
  if (kind === 'unimportant') {
    const one = insight.names.length === 1;
    return {
      icon: 'filter', title: <>{list_of(insight.names)} barely matter{one && 's'}</>,
      text: <>{one ? 'It explains' : 'Each explains'} under 5% of the changes. Without {one ? 'it' : 'them'}, the search needs fewer evaluations.</>,
      action: button('pin', one ? 'Leave it out…' : 'Leave them out…', fix(insight.names, space, summary)),
    };
  }
  if (kind === 'exploring') return {
    icon: 'search-around', title: 'Exploring',
    text: <>The first {insight.startup} evaluations are spread over the ranges ({insight.completed} done). After that, each uses what the previous ones learned.</>,
  };
  return null;
};

const Insights = ({ insights, ...context }) => <InsightList>
  {insights.map((insight, i) => {
    const content = insight_content(insight, context);
    if (!content) return null;
    return <li key={i} data-testid={`insight-${insight.kind}`}>
      <Icon icon={content.icon} intent={intents[insight.intent]}/>
      <div>
        <div className="qa-insight-title">{content.title}</div>
        <p className={`qa-insight-text ${Classes.TEXT_MUTED}`}>{content.text}{content.learn && <> <Learn topic={content.learn}/></>}</p>
      </div>
      <div>{content.action}</div>
    </li>;
  })}
</InsightList>;


// Scores as people read them, up is better: % better than the current values. Old batches: what was minimized, as it is
const score_axis = summary => summary.relative
  ? { y: v => -100 * v, title: summary.baseline ? '% better than the current values' : '% better than the first evaluation', suffix: '%' }
  : { y: v => v, title: 'Objective (lower is better)', suffix: '' };

// The values to draw: a few terrible evaluations would flatten all the others. {range, hidden: how many are out of it}
const score_range = (ys, higher) => {
  if (ys.length < 8) return { range: undefined, hidden: 0 };
  const sorted = [...ys].sort((a, b) => higher ? b - a : a - b);
  const best = sorted[0], usual = sorted[Math.floor(sorted.length * 0.7)], worst = sorted.at(-1);
  const end = usual + 1.5 * (usual - best);
  if (usual === best || Math.abs(worst - best) <= 1.6 * Math.abs(end - best)) return { range: undefined, hidden: 0 };
  const pad = 0.06 * (best - end);
  return { range: higher ? [end, best + pad] : [best + pad, end], hidden: ys.filter(y => higher ? y < end : y > end).length };
};

const ConvergencePlot = ({ evaluations, space, summary, dark }) => {
  const completed = evaluations.filter(e => !e.failed);
  if (completed.length === 0) return <p className={Classes.TEXT_MUTED}>No evaluation finished yet.</p>;
  const primary = dark ? Colors.BLUE4 : Colors.BLUE3, muted = Colors.GRAY3, orange = dark ? Colors.ORANGE4 : Colors.ORANGE3;
  const axis = score_axis(summary);
  const ok = completed.filter(e => e.feasible), over = completed.filter(e => !e.feasible);
  // until the last evaluation, also when it's over a limit
  const from = completed.slice(completed.indexOf(ok[0]));
  const steps = [];
  for (const e of from) steps.push(e.feasible ? Math.min(steps.at(-1) ?? Infinity, e.objective) : steps.at(-1));
  const { range, hidden } = score_range(completed.map(e => axis.y(e.objective)), summary.relative);
  const dots = (list, name, marker, extra = '') => list.length > 0 && {
    type: 'scatter', mode: 'markers', name, x: list.map(e => e.iteration), y: list.map(e => axis.y(e.objective)),
    text: list.map(e => hover_params(e.params, space)), marker: { size: 7, opacity: 0.85, ...marker },
    hovertemplate: `Evaluation %{x}${extra}<br>%{y:.3g}${axis.suffix}<br>%{text}<extra></extra>`,
  };
  const failed = evaluations.filter(e => e.failed);
  const traces = [
    dots(ok, 'Evaluation', { color: muted }),
    dots(over, 'Over a limit', { color: orange, symbol: 'circle-open', line: { width: 1.5, color: orange } }, ', over a limit'),
    ok.length > 0 && {
      type: 'scatter', mode: 'lines', name: 'Best so far', x: from.map(e => e.iteration), y: steps.map(axis.y),
      line: { shape: 'hv', color: primary, width: 2.5 }, hovertemplate: `Best after %{x}: %{y:.3g}${axis.suffix}<extra></extra>`,
    },
    summary.best?.feasible && {
      type: 'scatter', mode: 'markers', name: 'Best', x: [summary.best.iteration], y: [axis.y(summary.best.objective)],
      marker: { symbol: 'star', size: 16, color: primary, line: { color: dark ? Colors.DARK_GRAY3 : Colors.WHITE, width: 1.5 } },
      hovertemplate: `Best: evaluation %{x}<br>%{y:.3g}${axis.suffix}<extra></extra>`,
    },
    failed.length > 0 && {
      type: 'scatter', mode: 'markers', name: 'Failed', x: failed.map(e => e.iteration), y: failed.map(() => 0.02), yaxis: 'y2',
      marker: { symbol: 'x-thin', size: 10, line: { color: dark ? Colors.RED4 : Colors.RED3, width: 2 } }, hovertemplate: 'Evaluation %{x} failed<extra></extra>',
    },
  ].filter(Boolean);
  const shapes = [], annotations = [];
  if (summary.startup > 1) {
    const end = Math.min(summary.startup, summary.last);
    shapes.push({ type: 'rect', xref: 'x', yref: 'paper', x0: 0.5, x1: end + 0.5, y0: 0, y1: 1, fillcolor: dark ? 'rgba(255,255,255,0.05)' : 'rgba(17,20,24,0.04)', line: { width: 0 }, layer: 'below' });
    annotations.push({ xref: 'x', yref: 'paper', x: (end + 1) / 2, y: 1, yanchor: 'bottom', text: 'exploring', showarrow: false, font: { size: 11, color: muted } });
  }
  if (summary.relative) {
    shapes.push({ type: 'line', xref: 'paper', x0: 0, x1: 1, y0: 0, y1: 0, line: { color: muted, width: 1, dash: 'dash' } });
    annotations.push({ xref: 'paper', x: 1, xanchor: 'right', y: 0, yanchor: 'bottom', text: summary.baseline ? 'current values' : 'first evaluation', showarrow: false, font: { size: 11, color: muted } });
  }
  const layout = {
    height: 320, margin: { t: 24, r: 16, b: 46, l: 64 }, uirevision: 'convergence',
    showlegend: true, legend: { orientation: 'h', x: 1, xanchor: 'right', y: 1.14 },
    xaxis: { title: { text: 'Evaluation' }, range: [0.5, Math.max(summary.budget ?? 0, summary.last) + 0.5], zeroline: false },
    yaxis: { title: { text: axis.title }, zeroline: false, ticksuffix: axis.suffix, ...(range ? { range } : {}) },
    yaxis2: { overlaying: 'y', range: [0, 1], visible: false, fixedrange: true },
    shapes, annotations, hovermode: 'closest',
  };
  return <>
    <Plot data={traces} layout={layout} config={plot_config} style={{ width: '100%' }} useResizeHandler/>
    {hidden > 0 && <p className={Classes.TEXT_MUTED} style={{ fontSize: 12, margin: 0 }}>{plural(hidden, 'much worse evaluation')} {hidden > 1 ? 'are' : 'is'} out of view: double-click the plot to see everything.</p>}
  </>;
};


// Each parameter against the score: where the good values are, and what the model makes of it. Later evaluations are darker.
const ParameterEffect = ({ dimension, evaluations, summary, importance, dark, target = null, available_metrics }) => {
  const axis = target
    ? { title: metric_label(available_metrics, target), suffix: available_metrics?.[target]?.suffix ?? '' }
    : score_axis(summary);
  // the score, or in Pareto mode a metric
  const y_of = e => target ? e.metrics[target] * (available_metrics?.[target]?.scale ?? 1) : axis.y(e.objective);
  const x_of = e => e.baseline && e.params[dimension.name] === undefined ? dimension.value ?? undefined : e.params[dimension.name];
  const shown = evaluations.filter(e => !e.failed && x_of(e) !== undefined && is_number(y_of(e)));
  const primary = dark ? Colors.BLUE4 : Colors.BLUE3, orange = dark ? Colors.ORANGE4 : Colors.ORANGE3;
  const categorical = dimension.type === 'categorical';
  const place = v => categorical ? value_text(v, dimension) : v;
  const { range } = target ? {} : score_range(shown.map(y_of), summary.relative);
  const traces = [];
  const effect = target ? null : summary.effects[dimension.name];
  if (effect?.x?.length) {
    const x = effect.x.map(place), mean = effect.mean.map(axis.y), ends = [effect.low.map(axis.y), effect.high.map(axis.y)];
    const how = `The model, the others at their best: %{y:.3g}${axis.suffix}<extra></extra>`;
    if (categorical) traces.push({
      type: 'scatter', mode: 'markers', x, y: mean, marker: { symbol: 'line-ew', size: 16, line: { color: primary, width: 2 } }, hovertemplate: how,
      error_y: { type: 'data', symmetric: false, array: mean.map((m, i) => Math.max(ends[0][i], ends[1][i]) - m), arrayminus: mean.map((m, i) => m - Math.min(ends[0][i], ends[1][i])), color: primary, thickness: 1, width: 4 },
    });
    else traces.push(
      { type: 'scatter', mode: 'lines', x, y: ends[0], line: { width: 0 }, hoverinfo: 'skip' },
      { type: 'scatter', mode: 'lines', x, y: ends[1], line: { width: 0 }, fill: 'tonexty', fillcolor: dark ? 'rgba(76,144,240,0.2)' : 'rgba(45,114,210,0.14)', hoverinfo: 'skip' },
      { type: 'scatter', mode: 'lines', x, y: mean, line: { color: primary, width: 2 }, hovertemplate: how },
    );
  }
  traces.push({
    type: 'scatter', mode: 'markers', x: shown.map(e => place(x_of(e))), y: shown.map(y_of),
    text: shown.map(e => categorical ? hover_lines(place(x_of(e))) : num(x_of(e))), customdata: shown.map(e => e.iteration),
    marker: {
      size: 7, opacity: 0.85, symbol: shown.map(e => e.feasible ? 'circle' : 'circle-open'),
      color: shown.map(e => e.iteration), colorscale: dark ? [[0, '#5f6b7c'], [1, Colors.BLUE5]] : [[0, '#c5cbd3'], [1, Colors.BLUE1]], cmin: 1, cmax: Math.max(2, summary.last),
    },
    hovertemplate: `${dimension.name}: %{text}<br>%{y:.3g}${axis.suffix}<br>Evaluation %{customdata}<extra></extra>`,
  });
  const best = target ? null : summary.best;
  if (best && x_of(best) !== undefined) traces.push({
    type: 'scatter', mode: 'markers', x: [place(x_of(best))], y: [axis.y(best.objective)], text: [hover_lines(value_text(x_of(best), dimension))],
    marker: { symbol: 'star', size: 15, color: best.feasible ? primary : orange, line: { color: dark ? Colors.DARK_GRAY3 : Colors.WHITE, width: 1.5 } },
    hovertemplate: `Best: ${dimension.name} %{text}<br>%{y:.3g}${axis.suffix}<extra></extra>`,
  });
  // long values by what tells them apart, as everywhere in Tuning analysis; in full in the hover
  const categories = categorical ? dimension.choices.map(place) : [];
  const labels = categorical ? distinct_labels(dimension) : null;
  const ticktext = categories.map(c => labels.get(c) ?? c);
  const pad = 0.02 * (dimension.high - dimension.low);
  const now = current_value(dimension, summary);
  const layout = {
    height: 220, margin: { t: 8, r: 10, b: 40, l: 56 }, showlegend: false, hovermode: 'closest', uirevision: `effect-${dimension.name}-${target}`,
    xaxis: categorical
      ? { type: 'category', categoryorder: 'array', categoryarray: categories, tickmode: 'array', tickvals: categories, ticktext, zeroline: false, automargin: true, tickangle: ticktext.some(t => t.length > 8) ? -25 : 0 }
      : { type: dimension.log ? 'log' : 'linear', zeroline: false, ...(dimension.inferred ? {} : { range: dimension.log ? [Math.log10(dimension.low), Math.log10(dimension.high)] : [dimension.low - pad, dimension.high + pad] }) },
    yaxis: { title: { text: target || !summary.relative ? axis.title : '% better' }, zeroline: false, ticksuffix: axis.suffix, ...(range ? { range } : {}) },
    shapes: !categorical && is_number(now) && now >= dimension.low && now <= dimension.high ? [{ type: 'line', x0: now, x1: now, yref: 'paper', y0: 0, y1: 1, line: { color: Colors.GRAY3, width: 1, dash: 'dash' } }] : [],
  };
  return <Card compact className="qa-optim-small" data-testid={`effect-${dimension.name}`}>
    <h5><Code>{dimension.name}</Code>{is_number(importance) && <span className={Classes.TEXT_MUTED} style={{ fontWeight: 400 }}>{Math.round(importance * 100)}% of the changes</span>}</h5>
    <Plot data={traces} layout={layout} config={plot_config} style={{ width: '100%' }} useResizeHandler/>
  </Card>;
};


// The vectors and matrices it changed: now, the best, and others it tried, the better the darker
const MAX_CURVES = 40;
const CurveResult = ({ dimension, evaluations, summary, importance }) => {
  const now = dimension.curve?.value ?? dimension.value ?? null;
  const best = summary.pareto ? null : summary.best?.params[dimension.name] ?? null;
  const color = 'var(--qa-intent-primary)';
  const tried = evaluations.filter(e => !e.failed && e !== summary.best && is_numbers(e.params[dimension.name])).sort((a, b) => (a.feasible === b.feasible ? a.objective - b.objective : a.feasible ? -1 : 1));
  // the best ones, and some of each rank
  const shown = tried.length <= MAX_CURVES ? tried : Array.from({ length: MAX_CURVES }, (_, i) => tried[Math.floor((i / (MAX_CURVES - 1)) ** 1.5 * (tried.length - 1))]);
  const matrix = is_matrix(now ?? best ?? shown[0]?.params[dimension.name]);
  const change = now && best ? short_value(best, dimension) : null;
  return <Card compact className="qa-optim-small" data-testid={`curve-${dimension.name}`}>
    <h5><Code>{dimension.name}</Code><span className={Classes.TEXT_MUTED} style={{ fontWeight: 400 }}>{[change && `best: ${change}`, is_number(importance) && `${Math.round(importance * 100)}% of the changes`].filter(Boolean).join(' · ')}</span></h5>
    {matrix
      ? <Heatmaps width={170} maps={[
          ...(now ? [{ key: 'now', title: 'Now', value: now }] : []),
          ...(best ? [{ key: 'best', title: 'Best', value: best }] : []),
          ...(now && best ? [{ key: 'change', title: 'Change', value: best.map((row, r) => row.map((v, c) => v - now[r][c])), diverging: true }] : []),
        ]}/>
      : <>
          <Lines
            label={`${dimension.name}: ${now ? 'its current values, ' : ''}the best, and ${shown.length} others the search tried`} height={170}
            lines={[
              ...shown.map((e, i) => ({ key: e.iteration, values: e.params[dimension.name], color, opacity: 0.1 + 0.4 * (1 - i / Math.max(1, shown.length)), title: `Evaluation ${e.iteration}${summary.relative && !summary.pareto ? `: ${change_text(e.objective)}` : ''}` })).reverse(),
              ...(now ? [{ key: 'now', values: now, color: 'currentColor', width: 1.5, dash: '5 4' }] : []),
              ...(best ? [{ key: 'best', values: best, color, width: 3 }] : []),
            ]}
          />
          <Legend>
            {now && <Key color="currentColor" dash="4 3" width={1.5}>now</Key>}
            {best && <Key color={color} width={3}>best</Key>}
            <Key color={color} width={1}>{shown.length < tried.length ? `${shown.length} of the ${tried.length} others` : 'others'} tried, the better the stronger</Key>
          </Legend>
        </>}
  </Card>;
};


// Pareto mode: the metrics' trade-offs, the front highlighted
const ParetoPlot = ({ evaluations, space, data, available_metrics, dark }) => {
  const metrics = Object.keys(data?.optimization_config?.objective ?? {});
  if (metrics.length < 2) return null;
  const [mx, my] = metrics;
  const front_ids = pareto_iterations(data);
  const completed = evaluations.filter(e => !e.failed && typeof e.metrics[mx] === 'number' && typeof e.metrics[my] === 'number');
  const scale = m => available_metrics?.[m]?.scale ?? 1;
  const front = completed.filter(e => front_ids.has(e.iteration)).sort((a, b) => a.metrics[mx] - b.metrics[mx]);
  const primary = dark ? Colors.BLUE4 : Colors.BLUE3;
  const hover = e => hover_params(e.params, space);
  const direction = m => available_metrics?.[m]?.smaller_is_better === false ? 'higher is better' : 'lower is better';
  const traces = [
    { type: 'scatter', mode: 'markers', name: 'Evaluation', x: completed.map(e => e.metrics[mx] * scale(mx)), y: completed.map(e => e.metrics[my] * scale(my)), text: completed.map(hover), marker: { color: Colors.GRAY3, size: 7, opacity: 0.6 }, hovertemplate: 'Evaluation %{customdata}<br>%{text}<extra></extra>', customdata: completed.map(e => e.iteration) },
    { type: 'scatter', mode: 'lines+markers', name: 'Best trade-offs', x: front.map(e => e.metrics[mx] * scale(mx)), y: front.map(e => e.metrics[my] * scale(my)), text: front.map(hover), customdata: front.map(e => e.iteration), line: { color: primary, width: 2, dash: 'dot' }, marker: { color: primary, size: 11 }, hovertemplate: 'Evaluation %{customdata}<br>%{text}<extra></extra>' },
  ];
  const now = completed.find(e => e.baseline);
  if (now) traces.push({ type: 'scatter', mode: 'markers', name: 'Current values', x: [now.metrics[mx] * scale(mx)], y: [now.metrics[my] * scale(my)], marker: { symbol: 'diamond-open', size: 13, color: dark ? Colors.WHITE : Colors.DARK_GRAY3, line: { width: 2 } }, hovertemplate: 'The current values<extra></extra>' });
  const layout = {
    uirevision: 'pareto', height: 360, margin: { t: 24, r: 16, b: 50, l: 70 }, hovermode: 'closest',
    legend: { orientation: 'h', x: 1, xanchor: 'right', y: 1.1 },
    xaxis: { title: { text: `${metric_label(available_metrics, mx)} (${direction(mx)})` }, ticksuffix: available_metrics?.[mx]?.suffix ?? '' },
    yaxis: { title: { text: `${metric_label(available_metrics, my)} (${direction(my)})` }, ticksuffix: available_metrics?.[my]?.suffix ?? '' },
  };
  return <Plot data={traces} layout={layout} config={plot_config} style={{ width: '100%' }} useResizeHandler/>;
};


const FailedTag = ({ evaluation, batch }) => batch
  ? <Button size="small" variant="minimal" intent={Intent.DANGER} icon="error" text="failed: logs" title={evaluation.failure ?? undefined} aria-label={`Evaluation ${evaluation.iteration} failed: open its logs`} onClick={() => open_logs_of(batch)}/>
  : <Tag minimal intent={Intent.DANGER} icon="error" title={evaluation.failure ?? undefined}>failed</Tag>;

const IterationsTable = ({ evaluations, batches, space, metrics, available_metrics, summary, front_ids }) => {
  const { pareto, best } = summary;
  const [sort, setSort] = useState(pareto ? 'iteration' : 'objective');
  const [all, setAll] = useState(false);
  const sorted = useMemo(() => [...evaluations].sort(sort === 'objective'
    ? (a, b) => (a.failed - b.failed) || (b.feasible - a.feasible) || (a.objective ?? Infinity) - (b.objective ?? Infinity)
    : (a, b) => a.iteration - b.iteration), [evaluations, sort]);
  const shown = all ? sorted : sorted.slice(0, 10);
  const header = (key, label) => <th aria-sort={sort === key ? 'ascending' : undefined} style={{ whiteSpace: 'nowrap' }}>
    <Button variant="minimal" size="small" text={label} endIcon={sort === key ? 'sort-asc' : undefined} onClick={() => setSort(key)} style={{ fontWeight: 600, marginLeft: -7 }}/>
  </th>;
  const over = e => Object.entries(e.violations).filter(([, v]) => v > 0).map(([m, v]) => `${metric_label(available_metrics, m)} by ${num(v)}`).join(', ');
  return <>
    <Scroll>
      <HTMLTable compact striped interactive style={{ width: '100%' }} data-testid="iterations-table">
        <thead>
          <tr>
            {header('iteration', 'Evaluation')}
            {!pareto && header('objective', summary.relative ? (summary.baseline ? 'Than now' : 'Than the first') : 'Objective')}
            {metrics.map(m => <th key={m} style={{ whiteSpace: 'nowrap' }}>{metric_label(available_metrics, m)}</th>)}
            {space.map(d => <th key={d.name}><Code>{d.name}</Code></th>)}
          </tr>
        </thead>
        <tbody>
          {shown.map(e => <tr key={e.iteration} style={e === best && !pareto ? { fontWeight: 600 } : undefined}>
            <td className="qa-optim-num" style={{ whiteSpace: 'nowrap' }}>
              {e.iteration}
              {e.baseline && <Tag minimal style={{ marginLeft: 6 }}>current values</Tag>}
              {e.repeats !== null && <Tag minimal style={{ marginLeft: 6 }}>same values as {e.repeats}</Tag>}
              {pareto && e.failed && <span style={{ marginLeft: 6 }}><FailedTag evaluation={e} batch={batches[e.iteration]}/></span>}
              {!pareto && e === best && e.feasible && <Tooltip content="The best values" hoverOpenDelay={200}><span role="img" aria-label="The best values"><Icon icon="crown" size={12} intent={Intent.PRIMARY} style={{ marginLeft: 6 }}/></span></Tooltip>}
              {front_ids.has(e.iteration) && <Tooltip content="On the Pareto front: a best trade-off" hoverOpenDelay={200}><Icon icon="star" size={12} intent={Intent.PRIMARY} style={{ marginLeft: 6 }}/></Tooltip>}
              {!e.failed && !e.feasible && <Tooltip content={`Over your limits: ${over(e)}`} hoverOpenDelay={200}><Tag minimal intent={Intent.WARNING} style={{ marginLeft: 6 }}>over a limit</Tag></Tooltip>}
            </td>
            {!pareto && <td className="qa-optim-num" style={{ whiteSpace: 'nowrap' }}>{e.failed ? <FailedTag evaluation={e} batch={batches[e.iteration]}/> : !summary.relative ? num(e.objective) : e === summary.reference ? '—' : change_text(e.objective)}</td>}
            {metrics.map(m => <td key={m} className="qa-optim-num">{metric_value(available_metrics, m, e.metrics[m])}</td>)}
            {space.map(d => <td key={d.name} className="qa-optim-num"><ParamValue value={e.params[d.name] ?? (e.baseline ? current_value(d, summary) ?? undefined : undefined)} dimension={d}/></td>)}
          </tr>)}
        </tbody>
      </HTMLTable>
    </Scroll>
    {sorted.length > 10 && <Button variant="minimal" size="small" icon={all ? 'chevron-up' : 'chevron-down'} onClick={() => setAll(!all)} style={{ marginTop: 6 }}>
      {all ? 'Show 10' : `Show all ${sorted.length}`}
    </Button>}
  </>;
};


const no_data = {};
const overs = { mean: 'on average', median: 'in the median run', worst: 'in the worst run' };
const limit_overs = { ...overs, worst: 'in every run' };

const OptimizationReport = ({ batch, commit, project, commit_id, available_metrics: declared_metrics }) => {
  const dark = useIsDark();
  const { docs_root } = useSiteConfig();
  const refresh = useRefreshCommit();
  const [color_by, setColorBy] = useState(null);
  // Pareto mode: the metric the parameters' effects are plotted against
  const [effect_metric, setEffectMetric] = useState(null);
  const data = batch?.data ?? no_data;
  const config = data.optimization_config ?? no_data;
  const label = batch?.label ?? '';
  // which way is better: what the search used, maybe declared by the code once it ran
  const available_metrics = useMemo(() => objective_definitions(declared_metrics, data), [declared_metrics, data]);

  const evaluations = useMemo(() => get_iterations(batch?.outputs, data.optimization_scores), [batch?.outputs, data.optimization_scores]);
  const space = useMemo(() => search_space(data, evaluations), [data, evaluations]);
  const summary = useMemo(() => summarize(data, evaluations), [data, evaluations]);
  const limits = Object.entries(config.constraints ?? no_data);
  const objective_metrics = useMemo(() => Object.keys(config.objective ?? data.best_metrics ?? {}).filter(m => m !== 'objective'), [config, data.best_metrics]);
  // what the search looks at: its objective's metrics, then those it keeps within limits
  const metrics = useMemo(() => [...new Set([...objective_metrics, ...Object.keys(config.constraints ?? {})])], [objective_metrics, config]);
  const insights = useMemo(() => {
    // once there is something to run on them
    const untried = summary.best && summary.status !== 'running' && !summary.sdk ? untried_ci_tests(batch, commit) : null;
    const worse = summary.status === 'running' || summary.pareto ? [] : also_worse(summary, available_metrics, metrics);
    const found = get_insights(summary, space);
    const at = found.findIndex(i => !['failed', 'over_limits'].includes(i.kind));
    if (worse.length) found.splice(at === -1 ? found.length : at, 0, { kind: 'also_worse', intent: 'warning', metrics: worse });
    return [...found, ...(untried ? [{ kind: 'untried_tests', intent: 'none', ...untried }] : [])];
  }, [summary, space, batch, commit, available_metrics, metrics]);
  const front_ids = useMemo(() => pareto_iterations(data), [data]);
  const batches = useMemo(() => evaluation_batches(commit, label), [commit, label]);
  const tryParameters = useTryParameters(project, label);
  const again = useSearchAgain(project, batch, evaluations.length);

  // A running search updates its batch after each evaluation, but its own runs aren't pending: we refresh ourselves
  const running = summary.status === 'running';
  useEffect(() => {
    if (!running || !project || !commit_id) return;
    const interval = setInterval(() => refresh(project, commit_id), 30 * 1000);
    return () => clearInterval(interval);
  }, [running, project, commit_id, refresh]);

  const in_progress = Object.keys(batches).map(Number).filter(number => !evaluations.some(e => e.iteration === number));

  const { best, pareto, reference, relative, sdk } = summary;
  // nothing to run nor to copy when the current values are the best
  const found = best && !best.baseline;
  const best_params = found ? Object.fromEntries(space.map(d => [d.name, best.params[d.name]]).filter(([, v]) => v !== undefined)) : (!best && data.best_params) || {};
  const all_best_params = best?.params ?? data.best_params ?? {};
  const importances = summary.importances ?? {};
  const bests = pareto ? metric_bests(evaluations, objective_metrics, available_metrics) : {};
  const effect_target = pareto ? (effect_metric ?? objective_metrics[0]) : null;
  const by_importance = [...space].sort((a, b) => (importances[b.name] ?? -1) - (importances[a.name] ?? -1));
  const curves = by_importance.filter(d => d.type === 'curve');
  const plain = by_importance.filter(d => d.type !== 'curve');
  const elapsed = duration(summary.started_at, running ? null : summary.ended_at);
  const budget = summary.budget;
  const progress = budget ? Math.min(1, summary.evaluated / budget) : null;
  const than = summary.baseline ? 'the current values' : 'the first evaluation';
  // the same search resumed: the batch only has the runs of evaluations that were the best since
  const runs_gone = found && !sdk && !running && !pareto && !Object.values(batch?.outputs ?? {}).some(o => o.output_type !== 'optim_iteration');

  // a metric's value now → at the best
  const metric_change = m => {
    const from = reference?.metrics[m], to = best?.metrics[m];
    if (!is_number(from) || !is_number(to) || best === reference || Math.abs(to - from) < 1e-12) return null;
    const info = available_metrics?.[m] ?? {};
    const { target } = config.objective?.[m] ?? {};
    const better = is_number(target) ? Math.abs(to - target) < Math.abs(from - target) : typeof info.smaller_is_better !== 'boolean' ? null : info.smaller_is_better ? to < from : to > from;
    return <>
      <span style={{ fontWeight: 600, color: better === null ? undefined : better ? 'var(--qa-text-success)' : 'var(--qa-text-danger)' }}>
        {from ? `${to > from ? '+' : '−'}${num(Number((Math.abs((to - from) / from) * 100).toPrecision(3)))}%` : `${to > from ? '+' : '−'}${format(Math.abs(to - from) * (info.scale ?? 1), { precision: 3 })}${info.suffix ?? ''}`}
      </span>, {summary.baseline ? 'now' : 'first'} {metric_value(available_metrics, m, from)}
    </>;
  };
  const limit_text = (m, { min, max, over }) => `${[is_number(min) && `over ${metric_value(available_metrics, m, min)}`, is_number(max) && `under ${metric_value(available_metrics, m, max)}`].filter(Boolean).join(' and ')} ${limit_overs[over ?? 'worst']}`;

  // every evaluation across the score, the metrics and the parameters
  const parallel = useMemo(() => {
    const axis = score_axis(summary);
    const columns = [
      ...(pareto ? [] : [{ key: 'objective', label: relative ? '% better' : 'Objective', group: 'Metrics', suffix: axis.suffix, better: relative ? 'higher' : 'lower' }]),
      ...metrics.map(m => {
        const info = available_metrics?.[m] ?? {};
        return { key: `metric:${m}`, label: info.short_label ?? info.label ?? m, group: 'Metrics', suffix: info.suffix ?? '', better: info.smaller_is_better === false ? 'higher' : info.smaller_is_better ? 'lower' : undefined };
      }),
      ...space.map(d => ({
        key: `param:${d.name}`, label: d.name, group: 'Parameters', type: d.type === 'categorical' ? 'category' : 'number', log: d.log || undefined,
        // a curve is one number here: how far from the current one
        ...(d.type === 'curve' ? { suffix: '%' } : {}),
        choices: d.type === 'categorical' ? d.choices : undefined, categoryLabels: category_labels(d),
      })),
      { key: 'iteration', label: 'Evaluation', group: 'Search' },
    ];
    const first = evaluations.find(e => !e.failed && Object.keys(e.params).length)?.params ?? {};
    const rows = evaluations.filter(e => !e.failed).map(e => ({
      id: e.iteration,
      label: e.baseline ? 'The current values' : `Evaluation ${e.iteration}`,
      values: {
        iteration: e.iteration,
        objective: is_number(e.objective) ? axis.y(e.objective) : undefined,
        ...Object.fromEntries(metrics.map(m => [`metric:${m}`, is_number(e.metrics[m]) ? e.metrics[m] * (available_metrics?.[m]?.scale ?? 1) : undefined])),
        ...Object.fromEntries(space.map(d => [`param:${d.name}`, as_number(d, e.params[d.name] ?? (e.baseline ? d.value ?? d.curve?.value ?? undefined : undefined), first[d.name])])),
      },
    }));
    return { columns, rows };
  }, [evaluations, space, available_metrics, pareto, metrics, relative, summary]);
  const marks = useMemo(() => pareto
    ? Object.fromEntries([...front_ids].map(i => [i, { label: '' }]))
    : best ? { [best.iteration]: { label: 'Best' } } : {}, [pareto, front_ids, best]);

  return <Report data-testid="optimization-report">
    <Header>
      <div>
        <h3><Icon icon="predictive-analysis" className={Classes.TEXT_MUTED}/> Automated tuning <StatusTag status={summary.status}/></h3>
        <div className={`qa-optim-meta ${Classes.TEXT_MUTED}`}>
          <span><Icon icon="repeat" size={12}/>{budget ? `${summary.evaluated} of ${budget} evaluations` : plural(summary.evaluated, 'evaluation')}</span>
          {summary.failed.length > 0 && <span><Icon icon="error" size={12}/>{summary.failed.length} failed</span>}
          {summary.over_limits > 0 && <span><Icon icon="disable" size={12}/>{summary.over_limits} over your limits</span>}
          <span><Learn topic="search" label={`How the search works${summary.sampler && summary.sampler !== 'gp' ? ` (${sampler_names[summary.sampler] ?? 'another method'})` : ''}`}/></span>
          {running && in_progress.length > 0 && <span><Icon icon="console" size={12}/>Now running: {in_progress.map(number => <Button key={number} size="small" variant="minimal" intent={Intent.PRIMARY} text={`evaluation ${number}`} title="Its logs" onClick={() => open_logs_of(batches[number])} style={{ margin: '-4px 0', padding: '0 4px' }}/>)}</span>}
          {summary.parallel > 1 && <span><Icon icon="layers" size={12}/>{summary.parallel} at a time</span>}
          {elapsed && <span><Icon icon="time" size={12}/>{elapsed}{running ? ' so far' : ''}</span>}
          {sdk && <a href={runs_path(project, experiment_of(label))}><Icon icon="list" size={12}/>The runs of all the evaluations</a>}
          <a href={`${docs_root}docs/user-guide/automated-tuning`} target="_blank" rel="noopener noreferrer"><Icon icon="manual" size={12}/>How to read this page</a>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {again && !running && <Tooltip content="Opens Search automatically with the same settings and more evaluations: it continues from these" hoverOpenDelay={300}>
          <Button icon="history" text="Continue the search…" onClick={() => again()} data-testid="continue-search"/>
        </Tooltip>}
        {found && !pareto && (sdk
          ? <CopyMenu params={best_params} sdk text="Copy the best parameters" intent={Intent.PRIMARY}/>
          : <ButtonGroup>
              <CopyMenu params={best_params}/>
              <Tooltip content="Opens Run tests / tuning with these parameters, to run them on any batch of tests" hoverOpenDelay={300}>
                <Button intent={Intent.PRIMARY} icon="play" text="Run the best parameters…" onClick={() => tryParameters(all_best_params)} data-testid="run-best"/>
              </Tooltip>
            </ButtonGroup>)}
      </div>
    </Header>
    {progress !== null && summary.status !== 'done' && summary.status !== 'stopped_early' && <ProgressBar value={progress} intent={running ? Intent.PRIMARY : Intent.NONE} stripes={running} animate={running}/>}
    {data.optimization_error && <Callout intent={Intent.DANGER} icon="error" title="The search stopped" data-testid="optimization-error">
      <p style={{ marginBottom: 4 }}><WithCode text={data.optimization_error}/></p>
      <p className={Classes.TEXT_MUTED} style={{ marginBottom: 0 }}>Fix it, then {sdk ? 'run your script again' : 'start the search again with the same batch label'}: it continues from the evaluations it did.</p>
    </Callout>}
    {summary.notes.length > 0 && <Callout icon="info-sign" data-testid="optimization-notes">
      {summary.notes.map(note => <div key={note}><WithCode text={note}/></div>)}
    </Callout>}
    {!relative && evaluations.length > 0 && !config.reference && <p className={Classes.TEXT_MUTED} style={{ margin: 0 }} data-testid="optimization-previous">
      This search was made by a previous version of QA-Board: its objective is a sum of metrics, not compared with the current values, and it can't be continued.
    </p>}

    {evaluations.length === 0
      ? <Callout icon={running ? <Spinner size={16}/> : 'time'} title={running ? 'The first evaluation is running' : 'No evaluation yet'}>
          <p>Each evaluation {sdk ? 'calls your code' : 'runs your batch'} with the values the search picks{config.search_space && !sdk ? ', the first with the current ones' : ''}. The results show here as they arrive: this page refreshes by itself.</p>
        </Callout>
      : <>
        {pareto ? <Tiles>
          <Card compact data-testid="tile-front">
            <div className={`label ${Classes.TEXT_MUTED}`}>Best trade-offs</div>
            <div className="value">{summary.front.length}</div>
            <div className={`detail ${Classes.TEXT_MUTED}`}>on the Pareto front, see below</div>
          </Card>
          <Card compact data-testid="tile-front-changed">
            <div className={`label ${Classes.TEXT_MUTED}`}>Front last changed</div>
            <div className="value">{summary.last_improvement ? `evaluation ${summary.last_improvement}` : '—'}</div>
            <div className={`detail ${Classes.TEXT_MUTED}`}>{summary.since_improvement > 0 ? `no new trade-off in the ${evaluations_since(summary.since_improvement)} since` : summary.last_improvement ? 'the latest evaluation' : ''}</div>
          </Card>
          {objective_metrics.slice(0, 3).map(m => <Card compact key={m} data-testid={`tile-metric-${m}`}>
            <div className={`label ${Classes.TEXT_MUTED}`}>Best {metric_label(available_metrics, m)}</div>
            <div className="value">{metric_value(available_metrics, m, bests[m]?.value)}</div>
            <div className={`detail ${Classes.TEXT_MUTED}`}>{bests[m] ? `evaluation ${bests[m].iteration}` : ''}{summary.baseline && `, now ${metric_value(available_metrics, m, summary.baseline.metrics[m])}`}</div>
          </Card>)}
        </Tiles> : <Tiles>
          <Card compact data-testid="tile-best">
            <div className={`label ${Classes.TEXT_MUTED}`}>{relative ? `Compared with ${than}` : 'Best objective'}</div>
            <div className="value">{!best ? '—' : !relative ? num(best.objective) : !found ? 'Nothing better' : change_text(summary.expected)}</div>
            <div className={`detail ${Classes.TEXT_MUTED}`}>
              {!best ? '' : !best.feasible ? 'but over your limits' : !relative ? 'lower is better' : found && best !== reference ? `evaluation ${best.iteration}${summary.since_improvement > 0 ? `, nothing better in the ${evaluations_since(summary.since_improvement)} since` : ', the latest'}` : ''}
            </div>
            {found && relative && best.feasible && summary.confirmed && <div className={`detail ${Classes.TEXT_MUTED}`} data-testid="best-confirmed">
              expected, without its luck: {summary.confirmed.times > 1 ? `its values ran ${summary.confirmed.times} times, the last measured ${change_text(summary.confirmed.measured)}` : `measured once, ${change_text(summary.confirmed.measured)}`}
            </div>}
          </Card>
          {metrics.slice(0, 4).map(m => {
            const limit = config.constraints?.[m];
            return <Card compact key={m} data-testid={`tile-metric-${m}`}>
              <div className={`label ${Classes.TEXT_MUTED}`}>{metric_label(available_metrics, m)}</div>
              <div className="value">{metric_value(available_metrics, m, best?.metrics[m] ?? data.best_metrics?.[m])}</div>
              <div className={`detail ${Classes.TEXT_MUTED}`}>{relative && metric_change(m)}</div>
              {limit && best && <div className={`detail ${Classes.TEXT_MUTED}`}>
                {best.violations[m] > 0 ? <span style={{ color: 'var(--qa-text-danger)' }}><Icon icon="cross" size={12}/> not {limit_text(m, limit)}</span> : <><Icon icon="tick" size={12} intent={Intent.SUCCESS}/> {limit_text(m, limit)}</>}
              </div>}
            </Card>;
          })}
        </Tiles>}

        {runs_gone && <Callout icon="info-sign">The batch no longer has the runs of the best values: run them again to look at their outputs.</Callout>}

        {insights.length > 0 && <Card compact className="qa-optim-section" aria-labelledby="optim-insights" data-testid="optimization-insights">
          <header><h4 id="optim-insights"><Icon icon="lightbulb" className={Classes.TEXT_MUTED}/>What to do next</h4></header>
          <Insights insights={insights} space={space} summary={summary} sdk={sdk} available_metrics={available_metrics} again={running ? null : again}
            batches={batches} onRunBest={found && !pareto ? options => tryParameters(all_best_params, options) : null}/>
        </Card>}

        <Columns>
          <section className="qa-optim-section" aria-labelledby="optim-best">
            <header><h4 id="optim-best"><Icon icon={pareto ? 'properties' : 'crown'} className={Classes.TEXT_MUTED}/>{pareto ? 'Parameters' : 'Best parameters'}</h4></header>
            <p className={`qa-optim-how ${Classes.TEXT_MUTED}`}>
              The bar is each parameter's range: {pareto ? '' : relative ? 'the blue dot is the best value, the ring the current one, ' : 'the blue dot is the best value, '}the ticks every value tried. <strong>Impact</strong> says
              how much each parameter changes the result. <Learn topic="importance"/>
            </p>
            <Scroll><ParamTable compact data-testid="best-parameters">
              <thead><tr><th>Parameter</th>{relative && <th>Now</th>}{!pareto && <th>Best</th>}<th>Range searched</th><th>Impact</th></tr></thead>
              <tbody>
                {by_importance.map(d => {
                  const now = current_value(d, summary) ?? undefined;
                  const value = best?.baseline ? now : best?.params[d.name];
                  return <tr key={d.name}>
                    <td className="qa-optim-name"><Code>{d.name}</Code></td>
                    {relative && <td className="qa-optim-num">{d.type === 'curve' ? <span className={Classes.TEXT_MUTED} style={{ whiteSpace: 'nowrap' }}>a curve</span> : <ParamValue value={now} dimension={d}/>}</td>}
                    {!pareto && <td className="qa-optim-best">{best ? <ParamValue value={value} dimension={d}/> : '—'}{d.unit && is_number(value) ? ` ${d.unit}` : ''}</td>}
                    <td><RangeBar dimension={d} values={evaluations.filter(e => !e.failed && e.params[d.name] !== undefined).map(e => e.params[d.name])} best={pareto ? undefined : value} now={now}/></td>
                    <td><ImportanceBar value={importances[d.name]} missing="Shown after a few evaluations"/></td>
                  </tr>;
                })}
                {Object.entries(config.preset_params ?? {}).map(([k, v]) => <tr key={k} className={Classes.TEXT_MUTED}>
                  <td className="qa-optim-name"><Code>{k}</Code></td>
                  <td className="qa-optim-best">{value_text(v)}</td>
                  <td colSpan={2 + (relative ? 1 : 0) - (pareto ? 1 : 0)}>fixed</td>
                </tr>)}
              </tbody>
            </ParamTable></Scroll>
          </section>

          <section className="qa-optim-section" aria-labelledby="optim-objective">
            <header><h4 id="optim-objective"><Icon icon="locate" className={Classes.TEXT_MUTED}/>What it optimizes <Learn topic="objective"/></h4></header>
            <p className={`qa-optim-how ${Classes.TEXT_MUTED}`}>
              {pareto ? 'Each metric is optimized on its own: the search looks for the best trade-offs between them.'
                : relative ? `The score is how much these metrics change from ${than}${objective_metrics.length > 1 ? ', each as much as its weight' : ''}.`
                : 'The objective combines these metrics. Lower is better.'}
            </p>
            <Scroll><HTMLTable compact style={{ width: '100%' }} data-testid="objective-metrics">
              <thead><tr><th>Metric</th><th>Better</th>{!pareto && objective_metrics.length > 1 && <th>Weight</th>}{relative && <th>{summary.baseline ? 'Now' : 'First'}</th>}<th>Best</th></tr></thead>
              <tbody>
                {objective_metrics.map(m => {
                  const info = available_metrics?.[m] ?? {};
                  const { target, over, weight } = config.objective?.[m] ?? {};
                  return <tr key={m}>
                    <td>{metric_label(available_metrics, m)}{over && over !== 'mean' && <span className={Classes.TEXT_MUTED}> {overs[over] ?? over}</span>}</td>
                    <td className={Classes.TEXT_MUTED} style={{ whiteSpace: 'nowrap' }}>{is_number(target) ? <><Icon icon="locate" size={12}/> close to {metric_value(available_metrics, m, target)}</> : info.smaller_is_better === false ? <><Icon icon="arrow-up" size={12}/> higher</> : info.smaller_is_better ? <><Icon icon="arrow-down" size={12}/> lower</> : '—'}</td>
                    {!pareto && objective_metrics.length > 1 && <td className="qa-optim-num">{num(weight ?? 1)}</td>}
                    {relative && <td className="qa-optim-num">{metric_value(available_metrics, m, reference?.metrics[m])}</td>}
                    <td className="qa-optim-num">{metric_value(available_metrics, m, pareto ? bests[m]?.value : (best?.metrics[m] ?? data.best_metrics?.[m]))}</td>
                  </tr>;
                })}
              </tbody>
            </HTMLTable></Scroll>
            {limits.length > 0 && <div data-testid="optimization-limits" style={{ marginTop: 10 }}>
              <strong>Limits</strong>
              {limits.map(([m, limit]) => <div key={m}>{metric_label(available_metrics, m)} {limit_text(m, limit)}</div>)}
            </div>}
          </section>
        </Columns>

        {pareto && <section className="qa-optim-section" aria-labelledby="optim-pareto" data-testid="pareto">
          <header><h4 id="optim-pareto"><Icon icon="scatter-plot" className={Classes.TEXT_MUTED}/>Best trade-offs (Pareto front) <Learn topic="pareto"/></h4></header>
          <p className={`qa-optim-how ${Classes.TEXT_MUTED}`}>
            The highlighted evaluations are the best trade-offs: none of them can get better on one metric without getting worse
            on another. Pick the one that suits you.
          </p>
          <ParetoPlot evaluations={evaluations} space={space} data={data} available_metrics={available_metrics} dark={dark}/>
          <Scroll><HTMLTable compact style={{ width: '100%' }}>
            <thead><tr><th>Evaluation</th>{metrics.map(m => <th key={m}>{metric_label(available_metrics, m)}</th>)}<th>Parameters</th><th><span className="qa-sr-only">Actions</span></th></tr></thead>
            <tbody>
              {evaluations.filter(e => front_ids.has(e.iteration)).map(e => <tr key={e.iteration}>
                <td className="qa-optim-num">{e.iteration}</td>
                {metrics.map(m => <td key={m} className="qa-optim-num">{metric_value(available_metrics, m, e.metrics[m])}</td>)}
                <td>{e.baseline ? 'The current values' : space.map(d => <Tag key={d.name} minimal round style={{ margin: 2 }}>{d.name}: <ParamValue value={e.params[d.name]} dimension={d}/></Tag>)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{e.baseline ? null : sdk ? <CopyMenu params={e.params} sdk what="these parameters"/> : <Button size="small" icon="play" text="Run…" onClick={() => tryParameters(e.params)}/>}</td>
              </tr>)}
            </tbody>
          </HTMLTable></Scroll>
        </section>}

        {curves.length > 0 && <section className="qa-optim-section" aria-labelledby="optim-curves" data-testid="optimization-curves">
          <header><h4 id="optim-curves"><Icon icon="curved-range-chart" className={Classes.TEXT_MUTED}/>Curves</h4></header>
          <p className={`qa-optim-how ${Classes.TEXT_MUTED}`}>Each was changed as a whole, by a few points on it. Where the good ones agree is what matters.</p>
          <Wide>{curves.map(d => <CurveResult key={d.name} dimension={d} evaluations={evaluations} summary={summary} importance={pareto ? undefined : importances[d.name]}/>)}</Wide>
        </section>}

        {!pareto && <section className="qa-optim-section" aria-labelledby="optim-convergence">
          <header><h4 id="optim-convergence"><Icon icon="timeline-line-chart" className={Classes.TEXT_MUTED}/>Progress of the search <Learn topic="convergence"/></h4></header>
          <p className={`qa-optim-how ${Classes.TEXT_MUTED}`}>
            Each dot is an evaluation, the line the best so far. A line that keeps {relative ? 'climbing' : 'dropping'} near the end means more
            evaluations would help; a flat line, that the search found what there is to find.
          </p>
          <ConvergencePlot evaluations={evaluations} space={space} summary={summary} dark={dark}/>
        </section>}

        {plain.length > 0 && <section className="qa-optim-section" aria-labelledby="optim-effects">
          <header>
            <h4 id="optim-effects"><Icon icon="layout-grid" className={Classes.TEXT_MUTED}/>What each parameter does{pareto && ` to ${metric_label(available_metrics, effect_target)}`}</h4>
            {pareto && <SegmentedControl size="small" aria-label="Metric" options={objective_metrics.map(m => ({ label: metric_label(available_metrics, m), value: m }))} value={effect_target} onValueChange={setEffectMetric}/>}
          </header>
          <p className={`qa-optim-how ${Classes.TEXT_MUTED}`}>
            Each dot is an evaluation, fainter ones came first.{!pareto && Object.keys(summary.effects).length > 0
              ? ' The line is what the search learned, with the other parameters at their best, and the band how unsure it is: a flat line is a parameter that matters little.'
              : " A clear slope or bump shows where the good values are; a flat cloud, a parameter that doesn't matter much."}
          </p>
          <Small>
            {plain.map(d => <ParameterEffect key={d.name} dimension={d} evaluations={evaluations} summary={summary} importance={pareto ? undefined : importances[d.name]} dark={dark} target={effect_target} available_metrics={available_metrics}/>)}
          </Small>
        </section>}

        {parallel.rows.length > 1 && <section className="qa-optim-section" aria-labelledby="optim-parallel" data-testid="optim-parallel">
          <header><h4 id="optim-parallel"><Icon icon="flows" className={Classes.TEXT_MUTED}/>Every evaluation at a glance <Learn topic="parallel"/></h4></header>
          <p className={`qa-optim-how ${Classes.TEXT_MUTED}`}>
            Each line is an evaluation, across {pareto ? 'its metrics' : 'its result, its metrics'} and the parameters{curves.length > 0 && ' (for curves, how far from the current one on average)'}. Follow the best-colored lines to see which values
            they share. Drag along an axis to keep a range.
          </p>
          <ParallelCoordinatesPlot
            columns={parallel.columns}
            rows={parallel.rows}
            colorBy={color_by ?? (pareto ? `metric:${objective_metrics[0]}` : 'objective')}
            onColorByChange={setColorBy}
            marks={marks}
            height={380}
            dark={dark}
          />
        </section>}

        <section className="qa-optim-section" aria-labelledby="optim-iterations">
          <header><h4 id="optim-iterations"><Icon icon="th-list" className={Classes.TEXT_MUTED}/>All evaluations</h4></header>
          <IterationsTable evaluations={evaluations} batches={batches} space={space} metrics={metrics} available_metrics={available_metrics} summary={summary} front_ids={front_ids}/>
        </section>
      </>}

  </Report>;
};

export default OptimizationReport;
