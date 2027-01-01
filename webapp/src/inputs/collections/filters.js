// @ts-check
// What a collection's page filters its version by, in its URL and for the server (GET /collections/<id>/inputs and /summary):
//   ?q=&folder=/data/night&meta={"scene":["night"]}&kind=image|video|audio|text|folder|other&missing=only&never_run=1
//   &region_label=flare                                   a label its regions have, as the collection keeps them
//   &annotation_set=&label=&has_annotations=1&without_annotations=1        the annotations of its inputs, as they are now
import { file_kinds, format_number, describe_meta, is_range, parse_meta, set_meta_range, stringify_meta, toggle_meta } from "../api";

/** @typedef {ReturnType<typeof filters_from_query>} Filters */

export const no_filters = { q: '', folder: '', meta: '', kind: '', missing: '', never_run: '', region_label: '', annotation_set: '', label: '', has_annotations: '', without_annotations: '' };

/** @type {(value: unknown) => string} */
const text = value => typeof value === 'string' ? value : '';
export const kinds = file_kinds;

/** @param {Record<string, any>} query */
export const filters_from_query = query => ({
  q: text(query.q),
  folder: text(query.folder),
  meta: parse_meta(query.meta),
  kind: Object.hasOwn(kinds, text(query.kind)) ? query.kind : '',
  missing: query.missing === 'only' ? 'only' : '',
  never_run: query.never_run === '1',
  region_label: text(query.region_label),
  annotation_set: text(query.annotation_set),
  label: text(query.label),
  has_annotations: query.has_annotations === '1' && query.without_annotations !== '1',
  without_annotations: query.without_annotations === '1',
});

// Only those that filter: equal filters share their cache
/** @param {Filters} f */
export const filters_params = f => Object.fromEntries(Object.entries({
  q: f.q.trim(), folder: f.folder, meta: stringify_meta(f.meta), kind: f.kind, missing: f.missing, never_run: f.never_run ? 1 : '',
  region_label: f.region_label, annotation_set: f.annotation_set, label: f.label, has_annotations: f.has_annotations ? 1 : '', without_annotations: f.without_annotations ? 1 : '',
}).filter(([, value]) => value !== ''));

// The changes of the URL that turn a value of a key of the metadata on or off, and that keep a range of it (the same again: all of them)
/** @param {Filters} f @param {string} key @param {string} value */
export const toggled_value = (f, key, value) => ({ meta: stringify_meta(toggle_meta(f.meta, key, value)) });
/** @param {Filters} f @param {string} key @param {{ min: number | null, max: number | null }} range */
export const toggled_range = (f, key, range) => {
  const now = f.meta[key];
  const same = is_range(now) && now.min === range.min && now.max === range.max;
  return { meta: stringify_meta(set_meta_range(f.meta, key, same ? null : range)) };
};

// What filters, in words, each with the changes of the URL that remove it: [{key, text, clear}]
/** @param {Filters} f */
export const active_filters = f => [
  f.kind && { key: 'kind', text: kinds[/** @type {keyof typeof kinds} */ (f.kind)].words, clear: { kind: '' } },
  f.folder && { key: 'folder', text: `in ${f.folder}`, clear: { folder: '' } },
  ...Object.entries(f.meta).map(([key, filter]) => ({
    key: `meta:${key}`, text: is_range(filter) && filter.min === filter.max && filter.min !== null ? `${key}: ${format_number(filter.min)}` : describe_meta(key, filter),
    clear: { meta: stringify_meta({ ...f.meta, [key]: undefined }) },
  })),
  f.region_label && { key: 'region_label', text: `regions labeled ${f.region_label}`, clear: { region_label: '' } },
  f.label && { key: 'label', text: `annotated ${f.label}`, clear: { label: '' } },
  f.annotation_set && { key: 'annotation_set', text: 'annotated in a set', clear: { annotation_set: '' } },
  f.has_annotations && { key: 'has_annotations', text: 'annotated', clear: { has_annotations: '' } },
  f.without_annotations && { key: 'without_annotations', text: 'not annotated', clear: { without_annotations: '' } },
  f.missing && { key: 'missing', text: 'file missing', clear: { missing: '' } },
  f.never_run && { key: 'never_run', text: 'never run', clear: { never_run: '' } },
].filter(Boolean);

// "scene: night, annotated flare", with what's searched for: for people a link is sent to
/** @param {Filters} f */
export const filters_words = f => [f.q.trim() && `“${f.q.trim()}”`, ...active_filters(f).map(({ text }) => text)].filter(Boolean).join(', ');

// The same on the Annotations page, for those it has: {query, left_out: the others in words}
/** @param {Filters} f */
export const in_the_gallery = f => ({
  query: { label: f.label, set: f.annotation_set, folder: f.folder, q: f.q.trim() },
  left_out: active_filters({ ...f, label: '', annotation_set: '', folder: '', has_annotations: false }).map(({ text }) => text),
});
