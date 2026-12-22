// The run cards open at the current run (?run=): the link of the run pane to Visualizations, or one people shared
import { useEffect, useState } from "react";

import { useCurrentRunStore } from "../currentRun";
import { is_named } from "../publicIds";

// The cards around it grow as their files load: it's kept in place for a moment, until people scroll
const settle_ms = 4000;
const user_scrolls = ['wheel', 'touchmove', 'keydown', 'mousedown'];

// outputs: the cards, [[id, output]]. => its place among them when the cards show, -1 without one: enough cards are
// rendered to reach it
export const useRunCard = outputs => {
  const [{ index, id }] = useState(() => {
    const { run } = useCurrentRunStore.getState();
    const index = run === null ? -1 : outputs.findIndex(([, output]) => is_named(output, run));
    return { index, id: outputs[index]?.[0] };
  });
  useEffect(() => {
    if (id === undefined) return undefined;
    const card = document.querySelector(`[data-output-id="${id}"]`);
    if (!card?.scrollIntoView) return undefined;
    // under the page's fixed header
    card.style.scrollMarginTop = 'calc(var(--qa-sticky-top, 0px) + 12px)';
    const show = () => card.scrollIntoView({ block: 'start' });
    show();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(show);
    observer.observe(card.parentElement);
    const stop = () => {
      observer.disconnect();
      clearTimeout(timer);
      for (const event of user_scrolls) window.removeEventListener(event, stop);
    };
    const timer = setTimeout(stop, settle_ms);
    for (const event of user_scrolls) window.addEventListener(event, stop, { passive: true });
    return stop;
  }, [id]);
  return index;
};
