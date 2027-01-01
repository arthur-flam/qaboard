// @ts-check
// Who the work that isn't saved yet belongs to, in this tab: what they marked, ticked, copied. It's never shown to the next person who signs in,
// nor sent as theirs. When a session expires it's still the same person, who signs in again; once they sign out, it's nobody.
import { useEffect } from "react";
import { create } from "zustand";

import { useUser } from "./server";

// '' for nobody
export const usePersonStore = create(() => ({ id: '' }));

/** Their id, '' for nobody
 * @returns {string} */
export const usePerson = () => {
  const user = useUser();
  const last = usePersonStore(state => state.id);
  const signed_in = user.is_logged ? String(user.user_id ?? user.user_name) : '';
  useEffect(() => {
    if (signed_in) usePersonStore.setState({ id: signed_in });
  }, [signed_in]);
  return signed_in || last;
};
