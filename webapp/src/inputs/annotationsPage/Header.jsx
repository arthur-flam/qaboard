// What there is, in a sentence of numbers that lead somewhere: how many annotations, how much of the project has some, and the next input to annotate
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Classes, Icon, Intent, Tooltip } from "@blueprintjs/core";

import { errorMessage } from "../../api/http";
import { requestLogin } from "../../components/authentication/login";
import { Link, history } from "../../routing/router";
import { toaster } from "../../toaster";
import { plural_number } from "../../utils/plural";
import { input_address } from "../address";
import { useSharedPaths, useUser } from "../../hooks/server";
import { annotated_from, useAnnotatedFrom } from "../annotatedFrom";
import { collection_path_with, fetchNextInCollection, fetchNextToAnnotate, foldersQuery, inputs_filters_from_query, inputs_path, kinds_words } from "../api";
import { annotations_icon } from "../icons";
import { Activity } from "./Activity";
import { count_filters, ref_of } from "./browse";
import { draw_into } from "./useSetActions";
import styles from "./page.module.css";

// Where the inputs counted are listed: the Inputs page, or the collection's when it's filtered by one. It filters by one set
const listed_in = (project, { set, kinds, filters, sort, shared_paths }) => {
  const query = { annotation_set: set ? String(set.public_id ?? set.id) : undefined, folder: filters.folder || undefined, kind: kinds.join(',') || undefined, sort: filters.collection ? undefined : sort };
  return {
    to: more => filters.collection ? collection_path_with(project, filters.collection, { ...query, ...more }) : inputs_path(project, { ...query, ...more }),
    next: () => filters.collection
      ? fetchNextInCollection(project, filters.collection, query)
      : fetchNextToAnnotate(project, inputs_filters_from_query(query, { shared_paths })),
  };
};

// Annotated inputs that aren't counted: why the page says two numbers
const Unlisted = ({ count, missing }) => {
  const is_missing = missing === count;
  return <span className={Classes.TEXT_MUTED} title={`Annotated too, but ${count === 1 ? "it isn't" : "they aren't"} counted here: ${is_missing ? `the server found ${count === 1 ? 'its file' : 'their files'} missing` : "Inputs doesn't list them (their file is missing, the server doesn't reach it, or their runs were deleted)"}`}>
    and {count.toLocaleString('en')} {is_missing ? 'whose file is missing' : 'not listed in Inputs'}
  </span>;
};

// The Inputs page as it was when people last drew into the set
const back_to = (project, set, from, shared_paths) => {
  const query = { ...from.query, annotation_set: ref_of(set) };
  const inputs_filters = { ...inputs_filters_from_query(query, { shared_paths }), without_annotations: true };
  return { filters: inputs_filters, to: more => inputs_path(project, { ...query, ...more }), next: () => fetchNextToAnnotate(project, inputs_filters) };
};
// The next of the inputs that they were annotating. `from`: annotatedFrom.js
const ContinueButton = ({ project, set, from, pages, loading, onClick }) => {
  // what they annotate meanwhile changes it
  const { data } = useQuery({ ...foldersQuery(project, pages.filters, pages.filters.folder), staleTime: 0, placeholderData: undefined });
  if (!data?.total) return null;
  return <Button
    size="small" variant="minimal" intent={Intent.PRIMARY} icon="draw" loading={loading} onClick={onClick} className={styles.continue}
    text={`Continue in ${from.name} (${data.total.toLocaleString('en')} left)`} title={`Where you last annotated in ${set.name}: ${from.words}`}
  />;
};

// How many inputs have annotations in the set filtered by: of the project's, of the kinds of files that the set has, or of the collection's. With several
// sets, no page lists them: the numbers aren't links
const Coverage = ({ project, summary, set, filters, linked, every_kind, onEveryKind }) => {
  const shared_paths = useSharedPaths();
  const annotated_in = useAnnotatedFrom(state => state.users);
  const user = useUser();
  // the button that looks for the next input
  const [finding, setFinding] = useState(null);
  const { annotated, project_inputs, all_inputs = project_inputs, kinds = [], unlisted } = summary;
  if (!project_inputs) return null;
  const left = project_inputs - annotated;
  // for a set only: people annotate for one
  const from = annotated_from(annotated_in, user.user_id, project, set);
  const pages = listed_in(project, { set, kinds, filters, sort: from?.query.sort, shared_paths });
  const can_continue = !!from?.name && set.can_edit && !set.archived && !filters.collection && !filters.folder;
  const continued = can_continue ? back_to(project, set, from, shared_paths) : null;
  const share = 100 * annotated / project_inputs;
  const noun = kinds.length > 0 ? kinds_words(kinds, project_inputs) : project_inputs === 1 ? 'input' : 'inputs';
  const place = filters.collection ? ' of the collection' : filters.folder ? ' of the folder' : '';
  const in_set = set ? ` in ${set.name}` : '';
  const annotate_next = async (button, pages) => {
    setFinding(button);
    try {
      const input = await pages.next();
      if (!input) return toaster.show({ message: 'All of them have annotations now.', icon: 'tick', intent: Intent.SUCCESS });
      if (set?.can_edit && !set.archived) draw_into(project, set);
      history.push(pages.to({ without_annotations: '1', ...input_address(input), region: '' }));
    } catch (error) {
      toaster.show({ message: `Could not find the next input: ${errorMessage(error)}`, icon: 'error', intent: Intent.DANGER });
    } finally {
      setFinding(null);
    }
  };
  const words = <><strong>{annotated.toLocaleString('en')}</strong> of {project_inputs.toLocaleString('en')} {noun}{place} annotated</>;
  const left_words = `${left.toLocaleString('en')} without any`;
  return <div className={styles.coverage}>
    <span className={styles.coverage_words}>
      {linked ? <Link to={pages.to({ has_annotations: set ? undefined : '1' })} title={`The inputs with annotations${in_set}`}>{words}</Link> : <span>{words}</span>}
      {unlisted?.count > 0 && <Unlisted {...unlisted}/>}
      {left > 0 && (linked ? <Link to={pages.to({ without_annotations: '1' })} title={`The inputs without annotations${in_set}`}>{left_words}</Link> : <span>{left_words}</span>)}
    </span>
    <span className={styles.meter} role="img" aria-label={`${Math.round(share)}% of the ${noun}${place} are annotated`} title={`${Math.round(share)}%`}><span style={{ width: `${share}%` }}/></span>
    {left > 0 && linked && continued && <ContinueButton project={project} set={set} from={from} pages={continued} loading={finding === 'continue'} onClick={() => annotate_next('continue', continued)}/>}
    {left > 0 && linked && <Button size="small" variant="minimal" intent={Intent.PRIMARY} icon="draw" text="Annotate the next one" loading={finding === 'next'} onClick={() => annotate_next('next', pages)} title={`Opens one of the ${left.toLocaleString('en')} without annotations${in_set}`}/>}
    {left === 0 && <span className={Classes.TEXT_MUTED}><Icon icon="tick" size={12}/> all of them</span>}
    {kinds.length > 0 && <button type="button" className={styles.link} title={`Only ${kinds_words(kinds)} are counted, and annotated next, as ${set ? `${set.name} has` : 'these sets have'} no other kind of file yet`} onClick={() => onEveryKind(true)}>Count all {all_inputs.toLocaleString('en')} inputs</button>}
    {every_kind && filters.sets.length > 0 && !filters.collection && <button type="button" className={styles.link} title={`Only count, and annotate next, the kinds of files that ${set?.name ?? 'these sets'} already has`} onClick={() => onEveryKind(false)}>Only its kinds of files</button>}
  </div>;
};

export const Header = ({ project, summary, filtered, set, filters, actions, onWeek, onImport, linked, every_kind, onEveryKind }) => <header className={styles.header}>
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
        {summary.total === 0 ? <strong>No annotation{filtered && (set && count_filters(filters) === 1 ? ' in it yet' : ' matches')}</strong> : <>
          <strong>{plural_number(summary.total, 'annotation')}</strong>{filtered && (summary.total === 1 ? ' matches,' : ' match,')} on {plural_number(summary.inputs, 'input')}
        </>}
        {summary.people.length > 0 && <>, by {summary.people.length === 1 ? summary.people[0].user?.full_name || summary.people[0].user?.user_name || 'someone who left' : `${summary.people.length} people`}</>}
        {!filtered && <span className={Classes.TEXT_MUTED}>: what people and tools marked in {project}, and why.</span>}
      </p>
      <Coverage project={project} summary={summary} set={set} filters={filters} linked={linked} every_kind={every_kind} onEveryKind={onEveryKind}/>
    </div>
    <Activity weeks={summary.weeks} last_at={summary.last_at} chosen={filters.week} onChoose={onWeek}/>
  </div>}
</header>;
