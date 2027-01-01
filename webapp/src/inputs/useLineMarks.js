// The colors and the labels of the lines annotated, in Monaco
import { useEffect, useMemo, useRef } from "react";

import { lines_words } from "../utils/runArea";
import { without_marks } from "../utils/withoutMarks";
import { columns_of, in_file } from "./textLines";
import styles from "./TextInput.module.css";

// Monaco's hovers are Markdown: what people wrote shows as they wrote it
const as_written = text => text.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, '\\$&').replace(/\n/g, '  \n');

// A region's lines, tinted, with its mark in the margin. `state`: a class, or ''
const line_marks = ({ id, color, first_line, last_line }, { count, colors, columns }, state, options) => {
  const names = `qa-lines-color-${colors.indexOf(color)} ${state}`.trim();
  return {
    range: { startLineNumber: Math.max(1, first_line), startColumn: 1, endLineNumber: Math.min(last_line, count), endColumn: 1 },
    options: { isWholeLine: true, className: `${styles.lines} ${names}`, linesDecorationsClassName: `${styles.mark} ${styles[`column${columns[id]}`]} ${names}`, stickiness: 1, ...options },
  };
};
const label_mark = ({ label, color, first_line }, { lines, colors }, state, is_changed) => {
  const line = Math.max(1, first_line), column = lines[line - 1].length + 1;
  const says = [label || 'No label', is_changed && 'the file changed since'].filter(Boolean).join(' · ');
  return {
    range: { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column },
    options: { showIfCollapsed: true, after: { content: `\u00a0${says}\u00a0`, inlineClassName: `${styles.label} qa-lines-color-${colors.indexOf(color)} ${state}`.trim(), cursorStops: 3 } },
  };
};

// here: the regions in the lines shown. changed: the ids of those whose text isn't what it was. => the CSS of their colors: Monaco only takes classes
export const useLineMarks = (editor, { here, lines, offset, changed, selectedRegion, hoveredRegion }) => {
  const count = lines.length;
  const colors = useMemo(() => [...new Set(here.map(region => region.color).filter(Boolean))], [here]);
  const columns = useMemo(() => columns_of(here), [here]);

  // The one pointed at is marked once more, over its marks: with thousands, doing them all again is felt
  const decorations = useRef(null);
  useEffect(() => {
    if (!editor) return undefined;
    const all = editor.createDecorationsCollection(), hovered = editor.createDecorationsCollection();
    decorations.current = { all, hovered };
    return () => { all.clear(); hovered.clear(); };
  }, [editor]);
  useEffect(() => {
    decorations.current?.all.set(here.flatMap(region => {
      const { id, label, description, color } = region;
      const state = id === selectedRegion ? styles.selected : '';
      return [
        line_marks(region, { count, colors, columns }, state, {
          overviewRuler: { color, position: 7 },
          hoverMessage: description ? { value: `**${as_written(label || 'No label')}**, ${lines_words(in_file(region, offset))}\n\n${as_written(without_marks(description))}` } : undefined,
        }),
        label_mark(region, { lines, colors }, state, changed.has(id)),
      ];
    }));
  }, [editor, here, colors, columns, selectedRegion, changed, lines, count, offset]);
  useEffect(() => {
    const region = hoveredRegion === selectedRegion ? null : here.find(({ id }) => id === hoveredRegion);
    decorations.current?.hovered.set(region ? [line_marks(region, { count, colors, columns }, styles.hovered)] : []);
  }, [editor, here, colors, columns, selectedRegion, hoveredRegion, count]);

  return colors.map((color, i) => `.qa-lines-color-${i} { --lines-color: ${color}; }`).join('\n');
};
