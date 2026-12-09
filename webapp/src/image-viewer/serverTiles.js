// Tiles the app computes from the images' own values (e.g. on its server), drawn over what the viewer shows.
//
// The viewer shows 8-bit tiles. For images with more bits (16-bit, float, raw), the app can give tiles computed from
// their values: the display adjustments applied without 8-bit steps (getLevelsTile), and the largest difference of
// two images in each cell (getDiffTile). The viewer shows its own rendering at once, and these over it once they
// arrive: see TileLayer in serverLayers.jsx.
//
// A tile has TILE x TILE cells; at scale s (a power of 2), a cell is s x s pixels of the image. We ask only for the
// tiles in view, at the scale of the zoom (a cell no larger than a screen pixel), and stop asking for those that left
// it. Tiles of other scales that already arrived are drawn first, the coarsest first: zooming shows them until the
// sharper ones arrive.
//
// Change together with backend/backend/api/value_tiles.py: TILE, the codes of the differences.

export const TILE = 256;
export const MAX_SCALE = 2 ** 12;

// The differences come coded in 8 bits: 0 is none, then STEPS_PER_OCTAVE codes per doubling from DIFF_MIN, in the
// 0-255 scale of the display (half a step of 16-bit values)
export const DIFF_MIN = 255 / 65535 / 2;
export const STEPS_PER_OCTAVE = 14;
const HALF_CODE = 2 ** (0.5 / STEPS_PER_OCTAVE);
export const DIFFERENCES = Float32Array.from({ length: 256 }, (_, code) => code === 0 ? 0 : DIFF_MIN * 2 ** ((code - 1) / STEPS_PER_OCTAVE));


// --- Which tiles ---

// The scale of the tiles for a zoom (screen pixels per image pixel): the largest whose cells aren't larger than a
// screen pixel. On screens with more pixels per CSS pixel, CSS pixels: 4 times fewer tiles, as sharp as the zoom shows.
export const scaleFor = zoom => {
  if (!(zoom > 0)) return null;
  let scale = 1;
  while (scale * 2 <= 1 / zoom && scale < MAX_SCALE) scale *= 2;
  return scale;
};

// The tiles of the image in view at `scale`: [{ scale, tx, ty, x, y, w, h }] (x, y, w, h: in the image's pixels)
// transform: where the image is drawn ({ origin, scale }: CSS pixels, see pixels.js), view: the pane's { width, height }
export const tilesInView = (transform, view, size, scale) => {
  if (!transform?.scale || !size?.width || !scale) return [];
  const side = TILE * scale;
  const x0 = Math.max(0, -transform.origin.x / transform.scale);
  const y0 = Math.max(0, -transform.origin.y / transform.scale);
  const x1 = Math.min(size.width, (view.width - transform.origin.x) / transform.scale);
  const y1 = Math.min(size.height, (view.height - transform.origin.y) / transform.scale);
  if (x1 <= x0 || y1 <= y0) return [];
  const tiles = [];
  for (let ty = Math.floor(y0 / side); ty * side < y1; ty++)
    for (let tx = Math.floor(x0 / side); tx * side < x1; tx++) {
      const x = tx * side;
      const y = ty * side;
      tiles.push({ scale, tx, ty, x, y, w: Math.min(side, size.width - x), h: Math.min(side, size.height - y) });
    }
  return tiles;
};


// --- The tiles we have ---

// Tiles of all the viewers of the page, the least recently used dropped past `budget` bytes. A tile that leaves the view
// before it arrives is aborted: the app stops working for what nobody will see (see keep).
const RETRY_AFTER = 30_000;
export class TileCache {
  constructor({ budget = 160 * 2 ** 20 } = {}) {
    this.budget = budget;
    this.bytes = 0;
    // key => { status: 'loading' | 'ready' | 'error', value, bytes, abort, owner, promise }
    this.entries = new Map();
    this.listeners = new Set();
  }

  subscribe = listener => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  notify() {
    this.listeners.forEach(listener => listener());
  }

  // The tile, once it arrived, else undefined (null if it failed)
  get(key) {
    const entry = this.entries.get(key);
    if (!entry || entry.status === 'loading') return undefined;
    if (entry.status === 'error') return null;
    // recently used
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  error(key) {
    return this.entries.get(key)?.error ?? null;
  }

  // Asks for a tile, if we don't have it or aren't loading it (or it failed over RETRY_AFTER ms ago).
  // load: signal => Promise of { value, bytes }. owner: who asks (a layer), for keep
  request(key, load, owner = null) {
    const known = this.entries.get(key);
    if (known && !(known.status === 'error' && Date.now() - known.at > RETRY_AFTER)) return;
    const abort = new AbortController();
    const entry = { status: 'loading', abort, owner };
    this.entries.set(key, entry);
    entry.promise = Promise.resolve()
      .then(() => load(abort.signal))
      .then(({ value, bytes = 0 }) => {
        if (this.entries.get(key) !== entry) return;
        Object.assign(entry, { status: 'ready', value, bytes, abort: null });
        this.bytes += bytes;
        this.evict(key);
        this.notify();
      }, error => {
        if (this.entries.get(key) !== entry) return;
        if (abort.signal.aborted || error?.name === 'AbortError' || error?.name === 'CanceledError') {
          this.entries.delete(key);
          return;
        }
        Object.assign(entry, { status: 'error', error: error?.message ?? String(error), abort: null, at: Date.now() });
        this.notify();
      });
  }

  // Aborts the tiles `owner` asked for that are still loading and aren't in `keys` (a Set): they left the view
  keep(owner, keys) {
    for (const [key, entry] of this.entries)
      if (entry.status === 'loading' && entry.owner === owner && !keys.has(key)) {
        entry.abort.abort();
        this.entries.delete(key);
      }
  }

  evict(keep) {
    for (const [key, entry] of this.entries) {
      if (this.bytes <= this.budget) break;
      if (key === keep || entry.status !== 'ready') continue;
      this.entries.delete(key);
      this.bytes -= entry.bytes;
      entry.value?.close?.();
    }
  }

  clear() {
    for (const entry of this.entries.values()) {
      entry.abort?.abort();
      entry.value?.close?.();
    }
    this.entries.clear();
    this.bytes = 0;
  }
}

export const sharedTiles = new TileCache();


// --- Drawing ---

// Draws the tiles we have for the view into a 2D context, in device pixels: the coarser ones first (up to `coarsest`
// times coarser), then sharper ones over them. sourceOf(tile) is what to draw for a tile ({ scale, tx, ty, x, y, w, h }),
// or null when we don't have it. Returns whether every tile in view at `scale` was drawn.
export const drawTiles = (context, { transform, view, size, scale, ratio = 1, coarsest = 16, sourceOf }) => {
  const tiles = tilesInView(transform, view, size, scale);
  if (!tiles.length) return false;
  const top = Math.min(MAX_SCALE, scale * coarsest);
  let complete = true;
  for (let s = top; s >= scale; s /= 2) {
    for (const tile of s === scale ? tiles : tilesInView(transform, view, size, s)) {
      const source = sourceOf(tile);
      if (!source) {
        if (s === scale) complete = false;
        continue;
      }
      const left = (transform.origin.x + tile.x * transform.scale) * ratio;
      const top_ = (transform.origin.y + tile.y * transform.scale) * ratio;
      // each cell a square once zoomed in
      context.imageSmoothingEnabled = transform.scale * s * ratio < 1;
      context.drawImage(source, left, top_, tile.w * transform.scale * ratio, tile.h * transform.scale * ratio);
    }
  }
  return complete;
};


// --- The differences ---

// What a tile of differences shows with a method of the difference (metrics.js), as two canvases of its cells:
// `fill` (colors, or null) and `hatch` (where the values differ though nothing shows: an alpha mask, or null).
// value: { width, height, codes } (codes: the largest difference per channel, RGB, see DIFFERENCES)
//   exact: red where the values differ at all
//   absolute: the largest difference per channel, amplified (opaque), hatched where it's too small to show
//   the others (on the displayed colors): hatched where the values differ by less than a displayed step
const RED = [230, 30, 30];
export const colorizeDifferences = ({ width, height, codes }, { method, gain = 1 }) => {
  const fill = method === 'exact' || method === 'absolute' ? new Uint8ClampedArray(width * height * 4) : null;
  const hatch = method === 'exact' ? null : new Uint8ClampedArray(width * height * 4);
  let hatched = false;
  for (let p = 0; p < width * height; p++) {
    const i = 3 * p;
    const o = 4 * p;
    const r = DIFFERENCES[codes[i]];
    const g = DIFFERENCES[codes[i + 1]];
    const b = DIFFERENCES[codes[i + 2]];
    const largest = Math.max(r, g, b);
    if (method === 'exact') {
      if (largest > 0) {
        fill[o] = RED[0];
        fill[o + 1] = RED[1];
        fill[o + 2] = RED[2];
        fill[o + 3] = 255;
      }
      continue;
    }
    if (method === 'absolute') {
      fill[o] = Math.min(255, r * gain);
      fill[o + 1] = Math.min(255, g * gain);
      fill[o + 2] = Math.min(255, b * gain);
      fill[o + 3] = 255;
      if (largest > 0 && largest * gain < 0.5) {
        hatch[o + 3] = 255;
        hatched = true;
      }
      continue;
    }
    // codes are within half a code of the difference: one displayed step decodes as 0.996
    if (largest > 0 && largest * HALF_CODE < 1) {
      hatch[o + 3] = 255;
      hatched = true;
    }
  }
  return { fill, hatch: hatched ? hatch : null, width, height };
};
