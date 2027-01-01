// At the bottom of a collection's page while people edit it: what they remove, and the version it makes. `edits`: useCollectionEditing's
import { Alert, Button, Classes, InputGroup, Intent } from "@blueprintjs/core";

import { history } from "../../routing/router";
import { item_key } from "../gridSelection";
import styles from "./page.module.css";

// `selected`: the inputs, `latest`: the collection's latest version
export const EditBar = ({ edits, selected, latest }) => {
  const { editing, removed } = edits;
  return <div role="region" aria-label="Editing" className={`${styles.edit_bar} ${Classes.DARK}`}>
    {selected.length === 0 && <strong>Editing</strong>}
    <span className={Classes.TEXT_MUTED} role="status">
      {[selected.length > 0 && `${selected.length.toLocaleString('en')} selected`, removed.size > 0 && `${removed.size.toLocaleString('en')} to remove`].filter(Boolean).join(' · ') || 'Select what to remove'}
    </span>
    {selected.length > 0 && !selected.every(i => removed.has(item_key(i))) && <Button intent={Intent.DANGER} icon="remove" text={`Remove ${selected.length}`} onClick={edits.removeSelected}/>}
    {selected.some(i => removed.has(item_key(i))) && <Button icon="undo" text="Keep them" onClick={edits.restoreSelected}/>}
    <Button icon="add" text="Add inputs" onClick={() => history.push(edits.adding)} title={removed.size > 0 ? 'Pick them on the Inputs page: one new version adds them, and removes these' : 'Pick them on the Inputs page: they are added in a new version'}/>
    <InputGroup
      aria-label="Notes for the new version" placeholder="What changed, and why" value={editing.notes} className={styles.edit_notes}
      onChange={event => edits.setNotes(event.target.value)}
    />
    <Button text="Cancel" onClick={edits.cancel}/>
    <Button intent={Intent.PRIMARY} icon="floppy-disk" text={`Save version ${latest + 1}`} loading={edits.saving} disabled={removed.size === 0} onClick={() => edits.save(editing.base_version)} title={removed.size === 0 ? "Remove inputs first, or add some" : undefined}/>
  </div>;
};

// Someone saved a version meanwhile
export const ConflictAlert = ({ edits, latest }) => {
  const { editing, conflict, save, reload } = edits;
  return <Alert
    isOpen={!!conflict}
    icon="warning-sign"
    intent={Intent.WARNING}
    cancelButtonText="Reload"
    confirmButtonText={`Save anyway, as @${(conflict?.latest ?? latest) + 1}`}
    onCancel={reload}
    onConfirm={() => conflict?.latest && save(conflict.latest)}
    canEscapeKeyCancel={false}
  >
    <p><strong>Someone saved {conflict?.latest ? `@${conflict.latest}` : 'a new version'}{conflict?.by ? ` (${conflict.by})` : ''} while you were editing.</strong></p>
    {editing?.from
      ? <p>Save anyway, and your version is made from @{editing.from}'s inputs: it won't have what changed in {conflict?.latest ? `@${conflict.latest}` : 'theirs'}. Or reload, and start over.</p>
      : <p>Save anyway, and your changes go on top of {conflict?.latest ? `@${conflict.latest}` : 'theirs'}: what changed in it stays. Or reload to see it first, and start over.</p>}
  </Alert>;
};
