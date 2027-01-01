// "Choose parameters" in Search automatically: what the project's params() describes, by block, several at once or a whole block.
import { useMemo, useState } from "react";
import { Button, Checkbox, Classes, Dialog, DialogBody, DialogFooter, InputGroup, Intent } from "@blueprintjs/core";

import { describe_current, describe_partial, describe_type, matching_params } from "./params";
import { array_text } from "./curve_plot";
import { plural } from "../../utils/plural";
import styles from "./OptimizeSetup.module.css";

// Projects describe thousands of parameters: more than this, people search
const MAX_SHOWN = 200;
const MANY = 40;

/** What it's listed under: the group the project gives, else what its name starts with */
export const group_of = p => {
  const group = Array.isArray(p.group) ? p.group.filter(Boolean).join(' › ') : p.group;
  return group || (p.key.includes('.') ? p.key.slice(0, p.key.lastIndexOf('.')) : 'Others');
};

/** Why it can't be picked, or null */
export const unpickable = (p, taken) => taken.has(p.key) ? 'Already in the search'
  : p.readonly ? "Read-only: the project says it can't be changed"
  : p.type === 'Categorical' && p.categories?.length === 1 ? 'It has a single option'
  : null;

const is_vector = p => !!p.shape?.length || Array.isArray(p.values[0]?.value);

const Choice = ({ param: p, off, checked, onChange, total_tests }) => {
  const vector = is_vector(p);
  return <div className={styles.choice} data-off={!!off}>
    <Checkbox checked={checked} disabled={!!off} onChange={onChange} aria-label={p.key}/>
    <div className={styles.what}>
      <span className={styles.name}>{p.key}</span>{' '}
      <span className={Classes.TEXT_MUTED}>
        {describe_type(p).replace(' · read-only', '')} · {vector ? `now ${array_text(p.values[0]?.value)}` : describe_current(p)}
      </span>
      {p.description && <div className={Classes.TEXT_MUTED}>{p.description}</div>}
      {off && <div><em>{off}</em></div>}
      {!off && vector && <div className={Classes.TEXT_MUTED}>Tuned as a whole, by a few points on it</div>}
      {!off && p.type === 'String' && !p.categories?.length && <div className={Classes.TEXT_MUTED}>A text: you say which ones to try</div>}
      {!off && p.structural && <div style={{ color: 'var(--qa-text-warning)' }}>It decides which other parameters exist: better set it (Advanced settings, Fixed values) than tune it</div>}
      {!off && p.partial && <div className={Classes.TEXT_MUTED}>{describe_partial(p, total_tests)}: the others ignore it, or may refuse it</div>}
    </div>
  </div>;
};

export const ParametersPicker = ({ catalog, taken, isOpen, onClose, onAdd }) => {
  const [text, setText] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [toggled, setToggled] = useState(() => new Set());
  const groups = useMemo(() => {
    const found = new Map();
    for (const p of matching_params(catalog, text, Infinity)) {
      const group = group_of(p);
      if (!found.has(group)) found.set(group, []);
      found.get(group).push(p);
    }
    return [...found];
  }, [catalog, text]);
  const folded = catalog.params.size > MANY && !text.trim() && groups.length > 1;
  const change = (keys, on) => setPicked(before => {
    const after = new Set(before);
    for (const key of keys) if (on) after.add(key); else after.delete(key);
    return after;
  });
  const close = () => {
    setPicked(new Set());
    setText('');
    onClose();
  };
  let shown = 0;
  return <Dialog isOpen={isOpen} onClose={close} title="Choose the parameters to tune" className={styles.picker}>
    <DialogBody>
      <InputGroup autoFocus type="search" leftIcon="search" aria-label="Search the parameters" placeholder={`Search ${plural(catalog.params.size, 'parameter')}: a name, a block, words of a description`} value={text} onChange={e => setText(e.target.value)}/>
      <div className={styles.found} data-testid="parameters-found">
        {groups.length === 0 && <p className={Classes.TEXT_MUTED} style={{ padding: 14 }}>No parameter matches.</p>}
        {groups.map(([group, params]) => {
          const free = params.filter(p => !unpickable(p, taken) && !p.structural).map(p => p.key);
          const on = free.filter(key => picked.has(key)).length;
          const open = folded ? toggled.has(group) : !toggled.has(group);
          const rows = open ? params.slice(0, Math.max(0, MAX_SHOWN - shown)) : [];
          shown += rows.length;
          return <section key={group} aria-label={group}>
            <div className={styles.group}>
              <Button variant="minimal" size="small" icon={open ? 'chevron-down' : 'chevron-right'} aria-expanded={open} aria-label={`${open ? 'Fold' : 'Show'} ${group}`} onClick={() => setToggled(before => flip(before, group))}/>
              <Checkbox
                checked={free.length > 0 && on === free.length} indeterminate={on > 0 && on < free.length} disabled={free.length === 0}
                onChange={() => change(free, on < free.length)}
                labelElement={<><strong>{group}</strong> <span className={Classes.TEXT_MUTED}>{plural(params.length, 'parameter')}{on > 0 && `, ${on} chosen`}</span></>}
              />
            </div>
            {rows.map(p => <Choice key={p.key} param={p} off={unpickable(p, taken)} checked={picked.has(p.key)} onChange={e => change([p.key], e.target.checked)} total_tests={catalog.total_tests}/>)}
            {open && rows.length < params.length && <p className={Classes.TEXT_MUTED} style={{ padding: '6px 34px' }}>{params.length - rows.length} more: type to find them.</p>}
          </section>;
        })}
      </div>
    </DialogBody>
    <DialogFooter actions={<>
      <Button text="Cancel" onClick={close}/>
      <Button intent={Intent.PRIMARY} disabled={picked.size === 0} text={picked.size ? `Add ${plural(picked.size, 'parameter')}` : 'Add parameters'} onClick={() => { onAdd([...picked]); close(); }}/>
    </>}>
      {picked.size > 10 && <span className={Classes.TEXT_MUTED}>The more parameters, the more evaluations it takes: 2 to 6 work best.</span>}
    </DialogFooter>
  </Dialog>;
};

const flip = (set, item) => {
  const after = new Set(set);
  if (!after.delete(item)) after.add(item);
  return after;
};
