// The part of a text file that shows, and going to others: a big file is read by parts (textWindows.js), a small one is all in the first
import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { http, errorMessage } from "../api/http";
import { plural_number } from "../utils/plural";
import { lines_of, without_last_end } from "./textLines";
import { file_start, find_place, find_text, place_before, read_window, shown_bytes } from "./textWindows";

// Parts of the file: {bytes, size: of the whole file}
const reader_of = url => async (from, to, signal) => {
  // always a range: a log that's still written is larger than when its size was read
  const { data, headers } = await http.get(url, { responseType: 'arraybuffer', headers: { Range: `bytes=${from}-${to - 1}` }, signal }).catch(error => {
    // an empty file has no such range
    if (error.response?.status === 416) return { data: new ArrayBuffer(0) };
    throw error;
  });
  const bytes = new Uint8Array(data);
  // "bytes 0-5242879/80000000"
  const [, total] = /\/(\d+)$/.exec(headers?.get?.('content-range') ?? '') ?? [];
  // without it, the server doesn't read parts of files: it's all there
  return total ? { bytes, size: Number(total) } : { bytes: bytes.subarray(from, to), size: bytes.length };
};
// size: the file's when it was opened. 0: nothing is asked for, a part of an empty file is an error (416)
const partQuery = (url, place, size) => ({
  queryKey: ['input-text', url, place.byte, place.line, ...(size === 0 ? ['empty'] : [])],
  queryFn: async ({ signal }) => {
    const read = size === 0 ? async () => ({ bytes: new Uint8Array(), size: 0 }) : reader_of(url);
    const { text, ...part } = await read_window(read, place, { signal });
    return { ...part, text: without_last_end(text) };
  },
  staleTime: 60 * 1000,
  gcTime: 60 * 1000,
  placeholderData: keepPreviousData,
});
// what's around the line people go to
const around_bytes = shown_bytes / 2;
// from a part to the next one, some lines stay
const overlap_bytes = 4096;

// size: the file's, when it's known. => {data: what shows, or nothing yet, header: the file's first line, part: where it is in the file, and what goes to others, ...}
export const useTextWindow = ({ url, size }) => {
  // the part that shows
  const [place, setPlace] = useState(file_start);
  const { data, error, isPending, isPlaceholderData } = useQuery(partQuery(url, place, size));
  // the line people go to, once it shows: {line, column, length}
  const [target, setTarget] = useState(null);
  // how many lines the file has, once they're counted
  const [counted, setCounted] = useState(null);
  // the file is being read, further than what shows: {what: 'lines' | 'search', progress: 0..1}
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  // what was searched in all of the file, and isn't in the rest of it
  const [not_found, setNotFound] = useState(null);
  const [header, setHeader] = useState(null);
  if (header === null && data?.place.byte === 0) setHeader(data.text.split(/\r|\n/, 1)[0]);
  const work = useRef(null);
  // some lines whose place is known: counting starts from the nearest
  const places = useRef([file_start]);
  useEffect(() => () => work.current?.abort(), []);
  if (!data) return { data, error, isPending };

  const read = reader_of(url);
  const count = lines_of(data.text).length, offset = data.place.line - 1;
  const show = (next_place, next_target) => { setPlace(next_place); setTarget(next_target); };
  const run = async (what, find) => {
    work.current?.abort();
    const controller = new AbortController(), { signal } = controller;
    work.current = controller;
    setProblem(null);
    setBusy({ what, progress: 0 });
    const onProgress = progress => { if (!signal.aborted) setBusy({ what, progress }); };
    try {
      await find({ signal, onProgress, onPlace: at => places.current.push(at) });
    } catch (failure) {
      if (!signal.aborted) setProblem(errorMessage(failure));
    }
    if (work.current === controller) setBusy(null);
  };
  const goToLine = line => run('lines', async ({ signal, ...options }) => {
    const from = places.current.reduce((best, at) => at.line <= line && at.line > best.line ? at : best, file_start);
    const { place: found, lines } = await find_place(read, { line, from, signal, ...options });
    if (lines !== undefined) setCounted(lines);
    if (lines < line) return setProblem(`The file has ${plural_number(lines, 'line')}`);
    show(await place_before(read, found, around_bytes, signal) ?? found, { line });
  });
  const part = {
    offset, more: data.more, can_move: data.can_move, target, busy, problem, not_found, is_moving: isPlaceholderData,
    lines_in_all: data.more ? counted : offset + count,
    onStop: () => { work.current?.abort(); setBusy(null); },
    goToLine,
    goToStart: () => { work.current?.abort(); setBusy(null); show(file_start, { line: 1 }); },
    goToEnd: () => run('lines', async ({ signal, ...options }) => {
      const from = places.current.reduce((best, at) => at.line > best.line ? at : best, file_start);
      const { place: last, end, lines } = await find_place(read, { from, signal, ...options });
      setCounted(lines);
      show(await place_before(read, end, shown_bytes, signal) ?? last, { line: lines });
    }),
    goToNext: () => data.next
      ? run('lines', async ({ signal }) => show(await place_before(read, data.next, overlap_bytes, signal) ?? data.next, { line: data.next.line }))
      : goToLine(offset + count + 1),
    goToPrevious: () => run('lines', async ({ signal }) => show(await place_before(read, data.place, shown_bytes - overlap_bytes, signal) ?? file_start, { line: offset })),
    // after what shows, then before
    search: (pattern, key) => run('search', async options => {
      const after = data.next ?? (data.more ? (await find_place(read, { line: offset + count + 1, from: data.place, signal: options.signal })).place : null);
      const match = (after && await find_text(read, pattern, { from: after, ...options }))
        ?? (data.place.byte > 0 ? await find_text(read, pattern, { until: data.place.byte, ...options }) : null);
      if (!match) return setNotFound(key);
      const { place: found } = await find_place(read, { line: match.line, from: match.near, signal: options.signal });
      show(await place_before(read, found, around_bytes, options.signal) ?? found, match);
    }),
  };
  return { data, error, isPending, header, part };
};
