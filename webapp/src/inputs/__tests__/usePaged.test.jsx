/**
 * Lists of inputs by pages (usePaged.js): when a page fails, it's asked once, and those loaded stay; when people annotate those without annotations, none is skipped.
 * Run with: cd webapp && npm test -- usePaged
 */
import { useEffect, useState } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import { renderWithProviders } from '../../test-utils';
import { collectionInputsQuery, inputsQuery } from '../api';
import { InputViewer } from '../InputViewer';
import { PageNotices } from '../PageNotices';
import { join_parts, usePagedInputs } from '../usePaged';
import './viewerCode';

const queryFn = vi.fn();
const List = () => {
  const { items, count, loadMore, error, next_error, retryNext } = usePagedInputs({
    queryKey: ['inputs', 'p'], queryFn, initialPageParam: 0, getNextPageParam: (_, pages) => pages.length < 2 ? pages.length : undefined,
  });
  // like the grid: on every render
  useEffect(() => { if (count > 0) loadMore(count - 1); });
  return <>
    <ul>{items.map(({ id }) => <li key={id}>{id}</li>)}</ul>
    {error && <p>nothing loaded</p>}
    <PageNotices error={next_error} what="inputs" retry={retryNext}/>
  </>;
};

test('the next page fails: it is asked again when people say so', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let fails = true;
  queryFn.mockImplementation(async ({ pageParam }) => {
    if (pageParam > 0 && fails) throw new Error('no such page');
    return { inputs: [{ id: pageParam + 1 }], total: 2 };
  });
  renderWithProviders(<List/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the next inputs: no such page');
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(queryFn).toHaveBeenCalledTimes(2);
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByText('nothing loaded')).not.toBeInTheDocument();
  fails = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test("those loaded from the start went past where the others were asked from, without one in common: they're all there", () => {
  expect(join_parts([1, 2, 3, 4, 5], [8, 9], 3, row => row).items).toEqual([1, 2, 3, 4, 5, 8, 9]);
});

test('at the end, a page that is not the last goes on, whatever the total says', async () => {
  queryFn.mockImplementation(async ({ pageParam }) => ({ inputs: [{ id: pageParam + 1 }], total: 1 }));
  renderWithProviders(<List/>);
  await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(2));
});

describe('people annotate the inputs without annotations', () => {
  const alice = { is_logged: true, user_id: 1, user_name: 'alice', full_name: 'Alice A' };
  const a_set = { id: 2, name: 'review', description: '', visibility: 'everyone', project: null, editors: 'creator', mine: true, can_edit: true, can_share: true, created_by: { id: 1, full_name: 'Alice A' }, archived: false, inherited: false };
  const folders = count => Array.from({ length: count }, (_, i) => ({ id: i + 1, database: '/data', path: `night/${i + 1}`, name: `${i + 1}`, runs: 1, is_folder: true, files: [] }));

  // Lists those without annotations, like the server. `has_total`: a collection's pages say how many match
  const serve = (rows, { has_total = false } = {}) => {
    const annotated = new Map(), asked = [], fails = { now: false };
    const matching = () => rows.filter(row => !annotated.has(row.id));
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const [path, search] = String(url).split('?'), params = new URLSearchParams(search), id = Number(path.split('/')[4]);
      const answer = () => {
        if (params.has('offset')) {
          const from = Number(params.get('offset')), limit = Number(params.get('limit'));
          asked.push([from, limit]);
          if (fails.now) return null;
          return { inputs: matching().slice(from, from + limit), total: has_total ? matching().length : null };
        }
        if (path === '/api/v1/annotation-sets') return { sets: [a_set], can_create: true, own_set_name: 'alice/annotations' };
        if (path === '/api/v1/annotations') return { annotations: [], sets: [a_set], total: 0 };
        if (path.endsWith('/labels')) return { labels: [] };
        if (path.endsWith('/annotations')) {
          if (init.method === 'POST') annotated.set(id, [{ id: 1000 + id, input_id: id, labels: [], description: '', version: 1, can_edit: true, created_by: { id: 1, full_name: 'Alice A' }, set_id: 2, ...JSON.parse(init.body) }]);
          return init.method === 'POST' ? annotated.get(id)[0] : { annotations: annotated.get(id) ?? [], sets: [a_set], image_width: null, image_height: null };
        }
        return { ...rows.find(row => row.id === id), runs: [] };
      };
      const data = answer();
      // (long enough for the page to show that it loads)
      if (!data) await new Promise(resolve => { setTimeout(resolve, 20); });
      return new Response(JSON.stringify(data ?? { error: 'Not now' }), { status: data ? 200 : 400, headers: { 'Content-Type': 'application/json' } });
    }));
    return { annotated, asked, matching, fails };
  };

  // `total`: counted apart
  const shown = { paged: null };
  const Walk = ({ query, total, viewer = false }) => {
    const paged = usePagedInputs(query, { total });
    const [index, setIndex] = useState(0);
    useEffect(() => { shown.paged = paged; });
    return viewer && paged.count > 0 ? <InputViewer project="p" count={paged.count} item_at={paged.item_at} loadMore={paged.loadMore} index={index} onIndexChange={setIndex} onClose={() => {}}/> : null;
  };
  const loaded = () => shown.paged.items.map(row => row.member_key ?? row.id);
  const load_all = async () => {
    await act(async () => shown.paged.loadMore(shown.paged.count - 1));
    await waitFor(() => expect(shown.paged).toMatchObject({ hasNextPage: false, isFetching: false }));
  };
  const without = inputsQuery('p', { without_annotations: true });
  const ids = rows => rows.map(row => row.id);

  test('in the viewer, one after the other: the next page has all the others, and those annotated stay', async () => {
    const rows = folders(250), { annotated } = serve(rows);
    renderWithProviders(<Walk query={without} total={250} viewer/>, { user: alice, siteConfig: {} });
    for (let n = 1; n <= 3; n++) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await waitFor(() => expect(screen.getByText(`${n} of 250`)).toBeInTheDocument());
      // oxlint-disable-next-line no-await-in-loop
      fireEvent.click(await screen.findByRole('button', { name: /^Nothing to mark/, pressed: false }));
      // oxlint-disable-next-line no-await-in-loop
      await waitFor(() => expect(annotated.has(n)).toBe(true));
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
    }
    // back to the last one: still there, with what was said
    await screen.findByText('4 of 250');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' });
    await screen.findByText('3 of 250');
    expect(await screen.findByRole('button', { name: /^Nothing to mark/, pressed: true })).toBeInTheDocument();
    expect(loaded()).toEqual(ids(rows.slice(0, 200)));
    await load_all();
    expect(loaded()).toEqual(ids(rows));
  });

  test.each([[0, [[0, 200], [199, 201]]], [50, [[0, 200], [199, 201], [0, 1000]]], [100, [[0, 200], [199, 201], [0, 1000]]], [200, [[0, 200], [199, 201], [0, 1000]]]])('%i of those loaded annotated, and counted again: the others load', async (count, requests) => {
    const rows = folders(250), { annotated, asked, matching } = serve(rows);
    const { rerender } = renderWithProviders(<Walk query={without} total={250}/>);
    await waitFor(() => expect(shown.paged.items).toHaveLength(200));
    for (const row of rows.slice(0, count)) annotated.set(row.id, []);
    rerender(<Walk query={without} total={matching().length}/>);
    await load_all();
    expect(loaded()).toEqual(ids(rows));
    expect(shown.paged.count).toBe(250);
    expect(asked).toEqual(requests);
  });

  test('all those left were annotated by others: the list ends where it is', async () => {
    const rows = folders(250), { annotated } = serve(rows);
    renderWithProviders(<Walk query={without} total={250}/>);
    await waitFor(() => expect(shown.paged.count).toBe(250));
    for (const row of rows.slice(150)) annotated.set(row.id, []);
    await load_all();
    expect([loaded(), shown.paged.count]).toEqual([ids(rows.slice(0, 200)), 200]);
  });

  test("a collection's: an input can be there twice, with two regions", async () => {
    const rows = folders(150).flatMap(row => [{ ...row, region: { x: 0, y: 0, w: 5, h: 5 } }, { ...row, region: { x: 9, y: 0, w: 5, h: 5 } }]);
    const { annotated } = serve(rows, { has_total: true });
    renderWithProviders(<Walk query={collectionInputsQuery(7, null, { without_annotations: 1, project: 'p' })}/>);
    await waitFor(() => expect(shown.paged.count).toBe(300));
    for (const row of rows.slice(0, 120)) annotated.set(row.id, []);
    await load_all();
    expect(ids(shown.paged.items)).toEqual(ids(rows));
    expect(new Set(loaded()).size).toBe(300);
  });

  describe('they scroll far from those loaded', () => {
    const at = index => shown.paged.item_at(index)?.id;
    const scroll = async (first, last = first + 40) => {
      await act(async () => shown.paged.loadMore(last, first));
      await waitFor(() => expect(shown.paged.isFetching || shown.paged.item_at(Math.min(last, shown.paged.count - 1)) === undefined).toBe(false), { timeout: 3000 });
    };
    // no row twice, and none skipped among those that touch
    const check = (rows, annotated) => {
      const known = shown.paged.loaded.map(row => row.id);
      expect(new Set(known).size).toBe(known.length);
      for (let i = 1; i < shown.paged.items.length; i++) if (at(i) && at(i - 1)) expect(rows.slice(at(i - 1), at(i) - 1).filter(row => !annotated?.has(row.id))).toEqual([]);
    };

    test('then filter by something else: that list loads from its start, and no further', async () => {
      const { asked } = serve(folders(5000));
      const { rerender } = renderWithProviders(<Walk query={without} total={5000}/>);
      await waitFor(() => expect(shown.paged.items).toHaveLength(200));
      await act(async () => shown.paged.loadMore(300));
      await scroll(3000);
      asked.length = 0;
      rerender(<Walk query={inputsQuery('p', { without_annotations: true, q: 'night' })} total={5000}/>);
      await waitFor(() => expect(shown.paged).toMatchObject({ isPlaceholderData: false, isFetching: false }));
      await act(() => new Promise(resolve => { setTimeout(resolve, 200); }));
      expect([asked, shown.paged.items.length]).toEqual([[[0, 200]], 200]);
    });

    test('those there load at once, then those around, until the two parts touch', async () => {
      const rows = folders(4990), { asked } = serve(rows);
      renderWithProviders(<Walk query={without} total={4990}/>);
      await waitFor(() => expect(shown.paged.items).toHaveLength(200));
      await scroll(4950, 4989);
      expect(asked).toEqual([[0, 200], [4900, 200]]);
      expect([at(199), at(200), at(4899), at(4900), at(4989)]).toEqual([200, undefined, undefined, 4901, 4990]);
      expect(shown.paged).toMatchObject({ count: 4990, hasNextPage: true });
      await scroll(4700);
      expect(asked.at(-1)).toEqual([4700, 201]);
      // another place: what's between isn't asked for
      await scroll(1000);
      expect(asked.at(-1)).toEqual([900, 200]);
      await scroll(1090, 1130);
      expect(asked.at(-1)).toEqual([1099, 201]);
      await scroll(700);
      await scroll(500);
      expect(at(500)).toBe(501);
      await scroll(350);
      check(rows);
      expect(asked.length).toBeLessThan(10);
    });

    test.each([0, 30, 260])('%i of those there annotated: none of those before or after is skipped', async count => {
      const rows = folders(5000), { annotated } = serve(rows);
      renderWithProviders(<Walk query={without} total={5000}/>);
      await waitFor(() => expect(shown.paged.items).toHaveLength(200));
      await scroll(2100);
      for (const row of rows.slice(2000, 2000 + count)) annotated.set(row.id, []);
      await scroll(2190, 2230);
      await scroll(2390, 2430);
      check(rows, annotated);
      await scroll(1950, 1990);
      await scroll(1750, 1790);
      check(rows, annotated);
    });

    test('others add some before, and delete some: the same', async () => {
      const rows = folders(3000), { annotated } = serve(rows);
      for (const row of rows.slice(0, 50)) annotated.set(row.id, []);
      renderWithProviders(<Walk query={without} total={2950}/>);
      await waitFor(() => expect(shown.paged.items).toHaveLength(200));
      await scroll(1100);
      annotated.clear();
      await scroll(950, 990);
      check(rows);
      await scroll(1190, 1230);
      check(rows);
      for (const row of rows.slice(0, 120)) annotated.set(row.id, []);
      for (const first of [900, 750, 600, 450, 300, 180]) await scroll(first); // oxlint-disable-line no-await-in-loop -- one after the other
      check(rows, annotated);
    });

    test('fast: only where they stop is asked for; the list asked again starts from its start', async () => {
      const { asked } = serve(folders(5000));
      renderWithProviders(<Walk query={without} total={5000}/>);
      await waitFor(() => expect(shown.paged.items).toHaveLength(200));
      for (const first of [1000, 2000, 3000]) act(() => shown.paged.loadMore(first + 40, first)); // one after the other
      await scroll(4000);
      expect(asked).toEqual([[0, 200], [3900, 200]]);
      await scroll(0);
      asked.length = 0;
      await act(() => shown.paged.refetch());
      await waitFor(() => expect(shown.paged.isFetching).toBe(false));
      expect([asked, shown.paged.items.length]).toEqual([[[0, 200]], 200]);
    });

    test.each([['there', 4000], ['after', 2190], ['before', 1950]])('those %s fail: they are asked for once, until people say so', async (_, first) => {
      const { asked, fails } = serve(folders(5000));
      renderWithProviders(<Walk query={without} total={5000}/>);
      await waitFor(() => expect(shown.paged.items).toHaveLength(200));
      await scroll(2100);
      fails.now = true;
      asked.length = 0;
      await act(async () => shown.paged.loadMore(first + 40, first));
      await waitFor(() => expect(shown.paged.next_error).toBeTruthy());
      await act(() => new Promise(resolve => { setTimeout(resolve, 200); }));
      expect(asked).toHaveLength(1);
      expect([at(0), shown.paged.error]).toEqual([1, null]);
      fails.now = false;
      await act(async () => shown.paged.retryNext());
      await waitFor(() => expect([at(first), at(first + 40), shown.paged.next_error]).toEqual([first + 1, first + 41, null]));
    });

    test('all of it loads, and it got shorter: what they scrolled to is not in it anymore', async () => {
      const rows = folders(1000), { annotated } = serve(rows);
      renderWithProviders(<Walk query={without} total={1000}/>);
      await waitFor(() => expect(shown.paged.items).toHaveLength(200));
      await scroll(800);
      for (const row of rows.slice(300)) annotated.set(row.id, []);
      await act(async () => shown.paged.loadMore(shown.paged.count - 1));
      await waitFor(() => expect([loaded(), shown.paged.count]).toEqual([ids(rows.slice(0, 300)), 300]));
    });

    test('the list got shorter than where they are: its end', async () => {
      const rows = folders(3000), { annotated } = serve(rows);
      renderWithProviders(<Walk query={without} total={3000}/>);
      await waitFor(() => expect(shown.paged.items).toHaveLength(200));
      for (const row of rows.slice(1000)) annotated.set(row.id, []);
      await act(async () => shown.paged.loadMore(2999, 2950));
      await waitFor(() => expect(shown.paged.count).toBe(1000));
      expect(at(999)).toBe(1000);
    });
  });
});
