// @ts-check
// The region of its input a run is about: a collection's member about a region (a crop). `qa batch` gives it to the run as the
// parameter `input_region`, and tells QA-Board which annotation it is (`annotations`, qaboard/payloads.py).
// Which runs are compared: like qaboard/matching.py, both tested on tests/fixtures/matching.json.
/** @import { Mismatch, Run } from "../api/types" */
/** @import { RunAnnotation } from "../api/schema" */
import { is_number, is_object } from "./types";

export const INPUT_REGION = 'input_region';
// ...and the one with the annotations its batch asked for: { sets, labels? } (qaboard/run_annotations.py)
export const INPUT_ANNOTATIONS = 'input_annotations';
/** @typedef {{ type?: string, x: number, y: number, w: number, h: number }} Box */
/** @typedef {{ type?: string, start: number, end: number, x?: number, y?: number, w?: number, h?: number }} Interval */
/** @typedef {{ type: 'polygon', points?: Array<[number, number]>, x: number, y: number, w: number, h: number }} Outline */
/** @typedef {{ type: 'point', x: number, y: number }} Point */
/** @typedef {{ type: 'lines', first_line: number, last_line: number, quote?: string }} Lines */
/** @typedef {Box | Outline | Point | Interval | Lines} Region */
/** @typedef {{ box: string, region: Region, annotation: RunAnnotation | null }} Area */

// What a region is, its `type`: a box, an outline (its points, and the box around them) or a point of a picture, some time of a sound or a video,
// maybe with a box, or lines of a text
export const REGION_TYPES = ['bbox', 'polygon', 'point', 'interval', 'lines'];
// Where in the picture. Intervals can have one too, and outlines have theirs
/** @param {any} value @returns {value is Box} */
export const is_box = value => is_object(value) && ['x', 'y', 'w', 'h'].every(key => is_number(value[key]));
// {type: 'interval', start, end}, in seconds, and maybe a box
/** @param {any} value @returns {value is Interval} */
export const is_interval = value => is_object(value) && value.type === 'interval' && is_number(value.start) && is_number(value.end);
// {type: 'point', x, y}: without a size
/** @param {any} value @returns {value is Point} */
export const is_point = value => is_object(value) && value.type === 'point' && is_number(value.x) && is_number(value.y);
// {type: 'lines', first_line, last_line}, from 1, both included. Their `quote` doesn't say which region it is
/** @param {any} value @returns {value is Lines} */
export const is_lines = value => is_object(value) && value.type === 'lines' && is_number(value.first_line) && is_number(value.last_line);
// Else `input_region` is a project's own parameter
/** @param {any} value @returns {value is Region} */
export const is_region = value => is_interval(value) || is_point(value) || is_lines(value) || (is_box(value) && !['interval', 'point', 'lines'].includes(value.type ?? 'bbox'));

// Whether two regions of an input have something in common. What one doesn't say (no box: the whole picture, no times: all of it) is no limit.
// Outlines count as their box, and a point on the edge of a box is in it. Like regions_overlap in qaboard/matching.py
/** @type {(a: Region, b: Region) => boolean} */
export const regions_overlap = (a, b) => {
  /** @type {(start: number, end: number, other_start: number, other_end: number) => boolean} */
  const apart = (start, end, other_start, other_end) => start === end || other_start === other_end
    ? end < other_start || other_end < start : end <= other_start || other_end <= start;
  if (is_interval(a) && is_interval(b) && apart(a.start, a.end, b.start, b.end)) return false;
  if (is_lines(a) && is_lines(b) && apart(a.first_line, a.last_line + 1, b.first_line, b.last_line + 1)) return false;
  const [p, q] = [a, b].map(region => is_box(region) ? region : is_point(region) ? { ...region, w: 0, h: 0 } : null);
  return !(p && q && (apart(p.x, p.x + p.w, q.x, q.x + q.w) || apart(p.y, p.y + p.h, q.y, q.y + q.h)));
};

/** @type {(region: Region) => string} */
const box_key = region => is_point(region) ? `point,${region.x},${region.y}` : is_lines(region) ? `lines,${region.first_line},${region.last_line}` : [
  ...(is_interval(region) ? ['interval', region.start, region.end] : [region.type ?? 'bbox']),
  ...(is_box(region) ? [region.x, region.y, region.w, region.h] : []),
  // two outlines can have the same box
  ...('points' in region && region.points?.length ? [JSON.stringify(region.points)] : []),
].join();
// The annotation whose region is the run's: a crop's run has one, and maybe the others that its batch gave it, after it
/** @type {(annotations: unknown, region: Region) => RunAnnotation | null} */
const annotation_of = (annotations, region) => {
  // (`region: null`: about the whole input, not the one the run is about)
  const found = Array.isArray(annotations) ? annotations.filter(a => is_object(a) && a.region !== null) : [];
  return /** @type {RunAnnotation | undefined} */ (found.length > 1 || is_region(found[0]?.region) ? found.find(a => is_region(a.region) && box_key(a.region) === box_key(region)) : found[0]) ?? null;
};
// null for a run on the whole input
/** @type {(run: Partial<Pick<Run, "extra_parameters" | "data">> | null | undefined) => Area | null} */
export const area_of = run => {
  const region = run?.extra_parameters?.[INPUT_REGION];
  if (!is_region(region)) return null;
  // its code never read which region (qaboard/region_use.py): its results are the whole input's, so not the same area's
  const box = run?.data?.region_not_read === true ? `${box_key(region)} not read` : box_key(region);
  return { box, region, annotation: annotation_of(run?.data?.annotations, region) };
};

// Whether a reference run on the same input can be compared with a run: 0 for the same annotation, even redrawn since, then 1
// for the same box, or time. Never another area, however close: null. Nor a whole input with a region of it. 0 for two whole inputs
/** @type {(area: Area | null, reference: Area | null) => 0 | 1 | null} */
export const area_rank = (area, reference) => {
  if (!area || !reference) return area === reference ? 0 : null;
  if (area.annotation?.id !== undefined && area.annotation.id === reference.annotation?.id) return 0;
  return area.box === reference.box ? 1 : null;
};

// "256×128 at (120, 64)"
/** @type {(region: Box) => string} */
export const box_text = ({ x, y, w, h }) => `${w}×${h} at (${x}, ${y})`;
// Seconds: no time is over it (MAX_TIME in qaboard/matching.py)
const MAX_TIME = 10_000_000;
// Seconds as "0:12.4", "1:02:03.5": minutes, seconds to the millisecond, and hours when there are some. "1e+300 s" for what can't be a time
/** @type {(seconds: number) => string} */
export const time_text = seconds => {
  if (!(seconds >= 0 && seconds <= MAX_TIME)) return `${seconds} s`;
  const all_ms = Math.floor(seconds * 1000 + 0.5);
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const ms = all_ms % 1000, minutes = Math.floor(all_ms / 60_000);
  const text = `${two(Math.floor(all_ms / 1000) % 60)}${ms ? `.${String(ms).padStart(3, '0').replace(/0+$/, '')}` : ''}`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${text}` : `${minutes}:${text}`;
};
// "0:12.4–0:15"
/** @type {(region: { start: number, end: number }) => string} */
export const interval_words = ({ start, end }) => `${time_text(start)}–${time_text(end)}`;
// "lines 41–46", "line 41"
/** @type {(region: { first_line: number, last_line: number }) => string} */
export const lines_words = ({ first_line, last_line }) => first_line === last_line ? `line ${first_line}` : `lines ${first_line}–${last_line}`;
// Where it is: "256×128 at (120, 64)" (the box of an outline too), "at (120, 64)", "0:12.4–0:15", "0:12.4–0:15, 256×128 at (120, 64)", "lines 41–46"
/** @type {(region: Region) => string} */
export const region_words = region => is_lines(region) ? lines_words(region) : is_point(region) ? `at (${region.x}, ${region.y})` : [is_interval(region) && interval_words(region), is_box(region) && box_text(region)].filter(Boolean).join(', ');

// "flat-dark, sky", '' without labels. Of a run's annotation, or a collection's member's (`region.annotation`)
/** @type {(annotation: { labels?: string[] } | null | undefined) => string} */
export const labels_text = annotation =>
  Array.isArray(annotation?.labels) ? annotation.labels.filter(label => typeof label === 'string' && label).join(', ') : '';
// What to call it, after the input's name: its annotation's labels, else its time, size and position
/** @type {(area: { annotation?: { labels?: string[] } | null, region: Region }) => string} */
const own_label = ({ annotation, region }) => labels_text(annotation) || region_words(region);
/** @type {(region: Region & { annotation?: { labels?: string[] } }) => string} */
export const region_label = region => own_label({ annotation: region.annotation, region });
/** @typedef {Partial<Pick<Run, "extra_parameters" | "data" | "area_label" | "test_input_database" | "test_input_path">>} AreaRun */
// null for the whole input. Every name of a run's area comes from here: runs' names, tiles, the comparison's words
/** @type {(run: AreaRun | null | undefined) => string | null} */
export const area_label = run => {
  if (run?.area_label) return run.area_label;
  const area = area_of(run);
  return area && own_label(area);
};
// "street.png · flat-dark, sky"
/** @type {(name: string, run: AreaRun | null | undefined) => string} */
export const with_area = (name, run) => {
  const label = area_label(run);
  return label ? `${name} · ${label}` : name;
};

// The label of each run, where two areas of an input that have the same labels are told apart by their time, size and position. Batches'
// runs keep theirs as `area_label` (normalize_batch). Like qaboard/matching.py, on tests/fixtures/area-labels.json
/** @type {(runs: AreaRun[]) => Array<string | null>} */
export const area_labels = runs => {
  const found = runs.map(run => {
    const area = area_of(run);
    return area && { area, label: own_label(area), key: JSON.stringify([run.test_input_database, run.test_input_path, own_label(area)]) };
  });
  /** @type {Map<string, Set<string>>} */
  const boxes = new Map();
  for (const f of found) if (f) boxes.set(f.key, (boxes.get(f.key) ?? new Set()).add(f.area.box));
  return found.map(f => f && (/** @type {Set<string>} */ (boxes.get(f.key)).size > 1 ? `${f.label} ${region_words(f.area.region)}` : f.label));
};

// What a comparison says of a reference run about another area (`region` of matching_output's mismatch), null for the same one
/** @type {(mismatch: Mismatch | null | undefined) => string | null} */
export const area_change = mismatch => !mismatch?.region ? null : mismatch.region.redrawn ? 'area redrawn' : 'other area';

// Regions of the input by their usual names: `roi`, `crop`, `bbox`, `region`... or their coordinates (`roi.x`, `crop.0`,
// `crop_x`, `roi_width`)
const REGION = /(^|\.)(input_region|rois?|crops?|crop_box|bbox(es)?|bounding_box|regions?|region_of_interest)([._](x|y|w|h|[xy][0-9]|width|height|left|top|right|bottom|[0-9]+))?$/i;
/** @type {(mapping: Record<string, any>, prefix?: string) => string[]} */
const leaf_names = (mapping, prefix = '') => Object.entries(mapping).flatMap(([key, value]) => is_object(value) ? leaf_names(value, `${prefix}${key}.`) : [`${prefix}${key}`]);
// Which parameters say what runs ran on rather than how, by their flat name ("input_region.x"): name => reason, or null.
// Lists of tuning parameters leave them out. For the runs listed together:
// - 'annotation': from a configuration that only says which annotation the run is about, `{"annotation": {...}}`, that some
//   projects' batches add last
// - 'region': named like a region of the input
/** @type {(runs: Array<Pick<Run, "configurations">>) => (name: string) => "annotation" | "region" | null} */
export const describes_input = runs => {
  const annotation = new Set(runs.flatMap(run => (run.configurations ?? [])
    .filter(c => is_object(c) && Object.keys(c).length === 1 && 'annotation' in c).flatMap(c => leaf_names(/** @type {Record<string, any>} */ (c)))));
  return name => annotation.has(name) ? 'annotation' : REGION.test(name) || name.startsWith(`${INPUT_REGION}.`) ? 'region' : null;
};
