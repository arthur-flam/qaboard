// Inputs loaded by pages (useInfiniteQuery), read by index: what InputGrid and the viewer need.
import { useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";


// `total`: how many there are in all, when it's counted apart from the pages (null until known: then, those loaded)
export const usePagedInputs = (options, { total = null } = {}) => {
  const query = useInfiniteQuery(options);
  const pages = query.data?.pages ?? [];
  const items = pages.flatMap(page => page.inputs ?? []);
  const first = pages[0];
  // (a page says when it's the last: what's loaded is then what there is, whatever was counted before or after)
  const known_total = total ?? first?.total ?? 0;
  const count = query.hasNextPage ? Math.max(known_total, items.length) : items.length;
  const item_at = index => items[index];
  // `loadMore(index)`: the grid and the viewer need the inputs up to `index` (without it: the next page). Pages load
  // one after the other until they're there, also when users scroll faster than pages arrive.
  const [wanted, setWanted] = useState(-1);
  const loadMore = index => setWanted(w => Math.max(w, index ?? items.length));
  // (a page that failed would fail again, at once and without end: people say when to retry)
  const { hasNextPage, isFetchingNextPage, isFetching, isFetchNextPageError, fetchNextPage } = query;
  // Inputs annotated in a list of those without annotations stay in it, and aren't in a newer total: it can't say that all are loaded, the next page does
  const is_total_short = known_total > 0 && known_total <= items.length;
  useEffect(() => {
    if ((wanted >= items.length || is_total_short) && hasNextPage && !isFetchingNextPage && !isFetching && !isFetchNextPageError) fetchNextPage();
  }, [wanted, items.length, is_total_short, hasNextPage, isFetchingNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
  // other filters, another list: from its start
  const key = JSON.stringify(options.queryKey);
  const [seen_key, setSeenKey] = useState(key);
  if (seen_key !== key) {
    setSeenKey(key);
    setWanted(-1);
  }
  return {
    items,
    count,
    item_at,
    loadMore,
    first,
    isPending: query.isPending,
    // the list of the previous filters, while the next one loads
    isPlaceholderData: query.isPlaceholderData,
    isFetching: query.isFetching,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: query.hasNextPage,
    fetchNextPage: query.fetchNextPage,
    // those loaded are still there when the next ones fail (NextPageError.jsx)
    error: isFetchNextPageError ? null : query.error,
    next_error: isFetchNextPageError ? query.error : null,
    refetch: query.refetch,
  };
};
