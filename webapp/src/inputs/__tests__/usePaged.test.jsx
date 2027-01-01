/**
 * Lists of inputs by pages (usePaged.js): when a page fails, it's asked once, and those loaded stay; when people annotate those without annotations, none is skipped.
 * Run with: cd webapp && npm test -- usePaged
 */
import { useEffect, useState } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';

import { renderWithProviders } from '../../test-utils';
import { collectionInputsQuery, inputsQuery } from '../api';
import { InputViewer } from '../InputViewer';
import { NextPageError } from '../NextPageError';
import { usePagedInputs } from '../usePaged';

const queryFn = vi.fn();
const List = () => {
  const { items, count, loadMore, error, next_error, fetchNextPage } = usePagedInputs({
    queryKey: ['inputs', 'p'], queryFn, initialPageParam: 0, getNextPageParam: (_, pages) => pages.length < 2 ? pages.length : undefined,
  });
  // like the grid: on every render
  useEffect(() => { if (count > 0) loadMore(count - 1); });
  return <>
    <ul>{items.map(({ id }) => <li key={id}>{id}</li>)}</ul>
    {error && <p>nothing loaded</p>}
    <NextPageError error={next_error} what="inputs" retry={() => fetchNextPage()}/>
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
    const annotated = new Map(), asked = [];
    const matching = () => rows.filter(row => !annotated.has(row.id));
    vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
      const [path, search] = String(url).split('?'), params = new URLSearchParams(search), id = Number(path.split('/')[4]);
      const answer = () => {
        if (params.has('offset')) {
          const from = Number(params.get('offset')), limit = Number(params.get('limit'));
          asked.push([from, limit]);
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
      return new Response(JSON.stringify(answer()), { headers: { 'Content-Type': 'application/json' } });
    }));
    return { annotated, asked, matching };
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
    for (let n = 1; n <= 10; n++) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await waitFor(() => expect(screen.getByText(`${n} of 250`)).toBeInTheDocument());
      // oxlint-disable-next-line no-await-in-loop
      fireEvent.click(await screen.findByRole('button', { name: /^Nothing to mark/, pressed: false }));
      // oxlint-disable-next-line no-await-in-loop
      await waitFor(() => expect(annotated.has(n)).toBe(true));
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
    }
    // back to the last one: still there, with what was said
    await screen.findByText('11 of 250');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' });
    await screen.findByText('10 of 250');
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
});
