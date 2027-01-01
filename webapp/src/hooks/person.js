// @ts-check
// Who the work that isn't saved yet belongs to, in this tab: what they marked, ticked, copied. It's never shown to the next person who signs in,
// nor sent as theirs. When a session expires it's still the same person, who signs in again; once they sign out, it's nobody.
import { useEffect } from "react";
import { create } from "zustand";

import { useUser } from "./server";

// '' for nobody
export const usePersonStore = create(() => ({ id: '' }));

/** Who someone is, by what we know of them: the signed-in user, or an annotation's author. undefined for nobody
 * @param {{ is_logged?: boolean, id?: number | string | null, user_id?: number | string | null, user_name?: string | null } | null | undefined} user */
export const person_id = user => user?.is_logged === false ? undefined : user?.id ?? user?.user_id ?? user?.user_name ?? undefined;

/** Their id, '' for nobody
 * @returns {string} */
export const usePerson = () => {
  const user = useUser();
  const last = usePersonStore(state => state.id);
  const signed_in = user.is_logged ? String(person_id(user)) : '';
  useEffect(() => {
    if (signed_in) usePersonStore.setState({ id: signed_in });
  }, [signed_in]);
  return signed_in || last;
};
