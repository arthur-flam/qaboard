// Where people are going in the viewer. The page shows the other input a bit later (it changes its address first), and people skim: they press
// Page Down three times meanwhile. Each one counts from where the one before goes, and the inputs on the way may never show.
import { useEffect, useRef, useState } from "react";

// `index`: the one shown, among `count`. `item_at(index)`: undefined when it isn't loaded. `onIndexChange(index)`: the page shows it, later
// => {goal: where people will be, here(): the same between two renders, goTo(index)}
export const useGoing = ({ index, count, item_at, onIndexChange }) => {
  const [going, setGoing] = useState(null);
  const latest = useRef(null);
  // what the page was asked for, and doesn't show yet
  const asked = useRef(null);
  const goTo = to => {
    latest.current = to;
    setGoing(to);
  };
  // (there may be fewer than it said)
  const within = to => to === null ? index : Math.min(to, count - 1);
  const goal = within(going), is_loaded = !!item_at(goal);
  // as far as what's loaded: the page loads the others from there. Without any, it may know how to wait for it
  let nearest = goal;
  while (nearest !== index && !item_at(nearest)) nearest += nearest > index ? -1 : 1;
  const opens = nearest === index ? goal : nearest, can_open = !!item_at(opens);
  useEffect(() => {
    // one at a time: a key can be held, and browsers limit how often the address changes
    if (going === null || (asked.current !== null && asked.current !== index)) return;
    asked.current = null;
    // oxlint-disable-next-line react/set-state-in-effect -- they're there
    if (goal === index) return goTo(null);
    // (not loaded: asked again once it is)
    if (can_open) asked.current = opens;
    onIndexChange(opens);
    // oxlint-disable-next-line react/exhaustive-deps -- once for each
  }, [going, goal, index, opens, can_open]);
  useEffect(() => {
    if (going === null || !is_loaded) return undefined;
    // the page stays there: so do people
    const timer = setTimeout(() => {
      asked.current = null;
      goTo(null);
    }, 1000);
    return () => clearTimeout(timer);
  }, [going, index, is_loaded]);
  return { goal, here: () => within(latest.current), goTo };
};
