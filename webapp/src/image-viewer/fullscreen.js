// What takes the whole screen: the viewer, or what's around it that's marked with data-fullscreen-holder. Browsers leave full screen when its
// element goes away: a page that shows one image after the other, each in a new viewer, puts them in such an element, that stays.
import { useSyncExternalStore } from 'react';

const HOLDER = 'data-fullscreen-holder';
export const fullscreenTarget = element => element?.closest(`[${HOLDER}]`) ?? element ?? null;

const subscribe = onChange => {
  document.addEventListener('fullscreenchange', onChange);
  return () => document.removeEventListener('fullscreenchange', onChange);
};

// Whether the viewer (`root`, a ref) is in full screen. Before it's there: a holder in full screen is about to have it
export const useFullscreen = root => useSyncExternalStore(subscribe, () => {
  const shown = document.fullscreenElement;
  return !!shown && (root.current ? shown === fullscreenTarget(root.current) : shown.hasAttribute(HOLDER));
}, () => false);

export const toggleFullscreen = (root, onError) => {
  const target = fullscreenTarget(root);
  if (target && document.fullscreenElement === target) document.exitFullscreen?.();
  else target?.requestFullscreen?.()?.catch(onError);
};
