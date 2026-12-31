// How to use a set: in a batch, in a script. And how to import labels in one
import { useState } from "react";
import { Button, Classes, Dialog, DialogBody, Switch } from "@blueprintjs/core";
import { useQuery } from "@tanstack/react-query";

import { CodeBlock } from "../../components/CodeBlock";
import { copyWithToast } from "../../utils/clipboard";
import { batch_name, exampleInputQuery, inputs_like } from "../api";
import styles from "./page.module.css";

const example_set = 'labels/road-users';
export const import_command = (project, name = example_set, { outlines = false } = {}) =>
  `qa annotations import ${name} labels.json --images /mnt/data/street${outlines ? ' --outlines' : ''} --project ${project}`;

// a day that's over, in UTC, as the server reads it
const yesterday = () => new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);

const batch_snippet = (name, inputs) => [
  `${batch_name(name)}:`,
  `  inputs: [${inputs}]`,
  '  annotations:',
  `    # to keep those of a day: ${name}@${yesterday()}`,
  `    sets: ${name}`,
  '  # for a run per annotation, instead of a run per input:',
  '  # one_run_per: annotation',
].join('\n');

const find_snippet = (project, name) => [
  'import qaboard',
  '',
  'found = qaboard.annotations.find(',
  `    "${name}",`,
  `    project="${project}",`,
  ')',
  'for item in found:',
  '    print(item.absolute_path, item.region)',
].join('\n');

const Snippet = ({ title, code, language }) => <div className={styles.snippet}>
  <div className={styles.snippet_title}><h3>{title}</h3><Button size="small" variant="minimal" icon="duplicate" aria-label={`Copy: ${title.toLowerCase()}`} title="Copy" onClick={() => copyWithToast(code, { what: 'the snippet' })}/></div>
  <CodeBlock language={language} code={code} aria-label={title}/>
</div>;

export const UseIt = ({ project, group, ...props }) => {
  const { data: example } = useQuery(exampleInputQuery(project, group.count > 0 ? group.public_id ?? group.id : undefined));
  return <div className={styles.snippets} {...props}>
    <Snippet title="In a batch" language="yaml" code={batch_snippet(group.name, example ? inputs_like(example) : 'street/*.jpg')}/>
    <Snippet title="In a script" language="python" code={find_snippet(project, group.name)}/>
  </div>;
};

// One of each kind, as save() takes them
export const save_snippet = (project, name = example_set) => [
  'import qaboard',
  '',
  `saved = qaboard.annotations.save("${name}", {`,
  '    "/mnt/data/street/0001.jpg": [',
  '        {"label": "car", "x": 10, "y": 20, "w": 64, "h": 48},',
  '        {"label": "lane", "points": [[0, 90], [40, 60], [80, 90]]},',
  '        {"label": "dead pixel", "x": 412, "y": 96},',
  '    ],',
  '    "/mnt/data/street/horn.wav": [{"label": "horn", "start": 1.5, "end": 2.25}],',
  '    "/mnt/data/street/run.log": [{"label": "error", "first_line": 12, "last_line": 14}],',
  '    # about the whole input',
  '    "/mnt/data/street/0002.jpg": [{"label": "blurry", "region": None}],',
  `}, project="${project}")`,
  'print(saved, saved.refused)',
].join('\n');

export const ImportDialog = ({ project, name, isOpen, onClose }) => {
  const [outlines, setOutlines] = useState(false);
  return <Dialog isOpen={isOpen} onClose={onClose} title="Import labels" icon="import" style={{ width: 720, maxWidth: 'calc(100vw - 32px)' }}>
    <DialogBody>
      <Snippet title="From a COCO file" language="shell" code={import_command(project, name, { outlines })}/>
      <Switch
        role="switch" aria-checked={outlines} checked={outlines} onChange={() => setOutlines(!outlines)} style={{ margin: '8px 0' }}
        label="Import the outlines too, not only the boxes" title="Objects drawn as one polygon. Those in several parts, and masks, keep their box."
      />
      <p className={Classes.TEXT_MUTED}>Run it again when the file changes: the set follows, and keeps what people changed here.</p>
      <Snippet title="From anything else, in Python" language="python" code={save_snippet(project, name)}/>
      <p className={Classes.TEXT_MUTED} style={{ margin: '8px 0 0' }}>Give all the annotations of an input together: those it saved before that aren’t there anymore are deleted.</p>
    </DialogBody>
  </Dialog>;
};
