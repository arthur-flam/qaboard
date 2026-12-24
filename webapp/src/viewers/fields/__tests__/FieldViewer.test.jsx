// What the viewer of fields says. What it draws: e2e/fields.spec.js
import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import OpenSeadragon from 'openseadragon';
import { screen, within } from '@testing-library/react';

import { OutputViewer } from '../../OutputViewer';
import { renderWithProviders } from '../../../test-utils';

const fixture = name => fs.readFileSync(path.join(import.meta.dirname, '../../../../../tests/fixtures/fields', name));
const npy = (width, height, value_at) => {
  const text = `{'descr': '<f4', 'fortran_order': False, 'shape': (${height}, ${width}), }`;
  const header = Buffer.from(`\x93NUMPY\x01\x00\x00\x00${text.padEnd(117)}\n`, 'latin1');
  header.writeUInt16LE(118, 8);
  const data = Float32Array.from({ length: width * height }, (_, i) => value_at(i % width, Math.floor(i / width)));
  return Buffer.concat([header, Buffer.from(data.buffer)]);
};
// OpenSeadragon checks for canvases when it loads: jsdom has none, we fake their 2D context
OpenSeadragon.supportsCanvas = true;
const fakeContext = () => new Proxy({}, {
  get: (target, key) => {
    if (key in target) return target[key];
    if (key === 'getImageData') return (...args) => ({ data: new Uint8ClampedArray(4 * args[2] * args[3]), width: args[2], height: args[3] });
    if (key === 'measureText') return () => ({ width: 10 });
    return () => {};
  },
  set: (target, key, value) => (target[key] = value, true),
});
const files = {
  '/new/t.npy': npy(6, 5, (x, y) => (x === 1 && y === 1 ? NaN : x + 10 * y + (x === 4 && y === 2 ? -3 : 0))),
  '/ref/t.npy': npy(6, 5, (x, y) => x + 10 * y),
  '/same/t.npy': npy(6, 5, (x, y) => (x === 1 && y === 1 ? NaN : x + 10 * y + (x === 4 && y === 2 ? -3 : 0))),
  '/wide/t.npy': npy(7, 5, () => 1),
  '/new/objects.npy': fixture('refused.objects.npy'),
  '/new/stack.npy': fixture('numpy.stack.npy'),
  '/new/both.npz': fixture('numpy.npz'),
};
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(fakeContext);
  vi.stubGlobal('ImageData', class {});
  vi.stubGlobal('fetch', vi.fn(async url => url in files ? new Response(files[url]) : new Response('', { status: 404, statusText: 'NOT FOUND' })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const run = (id, folder) => ({ id, output_dir_url: `/${folder}` });
const render = (file, reference, props) => renderWithProviders(<OutputViewer path={file} output_new={run(1, 'new')} output_ref={reference && run(2, reference)} {...props}/>);

describe('the viewer of fields', () => {
  it('says how far the field is from the reference, and what only one of them has', async () => {
    render('t.npy', 'ref');
    const summary = await screen.findByTestId('field-difference');
    expect(summary).toHaveTextContent('new − reference');
    expect(summary).toHaveTextContent('largest −3');
    expect(within(summary).getByRole('button', { name: 'at x 4 y 2' })).toBeInTheDocument();
    expect(summary).toHaveTextContent('1 only in reference');
    expect(screen.getByText('1 missing in new')).toBeInTheDocument();
    // the same colors for both: from the lowest value of the two to the highest
    expect(screen.getByLabelText('Values: value of the first color')).toHaveValue('0');
    expect(screen.getByLabelText('Values: value of the last color')).toHaveValue('45');
  });

  it('says when nothing differs', async () => {
    render('t.npy', 'same');
    expect(await screen.findByText('the same values')).toBeInTheDocument();
  });

  it("doesn't subtract fields of other shapes", async () => {
    render('t.npy', 'wide');
    expect(await screen.findByText(/Not subtracted. They don't have the same shape: 6 × 5 for new, 7 × 5 for reference/)).toBeInTheDocument();
  });

  it('has a slider for each other dimension, and a menu of the variables', async () => {
    const { unmount } = render('stack.npy');
    expect(await screen.findByText('axis 0')).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'axis 0' })).toBeInTheDocument();
    unmount();
    render('both.npz');
    expect(await screen.findByLabelText('Variable')).toHaveDisplayValue('pressure');
  });

  it("says why it can't show a file, and waits for a click before downloading a large one", async () => {
    const { unmount } = render('objects.npy');
    expect(await screen.findByText(/Python objects \(pickle\)/)).toBeInTheDocument();
    unmount();
    render('t.npy', null, { manifests: { new: { 't.npy': { st_size: 4e8 } } } });
    expect(await screen.findByRole('button', { name: 'Show it' })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith('/new/t.npy', expect.anything());
  });
});
