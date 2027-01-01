// What people must know while they go through a page's tiles, over its bottom, as the place it's about can be far below or above:
// - what they marked in the viewer isn't saved yet (keepTrying.js), once it's closed
// - the next ones of a list that loads as people scroll didn't come. They aren't asked again by themselves: each scroll would
import { Button, Intent } from "@blueprintjs/core";

import { errorMessage } from "../api/http";
import { Callout } from "../components/headings";
import { plural_number } from "../utils/plural";
import { try_now, useUnsavedStore } from "./keepTrying";
import styles from "./page.module.css";

const Notice = ({ button, children, ...props }) => <Callout compact {...props}><div className={styles.notice}><span>{children}</span>{button}</div></Callout>;

const NotSaved = () => {
  const { waiting, why } = useUnsavedStore();
  return waiting > 0 && <Notice intent={Intent.WARNING} icon="warning-sign" role="status" button={<Button size="small" icon="refresh" text="Now" title="Try to save again now" onClick={try_now}/>}>
    {plural_number(waiting, 'change')} not saved yet: {why.replace(/\.$/, '')}. Trying again…
  </Notice>;
};

// `error`: of the next ones, `what`: "annotations". `raised`: over the bar of what's selected. `viewing`: the viewer is open, and says what isn't saved
export const PageNotices = ({ error, what, retry, busy, raised, viewing }) => <div className={styles.notices} data-raised={raised || undefined}>
  {!viewing && <NotSaved/>}
  {!!error && <Notice intent={Intent.DANGER} icon="error" role="alert" button={<Button size="small" icon="refresh" text="Retry" loading={busy} onClick={retry}/>}>
    Could not load the next {what}: {errorMessage(error)}
  </Notice>}
</div>;
