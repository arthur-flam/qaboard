// What a page says of sets of annotations, that the viewer opened from it says too (useSets.js): their colors, and the one it's about
import { createContext, use, useState } from "react";

import { distinct_colors, set_color } from "../viewers/images/regionProviders";

const Colors = createContext(null);
// Around the viewer, on a page that one set filters: `value` is how the address names it (names_set), '' for none
export const AskedSet = createContext('');

// The colors of the sets that the page shows, no two the same while there are enough of them (distinct_colors). A set keeps its color while
// people are on the page, also when the filters leave others out. `sets`: all those it may show
export const SetColors = ({ sets, children }) => {
  const [colors, setColors] = useState(() => distinct_colors(sets));
  const is_new = set => !colors.has(set.id) || (!!set.color && set_color(set) === set.color && colors.get(set.id) !== set.color);
  if (sets.some(is_new)) setColors(distinct_colors(sets, new Map([...colors].filter(([id]) => !sets.some(set => set.id === id && is_new(set))))));
  return <Colors value={colors}>{children}</Colors>;
};
export const useSetColor = () => {
  const colors = use(Colors);
  return set => colors?.get(set?.id) ?? set_color(set);
};
// A Map by id, or null where no page gives them
export const usePageColors = () => use(Colors);

export const useAskedSet = () => use(AskedSet);
