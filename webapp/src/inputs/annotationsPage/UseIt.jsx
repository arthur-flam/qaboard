// How to use a set: in a batch, in a script. And how to import labels in one
import { useState } from "react";
import { Button, Classes, Dialog, DialogBody, Switch } from "@blueprintjs/core";
import { useQuery } from "@tanstack/react-query";

import { CodeBlock } from "../../components/CodeBlock";
import { shellQuote } from "../../components/logs/reproduce";
import { copyWithToast } from "../../utils/clipboard";
import { useProjectData } from "../../hooks/projects";
import { ref } from "../../publicIds";
import { batch_name, exampleInputQuery, inputs_like, is_default_database } from "../api";
import styles from "./page.module.css";

const example_set = 'labels/road-users';
export const import_command = (project, name = example_set, { outlines = false } = {}) =>
  `qa annotations import ${shellQuote(name)} labels.json --images /mnt/data/street${outlines ? ' --outlines' : ''} --project ${shellQuote(project)}`;

// a day that's over, in UTC, as the server reads it
const yesterday = () => new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);

// a text in YAML, in quotes when it could be read as something else
const in_yaml = text => /^[A-Za-z/][\w./@ -]*$/.test(text) && !/\s$|^(true|false|yes|no|on|off|null|y|n)$/i.test(text) ? text : JSON.stringify(text);

const batch_snippet = ({ name, labels, inputs, database }) => [
  `${batch_name(name)}:`,
  ...(database ? [`  database: ${in_yaml(database)}`] : []),
  `  inputs: [${inputs}]`,
  '  annotations:',
  `    # to keep those of a day: ${name}@${yesterday()}`,
  `    sets: ${in_yaml(name)}`,
  ...(labels.length > 0 ? [`    labels: [${labels.map(in_yaml).join(', ')}]`] : []),
  '  # for a run per annotation, instead of a run per input:',
  '  # one_run_per: annotation',
].join('\n');

const find_snippet = (project, name, labels) => [
  'import qaboard',
  '',
  'found = qaboard.annotations.find(',
  `    "${name}",`,
  ...(labels.length > 0 ? [`    labels=[${labels.map(label => JSON.stringify(label)).join(', ')}],`] : []),
  `    project="${project}",`,
  '    whole_inputs=True,  # also the labels of whole files: their region is None',
  ')',
  'for item in found:',
  '    print(item.absolute_path, item.annotation["labels"], item.region)',
].join('\n');

const Snippet = ({ title, code, language }) => <div className={styles.snippet}>
  <div className={styles.snippet_title}><h3>{title}</h3><Button size="small" variant="minimal" icon="duplicate" aria-label={`Copy: ${title.toLowerCase()}`} title="Copy" onClick={() => copyWithToast(code, { what: 'the snippet' })}/></div>
  <CodeBlock language={language} code={code} aria-label={title}/>
</div>;

// `labels`: those filtered by. `more`: other filters are on, that batches and find() don't have
export const UseIt = ({ project, group, labels = [], more = false, ...props }) => {
  const { data: example } = useQuery(exampleInputQuery(project, group.count > 0 ? ref(group) : undefined, group.count > 0 ? labels[0] : undefined));
  const { has_config, data } = useProjectData(project);
  const database = example && has_config && !is_default_database(data.qatools_config, example.database) ? example.database : null;
  return <div className={styles.snippets} {...props}>
    <Snippet title="In a batch" language="yaml" code={batch_snippet({ name: group.name, labels, inputs: example ? inputs_like(example.path) : 'street/*.jpg', database })}/>
    <Snippet title="In a script" language="python" code={find_snippet(project, group.name, labels)}/>
    {more && <p className={Classes.TEXT_MUTED}>They use the set{labels.length > 0 && ' and the labels'}, not the other filters.</p>}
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
