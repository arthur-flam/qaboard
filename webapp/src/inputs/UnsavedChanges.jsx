// The changes of annotations the server doesn't have yet, e.g. it's down or the session expired: they're sent again until it does (keepTrying.js).
// Null without any. It's for the viewer, and for the pages it's closed on.
import { Button, Icon } from "@blueprintjs/core";

import { plural_number } from "../utils/plural";
import { try_now, useUnsavedStore } from "./keepTrying";

export const UnsavedChanges = () => {
  const { waiting, why } = useUnsavedStore();
  if (waiting === 0) return null;
  return <>
    <span role="status" style={{ color: 'var(--qa-text-warning)' }}><Icon icon="warning-sign" size={12}/> {plural_number(waiting, 'change')} not saved yet: {why.replace(/\.$/, '')}. Trying again…</span>
    <Button size="small" variant="minimal" icon="refresh" text="Now" title="Try to save again now" onClick={try_now}/>
  </>;
};
