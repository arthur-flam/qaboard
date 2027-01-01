// The viewer and the browser's history, for the pages that open it at an address of theirs: Inputs, a collection, Annotations.
// - Opening it adds a step: Back closes it. The step says which page it was opened from, and keeps saying it as people go to other inputs.
// - Closing it goes back to that page. Without a step to undo (a link opened the viewer), or when the page changed under it (a filter), the address is replaced.
import { history } from "../routing/router";
import { updateSelected, url_for_selection } from "../routing/selection";
import { resetAfterEachTest } from "../testState";

const address_of = (changes, defaults) => {
  const { pathname, search } = url_for_selection(changes, window.location, defaults);
  return `${pathname}?${search}`;
};

// `address`: the page's keys that say what's opened. `is_open`: the viewer already is, people go to another input
export const open_viewer = (address, { is_open, defaults }) => updateSelected(address, is_open
  ? { replace: true, defaults }
  : { defaults, state: { viewer_from: address_of({}, defaults) } });

// Going back takes a moment: a second Esc meanwhile would leave the page
let stop_waiting = null;
const arrived = () => {
  stop_waiting?.();
  stop_waiting = null;
};
resetAfterEachTest(arrived);
// `closed`: the same keys, empty
export const close_viewer = (closed, { defaults }) => {
  if (stop_waiting) return;
  if (history.location.state?.viewer_from !== address_of(closed, defaults)) {
    updateSelected(closed, { replace: true, defaults, state: null });
    return;
  }
  stop_waiting = history.listen(arrived);
  history.back();
};
