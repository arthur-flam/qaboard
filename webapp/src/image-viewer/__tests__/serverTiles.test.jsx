import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

import { toneOf, filterPrimitives } from '../adjustments';
import { colorizeDifferences, DIFF_MIN, DIFFERENCES, scaleFor, STEPS_PER_OCTAVE, TileCache, tilesInView, sharedTiles } from '../serverTiles';
import { TileLayer } from '../serverLayers';

// backend/backend/api/value_tiles.py encode_differences
const encode = d => d === 0 ? 0 : Math.min(255, Math.max(1, 1 + Math.round(STEPS_PER_OCTAVE * Math.log2(Math.max(d, DIFF_MIN) / DIFF_MIN))));

describe('the tiles in view', () => {
  it('picks the scale whose cells are no larger than a screen pixel', () => {
    expect(scaleFor(4)).toBe(1);
    expect(scaleFor(1)).toBe(1);
    expect(scaleFor(0.6)).toBe(1);
    expect(scaleFor(0.5)).toBe(2);
    expect(scaleFor(0.3)).toBe(2);
    expect(scaleFor(1 / 100)).toBe(64);
    expect(scaleFor(0)).toBe(null);
  });

  it('lists only the tiles in view, cut at the image edges', () => {
    const size = { width: 600, height: 300 };
    const all = tilesInView({ origin: { x: 0, y: 0 }, scale: 1 }, { width: 1000, height: 1000 }, size, 1);
    expect(all.map(tile => [tile.tx, tile.ty, tile.w, tile.h])).toEqual([[0, 0, 256, 256], [1, 0, 256, 256], [2, 0, 88, 256], [0, 1, 256, 44], [1, 1, 256, 44], [2, 1, 88, 44]]);
    // zoomed 2x on the middle of the image
    const some = tilesInView({ origin: { x: -500, y: -100 }, scale: 2 }, { width: 200, height: 100 }, size, 1);
    expect(some.map(tile => [tile.tx, tile.ty])).toEqual([[0, 0], [1, 0]]);
    // the image out of view
    expect(tilesInView({ origin: { x: 2000, y: 0 }, scale: 1 }, { width: 1000, height: 1000 }, size, 1)).toEqual([]);
  });
});

describe('the cache of tiles', () => {
  it('stops loading tiles that left the view', async () => {
    const cache = new TileCache();
    const owner = {};
    const signals = {};
    const load = key => signal => {
      signals[key] = signal;
      return new Promise(() => {});
    };
    cache.request('a', load('a'), owner);
    cache.request('b', load('b'), owner);
    await Promise.resolve();
    cache.keep(owner, new Set(['b']));
    expect(signals.a.aborted).toBe(true);
    expect(signals.b.aborted).toBe(false);
    expect(cache.get('a')).toBe(undefined);
  });

  it('keeps tiles within its budget, the least recently used out first', async () => {
    const cache = new TileCache({ budget: 250 });
    const close = vi.fn();
    for (const key of ['a', 'b', 'c']) {
      cache.request(key, () => Promise.resolve({ value: { key, close }, bytes: 100 }));
      await vi.waitFor(() => expect(cache.get(key)?.key).toBe(key));
      // used: the next to go is the other one
      if (key === 'b') cache.get('a');
    }
    expect(cache.get('b')).toBe(undefined);
    expect(cache.get('a')?.key).toBe('a');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('says why tiles failed', async () => {
    const cache = new TileCache();
    cache.request('a', () => Promise.reject(new Error('different sizes: 2x2 and 3x3')));
    await vi.waitFor(() => expect(cache.get('a')).toBe(null));
    expect(cache.error('a')).toBe('different sizes: 2x2 and 3x3');
  });
});

describe('the differences', () => {
  it('decodes the codes of the server', () => {
    expect(DIFFERENCES[0]).toBe(0);
    // a step of 16-bit values, and of 8-bit ones
    expect(encode(255 / 65535)).toBe(15);
    expect(DIFFERENCES[15]).toBeCloseTo(255 / 65535, 7);
    expect(encode(1)).toBe(127);
    for (const d of [0.002, 0.02, 0.7, 3, 100, 255])
      expect(Math.abs(Math.log2(DIFFERENCES[encode(d)] / d))).toBeLessThanOrEqual(0.5 / STEPS_PER_OCTAVE + 1e-6);
  });

  const tile = differences => ({ width: differences.length, height: 1, codes: Uint8Array.from(differences.flatMap(rgb => rgb.map(encode))) });
  // none, a 16-bit step (in blue), half a displayed step, one, 20
  const value = tile([[0, 0, 0], [0, 0, 255 / 65535], [0.5, 0, 0], [0, 1, 0], [0, 0, 20]]);
  const alpha = pixels => Array.from(pixels.filter((_, i) => i % 4 === 3));

  it('shows in red where the values differ at all', () => {
    const { fill, hatch } = colorizeDifferences(value, { method: 'exact' });
    expect(alpha(fill)).toEqual([0, 255, 255, 255, 255]);
    expect(Array.from(fill.slice(4, 8))).toEqual([230, 30, 30, 255]);
    expect(hatch).toBe(null);
  });

  it('hatches the differences too small to show', () => {
    expect(alpha(colorizeDifferences(value, { method: 'perceptual' }).hatch)).toEqual([0, 255, 255, 0, 0]);
    const { fill, hatch } = colorizeDifferences(value, { method: 'absolute', gain: 4 });
    // ×4: half a step shows (2), a 16-bit step doesn't
    expect(alpha(hatch)).toEqual([0, 255, 0, 0, 0]);
    expect(fill[8]).toBe(2);
    expect(Math.abs(fill[18] - 80)).toBeLessThanOrEqual(2);
    expect(colorizeDifferences(tile([[0, 0, 0]]), { method: 'signed' }).hatch).toBe(null);
  });
});

describe('the tone of the adjustments', () => {
  it('is what the app applies to the values', () => {
    expect(toneOf({})).toBe(null);
    expect(toneOf({ sharpen: 1, invert: true })).toBe(null);
    expect(toneOf({ exposure: 2 })).toEqual({ channel: 'rgb', exposure: 2, gamma: 1, brightness: 0, contrast: 1 });
    // false colors map the luma
    expect(toneOf({ falseColor: 'turbo' })?.channel).toBe('luma');
  });

  it('splits the filter: the tone, then the rest', () => {
    const adjustments = { exposure: 1, gamma: 2, sharpen: 1, invert: true };
    const all = filterPrimitives(adjustments);
    const tone = filterPrimitives(adjustments, 'tone');
    const rest = filterPrimitives(adjustments, 'rest');
    expect([...tone, ...rest]).toEqual(all);
    expect(tone[0].functions[0]).toMatchObject({ type: 'linear', slope: 2, intercept: 0 });
    expect(rest.map(primitive => primitive.type)).toEqual(['feConvolveMatrix', 'feComponentTransfer']);
  });
});

describe('the layer of tiles', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sharedTiles.clear();
  });

  const context = { setTransform() {}, clearRect() {} };
  const controller = {
    imageTransform: () => ({ origin: { x: 0, y: 0 }, scale: 1 }),
    onDraw: () => () => {},
  };
  const layer = props => <TileLayer controller={controller} size={{ width: 300, height: 300 }} active width={300} height={300} {...props} />;

  it("shows the viewer's rendering until every tile in view arrived, then all of them", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    const pending = {};
    const load = vi.fn(tile => new Promise(resolve => {
      pending[`${tile.tx},${tile.ty}`] = () => resolve({ value: `tile ${tile.tx},${tile.ty}`, bytes: 1 });
    }));
    const paint = vi.fn();
    const onState = vi.fn();
    const { rerender } = render(layer({ tilesKey: 'one', load, paint, onState }));
    await act(async () => {});
    expect(Object.keys(pending).sort()).toEqual(['0,0', '0,1', '1,0', '1,1']);
    await act(async () => {
      pending['0,0']();
      pending['1,0']();
      pending['0,1']();
    });
    await act(() => new Promise(resolve => requestAnimationFrame(resolve)));
    expect(paint).not.toHaveBeenCalled();
    await act(async () => pending['1,1']());
    await vi.waitFor(() => expect(paint).toHaveBeenCalled());
    expect(onState).toHaveBeenLastCalledWith({ ready: true, error: null });
    const view = paint.mock.lastCall[1];
    expect(view.get({ scale: 1, tx: 1, ty: 1 })).toBe('tile 1,1');

    // other settings: the viewer's rendering again, at once
    paint.mockClear();
    rerender(layer({ tilesKey: 'two', load, paint, onState }));
    expect(paint).not.toHaveBeenCalled();
    expect(onState).toHaveBeenLastCalledWith({ ready: false, error: null });
  });

  it('asks for nothing while settings change', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
      const load = vi.fn(() => new Promise(() => {}));
      const { rerender } = render(layer({ tilesKey: 'one', load, paint: () => {}, delay: 250 }));
      act(() => vi.advanceTimersByTime(100));
      rerender(layer({ tilesKey: 'two', load, paint: () => {}, delay: 250 }));
      await act(async () => vi.advanceTimersByTime(200));
      expect(load).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTime(100));
      expect(load).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});
