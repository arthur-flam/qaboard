// A text file in the viewer of inputs (InputPicture.jsx): read, and its lines annotated. Its props for the annotations are the image viewer's
// (docs/design/annotations-editor.md), a region being {first_line, last_line, quote}: what's said of lines is logic (textLines.js), this shows it.
// - People pick lines like they select text: drag, a click on a number, Shift+arrows. A button next to them, or R, or a label's key, annotates them.
// - The arrows read the file and never change an annotation: with Alt they move the one selected, with Alt+Shift its last line.
// - A big file shows by parts (textWindows.js), whose lines always have their number in the file: everything here is in the lines shown, `offset` lines
//   after the file's start, but what's said, sent and received.
// - The keys work wherever the focus is. Monaco has its own: this hears them before it, and gives it those that find, copy and scroll.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Button, ButtonGroup, Classes, Intent, Spinner } from "@blueprintjs/core";

import { http, errorMessage } from "../api/http";
import { NonIdealState } from "../components/states";
import { is_typing } from "../components/HelpSheet";
import MonacoEditor, { preloadMonaco } from "../components/MonacoEditor";
import { usePrefsStore } from "../stores/prefs";
import { plural_number } from "../utils/plural";
import { alt_key, ctrl_key } from "../utils/keyNames";
import { without_marks } from "./annotationsPage/Tile";
import { lines_words } from "./annotations";
import { format_bytes } from "./InputPicture";
import {
  at_line, between, columns_of, end_by, has_changed, in_file, in_part, lines_of, moved_by, next_at_line, quote_of, step_region, without_last_end,
} from "./textLines";
import { file_start, find_pattern, find_place, find_text, place_before, read_window, shown_bytes } from "./textWindows";
import { TableCurves, useCurves } from "./TableCurves";
import styles from "./TextInput.module.css";

const encoding_names = { 'windows-1252': 'Windows-1252', 'utf-16le': 'UTF-16', 'utf-16be': 'UTF-16' };
const is_table = name => /\.(csv|tsv)$/i.test(name);
const language_of = name => ({ json: 'json', jsonl: 'json', ndjson: 'json', yaml: 'yaml', yml: 'yaml', py: 'python', js: 'javascript', xml: 'xml', html: 'html', md: 'markdown', sql: 'sql', ini: 'ini', toml: 'ini', cfg: 'ini', sh: 'shell' })[name.split('.').pop().toLowerCase()] ?? 'plaintext';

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

// Monaco's hovers are Markdown: what people wrote shows as they wrote it
const as_written = text => text.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, '\\$&').replace(/\n/g, '  \n');

const options = {
  readOnly: true,
  domReadOnly: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
  padding: { top: 8, bottom: 8 },
  fontSize: 13,
  lineHeight: 20,
  lineNumbersMinChars: 4,
  lineDecorationsWidth: 26,
  glyphMargin: false,
  // two colors for what people didn't ask: no
  occurrencesHighlight: 'off',
  selectionHighlight: false,
  renderLineHighlight: 'line',
  renderLineHighlightOnlyWhenFocus: false,
  unusualLineTerminators: 'off',
  unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
  // Tab goes to the next button, like everywhere
  tabFocusMode: true,
  contextmenu: false,
  links: false,
  stickyScroll: { enabled: false },
  guides: { indentation: false },
};

const next_line = { ArrowUp: -1, ArrowDown: 1 };
// a move with the keys is saved once people stop
const nudge_delay = 600;

// size: the file's, when it's known. editing: useAnnotationEditor's `viewer`, or nothing where lines aren't annotated
export const TextInput = ({ url, name, size, editing }) => {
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
  useEffect(() => { preloadMonaco(); }, []);
  useEffect(() => () => work.current?.abort(), []);
  const is_empty = data?.text === '' && data.size <= 2;
  const onMedia = editing?.onMedia;
  useEffect(() => {
    if (is_empty) onMedia?.({ lines: [], truncated: false, offset: 0, total: 0 });
    // oxlint-disable-next-line react/exhaustive-deps -- when it's read
  }, [is_empty]);

  const link = <a href={url} target="_blank" rel="noopener noreferrer">Open the file</a>;
  if (error) return <NonIdealState className={Classes.DARK} icon="error" title="Could not read this file" description={<>{errorMessage(error)} {link}</>}/>;
  if (isPending) return <Spinner size={32} aria-label="Loading the text"/>;
  if (is_empty) return <NonIdealState className={Classes.DARK} icon="document" title="An empty file" description={editing?.onMedia ? 'It has no lines to mark. You can still label the file.' : undefined}/>;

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
  return <TextLines key={url} name={name} size={data.more || offset > 0 ? data.size : size} text={data.text} encoding={data.encoding} header={header} part={part} editing={editing} link={link}/>;
};

const no_regions = [];
const TextLines = ({ name, size, text, encoding, header, part, link, editing = {} }) => {
  const { offset, more: truncated, target, busy } = part;
  // some of the file doesn't show
  const partial = truncated || offset > 0;
  const {
    editableRegions = no_regions, selectedRegion = null, onRegionSelect, hoveredRegion = null, onRegionHover, onRegionCreate, onRegionChange, onRegionDelete, onRegionEdit,
    onRegionLabelKey, onUndo, onRedo, focusRegion, renderSelectedRegion, onMedia, onLinesPicked,
  } = editing;
  const lines = useMemo(() => lines_of(text), [text]);
  const count = lines.length;
  const root = useRef(null);
  const [editor, setEditor] = useState(null);
  // the lines selected: {first_line, last_line}
  const [picked, setPicked] = useState(null);
  // the pointer is still selecting
  const [picking, setPicking] = useState(false);
  const [hint, setHint] = useState(null);
  // an annotation being moved, before it's saved: {id, first_line, last_line}
  const [draft, setDraft] = useState(null);
  // where the selection started, and where it goes on, with the keys: a line each
  const anchor = useRef(null);
  // people went to a line: R is for it
  const went = useRef(false);

  const wrap_kind = is_table(name) ? 'table' : 'input';
  const wraps = usePrefsStore(state => state.textWrap?.[wrap_kind]) ?? !is_table(name);
  const setTextWrap = usePrefsStore(state => state.setTextWrap);

  // another part: the lines picked are gone
  const [lines_picked_in, setLinesPickedIn] = useState(lines);
  if (lines_picked_in !== lines) {
    setLinesPickedIn(lines);
    setPicked(null);
    setDraft(null);
  }

  const regions = useMemo(() => editableRegions.map(region => draft?.id === region.id ? { ...region, ...draft } : in_part(region, offset)), [editableRegions, draft, offset]);
  const here = useMemo(() => regions.filter(region => region.first_line <= count && region.last_line >= 1), [regions, count]);
  const selected = regions.find(region => region.id === selectedRegion) ?? null;
  const can_edit = !!selected && !selected.readOnly;
  // cut by the start or the end of what shows: its other lines aren't known
  const can_move = can_edit && selected.first_line >= 1 && selected.first_line <= count && (selected.last_line <= count || !truncated);
  const changed = useMemo(() => new Set(here.filter(region => region.first_line < 1 ? false : region.last_line > count ? !truncated : has_changed(lines, region)).map(region => region.id)), [here, lines, count, truncated]);

  // the panel says what changed, and where the lines are now
  useEffect(() => {
    onMedia?.({ lines, truncated, offset, total: part.lines_in_all });
    // oxlint-disable-next-line react/exhaustive-deps -- when the text does
  }, [lines, truncated, offset, part.lines_in_all]);

  // -- Colors: Monaco only takes classes
  const colors = useMemo(() => [...new Set(here.map(region => region.color).filter(Boolean))], [here]);
  const color_class = color => `qa-lines-color-${colors.indexOf(color)}`;
  const rules = colors.map((color, i) => `.qa-lines-color-${i} { --lines-color: ${color}; }`).join('\n');

  const decorations = useRef(null);
  useEffect(() => {
    if (!editor) return undefined;
    decorations.current = editor.createDecorationsCollection();
    return () => decorations.current?.clear();
  }, [editor]);
  useEffect(() => {
    if (!editor || !decorations.current) return;
    const columns = columns_of(here);
    decorations.current.set(here.flatMap(region => {
      const { id, label, description, color } = region;
      const first_line = Math.max(1, region.first_line), last_line = Math.min(region.last_line, count);
      const state = id === selectedRegion ? styles.selected : id === hoveredRegion ? styles.hovered : '';
      const names = `${color_class(color)} ${state}`.trim();
      const says = [label || 'No label', changed.has(id) && 'the file changed since'].filter(Boolean).join(' · ');
      return [
        { range: { startLineNumber: first_line, startColumn: 1, endLineNumber: last_line, endColumn: 1 }, options: {
          isWholeLine: true, className: `${styles.lines} ${names}`, linesDecorationsClassName: `${styles.mark} ${styles[`column${columns[id]}`]} ${names}`,
          overviewRuler: { color, position: 7 }, stickiness: 1,
          hoverMessage: description ? { value: `**${as_written(label || 'No label')}**, ${lines_words(in_file(region, offset))}\n\n${as_written(without_marks(description))}` } : undefined,
        } },
        { range: { startLineNumber: first_line, startColumn: lines[first_line - 1].length + 1, endLineNumber: first_line, endColumn: lines[first_line - 1].length + 1 }, options: {
          showIfCollapsed: true, after: { content: `\u00a0${says}\u00a0`, inlineClassName: `${styles.label} ${names}`, cursorStops: 3 },
        } },
      ];
    }));
    // oxlint-disable-next-line react/exhaustive-deps -- the colors' classes come from the regions
  }, [editor, here, selectedRegion, hoveredRegion, changed, lines, count, offset]);

  // -- What's over the text, at a line: placed without React, as people scroll
  const over = useRef(null), first_edge = useRef(null), last_edge = useRef(null), view = useRef(null);
  const at = selected && selected.first_line <= count && selected.last_line >= 1 && !picked ? selected : picked;
  const place = () => {
    if (!editor) return;
    const scroll = editor.getScrollTop(), height = editor.getLayoutInfo().height;
    const top_of = line => (line > count ? editor.getContentHeight() - options.padding.bottom : editor.getTopForLineNumber(line)) - scroll;
    if (over.current && at) {
      const own = over.current.offsetHeight, top = top_of(Math.max(1, at.first_line)), bottom = top_of(Math.min(at.last_line, count) + 1);
      // under the lines, else over them, else where there's room: always seen while some of the lines are
      const wanted = bottom + 4 + own <= height ? bottom + 4 : top - own - 4 >= 0 ? top - own - 4 : height - own - 8;
      over.current.style.transform = `translateY(${Math.max(4, wanted)}px)`;
      over.current.style.visibility = bottom < 0 || top > height ? 'hidden' : 'visible';
    }
    for (const [edge, line] of [[first_edge, selected?.first_line], [last_edge, selected && Math.min(selected.last_line, count) + 1]]) {
      if (edge.current && line) edge.current.style.transform = `translateY(${top_of(line)}px)`;
    }
    const seen = view.current ? editor.getVisibleRanges?.() ?? [] : [];
    if (seen.length > 0) {
      const from = seen[0].startLineNumber - 1, to = seen.at(-1).endLineNumber;
      view.current.style.left = `${from / count * 100}%`;
      view.current.style.width = `${(to - from) / count * 100}%`;
    }
  };
  const latest = useRef({});
  useLayoutEffect(() => { place(); });

  // -- Picking lines
  const pick = (from, to) => {
    anchor.current = { from, to };
    const range = between(from, to, count), down = to >= from;
    const [start, end] = [[range.first_line, 1], [range.last_line, lines[range.last_line - 1].length + 1]];
    const [a, b] = down ? [start, end] : [end, start];
    // an empty line has nothing to select: picked all the same
    latest.current.quiet = true;
    editor.setSelection({ selectionStartLineNumber: a[0], selectionStartColumn: a[1], positionLineNumber: b[0], positionColumn: b[1] });
    latest.current.quiet = false;
    editor.revealLine(to);
    // Ctrl+C copies them
    editor.focus();
    setPicked(range);
    onLinesPicked?.();
  };
  const goTo = line => {
    latest.current.quiet = true;
    editor.setPosition({ lineNumber: Math.max(1, Math.min(line, count)), column: 1 });
    latest.current.quiet = false;
    anchor.current = null;
    setPicked(null);
  };
  // as it's saved: its lines in the file
  const with_quote = range => ({ ...in_file(range, offset), quote: quote_of(lines, range.first_line, range.last_line) });
  const annotate = (range, how) => {
    if (!onRegionCreate || !range) return;
    onRegionCreate({ type: 'lines', ...with_quote(range) }, how);
    // the next lines start from there
    goTo(range.last_line);
  };
  const say_how = () => setHint(['Select lines first: drag over them, click their numbers, or Shift+↓']);
  useEffect(() => {
    if (!hint) return undefined;
    const timer = setTimeout(() => setHint(null), 4000);
    return () => clearTimeout(timer);
  }, [hint]);

  // (it's seen once it's selected, below)
  const select = region => {
    goTo(region.first_line);
    onRegionSelect?.(region.id);
  };
  const is_here = region => region.first_line >= 1 && region.first_line <= count;
  // seen in the middle; in another part of the file, it's shown first
  const see = (region, { always = false } = {}) => {
    if (!is_here(region)) {
      if (partial && part.can_move) part.goToLine(region.first_line + offset);
      return;
    }
    const last = Math.min(region.last_line, count);
    if (always) editor.revealLinesInCenter(region.first_line, last);
    else editor.revealLinesInCenterIfOutsideViewport(region.first_line, last);
  };

  // -- Moving the one selected: with the keys, or its edges
  const change = (id, next) => {
    const region = editableRegions.find(r => r.id === id);
    if (region && (region.first_line !== next.first_line || region.last_line !== next.last_line)) onRegionChange?.(id, next);
  };
  const timer = useRef(null);
  // what the keys moved and isn't saved yet: {id, next}, its lines in the file and their text. Another part can show by then
  const moved = useRef(null);
  const flush = () => {
    if (!moved.current) return;
    clearTimeout(timer.current);
    const { id, next } = moved.current;
    moved.current = null;
    change(id, next);
    setDraft(null);
  };
  const nudge = (step, resizes) => {
    const range = (resizes ? end_by : moved_by)(selected, step, count);
    setDraft({ id: selected.id, ...range });
    moved.current = { id: selected.id, next: with_quote(range) };
    editor.revealLine(resizes || step > 0 ? range.last_line : range.first_line);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => latest.current.flush(), nudge_delay);
  };
  const edge_props = which => {
    const move = event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const box = root.current.querySelector('.monaco-editor').getBoundingClientRect();
      // further than what shows: it scrolls
      if (event.clientY > box.bottom - 16) editor.setScrollTop(editor.getScrollTop() + 20);
      if (event.clientY < box.top + 16) editor.setScrollTop(editor.getScrollTop() - 20);
      // the edge goes between the two lines it's the nearest to
      const y = Math.max(box.top + 4, Math.min(event.clientY + (which === 'first' ? 1 : -1) * options.lineHeight / 2, box.bottom - 4));
      const line = editor.getTargetAtClientPoint(box.left + editor.getLayoutInfo().contentLeft + 4, y)?.position?.lineNumber;
      if (!line) return;
      setDraft(which === 'first'
        ? { id: selected.id, first_line: Math.min(line, selected.last_line), last_line: selected.last_line }
        : { id: selected.id, first_line: selected.first_line, last_line: Math.max(line, selected.first_line) });
    };
    return {
      className: styles.edge,
      title: `Drag to change the ${which} line (${which === 'first' ? `${alt_key}+↑ ↓ moves it` : `${alt_key}+Shift+↑ ↓`})`,
      onPointerDown: event => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: move,
      onPointerUp: () => {
        if (draft) change(draft.id, with_quote({ first_line: draft.first_line, last_line: draft.last_line }));
        setDraft(null);
      },
      onPointerCancel: () => setDraft(null),
    };
  };

  // -- Monaco's events
  const onSelection = ({ selection, source }) => {
    if (latest.current.quiet || source === 'model') return;
    // ('api': what "Find" found isn't picked)
    if (source !== 'api') went.current = true;
    if (selection.isEmpty() || source === 'api') {
      anchor.current = null;
      setPicked(null);
      return;
    }
    // up to the start of a line: not that one, a click on a number does that
    const last = selection.endColumn === 1 ? selection.endLineNumber - 1 : selection.endLineNumber;
    const down = selection.selectionStartLineNumber === selection.startLineNumber;
    anchor.current = { from: down ? selection.startLineNumber : last, to: down ? last : selection.startLineNumber };
    setPicked({ first_line: selection.startLineNumber, last_line: last });
    onLinesPicked?.();
  };
  const onMouseDown = event => {
    if (event.event.leftButton) setPicking(true);
  };
  const onMouseUp = event => {
    setPicking(false);
    const line = event.target.position?.lineNumber;
    // content (6, 7), its margin (4), not the scrollbars. With lines picked, it was a drag
    if (!line || ![4, 6, 7].includes(event.target.type) || !editor.getSelection().isEmpty() || !event.event.leftButton) return;
    const region = next_at_line(here, line, selectedRegion);
    if (region || selectedRegion !== null) onRegionSelect?.(region?.id ?? null);
  };
  const onMouseMove = event => {
    const line = [4, 6, 7].includes(event.target.type) ? event.target.position?.lineNumber : null;
    const id = (line && at_line(here, line)[0]?.id) ?? null;
    if (id !== hoveredRegion) onRegionHover?.(id);
  };

  // -- "Find" only knows the lines shown: said, with a way to search the others. (its state as a text: it changes for nothing)
  const [finding, setFinding] = useState(null);
  useEffect(() => {
    const state = editor?.getContribution?.('editor.contrib.findController')?.getState();
    if (!state) return undefined;
    const heard = state.onFindReplaceStateChange(() => {
      const { searchString, isRegex, wholeWord, matchCase, matchesCount } = state;
      setFinding(state.isRevealed ? JSON.stringify({ searchString, isRegex, wholeWord, matchCase, matchesCount }) : null);
    });
    return () => heard.dispose();
  }, [editor]);
  const { matchesCount, ...asked } = JSON.parse(partial && finding ? finding : '{}');
  const pattern = find_pattern(asked);
  const further = pattern && { pattern, key: JSON.stringify(asked), count: matchesCount };

  // -- Keys. => whether it was for this
  const onKey = event => {
    const { key } = event;
    const alt_gr = event.getModifierState?.('AltGraph');
    if ((event.ctrlKey || event.metaKey) && !alt_gr) {
      const letter = key.toLowerCase();
      if (event.altKey) return false;
      if (letter === 'f' && !event.shiftKey) {
        editor.focus();
        editor.getAction('actions.find')?.run();
        return true;
      }
      const act = letter === 'z' ? (event.shiftKey ? onRedo : onUndo) : letter === 'y' && !event.metaKey ? onRedo : null;
      if (!act) return false;
      flush();
      act();
      return true;
    }
    const step = next_line[key];
    if (step && event.altKey) {
      if (!can_move) return false;
      nudge(step, event.shiftKey);
      return true;
    }
    if (event.altKey && !alt_gr) return false;
    if (step && event.shiftKey) {
      const { from, to } = anchor.current ?? {};
      const line = editor.getPosition().lineNumber;
      went.current = true;
      if (from) pick(from, Math.max(1, Math.min(to + step, count)));
      else pick(line, line);
      return true;
    }
    if (step || (!event.shiftKey && (key === 'Home' || key === 'End'))) {
      went.current = true;
      if (part.can_move && (key === 'Home' ? offset > 0 : key === 'End' && truncated)) {
        flush();
        (key === 'Home' ? part.goToStart : part.goToEnd)();
        return true;
      }
      goTo(key === 'Home' ? 1 : key === 'End' ? count : (anchor.current?.to ?? editor.getPosition().lineNumber) + step);
      editor.revealLine(editor.getPosition().lineNumber);
      return true;
    }
    if (key === ' ') {
      const { height } = editor.getLayoutInfo();
      editor.setScrollTop(editor.getScrollTop() + (event.shiftKey ? -1 : 1) * (height - 40));
      return true;
    }
    if (key === 'Escape') {
      if (finding) editor.trigger('keys', 'closeFindWidget');
      else if (picked) goTo(picked.last_line);
      else if (selectedRegion !== null) onRegionSelect?.(null);
      else return false;
      return true;
    }
    if (!onRegionSelect) return false;
    if (key === '[' || key === ']') {
      const region = step_region(part.can_move ? regions : here, selectedRegion, key === '[' ? -1 : 1, editor.getPosition().lineNumber);
      if (!region) return false;
      select(region);
      return true;
    }
    if (event.shiftKey && key !== 'R') return false;
    if (/^[1-9]$/.test(key)) {
      if (event.repeat) return false;
      if (picked && onRegionCreate) {
        annotate(picked, { label_key: Number(key) });
        return true;
      }
      return onRegionLabelKey?.(Number(key)) === true;
    }
    if (key.toLowerCase() === 'r' && onRegionCreate) {
      if (event.repeat) return true;
      const line = editor.getPosition().lineNumber;
      if (picked) annotate(picked);
      else if (went.current && selectedRegion === null) annotate({ first_line: line, last_line: line });
      else say_how();
      return true;
    }
    if (key === 'Enter' && (picked || can_edit)) {
      if (picked) annotate(picked);
      else onRegionEdit?.(selectedRegion);
      return true;
    }
    if ((key === 'Delete' || key === 'Backspace') && can_edit && !picked) {
      onRegionDelete?.(selectedRegion);
      return true;
    }
    return false;
  };
  const onKeyDown = event => {
    const target = event.target;
    if (event.defaultPrevented || !editor || !(target instanceof Element)) return;
    const in_text = !!root.current?.contains(target) && !!target.closest('.monaco-editor') && !target.closest('.find-widget');
    // nothing in what shows: Enter searches the rest
    if (event.key === 'Enter' && !event.shiftKey && further?.count === 0 && part.can_move && part.not_found !== further.key && target.closest('.find-widget .find-part')) {
      event.preventDefault();
      event.stopPropagation();
      part.search(further.pattern, further.key);
      return;
    }
    if (!in_text) {
      const dialog = target.closest('[role="dialog"], [role="alertdialog"]');
      if (dialog && !dialog.contains(root.current)) return;
      if (is_typing(target) || target.closest('[role="menu"], [role="listbox"], [role="slider"], .bp6-popover')) return;
      if ((event.key === 'Enter' || event.key === ' ') && target.closest('button, a, summary')) return;
    }
    if (onKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    // Monaco's: it copies, selects everything. The others are the page's, that hears them from around the text
    if (!in_text || event.ctrlKey || event.metaKey || event.key === 'Tab' || ['Shift', 'Alt', 'Control', 'Meta'].includes(event.key) || /^F\d+$/.test(event.key)) return;
    event.stopPropagation();
    const around = root.current.closest('[role="dialog"]') ?? root.current;
    if (!around.dispatchEvent(new KeyboardEvent('keydown', event))) event.preventDefault();
  };
  useLayoutEffect(() => { Object.assign(latest.current, { place, see, onSelection, onMouseDown, onMouseUp, onMouseMove, onKeyDown, flush }); });
  useEffect(() => {
    if (!editor) return undefined;
    const now = latest.current;
    const heard = [
      editor.onDidScrollChange(() => now.place()),
      editor.onDidLayoutChange(() => now.place()),
      editor.onDidContentSizeChange(() => now.place()),
      editor.onDidChangeCursorSelection(event => now.onSelection(event)),
      editor.onMouseDown(event => now.onMouseDown(event)),
      editor.onMouseUp(event => now.onMouseUp(event)),
      editor.onMouseMove(event => now.onMouseMove(event)),
      editor.onMouseLeave(() => now.onMouseMove({ target: {} })),
    ];
    return () => heard.forEach(listener => listener.dispose());
  }, [editor]);
  useEffect(() => {
    const now = latest.current;
    const listener = event => now.onKeyDown(event);
    // released out of the text
    const up = () => setPicking(false);
    window.addEventListener('keydown', listener, true);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('keydown', listener, true);
      window.removeEventListener('pointerup', up);
    };
  }, []);
  // another part, whatever showed it, another version of the file, or the viewer closes: what was moved is saved
  useEffect(() => {
    const now = latest.current;
    return () => now.flush();
  }, [lines]);

  // selected elsewhere, in the panel: seen here
  const shown = useRef(null);
  useEffect(() => {
    if (!editor || selectedRegion === shown.current) return;
    shown.current = selectedRegion;
    latest.current.flush();
    if (selected) latest.current.see(selected);
  }, [editor, selectedRegion, selected]);
  useEffect(() => {
    const region = focusRegion && regions.find(r => r.id === focusRegion.id);
    if (editor && region) latest.current.see(region, { always: true });
    // oxlint-disable-next-line react/exhaustive-deps -- each time people ask
  }, [editor, focusRegion]);
  // the line people went to, in this part
  const reached = useRef(null);
  useEffect(() => {
    if (!editor || !target || part.is_moving || reached.current === target) return;
    reached.current = target;
    const lineNumber = target.line - offset, { column = 1, length = 0 } = target;
    if (lineNumber < 1 || lineNumber > count) return;
    anchor.current = null;
    latest.current.quiet = true;
    // what was found shows like what "Find" finds
    editor.setSelection({ selectionStartLineNumber: lineNumber, selectionStartColumn: column, positionLineNumber: lineNumber, positionColumn: column + length });
    latest.current.quiet = false;
    editor.revealLinesInCenter(lineNumber, lineNumber);
  }, [editor, target, part.is_moving, offset, count]);

  const curves = useCurves({ text, name, header: offset > 0 ? header : null, enabled: is_table(name) });
  const wants_curves = usePrefsStore(state => state.textCurves);
  const setTextCurves = usePrefsStore(state => state.setTextCurves);
  const shows_curves = !!curves && (wants_curves ?? curves.by_default);
  // the text is where it was
  useEffect(() => { latest.current.place(); }, [shows_curves, curves]);

  const number = line => line.toLocaleString('en');
  const which_lines = offset === 0 ? `the first ${plural_number(count, 'line')}` : `lines ${number(offset + 1)} to ${number(offset + count)}`;
  const before = regions.filter(region => region.last_line < 1).length, after = regions.length - here.length - before;
  return <div className={styles.text} ref={root}>
    <style>{rules}</style>
    <div className={styles.head}>
      <span>{partial ? `${which_lines[0].toUpperCase()}${which_lines.slice(1)}${part.lines_in_all ? ` of ${number(part.lines_in_all)}` : ''}` : plural_number(count, 'line')}</span>
      {encoding !== 'utf-8' && <span title={encoding === 'windows-1252' ? "This file isn't in UTF-8: it's read as Windows-1252, its accents can be wrong" : 'The file says it is in UTF-16'}>{encoding_names[encoding]}</span>}
      {partial && <>
        <span>{format_bytes(size)} in all. {link}</span>
        {busy?.what === 'lines'
          ? <><span role="status">Counting the lines… {Math.round(busy.progress * 100)}%</span><Button size="small" text="Stop" onClick={part.onStop}/></>
          : part.can_move && <ButtonGroup>
              <Button size="small" icon="double-chevron-up" aria-label="Go to the start" title="Go to the start (Home)" disabled={offset === 0} onClick={part.goToStart}/>
              <Button size="small" icon="chevron-up" aria-label="Previous lines" title="Previous lines" disabled={offset === 0} onClick={part.goToPrevious}/>
              <Button size="small" icon="chevron-down" aria-label="Next lines" title="Next lines" disabled={!truncated} onClick={part.goToNext}/>
              <Button size="small" endIcon="double-chevron-down" text="Go to the end" title="Go to the end (End)" disabled={!truncated} onClick={part.goToEnd}/>
            </ButtonGroup>}
        {before + after > 0 && <span>{[before > 0 && `${plural_number(before, 'annotation')} further up`, after > 0 && `${before > 0 ? number(after) : plural_number(after, 'annotation')} further down`].filter(Boolean).join(', ')}</span>}
        {!!part.problem && <span role="status">{part.problem}</span>}
      </>}
      <span className={styles.gap}/>
      {!!curves && <Button size="small" variant="minimal" icon="timeline-line-chart" text="Curves" title="The columns as curves, over the lines" active={shows_curves} aria-pressed={shows_curves} onClick={() => setTextCurves(!shows_curves)}/>}
      <Button size="small" variant="minimal" icon="search" text="Find" title={`Find in the file (${ctrl_key}+F)`} onClick={() => { editor?.focus(); editor?.getAction('actions.find')?.run(); }}/>
      <Button size="small" variant="minimal" icon="wrap-lines" text="Wrap" title="Wrap the long lines" active={wraps} aria-pressed={wraps} onClick={() => setTextWrap(wrap_kind, !wraps)}/>
    </div>
    {shows_curves && <TableCurves
      curves={curves} count={count} offset={offset} regions={here} selected={selectedRegion} hovered={hoveredRegion} picked={picked} view={view}
      onPick={(from, to) => { went.current = true; pick(from, to); editor.revealLinesInCenterIfOutsideViewport(Math.min(from, to), Math.max(from, to)); }}
      onLine={line => { went.current = true; if (selectedRegion !== null) onRegionSelect?.(null); goTo(line); editor.revealLinesInCenter(line, line); }}
      onRegion={onRegionSelect ? id => { const region = here.find(r => r.id === id); select(region); see(region); } : () => {}}
      onHover={onRegionHover}
    />}
    <div className={styles.editor}>
      <MonacoEditor
        always_dark
        height="100%"
        language={language_of(name)}
        value={text}
        options={{
          ...options, wordWrap: wraps ? 'on' : 'off', ariaLabel: name,
          lineNumbers: offset > 0 ? line => String(line + offset) : 'on', lineNumbersMinChars: Math.max(4, String(offset + count).length + 1),
        }}
        editorDidMount={(instance, monaco) => {
          // a file people read, whatever its format: nothing underlined
          monaco.languages.json?.jsonDefaults?.setDiagnosticsOptions({ validate: false });
          setEditor(instance);
        }}
      />
      {can_move && !picked && <>
        <div ref={first_edge} {...edge_props('first')} aria-hidden/>
        <div ref={last_edge} {...edge_props('last')} aria-hidden/>
      </>}
      {at && !picking && !draft && <div ref={over} className={styles.over}>
        {picked
          ? !!onRegionCreate && <Button size="small" intent={Intent.PRIMARY} icon="annotation" text={<>Annotate {lines_words(in_file(picked, offset))} <kbd className={styles.key}>R</kbd></>} aria-keyshortcuts="r" onClick={() => annotate(picked)}/>
          : renderSelectedRegion?.(in_file(selected, offset))}
      </div>}
      {hint && <div className={styles.hint} role="status">{hint}</div>}
      {further && part.can_move && <div className={styles.further} role="status">
        {busy?.what === 'search' ? <>Searching the rest… {Math.round(busy.progress * 100)}% <Button size="small" text="Stop" onClick={part.onStop}/></>
          : part.not_found === further.key ? (further.count > 0 ? 'Nowhere else in the file' : 'Nowhere in the file')
          : <>{further.count > 0 ? 'Only searched in' : 'Not in'} {which_lines} <Button size="small" text="Search the rest" onClick={() => part.search(further.pattern, further.key)}/></>}
      </div>}
    </div>
  </div>;
};
