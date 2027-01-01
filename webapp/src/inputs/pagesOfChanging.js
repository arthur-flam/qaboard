// The pages of a list that changes while people go through it: they annotate the inputs "without annotations", relabel those with a label, delete some. What doesn't match anymore
// leaves the server's list, so the next ones move up, and at the same offset as many would never show. Those loaded stay where they are, for who works on them.
//
// So we ask for the last row again with the next ones. When none of those that came is one that we have, we go back until one is: we haven't missed what comes after
// it. Those we have already are left out. It doesn't depend on what changed, nor on who did it.
//
// A list is read from its start, or from where people scrolled to (usePaged.js): then on both sides, the same way.

// how many are asked for where people scroll to: more than a screen shows
const most_at_once = 200;

// `ask(offset, limit, {is_first})`: {[rows]: [...], total?}, `total` being how many match now, when the server counts them. `most`: how many it gives at once.
// `key_of(row)`. `is_same(row, before)`: whether it's where it was among the others, `before` being as it was loaded.
// `regroups`: a change can move many at once, e.g. groups by size. Unless the last row is where it was, the list is read from its start
/**
 * @param {{
 *   ask: (offset: number, limit: number, options: { is_first: boolean, signal?: AbortSignal }) => Promise<any>, rows: string, page_size: number, most: number,
 *   key_of?: (row: any) => any, is_same?: (row: any, before: any) => boolean, regroups?: boolean,
 * }} options
 * @returns {{ queryFn: (context: any) => Promise<any>, initialPageParam: any, getNextPageParam: (page: any, pages: any[]) => any, getPreviousPageParam: (page: any, pages: any[]) => any, meta: Record<string, any> }}
 */
export const pages_of_changing = ({ ask, rows, page_size, most, key_of = row => row.id, is_same = () => true, regroups = false }) => {
  const ends = (page, offset, limit) => page[rows].length === 0 || (typeof page.total === 'number' ? offset + page[rows].length >= page.total : page[rows].length < limit);
  const first_page = async signal => {
    const page = await ask(0, page_size, { is_first: true, signal });
    return { ...page, start: 0, reached: page[rows].length, last: page[rows].at(-1), is_last: ends(page, 0, page_size) };
  };
  // where people scrolled to, or the end of the list when it got shorter
  const page_from = async (from, signal) => {
    const limit = Math.min(most, most_at_once);
    for (let offset = from; ; offset = Math.max(0, offset - limit)) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const page = await ask(offset, limit, { is_first: false, signal });
      if (page[rows].length > 0 || offset === 0) return { ...page, is_from: true, start: offset, reached: offset + page[rows].length, first: page[rows][0], last: page[rows].at(-1), is_last: offset < from || ends(page, offset, limit) };
    }
  };
  const knows = loaded => {
    const known = new Map(loaded().map(row => [key_of(row), row]));
    return { has: row => known.has(key_of(row)), is_known: row => known.has(key_of(row)) && is_same(row, known.get(key_of(row))) };
  };
  const next_page = async ({ start, reached, last, loaded }, signal) => {
    const { has, is_known } = knows(loaded);
    // more each time: few requests for who goes far, or selects them all
    let offset = reached - 1, limit = Math.min(most, Math.max(page_size, reached - start) + 1), seen = last;
    // (`seen` is as the server listed it last: when it changed since we loaded it, `is_known` says no each time)
    const is_where_it_was = row => !!row && key_of(row) === key_of(seen) && is_same(row, seen);
    for (;;) {
      const page = await ask(offset, limit, { is_first: false, signal });
      const listed = page[rows];
      const follows = offset <= start || is_where_it_was(listed[0]) || (!regroups && listed.some(is_known));
      if (!follows) {
        offset = regroups ? start : Math.max(start, offset - most + 1);
        limit = most;
        continue;
      }
      const more = listed.filter(row => !has(row));
      const is_last = ends(page, offset, limit) || (more.length === 0 && listed.length < limit);
      if (more.length > 0 || is_last) return { ...page, [rows]: more, start: offset, reached: offset + listed.length, last: listed.at(-1) ?? last, is_last };
      offset += listed.length - 1;
      seen = listed.at(-1);
    }
  };
  // Those before, with the first we have. It's further when some were added before it
  const previous_page = async ({ start, first, loaded }, signal) => {
    const { has, is_known } = knows(loaded);
    let offset = Math.max(0, start - page_size), limit = start - offset + 1;
    for (;;) {
      let page = await ask(offset, limit, { is_first: false, signal }), at = page[rows].findIndex(is_known);
      if (at < 0 && limit < most) {
        const wider = await ask(offset, most, { is_first: false, signal });
        at = wider[rows].findIndex(is_known);
        if (at >= 0) page = wider;
      }
      // none of ours is there anymore: those at these places
      const listed = at < 0 ? page[rows].slice(0, start - offset) : page[rows].slice(0, at);
      const more = listed.filter(row => !has(row));
      if (more.length > 0 || offset === 0) return { ...page, [rows]: more, start: offset, first: more[0] ?? first };
      start = offset;
      offset = Math.max(0, start - page_size);
      limit = start - offset + 1;
    }
  };
  // those from `from` to `to`, whatever is loaded (useGridSelection.js)
  const rows_between = async (from, to, signal) => {
    const found = [];
    for (let offset = from; offset <= to;) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      const page = await ask(offset, Math.min(most, to - offset + 1), { is_first: false, signal });
      found.push(...page[rows]);
      if (page[rows].length === 0) break;
      offset += page[rows].length;
    }
    return found;
  };
  return {
    queryFn: ({ pageParam, signal }) => !pageParam ? first_page(signal) : 'from' in pageParam ? page_from(pageParam.from, signal) : pageParam.is_before ? previous_page(pageParam, signal) : next_page(pageParam, signal),
    initialPageParam: null,
    getNextPageParam: ({ reached, last, is_last }, pages) => is_last || !last ? undefined : { start: pages[0].start, reached, last, loaded: () => pages.flatMap(page => page[rows]) },
    getPreviousPageParam: ({ start, first }, pages) => start > 0 && first ? { is_before: true, start, first, loaded: () => pages.flatMap(page => page[rows]) } : undefined,
    // for usePaged.js
    meta: { page_size, key_of, rows_between },
  };
};
