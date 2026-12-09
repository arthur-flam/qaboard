// Layers of tiles the app computes from the images' own values (serverTiles.js), over the viewer's own rendering.
//
// The viewer always draws what it can at once: the 8-bit tiles, adjusted by an SVG filter, their difference on the
// GPU. These layers draw the app's tiles over it once they arrive, without flicker:
// - a new setting (e.g. other levels) shows the viewer's rendering at once, then the app's tiles once every tile in
//   view arrived: all at once, not tile by tile. Until then, the layer draws nothing: never a blank frame.
// - moving the image, tiles of other scales that we have stand in for those on their way.
// - we ask for tiles only once a setting stayed a moment (users drag sliders), only for the tiles in view, and stop
//   asking for those that left it.
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { pixelDensityRatio } from './comparison';
import { normalizeDiff } from './metrics';
import { sizeCanvas } from './overlays';
import { colorizeDifferences, drawTiles, scaleFor, sharedTiles, tilesInView } from './serverTiles';
import { imageKey } from './sources';

// `value`, once it stayed the same for `delay` ms (null until then)
const useSettled = (value, delay) => {
  const [settled, setSettled] = useState(null);
  useEffect(() => {
    if (!delay) return;
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return delay ? settled : value;
};

// The tiles of a pane (`pane`: the geometry of 'a' or 'b'), for `tilesKey` (what they show: changes ask for others).
// load(tile, signal): a Promise of { value, bytes }. paint(context, view): draws the tiles we have, view.get(tile) gives
// a tile's value. onState({ ready, error }), if given, says whether the layer shows tiles, and why some failed.
export const TileLayer = ({ controller, pane = 'a', size, active, width, height, tilesKey, load, paint, delay = 0, onState, className = 'qiv-server-tiles', style }) => {
  const canvas = useRef(null);
  const [owner] = useState(() => ({}));
  const settled = useSettled(active ? tilesKey : null, delay);
  // the keys whose tiles in view all arrived once: we draw them from then on
  const revealed = useRef(new Set());
  const reported = useRef(null);

  const report = (ready, error) => {
    const state = `${ready}|${error}`;
    if (!onState || reported.current === state) return;
    reported.current = state;
    onState({ ready, error });
  };
  const draw = () => {
    const element = canvas.current;
    if (!element) return;
    const ratio = pixelDensityRatio();
    sizeCanvas(element, width, height, ratio);
    const context = element.getContext('2d');
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, element.width, element.height);
    const transform = controller.imageTransform(pane);
    if (!active || !tilesKey || settled !== tilesKey || !transform?.scale || !size?.width) {
      sharedTiles.keep(owner, new Set());
      report(false, null);
      return;
    }
    const view = { width, height };
    const scale = scaleFor(transform.scale);
    const keyOf = tile => `${tilesKey}|${tile.scale}|${tile.tx}|${tile.ty}`;
    const tiles = tilesInView(transform, view, size, scale);
    const keys = new Set(tiles.map(keyOf));
    tiles.forEach(tile => sharedTiles.request(keyOf(tile), signal => load(tile, signal), owner));
    sharedTiles.keep(owner, keys);
    const values = tiles.map(tile => sharedTiles.get(keyOf(tile)));
    const error = tiles.map(tile => sharedTiles.error(keyOf(tile))).find(Boolean) ?? null;
    // until every tile in view arrived (or failed), the viewer's rendering shows
    if (!values.some(value => value === undefined)) revealed.current.add(tilesKey);
    const shown = revealed.current.has(tilesKey);
    report(shown && values.some(Boolean), error);
    if (!shown) return;
    paint(context, { transform, view, size, scale, ratio, get: tile => sharedTiles.get(keyOf(tile)) ?? null });
  };
  const redraw = useEffectEvent(draw);
  useEffect(() => controller.onDraw(() => redraw()), [controller]);
  // tiles arrive: once per frame
  useEffect(() => {
    let frame = null;
    const unsubscribe = sharedTiles.subscribe(() => {
      if (frame === null) frame = requestAnimationFrame(() => {
        frame = null;
        redraw();
      });
    });
    return () => {
      unsubscribe();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);
  // oxlint-disable-next-line react/exhaustive-deps
  useEffect(() => redraw(), [active, tilesKey, settled, width, height, size?.width, size?.height, paint]);
  // what's still on its way, nobody will see
  useEffect(() => () => sharedTiles.keep(owner, new Set()), [owner]);
  return <canvas ref={canvas} className={className} style={{ width, height, ...style }} />;
};


// --- Levels ---

// A pane's image with display adjustments applied to its own values by the app: getLevelsTile(image, { scale, x, y,
// tone }, { signal }) resolves to what to draw (an ImageBitmap). tone: toneOf(adjustments), see adjustments.js.
// filter: the CSS filter of the adjustments the tiles don't have (sharpening, false colors...).
export const LevelsLayer = ({ controller, pane, image, size, tone, active, width, height, getLevelsTile, filter }) => {
  const key = image && tone ? `levels|${imageKey(image)}|${JSON.stringify(tone)}` : null;
  const load = (tile, signal) => getLevelsTile(image, { scale: tile.scale, x: tile.tx, y: tile.ty, tone }, { signal })
    .then(value => ({ value, bytes: 4 * (value?.width ?? 0) * (value?.height ?? 0) }));
  const paint = (context, view) => drawTiles(context, { ...view, sourceOf: view.get });
  return <TileLayer
    controller={controller}
    pane={pane}
    size={size}
    active={active && !!getLevelsTile}
    width={width}
    height={height}
    tilesKey={key}
    load={load}
    paint={paint}
    // users drag the sliders
    delay={250}
    style={{ filter }}
  />;
};


// --- Differences ---

// What a tile of differences shows, as canvases, made once per tile and setting
const rendered = new WeakMap();
const toCanvas = (pixels, width, height) => {
  if (!pixels) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.putImageData(new ImageData(pixels, width, height), 0, 0);
  return canvas;
};
const renderedOf = (value, method, gain) => {
  let by_setting = rendered.get(value);
  if (!by_setting) rendered.set(value, by_setting = new Map());
  const setting = `${method}|${gain}`;
  let canvases = by_setting.get(setting);
  if (!canvases) {
    const { fill, hatch, width, height } = colorizeDifferences(value, { method, gain });
    canvases = { fill: toCanvas(fill, width, height), hatch: toCanvas(hatch, width, height) };
    by_setting.set(setting, canvases);
  }
  return canvases;
};

// Red stripes, in device pixels: where the values differ though the difference shows nothing
export const HATCH = { color: 'rgba(230, 30, 30, 0.9)', period: 6 };
let stripes = null;
const stripesOf = (context, ratio) => {
  const period = Math.max(3, Math.round(HATCH.period * ratio));
  if (stripes?.period !== period) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = period;
    const tile_context = tile.getContext('2d');
    tile_context.fillStyle = HATCH.color;
    for (let y = 0; y < period; y++)
      for (let x = 0; x < period; x++)
        if ((x + y) % period < period / 3) tile_context.fillRect(x, y, 1, 1);
    stripes = { period, tile };
  }
  return context.createPattern(stripes.tile, 'repeat');
};
const scratch = typeof document !== 'undefined' ? document.createElement('canvas') : null;

// The largest difference of the images' own values in each cell, from the app: getDiffTile(first, second, { scale, x,
// y }, { signal }) resolves to { width, height, codes } (serverTiles.js). Any change shows, and zoomed out a cell keeps
// its largest difference instead of averaging it. The images are in the geometry of pane 'a'.
export const DiffValuesLayer = ({ controller, first, second, size, diff, active, width, height, getDiffTile, onState }) => {
  // |first − second| = |second − first|: swapping the images asks for nothing
  const pair = first && second ? [first, second].sort((x, y) => imageKey(x) < imageKey(y) ? -1 : 1) : null;
  const key = pair ? `diff|${imageKey(pair[0])}|${imageKey(pair[1])}` : null;
  const load = (tile, signal) => getDiffTile(pair[0], pair[1], { scale: tile.scale, x: tile.tx, y: tile.ty }, { signal })
    .then(value => ({ value, bytes: 2 * value.codes.length }));
  const { method, gain } = normalizeDiff(diff);
  const paint = (context, view) => {
    const of = tile => {
      const value = view.get(tile);
      return value ? renderedOf(value, method, gain) : null;
    };
    drawTiles(context, { ...view, sourceOf: tile => of(tile)?.fill });
    if (method === 'exact' || !scratch) return;
    sizeCanvas(scratch, view.view.width, view.view.height, view.ratio);
    const scratch_context = scratch.getContext('2d');
    if (!scratch_context) return;
    scratch_context.setTransform(1, 0, 0, 1, 0, 0);
    scratch_context.globalCompositeOperation = 'source-over';
    scratch_context.clearRect(0, 0, scratch.width, scratch.height);
    drawTiles(scratch_context, { ...view, sourceOf: tile => of(tile)?.hatch });
    scratch_context.imageSmoothingEnabled = false;
    scratch_context.globalCompositeOperation = 'source-in';
    scratch_context.fillStyle = stripesOf(scratch_context, view.ratio);
    scratch_context.fillRect(0, 0, scratch.width, scratch.height);
    scratch_context.globalCompositeOperation = 'source-over';
    context.drawImage(scratch, 0, 0);
  };
  return <TileLayer
    controller={controller}
    pane="a"
    size={size}
    active={active && !!getDiffTile}
    width={width}
    height={height}
    tilesKey={key}
    load={load}
    paint={paint}
    onState={onState}
  />;
};
