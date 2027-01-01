// The pages of a list that changes while people go through it: they annotate the inputs "without annotations", relabel those with a label, delete some. What doesn't match anymore
// leaves the server's list, so the next ones move up, and at the same offset as many would never show. Those loaded stay where they are, for who works on them.
//
// So we ask for the last row again with the next ones. When none of those that came is one that we have, we go back until one is: we haven't missed what comes after
// it. Those we have already are left out. It doesn't depend on what changed, nor on who did it.

// `ask(offset, limit, {is_first})`: {[rows]: [...], total?}, `total` being how many match now, when the server counts them. `most`: how many it gives at once.
// `key_of(row)`. `is_same(row, before)`: whether it's where it was among the others, `before` being as it was loaded.
// `regroups`: a change can move many at once, e.g. groups by size. Unless the last row is where it was, the list is read from its start
export const pages_of_changing = ({ ask, rows, page_size, most, key_of = row => row.id, is_same = () => true, regroups = false }) => {
  const ends = (page, offset, limit) => page[rows].length === 0 || (typeof page.total === 'number' ? offset + page[rows].length >= page.total : page[rows].length < limit);
  const first_page = async signal => {
    const page = await ask(0, page_size, { is_first: true, signal });
    return { ...page, reached: page[rows].length, last: page[rows].at(-1), is_last: ends(page, 0, page_size) };
  };
  const next_page = async ({ reached, last, loaded }, signal) => {
    const known = new Map(loaded().map(row => [key_of(row), row]));
    const is_known = row => known.has(key_of(row)) && is_same(row, known.get(key_of(row)));
    let offset = reached - 1, limit = page_size + 1, from_start = false;
    for (;;) {
      const page = await ask(offset, limit, { is_first: false, signal });
      const listed = page[rows];
      const follows = offset === 0 || from_start || (regroups ? listed.length > 0 && key_of(listed[0]) === key_of(last) && is_known(listed[0]) : listed.some(is_known));
      if (!follows) {
        from_start = regroups;
        offset = regroups ? 0 : Math.max(0, offset - most + 1);
        limit = most;
        continue;
      }
      const more = listed.filter(row => !known.has(key_of(row)));
      const is_last = ends(page, offset, limit) || (more.length === 0 && listed.length < limit);
      if (more.length > 0 || is_last) return { ...page, [rows]: more, reached: offset + listed.length, last: listed.at(-1) ?? last, is_last };
      offset += listed.length - 1;
    }
  };
  return {
    queryFn: ({ pageParam, signal }) => pageParam ? next_page(pageParam, signal) : first_page(signal),
    initialPageParam: null,
    getNextPageParam: ({ reached, last, is_last }, pages) => is_last || !last ? undefined : { reached, last, loaded: () => pages.flatMap(page => page[rows]) },
  };
};
