// A vector or a matrix in Search automatically: what it is now, what the search may try, and the few settings that decide it.
// What the settings mean: curves.js, and qaboard/tuning/curves.py.
import { useMemo, useState } from "react";
import { Button, Checkbox, Classes, HTMLSelect, Intent, PopoverNext, TextArea } from "@blueprintjs/core";

import { MAX_KNOBS, parse_curve, preview } from "./curves";
import { is_matrix, read_numbers } from "./curve_plot";
import { Heatmaps, Key, Legend, Lines } from "./CurvePlot";
import { NumberField } from "./setup_fields";
import { plural } from "../../utils/plural";
import styles from "./OptimizeSetup.module.css";

const COLOR = 'var(--qa-intent-primary)';

const Preview = ({ name, spec }) => {
  // (the YAML is read again as people type anywhere: only a change of this curve draws it again)
  const key = JSON.stringify(spec);
  const shown = useMemo(() => {
    try {
      return preview(name, JSON.parse(key));
    } catch {
      return null;
    }
  }, [name, key]);
  if (!shown) return null;
  const { current, low, high, samples, points } = shown;
  if (is_matrix(low)) return <div data-testid="curve-preview">
    <Heatmaps maps={[...(current ? [{ key: 'now', title: 'Now', value: current }] : []), ...samples.slice(0, 3).map((value, i) => ({ key: i, title: `It may try`, value }))]}/>
  </div>;
  return <div data-testid="curve-preview" className={styles.curve}>
    <Lines
      label={`${name}: ${current ? 'its current values, and ' : ''}what the search may try`}
      area={{ low, high }}
      points={points}
      lines={[
        ...samples.map((values, i) => ({ key: i, values, color: COLOR, width: 1, opacity: 0.55 })),
        ...(current ? [{ key: 'now', values: current, color: 'currentColor', width: 2 }] : []),
      ]}
    />
    <Legend>
      {current && <Key color="currentColor">now</Key>}
      <Key color={COLOR} area>within reach</Key>
      <Key color={COLOR} width={1}>examples it may try</Key>
      <Key color={COLOR} dot>{plural(points.length, 'point')} it moves</Key>
    </Legend>
  </div>;
};

// Nobody told us what it is now
const AskValues = ({ name, onChange }) => {
  const [text, setText] = useState('');
  const numbers = read_numbers(text);
  const ok = numbers && numbers.flat().length > 1;
  return <div className={styles.line}>
    <TextArea
      aria-label={`The current values of ${name}`}
      placeholder="Paste its current values: 0, 12, 31, 58… (a line per row for a matrix)"
      value={text} rows={2} style={{ flex: 1, minWidth: 260 }}
      intent={text && !ok ? Intent.DANGER : undefined}
      onChange={e => setText(e.target.value)}
    />
    <Button text={ok ? `Use these ${numbers.flat().length} values` : 'Use these values'} disabled={!ok} onClick={() => onChange({ value: numbers, size: undefined, shape: undefined })}/>
  </div>;
};

export const CurveEditor = ({ row, onChange }) => {
  const { name, curve, knobs } = row;
  const has_value = Array.isArray(curve.value);
  const from_scratch = !has_value && (curve.size || curve.shape?.length);
  if (!has_value && !from_scratch) return <AskValues name={name} onChange={onChange}/>;
  const flat = has_value ? curve.value.flat() : null;
  const size = flat?.length ?? curve.size ?? curve.shape.reduce((a, b) => a * b, 1);
  const matrix = has_value ? is_matrix(curve.value) : curve.shape?.length === 2;
  const read = row.errors.length ? null : parsed(name, curve);
  const points = curve.points;
  const point_choices = [2, 3, 4, 5, 6, 8, 10].filter(n => n < (matrix ? Math.min(...(read?.shape ?? [3, 3])) + 1 : size) && (!matrix || n * n <= MAX_KNOBS));
  const listed = points === undefined || points === 'each' || point_choices.includes(points);
  const whole = flat?.every(Number.isInteger);
  return <>
    <div className={styles.line}>
      <HTMLSelect
        aria-label={`How many points of ${name} the search moves`}
        value={points === undefined ? '' : listed ? String(points) : 'custom'}
        onChange={e => onChange({ points: e.target.value === '' ? undefined : e.target.value === 'each' ? 'each' : Number(e.target.value) })}
        options={[
          { value: '', label: points === undefined && knobs.length ? `Automatic: ${plural(knobs.length, 'point')}` : 'Automatic' },
          ...point_choices.map(n => ({ value: String(n), label: matrix ? `${n} × ${n} points` : `${n} points` })),
          ...(size <= MAX_KNOBS ? [{ value: 'each', label: `Each of its ${size} values` }] : []),
          ...(listed ? [] : [{ value: 'custom', label: 'The points in the YAML' }]),
        ]}
      />
      {has_value && <>
        <span className={Classes.TEXT_MUTED}>within ±</span>
        <NumberField aria-label={`How far ${name} may go, in %`} value={Number(((curve.around ?? 0.3) * 100).toPrecision(6))} onChange={n => n > 0 && onChange({ around: n / 100 })} width={56}/>
        <span className={Classes.TEXT_MUTED}>%</span>
      </>}
      {!has_value && <>
        <span className={Classes.TEXT_MUTED}>from</span><NumberField aria-label={`Lowest value of ${name}`} value={curve.min} onChange={min => onChange({ min })} width={80}/>
        <span className={Classes.TEXT_MUTED}>to</span><NumberField aria-label={`Highest value of ${name}`} value={curve.max} onChange={max => onChange({ max })} width={80}/>
      </>}
      {!matrix && <HTMLSelect
        aria-label={`The shape of ${name}`}
        value={String(curve.monotonic ?? '')}
        onChange={e => onChange({ monotonic: { '': undefined, true: true, false: false }[e.target.value] ?? (e.target.value || undefined) })}
        options={[
          { value: '', label: read?.monotonic ? `Keeps ${read.monotonic} (automatic)` : 'Any shape (automatic)' },
          ...(has_value ? [{ value: 'true', label: 'Keeps its direction' }] : [{ value: 'increasing', label: 'Only increases' }, { value: 'decreasing', label: 'Only decreases' }]),
          { value: 'false', label: 'Any shape' },
          ...(has_value && typeof curve.monotonic === 'string' ? [{ value: curve.monotonic, label: `Only ${curve.monotonic}` }] : []),
        ]}
      />}
      <PopoverNext placement="bottom-end" content={<div className={styles.more}>
        <Checkbox label="Its ends don't move" checked={curve.fixed_ends === true} onChange={e => onChange({ fixed_ends: e.target.checked || undefined })}/>
        {has_value && <Checkbox label={matrix ? 'Each row keeps its sum (e.g. a color matrix)' : 'It keeps its sum (e.g. weights)'} checked={curve.keep_sum === true} onChange={e => onChange({ keep_sum: e.target.checked || undefined })}/>}
        {has_value && <Checkbox label="Move all values by as much, not in proportion to each" checked={(curve.change ?? read?.change) === 'offset'} onChange={e => onChange({ change: e.target.checked ? 'offset' : 'gain' })}/>}
        <Checkbox label="Whole numbers only" checked={(curve.integer ?? read?.integer) === true} onChange={e => onChange({ integer: e.target.checked })}/>
      </div>}>
        <Button variant="minimal" size="small" text="More" endIcon="caret-down" aria-label={`More settings of ${name}`}/>
      </PopoverNext>
    </div>
    {whole && curve.integer === undefined && row.errors.some(e => e.includes('only whole numbers')) && <div className={styles.line}>
      <span>Does your code need whole numbers?</span>
      <Button size="small" text="Yes, whole numbers" onClick={() => onChange({ integer: true })}/>
      <Button size="small" text="No, decimals are fine" onClick={() => onChange({ integer: false })}/>
    </div>}
    {!row.errors.length && <Preview name={name} spec={curve}/>}
  </>;
};

// What was decided for what it doesn't say
const parsed = (name, curve) => {
  try {
    return parse_curve(name, curve);
  } catch {
    return null;
  }
};
