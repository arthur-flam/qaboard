// Asks before people leave a page with changes that aren't saved: by a link, a shortcut, Back... When they close or reload the tab, the
// browser asks.
//   const { asked, leave, stay, release } = useLeaveGuard(changed, location => is_still_the_page(location));
// `asked`: someone is leaving: show a dialog, that calls leave() or stay(). release(): what follows isn't asked about (it's saved).
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import { history } from "./router";

export const useLeaveGuard = (active, is_fine) => {
  const [asked, setAsked] = useState(null);
  const lift = useRef(null);
  const fine = useEffectEvent(is_fine);
  useEffect(() => {
    if (!active) return;
    let stop_waiting = null;
    const block = () => {
      const unblock = history.block(transition => {
        if (!fine(transition.location)) {
          setAsked(transition);
          return;
        }
        // it goes on, and we block again once it's there: at once, or for Back, when the browser says so
        unblock();
        stop_waiting = history.listen(() => {
          stop_waiting?.();
          block();
        });
        transition.retry();
      });
      lift.current = unblock;
    };
    block();
    return () => {
      stop_waiting?.();
      lift.current?.();
      lift.current = null;
      setAsked(null);
    };
  }, [active]);
  const release = useCallback(() => lift.current?.(), []);
  return {
    asked: asked !== null, release,
    stay: () => setAsked(null),
    leave: () => { release(); asked?.retry(); },
  };
};
