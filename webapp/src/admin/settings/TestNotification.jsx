// Admin → Settings → Notifications: sends a saved rule now, with the latest event it matches, and says what happened
import { useState } from "react";
import { Button, Intent, Tooltip } from "@blueprintjs/core";

import { errorMessage } from "../../api/http";
import { toaster } from "../../toaster";
import { sendTestNotification } from "../api";


export const TestNotification = ({ name }) => {
  const [sending, setSending] = useState(false);
  const send = () => {
    setSending(true);
    sendTestNotification(name)
      .then(data => toaster.show({ message: <>Sent <strong>{name}</strong>: <em>{data.label}</em>. Check that it arrived.</>, intent: Intent.SUCCESS, icon: 'tick' }))
      .catch(error => toaster.show({
        message: <><strong>{name}</strong> wasn't sent: <span style={{ overflowWrap: 'anywhere' }}>{errorMessage(error)}</span></>,
        intent: Intent.DANGER, icon: 'error', timeout: 15000,
      }))
      .finally(() => setSending(false));
  };
  return <Tooltip content="Send a test now, with the latest event it matches" hoverOpenDelay={300}>
    <Button size="small" variant="minimal" icon="send-message" aria-label={`Send a test of ${name}`} loading={sending} onClick={send}/>
  </Tooltip>;
};
