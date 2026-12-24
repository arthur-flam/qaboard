import { describe, it, expect } from 'vitest';

import { asked_images, asked_view } from '../askedView';
import { diffTileParams } from '../QaboardImageViewer';
import { normalizeDiff } from '../../../image-viewer/metrics';
import { run_view } from '../../runView';

describe("what a run asks of its images (view.images)", () => {
  it('reads the mode and the analysis panel', () => {
    expect(asked_images({ mode: 'difference', analysis: 'profiles' })).toMatchObject({ mode: 'difference', analysis: 'profiles' });
    expect(asked_images({ mode: 'sideways', analysis: 3 })).toMatchObject({ mode: undefined, analysis: undefined });
    expect(asked_images(null)).toEqual({});
  });

  it('reads what to compare with: a target wins', () => {
    expect(asked_images({ compare: 'gt/{name}' })).toMatchObject({ file: 'gt/{name}', as: 'image' });
    expect(asked_images({ target: 'input' })).toMatchObject({ file: 'input', as: 'target' });
    expect(asked_images({ compare: 'gt/{name}', target: 'input' })).toMatchObject({ file: 'input', as: 'target' });
    // not names of files
    expect(asked_images({ compare: 'gt/{name}', target: '' })).toMatchObject({ file: 'gt/{name}', as: 'image' });
    for (const value of [true, 3, ['a.png'], { path: 'a.png' }, '  ']) {
      expect(asked_images({ compare: value })).not.toHaveProperty('file');
      expect(asked_images({ target: value })).not.toHaveProperty('as');
    }
  });

  it("reads the difference's settings, and ignores what it doesn't know", () => {
    const diff = { method: 'deltaE', max: 3, scale: 'log', aggregation: 'rms' };
    expect(asked_images({ diff }).diff).toEqual(diff);
    expect(normalizeDiff(asked_images({ diff }).diff)).toEqual(diff);
    expect(asked_images({ diff: { method: 'absolute', gain: 8, aggregation: 'mean', layout: 'between', color: 'red' } }).diff)
      .toEqual({ method: 'absolute', gain: 8, aggregation: 'mean' });
    expect(asked_images({ diff: { method: 'psnr', gain: -1, max: '3', scale: 'cubic', aggregation: 'median' } }).diff).toBeUndefined();
    expect(asked_images({ diff: { method: 'toString', aggregation: 'constructor' } }).diff).toBeUndefined();
    for (const value of ['deltaE', ['deltaE'], 3, null]) expect(asked_images({ diff: value }).diff).toBeUndefined();
    // the scale alone: the default method, on a log scale
    expect(normalizeDiff(asked_images({ diff: { scale: 'log' } }).diff)).toEqual({ method: 'perceptual', max: expect.any(Number), scale: 'log' });
    // a setting of another method is dropped by the viewer
    expect(normalizeDiff(asked_images({ diff: { method: 'exact', max: 3, scale: 'log' } }).diff)).toEqual({ method: 'exact' });
  });

  it('answers the same difference for a run, so the viewer keeps its settings', () => {
    const run = { configurations: ['base', { view: { images: { mode: 'difference', target: 'input', diff: { method: 'deltaE', max: 3, scale: 'log' } } } }] };
    const asked = asked_images(run_view(run).images);
    expect(asked).toEqual({ mode: 'difference', analysis: undefined, file: 'input', as: 'target', diff: { method: 'deltaE', max: 3, scale: 'log' } });
    expect(asked_images(run_view(run).images).diff).toBe(asked.diff);
  });
});

describe("a visualization's options, and the run's own", () => {
  const visualization = { mode: 'difference', target: 'input', diff: { method: 'deltaE', max: 3 }, analysis: 'profiles' };

  it('are the same: the visualization gives the defaults', () => {
    for (const run of [null, undefined, { roi: [] }])
      expect(asked_view(visualization, run)).toEqual({
        mode: 'difference', analysis: 'profiles', diff: { method: 'deltaE', max: 3 }, file: 'input', as: 'target', by: 'visualization', files: [{ file: 'input', by: 'visualization' }],
      });
    expect(asked_view({}, null)).toEqual({ mode: undefined, analysis: undefined, diff: undefined, files: [] });
    // how links said "difference" before there were modes: not settings
    expect(asked_view({ diff: true }, null).diff).toBeUndefined();
  });

  it("the run's win, option by option", () => {
    expect(asked_view(visualization, { mode: 'wipe', diff: { scale: 'log' } })).toMatchObject({ mode: 'wipe', analysis: 'profiles', diff: { scale: 'log' }, file: 'input', by: 'visualization' });
    expect(asked_view(visualization, { mode: 'nonsense', target: 3 })).toMatchObject({ mode: 'difference', file: 'input' });
  });

  it("what the run compares with wins whole: its `compare` over the visualization's `target`", () => {
    const asked = asked_view(visualization, { compare: 'gt/{name}' });
    expect(asked).toMatchObject({ file: 'gt/{name}', as: 'image', by: 'run' });
    // both are in the menu
    expect(asked.files).toEqual([{ file: 'gt/{name}', by: 'run' }, { file: 'input', by: 'visualization' }]);
    expect(asked_view({ compare: 'a.png', target: 'b.png' }, null)).toMatchObject({ file: 'b.png', as: 'target' });
  });
});

describe('the tiles of differences asked to the server', () => {
  const image = { file: '/s/a/new.png' }, other = { file: '/s/a/ref.png' };
  it("asks for an aggregation only when it isn't the largest, which every server answers", () => {
    expect(diffTileParams(image, other, { scale: 4, x: 1, y: 2, aggregation: 'max' }))
      .toEqual({ image_url: '/s/a/new.png', image_url_ref: '/s/a/ref.png', scale: 4, x: 1, y: 2 });
    expect(diffTileParams(image, other, { scale: 4, x: 1, y: 2 })).not.toHaveProperty('aggregation');
    expect(diffTileParams(image, other, { scale: 4, x: 1, y: 2, aggregation: 'rms' })).toMatchObject({ scale: 4, aggregation: 'rms' });
  });
});
