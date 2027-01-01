// The changes of annotations the server doesn't have yet, e.g. it's down or the session expired: they're sent again until it does (keepTrying.js).
// In the viewer, and on the pages it's closed on (PageNotices.jsx)
import { Button, Icon } from "@blueprintjs/core";

import { plural_number } from "../utils/plural";
import { try_now, useUnsavedStore } from "./keepTrying";

// Null without any
export const useUnsavedWords = () => {
  const { waiting, why } = useUnsavedStore();
  return waiting === 0 ? null : `${plural_number(waiting, 'change')} not saved yet: ${why.replace(/\.$/, '')}. Trying again…`;
};
export const SaveNow = props => <Button size="small" icon="refresh" text="Now" title="Try to save again now" onClick={try_now} {...props}/>;

export const UnsavedChanges = () => {
  const words = useUnsavedWords();
  return words && <>
    <span role="status" style={{ color: 'var(--qa-text-warning)' }}><Icon icon="warning-sign" size={12}/> {words}</span>
    <SaveNow variant="minimal"/>
  </>;
};
