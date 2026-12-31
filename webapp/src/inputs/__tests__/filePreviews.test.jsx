/**
 * What tiles show of files without a picture (FilePreview.jsx, fileStarts.js): the first lines of a text, the waveform of a sound.
 * Run with: cd webapp && npm test -- filePreviews
 */
import { screen, waitFor } from '@testing-library/react';

import { renderWithProviders } from '../../test-utils';
import { SoundPreview, TextPreview } from '../FilePreview';
import { first_lines, sound_view } from '../fileStarts';

const bytes = text => new TextEncoder().encode(text);
const input = { id: 1, public_id: 'abcdabcdabcdabcd', path: 'a.log', url: '/s/data/a.log' };

// 16 bits, mono: silence then a loud second half
const wav = (samples = 8000) => {
  const view = new DataView(new ArrayBuffer(44 + 2 * samples));
  const write = (at, text) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + 2 * samples, true); write(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, 2 * samples, true);
  for (let i = samples / 2; i < samples; i++) view.setInt16(44 + 2 * i, i % 2 ? 20000 : -20000, true);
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
  expect(first_lines(bytes('é').slice(0, 1))).toBe(null);
  expect(first_lines(new Uint8Array([97, ...bytes('é').slice(0, 1)]))).toEqual(['a']);
});

test('a text asks for its start only, also when the server sends it all', async () => {
  const fetch = serve(() => new Response(`first\n${'x'.repeat(5000)}`, { status: 200 }));
  renderWithProviders(<TextPreview project="p" input={input}>Text</TextPreview>);
  expect(await screen.findByText('first')).toBeInTheDocument();
  expect(fetch.mock.calls[0][0]).toBe('/s/data/a.log');
  expect(fetch.mock.calls[0][1].headers).toEqual({ Range: 'bytes=0-2047' });
  expect(screen.getByText(/^x+$/).textContent).toHaveLength(2048 - 6);
});

test('a text that cannot be read shows what it is', async () => {
  const fetch = serve(() => new Response('', { status: 404 }));
  renderWithProviders(<TextPreview project="p" input={input}>Text</TextPreview>);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.getByText('Text')).toBeInTheDocument();
});

test('the waveform of a sound, read once for its tiles', async () => {
  const fetch = serve(() => { const body = wav(); return new Response(body, { status: 200, headers: { 'Content-Length': String(body.byteLength) } }); });
  const sound = { ...input, path: 'a.wav', url: '/s/data/a.wav' };
  renderWithProviders(<><SoundPreview project="p" input={sound} label="Audio · .wav">none</SoundPreview><SoundPreview project="p" input={sound} label="Again">none</SoundPreview></>);
  expect(await screen.findByText('Audio · .wav')).toHaveTextContent('0:01');
  expect(screen.queryByText('none')).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  const heights = [...screen.getByText('Audio · .wav').parentElement.querySelectorAll('rect')].map(bar => Number(bar.getAttribute('height')));
  expect([heights[0], heights.at(-1)]).toEqual([2, 100]);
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
