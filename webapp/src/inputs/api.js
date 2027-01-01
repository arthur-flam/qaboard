// Inputs and collections (docs/design/inputs-and-collections.md, rollout 1).
// - The Inputs tab lists every input the project's runs (and its subprojects') used: /<project>/inputs
// - Collections are named, versioned lists of inputs of a project: /<project>/collections/<id>
// The API is backend/backend/api/inputs.py and collections.py, documented in backend/backend/openapi.yaml.
import { queryOptions, infiniteQueryOptions, keepPreviousData } from "@tanstack/react-query";

import { http } from "../api/http";
import { item_key } from "./gridSelection";
import { pages_of_changing } from "./pagesOfChanging";
import { path_segment, with_query } from "../routing/selection";
import { ref, is_ref } from '../publicIds';
import { is_audio } from "../viewers/fileTypes";
import { clean_days, date_kinds, describe_days, time_zone } from "./dates";
import { is_number } from "../utils/types";

// (this file isn't checked by TypeScript: these are the answers' types, for the files that are)
/** @import { BriefInput, Collection, CollectionBatch, CollectionSummary } from "../api/schema" */
import { plural_number } from "../utils/plural";
import { server_path_of } from "../utils/paths";
import { is_box } from "../utils/runArea";


// -- Inputs

// What the Inputs page asks for, from its URL: ?q=&folder=&database=&meta=&live=0&missing=show|only&unreachable=show|only&origin=runs&sort=path
// and by annotations, annotations of inputs in sets (docs/rfcs/input-annotations.md): &annotation_set=<id>&label=<label>&has_annotations=1, or those without: &without_annotations=1
// `folder`: a folder of the inputs' full paths (/data/night), `meta`: filters on their metadata (JSON in the URL), each
// key {key: [values]} (any of them, compared as text), {key: {not: [values]}} (none of them: the inputs without the key
// stay) or {key: {min, max}} (numbers in the range, inclusive; a bound can be null)
// `recorded`, `modified`: when, as ranges of days, 2025-03-01..2025-03-31 (dates.js)
export const inputs_defaults = { q: '', folder: '', database: '', meta: {}, recorded: '', modified: '', live: true, missing: 'hide', unreachable: 'hide', origin: '', sort: 'last_run', annotation_set: '', label: '', has_annotations: false, without_annotations: false, kind: '' };
// What clears them, in the address. Not the sort, nor what the page hides (missing, unreachable, live)
export const no_inputs_filters = { q: '', folder: '', database: '', meta: '', recorded: '', modified: '', origin: '', annotation_set: '', label: '', has_annotations: '', without_annotations: '', kind: '', ask: '', similar: '' };
// where inputs come from: 'runs', those made from runs (exported files saved as a collection), or '' for all
export const origin_filters = ['', 'runs'];
// what to do with the inputs whose file the server found missing (Input.file_missing_since): hide them, show them, only them
export const missing_filters = ['hide', 'show', 'only'];
// ...and with those "not on the server": in a folder it doesn't see (not mounted in its container, not a data folder).
// Hidden too, but the viewer's own home folder. The server shows them by default (for scripts): we always say.
export const unreachable_filters = missing_filters;
export const inputs_sorts = [
  { value: 'last_run', label: 'Last used', title: 'The inputs runs used most recently first' },
  { value: 'first_run', label: 'Newest', title: 'The inputs first used, or added, most recently first' },
  { value: 'recorded', label: 'Recorded last', title: 'The inputs recorded most recently first: by the date of their file or first run when they don’t say' },
  { value: 'modified', label: 'Modified last', title: 'The inputs whose file was modified most recently first, those without the date last' },
  { value: 'owner', label: 'File owner', title: 'By the name of who owns the file, the most recently used first for each, those without a known owner last' },
  { value: 'runs', label: 'Most runs', title: 'The inputs with the most runs first' },
  { value: 'path', label: 'Path, A to Z', title: 'In alphabetical order of their full path' },
  { value: 'path_desc', label: 'Path, Z to A', title: 'In reverse alphabetical order of their full path' },
  { value: 'name', label: 'File name', title: 'In alphabetical order of their file name, whatever their folder' },
];
// ...and by a key of their metadata: "meta:iso" (lowest first), "meta_desc:iso" (highest first). Numbers, also written
// as text, in their order; the inputs without the key last.
export const meta_sort = (key, descending = false) => `${descending ? 'meta_desc' : 'meta'}:${key}`;
// "meta_desc:iso" => {key: "iso", descending: true}, null for the other sorts
export const parse_meta_sort = sort => {
  const match = /^(meta|meta_desc):(.+)$/s.exec(sort ?? '');
  return match ? { key: match[2], descending: match[1] === 'meta_desc' } : null;
};
export const sort_label = sort => {
  const meta = parse_meta_sort(sort);
  return meta ? `${meta.key}, ${meta.descending ? 'highest' : 'lowest'} first` : inputs_sorts.find(s => s.value === sort)?.label ?? sort;
};
const is_sort = sort => inputs_sorts.some(s => s.value === sort) || !!parse_meta_sort(sort);

const text = value => typeof value === 'string' ? value : '';
// a metadata filter that leaves values out: {not: [values]}
export const is_excluded = filter => !!filter && typeof filter === 'object' && !Array.isArray(filter) && 'not' in filter;
// a metadata filter on the words of the values: {text: 'tunnel -rain'} (text_terms in backend/backend/inputs/collections.py)
export const is_text = filter => !!filter && typeof filter === 'object' && !Array.isArray(filter) && 'text' in filter;
// a metadata filter that is a range, {min, max}, not a list of values
export const is_range = filter => !!filter && typeof filter === 'object' && !Array.isArray(filter) && !is_excluded(filter) && !is_text(filter);
// {min: 200} => {min: 200, max: null}; null without any bound
const clean_range = range => {
  const min = is_number(range.min) ? range.min : null;
  const max = is_number(range.max) ? range.max : null;
  return min === null && max === null ? null : { min, max };
};
// '{"weather":["rain"]}' => {weather: ["rain"]}: values as text, like the server compares them; ranges as they are
export const parse_meta = value => {
  if (value && typeof value === 'object') return clean_meta(value);
  try {
    return clean_meta(JSON.parse(text(value) || '{}'));
  } catch {
    return {};
  }
};
const clean_values = values => (Array.isArray(values) ? values : [values])
  .filter(v => v !== null && v !== undefined).map(v => typeof v === 'string' ? v : JSON.stringify(v));
const clean_excluded = filter => {
  const values = clean_values(filter.not);
  return values.length > 0 ? { not: values } : null;
};
// the server's limit
export const max_meta_text = 200;
const clean_text = filter => {
  const words = text(filter.text).slice(0, max_meta_text).trim();
  // a "-" or quotes alone: people are typing, it's no filter for the server either
  return words.replace(/(^|\s)-?"{0,2}(?=\s|$)/g, '') ? { text: words } : null;
};
const clean_filter = filter => is_excluded(filter) ? clean_excluded(filter) : is_text(filter) ? clean_text(filter)
  : is_range(filter) ? clean_range(filter) : clean_values(filter);
const clean_meta = meta => !meta || typeof meta !== 'object' || Array.isArray(meta) ? {} : Object.fromEntries(Object.entries(meta)
  .map(([key, filter]) => [key, clean_filter(filter)])
  .filter(([key, filter]) => key && filter && (!Array.isArray(filter) || filter.length > 0)));
// ...and back, for the URL and the API: '' without filters
export const stringify_meta = meta => Object.keys(clean_meta(meta)).length ? JSON.stringify(clean_meta(meta)) : '';
// a value to keep, added or removed (it replaces a range or left-out values on the key)
export const toggle_meta = (meta, key, value) => {
  const values = Array.isArray(meta[key]) ? meta[key] : [];
  const next = values.includes(value) ? values.filter(v => v !== value) : [...values, value];
  return clean_meta({ ...meta, [key]: next });
};
// a value to leave out, added or removed (it replaces a range or kept values on the key)
export const exclude_meta = (meta, key, value) => {
  const values = is_excluded(meta[key]) ? meta[key].not : [];
  const next = values.includes(value) ? values.filter(v => v !== value) : [...values, value];
  return clean_meta({ ...meta, [key]: { not: next } });
};
// the key's kept values become the ones left out, and back: "all but these"
export const invert_meta = (meta, key) => {
  const filter = meta[key];
  if (is_excluded(filter)) return clean_meta({ ...meta, [key]: filter.not });
  return Array.isArray(filter) ? clean_meta({ ...meta, [key]: { not: filter } }) : clean_meta(meta);
};
// the words the key's values have (they replace its other filters), '' to remove its filter
export const set_meta_text = (meta, key, words) => clean_meta({ ...meta, [key]: { text: words } });
// the key's range, {min, max} (null: no bound), or null to remove its filter
export const set_meta_range = (meta, key, range) => clean_meta({ ...meta, [key]: range ? { min: range.min ?? null, max: range.max ?? null } : [] });

// 2545.123 => "2,545.12", 0.000123 => "0.000123": numbers short enough for the sidebar
export const format_number = n => !is_number(n) ? '' : Math.abs(n) >= 1 || n === 0
  ? n.toLocaleString('en-US', { maximumFractionDigits: 2 })
  : Number(n.toPrecision(3)).toString();
// a key's filter in words: "weather rain or snow", "weather not rain or snow", 'scene contains "tunnel"', "iso 200 to 800", "iso ≥ 200"
export const describe_meta = (key, filter) => {
  if (is_excluded(filter)) return `${key} not ${filter.not.join(' or ')}`;
  if (is_text(filter)) return `${key} contains "${filter.text}"`;
  if (!is_range(filter)) return `${key} ${filter.join(' or ')}`;
  const { min, max } = filter;
  if (min !== null && max !== null) return min === max ? `${key} ${format_number(min)}` : `${key} ${format_number(min)} to ${format_number(max)}`;
  return min !== null ? `${key} ≥ ${format_number(min)}` : `${key} ≤ ${format_number(max)}`;
};

// Where people don't open the server's folders (`shared_paths`, useSharedPaths), inputs are on the team's storage, out of
// the server's reach, and that's normal: all are shown, and the page doesn't offer the filter
export const inputs_defaults_of = ({ shared_paths = true } = {}) => shared_paths ? inputs_defaults : { ...inputs_defaults, unreachable: 'show' };

export const inputs_filters_from_query = (query, { shared_paths = true } = {}) => ({
  q: text(query.q),
  folder: normalize_folder(text(query.folder)),
  database: text(query.database),
  meta: parse_meta(query.meta),
  recorded: clean_days(query.recorded),
  modified: clean_days(query.modified),
  live: query.live !== '0' && query.live !== 'false',
  missing: missing_filters.includes(query.missing) ? query.missing : inputs_defaults.missing,
  unreachable: shared_paths && unreachable_filters.includes(query.unreachable) ? query.unreachable : inputs_defaults_of({ shared_paths }).unreachable,
  origin: origin_filters.includes(query.origin) ? query.origin : inputs_defaults.origin,
  sort: is_sort(query.sort) ? query.sort : inputs_defaults.sort,
  // a set's integer or public id
  annotation_set: /^(\d+|[a-z2-7]{16})$/.test(text(query.annotation_set)) ? text(query.annotation_set) : '',
  label: text(query.label),
  // no input passes both: without wins, it's what a link "to annotate" says
  has_annotations: (query.has_annotations === '1' || query.has_annotations === 'true') && query.without_annotations !== '1',
  without_annotations: query.without_annotations === '1',
  // kinds of files: text,audio
  kind: text(query.kind).split(',').filter(kind => Object.hasOwn(file_kinds, kind)).join(','),
  // smart search (servers with an embeddings service, `smart_search` in /api/v1/config): the inputs that match, by what
  // they show (`ask`, a text) or by how much they look like an input (`similar`, its id), the most similar first
  ask: text(query.ask),
  similar: text(query.similar),
});
// Whether the list is ranked by smart search: the sort doesn't apply then
export const is_smart = filters => !!(filters?.ask?.trim() || filters?.similar);
// Text typed in the smart search box that's a path or a file's name, not a description of images: a slash, an
// extension, or one word with digits (IMG_0042, frame-001). The page offers to search the paths instead.
export const looks_like_path = text => {
  const t = (text ?? '').trim();
  if (!t) return false;
  if (/[/\\]/.test(t) || /\.[a-z0-9]{2,5}$/i.test(t)) return true;
  return !/\s/.test(t) && /\d/.test(t) && /^[\w.-]+$/.test(t);
};

// Pages of inputs: the grid loads them as users scroll
export const inputs_page_size = 200;
// (servers give up to 5,000)
const most_inputs = 1000;

// The parameters of GET /inputs: only those that aren't the defaults, so that equal filters share their cache
export const inputs_params = (project, { q, folder, database, meta, recorded, modified, live, missing, unreachable, origin, sort, annotation_set, label, has_annotations, without_annotations, kind, ask, similar } = {}) => ({
  project,
  // a Windows path, or one between quotes, as the server has it
  q: q?.trim() ? server_path_of(q.trim()) : undefined,
  folder: folder || undefined,
  database: database || undefined,
  meta: stringify_meta(meta) || undefined,
  recorded: recorded || undefined,
  modified: modified || undefined,
  // the days of the files' and runs' dates are the viewer's
  tz: recorded || modified ? time_zone() : undefined,
  live: live === false ? 0 : 1,
  missing: missing && missing !== 'hide' ? missing : undefined,
  // the server's default is to show them: hidden unless said
  unreachable: unreachable === 'show' ? undefined : unreachable || 'hide',
  origin: origin || undefined,
  sort: ask?.trim() || similar ? undefined : sort || inputs_defaults.sort,
  ask: ask?.trim() || undefined,
  similar: ask?.trim() ? undefined : similar || undefined,
  annotation_set: annotation_set || undefined,
  label: label || undefined,
  has_annotations: has_annotations ? 1 : undefined,
  without_annotations: without_annotations ? 1 : undefined,
  kind: kind || undefined,
});

// "Check files": whether the files of the inputs that match the filters are still there, a chunk per request (POST
// /inputs/check-files). {checked, found, missing, unknown, marked, cleared, after, done, unreachable: [{folder, count}]}
export const checkFiles = async (project, filters, after = 0, { signal } = {}) => {
  const { missing: _, sort: __, unreachable: ___, ask: ____, similar: _____, ...params } = inputs_params(project, filters);
  return (await http.post('/api/v1/inputs/check-files', { after }, { params, signal })).data;
};

// The answers of every chunk, added up
export const add_checks = (total, chunk) => {
  const unreachable = new Map((total?.unreachable ?? []).map(u => [u.folder, u.count]));
  for (const { folder, count } of chunk.unreachable ?? []) unreachable.set(folder, (unreachable.get(folder) ?? 0) + count);
  const sum = key => (total?.[key] ?? 0) + (chunk[key] ?? 0);
  return {
    checked: sum('checked'), found: sum('found'), missing: sum('missing'), unknown: sum('unknown'), marked: sum('marked'), cleared: sum('cleared'),
    hidden_folders: sum('hidden_folders'), folders_back: sum('folders_back'),
    after: chunk.after, done: chunk.done,
    unreachable: [...unreachable].map(([folder, count]) => ({ folder, count })).sort((a, b) => b.count - a.count).slice(0, 5),
  };
};

// {inputs: [Input]}, by pages (each Input has `annotations`: how many annotations it has in the sets shown), without what the server counts (facets=0: total, folders and metadata are null): counting
// reads every matching input's metadata, seconds for 60k inputs, when a page takes 0.1 s. The page shows the inputs at
// once and asks for the counts apart (facetsQuery).
// (older servers can have a total on the first page)
export const inputsQuery = (project, filters) => {
  const params = inputs_params(project, filters);
  return infiniteQueryOptions({
    queryKey: ['inputs', project, { ...params, project: undefined }],
    ...pages_of_changing({
      rows: 'inputs', page_size: inputs_page_size, most: most_inputs,
      ask: async (offset, limit, { signal }) => {
        const { data } = await http.get('/api/v1/inputs', { params: { ...params, facets: 0, limit, offset }, signal });
        return { ...data, inputs: data?.inputs ?? [] };
      },
    }),
    enabled: !!project,
    staleTime: 60 * 1000,
    // other filters: the list shown stays until the next one is there, so the page doesn't jump (isPlaceholderData)
    placeholderData: keepPreviousData,
  });
};

// The next input to annotate: the first that has no annotations (in the set filtered by), or null
/** @type {(project: string, filters: any) => Promise<BriefInput | null>} */
export const fetchNextToAnnotate = async (project, filters) =>
  (await http.get('/api/v1/inputs', { params: { ...inputs_params(project, { ...filters, without_annotations: true }), facets: 0, limit: 1 } })).data?.inputs?.[0] ?? null;

// ...of a collection's latest version, in its order. `filters`: as its page's address says them
/** @type {(project: string, id: any, filters: any) => Promise<BriefInput | null>} */
export const fetchNextInCollection = async (project, id, filters) =>
  (await http.get(`/api/v1/collections/${id}/inputs`, { params: { ...filters, without_annotations: 1, project, limit: 1 } })).data?.inputs?.[0] ?? null;

// The metadata of what the filters match: {metadata: [facets], dates: {recorded, modified}, total} (`inputs` is empty),
// the slowest to count. A date: {count, unknown, days: [[day, count]], estimated?: {file, run}}, counted without its own filter.
// The count and the folders are asked for apart (foldersQuery), and come sooner. The previous filters' stay shown
// while it loads.
// `stale`: the server counted with what it had while it counts the project's inputs again (they changed since: seconds
// for millions of values). We ask again until it's done, a few times at most.
export const stale_refetch_ms = 2000;
export const max_stale_refetches = 15;
export const refetch_while_stale = query =>
  query.state.data?.stale && query.state.dataUpdateCount <= max_stale_refetches ? stale_refetch_ms : false;
export const facetsQuery = (project, filters) => {
  // of every match: not ranked by smart search
  const params = { ...inputs_params(project, filters), sort: undefined, ask: undefined, similar: undefined, facets: 'metadata', tz: time_zone(), limit: 1 };
  return queryOptions({
    queryKey: ['inputs', project, 'facets', { ...params, project: undefined }],
    queryFn: async ({ signal }) => (await http.get('/api/v1/inputs', { params, signal })).data,
    enabled: !!project,
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: refetch_while_stale,
  });
};

// The folders in `folder` ('' for all the inputs' folders) that have inputs matching the other filters:
// {root, location, folders: [{folder, name, count}], here, total}, for the tree of folders, which asks for each folder
// users open, and for the page's count (the folder shown). `location`: the deepest folder all of them are in (chains of single folders are skipped).
export const foldersQuery = (project, filters, folder) => {
  const params = { ...inputs_params(project, { ...filters, folder }), sort: undefined, facets: 'folders', limit: 1 };
  return queryOptions({
    queryKey: ['inputs', project, 'folders', { ...params, project: undefined }],
    queryFn: async ({ signal }) => (await http.get('/api/v1/inputs', { params, signal })).data,
    enabled: !!project,
    staleTime: 60 * 1000,
    placeholderData: keepPreviousData,
  });
};
// The rows under a folder of the tree: its subfolders, named from it ("night", or "2024/night" when single folders
// were skipped); when its inputs are all in one deeper folder, that one. [{folder, name, count}]
export const folder_children = (folder, data) => {
  if (!data) return [];
  const from = normalize_folder(folder);
  const relative = path => from && path.startsWith(`${from}/`) ? path.slice(from.length + 1) : path;
  const location = normalize_folder(data.location);
  // only folders in it: a row is never its own child, whatever the server answers
  const inside = (data.folders ?? []).filter(f => !from || (f.folder !== from && f.folder.startsWith(`${from}/`)));
  if (inside.length > 0) return inside.map(f => ({ folder: f.folder, name: from ? relative(f.folder) : location ? f.name : f.folder, count: f.count }));
  return location && location !== from && location.startsWith(`${from}/`) ? [{ folder: location, name: relative(location), count: data.total ?? 0 }] : [];
};
// What the names of a folder's folders all start with, "user/results/": said once, above them. '' for a single one
export const shared_folder = names => {
  const [first = [], ...others] = names.map(name => name.split('/').slice(0, -1));
  if (others.length === 0) return '';
  let length = 0;
  while (length < first.length && others.every(parts => parts[length] === first[length])) length++;
  return length ? `${first.slice(0, length).join('/')}/` : '';
};
// Whether `folder` is `ancestor` or in it
export const in_folder = (folder, ancestor) => !!folder && (folder === ancestor || folder.startsWith(`${ancestor}/`));

// A metadata key's values that have the words of `search`, those the filter {text: search} keeps, counted with the page's filters but the key's own:
// {key, count, distinct, type, values: [{value, count}]}, for a facet: the server lists only 20 of its values
export const metadataValuesQuery = (project, filters, key, search) => {
  const params = { ...inputs_params(project, filters), sort: undefined, ask: undefined, similar: undefined, key, search };
  return queryOptions({
    queryKey: ['inputs', project, 'metadata-values', { ...params, project: undefined }],
    queryFn: async ({ signal }) => (await http.get('/api/v1/inputs/metadata-values', { params, signal })).data,
    enabled: !!project && !!key && !!search,
    staleTime: 60 * 1000,
  });
};

// The most inputs a collection's version holds: "Select all matching" selects up to that many
export const max_collection_inputs = 50000;

// The ids of every input that matches the filters, in the list's order: {ids, total, too_many, max}.
// More than max_collection_inputs: too_many, no ids (users narrow the filters).
export const fetchMatchingIds = async (project, filters, { signal } = {}) => {
  const data = (await http.get('/api/v1/inputs', { params: { ...inputs_params(project, filters), fields: 'id' }, signal })).data ?? {};
  return { ids: data.ids ?? [], total: data.total ?? null, too_many: !!data.too_many, max: data.max ?? max_collection_inputs };
};

// {regions: [{input, region}], too_many, max}: the regions annotated on every input that matches the filters, in the set and with
// the label filtered by, as a collection's members
export const matchingRegionsQuery = (project, filters) => {
  // smart search ranks the matches: it doesn't choose them
  const params = { ...inputs_params(project, filters), sort: 'path', ask: undefined, similar: undefined, fields: 'regions' };
  return queryOptions({
    queryKey: ['inputs', project, 'regions', { ...params, project: undefined }],
    queryFn: async ({ signal }) => (await http.get('/api/v1/inputs', { params, signal })).data,
    staleTime: 0,
  });
};

// What identifies a set of matching inputs (the sort only orders them)
export const filters_key = filters => JSON.stringify({ ...inputs_params('', filters), project: undefined, sort: undefined });

// The filters in words: ['search "night"', 'folder /data/night/street', 'weather rain or snow']. Not what the page
// hides by default: people didn't ask for it
// `annotation_set_name`: the name of the set filtered by, when known
export const describe_filters = ({ q, folder, database, meta, recorded, modified, missing, unreachable, origin, annotation_set, annotation_set_name, label, has_annotations, without_annotations, kind, ask, similar } = {}) => [
  ask?.trim() && `smart search "${ask.trim()}"`,
  !ask?.trim() && similar && `looking like input ${similar}`,
  q?.trim() && `search "${q.trim()}"`,
  folder && `folder ${folder}`,
  database && `database ${database}`,
  kind && kinds_words(kind.split(',')),
  ...Object.entries(clean_meta(meta)).map(([key, filter]) => describe_meta(key, filter)),
  ...date_kinds.map(({ kind, words }) => describe_days({ recorded, modified }[kind]) && `${words} ${describe_days({ recorded, modified }[kind])}`),
  without_annotations && `without annotations${label ? ` labeled "${label}"` : ''}${annotation_set ? ` in ${annotation_set_name || 'a set'}` : ''}`,
  !without_annotations && annotation_set && `annotations of ${annotation_set_name || 'a set'}`,
  !without_annotations && label && `label "${label}"`,
  has_annotations && !annotation_set && !label && 'with annotations',
  missing === 'only' && 'only inputs whose file is missing',
  unreachable === 'only' && 'only inputs not on the server',
  origin === 'runs' && 'only inputs made from runs',
].filter(Boolean);

const count_inputs = n => `${n.toLocaleString('en-US')} input${n === 1 ? '' : 's'}`;
// Where a selection of the Inputs page came from, for the notes of the version it saves (users can edit them):
//   search "night", folder night/street — 212 inputs
//   search "night" — 211 of the 212 matching inputs   (some unselected)
//   picked by hand: folder night/street — 12 inputs
//   all inputs — 212 inputs,  picked by hand — 3 inputs   (no filters)
// `matching`: the selection's {filters, count} after "Select all" (else it was picked by hand, in `filters`)
export const selection_provenance = ({ count, filters, matching }) => {
  const words = f => describe_filters(f).join(', ');
  if (matching && matching.count === count) return `${words(matching.filters) || 'all inputs'} — ${count_inputs(count)}`;
  if (matching) return `${words(matching.filters) || 'all inputs'} — ${count.toLocaleString('en-US')} of the ${count_inputs(matching.count).replace(/inputs?$/, 'matching inputs')}`;
  return `${['picked by hand', words(filters)].filter(Boolean).join(': ')} — ${count_inputs(count)}`;
};

// An input, with the runs of the project that used it (the 50 latest)
export const inputQuery = (project, id) => queryOptions({
  queryKey: ['input', id, project],
  queryFn: async ({ signal }) => (await http.get(`/api/v1/inputs/${id}`, { params: { project }, signal })).data,
  enabled: id !== undefined && id !== null && !!project,
  staleTime: 60 * 1000,
});

// {inputs}: the project's inputs with this path (in the database, if said), the latest used first; 404 without any. For addresses (address.js)
export const inputsByPathQuery = (project, path, database) => queryOptions({
  queryKey: ['inputs-by-path', project, path ?? null, database ?? null],
  queryFn: async ({ signal }) => (await http.get('/api/v1/inputs/by-path', { params: { project, path, database }, signal })).data,
  enabled: typeof path === 'string' && !!project,
  staleTime: 60 * 1000,
});

// The project the input is seen from: the server checks that it sees the input (its ids are sequential), like
// GET /inputs/<id>. 256 pixels, the grid's: no size, like the server's `thumbnail_url`.
const project_param = project => `project=${encodeURIComponent(project ?? '')}`;
export const thumbnail_url = (project, input, size = 256) => `/api/v1/inputs/${ref(input)}/thumbnail?${project_param(project)}${size === 256 ? '' : `&size=${size}`}`;
export const input_file_url = (project, input) => `/api/v1/inputs/${ref(input)}/file?${project_param(project)}`;

// Formats browsers decode: the image viewer opens their file. For the others (raw...), the server's preview.
export const is_browser_image = path => /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(path ?? '');

// The kinds the server knows, from the files' names: ?kind= of the Inputs page and of a collection's
export const file_kinds = {
  image: { icon: 'media', word: 'image', words: 'images' },
  video: { icon: 'video', word: 'video', words: 'videos' },
  audio: { icon: 'music', word: 'sound', words: 'sounds' },
  text: { icon: 'document', word: 'text', words: 'texts' },
  folder: { icon: 'folder-close', word: 'folder', words: 'folders' },
  other: { icon: 'cube', word: 'other file', words: 'other files' },
};
// "texts", "texts and sounds"
export const kinds_words = (kinds, count) => {
  const words = kinds.map(kind => count === 1 ? file_kinds[kind].word : file_kinds[kind].words);
  return words.length < 2 ? words.join() : `${words.slice(0, -1).join(', ')} ${count === 1 ? 'or' : 'and'} ${words.at(-1)}`;
};
// What kind of file an input is, for the viewer that opens it (InputViewer.jsx) and its tile's placeholder: 'image'
// (browsers decode it), 'video', 'audio', 'text', else null: the server's preview, when a decoder makes one.
// The names the run cards' viewers recognize: viewers/fileTypes.js, viewers/OutputViewer.jsx.
const video_files = /\.(mp4|m4v|mov|webm|mkv|ogv)$/i;
const text_files = /\.(txt|log|json|jsonl|ndjson|ya?ml|csv|tsv|md|xml|ini|toml|cfg|conf|srt|vtt|html?|py|c|cc|cpp|h|hpp|js|ts|sh|patch|diff)$/i;
export const file_kind = path => {
  const name = path ?? '';
  if (is_browser_image(name)) return 'image';
  if (is_audio(name)) return 'audio';
  if (video_files.test(name)) return 'video';
  if (text_files.test(name)) return 'text';
  return null;
};

// What users see and copy: "/data/night/IMG_0042.raw", the database and the path joined (like the server's full_path)
export const full_path = input => {
  if (!input) return '';
  if (input.full_path) return input.full_path;
  const database = String(input.database ?? ''), path = String(input.path ?? '');
  if (database === '' || database === '.') return path;
  return `${database.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
};

// Inputs whose database is relative ("tests/data"): in the project's repository, relative to its qaboard.yaml's
// folder, as it was at each run's commit. The server doesn't read them (no thumbnail, no file). Not "/data/...",
// "C:/...", nor "//server/share".
export const in_repository = input => {
  const path = full_path(input);
  return !!path && !/^([\\/]|[A-Za-z]:)/.test(path);
};

// Why a run's commit doesn't have its input as it is (qaboard/git.py INPUT_GIT_STATES): it can't be reproduced from it
export const input_git_labels = {
  outside: ['input outside the repository', "Its input isn't in the repository: the commit doesn't have it."],
  ignored: ['input not in git', "Its input is ignored by git (.gitignore): the commit doesn't have it."],
  untracked: ['input not committed', "Its input wasn't committed: the commit doesn't have it."],
  modified: ['input changed', "Its input had changes that weren't committed: the commit has another version of it."],
};

// "night/IMG_0042.raw" => "IMG_0042.raw"
export const input_name = input => input?.name || (input?.path ?? '').split(/[\\/]/).findLast(Boolean) || String(input?.path ?? input?.id ?? '');

// "/data/indoor/2024" => "indoor/2024": the end of a database's path says which it is
export const database_label = database => {
  const parts = String(database ?? '').split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/') || String(database ?? '');
};


// -- Folders: of the inputs' full paths (database/path)

// " /data//night/ " => "/data/night". Relative ones (links from before full paths) stay relative: "night//a/" => "night/a"
// Folders of inputs in buckets keep their URL's scheme: " s3://frames//night/ " => "s3://frames/night"
export const normalize_folder = folder => {
  const raw = String(folder ?? '').trim();
  const scheme = raw.match(/^[a-z][a-z0-9+.-]*:\/\//i)?.[0] ?? '';
  const parts = raw.slice(scheme.length).split(/[\\/]/).map(part => part.trim()).filter(Boolean).join('/');
  if (scheme) return parts ? `${scheme}${parts}` : '';
  return /^[\\/]/.test(raw) && parts ? `/${parts}` : parts;
};

// Where an input is from the folder shown: ("/data/x/night/cam0/1.png", "/data/x") => "./night/cam0", "./" in it.
// "./" says the folder shown was taken away; without one (inputs in several top folders: "/"), the full folder: "/data/x"
export const folder_from = (path, location) => {
  const parts = String(path ?? '').split('/').slice(0, -1);
  const folder = parts.join('/') || (parts.length ? '/' : '');
  const base = normalize_folder(location);
  if (!base) return folder;
  return folder === base ? './' : folder.startsWith(`${base}/`) ? `./${folder.slice(base.length + 1)}` : folder;
};

// -- Collections

// Names: 1-200 characters, segments of [A-Za-z0-9._ -] joined by "/", " night / hard " => "night/hard" (like the server)
export const max_name_length = 200;
export const normalize_name = name => String(name ?? '').split('/').map(part => part.trim().replace(/\s+/g, ' ')).filter(Boolean).join('/');
// Why a name can't be saved, else null
export const name_problem = name => {
  const normalized = normalize_name(name);
  if (!normalized) return 'Give the collection a name.';
  if (normalized.length > max_name_length) return `Names have at most ${max_name_length} characters.`;
  const wrong = [...new Set(normalized.replace(/[A-Za-z0-9._ /-]/g, ''))];
  if (wrong.length > 0) return `Names can have letters, digits, spaces, “.”, “_” and “-”, and “/” for groups, not ${wrong.map(c => `“${c}”`).join(' ')}.`;
  return null;
};

// "night/hard-cases" => ["night", "hard-cases"]
export const name_parts = name => normalize_name(name).split('/').filter(Boolean);
// The name without its groups: "hard-cases"
export const short_name = name => name_parts(name).at(-1) ?? '';
// "night / hard-cases": easier to read
export const pretty_name = name => name_parts(name).join(' / ');

// What code and batch files call a collection: "night/hard@2", or "a/b:night/hard@2" for a collection of another project
// `version`: a number, "latest", or nothing (the latest version when it's used)
export const collection_ref = (collection, version) => {
  const base = collection?.ref || (collection?.inherited ? `${collection.project}:${collection.name}` : collection?.name) || '';
  return version === undefined || version === null || version === '' ? base : `${base}@${version}`;
};

// "a/b:night/hard@2" => {project: "a/b", name: "night/hard", version: 2}. version: a number, "latest" or null
export const parse_ref = ref => {
  const match = /^(?:([^:@]+):)?([^:@]+?)(?:@(\d+|latest))?$/.exec(String(ref ?? '').trim());
  if (!match) return null;
  const [, project, name, version] = match;
  return { project: project ?? null, name: normalize_name(name), version: version === undefined ? null : version === 'latest' ? 'latest' : Number(version) };
};

export const collection_path = (project, collection, version) => `/${path_segment(project)}/collections/${typeof collection === 'object' ? ref(collection) : collection}${version ? `?version=${version}` : ''}`;
export const collection_path_with = (project, collection, query) => with_query(collection_path(project, collection), query);
export const collections_index_path = project => `/${path_segment(project)}/collections`;
// the annotations, and their sets (AnnotationsPage.jsx)
export const annotations_page_path = project => `/${path_segment(project)}/annotations`;
export const inputs_path = (project, query) => with_query(`/${path_segment(project)}/inputs`, query);

// -- Code for the collection's page. `types`: of its regions (its summary's `region_types`), `whole`: it has whole inputs too.
// Each type of region says where it is with its own keys: code that reads "xywh" of a point fails
const boxes = ['bbox', 'polygon'];
const reads_region = {
  box: region => `x, y, w, h = (${region}[key] for key in "xywh")`,
  point: region => `x, y = ${region}["x"], ${region}["y"]`,
  interval: region => `start, end = ${region}["start"], ${region}["end"]  # in seconds`,
  lines: region => `first, last = ${region}["first_line"], ${region}["last_line"]  # from 1, both included`,
};
const reader_of = type => boxes.includes(type) ? 'box' : type;
const outline_note = '# an outline has the box around it: its points are in region["points"]';
// The lines that do something with a region, by its type: `act(reader)` says what, once its place is read. With several types, a branch for each
const for_each_type = (types, act) => {
  const readers = [...new Set(types.map(reader_of))].filter(reader => reads_region[reader]);
  const lines = reader => [...(reader === 'box' && types.includes('polygon') ? [outline_note] : []), reads_region[reader]('region'), ...act(reader)];
  if (readers.length <= 1) return lines(readers[0] ?? 'box');
  return readers.flatMap((reader, i) => {
    const names = types.filter(type => reader_of(type) === reader).map(type => `"${type}"`);
    return [`${i ? 'elif' : 'if'} region["type"] ${names.length > 1 ? `in (${names.join(', ')})` : `== ${names[0]}`}:`, ...lines(reader).map(line => `    ${line}`)];
  });
};
const indented = (lines, by) => lines.map(line => `${' '.repeat(by)}${line}`);

// A run for each input, or region, that shows in QA-Board. It runs as it is: what it measures is there to be replaced.
// `project`: with it, it works in any folder
export const python_snippet = (ref, { types = [], whole = types.length === 0, project, experiment = batch_name(parse_ref(ref)?.name) } = {}) => {
  const log = metrics => `run.log_metrics({${metrics}})  # what your code measures`;
  const measured = { box: '"pixels": w * h', point: '"x": x, "y": y', interval: '"seconds": end - start', lines: '"lines": last - first + 1' };
  const of_whole = ['path = item.absolute_path', log('"bytes": path.stat().st_size')];
  const of_region = for_each_type(types, reader => [log(measured[reader])]);
  const several = of_region[0].startsWith('if ');
  const of_project = project ? ', project=project' : '';
  return [
    'import qaboard as qb', '',
    ...(project ? [`project = "${project}"`] : []),
    `collection = qb.collections.get("${ref}"${of_project})`,
    'for item in collection:',
    `    with qb.start_run(item${of_project}, experiment="${experiment}") as run:`,
    ...indented(types.length === 0 ? of_whole : [
      'path = item.absolute_path  # the whole input',
      'region = item.region',
      ...(!whole ? of_region : [
        'if region is None:', ...indented(of_whole.slice(1), 4),
        ...(several ? [`el${of_region[0]}`, ...of_region.slice(1)] : ['else:', ...indented(of_region, 4)]),
      ]),
    ], 8),
  ].join('\n');
};

// What run() does for a batch on a collection of regions
export const region_snippet = (types = ['bbox']) => {
  const readers = new Set(types.map(reader_of));
  const only = reader => readers.size === 1 && readers.has(reader);
  const act = reader => ({
    box: ['image = image.crop((x, y, x + w, y + h))'],
    interval: ['samples = samples[int(start * sample_rate):int(end * sample_rate)]'],
    lines: ['lines = lines[first - 1:last]'],
    point: ['...  # what you measure there'],
  })[reader];
  return [
    ...(only('box') ? ['from PIL import Image', ''] : []),
    'def run(context):',
    ...(only('box') ? ['    image = Image.open(context.input_path)']
      : only('interval') ? ['    samples, sample_rate = read(context.input_path)  # with your library']
      : only('lines') ? ['    lines = context.input_path.read_text().splitlines()']
      : []),
    '    if context.annotation:',
    '        region = context.annotation["region"]',
    ...indented(for_each_type(types, reader => readers.size === 1 ? act(reader) : ['...  # what you do with it']), 8),
  ].join('\n');
};

// Globs for a batch's inputs that look like this one: street/a.jpg => street/*.jpg
export const inputs_like = path => {
  const parts = String(path ?? '').split('/');
  const extension = /[^.](\.[A-Za-z0-9]+)$/.exec(parts.pop())?.[1] ?? '';
  const glob = [...parts.map(part => part.replace(/[*?[]/g, '[$&]')), `*${extension}`].join('/');
  // YAML: *.jpg would be an alias
  return /^[A-Za-z0-9_][\w./*-]*$/.test(glob) ? glob : JSON.stringify(glob);
};
// One of the project's inputs, with annotations of the set (that have the label) when there's one: for examples
export const exampleInputQuery = (project, annotation_set, label) => queryOptions({
  queryKey: ['inputs', project, 'example', annotation_set, label],
  queryFn: async ({ signal }) => (await http.get('/api/v1/inputs', { params: { ...inputs_params(project, { annotation_set, label }), facets: 0, limit: 1 }, signal })).data?.inputs?.[0] ?? null,
  enabled: !!project,
  staleTime: 5 * 60 * 1000,
});

// Whether batches look for their inputs in this database without saying it: qaboard.yaml's inputs.database (qaboard/config.py get_default_database)
export const is_default_database = (config, database) => {
  const { type, ...inputs } = config?.inputs ?? {};
  const said = inputs[type]?.database ?? inputs.database ?? '/';
  const without_slash = path => String(path ?? '').replace(/(.)[/\\]+$/, '$1');
  return (typeof said === 'object' ? Object.values(said) : [said]).some(path => without_slash(path) === without_slash(database));
};

// A batch name from a collection's: "night/hard-cases" => "hard-cases"
export const batch_name = name => (short_name(name) || 'collection').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'collection';

// A batch that runs on it, for the collection's page: in a batch file, listed in qaboard.yaml's inputs.batches.
// Collections have their own key, next to `inputs`
export const yaml_snippet = (ref, name, configurations = ['base']) => [
  `${batch_name(name)}:`,
  `  configurations: [${configurations.join(', ')}]`,
  '  collections:',
  `    - ${ref}`,
].join('\n');

export const export_yaml_url = (collection, version) => `/api/v1/collections/${ref(collection)}/export.yaml${version ? `?version=${version}` : ''}`;


// {collections: [Collection], ...}: the project's and its ancestors'.
// `covers`: how many of its inputs each comes with, for its picture (`covers`: [{input, region}]), and when it last ran (`last_run`).
// Optional, when the server says: `my_groups` ([{id, name}], the user's groups, to pin for) and `can_pin_everyone`.
export const collectionsQuery = (project, { archived = false, covers = 0 } = {}) => queryOptions({
  queryKey: ['collections', project, { archived: !!archived, ...(covers ? { covers } : {}) }],
  queryFn: /** @returns {Promise<{ collections: Collection[], my_groups?: { id: number, name: string }[], can_create?: boolean, can_pin_everyone?: boolean }>} */ async ({ signal }) => {
    const data = (await http.get('/api/v1/collections', { params: { project, archived: archived ? 1 : 0, covers: covers || undefined }, signal })).data;
    return { ...data, collections: data?.collections ?? [] };
  },
  enabled: !!project,
  staleTime: 60 * 1000,
});

// A collection, a version of it (the latest by default) and its versions
// `project`: the project users look from, the collection's or a subproject's
// `id`: its public or integer id (the page's URL has either); cached by it, as a text (collection_keys)
export const collectionQuery = (id, version, project) => queryOptions({
  queryKey: ['collection', String(id), version ? Number(version) : 'latest', project ?? null],
  queryFn: /** @returns {Promise<Collection>} */ async ({ signal }) => (await http.get(`/api/v1/collections/${id}`, { params: { version: version || undefined, project: project || undefined }, signal })).data,
  enabled: is_ref(id),
  retry: false,
  staleTime: 60 * 1000,
});

// What collection pages are cached by: their URL's id, public or integer
export const collection_keys = collection => [String(collection?.id ?? ''), collection?.public_id].filter(Boolean);

const short_hash = (text = '') => ([...text].reduce((hash, char) => (Math.imul(hash, 33) ^ char.charCodeAt(0)) >>> 0, 5381)).toString(36);

// -- Members of a collection's version: an input, or a region of it (`region`: a crop, {x, y, w, h} in the input's pixels,
// some time of a sound or a video, {type: 'interval', start, end} in seconds, maybe with a box, an outline, a point or lines: utils/runArea.js). The same input with two
// regions is two members: the grid and the editing key them by `member_key`.
// "x,y,w,h", "12.4-15s", "12.4-15s,x,y,w,h", "point,x,y", "lines,41-46", or "outline,x,y,w,h,1x2y3z": also in addresses (address.js)
export const region_text = region => {
  if (region?.type === 'point') return `point,${region.x},${region.y}`;
  if (region?.type === 'lines') return `lines,${region.first_line}-${region.last_line}`;
  const box = ['x', 'y', 'w', 'h'].map(k => region?.[k]);
  // two outlines can have the same box, and 1,000 points are too long for an address
  if (region?.type === 'polygon') return ['outline', ...box, short_hash(JSON.stringify(region.points))].join(',');
  if (region?.type !== 'interval') return box.join(',');
  return [`${region.start}-${region.end}s`, ...(is_box(region) ? box : [])].join(',');
};
export const member_key = input => input?.region ? `${input.id}@${region_text(input.region)}` : input?.id;
// what POST /collections and /versions take for it: its id, or {input, region}
export const member_of = input => input?.region ? { input: input.id, region: input.region } : input.id;
export const key_of_member = member => typeof member === 'object' && member !== null ? `${member.input}@${region_text(member.region)}` : member;
const keyed = input => input?.region ? { ...input, member_key: member_key(input) } : input;
// The inputs of a version, in their order. The server answers {inputs, total}, or a list
const as_members = data => {
  const answer = Array.isArray(data) ? { inputs: data, total: data.length } : { ...data, inputs: data?.inputs ?? [], total: data?.total ?? data?.inputs?.length ?? 0 };
  return { ...answer, inputs: answer.inputs.map(keyed) };
};
// `filters`: collections/filters.js
export const collectionInputsQuery = (id, version, { project, ...filters } = {}) => infiniteQueryOptions({
  queryKey: ['collection-inputs', String(id), version ? Number(version) : 'latest', { ...filters, project: project || undefined }],
  ...pages_of_changing({
    rows: 'inputs', page_size: inputs_page_size, most: most_inputs, key_of: item_key,
    ask: async (offset, limit, { signal }) => as_members((await http.get(`/api/v1/collections/${id}/inputs`, {
      params: { ...filters, version: version || undefined, project: project || undefined, limit, offset }, signal,
    })).data),
  }),
  enabled: id !== undefined && id !== null,
  staleTime: 5 * 60 * 1000,
});

// Every member of a version, or those that `filters` keep (filters_params), in order: Inputs, those about a region with their `region` and `member_key`
export const fetchMembers = async (id, version, { page = 5000, project, filters } = {}) => {
  const members = [];
  for (let offset = 0; ; offset += page) {
    const { inputs, total } = as_members((await http.get(`/api/v1/collections/${id}/inputs`, { params: { ...filters, version: version || undefined, project: project || undefined, limit: page, offset } })).data);
    members.push(...inputs);
    if (inputs.length === 0 || members.length >= total) return members;
  }
};
// ...as POST /versions takes them back (member_of): input ids, and {input, region} for crops, to save the next version with all of them
export const fetchMemberIds = async (id, version, options) => (await fetchMembers(id, version, options)).map(member_of);

// "3 regions of 1 input", "12 inputs", "2 inputs and 3 regions". `members`: ids, {input, region} or Inputs, or how many a version
// has: {size, regions, region_inputs} (without `regions`: not counted, all are called inputs)
export const members_words = members => {
  const counts = Array.isArray(members) ? {
    size: members.length, regions: members.filter(member => member?.region).length,
    region_inputs: new Set(members.filter(member => member?.region).map(member => member.input ?? member.id)).size,
  } : members ?? {};
  const { size = 0, regions = 0, region_inputs } = counts;
  if (!regions) return plural_number(size, 'input');
  const words = plural_number(regions, 'region');
  if (size > regions) return `${plural_number(size - regions, 'input')} and ${words}`;
  return region_inputs ? `${words} of ${plural_number(region_inputs, 'input')}` : words;
};

// What differs between two versions: {from, to, counts: {added, removed, moved, changed}, added: [{input, region}], removed, moved: [{input, region, was}],
// changed}, the first 200 of each. `moved`: the same annotation, elsewhere in its input. `changed`: other labels or another description
export const compareVersionsQuery = (id, from, to, project) => queryOptions({
  queryKey: ['collection-compared', String(id), from, to, project ?? null],
  queryFn: async ({ signal }) => {
    const data = (await http.get(`/api/v1/collections/${id}/compare`, { params: { from, to, project: project || undefined }, signal })).data;
    const members = list => (list ?? []).map(({ input, region, was }) => ({ input: keyed({ ...input, region: region ?? undefined }), was }));
    return { ...data, added: members(data.added), removed: members(data.removed), moved: members(data.moved), changed: members(data.changed) };
  },
  enabled: is_ref(id) && !!from && !!to,
  // versions never change
  staleTime: Infinity,
});

// What's in a version, among what the filters keep: counts, kinds of files, folders, metadata, annotations, regions' labels (openapi.yaml, CollectionSummary)
export const collectionSummaryQuery = (id, version, { project, ...filters } = {}) => queryOptions({
  queryKey: ['collection-summary', String(id), version ? Number(version) : 'latest', { ...filters, project: project || undefined }],
  queryFn: /** @returns {Promise<CollectionSummary>} */ async ({ signal }) => (await http.get(`/api/v1/collections/${id}/summary`, { params: { ...filters, version: version || undefined, project: project || undefined }, signal })).data,
  enabled: is_ref(id),
  staleTime: 60 * 1000,
  // the previous filters' while the next ones' are counted: the page doesn't jump
  placeholderData: (previous, query) => query?.queryKey[1] === String(id) ? previous : undefined,
});

// The batches that ran on it, the newest first, whatever the version: {batches: [CollectionBatch], next}. A page can be empty and have a next one
export const collectionBatchesQuery = (id, project) => infiniteQueryOptions({
  queryKey: ['collection-batches', String(id), project ?? null],
  queryFn: /** @returns {Promise<{ batches?: Required<CollectionBatch>[], next?: string | null }>} */ async ({ pageParam, signal }) => (await http.get(`/api/v1/collections/${id}/batches`, { params: { project: project || undefined, limit: 6, before: pageParam }, signal })).data,
  initialPageParam: undefined,
  getNextPageParam: last => last?.next ?? undefined,
  enabled: is_ref(id),
  staleTime: 60 * 1000,
});

// {total, counts, regions: [{input, region, changes, now}]}: a version's regions whose annotation changed since they were saved
export const changedRegionsQuery = (id, version, project) => queryOptions({
  queryKey: ['collection-changed-regions', String(id), version ?? 'latest', project ?? null],
  queryFn: async ({ signal }) => (await http.get(`/api/v1/collections/${id}/changed-regions`, { params: { version: version || undefined, project: project || undefined }, signal })).data,
  enabled: is_ref(id),
  staleTime: 60 * 1000,
});

// Adding members (`ids`) to a version (`members`, both as POST /versions takes them): what's new, already in it, and in it as it
// was before its annotation changed (`replaces`: these annotations' ids). `changed`: the version's changed regions (changedRegionsQuery)
export const plan_adding = (members, ids, changed) => {
  const keys = new Set(members.map(key_of_member));
  const annotations = new Set(members.map(member => member?.region?.annotation?.id).filter(Boolean).map(String));
  const stale = new Set((changed?.regions ?? []).map(({ region }) => String(region.annotation.id)));
  const added = [], replaces = [];
  let already = 0;
  const seen = new Set();
  for (const member of ids) {
    const key = key_of_member(member);
    if (seen.has(key)) continue;
    seen.add(key);
    const annotation = member?.region?.annotation?.id ? String(member.region.annotation.id) : null;
    if (annotation && annotations.has(annotation) && (!keys.has(key) || stale.has(annotation))) replaces.push(annotation);
    else if (keys.has(key)) already++;
    else added.push(member);
  }
  return { added, already, replaces };
};


// -- Changes. They answer the collection as the server saved it.
// shared: with the project (developers), else personal: only its creator sees it
export const createCollection = async ({ project, name, description, inputs, notes, shared = false }) => (await http.post('/api/v1/collections', { project, name: normalize_name(name), description: description || undefined, inputs, notes: notes || undefined, shared: !!shared })).data;
// `restore`: a version, whose members make the new one. `update_regions`: the regions whose annotation changed are saved as it is now: true (then without `inputs`: the latest version's), or their annotations' ids
export const saveVersion = async (id, { inputs, base_version, notes, update_regions, restore }) => (await http.post(`/api/v1/collections/${id}/versions`, { inputs, base_version, notes: notes || undefined, update_regions, restore })).data;
export const updateCollection = async (id, fields) => (await http.patch(`/api/v1/collections/${id}`, fields)).data;
export const setFavorite = async (id, favorite, project) => {
  const options = { params: { project: project || undefined } };
  return (await (favorite ? http.put(`/api/v1/collections/${id}/favorite`, undefined, options) : http.delete(`/api/v1/collections/${id}/favorite`, options))).data;
};
// group: a group id, or null for everyone on the project. In the query string: proxies may drop the body of DELETEs
export const setPin = async (id, group, pinned) => {
  const params = { group: group === null || group === undefined ? '' : group };
  return (await (pinned
    ? http.put(`/api/v1/collections/${id}/pins`, { group: group ?? null }, { params })
    : http.delete(`/api/v1/collections/${id}/pins`, { params }))).data;
};

// The next version's inputs: the version's, without `removed`, then `added` (once each, in order)
// `ids`: members (ids, or {input, region}); `removed`: member keys (member_key); `added`: members
export const next_members = (ids, { removed = [], added = [] } = {}) => {
  const removing = new Set(removed);
  const kept = ids.filter(member => !removing.has(key_of_member(member)));
  const seen = new Set(kept.map(key_of_member));
  return [...kept, ...added.filter(member => !seen.has(key_of_member(member)) && seen.add(key_of_member(member)))];
};

export const is_conflict = error => error?.response?.status === 409;
// 409s say more: the existing collection's `id` (name_taken), or the `latest_version` (stale_version)
export const conflict_data = error => is_conflict(error) ? error.response.data ?? {} : null;


// -- Pins: pinned_for lists groups, {id, name}. Everyone on the project is null, or {id: null}
const is_everyone = group => group === null || group === undefined || (typeof group === 'object' && (group.id === null || group.id === undefined));
export const pin_key = group => is_everyone(group) ? 'everyone' : String(typeof group === 'object' ? group.id : group);
export const pin_label = group => is_everyone(group) ? 'everyone' : String(typeof group === 'object' ? group.name ?? group.id : group);
export const everyone = { id: null, name: null };
export const is_pinned_for = (collection, group) => (collection?.pinned_for ?? []).some(g => pin_key(g) === pin_key(group));


// -- The sidebar's and panel's lists

const by_name = (a, b) => a.name.localeCompare(b.name);
// pinned for everyone or one of the user's groups (the server says), else for anyone
export const is_pinned = c => c.pinned ?? (c.pinned_for ?? []).length > 0;
// Of a parent project: seen from this one, that can use it
export const is_inherited = (c, project) => c.inherited ?? (!!c.project && c.project !== project);
// Pinned (for one of the user's groups or everyone), favorites, then the others by group ("night/hard" is in "night").
// Collections of ancestor projects are listed apart, by project.
export const organize_collections = (list = [], project) => {
  const own = list.filter(c => !is_inherited(c, project));
  const inherited = list.filter(c => is_inherited(c, project));
  const pinned = list.filter(is_pinned).sort(by_name);
  const favorites = list.filter(c => c.favorite && !pinned.includes(c)).sort(by_name);
  const ancestors = [...new Set(inherited.map(c => c.project))].sort((a, b) => b.length - a.length)
    .map(p => ({ project: p, collections: inherited.filter(c => c.project === p).sort(by_name) }));
  return { pinned, favorites, own: [...own].sort(by_name), ancestors };
};

// {name, path, groups: [...], collections: [...], count} from names like "night/hard": "/" nests groups
export const collections_tree = (collections, root_path = '') => {
  const root = { name: '', path: root_path, groups: {}, collections: [], count: 0 };
  for (const c of collections) {
    const parts = name_parts(c.name);
    let node = root;
    node.count++;
    for (const part of parts.slice(0, -1)) {
      node = node.groups[part] ??= { name: part, path: `${node.path}/${part}`, groups: {}, collections: [], count: 0 };
      node.count++;
    }
    node.collections.push(c);
  }
  const finish = node => ({ ...node, groups: Object.values(node.groups).map(finish).sort(by_name), collections: [...node.collections].sort(by_name) });
  return finish(root);
};

// What the collections' search box matches
export const collection_search_text = c => [c.name, c.ref, c.description, c.project, c.created_by?.user_name, c.created_by?.full_name, ...(c.pinned_for ?? []).map(pin_label)].filter(Boolean).join(' ');

export const creator_name = c => c?.created_by?.full_name || c?.created_by?.user_name || null;
