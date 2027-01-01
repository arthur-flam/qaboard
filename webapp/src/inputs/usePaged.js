// Inputs, or their annotations, loaded by pages (useInfiniteQuery), read by index: what their grids and the viewer need.
// Pages load from the start of the list, one after the other. When people scroll far from those loaded, others load from where they are: the list is then in two parts
// with a hole between them, that closes as they scroll there (pagesOfChanging.js: none is skipped when the list changes meanwhile).
import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";

const rows_of = (pages, rows) => (pages ?? []).flatMap(page => page[rows] ?? []);

// The two parts as one list, `undefined` where nothing is loaded: {items, hole: [from, to] or null}. `start`: where the second one is
export const join_parts = (head, part, start, key_of) => {
  const known = new Set(head.map(key_of));
  const others = part.filter(row => !known.has(key_of(row)));
  // one has rows of the other: they touch
  const touch = others.length < part.length;
  const at = touch ? head.length : Math.max(head.length, start);
  return { items: [...head, ...Array(at - head.length).fill(undefined), ...others], hole: touch || others.length === 0 ? null : [head.length, at] };
};

// What to load so that `first` to `last` are there: 'head' or 'next' (after each part), 'previous' (before the second one), {from}: somewhere else, or null.
// `has_part`: whether there are two
export const what_to_load = ({ first, last, items, hole, has_part, page_size }) => {
  let missing = first;
  while (missing <= last && items[missing] !== undefined) missing++;
  if (missing > last) return null;
  const near = 2 * page_size;
  if (hole && missing < hole[1]) {
    if (missing < hole[0] + near) return 'head';
    if (missing >= hole[1] - near) return 'previous';
  } else if (missing < items.length + near) return has_part ? 'next' : 'head';
  // with a few before it. Rounded, to find what's been loaded already when they come back
  const step = page_size / 2;
  return { from: Math.floor(Math.max(0, missing - step / 2) / step) * step };
};

// people are still scrolling
const scrolling_ms = 120;

// `rows`: what a page calls them. `total`: how many there are in all, when it's counted apart from the pages (null until known: then, those loaded)
export const usePaged = (options, { rows, total = null }) => {
  const queryClient = useQueryClient();
  const head = useInfiniteQuery(options);
  const key = JSON.stringify(options.queryKey);
  // where the second part was asked from
  const [from, setFrom] = useState(null);
  // `through`: all those up to it, `range`: [first, last]
  const [wanted, setWanted] = useState({ through: -1, range: null });
  // other filters, another list: from its start
  const [seen_key, setSeenKey] = useState(key);
  if (seen_key !== key) {
    setSeenKey(key);
    setFrom(null);
    setWanted({ through: -1, range: null });
  }
  const part_key = [...options.queryKey, { from }];
  const part = useInfiniteQuery({ ...options, queryKey: part_key, initialPageParam: { from }, enabled: from !== null && seen_key === key, placeholderData: undefined });
  const pages = head.data?.pages, part_pages = part.data?.pages;
  const first = pages?.[0];
  // (the whole list is there: what was loaded further isn't in it anymore)
  const has_part = from !== null && !!part_pages && head.hasNextPage;
  const key_of = options.meta?.key_of;
  const { items, hole } = useMemo(() => {
    const loaded = rows_of(pages, rows);
    if (!has_part) return { items: loaded, hole: null };
    const at = Math.max(0, part_pages.findIndex(page => page.is_from));
    return join_parts(loaded, rows_of(part_pages, rows), part_pages[at].start - rows_of(part_pages.slice(0, at), rows).length, key_of);
  }, [pages, part_pages, has_part, rows, key_of]);
  const end = has_part && items.length > rows_of(pages, rows).length ? part : head;
  // A page says when it's the last: what's loaded is then what there is, whatever was counted. Until then there is at least one more, also when the
  // total says no: inputs annotated in a list of those without annotations stay in it, and annotations made since the first page aren't in its total
  const known_total = total ?? first?.total ?? 0;
  const count = end.hasNextPage ? Math.max(known_total, items.length + 1) : items.length;
  const item_at = index => items[index];
  // The grid and the viewer need those from `first` to `last`. Without `first`: all those up to `last` (without it: the next page). They load until they're
  // there, also when users scroll faster than pages arrive.
  const loadMore = (last, first) => setWanted(before => {
    if (first !== undefined) return before.range?.[0] === first && before.range[1] === last ? before : { ...before, range: [first, last] };
    const through = last ?? items.length;
    return through > before.through ? { ...before, through } : before;
  });

  const page_size = options.meta?.page_size;
  const around = wanted.range && page_size ? what_to_load({ first: wanted.range[0], last: Math.min(wanted.range[1], count - 1), items, hole, has_part: end === part, page_size }) : null;
  const through = wanted.through < (hole ? hole[0] : items.length) ? null : hole || end === head ? 'head' : 'next';
  const needs = where => around === where || through === where;
  // (a page that failed would fail again, at once and without end: people say when to retry)
  const head_more = needs('head') && head.hasNextPage && !head.isFetching && !head.isFetchNextPageError;
  const next_more = needs('next') && part.hasNextPage && !part.isFetching && !part.isFetchNextPageError;
  const previous_more = needs('previous') && part.hasPreviousPage && !part.isFetching && !part.isFetchPreviousPageError;
  const { fetchNextPage } = head, { fetchNextPage: fetchNext, fetchPreviousPage: fetchPrevious } = part;
  useEffect(() => { if (head_more) fetchNextPage(); }, [head_more, pages, fetchNextPage]);
  useEffect(() => { if (next_more) fetchNext(); }, [next_more, part_pages, fetchNext]);
  useEffect(() => { if (previous_more) fetchPrevious(); }, [previous_more, part_pages, fetchPrevious]);
  const elsewhere = around?.from;
  useEffect(() => {
    if (elsewhere === undefined) return undefined;
    const timer = setTimeout(() => setFrom(elsewhere), scrolling_ms);
    return () => clearTimeout(timer);
  }, [elsewhere]);

  const head_failed = head.isFetchNextPageError, part_failed = from !== null && part.isError && (!!around || through === 'next');
  return {
    // by their index, `undefined` for those that aren't loaded between two that are
    items,
    loaded: hole ? items.filter(Boolean) : items,
    count,
    item_at,
    // from the server, by their index, loaded or not
    fetchRows: options.meta?.rows_between,
    loadMore,
    pages: has_part ? [...pages, ...part_pages] : pages ?? [],
    first,
    isPending: head.isPending,
    // the list of the previous filters, while the next one loads
    isPlaceholderData: head.isPlaceholderData,
    isFetching: head.isFetching || part.isFetching,
    dataUpdatedAt: Math.max(head.dataUpdatedAt, has_part ? part.dataUpdatedAt : 0),
    hasNextPage: end.hasNextPage || !!hole,
    // those loaded are still there when the next ones fail (PageNotices.jsx)
    error: head_failed ? null : head.error,
    next_error: head_failed ? head.error : part_failed ? part.error : null,
    retryNext: () => {
      if (head_failed) head.fetchNextPage();
      if (part_failed) (part.isFetchPreviousPageError ? part.fetchPreviousPage : part_pages ? part.fetchNextPage : part.refetch)();
    },
    // from its start, and where people are
    refetch: () => {
      setFrom(null);
      queryClient.removeQueries({ queryKey: part_key, exact: true });
      return head.refetch();
    },
  };
};
export const usePagedInputs = (options, { total } = {}) => usePaged(options, { rows: 'inputs', total });

// Those around the one opened in the viewer, for who goes on to the next, or back
const next_to_it = 6;
export const useLoadAround = ({ loadMore, count }, index) => {
  useEffect(() => {
    if (index >= 0) loadMore(Math.min(count - 1, index + next_to_it), Math.max(0, index - next_to_it));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- when they go to another one
  }, [index]);
};
