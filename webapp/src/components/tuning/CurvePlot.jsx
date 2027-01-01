// Vectors as lines and matrices as heatmaps: what a curve is now, what an automated tuning may try, and what it found.
// Plain SVG: the form redraws it as people type, and a report draws dozens of lines.
import { Classes } from "@blueprintjs/core";

import { area_of, coarse, extent_of, path_of } from "./curve_plot";
import { g } from "./python_text";
import styles from "./CurvePlot.module.css";

const WIDTH = 300;

export const Key = ({ color, dash, width = 2, area, dot, children }) => <span className={styles.key}>
  <svg width={18} height={10} aria-hidden="true">
    {dot ? <circle cx={9} cy={5} r={4} fill={color}/> : area ? <rect width={18} height={10} rx={2} fill={color} opacity={0.2}/> : <line x1={0} x2={18} y1={5} y2={5} stroke={color} strokeWidth={width} strokeDasharray={dash}/>}
  </svg>
  {children}
</span>;
export const Legend = ({ children }) => <div className={`${styles.legend} ${Classes.TEXT_MUTED}`}>{children}</div>;

/**
 * lines: [{key, values, color, width, dash, opacity, title}], the last over the others. area: {low, high}. points: [{at, value}].
 * `label`: what it shows, for screen readers.
 */
export const Lines = ({ lines, area, points = [], height = 110, label }) => {
  const extent = extent_of([...lines.map(l => l.values), ...(area ? [area.low, area.high] : [])]);
  const size = lines[0]?.values.length ?? area?.low.length ?? 1;
  return <figure className={styles.figure}>
    <div className={styles.frame}>
      <div className={styles.scale} style={{ height }} aria-hidden="true"><span>{g(extent[1])}</span><span>{g(extent[0])}</span></div>
      <svg className={styles.plot} viewBox={`0 0 ${WIDTH} ${height}`} height={height} preserveAspectRatio="none" role="img" aria-label={label}>
        {area && <path d={area_of(area.low, area.high, extent, WIDTH, height)} fill="var(--qa-intent-primary)" opacity={0.14}/>}
        {lines.map(({ key, values, color, width = 1, dash, opacity = 1, title }) => <path
          key={key} d={path_of(values, extent, WIDTH, height)} fill="none" stroke={color} strokeWidth={width} strokeDasharray={dash} opacity={opacity} vectorEffect="non-scaling-stroke"
        >{title && <title>{title}</title>}</path>)}
        {points.map(({ at, value }) => {
          const x = size > 1 ? at / (size - 1) * WIDTH : 0, y = height - (value - extent[0]) / (extent[1] - extent[0]) * height;
          // a dot of a round size in a stretched plot: a line without length
          return <path key={at} d={`M${x},${y}l0.001,0`} stroke="var(--qa-intent-primary)" strokeWidth={8} strokeLinecap="round" vectorEffect="non-scaling-stroke"/>;
        })}
      </svg>
    </div>
    <div className={`${styles.positions} ${Classes.TEXT_MUTED}`} style={{ marginLeft: 58 }} aria-hidden="true"><span>entry 0</span><span>{size - 1}</span></div>
  </figure>;
};

/** maps: [{key, title, value (a matrix), diverging (around 0)}]. Those that aren't diverging share their colors. */
export const Heatmaps = ({ maps, width = 130 }) => {
  const shared = extent_of(maps.filter(m => !m.diverging).map(m => m.value));
  return <div className={styles.heatmaps}>
    {maps.map(({ key, title, value, diverging }) => {
      const cells = coarse(value);
      const [low, high] = diverging ? extent_of([value]) : shared;
      const far = Math.max(Math.abs(low), Math.abs(high)) || 1;
      const rows = cells.length, columns = cells[0].length;
      const numbers = rows <= 4 && columns <= 4;
      const height = Math.max(50, Math.min(width, width * rows / columns));
      return <figure key={key} className={styles.heatmap}>
        <figcaption className={Classes.TEXT_MUTED}>{title}</figcaption>
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}: from ${g(extent_of([value])[0])} to ${g(extent_of([value])[1])}`}>
          {cells.map((row, r) => row.map((v, c) => <g key={`${r},${c}`}>
            <rect
              x={c * width / columns} y={r * height / rows} width={width / columns} height={height / rows}
              fill={diverging && v < 0 ? 'var(--qa-kind-missed)' : 'var(--qa-intent-primary)'}
              opacity={diverging ? 0.85 * Math.abs(v) / far : 0.06 + 0.8 * (v - low) / (high - low)}
            ><title>{`[${r}, ${c}]: ${g(v)}`}</title></rect>
            {numbers && <text x={(c + 0.5) * width / columns} y={(r + 0.5) * height / rows} dominantBaseline="central" textAnchor="middle" fontSize={11} fill="currentColor">{Number(v.toPrecision(3))}</text>}
          </g>))}
        </svg>
      </figure>;
    })}
  </div>;
};
