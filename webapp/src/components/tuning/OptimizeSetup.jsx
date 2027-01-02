// Run tests / tuning's Search automatically: a guided form over the YAML that `qa optimize` reads, for people who aren't optimization
// experts. Each step says what it's for and starts with what most people need, and its letter turns into a green tick once it has
// what it needs, like the form's numbered steps. The YAML stays one click away, and is the source of truth: the form edits
// it in place (see optimize_config.js). The parameters' rows: SearchParameters.jsx.
import { useId, useMemo, useState } from "react";
import {
  Button, Classes, Collapse, FormGroup, HTMLSelect, Icon, InputGroup, Intent,
  Radio, RadioGroup, SegmentedControl, Switch, Tag,
} from "@blueprintjs/core";

import MonacoEditor from "../MonacoEditor";
import { useSiteConfig } from "../../hooks/server";
import { toaster } from "../../toaster";
import {
  template, parse, set, objectiveMetrics, objective_options, objective_goal, setObjectiveMetric, renameObjectiveMetric, metrics_to_choose, metric_direction,
  constraint_rows, setConstraint, renameConstraint, measured_now, check, planned_evaluations, from_batch, is_readable, known_parameters, suggested_parameters, continuation,
} from "./optimize_config";
import { read_space, recommended_evaluations, recommended_startup, space_knobs } from "./search_space";
import { Callout } from "../headings";
import { ParamsStatus } from "./ProjectParams";
import { SearchParameters } from "./SearchParameters";
import { Code, Hint, Message, NumberField, RowErrors, typed_value } from "./setup_fields";
import { g } from "./python_text";
import { array_text } from "./curve_plot";
import { is_object } from "../../utils/types";
import { plural } from "../../utils/plural";
import styles from "./OptimizeSetup.module.css";

const Step = ({ number, title, how, done, children }) => <section className={styles.step} data-testid={`optimize-step-${number}`} data-done={!!done}>
  <h3 className={styles.title}>
    <span className={styles.number} data-done={!!done} aria-hidden="true">{done ? <Icon icon="tick" size={12}/> : number}</span>
    {title}
    {done && <span className="qa-sr-only"> (done)</span>}
  </h3>
  {how && <p className={`${styles.how} ${Classes.TEXT_MUTED}`}>{how}</p>}
  <div className={styles.body}>{children}</div>
</section>;

const errors_at = (errors, path) => errors.filter(e => path.every((p, i) => e.path[i] === p)).map(e => e.message);
const errors_of = (errors, key) => errors.filter(e => e.path.length === 1 && e.path[0] === key).map(e => e.message);

const goal_options = [
  { value: 'max', label: 'Higher is better', icon: 'arrow-up' },
  { value: 'min', label: 'Lower is better', icon: 'arrow-down' },
  { value: 'target', label: 'Close to', icon: 'locate' },
];
const over_options = [
  { value: 'mean', label: 'on average' },
  { value: 'median', label: 'in the median run' },
  { value: 'worst', label: 'in the worst run' },
];
const limit_over_options = [
  { value: 'worst', label: 'in every run' },
  { value: 'mean', label: 'on average' },
  { value: 'median', label: 'in the median run' },
];

// Optuna is an optional package of `qa`. Only the search knows if it's installed where it runs: else it refuses to start, and says what to do
const needs_optuna = <>Optional: where the search runs, it needs <code>pip install "qaboard[optuna]"</code></>;
const sampler_options = [
  { value: 'auto', same: 'gp', label: 'Learn from each evaluation (recommended)', description: 'A model of the metrics (Gaussian processes) says which values to try next.' },
  { value: 'optuna', same: 'optuna-tpe', label: 'Optuna', description: <>A well-known library, with its usual sampler, TPE. {needs_optuna}.</> },
  { value: 'optuna-gp', label: 'Optuna: Gaussian processes', description: <>{needs_optuna} and <code>pip install torch</code>.</> },
  { value: 'optuna-cmaes', label: 'Optuna: CMA-ES', description: <>For many numbers and hundreds of evaluations. It leaves choices to chance, and has a single score. {needs_optuna}.</> },
  { value: 'random', label: 'Random search', description: "Doesn't learn: to compare with." },
];

const OTHER = '\u0000other';
// A metric the runs return: those we know of, or typed by its key
const AddMetric = ({ label, prompt, choices, taken, onAdd }) => {
  const [key, setKey] = useState(null);
  const add = () => key?.trim() && !taken.includes(key.trim()) && (onAdd(key.trim()), setKey(null));
  if (key !== null) return <div className={styles.add}>
    <InputGroup autoFocus aria-label="The metric's key" placeholder="The key your runs return, e.g. psnr" value={key} style={{ width: 260 }}
      onChange={e => setKey(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); if (e.key === 'Escape') setKey(null); }}/>
    <Button icon="add" text="Add" disabled={!key.trim() || taken.includes(key.trim())} onClick={add}/>
    <Button variant="minimal" text="Cancel" onClick={() => setKey(null)}/>
  </div>;
  return <div style={{ marginTop: 8 }}><HTMLSelect
    aria-label={label} value=""
    onChange={e => e.target.value === OTHER ? setKey('') : e.target.value && onAdd(e.target.value)}
    options={[{ value: '', label: prompt }, ...Object.entries(choices).filter(([k]) => !taken.includes(k)).map(([k, m]) => ({ value: k, label: m?.label ?? k })), { value: OTHER, label: 'Another metric…' }]}
  /></div>;
};
const metric_options = (choices, metric, taken) => [
  ...Object.entries(choices).filter(([key]) => key === metric || !taken.includes(key)).map(([key, m]) => ({ value: key, label: m?.label ?? key })),
  ...(choices[metric] !== undefined ? [] : [{ value: metric, label: metric }]),
];

const now_text = now => !now ? null : now.n === 1 || now.min === now.max ? `now ${g(now.mean)}` : `now ${g(now.min)} to ${g(now.max)}, ${g(Number(now.mean.toPrecision(3)))} on average`;

// What every evaluation gets: another version of a block, a debug output turned off...
const FixedValues = ({ preset_params, known, update, list_id }) => {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const add = () => {
    update(['preset_params', name.trim()], typed_value(text));
    setName('');
    setText('');
  };
  return <FormGroup label="Fixed values" helperText="Given to all the evaluations, the first one too.">
    <div className={styles.suggestions}>
      {Object.entries(preset_params).map(([key, v]) => <Tag key={key} minimal onRemove={() => update(['preset_params', key], undefined)}>{key} = {Array.isArray(v) ? array_text(v) : is_object(v) ? JSON.stringify(v) : String(v)}</Tag>)}
      <InputGroup size="small" aria-label="Parameter to fix" placeholder="parameter" value={name} list={list_id} onChange={e => setName(e.target.value)} style={{ width: 180 }}/>
      =
      <InputGroup size="small" aria-label="Its value" placeholder="value" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && name.trim() && text.trim()) add(); }} style={{ width: 120 }}/>
      <Button size="small" text="Fix" disabled={!name.trim() || !text.trim()} onClick={add}/>
    </div>
    {known.length > 0 && <datalist id={list_id}>{known.map(n => <option key={n} value={n}>{n}</option>)}</datalist>}
  </FormGroup>;
};


/** described: the parameters the project describes, undefined when we don't know (yet). project_params: useProjectParams(), to say where that stands */
export const OptimizeSetup = ({ value, onChange, metrics, tests = 0, commit, experiment_name, mode = 'guided', onModeChange, support_url, described, project_params }) => {
  const id = useId();
  const { docs_root } = useSiteConfig();
  const [advanced, setAdvanced] = useState(false);
  const { config, errors: parse_errors, decimals } = useMemo(() => parse(value), [value]);
  // while the project is read, what it described before
  const catalog = described ?? (project_params?.catalog.available && project_params.catalog.params.size ? project_params.catalog : undefined);
  const errors = useMemo(() => config ? check(config, { metrics, docs_root, catalog, decimals }) : [], [config, metrics, docs_root, catalog, decimals]);
  const rows = useMemo(() => read_space(config, { catalog, decimals }), [config, catalog, decimals]);
  const known = useMemo(() => [...new Set([...(catalog?.params.keys() ?? []), ...known_parameters(commit)])], [catalog, commit]);
  const suggested = useMemo(() => suggested_parameters(commit), [commit]);
  const previous = useMemo(() => Object.values(commit?.batches ?? {}).filter(b => is_readable(b.data?.optimization_config?.config)), [commit]);
  const default_value = useMemo(() => template(metrics, docs_root), [metrics, docs_root]);
  const choices = useMemo(() => metrics_to_choose(metrics, commit), [metrics, commit]);
  const measured = useMemo(() => measured_now(commit), [commit]);

  const update = (path, new_value) => onChange(set(value, path, new_value));
  const objective_names = objectiveMetrics(config);
  const limits = constraint_rows(config);
  const label_of = metric => choices[metric]?.label ?? metric;
  const declared_goal = metric => objective_goal({}, metric, metrics).goal;
  const knobs = space_knobs(rows);
  const recommended = knobs.length ? recommended_evaluations(knobs, config.noisy === true) : null;
  const evaluations = planned_evaluations(config, { catalog, decimals });
  const chosen = config?.evaluations;
  const parallel = Number.isInteger(config?.parallel_sampling) ? config.parallel_sampling : 1;
  // `true`: when the model expects to win nothing more. Else after as many evaluations without a better result: the YAML's, not suggested, it stops
  // too early more often (tests/scripts/bench_tuning.py)
  const early = is_object(config?.early_stopping) ? config.early_stopping.patience : config?.early_stopping;
  const stops_early = early !== undefined && early !== null && early !== false;
  const pareto = config?.pareto === true;
  const baseline = config?.baseline !== false;
  const solver = is_object(config?.solver) ? config.solver : {};
  const sampler = sampler_options.find(o => o.same && o.same === solver.sampler)?.value ?? solver.sampler ?? 'auto';
  const continuing = continuation(commit, experiment_name, config, evaluations);
  const more = continuing ? continuing.done + Math.max(10, Math.round(continuing.done / 2)) : 0;

  // the YAML is all there is to lose, and Undo puts it back
  const startOver = () => {
    onChange(default_value);
    toaster.show({
      message: 'Started over with an empty configuration',
      icon: 'reset', timeout: 10 * 1000,
      action: { text: 'Undo', icon: 'undo', onClick: () => onChange(value) },
    }, 'tuning-start-over');
  };

  const header = <div className={styles.line} style={{ marginBottom: 14 }}>
    <SegmentedControl
      aria-label="How to edit the configuration"
      options={[{ label: 'Guided', value: 'guided' }, { label: 'YAML', value: 'yaml' }]}
      value={mode}
      onValueChange={onModeChange}
    />
    {previous.length > 0 && <HTMLSelect
      aria-label="Start from a previous automated tuning"
      value=""
      onChange={e => {
        const text = from_batch(previous.find(b => b.label === e.target.value));
        if (text) onChange(text);
      }}
      options={[{ value: '', label: 'Start from a previous tuning…' }, ...previous.map(b => ({ value: b.label, label: b.label }))]}
    />}
    <Button variant="minimal" icon="reset" disabled={value === default_value} onClick={startOver}>Start over</Button>
  </div>;

  if (mode === 'yaml' || parse_errors.length > 0 || !is_object(config)) return <div data-testid="optimize-setup">
    {header}
    {mode !== 'yaml' && <Callout intent={Intent.WARNING} icon="code" style={{ marginBottom: 10 }}>The guided form needs valid YAML: fix it below, or start over.</Callout>}
    <MonacoEditor height={360} language="yaml" options={{ selectOnLineNumbers: true, minimap: { enabled: false } }} name="editor-tuning-auto" onChange={onChange} value={value || ''}/>
    {(parse_errors.length > 0 || errors.length > 0) && <Callout intent={Intent.DANGER} icon="error" title="To fix before starting" style={{ marginTop: 10 }} data-testid="optimize-errors">
      <ul className={Classes.LIST}>{[...parse_errors, ...errors.map(e => e.message)].map(m => <li key={m}><Message text={m}/></li>)}</ul>
    </Callout>}
  </div>;

  const clean = (...keys) => keys.every(key => errors_at(errors, [key]).length === 0);
  // each step's tick
  const done = {
    parameters: rows.some(r => !r.left_out) && clean('search_space'),
    objective: objective_names.length > 0 && clean('objective', 'pareto', 'constraints'),
    budget: (evaluations !== null || rows.length > 0) && clean('evaluations', 'early_stopping', 'parallel_sampling') && !continuing?.error,
  };
  const to_run = evaluations !== null ? Math.max(0, evaluations - (continuing?.done ?? 0)) : null;
  // (the settings no step has a place for: a typo in the YAML, a format that changed)
  const placed = ['noisy', 'search_space', 'objective', 'constraints', 'pareto', 'evaluations', 'early_stopping', 'parallel_sampling', 'solver', 'preset_params'];
  const elsewhere = errors.filter(e => !placed.includes(e.path[0])).map(e => e.message);
  const names = new Set(rows.map(r => r.name));
  // the project says more of its parameters than its past runs do
  const suggestions = catalog?.params.size ? [] : suggested.filter(p => !names.has(p.name));
  const describes_nothing = described && !described.params.size && !described.errors.length;

  return <div data-testid="optimize-setup">
    {header}
    <div className={styles.layout}>
      {continuing && <Callout icon="history" intent={continuing.error ? Intent.WARNING : Intent.PRIMARY} style={{ marginBottom: 16 }} data-testid="optimize-continuing">
        {continuing.previous ? <Message text={continuing.error}/> : <>
          <strong>{continuing.batch.label}</strong> is an automated tuning of this commit: starting with this batch label <strong>continues it</strong>,
          from its {plural(continuing.done, 'evaluation')}.{' '}
          {continuing.error
            ? <>Set more than {continuing.done} evaluations to search further <Button size="small" variant="minimal" intent={Intent.PRIMARY} text={`Use ${more}`} onClick={() => update(['evaluations'], more)}/>, or use another label to start over.</>
            : to_run !== null && <>It runs {plural(to_run, 'more evaluation')}. To start over instead, use another label.</>}
        </>}
      </Callout>}
      {elsewhere.length > 0 && <Callout icon="error" intent={Intent.DANGER} style={{ marginBottom: 16 }}>
        {elsewhere.map(m => <div key={m}><Message text={m}/></div>)}
        <Button size="small" variant="minimal" text="Open the YAML" onClick={() => onModeChange('yaml')}/>
      </Callout>}

      <Step number="a" title="Parameters to tune" done={done.parameters} how="What the search may change, and how far. 2 to 6 parameters work best.">
        {project_params && <ParamsStatus {...project_params}/>}
        {project_params && !catalog && tests === 0 && !rows.length && <Hint>Choose the tests in step 1 first: if the project describes its parameters, you then pick them from a list.</Hint>}
        <SearchParameters rows={rows} value={value} onChange={onChange} catalog={catalog} known={known} suggestions={suggestions} known_id={`${id}-known`}/>
        {describes_nothing && <Hint>
          With a <Code>params(context)</Code> function, your project can list its parameters here with their ranges and current values.{' '}
          <a href={`${docs_root}docs/tuning-from-the-webapp`} target="_blank" rel="noopener noreferrer">How</a>
        </Hint>}
        <RowErrors messages={rows.length > 0 ? errors_of(errors, 'search_space') : []}/>
      </Step>

      <Step number="b" title="What “better” means" done={done.objective} how="Each evaluation is scored by how much it improves these metrics, compared with the current values.">
        {Object.keys(choices).length === 0 && <Callout icon="timeline-line-chart" intent={Intent.WARNING} style={{ marginBottom: 10 }} data-testid="optimize-no-metrics">
          <strong>This commit's runs return no metrics yet.</strong> The search needs one, computed by each run: have your code's <Code>run()</Code> or{' '}
          <Code>postprocess()</Code> return it, like <Code>{'{"sharpness": 0.4}'}</Code>.{' '}
          <a href={`${docs_root}docs/computing-quantitative-metrics`} target="_blank" rel="noopener noreferrer">Computing metrics</a>
          <div className={Classes.TEXT_MUTED} style={{ marginTop: 4 }}>
            Can't change the code now? Use <strong>Choose the values</strong>, then score the runs with a script: <strong>Tuning analysis</strong> gives you one to start from.
          </div>
        </Callout>}
        {objective_names.map(metric => {
          const options = objective_options(config, metric);
          const { goal, from } = objective_goal(config, metric, metrics);
          const label = label_of(metric);
          const declared = declared_goal(metric);
          const weight = options.weight ?? 1;
          const change = changes => onChange(setObjectiveMetric(value, metric, { ...options, ...(goal ? { goal } : {}), ...changes }));
          return <div className={styles.row} key={metric} data-testid={`objective-${metric}`}>
            <div className={styles.line}>
              <HTMLSelect aria-label="Metric" value={metric} options={metric_options(choices, metric, objective_names)}
                onChange={e => onChange(renameObjectiveMetric(value, metric, e.target.value, declared_goal(e.target.value)))}/>
              <SegmentedControl
                size="small" aria-label={`Which way is better for ${label}`} options={goal_options} value={goal ?? ''} intent={goal ? Intent.NONE : Intent.DANGER}
                onValueChange={to => change({ goal: to, target: to === 'target' ? options.target ?? Number((measured[metric]?.mean ?? 0).toPrecision(3)) : undefined })}
              />
              {goal === 'target' && <NumberField aria-label={`Target of ${label}`} value={options.target} onChange={target => change({ target })} width={90}/>}
              <HTMLSelect minimal aria-label={`How the runs make one ${label}`} value={options.over ?? 'mean'} options={over_options} onChange={e => change({ over: e.target.value })}/>
              {/* one metric: its weight changes nothing */}
              {!pareto && (objective_names.length > 1 || weight !== 1) && <>
                <span className={Classes.TEXT_MUTED}>weight</span>
                <NumberField aria-label={`Weight of ${metric}`} value={weight} onChange={w => change({ weight: w })} width={60}/>
              </>}
              <span className={styles.end}><Button variant="minimal" icon="trash" aria-label={`Remove ${metric}`} disabled={objective_names.length === 1} onClick={() => update(['objective', metric], undefined)}/></span>
            </div>
            {measured[metric] && <div className={`${styles.about} ${styles.numbers} ${Classes.TEXT_MUTED}`} style={{ marginTop: 4 }}>{now_text(measured[metric])}, in this commit's default batch</div>}
            {from === 'config' && declared && goal !== 'target' && declared !== goal && <Hint>Your project says {declared === 'max' ? 'higher' : 'lower'} is better for {label}: this search does the opposite.</Hint>}
            <RowErrors messages={errors_at(errors, ['objective', metric])}/>
          </div>;
        })}
        <RowErrors messages={objective_names.length > 0 ? errors_of(errors, 'objective') : []}/>
        <AddMetric label="Add a metric" prompt={objective_names.length ? '+ Add a metric' : '+ Choose a metric'} choices={choices} taken={objective_names} onAdd={key => onChange(setObjectiveMetric(value, key, { goal: declared_goal(key) ?? undefined }))}/>
        {objective_names.length > 1 && <RadioGroup selectedValue={pareto ? 'pareto' : 'weights'} onChange={e => update(['pareto'], e.currentTarget.value === 'pareto' ? true : undefined)} style={{ marginTop: 12 }}>
          <Radio value="weights" labelElement={<span><strong>One score</strong> <span className={Classes.TEXT_MUTED}>— improving one by 5% makes up for another 5% worse. With a weight of 2, a metric counts twice.</span></span>}/>
          <Radio value="pareto" disabled={objective_names.length > 3 && !pareto} labelElement={<span><strong>The best trade-offs</strong> <span className={Classes.TEXT_MUTED}>— you choose among them at the end, without weights (2 or 3 metrics).</span></span>}/>
        </RadioGroup>}
        <RowErrors messages={errors_at(errors, ['pareto'])}/>

        <Switch style={{ margin: '12px 0 0' }} checked={config.noisy === true} onChange={e => update(['noisy'], e.target.checked || undefined)}
          labelElement={<span>My metrics are noisy <span className={Classes.TEXT_MUTED}>— running the same values twice doesn't give the same. The search then runs the best ones again, not to pick a lucky one.</span></span>}/>
        <RowErrors messages={errors_at(errors, ['noisy'])}/>

        <h4 className={styles.subtitle}>Limits</h4>
        <p className={Classes.TEXT_MUTED} style={{ fontSize: 13, margin: 0 }}>What must stay true whatever it improves. Values that break a limit are never the best.</p>
        {limits.map(limit => {
          const { metric, side, over, both } = limit;
          const label = label_of(metric);
          const now = measured[metric];
          const measure = now && { worst: side === 'max' ? now.max : now.min, mean: now.mean }[over];
          const broken = measure !== undefined && Number.isFinite(limit.limit) && (side === 'max' ? measure > limit.limit : measure < limit.limit);
          const change = changes => onChange(setConstraint(value, metric, { ...limit, ...changes }));
          return <div className={styles.row} key={metric} data-testid={`limit-${metric}`}>
            <div className={styles.line}>
              <span className={Classes.TEXT_MUTED}>Keep</span>
              <HTMLSelect aria-label="Metric to limit" value={metric} options={metric_options(choices, metric, limits.map(l => l.metric))} onChange={e => onChange(renameConstraint(value, metric, e.target.value, limit))}/>
              {both
                ? <span>between {String(limit.min)} and {String(limit.limit)}</span>
                : <>
                    <HTMLSelect aria-label={`Limit ${label} from`} value={side} options={[{ value: 'max', label: 'under' }, { value: 'min', label: 'over' }]} onChange={e => change({ side: e.target.value })}/>
                    <NumberField aria-label={`Limit of ${label}`} value={limit.limit ?? undefined} placeholder={now ? g(side === 'max' ? now.max : now.min) : 'number'} onChange={n => change({ limit: n })} width={90}/>
                    <HTMLSelect aria-label={`Where ${label} is limited`} value={over} options={limit_over_options} onChange={e => change({ over: e.target.value })}/>
                  </>}
              <span className={`${styles.about} ${styles.numbers} ${Classes.TEXT_MUTED}`}>{now_text(now)}</span>
              <span className={styles.end}><Button variant="minimal" icon="trash" aria-label={`Remove the limit of ${metric}`} onClick={() => update(['constraints', metric], undefined)}/></span>
            </div>
            {broken && <Hint icon="warning-sign">The current values already break it: the search first looks for values that don't.</Hint>}
            <RowErrors messages={errors_at(errors, ['constraints', metric])}/>
          </div>;
        })}
        <RowErrors messages={errors_of(errors, 'constraints')}/>
        <AddMetric label="Add a limit" prompt="+ Add a limit" choices={choices} taken={limits.map(l => l.metric)} onAdd={metric => {
          const now = measured[metric];
          const side = metric_direction(metric, metrics) === 'higher' ? 'min' : 'max';
          onChange(setConstraint(value, metric, { side, limit: now ? Number(now[side].toPrecision(4)) : undefined }));
        }}/>
      </Step>

      <Step number="c" title="Budget" done={done.budget} how={<>An evaluation runs the tests of step 1 once.{baseline && ' The first one runs them as they are, to compare with.'}</>}>
        <FormGroup inline label="Evaluations" labelFor={`${id}-evaluations`} style={{ marginBottom: 6 }}>
          <div className={styles.line}>
            <NumberField id={`${id}-evaluations`} value={chosen ?? undefined} integer placeholder={recommended ? String(recommended) : 'auto'} onChange={n => update(['evaluations'], n)} onClear={() => update(['evaluations'], undefined)} width={80}/>
            {recommended && <span className={Classes.TEXT_MUTED}>
              {recommended} recommended for {plural(rows.reduce((n, r) => n + (r.pattern ? r.parameters?.length ?? 0 : r.knobs.length ? 1 : 0), 0), 'parameter')}{rows.some(r => r.type === 'Curve') && ` (curves count as their points: ${knobs.length} in all)`}
              {chosen !== undefined && chosen !== recommended && <Button size="small" variant="minimal" intent={Intent.PRIMARY} text={`Use ${recommended}`} onClick={() => update(['evaluations'], undefined)}/>}
            </span>}
          </div>
        </FormGroup>
        <RowErrors messages={errors_at(errors, ['evaluations'])}/>
        {to_run !== null && to_run > 0 && <div className={Classes.TEXT_MUTED} data-testid="optimize-runs" style={{ margin: '2px 0 10px' }}>
          {tests > 0
            ? <>{stops_early ? 'At most' : 'That is'} <strong className={styles.numbers}>{plural(to_run * tests, 'run')}</strong>: {plural(to_run, continuing ? 'more evaluation' : 'evaluation')} × {plural(tests, 'test')}{parallel > 1 && `, ${parallel} evaluations at a time`}.</>
            : <>Choose the tests in step 1 to count the runs.</>}
        </div>}
        <FormGroup inline label={<span style={{ whiteSpace: 'nowrap' }}>At the same time</span>} labelFor={`${id}-parallel`} helperText="Several evaluations at once finish sooner; the search learns a bit less from each." style={{ marginBottom: 0 }}>
          <NumberField id={`${id}-parallel`} integer value={parallel} onChange={n => n >= 1 && update(['parallel_sampling'], n === 1 ? undefined : n)} width={60}/>
        </FormGroup>
        <RowErrors messages={[...errors_at(errors, ['parallel_sampling']), ...errors_at(errors, ['early_stopping'])]}/>
      </Step>

      <Button variant="minimal" icon={advanced ? 'chevron-down' : 'chevron-right'} aria-expanded={advanced} onClick={() => setAdvanced(!advanced)} data-testid="optimize-advanced">Advanced settings</Button>
      <Collapse isOpen={advanced}>
        <div className={styles.advanced}>
          <FixedValues preset_params={is_object(config.preset_params) ? config.preset_params : {}} known={known.filter(n => !names.has(n))} update={update} list_id={`${id}-fixed`}/>
          <div style={{ marginBottom: 14 }}>
            <Switch label="Stop early when it stops improving" checked={stops_early} style={{ margin: 0 }} onChange={e => update(['early_stopping'], e.target.checked || undefined)}/>
            {stops_early && early !== true
              ? <div className={styles.line}>
                  <span className={Classes.TEXT_MUTED}>after</span>
                  <NumberField aria-label="Patience" value={early} integer onChange={n => update(['early_stopping'], { patience: n })} width={60}/>
                  <span className={Classes.TEXT_MUTED}>evaluations without a better result</span>
                  <Button size="small" variant="minimal" intent={Intent.PRIMARY} text="Let the search decide" title="It stops too early less often than after a fixed number of evaluations" onClick={() => update(['early_stopping'], true)}/>
                </div>
              : <div className={Classes.TEXT_MUTED} style={{ fontSize: 12 }}>Ends the search once more evaluations are unlikely to find much better.</div>}
          </div>
          <FormGroup label="How the search picks values" labelFor={`${id}-sampler`} helperText={sampler_options.find(o => o.value === sampler)?.description}>
            <HTMLSelect id={`${id}-sampler`} value={sampler} options={sampler_options.map(({ value: v, label }) => ({ value: v, label }))} onChange={e => update(['solver', 'sampler'], e.target.value === 'auto' ? undefined : e.target.value)}/>
          </FormGroup>
          <FormGroup inline label="Evaluations that explore first" labelFor={`${id}-startup`} helperText="Spread over the ranges, before the search aims.">
            <NumberField id={`${id}-startup`} value={solver.n_startup_trials} integer placeholder={String(recommended_startup(knobs))} onChange={n => update(['solver', 'n_startup_trials'], n)} onClear={() => update(['solver', 'n_startup_trials'], undefined)} width={60}/>
          </FormGroup>
          <FormGroup inline label="Random seed" labelFor={`${id}-seed`} helperText="The same seed and settings try the same values.">
            <NumberField id={`${id}-seed`} value={solver.seed} integer placeholder="101" onChange={n => update(['solver', 'seed'], n)} onClear={() => update(['solver', 'seed'], undefined)} width={80}/>
          </FormGroup>
          <Switch label="Start by running the current values, to compare with them" checked={baseline} onChange={e => update(['baseline'], e.target.checked ? undefined : false)}/>
          <Switch label="Keep the runs of every best evaluation, not only of the latest" checked={!!config.keep_all_best_iters} onChange={e => update(['keep_all_best_iters'], e.target.checked || undefined)}/>
          <RowErrors messages={[...errors_at(errors, ['solver']), ...errors_at(errors, ['preset_params'])]}/>
        </div>
      </Collapse>
      {!advanced && <RowErrors messages={[...errors_at(errors, ['solver']), ...errors_at(errors, ['preset_params'])]}/>}
      <p className={Classes.TEXT_MUTED} style={{ fontSize: 12, margin: '14px 0 0' }} data-testid="optimize-after">
        Results show in <strong>Tuning analysis</strong> as each evaluation ends. If the search stops, start it again with the same label: it resumes.
        {support_url && <> Questions, ideas? Send <a href={support_url}>feedback</a>.</>}
      </p>
    </div>
  </div>;
};

export default OptimizeSetup;
