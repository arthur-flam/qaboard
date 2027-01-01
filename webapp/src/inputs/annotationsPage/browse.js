// @ts-check
// The Annotations page's address, and what it asks the server (backend/backend/api/annotations_browse.py):
//   /<project>/annotations?set=<names or ids>&label=<label>&label=..&unlabeled=1&type=bbox&by=<user names or ids>&week=<monday>&q=&folder=&collection=<id>&disagree=1
//     &coverage=all&sort=&group=label|set|input&tiles=s|l&uncropped=1&annotation=<the one opened>&view=sets
import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";

import { http } from "../../api/http";
import { ref } from "../../publicIds";
import { with_query } from "../../routing/selection";
import { from_annotation, from_set } from "../annotations";
import { annotations_page_path } from "../api";
import { region_icons } from "../icons";
import { pages_of_changing } from "../pagesOfChanging";

/** @import { Annotation, AnnotationSet, AnnotationsSummary, BriefInput } from "../../api/schema" */
/** @typedef {Record<string, any>} Query the page's address */
/** @typedef {ReturnType<typeof filters_from_query>} Filters */
/** @typedef {{ sort: string, group: string }} View */
/**
 * @typedef {{ annotations?: (Annotation & { input?: BriefInput })[], sets?: AnnotationSet[], total?: number | null }} AnnotationsAnswer
 */

// how the page calls each type of region (annotations.js type_of), with its icon
export const kinds = {
  bbox: { name: 'Box', icon: region_icons.bbox },
  polygon: { name: 'Outline', icon: region_icons.polygon },
  point: { name: 'Point', icon: region_icons.point },
  interval: { name: 'Time', icon: region_icons.interval },
  lines: { name: 'Lines', icon: region_icons.lines },
  whole: { name: 'Whole input', icon: region_icons.whole },
};

export const sorts = {
  recent: 'Newest', oldest: 'Oldest', largest: 'Largest', smallest: 'Smallest', label: 'Label', input: 'Input',
};
export const groupings = { '': 'Not grouped', label: 'By label', set: 'By set', input: 'By input' };
export const page_size = 60;
// the server refuses to give more
export const most_at_once = 200;

/** @type {(value: unknown) => string[]} */
const list = value => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).map(String).filter(Boolean);
/** @type {(value: unknown) => string[]} */
const ids = value => list(value).flatMap(text => text.split(',')).filter(Boolean);
/** @type {(value: string | undefined, choices: object, otherwise: string) => string} */
const one_of = (value, choices, otherwise) => Object.hasOwn(choices, value ?? '') ? value ?? '' : otherwise;

export const defaults = {
  set: '', label: '', unlabeled: '', type: '', by: '', week: '', q: '', folder: '', collection: '', disagree: '', coverage: '', sort: 'recent', group: '', tiles: 'm', uncropped: '', annotation: '',
};
// What clears the filters: how people look at the regions stays
export const no_filters = { set: '', label: '', unlabeled: '', type: '', by: '', week: '', q: '', folder: '', collection: '', disagree: '' };

/** @param {Query} query */
export const filters_from_query = query => ({
  sets: ids(query.set),
  labels: list(query.label),
  unlabeled: query.unlabeled === '1',
  types: list(query.type).filter(type => Object.hasOwn(kinds, type)),
  by: ids(query.by),
  week: /^\d{4}-\d\d-\d\d$/.test(query.week ?? '') ? query.week : '',
  q: String(query.q ?? ''),
  folder: String(query.folder ?? ''),
  collection: String(query.collection ?? ''),
  disagree: query.disagree === '1',
});
/** @param {Query} query */
export const view_from_query = query => ({
  sort: one_of(query.sort, sorts, 'recent'),
  // people's opinions of a file, side by side
  group: one_of(query.group, groupings, '') || (query.disagree === '1' ? 'input' : ''),
  tiles: one_of(query.tiles, { s: 1, m: 1, l: 1 }, 'm'),
  uncropped: query.uncropped === '1',
  // what's left to annotate is of any kind of file, not only of those the set has
  every_kind: query.coverage === 'all',
});

// The changes of the address that add a choice to a filter, or take it back
const lists = /** @type {const} */ ({ set: 'sets', label: 'labels', type: 'types', by: 'by' });
/** @type {(filters: Filters, name: keyof typeof lists, value: string) => Record<string, string | string[]>} */
export const toggled = (filters, name, value) => {
  const key = lists[name];
  const chosen = filters[key].includes(value) ? filters[key].filter(other => other !== value) : [...filters[key], value];
  return { [name]: chosen.length === 0 ? '' : name === 'set' || name === 'by' ? chosen.join(',') : chosen };
};
/** @param {Filters} f */
export const count_filters = f => f.sets.length + f.labels.length + Number(f.unlabeled) + f.types.length + f.by.length + Number(f.disagree) + [f.week, f.q.trim(), f.folder, f.collection].filter(Boolean).length;

// A link to the page, filtered: {set, label, type, by, q...}
/** @type {(project: string, query: Query) => string} */
export const annotations_path = (project, query) => with_query(annotations_page_path(project), query);
/** @param {string} project */
export const manage_sets_path = project => annotations_path(project, { view: 'sets' });

/** @param {string} project @param {Filters} f */
const params_of = (project, f) => ({
  project,
  sets: f.sets.join(',') || undefined,
  label: f.labels.length || f.unlabeled ? [...f.labels, ...(f.unlabeled ? [''] : [])] : undefined,
  type: f.types.length ? f.types : undefined,
  by: f.by.join(',') || undefined,
  week: f.week || undefined,
  q: f.q.trim() || undefined,
  folder: f.folder || undefined,
  collection: f.collection || undefined,
  disagree: f.disagree ? 1 : undefined,
});
// label=a&label=b: http's own way to write lists is label[]=a
/** @param {object} params */
const search_of = params => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) search.append(name, item);
  return search;
};

/** @param {AnnotationsAnswer} data */
const from_page = data => ({
  ...data, sets: (data?.sets ?? []).map(from_set),
  annotations: (data?.annotations ?? []).map(a => ({ ...from_annotation(a), input: a.input, input_id: a.input?.id ?? a.input_id })),
});
/** @type {(path: string, params: object, signal?: AbortSignal) => Promise<any>} */
const get = async (path, params, signal) => (await http.get(`${path}?${search_of(params)}`, { signal })).data;

// (its first words are the project's: everything here is asked again when an annotation changes)
const key = 'annotations-browse';
/** @param {string} project */
export const browse_key = project => [key, project];

/** @param {string} project @param {Filters} filters @param {View} view */
export const annotationsQuery = (project, filters, { sort, group }) => infiniteQueryOptions({
  // counted with the first page only
  queryKey: [key, project, 'pages', params_of(project, filters), sort, group],
  ...pages_of_changing({
    rows: 'annotations', page_size, most: most_at_once,
    ask: async (offset, limit, { is_first, signal }) => from_page(await get('/api/v1/annotations', { ...params_of(project, filters), sort, group_by: group || undefined, limit, offset, total: is_first ? undefined : 0 }, signal)),
    is_same: (row, before) => row.version === before.version,
    // the most used labels come first
    regroups: group === 'label',
  }),
  enabled: !!project,
  placeholderData: keepPreviousData,
});

// One, that a link opens and the pages loaded don't have
/** @param {string} project @param {string} id */
export const annotationQuery = (project, id) => queryOptions({
  queryKey: [key, project, 'one', id],
  queryFn: async ({ signal }) => from_page(await get('/api/v1/annotations', { project, annotation: id }, signal)),
  enabled: !!project && !!id,
});

/** @param {string} project @param {Filters} filters */
export const summaryQuery = (project, filters, { labels_q = '', rare = false, every_kind = false } = {}) => queryOptions({
  queryKey: [key, project, 'summary', params_of(project, filters), labels_q, rare, every_kind],
  queryFn: async ({ signal }) => {
    /** @type {AnnotationsSummary} */
    const data = await get('/api/v1/annotations/summary', { ...params_of(project, filters), labels_q: labels_q || undefined, labels_sort: rare ? 'rare' : undefined, coverage: every_kind ? 'all' : undefined }, signal);
    return { ...data, sets: (data?.sets ?? []).map(from_set) };
  },
  enabled: !!project,
  placeholderData: keepPreviousData,
});

// Whether a link names this set, annotation or person: by its public id, its integer one, or its name
/** @typedef {{ id?: number | string, public_id?: string | null, name?: string | null, user_name?: string | null }} Named */
/** @param {string} value @param {Named} thing */
export const names_set = (value, thing) => [thing.public_id, thing.id, thing.name, thing.user_name].some(known => known !== undefined && known !== null && String(known) === value);
/** @param {Named} thing */
export const ref_of = thing => String(ref(thing) ?? '');
