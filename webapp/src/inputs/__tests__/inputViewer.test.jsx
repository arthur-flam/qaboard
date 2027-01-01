/**
 * Thumbnails of inputs, why there are none, and the viewer of inputs: what it says of one.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/inputViewer
 */
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router';

import { history } from '../../routing/router';
import { makeQueryClient, renderWithProviders } from '../../test-utils';
import { member_key } from '../api';
import { crop_badge, thumbnail_retry, Thumbnail, InputGrid, ThumbnailNotice, folder_end } from '../InputGrid';
import { InputViewer, runs_count } from '../InputViewer';
import { alice, input, inputs, stubApi, renderAt } from './server';
import './viewerCode';

describe('thumbnails', () => {
  const answer = (status, body) => vi.fn(async () => ({ ok: status < 300, status, json: async () => body }));
  test('try again when the server is busy or it worked, else say why', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    fetch.mockImplementation(answer(503, {}));
    expect(await thumbnail_retry('/t', 0)).toEqual({ retry: true });
    fetch.mockImplementation(answer(200, {}));
    expect(await thumbnail_retry('/t', 0)).toEqual({ retry: true });
    fetch.mockImplementation(answer(403, { reason: 'not-listable', detail: 'no_data_folder', error: 'No data folder contains this file' }));
    expect(await thumbnail_retry('/t', 0)).toEqual({ retry: false, reason: 'not-listable', detail: 'no_data_folder', error: 'No data folder contains this file', status: 403 });
    fetch.mockImplementation(answer(404, { reason: 'no_thumbnail' }));
    expect(await thumbnail_retry('/t', 0)).toEqual({ retry: false, reason: 'no_thumbnail', detail: null, error: null, status: 404 });
    // not JSON: a proxy's page, an older server
    fetch.mockImplementation(vi.fn(async () => ({ ok: false, status: 404, json: async () => { throw new SyntaxError('not JSON'); } })));
    expect(await thumbnail_retry('/t', 0)).toEqual({ retry: false, reason: 'unknown', detail: null, error: null, status: 404 });
    expect(await thumbnail_retry('/t', 4)).toEqual({ retry: false, reason: 'busy' });
    fetch.mockRestore();
  });

  test('the placeholder says why there is no preview', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(answer(403, { reason: 'not-listable' }));
    const { container } = renderWithProviders(<Thumbnail project="p/sub" input={input(1)}/>);
    expect(container.querySelector('img')).toHaveAttribute('src', '/api/v1/inputs/1/thumbnail?project=p%2Fsub');
    fireEvent.error(container.querySelector('img'));
    expect(await screen.findByText('Folder not readable')).toHaveAttribute('title', expect.stringContaining('Data folders'));
    expect(fetch).toHaveBeenCalledWith('/api/v1/inputs/1/thumbnail?project=p%2Fsub', expect.anything());
    fetch.mockRestore();
  });

  test('inputs the viewer opens without a picture say what they are', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => /inputs\/1\//.test(url)
      ? { ok: false, status: 404, json: async () => ({ reason: 'no_thumbnail' }) }
      : { ok: false, status: 404, json: async () => ({ reason: 'no_thumbnail', is_folder: true }) });
    const first = renderWithProviders(<Thumbnail project="p" input={input(1, { path: 'calls/0001.wav' })}/>);
    fireEvent.error(first.container.querySelector('img'));
    expect(await screen.findByText('Audio · .wav')).toHaveAttribute('data-kind', 'audio');
    first.unmount();
    const second = renderWithProviders(<Thumbnail project="p" input={input(2, { path: 'slices/indoor' })}/>);
    fireEvent.error(second.container.querySelector('img'));
    expect(await screen.findByText('Folder')).toHaveAttribute('title', expect.stringContaining('its files'));
    fetch.mockRestore();
  });

  // bug: a text shown by seven collections was asked for seven times, at each visit
  test('why there is none is asked once per input, and again once the list is refreshed', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(answer(404, { reason: 'no_thumbnail' }));
    const queryClient = makeQueryClient();
    const list = { queryKey: ['inputs', 'p', {}], queryFn: async () => ({}), staleTime: 0 };
    await queryClient.fetchQuery(list);
    const show = () => renderWithProviders(<><Thumbnail project="p" input={input(1)}/><Thumbnail project="p" input={input(1)} onProblem={onProblem}/></>, { queryClient });
    const onProblem = vi.fn();
    const first = show();
    for (const image of first.container.querySelectorAll('img')) fireEvent.error(image);
    expect(await screen.findAllByText('No preview for .raw')).toHaveLength(2);
    expect(fetch.mock.calls.filter(([url]) => /thumbnail/.test(url))).toHaveLength(1);
    first.unmount();
    const second = show();
    expect(second.container.querySelector('img')).toBeNull();
    expect(onProblem).toHaveBeenCalledTimes(2);
    expect(onProblem).toHaveBeenLastCalledWith(input(1), expect.objectContaining({ reason: 'no_thumbnail' }));
    second.unmount();
    // what we write in the list isn't a refresh
    queryClient.setQueryData(list.queryKey, { a: 1 });
    const third = show();
    expect(third.container.querySelector('img')).toBeNull();
    third.unmount();
    await queryClient.fetchQuery(list);
    expect(show().container.querySelectorAll('img')).toHaveLength(2);
    fetch.mockRestore();
  });

  test('not asked for when the server said there is surely none, unless the file cannot be read', async () => {
    let readable = true;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => url.startsWith('/s/')
      ? new Response(readable ? 'first line' : '', { status: readable ? 200 : 404 })
      : new Response(JSON.stringify({ reason: 'missing_file' }), { status: 404 }));
    const text = id => input(id, { path: `${id}.log`, url: `/s/data/${id}.log`, thumbnail_url: null });
    const first = renderWithProviders(<Thumbnail project="p" input={text(1)}/>);
    expect(await screen.findByText('first line')).toBeInTheDocument();
    expect(first.container.querySelector('img')).toBeNull();
    expect(fetch.mock.calls.filter(([url]) => /thumbnail/.test(url))).toEqual([]);
    first.unmount();
    const in_repository = renderWithProviders(<Thumbnail project="p" input={input(3, { database: 'tests/data', thumbnail_url: null })}/>);
    expect(screen.getByText('In the repository')).toHaveAttribute('title', expect.stringContaining('repository'));
    in_repository.unmount();
    readable = false;
    const second = renderWithProviders(<Thumbnail project="p" input={text(2)}/>);
    await waitFor(() => expect(second.container.querySelector('img')).not.toBeNull());
    fireEvent.error(second.container.querySelector('img'));
    expect(await screen.findByText('File not found')).toBeInTheDocument();
    fetch.mockRestore();
  });

  test('a decoder that failed, and a folder not on the server, are not "no preview for this format"', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => /inputs\/1\//.test(url)
      ? { ok: false, status: 422, json: async () => ({ reason: 'thumbnail_failed', decoder: 'raw', error: 'The thumbnail decoder `raw` failed on this file (out of memory).' }) }
      : { ok: false, status: 404, json: async () => ({ reason: 'unreachable', folder: '/home/bob', error: 'The server doesn’t see /home/bob.' }) });
    const first = renderWithProviders(<Thumbnail project="p" input={input(1)}/>);
    fireEvent.error(first.container.querySelector('img'));
    expect(await screen.findByText('Preview failed')).toHaveAttribute('title', expect.stringContaining('out of memory'));
    expect(screen.queryByText(/No preview for/)).not.toBeInTheDocument();
    first.unmount();
    const second = renderWithProviders(<Thumbnail project="p" input={input(2)}/>);
    fireEvent.error(second.container.querySelector('img'));
    expect(await screen.findByText('Not on the server')).toHaveAttribute('title', expect.stringContaining('/home/bob'));
    fetch.mockRestore();
  });

  test('where tiles say an input is: the end of its folder', () => {
    expect(folder_end('./night/cam0')).toBe('./night/cam0');
    expect(folder_end('./2024/night/cam0')).toBe('night/cam0');
    expect(folder_end('/home/user/results/captures/texts')).toBe('captures/texts');
    expect(folder_end('./')).toBe('./');
    expect(folder_end('/')).toBe('/');
    expect(folder_end('')).toBe('');
  });

  test('three crops of an input say which is which: their labels, else their size', async () => {
    const crop = (x, annotation) => ({ ...input(1), image_width: 100, image_height: 100, region: { x, y: 0, w: 10, h: 20, ...(annotation && { annotation: { id: `box${x}`, ...annotation } }) } });
    const items = [crop(0, { labels: ['flat-dark', 'sky'], set: 'noise/flat', version: 1 }), crop(20, { labels: [], version: 1 }), crop(40)].map(item => ({ ...item, member_key: member_key(item) }));
    renderWithProviders(<HistoryRouter history={history}><InputGrid project="p" count={3} item_at={i => items[i]} badge={crop_badge}/></HistoryRouter>, { user: alice });
    const tiles = await screen.findAllByRole('gridcell');
    expect(tiles.map(tile => tile.getAttribute('aria-label'))).toEqual(['IMG_0001.raw · flat-dark, sky', 'IMG_0001.raw · 10×20 at (20, 0)', 'IMG_0001.raw · 10×20 at (40, 0)']);
    expect(within(tiles[0]).getByText('flat-dark, sky')).toBeInTheDocument();
    expect(within(tiles[1]).getByText('10×20')).toBeInTheDocument();
    expect(within(tiles[2]).getByText('10×20')).toBeInTheDocument();
  });

  test('above the grid: why thumbnails fail, an example, and what admins do', async () => {
    const error = 'QA-Board reads only its storage and the data folders admins add, and this server requires QABOARD_DATA_ROOTS for data folders, which isn\'t set.';
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => /inputs\/3\//.test(url)
      ? { ok: false, status: 404, json: async () => ({ reason: 'no_thumbnail' }) }
      : { ok: false, status: 403, json: async () => ({ reason: 'not-listable', detail: 'data_roots_unset', error }) });
    const items = [input(1), input(2), input(3)];
    const { container } = renderWithProviders(<HistoryRouter history={history}><InputGrid project="p" count={3} item_at={i => items[i]}/></HistoryRouter>, { user: { ...alice, is_admin: true } });
    // the notice is the grid's sibling, fed by its tiles
    await waitFor(() => expect(container.querySelectorAll('img').length).toBeGreaterThan(0));
    container.querySelectorAll('img').forEach(img => fireEvent.error(img));
    const notice = await screen.findByRole('status');
    expect(within(notice).getByText('Thumbnails can’t be shown')).toBeInTheDocument();
    expect(within(notice).getByText(error)).toBeInTheDocument();
    // the format without a decoder is the tile's business, not the server's setup
    expect(await within(notice).findByText(/2 thumbnails so far/)).toBeInTheDocument();
    expect(within(notice).getByText('/data/captures/night/street/IMG_0001.raw')).toBeInTheDocument();
    expect(within(notice).getByRole('link', { name: 'Open the data folders' })).toHaveAttribute('href', '/admin/storage/locations');
    fireEvent.click(within(notice).getByRole('button', { name: 'Hide this message' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fetch.mockRestore();
  });

  test('the notice: the server\'s setup is for admins, files not found for everyone, folders not on the server for nobody', () => {
    const problems = new Map([
      [1, { input: input(1), problem: { reason: 'not-listable', detail: 'no_data_folder', error: 'No data folder contains this file.' } }],
      [2, { input: input(2), problem: { reason: 'unknown', status: 404 } }],
      [3, { input: input(3), problem: { reason: 'thumbnail_failed', error: 'The thumbnail decoder `raw` failed on this file (out of memory).' } }],
      [4, { input: input(4), problem: { reason: 'unreachable', error: 'The server doesn’t see /home/bob.' } }],
    ]);
    const { unmount } = renderWithProviders(<HistoryRouter history={history}><ThumbnailNotice problems={problems}/></HistoryRouter>, { user: alice });
    // other people's files the server can't preview: not alice's problem, nor hers to fix
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    unmount();
    const with_missing = new Map([...problems, [5, { input: input(5), problem: { reason: 'missing_file' } }]]);
    const second = renderWithProviders(<HistoryRouter history={history}><ThumbnailNotice problems={with_missing} onCheckFiles={vi.fn()}/></HistoryRouter>, { user: alice });
    expect(within(screen.getByRole('status')).getByText(/1 thumbnail so far/)).toBeInTheDocument();
    expect(within(screen.getByRole('status')).getByRole('button', { name: 'Check files' })).toBeInTheDocument();
    second.unmount();
    // admins: the setup, and the decoders that fail (the unmounted folders are hidden from the list: no warning)
    renderWithProviders(<HistoryRouter history={history}><ThumbnailNotice problems={problems}/></HistoryRouter>, { user: { ...alice, is_admin: true } });
    const notice = screen.getByRole('status');
    expect(within(notice).getByText(/3 thumbnails so far/)).toBeInTheDocument();
    expect(within(notice).getByText(/HTTP 404 without saying why/)).toBeInTheDocument();
    expect(within(notice).getByText(/failed on this file \(out of memory\)/)).toBeInTheDocument();
    expect(within(notice).queryByText(/home\/bob/)).not.toBeInTheDocument();
  });

  test("where people don't open the server's folders, it doesn't read their inputs: runs send previews, no setup to fix", async () => {
    const cloud = { storage: { shared_folders: false, shared_paths: false } };
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(answer(403, { reason: 'not-listable', detail: 'no_data_folder', error: 'No data folder contains this file.' }));
    const { container, unmount } = renderWithProviders(<Thumbnail project="p" input={input(1)}/>, { siteConfig: cloud });
    fireEvent.error(container.querySelector('img'));
    expect(await screen.findByText('No preview')).toHaveAttribute('title', 'Runs send a preview when they use this input.');
    unmount();
    fetch.mockRestore();
    const problems = new Map([[1, { input: input(1), problem: { reason: 'not-listable', detail: 'no_data_folder' } }]]);
    renderWithProviders(<HistoryRouter history={history}><ThumbnailNotice problems={problems}/></HistoryRouter>, { user: { ...alice, is_admin: true }, siteConfig: cloud });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});

describe('the viewer', () => {
  test('previous and next, and the runs that used the input', async () => {
    stubApi({ 'GET /api/v1/inputs/1': { ...input(1), runs: [{ id: 11, project: 'p/sub', batch: 'nightly', commit: 'abcdef123456', branch: 'main', user: 'bob', origin: 'ci', created_date: '2026-11-01T10:00:00Z', deleted: false, is_failed: true }] } });
    const onIndexChange = vi.fn();
    const onClose = vi.fn();
    renderAt('inputs', '/p/inputs', <InputViewer project="p" count={3} item_at={i => inputs[i]} index={0} onIndexChange={onIndexChange} onClose={onClose}/>);
    expect(screen.getByRole('button', { name: 'Previous input' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next input' }));
    expect(onIndexChange).toHaveBeenCalledWith(1);
    // a dialog over the viewer has its own keys
    const over = document.body.appendChild(document.createElement('div'));
    over.setAttribute('role', 'alertdialog');
    act(() => { fireEvent.keyDown(over, { key: 'ArrowRight' }); fireEvent.keyDown(over, { key: 'PageDown' }); });
    expect(onIndexChange).toHaveBeenCalledTimes(1);
    over.remove();
    // (the page didn't follow: the viewer waits a bit for it, then people are still there)
    await act(() => new Promise(resolve => { setTimeout(resolve, 1100); }));
    act(() => { fireEvent.keyDown(document.body, { key: 'ArrowRight' }); });
    expect(onIndexChange.mock.calls).toEqual([[1], [1]]);
    const run = await screen.findByRole('link', { name: /abcdef12/ });
    expect(run).toHaveAttribute('href', '/p/sub/commit/abcdef123456?batch=nightly&filter=night%2Fstreet%2FIMG_0001.raw');
    expect(within(run).getByText('failed')).toBeInTheDocument();
    // the input's file opens in a new tab: a link (AnchorButton), not a <button> with an href
    const file = screen.getByRole('button', { name: 'File' });
    expect(file.tagName).toBe('A');
    expect(file).toHaveAttribute('href', '/api/v1/inputs/1/file?project=p');
    expect(file).toHaveAttribute('target', '_blank');
  });

  test('find inputs that look like this one, on servers with smart search', async () => {
    stubApi({ 'GET /api/v1/inputs/1': { ...input(1), runs: [] } });
    const onFindSimilar = vi.fn();
    renderAt('inputs', '/p/inputs', <InputViewer project="p" count={3} item_at={i => inputs[i]} index={0} onIndexChange={vi.fn()} onClose={vi.fn()} onFindSimilar={onFindSimilar}/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Find similar' }));
    expect(onFindSimilar).toHaveBeenCalledWith(inputs[0]);
  });

  test("no File where people don't open the server's folders: it doesn't read their inputs", async () => {
    stubApi({ 'GET /api/v1/inputs/1': { ...input(1), runs: [] } });
    renderAt('inputs', '/p/inputs', <InputViewer project="p" count={3} item_at={i => inputs[i]} index={0} onIndexChange={vi.fn()} onClose={vi.fn()}/>,
      { siteConfig: { storage: { shared_folders: false, shared_paths: false } } });
    expect(await screen.findByRole('button', { name: 'Next input' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'File' })).not.toBeInTheDocument();
  });

  test('what uses the input: its collections, the batches that ran it, and its latest runs, said to be partial', async () => {
    const run = n => ({ id: n, project: 'p', batch: 'nightly', commit: `abcdef12345${n}`, branch: 'main', user: 'bob', origin: 'ci', created_date: '2026-11-01T10:00:00Z', deleted: false, is_failed: false, missed: n === 1 ? [{ reason: 'too dark' }] : null });
    stubApi({ 'GET /api/v1/inputs/1': {
      ...input(1), runs: [run(1), run(2)], runs_count: 1234, runs_limit: 50,
      batches: [{ batch: 'nightly', project: 'p', runs: 1200, last_run_at: '2026-11-01T10:00:00Z', commit: 'abcdef123451', branch: 'main' }, { batch: 'tune', project: 'p/sub', runs: 34, last_run_at: '2026-10-01T10:00:00Z', commit: 'fedcba', branch: 'dev' }],
      collections: [{ id: 7, name: 'night/hard', project: 'p', latest_version: 3, versions: 2, in_latest: true }, { id: 8, name: 'old', project: 'p', latest_version: 2, versions: 1, in_latest: false }],
    } });
    renderAt('inputs', '/p/inputs', <InputViewer project="p" count={3} item_at={i => ({ ...inputs[i], runs: 1234 })} index={0} onIndexChange={vi.fn()} onClose={vi.fn()}/>);
    // only the full path: no database + path
    const about = screen.getByRole('complementary', { name: 'About this input' });
    expect(within(about).queryByText('In runs')).not.toBeInTheDocument();
    expect(about).toHaveTextContent('/data/captures/night/street/IMG_0001.raw');
    expect(within(about).getByText('Recent runs')).toBeInTheDocument();
    expect(await within(about).findByText('The 2 latest of 1,234 runs.')).toBeInTheDocument();
    // the one that isn't good enough stands out, amber
    expect(within(about).getByTitle('Misses its targets: too dark')).toHaveTextContent('Missed');
    const batches = within(about).getByRole('list', { name: 'Batches that ran it' });
    expect(within(batches).getByRole('link', { name: /nightly.*1,200 runs/ })).toHaveAttribute('href', '/p/commit/abcdef123451?batch=nightly&filter=night%2Fstreet%2FIMG_0001.raw');
    expect(within(batches).getByRole('link', { name: /tune.*p\/sub.*34 runs/ })).toHaveAttribute('href', expect.stringContaining('/p/sub/commit/fedcba'));
    const collections = within(about).getByRole('list', { name: 'Collections that have it' });
    expect(within(collections).getByRole('link', { name: 'night / hard' })).toHaveAttribute('href', '/p/collections/7');
    expect(within(collections).getByRole('link', { name: /old.*older versions/ })).toBeInTheDocument();
  });

  test('an input opened by its link, not in the list: its runs are a list there', async () => {
    const alone = { ...input(1), runs: [{ id: 11, project: 'p', batch: '@alice| night', commit: 'abcdef123456', branch: 'main', created_date: '2026-11-01T10:00:00Z' }], runs_count: 1 };
    stubApi({ 'GET /api/v1/inputs/1': alone });
    renderAt('inputs', '/p/inputs', <InputViewer project="p" count={1} item_at={() => alone} index={0} onIndexChange={vi.fn()} onClose={vi.fn()}/>);
    expect(runs_count(alone)).toBe(1);
    expect(runs_count(input(2))).toBe(3);
    expect(await screen.findByRole('link', { name: /abcdef12/ })).toHaveTextContent('alice 🏠 night');
    expect(screen.queryByText(/latest of/)).not.toBeInTheDocument();
  });

  test('what the input was made from, and what was made from it', async () => {
    const made = { ...input(9, { database: '/exports/alice/p/training', path: 'IMG_0001__gt.raw' }), runs: [],
      made_from: [
        { input: { id: 1, public_id: 'in1', database: '/data/captures', path: 'night/street/IMG_0001.raw', full_path: '/data/captures/night/street/IMG_0001.raw', name: 'IMG_0001.raw' },
          run: { id: 5, public_id: 'r5', project: 'p', commit: 'abcdef1234', batch: 'simulator', deleted: false },
          producer: { file: 'gt.raw', region: { name: 'face', crop: '1,2,3,4' } }, created_at: '2026-12-01T10:00:00Z' },
        { hidden: true, created_at: '2026-11-01T10:00:00Z' },
      ],
      used_to_make: { count: 0, inputs: [] } };
    stubApi({ 'GET /api/v1/inputs/9': made });
    renderAt('inputs', '/p/inputs', <InputViewer project="p" count={1} item_at={() => made} index={0} onIndexChange={vi.fn()} onClose={vi.fn()}/>);
    const from = await screen.findByRole('list', { name: 'Made from' });
    expect(within(from).getByRole('link', { name: /IMG_0001\.raw/ })).toHaveAttribute('href', '/p/inputs?input=night/street/IMG_0001.raw&in=/data/captures');
    const run = within(from).getByRole('link', { name: /abcdef12/ });
    expect(run).toHaveAttribute('href', expect.stringMatching(/^\/p\/commit\/abcdef1234\?batch=simulator/));
    expect(run).toHaveTextContent('its gt.raw · region face');
    expect(from).toHaveTextContent("1 run of projects you don't see");
    expect(screen.queryByRole('list', { name: 'Used to make' })).not.toBeInTheDocument();
  });

  test('what was made from an input', async () => {
    const source = { ...input(1), runs: [], made_from: [],
      used_to_make: { count: 7, inputs: [{ id: 9, public_id: 'in9', database: '/exports/x', path: 'a__gt.raw', full_path: '/exports/x/a__gt.raw', name: 'a__gt.raw' }] } };
    stubApi({ 'GET /api/v1/inputs/1': source });
    renderAt('inputs', '/p/inputs', <InputViewer project="p" count={1} item_at={() => source} index={0} onIndexChange={vi.fn()} onClose={vi.fn()}/>);
    const used = await screen.findByRole('list', { name: 'Used to make' });
    expect(within(used).getByRole('link', { name: 'a__gt.raw' })).toHaveAttribute('href', '/p/inputs?input=a__gt.raw&in=/exports/x');
    expect(screen.getByText(/The 1 latest of 7 inputs/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Made from' })).not.toBeInTheDocument();
  });

  test('a server busy making other thumbnails is asked again, and is not a format without a decoder', async () => {
    vi.useFakeTimers();
    try {
      stubApi({
        'GET /api/v1/inputs/1/thumbnail': () => [503, { reason: 'busy' }],
        'GET /api/v1/inputs/1': { ...input(1), runs: [] },
      });
      // <img>s only tell that they failed
      const asked = [];
      vi.stubGlobal('Image', class extends EventTarget {
        set src(url) {
          asked.push(url);
          queueMicrotask(() => this.dispatchEvent(new Event('error')));
        }
      });
      const wait = ms => act(() => vi.advanceTimersByTimeAsync(ms));
      renderAt('inputs', '/p/inputs', <InputViewer project="p" count={1} item_at={() => input(1)} index={0} onIndexChange={vi.fn()} onClose={vi.fn()}/>);
      await wait(100);
      expect(asked).toEqual(['/api/v1/inputs/1/thumbnail?project=p&size=1024']);
      expect(screen.getByLabelText('Loading the image')).toBeInTheDocument();
      expect(screen.queryByText(/has no decoder/)).not.toBeInTheDocument();
      await wait(1000);
      expect(asked.at(-1)).toBe('/api/v1/inputs/1/thumbnail?project=p&size=1024&attempt=1');
      // still busy after a few times: it says so
      for (const delay of [2000, 3000, 4000, 100]) await wait(delay);
      expect(asked).toHaveLength(5);
      expect(screen.getByText('No preview yet')).toBeInTheDocument();
      expect(screen.getByText(/busy making thumbnails/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  test('audio, text and folder inputs open in the viewers of their kind', async () => {
    const items = [
      input(1, { path: 'calls/0001.wav', name: '0001.wav' }),
      input(2, { path: 'tasks/refund.json', name: 'refund.json' }),
      input(3, { path: 'slices/indoor', name: 'indoor' }),
    ];
    stubApi({
      'GET /api/v1/inputs/1': { ...items[0], runs: [], file_url: '/s/data/calls/0001.wav', size: 1000 },
      'GET /api/v1/inputs/2': { ...items[1], runs: [], file_url: '/s/data/tasks/refund.json', size: 30 },
      'GET /s/data/tasks/refund.json': { answer: 'yes' },
      'GET /api/v1/inputs/3': { ...items[2], runs: [], file_url: '/s/data/slices/indoor', is_folder: true, files_truncated: false, files: [
        { name: 'labels.json', size: 20, url: '/s/data/slices/indoor/labels.json' },
        { name: 'images/a.png', size: 2000, url: '/s/data/slices/indoor/images/a.png' },
      ] },
    });
    const view = index => <InputViewer project="p" count={3} item_at={i => items[i]} index={index} onIndexChange={vi.fn()} onClose={vi.fn()}/>;
    let shown_view = renderAt('inputs', '/p/inputs', view(0));
    // the audio viewer, on the file browser's URL
    expect(await screen.findByLabelText('Play 0001.wav')).toHaveAttribute('src', '/s/data/calls/0001.wav');
    expect(screen.getByRole('button', { name: 'File' })).toHaveAttribute('href', '/s/data/calls/0001.wav');
    expect(screen.queryByText(/full screen/)).not.toBeInTheDocument();
    // a text file
    shown_view.unmount();
    shown_view = renderAt('inputs', '/p/inputs', view(1));
    expect(await screen.findByText('1 line')).toBeInTheDocument();
    // a folder: its files, the first image shown first
    shown_view.unmount();
    renderAt('inputs', '/p/inputs', view(2));
    const shown = await screen.findByRole('combobox', { name: 'File shown' });
    expect(shown).toHaveValue('images/a.png');
    expect(within(shown).getAllByRole('option').map(option => option.textContent)).toEqual(['labels.json', 'images/a.png']);
    expect(screen.getByRole('button', { name: 'Folder' })).toHaveAttribute('href', '/s/data/slices/indoor/');
  });

  test('the files that come with the input', async () => {
    stubApi({ 'GET /api/v1/inputs/1': { ...input(1), runs: [], sidecars: [{ name: 'IMG_0001.imgprops', size: 2048, url: '/s/data/night/street/IMG_0001.imgprops' }] } });
    renderAt('inputs', '/p/inputs', <InputViewer project="p" count={3} item_at={i => inputs[i]} index={0} onIndexChange={vi.fn()} onClose={vi.fn()}/>);
    const sidecar = await screen.findByRole('link', { name: /IMG_0001\.imgprops/ });
    expect(sidecar).toHaveAttribute('href', '/s/data/night/street/IMG_0001.imgprops');
    expect(within(sidecar).getByText('2.0 KB')).toBeInTheDocument();
  });
});
