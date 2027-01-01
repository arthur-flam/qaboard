// The next ones of a list that loads as people scroll didn't come. Over its bottom, as where they'd be can be far below. It isn't asked again by itself: each scroll would.
import { Button, Intent } from "@blueprintjs/core";

import { errorMessage } from "../api/http";
import { Callout } from "../components/headings";

// `error`: nothing is shown without it. `what`: "annotations". `raised`: over the bar of what's selected
export const NextPageError = ({ error, what, retry, busy, raised }) => error ? <Callout
  compact intent={Intent.DANGER} icon="error" role="alert"
  style={{ position: 'sticky', bottom: raised ? 72 : 16, zIndex: 5, width: 'fit-content', maxWidth: '100%', background: 'var(--qa-surface)', boxShadow: '0 0 0 1px var(--qa-border), 0 4px 16px rgba(17, 20, 24, 0.25)' }}
>
  <span style={{ marginRight: 12 }}>Could not load the next {what}: {errorMessage(error)}</span>
  <Button size="small" icon="refresh" text="Retry" loading={busy} onClick={retry}/>
</Callout> : null;
