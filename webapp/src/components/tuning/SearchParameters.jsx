// The parameters of Search automatically, a row each: what the search may try for it, next to what it is now.
// What the rows mean: search_space.js. Each edit is written in the YAML (optimize_config.js).
import { useState } from "react";
import { Button, Checkbox, Classes, HTMLSelect, InputGroup, Intent, PopoverNext, TagInput } from "@blueprintjs/core";

import { TYPE_LABELS, suggest_log } from "./search_space";
import { addParameters, change_type, changeParameter, expandPattern, removeParameter, renameParameter, setParameter } from "./optimize_config";
import { array_text } from "./curve_plot";
import { CurveEditor } from "./CurveEditor";
import { ParametersPicker } from "./ParametersPicker";
import { Code, DoneField, Hint, Message, NumberField, RowErrors, typed_value } from "./setup_fields";
import { g } from "./python_text";
import { is_number } from "../../utils/types";
import { plural } from "../../utils/plural";
import styles from "./OptimizeSetup.module.css";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const show = value => Array.isArray(value) ? array_text(value) : is_number(value) ? g(value) : String(value);
const types = Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label }));

// What people know of it already: "now 0.35 · Number from 0 to 1 dB · How much it smooths"
const About = ({ row }) => {
  const { described, type } = row;
  const param = described?.param;
  const given = row.given?.value;
  const now = given !== undefined && given !== null ? [given] : param ? param.values.map(v => v.value).filter(v => v !== undefined && v !== null) : [];
  const range = is_number(described?.fields.min) && is_number(described?.fields.max) ? ` from ${g(described.fields.min)} to ${g(described.fields.max)}` : '';
  const parts = [
    // (the tests don't all have the same)
    now.length > 0 && <>now <strong>{now.slice(0, 3).map(show).join(' or ')}{now.length > 3 && '…'}</strong></>,
    described && <>{TYPE_LABELS[type] ?? type}{range}{param.unit ? ` ${param.unit}` : ''}</>,
    param?.description,
  ].filter(Boolean);
  return parts.length > 0 && <span className={`${styles.about} ${Classes.TEXT_MUTED}`}>{parts.map((part, i) => <span key={i}>{i > 0 && ' · '}{part}</span>)}</span>;
};

const NumberRange = ({ row, change }) => {
  const { name, spec, type, described } = row;
  const integer = type === 'Integer';
  const near = spec.around !== undefined && spec.around !== null;
  const now = is_number(spec.value);
  // the project's own bound isn't repeated: it follows when the project changes it
  const bound = (key, value) => change({ [key]: described && same(described.fields[key], value) ? undefined : value });
  return <>
    {now && <HTMLSelect
      aria-label={`Where to search ${name}`}
      value={near ? 'near' : 'range'}
      onChange={e => change(e.target.value === 'near' ? { around: 0.3, min: undefined, max: undefined, log: undefined, focus: undefined } : { around: undefined, ...(described && is_number(described.fields.min) ? {} : { min: row.low, max: row.high }) })}
      options={[{ value: 'range', label: 'from … to' }, { value: 'near', label: 'near its current value' }]}
    />}
    {near
      ? <>
          <span className={Classes.TEXT_MUTED}>±</span>
          <NumberField aria-label={`How far ${name} may go, in %`} value={Number((spec.around * 100).toPrecision(6))} onChange={n => n > 0 && change({ around: n / 100 })} width={56}/>
          <span className={Classes.TEXT_MUTED}>%{is_number(row.low) && <>: {g(row.low)} to {g(row.high)}</>}</span>
        </>
      : <>
          {!now && <span className={Classes.TEXT_MUTED}>from</span>}
          <NumberField aria-label={`${name} from`} value={spec.min ?? row.low} integer={integer} onChange={min => bound('min', min)} width={84}/>
          <span className={Classes.TEXT_MUTED}>to</span>
          <NumberField aria-label={`${name} to`} value={spec.max ?? row.high} integer={integer} onChange={max => bound('max', max)} width={84}/>
        </>}
    <PopoverNext placement="bottom-end" content={<div className={styles.more}>
      <Checkbox label="Log scale: as many tries from 0.01 to 0.1 as from 0.1 to 1" checked={row.log === true} disabled={!row.log && !(row.low > 0)} onChange={e => change({ log: e.target.checked || undefined })}/>
      {now && !near && <Checkbox label={`Mostly near its current value, ${g(spec.value)}, and less often far from it`} checked={!!row.focus} onChange={e => change({ focus: e.target.checked === !!row.far_wider ? undefined : e.target.checked })}/>}
      <div>Only multiples of a step <NumberField aria-label={`Step of ${name}`} value={spec.step ?? undefined} integer={integer} placeholder="none" onChange={step => change({ step })} onClear={() => change({ step: undefined })}/></div>
      {!described && <div>Its current value <NumberField aria-label={`Current value of ${name}`} value={spec.value ?? undefined} integer={integer} placeholder="unknown" onChange={value => change({ value })} onClear={() => change({ value: undefined, around: undefined, focus: undefined })}/></div>}
    </div>}>
      <Button variant="minimal" size="small" text={['More', row.log && 'log scale', row.step && !(integer && row.step === 1) && `step ${g(row.step)}`].filter(Boolean).join(' · ')} endIcon="caret-down" aria-label={`More settings of ${name}`}/>
    </PopoverNext>
  </>;
};

const Options = ({ row, change }) => {
  const all = row.described?.fields.categories;
  const chosen = row.spec.categories ?? [];
  // the project's options: which ones to try
  if (all?.length && all.length <= 24 && chosen.every(c => all.some(o => same(o, c)))) return <div className={styles.suggestions} style={{ margin: 0 }} role="group" aria-label={`Options of ${row.name} to try`}>
    {all.map(option => {
      const on = chosen.some(c => same(c, option));
      const next = all.filter(o => same(o, option) ? !on : chosen.some(c => same(c, o)));
      return <Button key={JSON.stringify(option)} size="small" variant="outlined" icon={on ? 'tick' : 'blank'} active={on} aria-pressed={on} text={String(option)} onClick={() => change({ categories: next.length === all.length ? undefined : next })}/>;
    })}
  </div>;
  return <TagInput
    inputProps={{ 'aria-label': `Values of ${row.name} to try` }} placeholder="values to try, Enter after each" values={chosen.map(String)} addOnBlur fill={false}
    style={{ minWidth: 240, flex: 1 }} tagProps={{ minimal: true }} onChange={values => change({ categories: values.map(typed_value) })}
  />;
};

const ParameterRow = ({ row, value, onChange, known_id }) => {
  const { name, type, described, notes, errors } = row;
  const change = changes => onChange(changeParameter(value, name, changes));
  // searched mostly near the current value: what we do by default isn't written
  const { far_wider, focus } = row;
  const focused = on => change({ focus: on === !!far_wider ? undefined : on });
  const unknown = notes.find(n => n.kind === 'unknown');
  return <div className={styles.row} data-testid={`parameter-${name}`}>
    <div className={styles.line}>
      {described
        ? <span className={styles.name}>{name}</span>
        : <DoneField aria-label="Parameter name" value={name} list={known_id} onDone={to => onChange(renameParameter(value, name, to))} style={{ width: 200 }} className={styles.name}/>}
      <About row={row}/>
      <span className={styles.end}><Button variant="minimal" icon="trash" aria-label={`Remove ${name}`} onClick={() => onChange(removeParameter(value, name))}/></span>
    </div>
    <div className={styles.line}>
      {!described && <HTMLSelect aria-label={`Type of ${name}`} value={type ?? ''} options={type ? types : [{ value: '', label: 'Which type?' }, ...types]} onChange={e => e.target.value && onChange(setParameter(value, name, change_type(row, e.target.value)))}/>}
      {['Real', 'Integer'].includes(type) && <NumberRange row={row} change={change}/>}
      {type === 'Categorical' && <Options row={row} change={change}/>}
      {type === 'Bool' && <span className={Classes.TEXT_MUTED}>tries on and off</span>}
    </div>
    {type === 'Curve' && (row.curve ?? row.given) && <CurveEditor row={{ ...row, curve: row.curve ?? row.given }} onChange={change}/>}
    {(focus || far_wider) && <Hint icon="locate">
      {focus
        ? <>Most tries are near {g(row.spec.value)}{far_wider && `, as the range goes to ${Math.round(far_wider).toLocaleString('en')} times that`}. The others go anywhere in it.{' '}</>
        : <>Searched evenly: most tries will be far from its current value, {g(row.spec.value)}.{' '}</>}
      <Button size="small" variant="minimal" intent={Intent.PRIMARY} text={focus ? 'Search evenly' : `Search mostly near ${g(row.spec.value)}`} onClick={() => focused(!focus)}/>
    </Hint>}
    {!focus && !far_wider && suggest_log(row) && <Hint icon="lightbulb">
      The range spans {Math.round(Math.log10(row.high / row.low))} orders of magnitude: a log scale would search it better.{' '}
      <Button size="small" variant="minimal" intent={Intent.PRIMARY} text="Use a log scale" onClick={() => change({ log: true })}/>
    </Hint>}
    {notes.map(note => <Hint key={note.text}><Message text={note.text}/>{unknown?.suggestion && note === unknown && <>{' '}
      <Button size="small" variant="minimal" intent={Intent.PRIMARY} text={`Use ${unknown.suggestion}`} onClick={() => onChange(renameParameter(value, name, unknown.suggestion))}/></>}</Hint>)}
    <RowErrors messages={errors}/>
  </div>;
};

// `denoise.*`, from the YAML
const PatternRow = ({ row, value, onChange }) => <div className={styles.row} data-testid={`parameter-${row.name}`}>
  <div className={styles.line}>
    <span className={styles.name}>{row.name}</span>
    <span className={`${styles.about} ${Classes.TEXT_MUTED}`}>
      {row.left_out ? 'left out of the search' : row.parameters?.length ? `${plural(row.parameters.length, 'parameter')}${row.spec.around ? `, within ±${g(row.spec.around * 100)}% of their current values` : ''}` : "the project's parameters with such names"}
    </span>
    <span className={styles.end}>
      {row.parameters?.length > 0 && <Button size="small" variant="minimal" text="A row each" onClick={() => onChange(expandPattern(value, row))}/>}
      <Button variant="minimal" icon="trash" aria-label={`Remove ${row.name}`} onClick={() => onChange(removeParameter(value, row.name))}/>
    </span>
  </div>
  {row.parameters?.length > 0 && <ul className={styles.taken}>
    {row.parameters.map(p => <li key={p.name}><Code>{p.name}</Code> <span className={Classes.TEXT_MUTED}>{p.categories ? p.categories.map(String).join(', ') : is_number(p.low) && `${g(p.low)} to ${g(p.high)}`}</span></li>)}
  </ul>}
  {row.notes.map(note => <Hint key={note.text}><Message text={note.text}/></Hint>)}
  <RowErrors messages={row.errors}/>
</div>;

// A parameter the project doesn't describe, or a project that describes none
const AddByName = ({ known_id, taken, onAdd, onCancel }) => {
  const [name, setName] = useState('');
  const key = name.trim();
  const add = () => key && !taken.has(key) && onAdd(key);
  return <div className={styles.add}>
    <InputGroup autoFocus aria-label="The parameter's name" placeholder="as your code reads it, e.g. denoise.strength" value={name} list={known_id} style={{ width: 300 }}
      onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); if (e.key === 'Escape') onCancel(); }}/>
    <Button icon="add" text="Add" disabled={!key || taken.has(key)} onClick={add}/>
    <Button variant="minimal" text="Cancel" onClick={onCancel}/>
    {taken.has(key) && <span className={Classes.TEXT_MUTED}>It's already in the search.</span>}
  </div>;
};

/** catalog: what the project describes, when we know. suggestions: what the commit's runs were tuned with, when it describes nothing */
export const SearchParameters = ({ rows, value, onChange, catalog, known, suggestions, known_id }) => {
  const [picking, setPicking] = useState(false);
  const [naming, setNaming] = useState(false);
  const taken = new Set(rows.map(r => r.name));
  const describes = catalog?.params.size > 0;
  const add = fields => onChange(addParameters(value, fields));
  return <>
    {rows.map(row => row.pattern || row.left_out ? <PatternRow key={row.name} row={row} value={value} onChange={onChange}/> : <ParameterRow key={row.name} row={row} value={value} onChange={onChange} known_id={known_id}/>)}
    {suggestions.length > 0 && <div className={styles.suggestions} data-testid="optimize-suggestions">
      <span className={Classes.TEXT_MUTED}>{rows.length === 0 ? "This commit's runs were tuned with:" : 'Also tuned in its runs:'}</span>
      {suggestions.map(p => <Button key={p.name} size="small" variant="outlined" icon="add" onClick={() => add({ [p.name]: p.fields })}
        title={p.fields.type === 'Curve' ? 'A vector: tuned as a curve' : p.fields.categories ? `Tries ${p.fields.categories.map(String).join(', ')}` : p.fields.type === 'Bool' ? 'Tries on and off' : `From ${g(p.fields.min)} to ${g(p.fields.max)}: ${p.tried > 1 ? `the range of the ${p.tried} values the runs tried` : 'around the value the runs tried'}. Change it after.`}>
        <span className={Classes.MONOSPACE_TEXT}>{p.name}</span>
      </Button>)}
    </div>}
    {naming
      ? <AddByName known_id={known_id} taken={taken} onCancel={() => setNaming(false)} onAdd={name => { add({ [name]: describes && catalog.params.has(name) ? null : { type: 'Real', min: 0, max: 1 } }); setNaming(false); }}/>
      : <div className={styles.add}>
          {describes && <Button icon="add" intent={rows.length ? undefined : Intent.PRIMARY} text="Choose parameters" onClick={() => setPicking(true)} data-testid="choose-parameters"/>}
          <Button icon={describes ? undefined : 'add'} variant={describes ? 'minimal' : undefined} text={describes ? 'Add one by name' : 'Add a parameter'} onClick={() => setNaming(true)} data-testid="add-parameter"/>
        </div>}
    <datalist id={known_id}>{known.map(name => <option key={name} value={name}>{name}</option>)}</datalist>
    {describes && <ParametersPicker catalog={catalog} taken={taken} isOpen={picking} onClose={() => setPicking(false)} onAdd={names => add(Object.fromEntries(names.map(name => [name, null])))}/>}
  </>;
};
