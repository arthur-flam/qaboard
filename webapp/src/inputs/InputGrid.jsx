// A grid of inputs' thumbnails, with their names: the Inputs page and collections' pages.
// Only the rows near the screen are rendered (TanStack Virtual), pages of inputs load as users scroll.
// Opening and selecting: useTileGrid.js.
// Thumbnails the server can't make say why on their tile, and above the grid when it's the server's setup (a folder
// it doesn't read, files it doesn't find...): ThumbnailNotice, with what to do.
import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import styled from "styled-components";
import { Button, Classes, Colors, Icon, Intent, Tag } from "@blueprintjs/core";

import { Link } from "../routing/router";
import { useUser, useSiteConfig, useSharedPaths } from "../hooks/server";
import { move_focus, empty_selection, item_key } from "./gridSelection";
import { TilePick } from "./TilePick";
import { useTileGrid } from "./useTileGrid";
import { interval_words, is_box, is_interval, labels_text, region_label, region_words as place_words } from "../utils/runArea";
import { input_name, thumbnail_url, full_path, in_repository, file_kind, file_kinds } from "./api";
import { input_link } from "./address";
import { NOTHING_TO_MARK, person } from "./annotations";
import { region_icons } from "./icons";
import { folder_words, folder_details } from "./folders";
import { NearScreen, SoundPreview, TextPreview } from "./FilePreview";
import { forget_on_refresh, known_reason, reason_of } from "./noThumbnail";
import FolderPicture, { useFolder } from "./FolderPicture";
import { Callout } from "../components/headings";
import tiles from "./tiles.module.css";


const min_tile = 168;
const gap = 12;
// the name and a line of details under each thumbnail
const caption_height = 44;

// How many columns fit, and how tall rows are
export const grid_layout = width => {
  const usable = width > 0 ? width : 4 * (min_tile + gap);
  const columns = Math.max(1, Math.floor((usable + gap) / (min_tile + gap)));
  const tile = (usable - gap * (columns - 1)) / columns;
  return { columns, tile, row_height: Math.round(tile * 0.75) + caption_height + gap };
};

const Grid = styled.div`
  position: relative;
  outline: none;

  .qa-input-row {
    position: absolute;
    left: 0;
    right: 0;
    display: grid;
    gap: ${gap}px;
  }
  .qa-input-tile {
    display: flex;
    flex-direction: column;
  }
  /* a folder: the edges of the pictures under the first one */
  .qa-input-tile:has([data-folder]:not([data-folder="empty"]))::before,
  .qa-input-tile:has([data-folder]:not([data-folder="empty"]))::after {
    content: '';
    position: absolute;
    top: -3px;
    left: 5px;
    right: 5px;
    height: 2px;
    border-radius: 3px 3px 0 0;
    background: var(--qa-tile-edge, ${Colors.LIGHT_GRAY1});
    box-shadow: 0 0 0 1px rgba(17, 20, 24, 0.14);
    clip-path: inset(-1px -1px 0 -1px);
  }
  .qa-input-tile:has([data-folder]:not([data-folder="empty"]))::after {
    top: -6px;
    left: 10px;
    right: 10px;
    opacity: 0.7;
  }
  .${Classes.DARK} & .qa-input-tile, &.${Classes.DARK} .qa-input-tile {
    --qa-tile-edge: ${Colors.DARK_GRAY5};
  }
  .qa-input-tile.qa-removed {
    opacity: 0.45;
  }
  .qa-input-tile.qa-removed .qa-input-name {
    text-decoration: line-through;
  }
  .qa-input-thumb {
    position: relative;
    flex: none;
    border-radius: 4px 4px 0 0;
    overflow: hidden;
    background: repeating-conic-gradient(rgba(143, 153, 168, 0.18) 0 25%, transparent 0 50%) 0 0 / 16px 16px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .qa-input-thumb img {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }
  .qa-input-placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    font-size: 12px;
  }
  .qa-input-crop { display: block; width: 100%; height: 100%; }
  .qa-input-badge {
    position: absolute;
    bottom: 6px;
    right: 6px;
    max-width: calc(100% - 12px);
  }
  /* what's said of the whole input. Quiet: next to the badges, over any image */
  .qa-input-labels {
    position: absolute;
    bottom: 6px;
    left: 6px;
    max-width: calc(100% - 68px);
    box-sizing: border-box;
    font-size: 11px;
    line-height: 20px;
    pointer-events: none;
    padding: 0 6px;
    overflow: hidden;
    border-radius: 3px;
    background: rgba(28, 33, 39, 0.78);
    color: ${Colors.LIGHT_GRAY5};
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .qa-input-crop-label {
    max-width: 100%;
  }
  /* the inputs of the previous filters, while the next ones load */
  &.qa-grid-busy {
    opacity: 0.55;
    transition: opacity 150ms 150ms;
  }
  .qa-input-caption {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    height: ${caption_height}px;
    padding: 0 8px;
    box-sizing: border-box;
  }
  .qa-input-name {
    font-size: 13px;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  a.qa-input-name {
    align-self: flex-start;
    max-width: 100%;
    color: inherit;
  }
  .qa-input-tile:hover a.qa-input-name {
    text-decoration: underline;
    text-decoration-color: ${Colors.GRAY3};
    text-underline-offset: 3px;
  }
  a.qa-input-name:hover {
    color: var(--qa-link, ${Colors.BLUE3});
  }
  .qa-input-meta {
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`;

// Thumbnails that failed: try again? Yes when the server was busy (503: too many being made), overloaded or restarting
// (502, 504), or the network failed, and when asking again worked (it's in the browser's cache now). Not on 404s
// or 403s, which are in the browser's cache: asking again is free.
// {retry, reason, detail, error, status}: why there is no preview, in the server's words (`error`) when it said
export const thumbnail_retry = async (url, attempt, max_attempts = 4) => {
  if (attempt >= max_attempts) return { retry: false, reason: 'busy' };
  try {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (response.ok || [502, 503, 504].includes(response.status)) return { retry: true };
    // not JSON (a proxy's page, an older server without the route): the status is all we know
    const body = await response.json().catch(() => ({}));
    return {
      retry: false,
      reason: body?.reason ?? (response.status === 403 ? 'forbidden' : 'unknown'),
      detail: body?.detail ?? null,
      ...(body?.is_folder === true ? { is_folder: true, ...(body.folder?.kind ? { folder: body.folder } : {}) } : {}),
      error: typeof body?.error === 'string' ? body.error : null,
      status: response.status,
    };
  } catch {
    return { retry: true };
  }
};

// A new URL to try again: browsers don't reload the same src
export const attempt_url = (url, attempt) => attempt > 0 ? `${url}${url.includes('?') ? '&' : '?'}attempt=${attempt}` : url;
// How long to wait before the attempt after this one
export const retry_delay_ms = attempt => 1000 * (attempt + 1);

// What the server says, in words: the placeholder's text and its tooltip
export const no_preview_reasons = {
  'not-listable': ['Folder not readable', 'QA-Board reads only its storage and its data folders: admins add this one in Admin → Storage → Data folders.'],
  not_a_file: ['In the repository', 'This input is in the project’s repository (its database is relative): the server doesn’t read it.'],
  missing_file: ['File not found', 'The server can’t find this file: it was deleted or moved, or its folder isn’t mounted.'],
  no_thumbnail: ['No preview', 'The server has no decoder for this format: admins can add one.'],
  thumbnail_failed: ['Preview failed', 'The decoder of this format failed on this file: the server tries again in a few minutes.'],
  unreachable: ['Not on the server', 'The server doesn’t see this folder: it can’t make a preview.'],
  forbidden: ['Not allowed', 'You can’t read this file.'],
  input_not_found: ['Not visible here', 'No run of this project used this input, and none of its collections has it.'],
  busy: ['No preview yet', 'The server is busy making thumbnails: reload later.'],
};
// Where people don't open the server's folders, it reads none of their inputs (but its data folders): that's expected,
// and runs send previews instead (backend/inputs/previews.py). Then no reason about its folders, nor what to do
export const not_read_here = (problem, { shared_paths = true } = {}) => !shared_paths && ['not-listable', 'unreachable'].includes(problem?.reason);
// [the placeholder's text, its tooltip]: the server's words when it says
export const reason_icon = reason => ({ 'not-listable': 'lock', forbidden: 'lock', missing_file: 'search', unreachable: 'offline', not_a_file: 'git-repo', thumbnail_failed: 'warning-sign' })[reason] ?? 'media';
export const no_preview_words = (problem, { shared_paths = true } = {}) => {
  if (not_read_here(problem, { shared_paths })) return ['No preview', 'Runs send a preview when they use this input.'];
  const [text, why] = no_preview_reasons[problem?.reason] ?? ['No preview', problem?.status ? `The server answered HTTP ${problem.status}.` : 'The server can’t make a preview of this file.'];
  return [text, problem?.error ?? why];
};
// Who sees the notice above the grid, by reason. Most are about the server's setup: only admins can change it, and
// a warning about other people's files is noise for everyone else (the tiles still say why, in their tooltip).
// Files not found: anyone can "Check files" (it hides the deleted ones). Never: the input's own format, a busy
// server, folders the server doesn't see (expected: the list hides them, but in the viewer's home folder), and inputs
// of the repository (the server never reads them: their tiles say "in the repository").
const reasons_for_everyone = ['missing_file'];
const reasons_for_nobody = ['no_thumbnail', 'busy', 'unreachable', 'not_a_file'];
export const notice_shows = (reason, { admin = false, shared_paths = true } = {}) => !reasons_for_nobody.includes(reason)
  && !not_read_here({ reason }, { shared_paths }) && (admin || reasons_for_everyone.includes(reason));
const extension = path => /\.([A-Za-z0-9]+)$/.exec(path ?? '')?.[1];

const shown_kinds = {
  audio: ['Audio', 'Open it to listen to it, with its waveform and spectrogram.'],
  video: ['Video', 'Open it to play it.'],
  text: ['Text', 'Open it to read it.'],
};
// A file the viewer opens though there's no picture of it: how it starts, else what it is. Not a problem
const FileTile = ({ project, input, placeholder: said_instead, onUnread }) => {
  const kind = file_kind(input.path), format = extension(input.path);
  const [label, hint] = shown_kinds[kind];
  const said = format ? `${label} · .${format}` : label;
  const placeholder = said_instead ?? <span className={`qa-input-placeholder ${Classes.TEXT_MUTED}`} title={hint} data-reason="no_thumbnail" data-kind={kind}>
    <Icon icon={file_kinds[kind].icon} size={20}/>
    {said}
  </span>;
  if (kind === 'text') return <TextPreview project={project} input={input} onUnread={onUnread}>{placeholder}</TextPreview>;
  if (kind === 'audio') return <SoundPreview project={project} input={input} label={said} onUnread={onUnread}>{placeholder}</SoundPreview>;
  return placeholder;
};

// What the server answers about them: not asked
const in_the_repository = { reason: 'not_a_file' };

// A thumbnail, or a placeholder that says why there is none (the server's reason).
// Not asked for when the server said there's surely none (`thumbnail_url: null`), unless the file can't be read: its answer says why.
// When the server is busy (503), it tries again a few times, a bit later each time.
// `project`: the one the input is seen from (the server checks it sees the input).
// `onProblem(input, problem)`: told why, {reason, detail, error, status}, when there is no preview.
// `placeholder`: shown when there's no picture nor preview, instead of why.
// `about_folder`: for folder inputs, says what the folder is and goes through its frames (false where it's too small).
export const Thumbnail = ({ project, input, size = 256, alt = '', onProblem, about_folder = true, badge_id, placeholder: said_instead }) => {
  const shared_paths = useSharedPaths();
  const queryClient = useQueryClient();
  const url = thumbnail_url(project, input, size);
  const [failed, setFailed] = useState(() => known_reason(url) ?? (input?.thumbnail_url === null && in_repository(input) ? in_the_repository : null));
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [unread, setUnread] = useState(false);
  const folder = useFolder(attempt_url(url, attempt), about_folder && loaded && !file_kind(input?.path));
  const onError = async () => {
    forget_on_refresh(queryClient);
    const { retry, ...problem } = await reason_of(url, () => thumbnail_retry(url, attempt));
    if (retry) setTimeout(() => setAttempt(a => a + 1), retry_delay_ms(attempt));
    else setFailed(problem);
  };
  useEffect(() => {
    if (failed) onProblem?.(input, failed);
    // oxlint-disable-next-line react/exhaustive-deps -- when it's known
  }, [failed]);
  const kind = file_kind(input?.path);
  if (!failed && !unread && input?.thumbnail_url === null && (kind === 'text' || kind === 'audio')) return <NearScreen>
    <FileTile project={project} input={input} placeholder={said_instead} onUnread={() => setUnread(true)}/>
  </NearScreen>;
  if (failed) {
    const [text, why] = no_preview_words(failed, { shared_paths });
    const { reason } = failed;
    const not_read = not_read_here(failed, { shared_paths });
    const format = reason === 'no_thumbnail' && extension(input?.path);
    if (reason === 'no_thumbnail' && failed.is_folder) {
      // frames without a decoder, files, nothing: what the folder is, all the same
      const { folder } = failed;
      const frames = !['files', 'empty', 'unreadable'].includes(folder?.kind) && folder?.format;
      return <span
        id={badge_id} className={`qa-input-placeholder ${Classes.TEXT_MUTED}`} data-reason={reason} data-kind="folder" data-folder={folder?.kind ?? 'files'}
        title={!folder ? 'A folder without images: open it to see its files.' : frames ? `${folder_details(folder)}. The server has no decoder for ${frames}: admins can add one.` : folder_details(folder)}
      >
        <Icon icon={folder?.kind === 'empty' ? 'folder-open' : 'folder-close'} size={20}/>
        {(folder && folder_words(folder)) ?? 'Folder'}{frames ? ` · ${frames}` : ''}
      </span>;
    }
    if (reason === 'no_thumbnail' && shown_kinds[kind]) return <FileTile project={project} input={input} placeholder={said_instead}/>;
    if (said_instead) return said_instead;
    return <span className={`qa-input-placeholder ${Classes.TEXT_MUTED}`} title={why} data-reason={reason}>
      <Icon icon={not_read ? 'media' : reason_icon(reason)} size={20}/>
      {format ? `No preview for .${format}` : text}
    </span>;
  }
  // the same element in both cases: a folder's picture doesn't load again once we know that it's one
  const image = <img src={attempt_url(url, attempt)} alt={alt} loading="lazy" decoding="async" draggable={false} onError={onError} onLoad={() => setLoaded(true)}/>;
  if (!about_folder) return image;
  return <FolderPicture url={url} folder={folder} badge_id={badge_id}>{image}</FolderPicture>;
};

// The server's setup, in words, when it didn't say (an older server, a proxy's error page)
const setup_problems = {
  thumbnail_failed: 'A thumbnail decoder failed on these files: out of memory on big images, corrupt files, or a bug in a site’s decoder (the backend’s logs have the error).',
  'not-listable': 'QA-Board reads only its storage and the data folders admins add (Admin → Storage → Data folders).',
  missing_file: 'The server can’t find these files: they were deleted or moved, or their folder isn’t mounted.',
  not_a_file: 'Their database isn’t an absolute path, so the server can’t find the files.',
  forbidden: 'You can’t read these files.',
  input_not_found: 'No run of this project used these inputs, and none of its collections has them.',
};
const problem_words = problem => problem.error
  ?? setup_problems[problem.reason]
  ?? `The server answered HTTP ${problem.status ?? '?'} without saying why: is the backend as recent as the web app, and does the proxy send /api/ to it?`;

// {reason: {count, problem, input}}: the thumbnails that failed, by why, most first, those `admin` or not sees
// (notice_shows). `problems`: input id => problem
export const summarize_problems = (problems, { admin = false, shared_paths = true } = {}) => {
  const by_reason = new Map();
  for (const { input, problem } of problems.values()) {
    if (!notice_shows(problem.reason, { admin, shared_paths })) continue;
    const key = `${problem.reason}:${problem.detail ?? ''}:${problem.status ?? ''}`;
    const entry = by_reason.get(key) ?? { count: 0, problem, input };
    entry.count++;
    by_reason.set(key, entry);
  }
  return [...by_reason.values()].sort((a, b) => b.count - a.count);
};

const plural_thumbnails = n => `${n.toLocaleString('en')} thumbnail${n === 1 ? '' : 's'}`;

// Above the grid, once thumbnails fail because of the server's setup: why, an example, and what to do. The tiles say it
// too, one by one, in a tooltip that nobody finds. `onCheckFiles`: when files aren't found, checks them all ("Check
// files" on the Inputs page): the deleted ones are then hidden.
export const ThumbnailNotice = ({ problems, onCheckFiles }) => {
  const user = useUser();
  const { docs_root = '/' } = useSiteConfig() ?? {};
  const shared_paths = useSharedPaths();
  const [dismissed, setDismissed] = useState(false);
  const summary = summarize_problems(problems, { admin: !!user?.is_admin, shared_paths });
  if (dismissed || summary.length === 0) return null;
  const [main, ...others] = summary;
  const total = summary.reduce((n, s) => n + s.count, 0);
  const { reason, detail } = main.problem;
  const about_folders = reason === 'not-listable' && detail !== 'server_folder';
  return <Callout
    intent={Intent.WARNING}
    icon={reason === 'not-listable' || reason === 'forbidden' ? 'lock' : 'media'}
    title="Thumbnails can’t be shown"
    role="status"
    style={{ position: 'relative', paddingRight: 36 }}
  >
    <p style={{ margin: '0 0 4px' }}>{problem_words(main.problem)}</p>
    <p className={Classes.TEXT_MUTED} style={{ margin: 0, wordBreak: 'break-all' }}>
      {plural_thumbnails(total)} so far{main.count < total ? `, ${main.count.toLocaleString('en')} for this reason` : ''}, e.g. <code>{full_path(main.input)}</code>
    </p>
    {others.length > 0 && <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
      {others.map(o => <li key={`${o.problem.reason}:${o.problem.detail}:${o.problem.status}`}>
        {o.count.toLocaleString('en')} more: {problem_words(o.problem)} e.g. <code style={{ wordBreak: 'break-all' }}>{full_path(o.input)}</code>
      </li>)}
    </ul>}
    {reason === 'missing_file' && onCheckFiles && <p style={{ margin: '6px 0 0' }}>
      <Button variant="minimal" size="small" icon="search-template" text="Check files" onClick={onCheckFiles} style={{ verticalAlign: 'baseline' }}/>{' '}
      hides the inputs whose file is gone.
    </p>}
    {about_folders && <p style={{ margin: '6px 0 0' }}>
      {/* only admins see this one (notice_shows) */}
      <Link to="/admin/storage/locations">Open the data folders</Link> · 
      <a href={`${docs_root}docs/backend-admin/storage#data-folders`} target="_blank" rel="noopener noreferrer">How data folders work</a>
    </p>}
    <Button variant="minimal" size="small" icon="cross" aria-label="Hide this message" title="Hide" onClick={() => setDismissed(true)} style={{ position: 'absolute', top: 8, right: 8 }}/>
  </Callout>;
};

// A region of the input's image (a collection's member about a crop): the SVG viewBox that shows it over the input's
// thumbnail, drawn at the input's size (the thumbnail has its aspect ratio: no pixel of the preview is needed).
// null without its size, and for some time of an input, the whole picture.
export const crop_view = (region, input) => {
  // (the input's size is known once it had a thumbnail, the region's says which one it was drawn on)
  const width = input?.image_width ?? region?.image_width, height = input?.image_height ?? region?.image_height;
  if (!region || !width || !height || !(region.w > 0) || !(region.h > 0)) return null;
  return { viewBox: `${region.x} ${region.y} ${region.w} ${region.h}`, width, height };
};
const region_words = region => [labels_text(region.annotation), [
  is_interval(region) && interval_words(region), is_box(region) ? `x ${region.x}, y ${region.y}, ${region.w}×${region.h} px` : !is_interval(region) && place_words(region),
].filter(Boolean).join(', ')].filter(Boolean).join(': ');

// The tile's image: the thumbnail, or for a crop the region of it (a bigger preview when the region is small). For some time of a
// sound or a video, the input's: its badge says when (crop_badge)
export const TileThumbnail = ({ project, input, onProblem, ...props }) => {
  const [failed, setFailed] = useState(false);
  // what's outside the region doesn't show, also where the tile's shape leaves room around it
  const clip = `qa-crop-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const view = crop_view(input?.region, input);
  if (!input?.region || !view || failed) {
    const whole = <Thumbnail project={project} input={input} onProblem={onProblem} {...props}/>;
    return is_box(input?.region)
      ? <span className="qa-input-crop-unknown" title={`A region of the input (${region_words(input.region)}): ${failed ? 'its preview failed' : "the input's size isn't known yet"}, so the whole image is shown`}>{whole}</span>
      : whole;
  }
  const small = input.region.w / view.width < 0.5 || input.region.h / view.height < 0.5;
  return <svg className="qa-input-crop" viewBox={view.viewBox} preserveAspectRatio="xMidYMid meet" role="img" aria-label={`A region of the input: ${region_words(input.region)}`}>
    <title>{`A region of the input: ${region_words(input.region)}`}</title>
    <defs><clipPath id={clip}><rect x={input.region.x} y={input.region.y} width={input.region.w} height={input.region.h}/></clipPath></defs>
    <image href={thumbnail_url(project, input, small ? 1024 : 256)} x={0} y={0} width={view.width} height={view.height} preserveAspectRatio="none" clipPath={`url(#${clip})`} onError={() => setFailed(true)}/>
  </svg>;
};

// On the tiles of collections' members about a region of their input: the labels its annotation had when the collection was saved,
// else its time, its size or its place
export const region_name = region => labels_text(region.annotation) || (is_interval(region) ? interval_words(region) : is_box(region) ? `${region.w}×${region.h}` : place_words(region));
export const crop_badge = input => input?.region
  ? <Tag icon={region_icons[input.region.type ?? 'bbox'] ?? region_icons.bbox} className="qa-input-crop-label" title={`A region of the input: ${region_words(input.region)}`}>{region_name(input.region)}</Tag>
  : null;

// On the tiles of inputs whose file the server found missing (shown with ?missing=show|only)
export const missing_badge = input => input.file_missing_since
  ? <Tag minimal intent={Intent.WARNING} icon="search" title={`Its file was missing on ${new Date(input.file_missing_since).toLocaleDateString('en', { dateStyle: 'medium' })}`}>file missing</Tag>
  : null;

// The labels of the whole input. "Nothing to mark" is a badge
const WholeLabels = ({ labels, disagreements, id }) => {
  // people of one set don't say the same: not one person's labels
  if (disagreements?.length > 0) {
    const words = [...new Set(disagreements[0].said.map(one => one.labels.join(', ')))].join(' ≠ ');
    const who = disagreements.flatMap(({ said }) => said.map(({ user, labels }) => `${person(user) ?? 'Someone who left'}: ${labels.join(', ')}`)).join('\n');
    return <span className="qa-input-labels" id={id} title={`People disagree\n${who}`}>{words}<span className="qa-sr-only">, people disagree</span></span>;
  }
  const said = (labels ?? []).filter(label => label !== NOTHING_TO_MARK);
  if (said.length === 0) return null;
  return <span className="qa-input-labels" id={id} title={said.join(', ')}>{said.join(', ')}</span>;
};

// "/data/captures/night/street/1.raw" => "night/street": the end of its folder says where an input is
export const folder_end = folder => {
  const folders = folder.split('/').filter(part => part && part !== '.');
  return folders.length > 2 || folder.startsWith('/') ? folders.slice(-2).join('/') || folder : folder;
};
const location_label = input => folder_end(full_path(input).split('/').slice(0, -1).join('/'));
// `folder: false`: without where it is (the page says it another way)
export const default_input_meta = (input, { folder = true } = {}) => [
  // relative paths: people don't guess they're in the project's repository
  in_repository(input) ? 'in the repository' : null,
  // inputs added before any run: `qa inputs add`
  input.runs === 0 ? 'no runs' : input.runs !== undefined && input.runs !== null ? `${input.runs} run${input.runs === 1 ? '' : 's'}` : null,
  folder ? location_label(input) : null,
].filter(Boolean).join(' · ');

// The rows of useTileGrid.js
const rows_of = (width, count) => {
  const { columns, tile, row_height } = grid_layout(width);
  return {
    columns, tile,
    rows: Math.ceil(count / columns),
    height_of: () => row_height,
    row_of: index => Math.floor(index / columns),
    // a few more below, before users get there
    range_of: (first, last) => [first * columns, (last + 3) * columns],
    move: (index, key) => move_focus(index, key, { count, columns }),
  };
};

// `count`: how many inputs (some may not be loaded yet), `item_at(index)`: an input, undefined until loaded.
// `loadMore(last, first)`: asks for those in view. `removed`: ids shown as removed (edit mode).
// `project`: the one the inputs are seen from, for their thumbnails.
// `picture`: what draws a tile's input, TileThumbnail's props.
// `selection`, `onSelectionChange`, `onSelectRange`, `onSelectAll`: useGridSelection.js `grid`. `picking`: people are here to select, the boxes show on every tile.
// `onHover(input)`: the pointer comes on a tile, it returns what to call when it leaves (preload.js).
// `viewed`: the index of the one open over the page: its tile is in view, for when people come back. `grid_ref`: for focus_grid.
// `onCheckFiles`: offered when thumbnails say files are missing (ThumbnailNotice).
// Without `onSelectionChange`, they only open
export const InputGrid = ({
  count, item_at, loadMore, selection = empty_selection, onSelectionChange, onSelectRange, onSelectAll, picking, onOpen, removed, badge, meta = default_input_meta,
  label = 'Inputs', project, busy = false, viewed = null, onCheckFiles, onHover, picture: Picture = TileThumbnail, grid_ref,
}) => {
  // like useTileGrid
  "use no memo";
  const grid_id = useId();
  // input id => {input, problem}: the thumbnails the server didn't make, for the notice above the grid. Tiles come and go
  // as users scroll: by id, each counts once
  const [problems, setProblems] = useState(() => new Map());
  const onProblem = (input, problem) => {
    // known: its file was found missing, and its tile says so (missing_badge)
    if (input.file_missing_since && problem.reason === 'missing_file') return;
    setProblems(previous => previous.has(input.id) ? previous : new Map(previous).set(input.id, { input, problem }));
  };
  const { layout: { columns, tile }, visible, has_selection, grid_props, tile_props, pick } = useTileGrid({
    count, item_at, layout_of: width => rows_of(width, count), loadMore, viewed, selection, onSelectionChange, onSelectRange, onSelectAll, onOpen, grid_ref,
  });
  const picture_height = Math.round(tile * 0.75);
  const leave = useRef(null);
  const onLeave = () => { leave.current?.(); leave.current = null; };

  return <>
    <ThumbnailNotice problems={problems} onCheckFiles={onCheckFiles}/>
    <Grid {...grid_props} aria-label={label} aria-busy={busy || undefined} className={[(has_selection || picking) && tiles.selecting, busy && 'qa-grid-busy'].filter(Boolean).join(' ') || undefined}>
      {visible.map(row => <div key={row.key} role="row" aria-rowindex={row.index + 1} className="qa-input-row" style={{ top: row.top, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }, (_, column) => {
          const index = row.index * columns + column;
          if (index >= count) return null;
          const input = item_at(index);
          if (!input) return <div key={`loading-${index}`} role="gridcell" aria-busy="true" aria-label="Loading" className={`${tiles.tile} qa-input-tile`}>
            <div className={`qa-input-thumb ${Classes.SKELETON}`} style={{ height: picture_height }}/>
            <div className="qa-input-caption"><span className={`qa-input-name ${Classes.SKELETON}`}>loading</span></div>
          </div>;
          const file_name = input_name(input);
          // three crops of an input have three names, like their runs. The badge shows it: the caption has little room
          const name = input.region ? `${file_name} · ${region_label(input.region)}` : file_name;
          const key = item_key(input);
          const is_removed = removed?.has(key);
          const tile_badge = is_removed ? <Tag intent="danger">removed</Tag> : badge?.(input);
          // two crops of an input are two tiles
          const tile_id = `${grid_id}-${String(key).replace(/[^\w-]/g, '-')}`;
          // the grid handles the keys (arrows, space, Enter): clicks are the pointer's way to do the same
          // oxlint-disable-next-line jsx-a11y/click-events-have-key-events
          return <div
            key={key}
            role="gridcell"
            {...tile_props(index)}
            aria-colindex={column + 1}
            aria-selected={onSelectionChange ? selection.selected.has(key) : undefined}
            aria-label={`${name}${is_removed ? ', removed' : ''}${input.annotations > 0 ? `, ${input.annotations} annotation${input.annotations === 1 ? '' : 's'}` : ''}`}
            // the rest of what it shows: what a folder has, its runs and folder, and e.g. that its file is missing
            aria-describedby={`${tile_id}-folder ${tile_id}-meta${tile_badge && !is_removed ? ` ${tile_id}-badge` : ''}${input.whole_labels?.length && !input.region ? ` ${tile_id}-labels` : ''}`}
            className={`${tiles.tile} qa-input-tile${is_removed ? ' qa-removed' : ''}`}
            title={input.path}
            onPointerEnter={onHover && (() => { leave.current = onHover(input); })}
            onPointerLeave={onHover && onLeave}
          >
            <div className="qa-input-thumb" style={{ height: picture_height }}>
              <Picture project={project} input={input} onProblem={onProblem} badge_id={`${tile_id}-folder`}/>
              {!input.region && !is_removed && <WholeLabels labels={input.whole_labels} disagreements={input.disagreements} id={`${tile_id}-labels`}/>}
              {tile_badge && <span className="qa-input-badge" id={`${tile_id}-badge`}>{tile_badge}</span>}
            </div>
            <div className="qa-input-caption">
              {/* its page: in a new tab with ctrl, as any link. Not in the tab order: Enter opens the tile */}
              {onOpen && project
                ? <a
                    className="qa-input-name" href={input_link(project, input)} tabIndex={-1}
                    onClick={event => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) event.stopPropagation();
                      else event.preventDefault();
                    }}
                  >{file_name}</a>
                : <span className="qa-input-name">{file_name}</span>}
              <span id={`${tile_id}-meta`} className={`qa-input-meta ${Classes.TEXT_MUTED}`} title={full_path(input)}>{meta(input)}</span>
            </div>
            {!!onSelectionChange && <TilePick checked={selection.selected.has(key)} label={`Select ${name}`} pick={event => pick(event, index)}/>}
          </div>;
        })}
      </div>)}
    </Grid>
  </>;
};
