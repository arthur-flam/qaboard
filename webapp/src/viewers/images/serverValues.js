// What the server reads of images (by their `file`, a /s/... URL), for the image viewer's props (src/image-viewer):
// their own values (raw, 16-bit...), tiles computed from them, their analysis. Shared by the viewer of runs' images
// (QaboardImageViewer.jsx) and of inputs (inputs/InputImage.jsx). The server answers signed-in users only.
import { http } from '../../api/http';

// The image's own values (e.g. 16-bit, raw...), read by the server, as binary: the viewer asks for tiles of 64x64, and
// a patch of 256x256 to guess the sensor of the analysis panel
const TYPED_ARRAYS = {
  uint8: Uint8Array, int8: Int8Array, uint16: Uint16Array, int16: Int16Array,
  uint32: Uint32Array, int32: Int32Array, float32: Float32Array, float64: Float64Array,
};
export const getPixels = async (image, { x, y, w, h }, { signal }) => {
  const { data, headers } = await http.get('/api/v1/output/image/pixels', {
    params: { image_url: image.file, x, y, w, h, format: 'binary' },
    responseType: 'arraybuffer',
    signal,
  });
  const [height, width, channels = 1] = headers.get('X-Pixels-Shape').split(',').map(Number);
  const TypedArray = TYPED_ARRAYS[headers.get('X-Pixels-Dtype')] ?? Float64Array;
  return { data: new TypedArray(data), width, height, channels, mode: headers.get('X-Pixels-Mode') ?? undefined, sensor: sensorOf(headers.get('X-Pixels-Sensor')) };
};

// Binary answers: an error's body is JSON ({ error }) all the same, for users to read why
const binaryGet = async (url, params, responseType, signal) => {
  try {
    return await http.get(url, { params, responseType, signal });
  } catch (error) {
    const body = error?.response?.data;
    if (body instanceof ArrayBuffer || body instanceof Blob) {
      const text = body instanceof Blob ? await body.text() : new TextDecoder().decode(body);
      let message = null;
      try {
        message = JSON.parse(text)?.error;
      } catch {
        // not JSON: the status says it
      }
      if (typeof message === 'string' && message) throw new Error(message, { cause: error });
    }
    throw error;
  }
};
// Tiles the server computes from the images' own values (backend/backend/api/value_tiles.py): the display
// adjustments' tone, as a PNG, and the difference of two images, as log codes (image-viewer/serverTiles.js): in each
// cell the largest of its pixels, or their RMS or mean (`aggregation`). 'max' is what servers answer without being
// asked, so we don't ask: a server from before the aggregations ignores the parameter and answers the largest.
export const getLevelsTile = async (image, { scale, x, y, tone }, { signal }) => {
  const { data } = await binaryGet('/api/v1/output/image/levels-tile', { image_url: image.file, scale, x, y, ...tone }, 'blob', signal);
  return createImageBitmap(data);
};
const inflate = async data => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
export const diffTileParams = (image, other, { scale, x, y, aggregation }) => ({
  image_url: image.file, image_url_ref: other.file, scale, x, y,
  ...(aggregation && aggregation !== 'max' ? { aggregation } : {}),
});
export const getDiffTile = async (image, other, tile, { signal }) => {
  const { data, headers } = await binaryGet('/api/v1/output/image/diff-tile', diffTileParams(image, other, tile), 'arraybuffer', signal);
  const [height, width] = headers.get('X-Tile-Shape').split(',').map(Number);
  return { width, height, codes: await inflate(data) };
};

// The analysis of an image's own values over a region, computed by the server over all its pixels
// (backend/backend/image_analysis.py): the viewer doesn't read them all
const layoutParams = layout => layout.kind === 'channels'
  ? { layout: 'channels', count: layout.count }
  : { layout: 'cfa', period: layout.period, cells: layout.cells.join(','), plane: layout.plane };
const levelParams = ({ black, white }) => ({ ...(black != null ? { black } : {}), ...(white != null ? { white } : {}) });
export const getImageAnalysis = async (image, { region, layout, ...levels }, { signal }) => {
  try {
    const { data } = await http.get('/api/v1/output/image/analysis', {
      params: { image_url: image.file, ...region, ...layoutParams(layout), ...levelParams(levels) },
      signal,
    });
    return data;
  } catch (error) {
    // a server without it: the viewer reads the pixels
    if (error?.response?.status === 404) return null;
    throw error;
  }
};

// The pixels of a region in a range of values: a mask, downsampled to about maxPixels cells
export const getImageHighlight = async (image, { region, layout, lo, hi, shown, maxPixels }, { signal }) => {
  const { data, headers } = await http.get('/api/v1/output/image/highlight', {
    params: { image_url: image.file, ...region, ...layoutParams(layout), lo, hi, shown: shown.map(Number).join(','), max_pixels: maxPixels },
    responseType: 'arraybuffer',
    signal,
  });
  const [h, w] = headers.get('X-Mask-Shape').split(',').map(Number);
  const [x, y] = headers.get('X-Mask-Region').split(',').map(Number);
  const bytes = new Uint8Array(data);
  return {
    x, y, w, h,
    scale: Number(headers.get('X-Mask-Scale')),
    inside: bytes.subarray(0, w * h),
    outside: bytes.subarray(w * h, 2 * w * h),
    selected: Number(headers.get('X-Mask-Selected')),
    total: Number(headers.get('X-Mask-Total')),
  };
};

// What the image's reader on the server says about its sensor (backend/backend/sensor.py), for the viewer's analysis
export const sensorOf = header => {
  if (!header) return undefined;
  let info;
  try {
    info = JSON.parse(header);
  } catch {
    return undefined;
  }
  const crop = info.crop && { x: info.crop.x, y: info.crop.y, fullWidth: info.crop.full_width, fullHeight: info.crop.full_height };
  return {
    cfa: info.cfa ?? undefined,
    bitDepth: info.bit_depth ?? undefined,
    blackLevel: info.black_level ?? undefined,
    whiteLevel: info.white_level ?? undefined,
    mono: info.mono ?? undefined,
    crop: crop ?? undefined,
    source: "the file's metadata, from the server's image reader",
    fields: info.fields,
  };
};
