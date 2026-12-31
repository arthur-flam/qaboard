// Its name, that is also its folder, and its description. Code and batch files call it by its name: the dialog says what changes for them
import { useId, useRef, useState } from "react";
import { Button, Classes, Code, Dialog, DialogBody, DialogFooter, FormGroup, InputGroup, Intent, TextArea } from "@blueprintjs/core";

import { errorMessage } from "../../api/http";
import { Callout } from "../../components/headings";
import { is_conflict, name_problem, normalize_name, pretty_name } from "../api";
import { useCollectionActions } from "../hooks";
import { useFocusBack } from "./useFocusBack";

// `focus`: 'description' when people came to say what it's for: what they type must not rename it
export const RenameDialog = ({ project, collection, focus = 'name', onClose }) => {
  useFocusBack();
  const id = useId();
  const { describe } = useCollectionActions(project);
  const [name, setName] = useState(collection.name);
  const [description, setDescription] = useState(collection.description ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const problem = name_problem(name);
  const renamed = normalize_name(name) !== collection.name;
  const changed = renamed || description.trim() !== (collection.description ?? '').trim();
  // Enter in the name goes to the button first, that says it renames, next to what that breaks: the next one does it
  const save_button = useRef(null);
  const onNameKey = event => {
    if (event.key !== 'Enter' || !renamed || problem) return;
    event.preventDefault();
    save_button.current?.focus();
  };
  const save = async event => {
    event.preventDefault();
    if (problem || saving || !changed) return;
    setSaving(true);
    setError(null);
    try {
      await describe(collection, { ...(renamed ? { name: normalize_name(name) } : {}), description: description.trim() });
      onClose();
    } catch (failure) {
      if (is_conflict(failure)) setError(`${pretty_name(name)} exists already: pick another name.`);
      else setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };
  return <Dialog isOpen onClose={onClose} title="Name and description" icon="edit" style={{ width: 520, maxWidth: 'calc(100vw - 32px)' }}>
    <form onSubmit={save}>
      <DialogBody>
        <FormGroup label="Name" labelFor={`${id}-name`} intent={problem ? Intent.DANGER : undefined} helperText={problem ?? <>Before a “/”, its folder: <code>night/hard-cases</code> is in <code>night</code>.</>}>
          <InputGroup id={`${id}-name`} className={Classes.MONOSPACE_TEXT} value={name} onChange={event => setName(event.target.value)} onKeyDown={onNameKey} autoFocus={focus === 'name'} maxLength={250} intent={problem ? Intent.DANGER : undefined}/>
        </FormGroup>
        {renamed && !problem && <Callout intent={Intent.WARNING} icon="code" compact role="status" style={{ marginBottom: 15 }}>
          Batch files and scripts that use <Code>{collection.name}</Code> stop finding it: change the name there too. Links to its page, and past results, still work.
        </Callout>}
        <FormGroup label="Description" labelFor={`${id}-description`} labelInfo="(optional)" helperText="What its inputs have in common, what it's for.">
          <TextArea id={`${id}-description`} fill rows={4} value={description} onChange={event => setDescription(event.target.value)} autoFocus={focus === 'description'} maxLength={20000}/>
        </FormGroup>
        {error && <Callout intent={Intent.DANGER} icon="error">{error}</Callout>}
      </DialogBody>
      <DialogFooter actions={<>
        <Button text="Cancel" onClick={onClose}/>
        <Button ref={save_button} type="submit" intent={renamed && !problem ? Intent.WARNING : Intent.PRIMARY} text={renamed && !problem ? 'Rename' : 'Save'} loading={saving} disabled={!!problem || !changed}/>
      </>}/>
    </form>
  </Dialog>;
};
