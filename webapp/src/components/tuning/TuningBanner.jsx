// On the views of a batch's results: says that the batch tried several parameters, and that Tuning analysis compares them.
// Without it, people look at the runs one by one and never open the analysis, nor the cards with sliders.
import { Button, Intent } from "@blueprintjs/core";

import { updateSelected, useSelected } from "../../hooks";
import { metric_info } from "../../utils";
import { best_of, tuning_kind } from "./analysis";
import { explorable } from "./explore";
import { metric_value, plural, value_text } from "./report";
import { Callout } from "../headings";

const no_metrics = [];
const goal_of = info => info?.smaller_is_better === true ? 'min' : info?.smaller_is_better === false ? 'max' : null;

const short_label = (available_metrics, key) => metric_info(available_metrics, key).short_label || metric_info(available_metrics, key).label || key;

// "Best for Noise: strength: 2, with 3.1 on average (the worst: 9.4). PSNR prefers others."
const Best = ({ analysis, metrics, available_metrics }) => {
  const best = best_of(analysis, metrics, key => goal_of(metric_info(available_metrics, key)));
  if (!best) return null;
  const { metric, set, value, worst, wins, tests, another } = best;
  const changed = analysis.parameters.filter(p => p.name in set.params);
  return <> Best for {short_label(available_metrics, metric)}: {set.is_default
    ? 'the defaults'
    : changed.map((p, i) => <span key={p.name}>{i > 0 && ', '}<code>{p.name.split('.').pop()}: {value_text(set.params[p.name], p)}</code></span>)}, with {metric_value(available_metrics, metric, value)}{tests > 1 && ' on average'} (the worst: {metric_value(available_metrics, metric, worst)}).{
    wins !== null && tests >= 3 && wins < tests / 2 && ` It's the best on only ${wins} of ${tests} tests.`}{
    another && ` ${short_label(available_metrics, another)} prefers others.`}</>;
};

// on_cards: the Visualizations are shown: they can show one card per test, with sliders for the parameters. From the
// other views, the button goes there
// metrics: the project's, the most important first
const TuningBanner = ({ batch, on_cards, metrics = no_metrics, available_metrics }) => {
  const kind = tuning_kind(batch);
  const { query } = useSelected();
  const by_parameters = query.by_parameters === '1';
  if (!kind) return null;
  const open = () => updateSelected({ selected_views: 'tuning-analysis' });
  // the Visualizations by parameters: from their cards of each run, the same view, else another one
  const sliders = () => on_cards
    ? updateSelected({ by_parameters: '1' }, { replace: true })
    : updateSelected({ selected_views: 'visualizations', by_parameters: '1' });
  return <Callout compact intent={Intent.PRIMARY} icon="predictive-analysis" data-testid="tuning-banner" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px' }}>
    <span style={{ flex: 1, minWidth: 240 }}>
      {kind.kind === 'automated'
        ? <>This batch is an <strong>automated tuning</strong>: {plural(kind.evaluations, 'evaluation')}. The runs below are those of its best parameters.</>
        : <>This batch tried <strong>{plural(kind.sets, 'parameter set')}</strong> of {kind.parameters.slice(0, 3).map((name, i) => <span key={name}>{i > 0 && ', '}<code>{name}</code></span>)}{kind.parameters.length > 3 && ` and ${kind.parameters.length - 3} more`}{kind.tests > 1 && <> on {plural(kind.tests, 'test')}</>}.<Best analysis={kind.analysis} metrics={metrics} available_metrics={available_metrics}/></>}
    </span>
    {!(on_cards && by_parameters) && explorable(batch) && <Button size="small" icon="settings" text="See each test with sliders" data-testid="by-parameters" onClick={sliders}/>}
    <Button size="small" intent={Intent.PRIMARY} endIcon="arrow-right" text={kind.kind === 'automated' ? 'See what it found' : kind.has_metrics ? 'See which is best' : 'Compare them'} onClick={open}/>
  </Callout>;
};

export default TuningBanner;
