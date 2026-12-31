// What tiles show of files that have no picture: the first lines of a text, the waveform of a sound. Asked for by the tiles near the screen, once per file.
import { queryOptions } from "@tanstack/react-query";

import { ref } from "../publicIds";
import { summarize } from "../viewers/audio/dsp";
import { inputQuery } from "./api";
import { lines_of, plain_text } from "./textLines";

const text_bytes = 2048;
// decoded in memory, by tiles nobody asked to play
const max_sound_bytes = 10 * 1024 ** 2;

// Where the input's file is, or null. (`/inputs/<id>/file` only has images.) Lists say it, but not always
const url_of = async (client, project, input) => {
  if (input.url) return input.url;
  const { file_url, is_folder } = await client.ensureQueryData(inputQuery(project, ref(input))) ?? {};
  return file_url && !is_folder ? file_url : null;
};

const start_of = async (url, signal) => {
  const response = await fetch(url, { headers: { Range: `bytes=0-${text_bytes - 1}` }, signal });
  // an empty file has no range
  if (response.status === 416) return new Uint8Array();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (response.status === 206 || !response.body) return new Uint8Array(await response.arrayBuffer()).slice(0, text_bytes);
  // a server that sends all of it: only its start is read
  const reader = response.body.getReader(), start = new Uint8Array(text_bytes);
  let length = 0;
  while (length < text_bytes) {
    const { done, value } = await reader.read();
    if (done) break;
    start.set(value.subarray(0, text_bytes - length), length);
    length += Math.min(value.length, text_bytes - length);
  }
  reader.cancel().catch(() => {});
  return start.slice(0, length);
};

// The first lines, or null when there's nothing to read: empty, or not text whatever its name says
export const first_lines = bytes => {
  if (bytes.includes(0)) return null;
  // (a character can be cut at the end)
  const lines = lines_of(plain_text(new TextDecoder().decode(bytes)).replace(/\uFFFD+$/, ''));
  while (lines.length > 0 && !lines.at(-1).trim()) lines.pop();
  return lines.length > 0 ? lines : null;
};

const kept = { staleTime: Infinity, gcTime: 10 * 60 * 1000, retry: false, refetchOnWindowFocus: false };
export const textStartQuery = (project, input) => queryOptions({
  queryKey: ['text-start', project, ref(input)],
  queryFn: async ({ client, signal }) => {
    const url = await url_of(client, project, input);
    return url && first_lines(await start_of(url, signal));
  },
  ...kept,
});

// Two sounds at a time: a page of them would freeze the browser, and hold all their samples
const at_once = 2;
let busy = 0;
const waiting = [];
const in_turn = async (task, signal) => {
  if (busy >= at_once) await new Promise(resolve => { waiting.push(resolve); });
  else busy++;
  try {
    // scrolled away meanwhile
    signal?.throwIfAborted();
    return await task();
  } finally {
    // its place goes to the next one
    const next = waiting.shift();
    if (next) next();
    else busy--;
  }
};

// {url, duration, summary (dsp.js), peak, sample_rate}, or {url} alone: too big, or not one that the browser decodes. null: no file that
// the server gives
export const soundQuery = (project, input) => queryOptions({
  queryKey: ['sound-waveform', project, ref(input)],
  queryFn: async ({ client, signal }) => {
    const url = await url_of(client, project, input);
    return url && in_turn(async () => {
      const { decodeAudio } = await import('../viewers/audio/tracks');
      const response = await fetch(url, { signal });
      if (!response.ok) return null;
      if (!(Number(response.headers.get('Content-Length') ?? Infinity) <= max_sound_bytes)) {
        response.body?.cancel().catch(() => {});
        return { url };
      }
      const bytes = await response.arrayBuffer();
      try {
        const { sample_rate, channels } = await decodeAudio(bytes);
        const length = channels[0]?.length ?? 0;
        if (!length) return { url };
        // 4,096 bins: enough for tiles, the samples aren't kept
        const summary = summarize(channels, Math.max(1, Math.floor(length / 4096)));
        const peak = summary.max.reduce((most, high, i) => Math.max(most, high, -summary.min[i]), 0);
        return { url, duration: length / sample_rate, sample_rate, summary, peak };
      } catch {
        return { url };
      }
    }, signal);
  },
  ...kept,
});

export const bars_shown = 56;
// The part of a sound that shows a time of it: with some of what's before and after. All of it without a time
export const sound_view = (duration, region) => {
  if (!region) return { from: 0, to: duration };
  const around = Math.max(0.4 * (region.end - region.start), Math.min(0.5, duration * 0.1));
  return { from: Math.max(0, region.start - around), to: Math.min(duration, Math.max(region.end + around, region.start + 0.01)) };
};
