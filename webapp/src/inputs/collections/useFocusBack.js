import { useEffect, useState } from "react";
import { Classes } from "@blueprintjs/core";

// What opened a dialog: what has the focus, or for an item of a menu, which closes, the menu's button
const opener_of = () => {
  const focused = document.activeElement;
  if (!focused?.closest?.(`.${Classes.POPOVER}`)) return focused;
  const open = [...document.querySelectorAll(`.${Classes.POPOVER_OPEN}`)].at(-1);
  return open?.matches('button, a') ? open : open?.querySelector('button, a') ?? focused;
};

// For dialogs that are there only while they're open: once they're gone, the focus goes back to what opened them. Blueprint does it
// only for those that stay mounted, else the next Tab starts from the top of the page
export const useFocusBack = () => {
  const [opener] = useState(opener_of);
  useEffect(() => () => {
    if (opener?.isConnected && opener !== document.body) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
  }, [opener]);
};
