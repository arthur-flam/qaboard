// What people did to a collection and didn't save (draft.js): on the Inputs page, where they pick inputs to add with it, and when they leave
import { Alert, Intent } from "@blueprintjs/core";

import { Link } from "../../routing/router";
import { stringify_query } from "../../routing/selection";
import { useLeaveGuard } from "../../routing/useLeaveGuard";
import { Callout } from "../../components/headings";
import { collection_path, pretty_name } from "../api";
import { draft_version, edits_version, removed_words, setDraft, useDraft } from "./draft";

// `guard`: useLeaveGuard's
export const LeaveAlert = ({ guard, collection, draft }) => <Alert
  isOpen={guard.asked} icon="warning-sign" intent={Intent.DANGER} cancelButtonText="Stay" confirmButtonText="Leave without saving"
  onCancel={guard.stay} onConfirm={() => { guard.leave(); setDraft(collection, null); }} canEscapeKeyCancel
>
  {draft && <p><strong>You removed {removed_words(draft)} from {pretty_name(collection.name)}, and didn't save the new version.</strong></p>}
  <p>If you leave now, {draft?.removed.size === 1 ? 'it stays' : 'they stay'} in the collection.</p>
</Alert>;

// ?add_to=<collection>, at the top of the Inputs page
export const AddingTo = ({ project, collection }) => {
  const draft = useDraft(collection);
  const back = collection && collection_path(project, collection);
  const guard = useLeaveGuard(draft?.removed.size > 0, location => (location.pathname === back && edits_version(draft, new URLSearchParams(location.search).get('version')))
    || (location.pathname === window.location.pathname && new URLSearchParams(location.search).has('add_to')));
  const name = collection && pretty_name(collection.name);
  return <Callout intent={Intent.PRIMARY} icon="add-to-folder" title={name ? `Adding inputs to ${name}` : 'Adding inputs to a collection'}>
    Select inputs, then <strong>Add to {name ?? 'the collection'}</strong>: it saves a new version{draft?.removed.size > 0 && <>, also without <strong>the {removed_words(draft)} you removed</strong></>}{draft?.from && `, from @${draft.from}'s inputs`}.{' '}
    {back && <Link to={`${back}${stringify_query({ version: draft_version(draft) }).replace(/^(?=.)/, '?')}`}>Back to the collection</Link>}
    {collection && <LeaveAlert guard={guard} collection={collection} draft={draft}/>}
  </Callout>;
};
