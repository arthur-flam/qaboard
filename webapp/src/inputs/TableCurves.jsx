// Over the lines of a CSV (TextInput.jsx), its columns as curves: a burst is seen, dragged over, and its lines are annotated.
import { useEffect, useMemo, useRef, useState } from "react";

import { side_color } from "../design/sideColors";
import { cell_text } from "../viewers/csv/parse";
import { path_of, read_curves, row_at } from "./csvCurves";
import styles from "./TableCurves.module.css";

// => undefined while it's read
export const useCurves = ({ text, name, header, enabled }) => {
  const [read, setRead] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    read_curves(text, { name, header, signal: controller.signal }).then(
      curves => setRead({ text, curves }),
      () => { if (!controller.signal.aborted) setRead({ text, curves: null }); },
    );
    return () => controller.abort();
  }, [text, name, header, enabled]);
  if (!enabled) return null;
  return read?.text === text ? read.curves : undefined;
};

// the viewer is dark, whatever the theme
const color_of = i => side_color(i).hex_dark;
// how many curves are in the plots before this one
const first_of = (plots, i) => plots.slice(0, i).reduce((sum, { curves }) => sum + curves.length, 0);
const short = value => Math.abs(value) >= 1e5 || (value !== 0 && Math.abs(value) < 1e-3) ? value.toExponential(1) : String(Number(value.toPrecision(4)));
const drag_from = 4;

// count: the lines shown. offset: those before them. regions: {id, first_line, last_line, label, color}, in the lines shown.
// view: a ref, told where the text is scrolled to. onPick(from, to): dragged over. onLine(line), onRegion(id): clicked
export const TableCurves = ({ curves, count, offset, regions, selected, hovered, picked, view, onPick, onLine, onRegion, onHover }) => {
  const area = useRef(null);
  const [at, setAt] = useState(null);
  // {from, to, x: where it started}
  const [drag, setDrag] = useState(null);
  const { table, plots, lines, time, others } = curves;
  // once: a path has thousands of points, and the pointer moves over them
  const drawn = useMemo(() => plots.map((plot, i) => <svg key={i} viewBox={`0 0 ${count} 100`} preserveAspectRatio="none" aria-hidden>
    {plot.curves.map((curve, k) => <path key={curve.name} d={path_of(curve, plot.range)} stroke={color_of(first_of(plots, i) + k)}/>)}
  </svg>), [plots, count]);
  const line_at = event => {
    const box = area.current.getBoundingClientRect();
    return Math.max(1, Math.min(count, Math.floor((event.clientX - box.left) / box.width * count) + 1));
  };
  const place = ({ first_line, last_line }) => {
    const first = Math.max(1, first_line), last = Math.min(count, last_line);
    return { left: `${(first - 1) / count * 100}%`, width: `${(last - first + 1) / count * 100}%` };
  };
  const shown_range = drag?.moved ? { first_line: Math.min(drag.from, drag.to), last_line: Math.max(drag.from, drag.to) } : picked;
  // the shortest under the pointer: a line can be thinner than a pixel, a bit around it counts
  const region_at = event => {
    const box = area.current.getBoundingClientRect(), line = line_at(event), around = 3 / box.width * count;
    return regions.filter(r => r.first_line - around <= line && line <= r.last_line + around).toSorted((a, b) => (a.last_line - a.first_line) - (b.last_line - b.first_line))[0];
  };
  const row = at === null ? null : row_at(lines, at);
  const cell = c => cell_text(table, row, c);
  const said = row !== null && `line ${(lines[row] + offset).toLocaleString('en')}${time >= 0 ? ` · ${table.columns[time].name} ${cell(time)}` : ''}`;
  return <div className={styles.curves}>
    <div
      ref={area} className={styles.area} role="img"
      aria-label={`The columns as curves, over the lines: ${plots.flatMap(plot => plot.curves.map(curve => curve.name)).join(', ')}`}
      title="Drag to select lines, click to go to one"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const line = line_at(event);
        setDrag({ from: line, to: line, x: event.clientX, moved: false });
      }}
      onPointerMove={event => {
        const line = line_at(event);
        setAt(line);
        if (drag) setDrag({ ...drag, to: line, moved: drag.moved || Math.abs(event.clientX - drag.x) >= drag_from });
        else onHover?.(region_at(event)?.id ?? null);
      }}
      onPointerUp={event => {
        if (!drag) return;
        setDrag(null);
        if (drag.moved) return onPick(drag.from, line_at(event));
        const region = region_at(event);
        if (region) onRegion(region.id);
        else onLine(line_at(event));
      }}
      onPointerCancel={() => setDrag(null)}
      onPointerLeave={() => { setAt(null); if (!drag) onHover?.(null); }}
    >
      {plots.map((plot, i) => {
        const colors = plot.curves.map((_, k) => color_of(first_of(plots, i) + k));
        return <div key={i} className={styles.plot}>
          <div className={styles.names}>
            {plot.curves.map((curve, k) => <span key={curve.name} style={{ '--curve-color': colors[k] }}>
              {curve.name}{row !== null && <b>{cell(table.columns.findIndex(c => c.name === curve.name))}</b>}
            </span>)}
            {!!plot.unit && !plot.curves.some(curve => curve.name.includes(plot.unit)) && <i>{plot.unit}</i>}
          </div>
          <span className={styles.max}>{short(plot.range.max)}</span>
          <span className={styles.min}>{short(plot.range.min)}</span>
          {drawn[i]}
        </div>;
      })}
      {regions.map(region => <div
        key={region.id} data-region={region.id} className={`${styles.region} ${region.id === selected ? styles.selected : region.id === hovered ? styles.hovered : ''}`}
        style={{ ...place(region), '--lines-color': region.color }}
      />)}
      {shown_range && <div className={styles.picked} style={place(shown_range)}/>}
      {at !== null && <div className={styles.at} style={{ left: `${(at - 0.5) / count * 100}%` }}/>}
    </div>
    <div className={styles.track} aria-hidden><div ref={view} className={styles.view} title="The lines on screen"/></div>
    <div className={styles.foot}>
      <span>{said || `line ${(offset + 1).toLocaleString('en')}`}</span>
      {others > 0 && <span>{others} more {others === 1 ? 'column' : 'columns'} not drawn</span>}
      <span>{(offset + count).toLocaleString('en')}</span>
    </div>
  </div>;
};
