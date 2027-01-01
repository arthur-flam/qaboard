/**
 * What tiles show of files without a picture (FilePreview.jsx, fileStarts.js): the first lines of a text, the waveform of a sound.
 * Run with: cd webapp && npm test -- filePreviews
 */
import { screen, waitFor } from '@testing-library/react';

import { makeQueryClient, renderWithProviders } from '../../test-utils';
import { inputQuery } from '../api';
import { SoundPreview, TextPreview, lines_layout, shared_start } from '../FilePreview';
import { first_lines, height_of, sound_view, textStartQuery } from '../fileStarts';

const bytes = text => new TextEncoder().encode(text);
const input = { id: 1, public_id: 'abcdabcdabcdabcd', path: 'a.log', url: '/s/data/a.log' };

// 16 bits, mono: silence then a loud second half
const wav = (level = 20000, samples = 8000) => {
  const view = new DataView(new ArrayBuffer(44 + 2 * samples));
  const write = (at, text) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + 2 * samples, true); write(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, 2 * samples, true);
  for (let i = samples / 2; i < samples; i++) view.setInt16(44 + 2 * i, i % 2 ? level : -level, true);
  return view.buffer;
};
const serve = answer => {
  const fetch = vi.fn(async () => answer());
  vi.stubGlobal('fetch', fetch);
  return fetch;
};
afterEach(() => vi.unstubAllGlobals());

test('the first lines of a text', () => {
  expect(first_lines(bytes('\u001b[31mred\u001b[0m\ntwo\n\n'))).toEqual(['red', 'two']);
  expect(first_lines(bytes('\n \n'))).toBe(null);
  expect(first_lines(new Uint8Array([97, 0, 98]))).toBe(null);
  // a character cut by the range
  expect(first_lines(bytes(`${'x'.repeat(2047)}é`).slice(0, 2048))).toEqual(['x'.repeat(2047)]);
  // not in UTF-8: windows-1252, then UTF-16
  expect(first_lines(new Uint8Array([99, 97, 102, 0xE9]))).toEqual(['café']);
  expect(first_lines(new Uint8Array([0xFF, 0xFE, 104, 0, 105, 0]))).toEqual(['hi']);
});

test('lines are shown whole when there is room, else without what they all start with, else cut', () => {
  const log = n => Array.from({ length: n }, (_, i) => `2027-01-04T10:00:4${i}Z ERROR sensor timeout`);
  expect(lines_layout(['short', 'x'.repeat(100)], 220)).toEqual({ start: '', rows: null });
  expect(lines_layout(log(6), 220)).toEqual({ start: '2027-01-04T10:00:', rows: null });
  // room for them all: nothing dropped
  expect(lines_layout(log(6), 340)).toEqual({ start: '', rows: null });
  expect(lines_layout(Array.from({ length: 3 }, (_, i) => `${i}${'x'.repeat(400)}`), 220)).toEqual({ start: '', rows: 3 });
  // words and numbers aren't cut, short starts stay
  expect(shared_start(['measured 100', 'measured 120'])).toBe('measured ');
  expect(shared_start(['a: 1', 'a: 2'])).toBe('');
  expect(shared_start(['the only line of it'])).toBe('');
  // (one long word: it froze the gallery)
  const start = performance.now();
  expect(shared_start(['1', '2'].map(end => `it is ${'a'.repeat(100_000)}${end}`))).toBe('');
  expect(shared_start(['1', '2'].map(end => `${'-'.repeat(100_000)}${end}`))).toHaveLength(100_000);
  expect(performance.now() - start).toBeLessThan(500);
});

test('a text asks for its start only, also when the server sends it all', async () => {
  const fetch = serve(() => new Response(`first\n${'x'.repeat(5000)}`, { status: 200 }));
  renderWithProviders(<TextPreview project="p" input={input}>Text</TextPreview>);
  expect(await screen.findByText('first')).toBeInTheDocument();
  expect(fetch.mock.calls[0][0]).toBe('/s/data/a.log');
  expect(fetch.mock.calls[0][1].headers).toEqual({ Range: 'bytes=0-2047' });
  // (longer than a tile shows)
  expect(screen.getByText(/^x+$/).textContent).toHaveLength(1000);
});

test('a text that cannot be read shows what it is', async () => {
  const fetch = serve(() => new Response('', { status: 404 }));
  renderWithProviders(<TextPreview project="p" input={input}>Text</TextPreview>);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.getByText('Text')).toBeInTheDocument();
});

test('an empty text says what it is, and is not asked for once its size is known', async () => {
  const fetch = serve(() => new Response('', { status: 416 }));
  const onUnread = vi.fn();
  const first = renderWithProviders(<TextPreview project="p" input={input} onUnread={onUnread}>Text</TextPreview>);
  await waitFor(() => expect(first.queryClient.getQueryData(textStartQuery('p', input).queryKey)).toBe(null));
  expect(screen.getByText('Text')).toBeInTheDocument();
  expect(onUnread).not.toHaveBeenCalled();
  first.unmount();
  fetch.mockClear();
  const queryClient = makeQueryClient();
  queryClient.setQueryData(inputQuery('p', input.public_id).queryKey, { ...input, size: 0 });
  renderWithProviders(<TextPreview project="p" input={input}>Text</TextPreview>, { queryClient });
  await waitFor(() => expect(queryClient.getQueryData(textStartQuery('p', input).queryKey)).toBe(null));
  expect(fetch).not.toHaveBeenCalled();
});

test('the waveform of a sound, read once for its tiles', async () => {
  const fetch = serve(() => { const body = wav(); return new Response(body, { status: 200, headers: { 'Content-Length': String(body.byteLength) } }); });
  const sound = { ...input, path: 'a.wav', url: '/s/data/a.wav' };
  renderWithProviders(<><SoundPreview project="p" input={sound} label="Audio · .wav">none</SoundPreview><SoundPreview project="p" input={sound} label="Again">none</SoundPreview></>);
  expect(await screen.findByText('Audio · .wav')).toHaveTextContent('0:01');
  expect(screen.queryByText('none')).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  const heights = [...screen.getByText('Audio · .wav').parentElement.querySelectorAll('rect')].map(bar => Number(bar.getAttribute('height')));
  expect(heights[0]).toBe(1);
  expect(heights.at(-1)).toBeCloseTo(100 * height_of(20000 / 32768), 3);
  expect(screen.queryByText('silent')).not.toBeInTheDocument();
});

test('the scale is the same for all sounds: a quiet one looks quiet, silence is flat and said', async () => {
  // full scale, -21 dBFS, -40, then under -60
  expect([height_of(1), height_of(0.09), height_of(0.01), height_of(0.0001)].map(height => Math.round(100 * height))).toEqual([100, 16, 3, 1]);
  serve(() => { const body = wav(10); return new Response(body, { status: 200, headers: { 'Content-Length': String(body.byteLength) } }); });
  renderWithProviders(<SoundPreview project="p" input={{ ...input, path: 'silent.wav' }} label="Audio">none</SoundPreview>);
  expect(await screen.findByText('silent')).toBeInTheDocument();
});

test('a big sound is not read', async () => {
  const fetch = serve(() => new Response('', { status: 200, headers: { 'Content-Length': String(50 * 1024 ** 2) } }));
  renderWithProviders(<SoundPreview project="p" input={{ ...input, path: 'a.wav' }} label="Audio">none</SoundPreview>);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.getByText('none')).toBeInTheDocument();
});

test('a time of a sound shows with what is around it, within the sound', () => {
  expect(sound_view(10, { start: 4, end: 6 })).toEqual({ from: 3.2, to: 6.8 });
  expect(sound_view(10, { start: 0, end: 10 })).toEqual({ from: 0, to: 10 });
  expect(sound_view(10)).toEqual({ from: 0, to: 10 });
});
