// No annotation in the project: what they are, every kind of them, and how to make the first ones
import { Button, Classes, Icon, Intent } from "@blueprintjs/core";

import { CodeBlock } from "../../components/CodeBlock";
import { LinkButton } from "../../components/states";
import { requestLogin } from "../../components/authentication/login";
import { plural_number } from "../../utils/plural";
import { inputs_path } from "../api";
import { annotations_icon } from "../icons";
import { manage_sets_path } from "./browse";
import { import_command } from "./UseIt";
import styles from "./page.module.css";

const ink = 'var(--qa-text-muted)', mark = 'var(--qa-intent-primary)', fill = 'var(--qa-hover)';
const faint = { stroke: ink, strokeWidth: 1.5, fill: 'none', opacity: 0.45, strokeLinecap: 'round' };
const marked = { stroke: mark, strokeWidth: 2, fill };
const road = <path {...faint} d="M0 52 L34 30 L52 40 L78 18 L112 44"/>;
const drawings = [
  { name: 'Box', where: 'an object, a defect in a photo or a video', art: <>{road}<rect {...marked} x="52" y="14" width="38" height="30" rx="1"/></> },
  { name: 'Outline', where: 'the exact shape of something', art: <>{road}<path {...marked} strokeLinejoin="round" d="M44 42 L52 20 L70 12 L88 22 L92 42 L68 50 Z"/></> },
  { name: 'Point', where: 'a corner, a dead pixel', art: <>{road}<circle {...marked} cx="66" cy="30" r="8"/><circle cx="66" cy="30" r="2" fill={mark}/></> },
  { name: 'Time', where: 'some seconds of a sound or a video', art: <>
    <rect {...marked} x="42" y="8" width="34" height="48" strokeWidth="1.5"/>
    {[6, 14, 22, 30, 38, 46, 54, 62, 70, 78, 86, 94, 102].map((x, i) => <line key={x} {...faint} x1={x} x2={x} y1={32 - [4, 9, 6, 12, 5, 18, 22, 14, 19, 6, 10, 4, 7][i]} y2={32 + [4, 9, 6, 12, 5, 18, 22, 14, 19, 6, 10, 4, 7][i]}/>)}
  </> },
  { name: 'Lines', where: 'the wrong lines of a log, a transcript, a CSV', art: <>
    <rect {...marked} x="6" y="24" width="100" height="18" strokeWidth="1.5"/>
    {[[12, 70], [21, 50], [29, 84], [37, 62], [47, 76], [56, 40]].map(([y, w]) => <line key={y} {...faint} x1="12" x2={12 + w} y1={y} y2={y}/>)}
  </> },
  { name: 'Whole input', where: 'any file: “blurry”, “to redo”, “good”', art: <>
    <path {...marked} d="M40 8 H64 L76 20 V56 H40 Z" strokeLinejoin="round"/><path {...faint} d="M64 8 V20 H76"/><path d="M50 38 l6 6 l11 -13" fill="none" stroke={mark} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
  </> },
];

export const Empty = ({ project, onNew, signed_out, sets = 0 }) => <div className={styles.empty}>
  <div style={{ textAlign: 'center' }}>
    <Icon icon={annotations_icon} size={32} className={Classes.TEXT_MUTED}/>
    <h1 className={Classes.HEADING}>No annotations on the inputs of {project} yet</h1>
    <p className={Classes.TEXT_MUTED}>
      Annotations mark what matters in an input, with a label and why. You then find them all here, side by side, and batches compare your results with them.
    </p>
  </div>
  <ul className={styles.kinds} aria-label="What you can mark">
    {drawings.map(({ name, where, art }) => <li key={name}>
      <svg viewBox="0 0 112 64" aria-hidden="true">{art}</svg>
      <strong>{name}</strong>
      <span className={Classes.TEXT_MUTED}>{where}</span>
    </li>)}
  </ul>
  <div className={styles.starts}>
    <section aria-labelledby="qa-draw-some">
      <h2 id="qa-draw-some">Draw some</h2>
      <p className={Classes.TEXT_MUTED}>Double-click an input to open it, press <strong>R</strong> and drag. Your first region makes a set of yours.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <LinkButton to={inputs_path(project)} role="link" intent={Intent.PRIMARY} icon="media" text="Browse inputs"/>
        {sets > 0 && <LinkButton to={manage_sets_path(project)} role="link" icon="folder-close" text={`See ${plural_number(sets, 'set')}`}/>}
        {!!onNew && <Button icon="folder-new" text="New set…" onClick={onNew}/>}
        {signed_out && <Button icon="log-in" text="Sign in to draw" onClick={requestLogin}/>}
      </div>
    </section>
    <section aria-labelledby="qa-import-labels">
      <h2 id="qa-import-labels">Import your labels</h2>
      <p className={Classes.TEXT_MUTED}>From a COCO file, again each time it changes. Add <code>--outlines</code> to keep more than the boxes. From anything else, in Python: <code>qaboard.annotations.save()</code>.</p>
      <CodeBlock language="shell" code={import_command(project)}/>
    </section>
  </div>
</div>;
