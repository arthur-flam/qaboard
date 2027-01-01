// What tiles show of files that have no picture: the first lines of a text, the waveform of a sound. Asked for by the tiles near the screen, once per file.
import { queryOptions } from "@tanstack/react-query";

import { ref } from "../publicIds";
import { resetAfterEachTest } from "../testState";
import { decode_text } from "../utils/decodeText";
import { inputQuery } from "./api";
import { lines_of, plain_text } from "./textLines";

const text_bytes = 2048;
// decoded in memory, by tiles nobody asked to play
const max_sound_bytes = 10 * 1024 ** 2;

// Known to be empty, from when the input was opened: asking for a part of it is an error (416), that browsers log
const is_empty = (client, project, input) => client.getQueryData(inputQuery(project, ref(input)).queryKey)?.size === 0;

// Where the input's file is, or null: nothing to read. (`/inputs/<id>/file` only has images.) Lists say it, but not always
const url_of = async (client, project, input) => {
  if (is_empty(client, project, input)) return null;
  if (input.url) return input.url;
  const { file_url, is_folder } = await client.ensureQueryData(inputQuery(project, ref(input))) ?? {};
  return file_url && !is_folder ? file_url : null;
};

const start_of = async (url, signal, most = text_bytes) => {
  const response = await fetch(url, { headers: { Range: `bytes=0-${most - 1}` }, signal });
  // an empty file has no range
  if (response.status === 416) return new Uint8Array();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (response.status === 206 || !response.body) return new Uint8Array(await response.arrayBuffer()).slice(0, most);
  // a server that sends all of it: only its start is read
  const reader = response.body.getReader(), start = new Uint8Array(most);
  let length = 0;
  while (length < most) {
    const { done, value } = await reader.read();
    if (done) break;
    start.set(value.subarray(0, most - length), length);
    length += Math.min(value.length, most - length);
  }
  reader.cancel().catch(() => {});
  return start.slice(0, length);
};

// The first lines, or null when there's nothing to read: empty, or not text whatever its name says
export const first_lines = (bytes, most = text_bytes) => {
  const { text } = decode_text(bytes, { is_partial: bytes.length >= most });
  if (text.includes('\0')) return null;
  const lines = lines_of(plain_text(text));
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

// The lines of a file that a region marks without quoting them, when they're near its start: read once for all its regions. Else null
const marked_bytes = 256 * 1024;
export const markedLinesQuery = (project, input, { first_line, last_line }) => queryOptions({
  queryKey: ['text-lines', project, ref(input)],
  queryFn: async ({ client, signal }) => {
    const url = await url_of(client, project, input);
    if (!url) return null;
    const bytes = await start_of(url, signal, marked_bytes);
    const lines = first_lines(bytes, marked_bytes);
    // the last one is cut
    return bytes.length >= marked_bytes ? lines?.slice(0, -1) ?? null : lines;
  },
  select: lines => lines?.length >= first_line ? lines.slice(first_line - 1, last_line) : null,
  ...kept,
});

// Two sounds at a time: a page of them would freeze the browser, and hold all their samples
const at_once = 2;
let busy = 0;
const waiting = [];
resetAfterEachTest(() => { busy = 0; waiting.length = 0; });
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
    else busy = Math.max(0, busy - 1);
  }
};

// {url, duration, levels}, or {url} alone: too big, or not one that the browser decodes. null: no file that
// the server gives
export const soundQuery = (project, input) => queryOptions({
  queryKey: ['sound-waveform', project, ref(input)],
  queryFn: async ({ client, signal }) => {
    const url = await url_of(client, project, input);
    return url && in_turn(async () => {
      const { sound_levels } = await import('../viewers/audio-viewer');
      const response = await fetch(url, { signal });
      if (!response.ok) return null;
      if (!(Number(response.headers.get('Content-Length') ?? Infinity) <= max_sound_bytes)) {
        response.body?.cancel().catch(() => {});
        return { url };
      }
      const bytes = await response.arrayBuffer();
      try {
        return { url, ...await sound_levels(bytes) };
      } catch {
        return { url };
      }
    }, signal);
  },
  ...kept,
});

// The part of a sound that shows a time of it: with some of what's before and after. All of it without a time
export const sound_view = (duration, region) => {
  if (!region) return { from: 0, to: duration };
  const around = Math.max(0.4 * (region.end - region.start), Math.min(0.5, duration * 0.1));
  return { from: Math.max(0, region.start - around), to: Math.min(duration, Math.max(region.end + around, region.start + 0.01)) };
};
// Nobody hears it: under -60 dBFS
const silence = 0.001;
export const is_silent = levels => levels.every(level => level < silence);
// How high a level is drawn, 0 to 1: the same for all sounds, so that a quiet one looks quiet. Nearly linear, a bit more for low levels to be readable
export const height_of = level => level < silence ? 0.01 : Math.min(1, Math.max(0.03, level ** 0.75));
// `count` bars for this part of it: the loudest of each
export const bars_of = ({ duration, levels }, { from, to }, count) => {
  const per_second = levels.length / duration;
  return Array.from({ length: count }, (_, i) => {
    const first = Math.min(levels.length - 1, Math.floor((from + i * (to - from) / count) * per_second));
    const last = Math.max(first + 1, Math.ceil((from + (i + 1) * (to - from) / count) * per_second));
    return levels.subarray(first, last).reduce((most, level) => Math.max(most, level), 0);
  });
};
