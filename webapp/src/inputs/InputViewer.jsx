// An input full screen: its picture (InputPicture.jsx), its annotations, previous / next, and the runs of the project that used it.
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import styled from "styled-components";
import { AnchorButton, Button, Checkbox, Classes, Colors, Icon, Intent, Overlay2, Spinner, Tag } from "@blueprintjs/core";

import { Link } from "../routing/router";
import { errorMessage } from "../api/http";
import { is_typing } from "../components/HelpSheet";
import { path_segment, stringify_query } from "../routing/selection";
import { inputQuery, input_name, input_file_url, file_kind, full_path, collection_path, pretty_name, in_repository, input_git_labels } from "./api";
import { recorded_of, full_date, relative } from "./dates";
import { CopyPathButtons } from "./CopyPaths";
import { input_link } from "./address";
import { useHovered } from "./hovering";
import { InputPicture } from "./InputPicture";
import { ref } from '../publicIds';
import { is_point, is_polygon, NOTHING_TO_MARK, person } from "./annotations";
import { useAnnotationEditor } from "./useAnnotationEditor";
import { useAnnotationLink } from "./annotationLink";
import { AnnotationsPanel, LabelKeys } from "./AnnotationsPanel";
import { RegionLabel } from "./RegionLabel";
import { useUnsavedStore } from "./keepTrying";
import { UnsavedChanges } from "./UnsavedChanges";
import { MissedTag } from "../components/MissedTags";
import { usePreloadedInputs } from "./preload";
import { digit_of, is_over, kept_words, tool_of_letter, useWaitingKeys } from "./waitingKeys";
import { useSharedPaths } from "../hooks/server";
import { plural_number } from "../utils/plural";
import { format_bytes } from "../utils/bytes";
import { pretty_label } from "../utils/batchName";
import { alt_key, ctrl_key } from "../utils/keyNames";
import { useFullscreen } from "../image-viewer/fullscreen";
/** @import { Editor } from "./useAnnotationEditor" */


const Shell = styled.div`
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: ${Colors.BLACK};
  color: ${Colors.LIGHT_GRAY5};
  outline: none;

  .qa-viewer-header {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 16px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    flex-wrap: wrap;
    min-width: 0;
  }
  /* a path wraps between its folders, a folder too long for a line anywhere */
  .qa-path-part {
    display: inline-block;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
  .qa-viewer-title {
    font-family: var(--qa-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-weight: 600;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .qa-viewer-body {
    flex: 1;
    display: flex;
    min-height: 0;
  }
  .qa-viewer-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .qa-viewer-stage {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px;
    min-height: 0;
  }
  .qa-viewer-image {
    flex: 1;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .qa-viewer-image > * {
    width: 100%;
  }
  /* the thumbnail, where the image viewer will show the image, under its toolbar (InputImage.jsx: its maxHeight) */
  .qa-viewer-opening {
    padding-top: 58px;
    text-align: center;
  }
  .qa-viewer-opening img {
    width: min(100%, (100vh - 190px) * var(--qa-aspect));
    aspect-ratio: var(--qa-aspect);
  }
  /* the input, or an image that comes with it */
  .qa-viewer-pictures {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    min-height: 0;
  }
  /* the label of a region is over what's around */
  .qa-viewer-player {
    width: 100%;
    max-width: 1200px;
  }
  .qa-viewer-switcher {
    max-width: 100%;
    overflow-x: auto;
  }
  .qa-viewer-arrow.${Classes.BUTTON} {
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: 22px;
  }
  .qa-viewer-footer {
    display: flex;
    align-items: center;
    gap: 6px 18px;
    min-height: 24px;
    padding: 4px 16px 10px;
    font-size: 12px;
  }
  /* what was just done is said whole: the keys that don't fit next to it don't show, rather than on another line, that would move the image */
  .qa-viewer-said {
    flex: 0 1 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: ${Colors.LIGHT_GRAY5};
  }
  .qa-viewer-said [role="status"] {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* most answers come before one could read it */
  .qa-viewer-kept {
    animation: qa-viewer-kept 0s 250ms both;
  }
  @keyframes qa-viewer-kept { from { visibility: hidden; } }
  .qa-viewer-saved {
    flex: none;
    color: ${Colors.GRAY4};
  }
  .qa-viewer-keys {
    flex: 1 1 0;
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 4px 18px;
    flex-wrap: wrap;
    height: 22px;
    overflow: hidden;
  }
  .qa-viewer-keys > span {
    line-height: 22px;
    white-space: nowrap;
  }
  .qa-viewer-aside {
    flex: 0 0 340px;
    max-width: 40vw;
    overflow-y: auto;
    background: ${Colors.DARK_GRAY1};
    border-left: 1px solid rgba(255, 255, 255, 0.06);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 16px;
    box-sizing: border-box;
  }
  .qa-viewer-aside h2 {
    margin: 0 0 6px;
    font-size: 12px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: ${Colors.GRAY4};
  }
  .qa-viewer-aside dl {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 4px 12px;
    margin: 0;
    font-size: 13px;
  }
  .qa-viewer-aside dt {
    color: ${Colors.GRAY4};
  }
  .qa-viewer-aside dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .qa-viewer-runs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .qa-viewer-runs a {
    display: flex;
    flex-direction: column;
    padding: 6px 8px;
    border-radius: 3px;
    color: inherit;
    text-decoration: none;
  }
  .qa-viewer-runs a:hover, .qa-viewer-runs a:focus-visible {
    background: rgba(255, 255, 255, 0.06);
  }
  .qa-viewer-run-line {
    display: flex;
    gap: 6px;
    align-items: center;
    min-width: 0;
    font-size: 13px;
  }
  .qa-viewer-run-line code {
    color: ${Colors.BLUE5};
  }
  .qa-viewer-run-meta {
    font-size: 12px;
    color: ${Colors.GRAY4};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  @media (max-width: 900px) {
    .qa-viewer-body {
      flex-direction: column;
      overflow-y: auto;
    }
    .qa-viewer-aside {
      flex: none;
      max-width: none;
      border-left: 0;
    }
    /* the panel is under it: as high while the text loads as after */
    .qa-viewer-image[data-media='text'] {
      height: 60vh;
      min-height: 320px;
    }
  }
  /* the picture has the whole width, the arrows are under it */
  @media (max-width: 600px) {
    .qa-viewer-stage {
      flex-wrap: wrap;
      justify-content: space-between;
      padding: 8px;
    }
    .qa-viewer-image {
      order: -1;
      flex: 0 0 100%;
    }
    .qa-viewer-image:not([data-media='text']) {
      height: auto;
    }
  }
  /* in full screen: the picture, and one line under it (InputImage.jsx: FULLSCREEN_BAR) */
  .qa-viewer-main[data-full] {
    background: ${Colors.BLACK};
    outline: none;
  }
  .qa-viewer-main[data-full] .qa-viewer-stage {
    padding: 0;
  }
  .qa-viewer-main[data-full] .qa-viewer-image {
    order: 0;
    flex: 1;
  }
  .qa-viewer-main[data-full] .qa-viewer-image:is([data-media='text'], [data-media='audio']) {
    padding: 12px;
    box-sizing: border-box;
  }
  /* the video takes the room its controls leave: the height is known down to it */
  .qa-viewer-main[data-full] .qa-viewer-image[data-media='video'] :has(.video-viewer.qiv-fullscreen) {
    width: 100%;
    max-width: none;
    height: 100%;
    max-height: none;
  }
  .qa-viewer-bar {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    height: 40px;
    padding: 0 12px;
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
  }
  /* images and videos have theirs */
  .qa-viewer-main:has(.qiv-fullscreen) .qa-viewer-exit {
    display: none;
  }
  .qa-viewer-bar .qa-viewer-place {
    flex: 0 1 auto;
    min-width: 60px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .qa-viewer-bar .qa-viewer-said {
    flex: 1 1 0;
    margin-left: 12px;
  }
  .qa-viewer-bar .qa-label-keys {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
  }
  .qa-viewer-bar .qa-label-keys kbd {
    margin-right: 5px;
    color: ${Colors.GRAY4};
    font: inherit;
  }
  /* no keyboard: nothing to say about its keys */
  @media (pointer: coarse) {
    .qa-viewer-keys {
      display: none;
    }
  }
`;

// The commit page, on the run's batch, filtered on the input
export const run_location = (project, run, input) => `/${path_segment(project)}/commit/${path_segment(run.commit)}?${stringify_query({
  batch: run.batch && run.batch !== 'default' ? run.batch : undefined,
  filter: input?.path || undefined,
})}`;

// data.metadata: what runs and `qa inputs add` said about it (the Inputs page filters by it)
const metadata_of = input => {
  const metadata = input?.data?.metadata;
  return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
};

// How many runs used it. Inputs of a list have the count in `runs`; an input asked for alone (GET /inputs/<id>) has the
// list of its latest runs there, and the count in `runs_count`
export const runs_count = input => typeof input?.runs_count === 'number' ? input.runs_count : typeof input?.runs === 'number' ? input.runs : null;


// Which batches ran on it (their names are those of the batch files), the latest first: more telling than a list of runs
const Batches = ({ project, input }) => {
  const { data } = useQuery(inputQuery(project, ref(input)));
  const batches = data?.batches ?? [];
  if (batches.length === 0) return null;
  return <section>
    <h2>Batches that ran it</h2>
    <ul className="qa-viewer-runs" aria-label="Batches that ran it">
      {batches.map(batch => <li key={`${batch.project}:${batch.batch}`}>
        <Link to={run_location(batch.project || project, batch, data)} title="Its latest run on this input">
          <span className="qa-viewer-run-line">
            <Icon icon="layers" size={12}/>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pretty_label({ label: batch.batch || 'default' })}</span>
          </span>
          <span className="qa-viewer-run-meta" title={full_date(batch.last_run_at)}>
            {[batch.project !== project ? batch.project : null, plural_number(batch.runs, 'run'), `last ${relative(batch.last_run_at)}`, batch.branch].filter(Boolean).join(' · ')}
          </span>
        </Link>
      </li>)}
    </ul>
  </section>;
};

// The collections that have it
const InCollections = ({ project, input }) => {
  const { data } = useQuery(inputQuery(project, ref(input)));
  const collections = data?.collections ?? [];
  if (collections.length === 0) return null;
  return <section>
    <h2>In collections</h2>
    <ul className="qa-viewer-runs" aria-label="Collections that have it">
      {collections.map(collection => <li key={collection.id}>
        <Link to={collection_path(project, collection)}>
          <span className="qa-viewer-run-line">
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pretty_name(collection.name)}</span>
            {!collection.in_latest && <Tag minimal title={`Its latest version (${collection.latest_version}) no longer has it`}>older versions</Tag>}
          </span>
          {collection.project !== project && <span className="qa-viewer-run-meta">{collection.project}</span>}
        </Link>
      </li>)}
    </ul>
  </section>;
};


// What it was made from: the run's input and the run, with the file and the region (exported files saved as a
// collection, docs/design/export-to-collection.md). Runs of projects the user doesn't read are only counted.
const MadeFrom = ({ project, input }) => {
  const { data } = useQuery(inputQuery(project, ref(input)));
  const edges = data?.made_from ?? [];
  if (edges.length === 0) return null;
  const hidden = edges.filter(e => e.hidden).length;
  return <section>
    <h2>Made from</h2>
    <ul className="qa-viewer-runs" aria-label="Made from">
      {edges.filter(e => !e.hidden).map((edge, index) => {
        const producer = edge.producer ?? {};
        const run = edge.run;
        return <li key={index}>
          {edge.input
            ? <Link to={input_link(project, edge.input)} title={edge.input.full_path}>
                <span className="qa-viewer-run-line"><Icon icon="media" size={12}/><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{edge.input.name}</span></span>
                <span className="qa-viewer-run-meta">the input of the run</span>
              </Link>
            : null}
          {run && !run.deleted
            ? <Link to={run_location(run.project || project, run, edge.input)} title="The run that made it, on its commit page">
                <span className="qa-viewer-run-line">
                  <code>{String(run.commit ?? '').slice(0, 8)}</code>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pretty_label({ label: run.batch || 'default' })}</span>
                </span>
                <span className="qa-viewer-run-meta">{[run.project !== project ? run.project : null, producer.file && `its ${producer.file}`, producer.region?.name && `region ${producer.region.name}`, relative(edge.created_at)].filter(Boolean).join(' · ')}</span>
              </Link>
            : <span className="qa-viewer-run-meta" style={{ display: 'block', padding: '4px 8px' }}>
                {run?.deleted ? 'A run since deleted' : 'A run no longer there'}{producer.commit ? `, commit ${String(producer.commit).slice(0, 8)}` : ''}{producer.batch ? `, batch ${producer.batch}` : ''}{producer.file ? `: its ${producer.file}` : ''}
              </span>}
        </li>;
      })}
      {hidden > 0 && <li className={Classes.TEXT_MUTED} style={{ padding: '4px 8px', fontSize: 12 }}>{plural_number(hidden, 'run')} of projects you don't see</li>}
    </ul>
  </section>;
};

// The inputs made from it (exported files of its runs), the latest first
const UsedToMake = ({ project, input }) => {
  const { data } = useQuery(inputQuery(project, ref(input)));
  const used = data?.used_to_make;
  if (!used?.count) return null;
  return <section>
    <h2>Used to make</h2>
    <ul className="qa-viewer-runs" aria-label="Used to make">
      {used.inputs.map(made => <li key={made.id}>
        <Link to={input_link(project, made)} title={made.full_path}>
          <span className="qa-viewer-run-line"><Icon icon="media" size={12}/><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{made.name}</span></span>
        </Link>
      </li>)}
    </ul>
    {used.count > used.inputs.length && <p className={Classes.TEXT_MUTED} style={{ margin: '4px 0 0', fontSize: 12 }}>
      The {used.inputs.length} latest of {plural_number(used.count, 'input')}. <Link to={`/${path_segment(project)}/inputs?origin=runs`}>All inputs made from runs</Link>
    </p>}
  </section>;
};

// The latest runs on it: the server lists `runs_limit` at most, and the list says when there are more
const Runs = ({ project, input }) => {
  const { data, isPending, error } = useQuery(inputQuery(project, ref(input)));
  if (isPending) return <p className={Classes.SKELETON}>Loading the runs that used it</p>;
  if (error) return <p style={{ color: Colors.RED5 }}>Could not load its runs: {errorMessage(error)}</p>;
  const runs = data?.runs ?? [];
  if (runs.length === 0) return <p className={Classes.TEXT_MUTED}>{runs_count(input) === 0 ? 'Not run yet: it was added before any run (qa inputs add).' : 'No runs of this project used it, or they were deleted.'}</p>;
  const total = Math.max(data?.runs_count ?? runs_count(input) ?? 0, runs.length);
  return <>
  {total > runs.length && <p className={Classes.TEXT_MUTED} style={{ margin: '0 0 4px', fontSize: 12 }}>The {runs.length} latest of {total.toLocaleString('en')} runs.</p>}
  <ul className="qa-viewer-runs" aria-label="Recent runs on it">
    {runs.map(run => <li key={run.id}>
      <Link to={run_location(run.project || project, run, data)}>
        <span className="qa-viewer-run-line">
          <code>{String(run.commit ?? '').slice(0, 8)}</code>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pretty_label({ label: run.batch || 'default' })}</span>
          {run.is_failed && <Tag minimal intent="danger">failed</Tag>}
          <MissedTag output={run}/>
          {run.deleted && <Tag minimal>deleted</Tag>}
          {!!input_git_labels[run.input_git] && <Tag minimal intent="warning" title={`${input_git_labels[run.input_git][1]} This run can't be reproduced from its commit.`}>{input_git_labels[run.input_git][0]}</Tag>}
        </span>
        <span className="qa-viewer-run-meta" title={full_date(run.created_date)}>
          {[run.project !== project ? run.project : null, run.branch, run.user, run.origin, relative(run.created_date)].filter(Boolean).join(' · ')}
        </span>
      </Link>
    </li>)}
  </ul>
  </>;
};

// The files that come with the input, next to it (`0001.raw` has `0001.imgprops`): the server finds them when asked
const Sidecars = ({ project, input }) => {
  const { data } = useQuery(inputQuery(project, ref(input)));
  const sidecars = data?.sidecars;
  if (!sidecars?.length) return null;
  return <section>
    <h2>Files with it</h2>
    <ul className="qa-viewer-runs" aria-label="Files with it">
      {sidecars.map(file => <li key={file.name}>
        <a href={file.url} target="_blank" rel="noopener noreferrer">
          <span className="qa-viewer-run-line"><code>{file.name}</code></span>
          <span className="qa-viewer-run-meta">{format_bytes(file.size)}</span>
        </a>
      </li>)}
    </ul>
  </section>;
};

// The input's file (a folder input's: the file browser on it), else the endpoint that serves images
const FileButton = ({ project, input }) => {
  const { data } = useQuery(inputQuery(project, ref(input)));
  const url = data?.file_url ? (data.is_folder ? `${data.file_url}/` : data.file_url) : input_file_url(project, input);
  return <AnchorButton icon={data?.is_folder ? 'folder-open' : 'download'} text={data?.is_folder ? 'Folder' : 'File'} variant="minimal" href={url} target="_blank" rel="noopener noreferrer" title={data?.is_folder ? "Open the input's folder" : "Open the input's file"}/>;
};


const Key = ({ children }) => <kbd className={Classes.KEY}>{children}</kbd>;

// What was just done, with Undo, and whether it's saved. Always there: nothing moves when it says something
/** @param {Pick<Editor, 'said'> & { kept: any[] }} props */
const Said = ({ said: { last, saving }, kept }) => {
  const waits = useUnsavedStore(state => state.waiting > 0);
  if (kept.length > 0) return <div className="qa-viewer-said qa-viewer-kept">
    <span role="status">Loading. You typed <b>{kept_words(kept)}</b>, done once it’s there</span>
  </div>;
  if (waits) return <div className="qa-viewer-said"><UnsavedChanges/></div>;
  return <div className="qa-viewer-said">
    <span role="status">{last?.message ?? ''}</span>
    {last?.action && <Button size="small" variant="minimal" text={last.action.text} title={last.action.title} onClick={last.action.onClick}/>}
    {last?.undo && <Button size="small" variant="minimal" icon="undo" text="Undo" title={`Undo (${ctrl_key}+Z)`} onClick={last.undo}/>}
    {(saving || last?.saved) && <span className="qa-viewer-saved">{saving ? 'Saving…' : <><Icon icon="tick" size={12}/> Saved</>}</span>}
  </div>;
};

// Whether people looked at it, at a glance while they go through inputs
/** @param {Pick<Editor, 'annotations' | 'sets'>} props */
const LookedAt = ({ annotations, sets }) => {
  if (annotations.isPending || annotations.error) return null;
  const all = annotations.all.filter(a => !sets.group_of(a.group)?.archived);
  if (all.length === 0) return <Tag minimal icon="circle" title="Nobody annotated it yet, in the sets you see">Not annotated</Tag>;
  const nothing = all.filter(a => a.labels.length === 1 && a.labels[0] === NOTHING_TO_MARK);
  if (nothing.length === all.length) return <Tag minimal icon="tick-circle" intent={Intent.SUCCESS} title={`${[...new Set(nothing.map(a => person(a.created_by) ?? 'Someone'))].join(', ')} looked, and found nothing to mark`}>Nothing to mark</Tag>;
  return <Tag minimal icon="annotation" title="In the sets you see">{plural_number(all.length, 'annotation')}</Tag>;
};

const LabelsKeys = ({ keys, children }) => keys.length > 0 && <span><Key>1</Key>{keys.length > 1 && <>–<Key>{keys.length}</Key></>} {children}</span>;

// The keys that matter now: what's selected, else drawing, else browsing. The others are in the viewers' help
/** @param {Pick<Editor, 'file' | 'about' | 'selection' | 'labels' | 'drawing'> & { is_image: boolean, has_frames: boolean, browsing: string | false }} props */
const Keys = ({ file, about, selection, labels: { label_keys, keys_for, whole_selected, active_label }, drawing: { is_on: drawing, can_draw: draws, starts }, is_image, has_frames, browsing }) => {
  const { media, noun } = file;
  const { annotation, labeling } = selection;
  const labels_word = label_keys.keys.length > 1 ? 'labels' : 'label';
  // next to the one it has
  const adds = labels => labels?.length > 0 && label_keys.keys.length > 1 && <span><Key>Shift</Key>+<Key>1</Key>–<Key>{label_keys.keys.length}</Key> add one</span>;
  if (labeling && selection.id !== null) return <div className="qa-viewer-keys">
    <span><Key>Enter</Key> save</span>
    <span><Key>Tab</Key> complete, then why it’s there</span>
    {['audio', 'video'].includes(media) && <span><Key>Shift</Key>+<Key>Space</Key> play it</span>}
    <LabelsKeys keys={label_keys.keys}>{labels_word}</LabelsKeys>
    <span><Key>Page Down</Key> save, next input</span>
    <span><Key>Esc</Key> skip</span>
  </div>;
  const plays = ['audio', 'video'].includes(media);
  const for_file = keys_for === 'file';
  const file_keys = about.can_write && <>
    {whole_selected && <><LabelsKeys keys={label_keys.keys}>label the one selected</LabelsKeys>{adds(annotation?.labels)}</>}
    <LabelsKeys keys={for_file ? label_keys.keys : []}><Key>T</Key> label the {noun}</LabelsKeys>
    {!(for_file && label_keys.keys.length > 0) && <span><Key>T</Key> label the {noun}</span>}
    {for_file && adds(about.labels.filter(label => label !== NOTHING_TO_MARK))}
    <span><Key>N</Key> nothing to mark</span>
  </>;
  return <div className="qa-viewer-keys">
    {browsing && <span><Key>←</Key> <Key>→</Key> previous / next {browsing}</span>}
    {selection.can_edit && !annotation?.type?.startsWith('whole') ? <>
      <span><Key>Enter</Key> label</span>
      <LabelsKeys keys={label_keys.keys}>{labels_word}</LabelsKeys>
      {adds(annotation?.labels)}
      {media === 'text'
        ? <span><Key>{alt_key}</Key>+<Key>↑</Key> <Key>↓</Key> move, with <Key>Shift</Key> its last line</span>
        : browsing ? <span>click it to move it</span>
        : is_polygon(annotation) ? <><span><Key>←</Key> <Key>→</Key> move</span><span><Key>{alt_key}</Key>+click remove a corner</span></>
        : is_point(annotation) ? <span><Key>←</Key> <Key>→</Key> move</span>
        : <span><Key>←</Key> <Key>→</Key> move, with <Key>{alt_key}</Key> {media === 'audio' ? 'its end' : 'resize'}</span>}
      <span><Key>Del</Key> delete</span>
      {media !== 'text' && <span><Key>{ctrl_key}</Key>+<Key>D</Key> duplicate</span>}
      {media === 'image' && <span><Key>z</Key> zoom on it</span>}
    </> : <>
      {plays
        ? <><span><Key>Space</Key> play</span><span><Key>Page Down</Key> next input</span></>
        : !browsing && <span><Key>←</Key> <Key>→</Key> previous / next</span>}
      {about.turned_on ? file_keys : <>
        {/* rating files: there's no room for all */}
        {draws && media === 'text' && about.labels.length === 0 && !whole_selected && <span><Key>Shift</Key>+<Key>↓</Key> select lines, <Key>R</Key> annotate them</span>}
        {draws && media !== 'audio' && media !== 'text' && <span><Key>R</Key> {drawing ? 'stop drawing' : 'draw'}</span>}
        {draws && media === 'image' && <span><Key>B</Key> <Key>L</Key> <Key>X</Key> box, outline, point</span>}
        {draws && drawing && <LabelsKeys keys={label_keys.keys}>{active_label ? 'another label' : 'choose the label first'}</LabelsKeys>}
        {draws && !drawing && plays && <span><Key>I</Key> <Key>O</Key> mark the start, the end</span>}
        {!drawing && file_keys}
        {is_image && !drawing && draws && <span><Key>f</Key> full screen, <Key>+</Key> <Key>−</Key> zoom</span>}
      </>}
      {has_frames && <span><Key>,</Key> <Key>.</Key> previous / next frame</span>}
    </>}
    <span><Key>Esc</Key> {starts ? 'forget the start' : about.turned_on ? `stop labeling ${noun}s` : selection.id !== null ? 'unselect' : drawing && draws ? 'stop drawing' : 'back to the grid'}</span>
  </div>;
};

// The input's picture, with the region people point at. Apart: pointing at another one renders only this again
/** @param {{ hovering: Editor['selection']['hovering'], editing?: any, [prop: string]: any }} props */
const Picture = ({ hovering, editing, ...props }) => {
  const hovered = useHovered(hovering);
  return <InputPicture {...props} editing={editing && { ...editing, hoveredRegion: hovered ?? editing.hoveredRegion }}/>;
};

// `count`, `item_at(index)`, `loadMore`: the inputs users browse (see usePagedInputs). `index`: the one shown.
// `selected` / `onToggleSelected`: to (un)select it from here.
// `linked`: the annotation the page's address names, selected and in view. `onLink`: writes the one people select there (annotationLink.js).
// `noun`: what they go through: annotations, in the page of those.
export const InputViewer = ({ project, count, item_at, loadMore, index, onIndexChange, onClose, selected, onToggleSelected, context, onFindSimilar, linked, onLink, noun = 'input' }) => {
  const input = item_at(index);
  const { data, isPending: is_asked } = useQuery({ ...inputQuery(project, input ? ref(input) : null), enabled: !!input });
  const is_empty = data?.is_folder && data.files?.length === 0;
  // Any input can be annotated as a whole. Its regions too, when its file shows: not a folder's (which file would they be on?)
  const kind = file_kind(input?.path) ?? 'image';
  const is_image = !data?.is_folder && kind === 'image';
  const no_file = !!data && kind !== 'image' && !data.file_url;
  // the input's annotations: drawn and edited in the viewers, listed in the panel
  const { user, file, annotations, external, sets, about, selection, edit, labels, drawing, ticks, copies, said, captures_escape, viewer } = useAnnotationEditor({ project, input, is_folder: !!data?.is_folder, media: data?.is_folder || no_file ? 'other' : kind, came_for: linked });
  const { media } = file, keys = labels.label_keys.keys;
  const can_annotate = media !== 'other';
  // their arrows and letters are the player's
  const plays = ['audio', 'video'].includes(media);
  // where people don't open the server's folders, it doesn't read their inputs: no file to open
  const shared_paths = useSharedPaths();
  const has_previous = index > 0;
  const has_next = index < count - 1;
  const shell = useRef(null);
  // it stays from one input to the next, whatever shows them: image-viewer/fullscreen.js
  const main = useRef(null);
  const is_full = useFullscreen(main);
  usePreloadedInputs({ project, around: [has_next && item_at(index + 1), has_previous && item_at(index - 1)], further: index + 2 < count && item_at(index + 2) });
  // where people left from: the page shows the other input a bit later, and the keys pressed meanwhile are for that one
  const [left, setLeft] = useState(null);
  const is_leaving = left?.from === index;
  // (it may not be loaded: once it is)
  const goes_to = is_leaving && !!item_at(left.to);
  useEffect(() => {
    if (!goes_to) return undefined;
    if (!left.was_loaded) onIndexChange(left.to);
    // the page stays there: the keys are for this one
    const timer = setTimeout(() => setLeft(null), 1000);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- once for each
  }, [left, goes_to]);
  const go = to => {
    drawing.finish();
    setLeft({ from: index, to, was_loaded: !!item_at(to) });
    onIndexChange(to);
  };
  const close = () => {
    drawing.finish();
    onClose();
  };
  const previous = () => has_previous && go(index - 1);
  const next = () => {
    if (!has_next) return;
    if (!item_at(index + 1)) loadMore?.();
    go(index + 1);
  };
  useEffect(() => {
    // the next inputs before users get there
    if (has_next && !item_at(Math.min(count - 1, index + 5))) loadMore?.();
  });
  const link = useAnnotationLink({ linked, onLink, is_waiting: !input || is_asked, editor: {
    input, annotations: annotations.all, isPending: annotations.isPending, error: annotations.error, group_of: sets.group_of, share: sets.share, say: said.say,
    annotation: selection.annotation, selected: selection.id, brought: selection.brought, focusOn: selection.focusOn,
  } });
  const moves = { PageDown: next, PageUp: previous, ...(plays ? {} : { j: next, k: previous, ArrowRight: next, ArrowLeft: previous }) };
  const kept = useWaitingKeys({
    shell, moves, media,
    enabled: !!user?.is_logged,
    waits: kind => is_leaving || (kind !== 'go' && (!input || is_asked || annotations.is_settling || (kind === 'digit' && labels.is_waiting && !about.active))),
    play: key => {
      if (key.kind === 'go') moves[key.key]?.();
      else if (!about.can_write) return;
      else if (key.kind === 'digit') labels.pickLabel(keys[key.digit - 1], { add: key.add });
      else if (key.kind === 'nothing') labels.markNothing();
      else if (key.kind === 'tool') {
        const draws = tool_of_letter(key.key, media);
        if (draws) drawing.takeTool(draws.tool);
      }
      else if (key.done) about.enter(key.text);
      else about.openField(key.text);
    },
  });
  // Selected for them, its arrows go to the next one: they move it once people click in the image
  const [touched, setTouched] = useState(null);
  const browsing = selection.brought && !plays && touched !== selection.id && !selection.labeling;
  useEffect(() => {
    if (!browsing) return undefined;
    const onKeyDown = event => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || is_typing(event.target)) return;
      const go = { ArrowLeft: previous, ArrowRight: next }[event.key];
      if (!go || event.target.closest?.('input, [role="slider"], [role="menu"], [role="listbox"]')) return;
      if (is_over(event, shell.current)) return;
      event.preventDefault();
      event.stopPropagation();
      go();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });
  // What's said of the whole input: before the viewers hear these keys (T, N, and 1-9 when they're for it)
  useEffect(() => {
    const onKeyDown = event => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.metaKey || event.ctrlKey || !about.can_write) return;
      if (is_typing(event.target) || is_over(event, shell.current)) return;
      const key = event.key.toLowerCase(), pressed = digit_of(event);
      const draws = tool_of_letter(key, media);
      // (a text's lines first: its viewer says whether some are picked)
      if (pressed && (about.active || pressed.add || (labels.whole_selected && media !== 'text'))) labels.pickLabel(keys[pressed.digit - 1], pressed);
      else if (event.shiftKey) return;
      else if (draws && drawing.keepsDrawing(draws.tool)) { /* said again */ }
      else if (key === 't') about.openField();
      else if (key === 'n') labels.markNothing();
      else if (about.turned_on && key === 'escape') about.setOn(false);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });
  useEffect(() => {
    const onKeyDown = event => {
      if (event.defaultPrevented) return;
      // in a dialog over the viewer: its own
      if (is_over(event, shell.current)) return;
      const plain = !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey;
      // the image viewer's key, where there's no image: a text or a sound after one
      if (is_full && plain && event.key === 'f' && !is_typing(event.target)) {
        event.preventDefault();
        return document.exitFullscreen?.();
      }
      const go = plain && ({ PageDown: next, PageUp: previous, ...(plays ? {} : { j: next, k: previous }) })[event.key];
      // the page keys also work from a label being typed: it's saved, like when people click elsewhere
      if (go && (!is_typing(event.target) || (event.key.startsWith('Page') && event.target.closest?.('[data-label-field]')))) {
        event.preventDefault();
        return go();
      }
      if (is_typing(event.target) || event.target.closest?.('input[type="range"], [role="slider"], [role="menu"], [role="listbox"]')) return;
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'v' && can_annotate) {
        event.preventDefault();
        if (event.repeat) return;
        return copies.copyFrom(index > 0 ? item_at(index - 1) : null);
      }
      // a text that isn't there yet: rated by its name
      const pressed = media === 'text' && about.can_write && !event.repeat && digit_of(event);
      if (pressed && labels.pickLabel(keys[pressed.digit - 1], pressed)) return event.preventDefault();
      if (plain && (event.key === 'Delete' || event.key === 'Backspace') && selection.id === null && (event.repeat || ticks.removeHere())) return event.preventDefault();
      // the arrows move the selected annotation (the viewers) when it can be edited: a read-only one doesn't move,
      // and the arrows still go to the previous and next inputs. On sounds and videos they go through time
      if (!plain || plays || (media === 'image' && selection.can_edit)) return;
      const arrow = { ArrowLeft: previous, ArrowRight: next }[event.key];
      if (!arrow) return;
      event.preventDefault();
      arrow();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // ...nor do the viewers hear those of what's over them, once it did
  useEffect(() => {
    const listener = event => { if (is_over(event, shell.current) && event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation(); };
    document.body.addEventListener('keydown', listener);
    return () => document.body.removeEventListener('keydown', listener);
  }, []);

  const editing = { ...viewer, renderSelectedRegion: () => <RegionLabel project={project} file={file} sets={sets} selection={selection} edit={edit} labels={labels} copies={copies}/> };
  const name = input ? input_name(input) : '';
  const place = `${(index + 1).toLocaleString('en')} of ${count.toLocaleString('en')}`;
  // The keys are always for the viewer: what had the focus may go away (a region deleted, a field saved), and leave it to the page
  const keep_focus = () => {
    const root = shell.current;
    if (!root || document.activeElement !== document.body) return;
    const shown = document.fullscreenElement;
    if (!shown || shown.contains(root)) root.focus({ preventScroll: true });
    else if (root.contains(shown)) shown.focus({ preventScroll: true });
  };
  useLayoutEffect(keep_focus);
  useEffect(() => {
    // once what takes the focus has it, if anything does
    const later = () => setTimeout(keep_focus);
    document.addEventListener('focusout', later);
    document.addEventListener('fullscreenchange', later);
    return () => {
      document.removeEventListener('focusout', later);
      document.removeEventListener('fullscreenchange', later);
    };
  }, []);
  // on a small screen, people scrolled to its annotations: the next input's picture is at the top
  const body = useRef(null);
  useEffect(() => { if (body.current) body.current.scrollTop = 0; }, [index]);
  // closed: to the way back to where people come from, if the page has one, else to where they are in the grid
  const latest_index = useRef(index);
  useEffect(() => { latest_index.current = index; });
  useEffect(() => () => {
    requestAnimationFrame(() => !shell.current && (document.querySelector('[data-after-viewer]') ?? document.querySelector(`[role="gridcell"][data-index="${latest_index.current}"]`))?.focus());
  }, []);
  return <Overlay2
    childRef={shell}
    isOpen
    onClose={close}
    // Esc stops drawing, unselects the annotation, or closes the group's dialog first
    canEscapeKeyClose={!captures_escape}
    // it covers the page: what's outside is what opens over it, like a message
    canOutsideClickClose={false}
    hasBackdrop={false}
    autoFocus
    enforceFocus
    usePortal
    className={Classes.DARK}
    transitionDuration={0}
  >
    <Shell ref={shell} role="dialog" aria-modal="true" aria-label={input ? `${name}, ${index + 1} of ${count}` : 'Input'} className={Classes.DARK} tabIndex={-1} aria-live="off">
      <div className="qa-sr-only" role="status">{name && `${name}, ${index + 1} of ${count}`}</div>
      <header className="qa-viewer-header">
        <Button icon="cross" text={<>Close <Key>Esc</Key></>} onClick={close} aria-label="Close the viewer"/>
        <span className="qa-viewer-title" title={input ? full_path(input) : undefined}>{name || <span className={Classes.SKELETON}>loading</span>}</span>
        <span className={Classes.TEXT_MUTED} style={{ fontSize: 13, whiteSpace: 'nowrap' }}>
          {context ? `${context} · ` : ''}{noun === 'input' ? '' : `${noun[0].toUpperCase()}${noun.slice(1)} `}{place}
        </span>
        {input && <LookedAt annotations={annotations} sets={sets}/>}
        <span style={{ flex: 1 }}/>
        {!!onToggleSelected && input && <Checkbox style={{ margin: 0 }} checked={!!selected} onChange={() => onToggleSelected(index)} label="Selected"/>}
        {input && onFindSimilar && <Button icon="predictive-analysis" text="Find similar" variant="minimal" onClick={() => onFindSimilar(input)} title="The inputs that look like this one, the most similar first (smart search)"/>}
        {input && <Button icon="link" text="Copy link" variant="minimal" onClick={link.copy} title={link.selected ? 'Copy a link that opens this input with what’s selected' : 'Copy a link that opens this input'}/>}
        {input && <CopyPathButtons paths={[full_path(input)]} variant="minimal"/>}
        {input && shared_paths && !in_repository(input) && <FileButton project={project} input={input}/>}
      </header>
      <div className="qa-viewer-body" ref={body}>
        <div className="qa-viewer-main" ref={main} data-fullscreen-holder data-full={is_full || undefined} tabIndex={is_full ? -1 : undefined}>
          <div className="qa-viewer-stage" onPointerDown={event => { if (selection.brought && !event.target.closest('.qa-viewer-arrow')) setTouched(selection.id); }}>
            {!is_full && <Button className="qa-viewer-arrow" icon="chevron-left" size="large" aria-label={`Previous ${noun}`} disabled={!has_previous} onClick={previous}/>}
            <div className="qa-viewer-image" data-media={media}>
              {input ? <Picture key={input.id} hovering={selection.hovering} project={project} input={input} editing={can_annotate ? editing : undefined} onPicture={file.setPicture}/> : <Spinner size={32} aria-label="Loading the input"/>}
            </div>
            {!is_full && <Button className="qa-viewer-arrow" icon="chevron-right" size="large" aria-label={`Next ${noun}`} disabled={!has_next} onClick={next}/>}
          </div>
          {is_full ? <footer className={`qa-viewer-bar ${Classes.TEXT_MUTED}`}>
            <Button size="small" variant="minimal" icon="chevron-left" aria-label={`Previous ${noun}`} disabled={!has_previous} onClick={previous}/>
            <span>{place}</span>
            <Button size="small" variant="minimal" icon="chevron-right" aria-label={`Next ${noun}`} disabled={!has_next} onClick={next}/>
            <span className="qa-viewer-place" title={input ? full_path(input) : undefined}>{name}</span>
            <Said said={said} kept={kept}/>
            {keys.length > 0 && (drawing.can_draw || about.can_write) && <LabelKeys noun={file.noun} about={about} selection={selection} labels={labels} fixed/>}
            <Button size="small" variant="minimal" className="qa-viewer-exit" icon="minimize" aria-label="Exit full screen" title="Exit full screen (Esc)" onClick={() => document.exitFullscreen?.()}/>
          </footer> : <footer className={`qa-viewer-footer ${Classes.TEXT_MUTED}`}>
            <Said said={said} kept={kept}/>
            <Keys
              file={file} about={about} selection={selection} labels={labels} drawing={drawing}
              is_image={is_image && !!input && !is_empty} has_frames={data?.is_folder && data.files?.length > 1} browsing={browsing && noun}
            />
          </footer>}
        </div>
        {input && <aside className="qa-viewer-aside" aria-label="About this input">
          <AnnotationsPanel
            project={project} input={input} user={user} file={file} annotations={annotations} external={external} sets={sets} about={about}
            selection={selection} edit={edit} labels={labels} drawing={drawing} ticks={ticks} copies={copies} onCopyLink={link.copy}
          />
          <section>
            <h2>Details</h2>
            <dl>
              <dt>Path</dt><dd>
                <code>{full_path(input).split(/(?<=[/\\])/).map((part, i) => <span key={i} className="qa-path-part">{part}</span>)}</code>
                {/* the why in a tooltip: the details stay a list */}
                {in_repository(input) && <p style={{ margin: '4px 0 0' }}>
                  <Tag minimal icon="git-repo" title="Relative to the folder of the project's qaboard.yaml, as it was at each run's commit. QA-Board doesn't keep these files: runs whose input wasn't committed can't be reproduced.">in the repository</Tag>
                </p>}
              </dd>
              {/* what the clock said where it was recorded: no time zone, so no "2 hours ago" */}
              {recorded_of(input)?.from === 'recorded' && <><dt>Recorded</dt><dd title="From its metadata, or what the camera wrote in the image (EXIF)">{full_date(input.recorded_at)}</dd></>}
              {recorded_of(input)?.from === 'file' && <><dt>Recorded</dt><dd title="It doesn't say when it was recorded: this is when its file was created">{full_date(input.file_created_at)} <span className={Classes.TEXT_MUTED}>(its file)</span></dd></>}
              {!!input.file_modified_at && <><dt>Modified</dt><dd title="When its file was last modified">{full_date(input.file_modified_at)}</dd></>}
              {!!input.file_owner && <><dt>Owner</dt><dd title="The account that owns its file on the server">{input.file_owner}</dd></>}
              {runs_count(input) !== null && <><dt>Runs</dt><dd>{runs_count(input).toLocaleString('en')}</dd></>}
              {/* added before any run (`qa inputs add`): its dates are when it was added */}
              {runs_count(input) === 0
                ? !!input.first_run_at && <><dt>Added</dt><dd title={full_date(input.first_run_at)}>{relative(input.first_run_at)}</dd></>
                : <>
                  {!!input.first_run_at && <><dt>First used</dt><dd title={full_date(input.first_run_at)}>{relative(input.first_run_at)}</dd></>}
                  {!!input.last_run_at && <><dt>Last used</dt><dd title={full_date(input.last_run_at)}>{relative(input.last_run_at)}</dd></>}
                </>}
            </dl>
          </section>
          {Object.keys(metadata_of(input)).length > 0 && <section>
            <h2>Metadata</h2>
            <dl>
              {Object.entries(metadata_of(input)).map(([key, value]) => <Fragment key={key}>
                <dt title={key}>{key}</dt><dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
              </Fragment>)}
            </dl>
          </section>}
          <MadeFrom project={project} input={input}/>
          <UsedToMake project={project} input={input}/>
          <Sidecars project={project} input={input}/>
          <InCollections project={project} input={input}/>
          <Batches project={project} input={input}/>
          <section>
            <h2>Recent runs</h2>
            <Runs project={project} input={input}/>
          </section>
        </aside>}
      </div>
    </Shell>
  </Overlay2>;
};
