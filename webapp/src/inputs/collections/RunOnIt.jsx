// "How to run on it": what to write for a batch, a script or the shell to use the collection. ?tab=yaml|python|shell opens it
import { useState } from "react";
import { Button, Classes, Dialog, DialogBody, SegmentedControl, Tab, Tabs, Tooltip } from "@blueprintjs/core";

import { CodeBlock } from "../../components/CodeBlock";
import { TabPanels } from "../../components/TabPanels";
import { shellQuote } from "../../components/logs/reproduce";
import { copyWithToast } from "../../utils/clipboard";
import { useSiteConfig } from "../../hooks/server";
import { batch_name, collection_ref, export_yaml_url, python_snippet, region_snippet, yaml_snippet } from "../api";
import { useFocusBack } from "./useFocusBack";
import styles from "./page.module.css";

const tabs = [
  { id: 'yaml', icon: 'play', title: 'In a batch' },
  { id: 'python', icon: 'code', title: 'In Python' },
  { id: 'shell', icon: 'console', title: 'In the shell' },
];
export const run_tabs = tabs.map(tab => tab.id);

const Code = ({ code, language, what, label }) => <div className={styles.code}>
  <CodeBlock language={language} code={code} aria-label={label}/>
  <Tooltip content={`Copy ${what}`}><Button icon="duplicate" aria-label={`Copy ${what}`} onClick={() => copyWithToast(code, { what })}/></Tooltip>
</div>;

// `types`: of the version's regions, `whole`: it has whole inputs too. null while they're counted
export const RunOnIt = ({ project, collection, version, types, whole, tab, onTab, onClose }) => {
  useFocusBack();
  const { docs_root = '/' } = useSiteConfig() ?? {};
  // code that must give the same numbers next month names the version; on an old version, people look at that one
  const [which, setWhich] = useState('pinned');
  const name = which === 'pinned' ? collection_ref(collection, version) : collection_ref(collection);
  const batch = batch_name(collection.name);
  const regions = types?.length > 0;
  return <Dialog isOpen onClose={onClose} icon="code" title={`How to run on ${collection_ref(collection)}`} style={{ width: 760, maxWidth: 'calc(100vw - 32px)' }}>
    <DialogBody>
      <div className={styles.run}>
        <Tabs id="run-on-it" selectedTabId={tab} onChange={onTab}>
          {tabs.map(({ id, icon, title }) => <Tab disabled={false} key={id} id={id} icon={icon} title={title}/>)}
        </Tabs>
        <div>
          <SegmentedControl
            size="small" value={which} onValueChange={setWhich} aria-label="Version used"
            options={[{ value: 'pinned', label: `Always @${version}` }, { value: 'latest', label: 'The latest version' }]}
          />
          <p className={`${styles.hint} ${Classes.TEXT_MUTED}`}>{which === 'pinned'
            ? 'The same inputs each time: results stay comparable. Change the number when you want the new ones.'
            : 'The latest when it runs. The runs say which version it was.'}</p>
        </div>
        <TabPanels parentId="run-on-it" tabs={tabs} selected={tab} className={styles.run_panel}>
          {tab === 'yaml' && <>
            <p><strong>1.</strong> Add it to a batch file, one that <code>qaboard.yaml</code> lists in <code>inputs.batches</code>:</p>
            <Code code={yaml_snippet(name, collection.name)} language="yaml" what="the YAML" label="qa/batches.yaml"/>
            <p><strong>2.</strong> Run it:</p>
            <Code code={`qa --label ${shellQuote(batch)} batch ${shellQuote(batch)}`} language="shell" what="the command" label="Shell"/>
            <p className={Classes.TEXT_MUTED}>Or commit the file, then pick <code>{batch}</code> in <strong>Run tests</strong> on the commit's page. Without a batch file of your own: <a href={export_yaml_url(collection, version)} download>download this one</a>.</p>
            {regions && <>
              <p><strong>3.</strong> Each region is a run, that gets the whole input and the region it's about. Read it in <code>run()</code>, else the results are the whole input's:</p>
              <Code code={region_snippet(types.map(({ type }) => type))} language="python" what="the region's lines" label="qa/main.py"/>
            </>}
          </>}
          {tab === 'python' && <>
            <p>{regions ? 'A run for each input or region' : 'A run for each input'}, from a script or a notebook, signed in with <code>qa auth login</code>. They show in QA-Board while they run:</p>
            <Code code={python_snippet(name, { types: (types ?? []).map(({ type }) => type), whole, project, experiment: batch })} language="python" what="the Python code" label="Python"/>
          </>}
          {tab === 'shell' && <>
            <p>Its inputs, one per line{regions ? ', with their regions' : ''}:</p>
            <Code code={`qa collections show ${shellQuote(name)}`} language="shell" what="the command" label="Shell"/>
          </>}
        </TabPanels>
        <p className={styles.hint}><a href={`${docs_root}docs/user-guide/inputs-and-collections`} target="_blank" rel="noopener noreferrer">More in the docs</a></p>
      </div>
    </DialogBody>
  </Dialog>;
};
