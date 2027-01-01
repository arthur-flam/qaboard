// The viewer over a page that lists inputs (Inputs, a collection), opened by the page's address (address.js). It goes through the page's list, or through
// the inputs that were selected when people ask for those
import { useEffect, useState } from "react";

import { input_address, no_input } from "./address";
import { InputViewer } from "./LazyViewer";
import { SamePathDialog, useOpenedInput } from "./opened";
import { AskedSet } from "./pageSets";
import { useLoadAround } from "./usePaged";
import { close_viewer, open_viewer } from "./viewerHistory";

// `paged`: usePagedInputs'. `write(changes, options)`: changes the address, whose other keys are `defaults`
export const useListViewer = ({ project, query, paged, write, defaults }) => {
  const [among, setAmong] = useState(null);
  const opened = useOpenedInput({ project, query, items: among ?? paged.items, write });
  const { is_open, index, input } = opened;
  // closed, also with Back
  useEffect(() => is_open ? () => setAmong(null) : undefined, [is_open]);
  useLoadAround(paged, among ? -1 : index);
  const open = other => { if (other) open_viewer({ ...input_address(other), annotation: '' }, { is_open, defaults }); };
  return {
    ...opened,
    // in the page's list
    viewed: !among && index >= 0 ? index : null,
    openAt: at => open(paged.item_at(at)),
    openAmong: inputs => { setAmong(inputs); open(inputs[0]); },
    forgetAmong: () => setAmong(null),
    close: () => close_viewer(no_input, { defaults }),
    write,
    // what it goes through: the one opened alone when it's in none of the pages loaded, or in another version
    list: index < 0 ? { count: 1, index: 0, item_at: () => input, onIndexChange: () => {} }
      : among ? { count: among.length, index, item_at: at => among[at], onIndexChange: at => open(among[at]), is_selection: true }
      : { count: paged.count, index, item_at: paged.item_at, onIndexChange: at => open(paged.item_at(at)) },
  };
};

// `viewer`: useListViewer's. `loading`: the page doesn't know yet which input it is. `set`: the one of annotations that filters the page, if any. The rest is InputViewer's
export const ListViewer = ({ project, query, viewer, loading, set, ...props }) => {
  const { input, choices, missing, is_open, write, close, list: { is_selection, ...list } } = viewer;
  if (!is_open || missing) return null;
  if (choices) return <SamePathDialog
    choices={choices} onClose={close}
    onPick={one => write({ ...input_address(one, choices.filter(other => other.id !== one.id)), region: query.region ?? '' }, { replace: true })}
  />;
  if (!input && !loading) return null;
  return <AskedSet value={set}><InputViewer
    project={project} {...list} {...props} onClose={close} context={is_selection ? 'Selected' : props.context}
    // the annotation selected in it is in the page's address
    linked={query.annotation} onLink={annotation => write({ annotation }, { replace: true })}
  /></AskedSet>;
};
