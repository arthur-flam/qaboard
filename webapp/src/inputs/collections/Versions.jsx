// A collection's versions, as a timeline: who saved each, when, why, and what it changed. Any two can be compared, and an old one made the
// latest again: that saves its inputs as a new version, versions never change.
import { useState } from "react";
import { Alert, Button, Classes, Intent, Menu, MenuItem, PopoverNext, TextArea } from "@blueprintjs/core";

import { Link } from "../../routing/router";
import { toaster } from "../../toaster";
import { collection_path, collection_ref, creator_name, is_conflict, members_words } from "../api";
import { version_change } from "../CollectionChanges";
import { full_date, relative } from "../dates";
import { useCollectionActions } from "../hooks";
import styles from "./page.module.css";

export const RestoreAlert = ({ project, collection, version, onClose, onRestored }) => {
  const { save, refresh } = useCollectionActions(project);
  const latest = collection.latest_version;
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const restore = async () => {
    setSaving(true);
    try {
      const saved = await save(collection, { restore: version, base_version: latest, notes: notes.trim() ? `Back to @${version}: ${notes.trim()}` : undefined });
      toaster.show({ message: `Saved ${collection_ref(collection, saved?.latest_version)}, with the inputs of @${version}`, intent: Intent.SUCCESS, icon: 'floppy-disk', timeout: 6000 });
      onRestored();
    } catch (error) {
      if (is_conflict(error)) {
        refresh(collection);
        toaster.show({ message: 'Someone just saved a new version: look at it first.', intent: Intent.WARNING, icon: 'refresh', timeout: 8000 });
      }
    }
    onClose();
  };
  return <Alert isOpen icon="history" intent={Intent.PRIMARY} cancelButtonText="Cancel" confirmButtonText={`Save as @${latest + 1}`} loading={saving} onCancel={onClose} onConfirm={restore} canEscapeKeyCancel canOutsideClickCancel>
    <p><strong>Make @{version} the latest again?</strong></p>
    <p>That saves <strong>@{latest + 1}</strong> with the inputs of @{version}. @{latest} stays in the list, and batches on the latest version run on @{latest + 1} from now on.</p>
    <TextArea autoFocus fill rows={2} aria-label="Why" placeholder="Why (optional)" value={notes} onChange={event => setNotes(event.target.value)}/>
  </Alert>;
};

const timeline_shown = 12;

export const Versions = ({ project, collection, versions, version, can_write, onCompare, onShown }) => {
  const [all, setAll] = useState(false);
  const [restored, setRestored] = useState(null);
  const latest = collection.latest_version;
  const shown = all ? versions : versions.filter((v, i) => i < timeline_shown || v.version === version);
  return <section aria-label="Versions">
    <h2 className={styles.aside_title}>
      Versions
      {versions.length > 1 && <Button size="small" variant="minimal" icon="comparison" text="Compare" onClick={() => version === latest ? onCompare(Math.max(1, latest - 1), latest) : onCompare(version, latest)}/>}
    </h2>
    <ol className={styles.versions}>
      {shown.map(v => {
        const change = version_change(v);
        return <li key={v.version} data-current={v.version === version || undefined}>
          <div className={styles.version_line}>
            <Link to={collection_path(project, collection, v.version === latest ? null : v.version)} aria-current={v.version === version ? 'page' : undefined}>
              <strong>@{v.version}</strong> <span>{members_words(v)}</span>
            </Link>
            {v.version === latest && <span className={Classes.TEXT_MUTED}>latest</span>}
            <span style={{ flex: 1 }}/>
            {versions.length > 1 && <PopoverNext placement="bottom-end" content={<Menu aria-label={`Actions on version ${v.version}`}>
              {v.version > 1 && <MenuItem icon="changes" text="What it changed" onClick={() => onCompare(v.version - 1, v.version)}/>}
              {v.version !== latest && <MenuItem icon="comparison" text={`Compare with the latest, @${latest}`} onClick={() => onCompare(v.version, latest)}/>}
              {v.version !== version && version !== latest && <MenuItem icon="comparison" text={`Compare with @${version}`} onClick={() => onCompare(Math.min(v.version, version), Math.max(v.version, version))}/>}
              {can_write && v.version !== latest && <MenuItem icon="history" text={`Make @${v.version} the latest again…`} onClick={() => setRestored(v.version)}/>}
            </Menu>}>
              <Button size="small" variant="minimal" icon="more" aria-label={`Actions on version ${v.version}`}/>
            </PopoverNext>}
          </div>
          <div className={Classes.TEXT_MUTED} title={full_date(v.created_at)}>
            {relative(v.created_at)}{creator_name(v) && ` by ${creator_name(v)}`}
            {!!change && <> · <button type="button" className={styles.word} aria-label={`${change}: what @${v.version} changed`} title={`What it changed of @${v.version - 1}`} onClick={() => onCompare(v.version - 1, v.version)}>{change}</button></>}
          </div>
          {!!v.notes && <p>{v.notes}</p>}
        </li>;
      })}
    </ol>
    {versions.length > shown.length && <Button size="small" variant="minimal" text={`${versions.length - shown.length} older versions`} onClick={() => setAll(true)}/>}
    {restored !== null && <RestoreAlert project={project} collection={collection} version={restored} onClose={() => setRestored(null)} onRestored={onShown}/>}
  </section>;
};
