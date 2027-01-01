// What differs between any two versions of a collection: ?compare=2..4. What people ask is "what changed since the version we released with?"
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Classes, Dialog, DialogBody, DialogFooter, HTMLSelect } from "@blueprintjs/core";

import { Link } from "../../routing/router";
import { QueryError } from "../../components/states";
import { ref } from "../../publicIds";
import { compareVersionsQuery, input_name, members_words } from "../api";
import { input_link } from "../address";
import { relative } from "../dates";
import { region_name } from "../InputGrid";
import { MemberPicture } from "./MemberPicture";
import { RestoreAlert } from "./Versions";
import { useFocusBack } from "./useFocusBack";
import styles from "./page.module.css";

// "2..4" => [2, 4], in the order people read a diff. null when it isn't about two of the versions
export const parse_compare = (text, latest) => {
  const match = /^(\d+)\.\.(\d+)$/.exec(typeof text === 'string' ? text : '');
  const versions = match ? [Number(match[1]), Number(match[2])] : [];
  return versions.length === 2 && versions.every(v => v >= 1 && v <= latest) ? versions : null;
};

const groups = [
  { key: 'added', title: 'Added', sign: '+' },
  { key: 'removed', title: 'Removed', sign: '−' },
  { key: 'moved', title: 'Moved', sign: '', hint: 'The same annotation, elsewhere in its input' },
  { key: 'changed', title: 'Other labels or description', sign: '' },
];

const said_of = (key, { input, was }) => {
  if (!input.region) return null;
  const now = region_name(input.region);
  const before = was && region_name(was.region ?? was);
  return key === 'changed' && before && before !== now ? `${before} → ${now}` : now;
};

// `onShown`: once an older version was made the latest again
export const CompareDialog = ({ project, collection, versions, compared: [from, to], can_write, onChange, onClose, onShown }) => {
  useFocusBack();
  const { data, error, isPending, isPlaceholderData, refetch } = useQuery({ ...compareVersionsQuery(ref(collection), from, to, project), placeholderData: previous => previous });
  const choices = versions.map(v => ({ value: v.version, label: `@${v.version}${v.version === collection.latest_version ? ', the latest' : ''} · ${relative(v.created_at)}` }));
  const [restored, setRestored] = useState(null);
  // the one people compare the latest with
  const older = [from, to].find(v => v !== collection.latest_version);
  const total = data ? Object.values(data.counts).reduce((sum, n) => sum + n, 0) : 0;
  return <Dialog isOpen onClose={onClose} icon="comparison" title={`What changed from @${from} to @${to}`} style={{ width: 860, maxWidth: 'calc(100vw - 32px)' }}>
    <DialogBody>
      <div className={styles.compared}>
        <HTMLSelect aria-label="From version" value={from} options={choices} onChange={event => onChange([Number(event.target.value), to])}/>
        <Button variant="minimal" icon="swap-horizontal" aria-label="Swap them" title="Swap them" onClick={() => onChange([to, from])}/>
        <HTMLSelect aria-label="To version" value={to} options={choices} onChange={event => onChange([from, Number(event.target.value)])}/>
      </div>
      {error ? <QueryError error={error} refetch={refetch} what="what changed" compact/>
        : isPending ? <p className={Classes.SKELETON}>Comparing the two versions</p>
        : total === 0 ? <p className={Classes.TEXT_MUTED}>{from === to ? 'The same version: pick another one to compare it with.' : `@${from} and @${to} have the same inputs.`}</p>
        : <div className={isPlaceholderData ? styles.busy : undefined}>
            {groups.filter(({ key }) => data.counts[key] > 0).map(({ key, title, sign, hint }) => <section key={key} className={styles.difference} aria-label={title}>
              <h3 title={hint}><span className={styles[key]}>{sign}{data.counts[key].toLocaleString('en')}</span> {title}</h3>
              <ul>
                {data[key].map(({ input, was }) => <li key={input.member_key ?? input.id}>
                  <Link to={input_link(project, input)} title={input.full_path ?? input.path}>
                    <span className={styles.difference_picture}><MemberPicture project={project} input={input} about_folder={false} pixels={150}/></span>
                    <span className={styles.line}>{input_name(input)}</span>
                    {input.region && <span className={`${styles.line} ${Classes.TEXT_MUTED}`}>{said_of(key, { input, was })}</span>}
                  </Link>
                </li>)}
              </ul>
              {data.counts[key] > data[key].length && <p className={Classes.TEXT_MUTED}>and {(data.counts[key] - data[key].length).toLocaleString('en')} more</p>}
            </section>)}
            <p className={`${Classes.TEXT_MUTED} ${styles.kept}`}>{members_words(versions.find(v => v.version === from))} in @{from}, {members_words(versions.find(v => v.version === to))} in @{to}.</p>
          </div>}
    </DialogBody>
    {/* (not when they have the same inputs: nothing would change) */}
    {can_write && older !== undefined && (isPending || total > 0) && <DialogFooter actions={<Button text="Close" onClick={onClose}/>}>
      <Button icon="history" text={`Make @${older} the latest again…`} onClick={() => setRestored(older)}/>
    </DialogFooter>}
    {restored !== null && <RestoreAlert project={project} collection={collection} version={restored} onClose={() => setRestored(null)} onRestored={onShown}/>}
  </Dialog>;
};
