import { useEffect, useState } from "react";

// For dialogs that are there only while they're open: once they're gone, the focus goes back to what opened them. Blueprint does it
// only for those that stay mounted, else the next Tab starts from the top of the page
export const useFocusBack = () => {
  const [opener] = useState(() => document.activeElement);
  useEffect(() => () => {
    if (opener?.isConnected && opener !== document.body) requestAnimationFrame(() => opener.focus({ preventScroll: true }));
  }, [opener]);
};
