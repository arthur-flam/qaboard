// The colors and the labels of the lines annotated, in Monaco
import { useEffect, useMemo, useRef } from "react";

import { lines_words } from "../utils/runArea";
import { without_marks } from "../utils/withoutMarks";
import { columns_of, in_file } from "./textLines";
import styles from "./TextInput.module.css";

// Monaco's hovers are Markdown: what people wrote shows as they wrote it
const as_written = text => text.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, '\\$&').replace(/\n/g, '  \n');

// here: the regions in the lines shown. changed: the ids of those whose text isn't what it was. => the CSS of their colors: Monaco only takes classes
export const useLineMarks = (editor, { here, lines, offset, changed, selectedRegion, hoveredRegion }) => {
  const count = lines.length;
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
  return rules;
};
