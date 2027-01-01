// Inputs, or their annotations, loaded by pages (useInfiniteQuery), read by index: what their grids and the viewer need.
import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";


// `rows`: what a page calls them. `total`: how many there are in all, when it's counted apart from the pages (null until known: then, those loaded)
export const usePaged = (options, { rows, total = null }) => {
  const query = useInfiniteQuery(options);
  const pages = query.data?.pages;
  const items = useMemo(() => (pages ?? []).flatMap(page => page[rows] ?? []), [pages, rows]);
  const first = pages?.[0];
  // A page says when it's the last: what's loaded is then what there is, whatever was counted. Until then there is at least one more, also when the
  // total says no: inputs annotated in a list of those without annotations stay in it, and annotations made since the first page aren't in its total
  const known_total = total ?? first?.total ?? 0;
  const count = query.hasNextPage ? Math.max(known_total, items.length + 1) : items.length;
  const item_at = index => items[index];
  // `loadMore(index)`: the grid and the viewer need the inputs up to `index` (without it: the next page). Pages load
  // one after the other until they're there, also when users scroll faster than pages arrive.
  const [wanted, setWanted] = useState(-1);
  const loadMore = index => setWanted(w => Math.max(w, index ?? items.length));
  // (a page that failed would fail again, at once and without end: people say when to retry)
  const { hasNextPage, isFetchingNextPage, isFetching, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (wanted >= items.length && hasNextPage && !isFetchingNextPage && !isFetching && !isFetchNextPageError) fetchNextPage();
  }, [wanted, items.length, hasNextPage, isFetchingNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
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
    pages: pages ?? [],
    first,
    isPending: query.isPending,
    // the list of the previous filters, while the next one loads
    isPlaceholderData: query.isPlaceholderData,
    isFetching: query.isFetching,
    dataUpdatedAt: query.dataUpdatedAt,
    isFetchingNextPage: query.isFetchingNextPage,
    hasNextPage: query.hasNextPage,
    fetchNextPage: query.fetchNextPage,
    // those loaded are still there when the next ones fail (NextPageError.jsx)
    error: isFetchNextPageError ? null : query.error,
    next_error: isFetchNextPageError ? query.error : null,
    refetch: query.refetch,
  };
};
export const usePagedInputs = (options, { total } = {}) => usePaged(options, { rows: 'inputs', total });
