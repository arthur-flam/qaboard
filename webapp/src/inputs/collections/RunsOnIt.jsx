// Who uses a collection: the batches that ran on it, whatever the version, the newest first. Runs say which collection they ran on
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button, Classes, Icon, Intent, Tag } from "@blueprintjs/core";

import { Link } from "../../routing/router";
import { path_segment, stringify_query } from "../../routing/selection";
import { QueryError } from "../../components/states";
import { commit_message, is_placeholder_commit } from "../../utils/commits";
import { plural_number } from "../../utils/plural";
import { ref } from "../../publicIds";
import { experiment_of } from "../../runs/tree";
import { collectionBatchesQuery } from "../api";
import { full_date, relative } from "../dates";
import styles from "./page.module.css";

const results_path = batch => `/${path_segment(batch.project)}/commit/${path_segment(batch.commit)}?${stringify_query({ batch: batch.label === 'default' ? undefined : batch.label })}`;

const Batch = ({ batch, project, latest }) => {
  const versions = [...batch.versions ?? []].sort((a, b) => a - b);
  const old = versions.length > 0 && versions.at(-1) < latest;
  // as people named it: who ran it is said below
  const name = experiment_of(batch.label);
  // runs of a script outside a git repository have a placeholder commit, without a branch
  const outside_git = is_placeholder_commit(batch.commit);
  const who = batch.user_name ?? batch.committer_name;
  const message = commit_message({ id: batch.commit, message: batch.message });
  return <li>
    <Link to={results_path(batch)} className={styles.batch} title={outside_git ? message : `${message}\n${batch.commit.slice(0, 10)}${batch.branch ? ` on ${batch.branch}` : ''}`}>
      <span className={styles.batch_name}>
        <strong>{batch.label === 'default' ? 'CI' : name}</strong>
        {versions.length > 0 && <span className={old ? styles.old : undefined} title={old ? `The latest version is @${latest}: numbers on two versions are about different inputs` : undefined}>@{versions.join(', @')}</span>}
        <span style={{ flex: 1 }}/>
        {batch.pending > 0 && <Tag minimal round intent={Intent.PRIMARY}>{batch.pending} running</Tag>}
        {batch.failed > 0 && <Tag minimal round intent={Intent.DANGER}>{batch.failed} failed</Tag>}
      </span>
      {message && <span className={styles.line}>{message}</span>}
      <span className={`${styles.line} ${Classes.TEXT_MUTED}`} title={full_date(batch.last_run_at)}>
        {plural_number(batch.runs, 'run')} · {relative(batch.last_run_at)}{who && ` by ${who}`}{batch.project !== project && ` · ${batch.project}`}
      </span>
      {batch.branch && !outside_git && <span className={`${styles.line} ${Classes.TEXT_MUTED}`}><Icon icon="git-branch" size={11}/> {batch.branch}</span>}
    </Link>
  </li>;
};

// The numbers people look at may be about another version than the one on the page: "@5 has not run yet. Last: @4, 50 minutes ago"
const NotRunYet = ({ version, batches, more, onRun }) => {
  // runs from before they said their version: we can't tell
  if (batches.some(batch => !batch.versions?.length) || batches.some(batch => batch.versions.map(Number).includes(version))) return null;
  const last = batches[0];
  return <p className={styles.not_run} role="status">
    <Icon icon="issue" size={14}/>
    <span>
      <strong>{more ? `None of the last ${batches.length} ran on @${version}.` : `@${version} has not run yet.`}</strong>{' '}
      Last: @{Math.max(...last.versions.map(Number))}, {relative(last.last_run_at)}. <button type="button" className={styles.word} onClick={onRun}>Run on it</button>
    </span>
  </p>;
};

export const RunsOnIt = ({ project, collection, version, onRun }) => {
  const { data, error, refetch, isPending, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery(collectionBatchesQuery(ref(collection), project));
  const batches = data?.pages.flatMap(page => page.batches ?? []) ?? [];
  return <section aria-label="Batches that ran on it">
    <h2 className={styles.aside_title}>Batches that ran on it</h2>
    {error ? <QueryError error={error} refetch={refetch} what="the batches" compact/>
      : isPending ? <p className={Classes.SKELETON}>Looking for the batches that ran on it</p>
      // many batches of other projects ran on it since: we ask before we look further
      : batches.length === 0 && hasNextPage ? <p className={Classes.TEXT_MUTED}>None lately from {project}: other projects ran on it since.</p>
      : batches.length === 0 ? <p className={Classes.TEXT_MUTED}>None yet. <button type="button" className={styles.word} onClick={onRun}>How to run on it</button></p>
      : <>
          <NotRunYet version={version} batches={batches} more={hasNextPage} onRun={onRun}/>
          <ul className={styles.batches}>{batches.map(batch => <Batch key={batch.id} batch={batch} project={project} latest={collection.latest_version}/>)}</ul>
        </>}
    {hasNextPage && <Button size="small" variant="minimal" text="Earlier batches" loading={isFetchingNextPage} onClick={() => fetchNextPage()}/>}
  </section>;
};
