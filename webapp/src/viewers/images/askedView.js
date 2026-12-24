// What is asked of the image viewer: by a visualization, next to its `path` in qaboard.yaml, and by a run, in its
// `view.images` (../runView.js, /docs/visualizations#per-test-views). The same options:
//   mode: difference           # how its images are compared
//   analysis: profiles         # the analysis panel
//   compare: gt/{name}         # what they are compared with instead of the reference, named like in ../namedFiles.js
//   target: input              # ...or what the image and its reference are both compared with. It wins over `compare`.
//   diff: {method: deltaE, max: 3, scale: log, aggregation: rms}   # the difference's settings
// The visualization gives the defaults, the run's own win option by option, and these are where the viewer starts: what
// people pick in the page wins. Values that mean nothing are ignored. Design: docs/design/viewer-options.md.
import { ANALYSES } from '../../image-viewer/analysis';
import { AGGREGATIONS, DIFF_METHODS } from '../../image-viewer/metrics';
import { MODES } from '../../image-viewer/modes';

const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
// Only what we know: the viewer's normalizeDiff does the rest (the setting of another method is dropped...). The same
// answer for the same `diff`: the viewer's settings keep their identity
const diffs = new WeakMap();
const asked_diff = diff => {
  if (diff === null || typeof diff !== 'object' || Array.isArray(diff)) return undefined;
  if (!diffs.has(diff)) diffs.set(diff, read_diff(diff));
  return diffs.get(diff);
};
const read_diff = diff => {
  const settings = {};
  if (Object.hasOwn(DIFF_METHODS, diff.method)) settings.method = diff.method;
  if (positive(diff.gain)) settings.gain = diff.gain;
  if (positive(diff.max)) settings.max = diff.max;
  if (diff.scale === 'log' || diff.scale === 'linear') settings.scale = diff.scale;
  if (Object.hasOwn(AGGREGATIONS, diff.aggregation)) settings.aggregation = diff.aggregation;
  return Object.keys(settings).length > 0 ? settings : undefined;
};

const nothing = Object.freeze({});
// { mode?, analysis?, diff?, file?: what `target` or `compare` names, as written, as?: 'target' | 'image' }
export const asked_images = images => {
  if (images === null || typeof images !== 'object') return nothing;
  const is_target = typeof images.target === 'string' && !!images.target.trim();
  const file = is_target ? images.target : images.compare;
  return {
    mode: MODES.some(m => m.value === images.mode) ? images.mode : undefined,
    analysis: ANALYSES.some(a => a.value === images.analysis) ? images.analysis : undefined,
    diff: asked_diff(images.diff),
    ...(typeof file === 'string' && file.trim() ? { file: file.trim(), as: is_target ? 'target' : 'image' } : {}),
  };
};

// ...by the visualization, then by the run (`images`: its view.images, null when people turned them off): the run's win,
// option by option. What it compares with is one option, whether it says `target` or `compare`.
// `by`: who asked for the file, 'run' or 'visualization'. `files`: those both named, the one in effect first
export const asked_view = (visualization, images) => {
  const own = asked_images(visualization), run = asked_images(images);
  const file = run.file ? { file: run.file, as: run.as, by: 'run' } : own.file ? { file: own.file, as: own.as, by: 'visualization' } : {};
  return {
    mode: run.mode ?? own.mode,
    analysis: run.analysis ?? own.analysis,
    diff: run.diff ?? own.diff,
    ...file,
    files: [run.file && { file: run.file, by: 'run' }, own.file && { file: own.file, by: 'visualization' }].filter(Boolean),
  };
};
