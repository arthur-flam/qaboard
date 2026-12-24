// What to think of the results, at the top of a commit's page: a sentence or two, and the runs to open first. The server
// writes it (backend/points_of_view.py): from rules, or with a model when an admin set one. The page never waits for it: it
// shows when it's there, or never.
//
// What it says is made from runs' names, and maybe by a model that read their logs: it's rendered as text, always.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Icon, Intent, Spinner, SpinnerSize, Tag, Tooltip } from "@blueprintjs/core";

import { askPointOfView, pointOfViewQuery } from "../api/queries";
import { errorMessage } from "../api/http";
import { goToRun, run_element } from "../currentRun";
import { updateSelected } from "../selection";
import styles from "./PointOfView.module.css";

// The kinds of the page's sections, for their colors (App.css --qa-kind-*). Never a tick: it isn't a verdict
const tones = {
  look: { icon: 'eye-open', color: 'var(--qa-kind-regressed)' },
  mixed: { icon: 'comparison', color: 'var(--qa-kind-missed)' },
  fine: { icon: 'lightbulb', color: 'var(--qa-kind-improved)' },
  wait: { icon: 'time', color: 'var(--qa-kind-pending)' },
  unknown: { icon: 'help', color: 'var(--qa-kind-unmatched)' },
};

// To the run's card, tile or row when the page has it, else to its card in Visualizations
const open_run = run => {
  goToRun(run);
  const element = run_element(run);
  if (element) element.scrollIntoView?.({ block: 'center' });
  else updateSelected({ selected_views: 'visualizations', current_run: run });
};

const RunButton = ({ run }) => <Button
  size="small"
  variant="outlined"
  className={styles.run}
  title={run.what}
  onClick={() => open_run(run.run_id)}
>{run.name}</Button>;

const Findings = ({ findings }) => <ul className={styles.findings}>
  {findings.map(({ text, runs }) => <li key={text}>
    {text}
    {runs.length > 0 && <span className={styles.runs}> {runs.map(run => <RunButton key={run.run_id} run={run}/>)}</span>}
  </li>)}
</ul>;

const Closer = ({ closer }) => {
  if (closer.status === 'running') return <div className={styles.closer} role="status">
    <div className={styles.row}><Spinner size={SpinnerSize.SMALL}/> {closer.steps.at(-1) ?? 'Starting'}…</div>
    {closer.steps.length > 1 && <ol className={styles.steps}>{closer.steps.slice(0, -1).map((step, i) => <li key={i}>{step}</li>)}</ol>}
  </div>;
  if (closer.status === 'failed') return <p className={styles.closer}>The deeper analysis didn't work out. The numbers above still hold.</p>;
  if (closer.status === 'private') return <p className={styles.closer}>Someone asked for a deeper analysis, which read files you can't open.</p>;
  if (closer.status !== 'done') return null;
  return <div className={styles.closer} data-testid="point-of-view-closer">
    <strong>Looking closer</strong>
    {closer.summary && <p>{closer.summary}</p>}
    {closer.findings.length > 0 && <ul className={styles.findings}>
      {closer.findings.map(({ text, run_id, name, seen }) => <li key={`${run_id}${text}`}>
        {text} <RunButton run={{ run_id, name }}/> <Tag minimal round>{seen ? 'seen in its files' : 'from the numbers'}</Tag>
      </li>)}
    </ul>}
    <p className={styles.note}>
      By {closer.model}, which opened {closer.steps.length} thing{closer.steps.length === 1 ? '' : 's'}. Its numbers were checked, what it says it saw can't be: open the runs.
      {closer.left_out > 0 && ` ${closer.left_out} thing${closer.left_out === 1 ? '' : 's'} it said didn't pass the check, and ${closer.left_out === 1 ? 'is' : 'are'} left out.`}
    </p>
  </div>;
};

export const PointOfView = ({ comparison }) => {
  const { new_commit, ref_commit, new_batch, selected, selected_batch_new, selected_batch_ref } = comparison;
  const { new_project, ref_project, filter_batch_new } = selected;
  const query_client = useQueryClient();
  const [details, setDetails] = useState(false);
  // the server compares results of one project
  const enabled = !!new_commit?.id && !!ref_commit?.id && new_project === ref_project && Object.keys(new_batch?.outputs ?? {}).length > 0;
  const progress = enabled ? Object.values(new_batch.outputs).filter(o => o.is_pending).length : 0;
  const params = { project: new_project, commit: new_commit?.id, batch: selected_batch_new, reference: ref_commit?.id, reference_batch: selected_batch_ref, progress };
  const query = pointOfViewQuery(params);
  const { data } = useQuery({ ...query, enabled });
  const ask = useMutation({
    mutationFn: kind => askPointOfView(params, kind),
    onSuccess: answer => query_client.setQueryData(query.queryKey, answer),
  });

  // The first who opens these results has the sentence written, once: then it's stored
  const { mutate, isIdle } = ask;
  const can_ask = enabled && data?.can_ask;
  useEffect(() => { if (can_ask && isIdle) mutate('glance'); }, [can_ask, isIdle, mutate]);

  if (!enabled || !data) return null;
  const { icon, color } = tones[data.tone] ?? tones.unknown;
  const by_model = data.source === 'model';
  const closer_error = ask.isError && ask.variables === 'closer';
  return <section className={styles.view} aria-label="At a glance" data-testid="point-of-view" data-source={data.source} style={{ '--tone': color }}>
    <Icon icon={icon} size={18} className={styles.icon}/>
    <div className={styles.body}>
      <p className={styles.text}>{data.text}</p>
      <div className={styles.row}>
        {data.start.length > 0 && <>Start with {data.start.map(run => <RunButton key={run.run_id} run={run}/>)}</>}
        {data.findings.length > 0 && <Button size="small" variant="minimal" icon={details ? 'chevron-up' : 'chevron-down'} aria-expanded={details} onClick={() => setDetails(!details)}>
          {details ? 'Less' : 'Details'}
        </Button>}
        {data.closer?.can_ask && <Button size="small" variant="minimal" icon="search-template" loading={ask.isPending && ask.variables === 'closer'} onClick={() => mutate('closer')}>
          {data.closer.status === 'failed' ? 'Try to look closer again' : 'Look closer'}
        </Button>}
        <Tooltip className={styles.label} content={by_model
          ? `Written by ${data.model} from this comparison's numbers, which were checked. It can still be wrong. It isn't the quality gate's verdict.`
          : "Written by rules, from this comparison's numbers. It isn't the quality gate's verdict."}>
          <Tag minimal round icon={by_model ? 'clean' : undefined}>{data.asking ? 'Automatic, a model is reading…' : by_model ? 'Automatic, by a model' : 'Automatic'}</Tag>
        </Tooltip>
      </div>
      {filter_batch_new && <p className={styles.note}>About all the runs, not only those your filter shows.</p>}
      {details && <Findings findings={data.findings}/>}
      {closer_error && <Tag minimal intent={Intent.WARNING}>{errorMessage(ask.error)}</Tag>}
      {data.closer && <Closer closer={data.closer}/>}
    </div>
  </section>;
};
