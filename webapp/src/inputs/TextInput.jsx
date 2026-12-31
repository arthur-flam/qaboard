// A text file in the viewer of inputs (InputPicture.jsx): read, and its lines annotated. Its props for the annotations are the image viewer's
// (docs/design/annotations-editor.md), a region being {first_line, last_line, quote}: what's said of lines is logic (textLines.js), this shows it.
// - People pick lines like they select text: drag, a click on a number, Shift+arrows. A button next to them, or R, or a label's key, annotates them.
// - The arrows read the file and never change an annotation: with Alt they move the one selected, with Alt+Shift its last line.
// - The keys work wherever the focus is. Monaco has its own: this hears them before it, and gives it those that find, copy and scroll.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Button, Classes, Intent, Spinner } from "@blueprintjs/core";

import { http, errorMessage } from "../api/http";
import { NonIdealState } from "../components/states";
import { is_typing } from "../components/HelpSheet";
import MonacoEditor, { preloadMonaco } from "../components/MonacoEditor";
import { usePrefsStore } from "../stores/prefs";
import { plural_number } from "../utils/plural";
import { alt_key, ctrl_key } from "../utils/keyNames";
import { lines_words } from "./annotations";
import { format_bytes } from "./InputPicture";
import {
  at_line, between, columns_of, end_by, first_bytes, has_changed, lines_of, moved_by, next_at_line, plain_text, quote_of, step_region,
} from "./textLines";
import styles from "./TextInput.module.css";

const is_table = name => /\.(csv|tsv)$/i.test(name);
const language_of = name => ({ json: 'json', jsonl: 'json', ndjson: 'json', yaml: 'yaml', yml: 'yaml', py: 'python', js: 'javascript', xml: 'xml', html: 'html', md: 'markdown', sql: 'sql', ini: 'ini', toml: 'ini', cfg: 'ini', sh: 'shell' })[name.split('.').pop().toLowerCase()] ?? 'plaintext';

// The file, or its start: {text, truncated, size: of the whole file when it's truncated}
const textQuery = (url, bytes) => ({
  queryKey: ['input-text', url, bytes],
  queryFn: async ({ signal }) => {
    // always a range: a log that's still written is larger than when its size was read
    const { data, headers } = await http.get(url, { responseType: 'text', headers: { Range: `bytes=0-${bytes - 1}` }, signal }).catch(error => {
      // an empty file has no such range
      if (error.response?.status === 416) return { data: '' };
      throw error;
    });
    // "bytes 0-5242879/80000000". (a server that doesn't read parts of files sends all of it)
    const [, last, total] = /(\d+)\/(\d+)$/.exec(headers?.get?.('content-range') ?? '') ?? [];
    const truncated = Number(last) + 1 < Number(total);
    // up to the end of a line
    return { text: plain_text(truncated ? data.slice(0, Math.max(0, data.lastIndexOf('\n')) || undefined) : data), truncated, size: truncated ? Number(total) : null };
  },
  staleTime: 60 * 1000,
  gcTime: 60 * 1000,
  placeholderData: keepPreviousData,
});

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
  const [bytes, setBytes] = useState(first_bytes);
  const { data, error, isPending, isFetching } = useQuery(textQuery(url, bytes));
  useEffect(() => { preloadMonaco(); }, []);
  const link = <a href={url} target="_blank" rel="noopener noreferrer">Open the file</a>;
  if (error) return <NonIdealState className={Classes.DARK} icon="error" title="Could not read this file" description={<>{errorMessage(error)} {link}</>}/>;
  if (isPending) return <Spinner size={32} aria-label="Loading the text"/>;
  if (!data.text) return <NonIdealState className={Classes.DARK} icon="document" title="An empty file"/>;
  return <TextLines
    key={url} name={name} size={data.size ?? size} text={data.text} truncated={data.truncated} editing={editing}
    loading_more={isFetching} onMore={() => setBytes(bytes * 4)} link={link}
  />;
};

const no_regions = [];
const TextLines = ({ name, size, text, truncated, loading_more, onMore, link, editing = {} }) => {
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

  const regions = useMemo(() => editableRegions.map(region => draft?.id === region.id ? { ...region, ...draft } : region), [editableRegions, draft]);
  const here = useMemo(() => regions.filter(region => region.first_line <= count), [regions, count]);
  const selected = regions.find(region => region.id === selectedRegion) ?? null;
  const can_edit = !!selected && !selected.readOnly;
  const changed = useMemo(() => new Set(here.filter(region => region.last_line > count ? !truncated : has_changed(lines, region)).map(region => region.id)), [here, lines, count, truncated]);

  // the panel says what changed, and where the lines are now
  useEffect(() => {
    onMedia?.({ lines, truncated });
    // oxlint-disable-next-line react/exhaustive-deps -- when the text does
  }, [lines, truncated]);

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
      const { id, first_line, label, description, color } = region;
      const last_line = Math.min(region.last_line, count);
      const state = id === selectedRegion ? styles.selected : id === hoveredRegion ? styles.hovered : '';
      const names = `${color_class(color)} ${state}`.trim();
      const says = [label || 'No label', changed.has(id) && 'the file changed since'].filter(Boolean).join(' · ');
      return [
        { range: { startLineNumber: first_line, startColumn: 1, endLineNumber: last_line, endColumn: 1 }, options: {
          isWholeLine: true, className: `${styles.lines} ${names}`, linesDecorationsClassName: `${styles.mark} ${styles[`column${columns[id]}`]} ${names}`,
          overviewRuler: { color, position: 7 }, stickiness: 1,
          hoverMessage: description ? { value: `**${as_written(label || 'No label')}**, ${lines_words(region)}\n\n${as_written(description)}` } : undefined,
        } },
        { range: { startLineNumber: first_line, startColumn: lines[first_line - 1].length + 1, endLineNumber: first_line, endColumn: lines[first_line - 1].length + 1 }, options: {
          showIfCollapsed: true, after: { content: `\u00a0${says}\u00a0`, inlineClassName: `${styles.label} ${names}`, cursorStops: 3 },
        } },
      ];
    }));
    // oxlint-disable-next-line react/exhaustive-deps -- the colors' classes come from the regions
  }, [editor, here, selectedRegion, hoveredRegion, changed, lines, count]);

  // -- What's over the text, at a line: placed without React, as people scroll
  const over = useRef(null), first_edge = useRef(null), last_edge = useRef(null);
  const at = selected && selected.first_line <= count && !picked ? selected : picked;
  const place = () => {
    if (!editor) return;
    const scroll = editor.getScrollTop(), height = editor.getLayoutInfo().height;
    const top_of = line => (line > count ? editor.getContentHeight() - options.padding.bottom : editor.getTopForLineNumber(line)) - scroll;
    if (over.current && at) {
      const own = over.current.offsetHeight, top = top_of(at.first_line), bottom = top_of(Math.min(at.last_line, count) + 1);
      // under the lines, else over them, else where there's room: always seen while some of the lines are
      const wanted = bottom + 4 + own <= height ? bottom + 4 : top - own - 4 >= 0 ? top - own - 4 : height - own - 8;
      over.current.style.transform = `translateY(${Math.max(4, wanted)}px)`;
      over.current.style.visibility = bottom < 0 || top > height ? 'hidden' : 'visible';
    }
    for (const [edge, line] of [[first_edge, selected?.first_line], [last_edge, selected && Math.min(selected.last_line, count) + 1]]) {
      if (edge.current && line) edge.current.style.transform = `translateY(${top_of(line)}px)`;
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
  const with_quote = range => ({ ...range, quote: quote_of(lines, range.first_line, range.last_line) });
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

  const select = (region, { reveal = true } = {}) => {
    goTo(region ? region.first_line : editor.getPosition().lineNumber);
    onRegionSelect?.(region?.id ?? null);
    if (reveal && region) editor.revealLinesInCenterIfOutsideViewport(region.first_line, Math.min(region.last_line, count));
  };

  // -- Moving the one selected: with the keys, or its edges
  const change = (id, range) => {
    const region = editableRegions.find(r => r.id === id);
    if (region && (region.first_line !== range.first_line || region.last_line !== range.last_line)) onRegionChange?.(id, with_quote(range));
  };
  const timer = useRef(null);
  const flush = () => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    if (draft) change(draft.id, { first_line: draft.first_line, last_line: draft.last_line });
    setDraft(null);
  };
  const nudge = (step, resizes) => {
    const range = (resizes ? end_by : moved_by)(selected, step, count);
    setDraft({ id: selected.id, ...range });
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
        if (draft) change(draft.id, { first_line: draft.first_line, last_line: draft.last_line });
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
      if (!can_edit) return false;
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
      if (picked) goTo(picked.last_line);
      else if (selectedRegion !== null) onRegionSelect?.(null);
      else return false;
      return true;
    }
    if (!onRegionSelect) return false;
    if (key === '[' || key === ']') {
      const region = step_region(here, selectedRegion, key === '[' ? -1 : 1, editor.getPosition().lineNumber);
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
    if (!in_text) {
      const dialog = target.closest('[role="dialog"], [role="alertdialog"]');
      if (dialog && !dialog.contains(root.current)) return;
      if (is_typing(target) || target.closest('[role="menu"], [role="listbox"], [role="slider"]')) return;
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
  useLayoutEffect(() => { Object.assign(latest.current, { place, onSelection, onMouseDown, onMouseUp, onMouseMove, onKeyDown, flush }); });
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
      now.flush();
    };
  }, []);

  // selected elsewhere, in the panel: seen here
  const shown = useRef(null);
  useEffect(() => {
    if (!editor || selectedRegion === shown.current) return;
    shown.current = selectedRegion;
    latest.current.flush();
    if (selected && selected.first_line <= count) editor.revealLinesInCenterIfOutsideViewport(selected.first_line, Math.min(selected.last_line, count));
  }, [editor, selectedRegion, selected, count]);
  useEffect(() => {
    const region = focusRegion && regions.find(r => r.id === focusRegion.id);
    if (editor && region && region.first_line <= count) editor.revealLinesInCenter(region.first_line, Math.min(region.last_line, count));
    // oxlint-disable-next-line react/exhaustive-deps -- each time people ask
  }, [editor, focusRegion]);

  const further = regions.length - here.length;
  return <div className={styles.text} ref={root}>
    <style>{rules}</style>
    <div className={styles.head}>
      <span>{truncated ? `The first ${plural_number(count, 'line')}` : plural_number(count, 'line')}</span>
      {truncated && <>
        <span>{format_bytes(size)} in all. {link}</span>
        <Button size="small" text="Show more" loading={loading_more} onClick={onMore}/>
        {further > 0 && <span>{plural_number(further, 'annotation')} further down</span>}
      </>}
      <span className={styles.gap}/>
      <Button size="small" variant="minimal" icon="search" text="Find" title={`Find in the file (${ctrl_key}+F)`} onClick={() => { editor?.focus(); editor?.getAction('actions.find')?.run(); }}/>
      <Button size="small" variant="minimal" icon="wrap-lines" text="Wrap" title="Wrap the long lines" active={wraps} aria-pressed={wraps} onClick={() => setTextWrap(wrap_kind, !wraps)}/>
    </div>
    <div className={styles.editor}>
      <MonacoEditor
        always_dark
        height="100%"
        language={language_of(name)}
        value={text}
        options={{ ...options, wordWrap: wraps ? 'on' : 'off', ariaLabel: name }}
        editorDidMount={(instance, monaco) => {
          // a file people read, whatever its format: nothing underlined
          monaco.languages.json?.jsonDefaults?.setDiagnosticsOptions({ validate: false });
          setEditor(instance);
        }}
      />
      {can_edit && selected.first_line <= count && !picked && <>
        <div ref={first_edge} {...edge_props('first')} aria-hidden/>
        <div ref={last_edge} {...edge_props('last')} aria-hidden/>
      </>}
      {at && !picking && !draft && <div ref={over} className={styles.over}>
        {picked
          ? !!onRegionCreate && <Button size="small" intent={Intent.PRIMARY} icon="annotation" text={<>Annotate {lines_words(picked)} <kbd className={styles.key}>R</kbd></>} aria-keyshortcuts="r" onClick={() => annotate(picked)}/>
          : renderSelectedRegion?.(selected)}
      </div>}
      {hint && <div className={styles.hint} role="status">{hint}</div>}
    </div>
  </div>;
};
