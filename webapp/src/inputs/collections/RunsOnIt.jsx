// Who uses a collection: the batches that ran on it, whatever the version, the newest first. Runs say which collection they ran on
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button, Classes, Icon, Intent, Tag } from "@blueprintjs/core";

import { Link } from "../../routing/router";
import { path_segment, stringify_query } from "../../routing/selection";
import { QueryError } from "../../components/states";
import { plural_number } from "../../utils/plural";
import { ref } from "../../publicIds";
import { collectionBatchesQuery } from "../api";
import { full_date, relative } from "../dates";
import styles from "./page.module.css";

const results_path = batch => `/${path_segment(batch.project)}/commit/${path_segment(batch.commit)}?${stringify_query({ batch: batch.label === 'default' ? undefined : batch.label })}`;

const Batch = ({ batch, project, latest }) => {
  const versions = [...batch.versions ?? []].sort((a, b) => a - b);
  const old = versions.length > 0 && versions.at(-1) < latest;
  return <li>
    <Link to={results_path(batch)} className={styles.batch} title={`${batch.message}\n${batch.commit.slice(0, 10)}${batch.branch ? ` on ${batch.branch}` : ''}`}>
      <span className={styles.batch_name}>
        <strong>{batch.label === 'default' ? 'CI' : batch.label}</strong>
        {versions.length > 0 && <span className={old ? styles.old : undefined} title={old ? `The latest version is @${latest}: numbers on two versions are about different inputs` : undefined}>@{versions.join(', @')}</span>}
        <span style={{ flex: 1 }}/>
        {batch.pending > 0 && <Tag minimal round intent={Intent.PRIMARY}>{batch.pending} running</Tag>}
        {batch.failed > 0 && <Tag minimal round intent={Intent.DANGER}>{batch.failed} failed</Tag>}
      </span>
      <span className={styles.line}>{batch.message}</span>
      <span className={`${styles.line} ${Classes.TEXT_MUTED}`} title={full_date(batch.at)}>
        {plural_number(batch.runs, 'run')} · {relative(batch.at)}{batch.user && ` by ${batch.user}`}{batch.project !== project && ` · ${batch.project}`}
      </span>
      {batch.branch && <span className={`${styles.line} ${Classes.TEXT_MUTED}`}><Icon icon="git-branch" size={11}/> {batch.branch}</span>}
    </Link>
  </li>;
};

export const RunsOnIt = ({ project, collection, onRun }) => {
  const { data, error, refetch, isPending, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery(collectionBatchesQuery(ref(collection), project));
  const batches = data?.pages.flatMap(page => page.batches ?? []) ?? [];
  return <section aria-label="Batches that ran on it">
    <h2 className={styles.aside_title}>Batches that ran on it</h2>
    {error ? <QueryError error={error} refetch={refetch} what="the batches" compact/>
      : isPending ? <p className={Classes.SKELETON}>Looking for the batches that ran on it</p>
      : batches.length === 0 ? <p className={Classes.TEXT_MUTED}>None yet. <button type="button" className={styles.word} onClick={onRun}>How to run on it</button></p>
      : <ul className={styles.batches}>{batches.map(batch => <Batch key={batch.id} batch={batch} project={project} latest={collection.latest_version}/>)}</ul>}
    {hasNextPage && <Button size="small" variant="minimal" text="Earlier batches" loading={isFetchingNextPage} onClick={() => fetchNextPage()}/>}
  </section>;
};
