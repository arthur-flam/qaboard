/**
 * The Inputs page: what it lists, searches and says.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/inputsPage
 */
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';

import { history } from '../../routing/router';
import { inputs_filters_from_query, looks_like_path } from '../api';
import InputsPage from '../InputsPage';
import { input_page_of } from '../runInput';
import { input, inputs, stubApi, renderAt, query_of, inputs_answer } from './server';
import './viewerCode';

describe('the Inputs page', () => {
  test('inputs whose file is missing: hidden, counted, shown on demand, and checked', async () => {
    let checks = 0;
    const calls = stubApi({
      'GET /api/v1/inputs?': url => {
        const params = new URL(url, 'http://x').searchParams;
        const shown = params.get('missing') === 'show' ? [...inputs, input(7, { file_missing_since: '2026-11-30T10:00:00Z' })] : inputs;
        return [200, inputs_answer(shown, { missing: checks ? 3 : 1 })];
      },
      'GET /api/v1/collections': { collections: [] },
      'POST /api/v1/inputs/check-files': () => {
        checks += 1;
        return [200, checks === 1
          ? { checked: 4, found: 3, missing: 1, unknown: 0, marked: 1, cleared: 0, after: 4, done: false, unreachable: [] }
          : { checked: 3, found: 0, missing: 1, unknown: 2, marked: 1, cleared: 0, after: 7, done: true, unreachable: [{ folder: '/data/usb', count: 2 }] }];
      },
    });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    fireEvent.click(await screen.findByRole('button', { name: '1 hidden: file missing' }));
    await waitFor(() => expect(query_of().missing).toBe('show'));
    const tile = await screen.findByRole('gridcell', { name: 'IMG_0007.raw' });
    expect(within(tile).getByText('file missing')).toBeInTheDocument();
    expect(tile).toHaveAccessibleDescription(/^\.\/street · 3 runs file missing$/);

    fireEvent.click(screen.getByRole('button', { name: 'Check files' }));
    const status = await screen.findByText(/Checked 7 inputs: 2 files are missing \(2 newly hidden\)/);
    expect(status.closest('[role=status]')).toHaveTextContent('2 inputs not checked: their folder looks unmounted');
    expect(status.closest('[role=status]')).toHaveTextContent('/data/usb (2)');
    expect(calls.filter(c => c.method === 'POST').map(c => c.body)).toEqual([{ after: 0 }, { after: 4 }]);
    // the list and its counts are asked for again
    expect(await screen.findByText('with 3 whose file is missing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show only the missing ones' }));
    await waitFor(() => expect(query_of().missing).toBe('only'));
  });

  test('inputs made from runs: counted, then the only ones shown', async () => {
    stubApi({
      'GET /api/v1/inputs?': url => {
        const params = new URL(url, 'http://x').searchParams;
        return [200, inputs_answer(params.get('origin') === 'runs' ? inputs.slice(0, 2) : inputs, { from_runs: 2 })];
      },
      'GET /api/v1/collections': { collections: [] },
    });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    fireEvent.click(await screen.findByRole('button', { name: '2 from runs' }));
    await waitFor(() => expect(query_of().origin).toBe('runs'));
    await waitFor(() => expect(screen.queryByRole('gridcell', { name: 'IMG_0003.raw' })).not.toBeInTheDocument());
    expect(screen.getByText('from runs')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(query_of().origin).toBeUndefined());
  });

  test('no path has the text typed, but annotations have it as their label', async () => {
    const calls = stubApi({
      'GET /api/v1/inputs?': url => {
        const params = new URL(url, 'http://x').searchParams;
        // the labels of what matches: none when nothing does
        return [200, params.get('q') ? inputs_answer([]) : { ...inputs_answer(inputs), labels: [{ label: 'lens flares', count: 4 }, { label: 'Flare', count: 2 }, { label: 'car', count: 1 }] }];
      },
      'GET /api/v1/collections': { collections: [] },
    });
    renderAt('inputs', '/p/inputs?q=flare', <InputsPage/>);
    expect(await screen.findByRole('heading', { name: 'No path has “flare”' })).toBeInTheDocument();
    // the very label first
    expect(screen.getAllByRole('button', { name: /^Show the inputs labeled/ }).map(b => b.textContent)).toEqual(['Show the inputs labeled Flare', 'Show the inputs labeled lens flares']);
    fireEvent.click(screen.getByRole('button', { name: 'Show the inputs labeled Flare' }));
    await waitFor(() => expect(query_of()).toEqual({ label: 'Flare' }));
    expect(await screen.findByRole('gridcell', { name: 'IMG_0001.raw' })).toBeInTheDocument();
    expect(calls.some(c => c.url.includes('label=Flare') && c.url.includes('facets=0'))).toBe(true);
  });

  test('no path nor label has the text typed', async () => {
    stubApi({
      'GET /api/v1/inputs?': url => [200, new URL(url, 'http://x').searchParams.get('q') ? inputs_answer([]) : { ...inputs_answer(inputs), labels: [{ label: 'car', count: 1 }] }],
      'GET /api/v1/collections': { collections: [] },
    });
    renderAt('inputs', '/p/inputs?q=flare', <InputsPage/>);
    expect(await screen.findByText('No inputs match')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /labeled/ })).toBeNull();
  });

  test("from a run's menu: once its input is closed, the way back to the run", async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(inputs), 'GET /api/v1/inputs/1': { ...inputs[0], runs: [], same_path: [] }, 'GET /api/v1/collections': { collections: [] } });
    history.replace('/p/commit/abc?reference=main');
    input_page_of({ public_id: 'runrunrunrunrunr', test_input_public_id: '1', test_input_path: inputs[0].path, test_input_database: inputs[0].database }, 'p').open();
    expect(history.location.pathname).toBe('/p/inputs');
    renderAt('inputs', null, <InputsPage/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Close the viewer' }));
    // at the run: the page can show many
    const back = await screen.findByRole('link', { name: 'Back to the run' });
    expect(back).toHaveAttribute('href', '/p/commit/abc?reference=main&run=runrunrunrunrunr');
    await waitFor(() => expect(back).toHaveFocus());
  });

  test('smart search: the main box where the server has a model, the paths are searched above the folders', async () => {
    const calls = stubApi({
      'GET /api/v1/inputs?': url => {
        const params = new URL(url, 'http://x').searchParams;
        if (!params.get('ask')) return [200, inputs_answer(inputs)];
        return [200, inputs_answer([inputs[2], inputs[0]], { total: 2, smart: { model: 'ViT-B-32', ranked: 2, matches: 6 } })];
      },
      'GET /api/v1/collections': { collections: [] },
    });
    renderAt('inputs', '/p/inputs?q=night', <InputsPage/>, { siteConfig: { smart_search: true } });
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    // the path search keeps what the link searched
    const paths = within(screen.getByRole('complementary', { name: 'Filters' })).getByRole('searchbox', { name: 'Search paths' });
    expect(paths).toHaveValue('night');
    fireEvent.change(paths, { target: { value: 'night/street' } });
    await waitFor(() => expect(query_of().q).toBe('night/street'));
    const box = screen.getByRole('searchbox', { name: 'Smart search: what the images show' });
    fireEvent.change(box, { target: { value: 'a pedestrian at night' } });
    await waitFor(() => expect(query_of().ask).toBe('a pedestrian at night'));
    await waitFor(() => expect(calls.some(c => c.url.includes('ask=a+pedestrian+at+night') && c.url.includes('facets=0'))).toBe(true));
    // ranked: no sort, and the matches not indexed yet are said
    expect(await screen.findByText('4 matches not indexed yet')).toBeInTheDocument();
    expect(screen.getByText('The most similar first')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Sort by' })).not.toBeInTheDocument();
    // the metadata facets are those of every match
    expect(calls.filter(c => c.url.includes('facets=metadata')).every(c => !c.url.includes('ask='))).toBe(true);
    // a path typed in the smart search box: one click searches the paths
    fireEvent.change(box, { target: { value: 'IMG_0042' } });
    fireEvent.click(await screen.findByRole('button', { name: /“IMG_0042” looks like a path: search the paths instead/ }));
    await waitFor(() => expect(query_of()).toMatchObject({ q: 'IMG_0042' }));
    expect(query_of().ask).toBeUndefined();
    expect(box).toHaveValue('');
  });

  test('a path, not a description: what the smart search box offers to search in the paths', () => {
    for (const text of ['night/street', 'C:\\data', 'frame.png', 'IMG_0042', 'cam-01', 'scene_003.raw']) expect(looks_like_path(text)).toBe(true);
    for (const text of ['', 'tree', 'a pedestrian at night', 'lens flare', '3 cars', 'night']) expect(looks_like_path(text)).toBe(false);
  });

  test('no smart search in projects admins left out: one box, for the paths', async () => {
    stubApi({ 'GET /api/v1/inputs?': { ...inputs_answer(inputs), smart_search: false }, 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>, { siteConfig: { smart_search: true } });
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Smart search: what the images show' })).not.toBeInTheDocument());
    expect(screen.getByRole('searchbox', { name: 'Search inputs' })).toBeInTheDocument();
    expect(screen.queryByRole('searchbox', { name: 'Search paths' })).not.toBeInTheDocument();
  });

  test('no smart search on servers without a model', async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(inputs), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    expect(screen.queryByRole('searchbox', { name: 'Smart search: what the images show' })).not.toBeInTheDocument();
    expect(screen.queryByRole('searchbox', { name: 'Search paths' })).not.toBeInTheDocument();
  });

  test("where people don't open the server's folders, all inputs are shown, without Check files", async () => {
    // the team's inputs are out of the server's reach: that's normal, and the page doesn't say it
    expect(inputs_filters_from_query({}, { shared_paths: false }).unreachable).toBe('show');
    expect(inputs_filters_from_query({ unreachable: 'only' }, { shared_paths: false }).unreachable).toBe('show');
    const calls = stubApi({ 'GET /api/v1/inputs?': inputs_answer(inputs, { offline: 6 }), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>, { siteConfig: { storage: { shared_folders: false, shared_paths: false } } });
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    expect(calls.filter(c => c.url.startsWith('/api/v1/inputs?')).every(c => !c.url.includes('unreachable='))).toBe(true);
    expect(screen.queryByText(/not on the server/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Check files' })).not.toBeInTheDocument();
  });

  test('a tile says that people disagree, and who says what', async () => {
    const answer = inputs_answer(), said = [{ user: { id: 1, user_name: 'dana', full_name: 'Dana L' }, labels: ['bad'] }, { user: null, labels: ['nothing to mark'] }];
    const inputs = answer.inputs.with(0, { ...answer.inputs[0], annotations: 2, whole_labels: ['bad', 'nothing to mark'], disagreements: [{ set_id: 4, said }] });
    stubApi({ 'GET /api/v1/inputs?': { ...answer, inputs }, 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const labels = await screen.findByText('bad ≠ nothing to mark');
    expect(labels).toHaveAttribute('title', 'People disagree\nDana L: bad\nSomeone who left: nothing to mark');
  });

  test('only some kinds of files', async () => {
    const calls = stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs?kind=text,audio,sculpture', <InputsPage/>);
    expect(await screen.findByText('texts and sounds')).toBeInTheDocument();
    expect(calls.some(call => String(call.url ?? call.path).includes('kind=text%2Caudio') || call.params?.kind === 'text,audio')).toBe(true);
  });

  test('from the search to the results: ↓, or Enter once they came', async () => {
    let answer;
    const slow = new Promise(resolve => { answer = resolve; });
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/collections': { collections: [] } });
    const fetched = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => { if (url.includes('q=night')) await slow; return fetched(url, init); });
    renderAt('project-inputs', '/p/inputs', <InputsPage/>);
    const first = await screen.findByRole('gridcell', { name: /IMG_0001/ });
    const box = screen.getByRole('searchbox', { name: 'Search inputs' });
    act(() => box.focus());
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    await waitFor(() => expect(first).toHaveFocus());
    act(() => box.focus());
    fireEvent.change(box, { target: { value: 'night' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(query_of().q).toBe('night'));
    expect(box).toHaveFocus();
    await act(async () => answer());
    await waitFor(() => expect(screen.getByRole('gridcell', { name: /IMG_0001/ })).toHaveFocus());
  });

  test('where there is no room for the filters, a button shows them and says how many are on', async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/collections': { collections: [] } });
    renderAt('project-inputs', '/p/inputs?folder=/data/captures/night&meta={"weather":["rain"]}', <InputsPage/>);
    const button = (await screen.findByText('Filters (2)')).closest('button');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('complementary', { name: 'Filters' })).not.toHaveAttribute('data-open');
    fireEvent.click(button);
    expect(screen.getByRole('complementary', { name: 'Filters' })).toHaveAttribute('data-open');
  });

  test('says when nothing matches, and how to see more', async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer([]), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs?q=nothing', <InputsPage/>);
    expect(await screen.findByText('No inputs match')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show inputs whose runs were deleted' }));
    await waitFor(() => expect(query_of().live).toBe('0'));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear the filters' }));
    await waitFor(() => expect(query_of().q).toBeUndefined());
  });

  test('errors say what happened', async () => {
    stubApi({ 'GET /api/v1/inputs?': () => [500, { error: 'The database is down' }], 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    expect(await screen.findByText('The database is down')).toBeInTheDocument();
    // the folders too
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(2);
  });
});
