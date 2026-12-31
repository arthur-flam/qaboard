// What there is, in a sentence of numbers that lead somewhere: how many annotations, how much of the project has some, and the next input to annotate
import { useState } from "react";
import { Button, Classes, Icon, Intent, Tooltip } from "@blueprintjs/core";

import { errorMessage } from "../../api/http";
import { requestLogin } from "../../components/authentication/login";
import { Link, history } from "../../routing/router";
import { toaster } from "../../toaster";
import { plural_number } from "../../utils/plural";
import { input_address } from "../address";
import { fetchNextToAnnotate, inputs_filters_from_query, inputs_path } from "../api";
import { useSharedPaths } from "../../hooks/server";
import { annotations_icon } from "../icons";
import { Activity } from "./Activity";
import { draw_into } from "./useSetActions";
import styles from "./page.module.css";

// How many of the project's inputs have annotations, in the set filtered by. The Inputs page filters by one set: with several, the numbers aren't links
const Coverage = ({ project, summary, set, linked }) => {
  const shared_paths = useSharedPaths();
  const [finding, setFinding] = useState(false);
  const { annotated, project_inputs } = summary;
  if (!project_inputs) return null;
  const left = project_inputs - annotated;
  const filters = { annotation_set: set ? String(set.public_id ?? set.id) : undefined };
  const share = 100 * annotated / project_inputs;
  const annotate_next = async () => {
    setFinding(true);
    try {
      const query = { ...filters, without_annotations: '1' };
      const input = await fetchNextToAnnotate(project, inputs_filters_from_query(query, { shared_paths }));
      if (!input) return toaster.show({ message: 'Every input has annotations now.', icon: 'tick', intent: Intent.SUCCESS });
      if (set?.can_edit && !set.archived) draw_into(project, set);
      history.push(inputs_path(project, { ...query, ...input_address(input) }));
    } catch (error) {
      toaster.show({ message: `Could not find the next input: ${errorMessage(error)}`, icon: 'error', intent: Intent.DANGER });
    } finally {
      setFinding(false);
    }
  };
  const words = <><strong>{annotated.toLocaleString('en')}</strong> of {plural_number(project_inputs, 'input')} annotated</>;
  const left_words = `${left.toLocaleString('en')} without any`;
  return <div className={styles.coverage}>
    <span className={styles.coverage_words}>
      {linked ? <Link to={inputs_path(project, { ...filters, has_annotations: filters.annotation_set ? undefined : '1' })} title={`The inputs with annotations${set ? ` in ${set.name}` : ''}`}>{words}</Link> : <span>{words}</span>}
      {left > 0 && (linked ? <Link to={inputs_path(project, { ...filters, without_annotations: '1' })} title={`The inputs without annotations${set ? ` in ${set.name}` : ''}`}>{left_words}</Link> : <span>{left_words}</span>)}
    </span>
    <span className={styles.meter} role="img" aria-label={`${Math.round(share)}% of the inputs are annotated`} title={`${Math.round(share)}%`}><span style={{ width: `${share}%` }}/></span>
    {left > 0 && linked && <Button size="small" variant="minimal" intent={Intent.PRIMARY} icon="draw" text="Annotate the next one" loading={finding} onClick={annotate_next} title={`Opens an input without annotations${set ? ` in ${set.name}` : ''}`}/>}
    {left === 0 && <span className={Classes.TEXT_MUTED}><Icon icon="tick" size={12}/> all of them</span>}
  </div>;
};

export const Header = ({ project, summary, filtered, set, actions, onWeek, week, onImport, linked }) => <header className={styles.header}>
  <div className={styles.title}>
    <h1 className={Classes.HEADING}><Icon icon={annotations_icon} size={20}/>Annotations</h1>
    <span style={{ flex: 1 }}/>
    {actions.create && <Button icon="import" text="Import…" onClick={onImport}/>}
    {actions.create && <Button icon="folder-new" text="New set…" onClick={actions.create} title="Annotations are in sets, like labels/road-users: whose they are, who sees them"/>}
    {actions.signed_out && <Tooltip content="To mark regions, and make sets"><Button icon="log-in" text="Sign in to annotate" onClick={requestLogin}/></Tooltip>}
  </div>
  {!summary ? <p className={Classes.SKELETON} style={{ width: 600, maxWidth: '100%', height: 52, margin: 0 }}>Counting the annotations of the project</p> : <div className={styles.numbers}>
    <div className={styles.said}>
      <p className={styles.sentence} aria-live="polite">
        {summary.total === 0 ? <strong>No annotation{filtered && ' matches'}</strong> : <>
          <strong>{plural_number(summary.total, 'annotation')}</strong>{filtered && (summary.total === 1 ? ' matches,' : ' match,')} on {plural_number(summary.inputs, 'input')}
        </>}
        {summary.people.length > 0 && <>, by {summary.people.length === 1 ? summary.people[0].user?.full_name || summary.people[0].user?.user_name || 'someone who left' : `${summary.people.length} people`}</>}
        {!filtered && <span className={Classes.TEXT_MUTED}>: what people and tools marked in {project}, and why.</span>}
      </p>
      <Coverage project={project} summary={summary} set={set} linked={linked}/>
    </div>
    <Activity weeks={summary.weeks} last_at={summary.last_at} chosen={week} onChoose={onWeek}/>
  </div>}
</header>;
