// The annotation of a text's lines being moved, before it's saved: with the keys (saved once people stop), or by its edges (once they're dropped).
// What the keys moved is saved too when another part of the file shows, or another version of it, and when the viewer closes.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { alt_key } from "../utils/keyNames";
import { end_by, moved_by } from "./textLines";
import styles from "./TextInput.module.css";

// a move with the keys is saved once people stop
const nudge_delay = 600;

// `root`: a ref to what's around the editor. `lines`: those shown. `regions`: as they're saved. `with_quote(range)`: lines shown, as they're saved: where they are in the file, and their text
// => {draft: {id, first_line, last_line} in the lines shown, or null, nudge, flush: saves what the keys moved, edge_props}
export const useLineMoves = ({ editor, root, lines, line_height, regions, with_quote, onChange }) => {
  const count = lines.length;
  const [draft, setDraft] = useState(null);
  const [draft_in, setDraftIn] = useState(lines);
  if (draft_in !== lines) {
    setDraftIn(lines);
    setDraft(null);
  }
  const change = (id, next) => {
    const region = regions.find(r => r.id === id);
    if (region && (region.first_line !== next.first_line || region.last_line !== next.last_line)) onChange?.(id, next);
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
  const latest = useRef(flush);
  useLayoutEffect(() => { latest.current = flush; });
  useEffect(() => () => latest.current(), [lines]);
  // `region`: the one selected, where it is now. `resizes`: its last line only
  const nudge = (region, step, resizes) => {
    const range = (resizes ? end_by : moved_by)(region, step, count);
    setDraft({ id: region.id, ...range });
    moved.current = { id: region.id, next: with_quote(range) };
    editor.revealLine(resizes || step > 0 ? range.last_line : range.first_line);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => latest.current(), nudge_delay);
  };

  // `which`: 'first' or 'last'
  const edge_props = (region, which) => ({
    className: styles.edge,
    title: `Drag to change the ${which} line (${which === 'first' ? `${alt_key}+↑ ↓ moves it` : `${alt_key}+Shift+↑ ↓`})`,
    onPointerDown: event => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const box = root.current.querySelector('.monaco-editor').getBoundingClientRect();
      // further than what shows: it scrolls
      if (event.clientY > box.bottom - 16) editor.setScrollTop(editor.getScrollTop() + 20);
      if (event.clientY < box.top + 16) editor.setScrollTop(editor.getScrollTop() - 20);
      // the edge goes between the two lines it's the nearest to
      const y = Math.max(box.top + 4, Math.min(event.clientY + (which === 'first' ? 1 : -1) * line_height / 2, box.bottom - 4));
      const line = editor.getTargetAtClientPoint(box.left + editor.getLayoutInfo().contentLeft + 4, y)?.position?.lineNumber;
      if (!line) return;
      setDraft(which === 'first'
        ? { id: region.id, first_line: Math.min(line, region.last_line), last_line: region.last_line }
        : { id: region.id, first_line: region.first_line, last_line: Math.max(line, region.first_line) });
    },
    onPointerUp: () => {
      if (draft) change(draft.id, with_quote({ first_line: draft.first_line, last_line: draft.last_line }));
      setDraft(null);
    },
    onPointerCancel: () => setDraft(null),
  });
  return { draft, nudge, flush, edge_props };
};
