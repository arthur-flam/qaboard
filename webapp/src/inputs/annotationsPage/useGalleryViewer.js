// The annotation opened over the gallery: ?annotation=. The list has it, else it's asked for alone. Going on to the next one loads it when it isn't there yet
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useLoadAround } from "../usePaged";
import { close_viewer, open_viewer } from "../viewerHistory";
import { annotationQuery, browse_key, defaults, names_set, ref_of } from "./browse";
import { draw_into } from "./useSetActions";

// `items`: as useLatest has them, `write(changes, options)`: changes the address. `set`: the one the page is about: people who can edit it annotate in it
export const useGalleryViewer = ({ project, query, list_key, paged, items, set, write }) => {
  const queryClient = useQueryClient();
  const { count, isFetching, next_error, retryNext } = paged;
  // where people go while it isn't loaded yet
  const [going, setGoing] = useState(null);
  const [seen_key, setSeenKey] = useState(list_key);
  if (seen_key !== list_key) {
    setSeenKey(list_key);
    setGoing(null);
  }
  const opened = query.annotation ?? '';
  const open_index = !opened ? -1 : items.findIndex(a => a && names_set(opened, a));
  const index = going ?? open_index;
  useLoadAround(paged, index);
  const alone = useQuery({ ...annotationQuery(project, opened), enabled: !!opened && going === null && open_index < 0 && !paged.isPending });
  const open = at => {
    const annotation = items[at];
    if (annotation) return open_viewer({ annotation: ref_of(annotation) }, { is_open: !!opened, defaults });
    if (next_error) retryNext();
    setGoing(at);
  };
  const arrived = going !== null && items[going] ? ref_of(items[going]) : null;
  if (going !== null && (open_index === going || (next_error && !isFetching))) setGoing(null);
  useEffect(() => {
    if (arrived) write({ annotation: arrived }, { replace: true });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once it's there
  }, [arrived]);
  const is_open = !!opened;
  // annotated in the viewer: the counts follow, and the list when people ask for it again
  useEffect(() => is_open ? () => { queryClient.invalidateQueries({ queryKey: [...browse_key(project), 'summary'] }); } : undefined, [is_open, project, queryClient]);
  // what people mark goes in the set they were looking at, not in the one they used last
  const drawn_into = set?.can_edit && !set.archived ? set : null;
  useEffect(() => {
    if (is_open && drawn_into) draw_into(project, drawn_into);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- when it opens: they can choose another one in it
  }, [is_open, drawn_into?.id]);

  const alone_one = alone.data?.annotations[0];
  const list = index >= 0 ? { count, index, item_at: at => items[at]?.input, onIndexChange: open, linked: items[index] && ref_of(items[index]) }
    : alone_one ? { count: 1, index: 0, item_at: () => alone_one.input, onIndexChange: () => {}, linked: ref_of(alone_one) }
    : null;
  return {
    is_open, open,
    viewed: index >= 0 ? index : null,
    // a link to one that isn't there anymore
    is_gone: is_open && alone.data?.annotations.length === 0,
    close: () => { setGoing(null); close_viewer({ annotation: '' }, { defaults }); },
    // InputViewer's. Selected in it: it's where people are now, if the list has it
    viewer: list && { ...list, onLink: value => value && going === null && items.some(a => a && names_set(value, a)) ? write({ annotation: value }, { replace: true }) : false },
  };
};
