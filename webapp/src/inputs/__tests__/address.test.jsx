/**
 * The address of an opened input (address.js, opened.jsx): its path, readable; ids of older links; several databases
 * with the same path; inputs that aren't in the list.
 * Run with: cd webapp && npm test -- address
 */
import { act, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router';

import { RouteMatch, history } from '../../routing/router';
import { route_paths } from '../../routing/route_paths';
import { updateSelected } from '../../routing/selection';
import { renderWithProviders } from '../../test-utils';
import { input_address, input_link, parse_address } from '../address';
import { setPathMappings } from '../../utils/paths';
import InputsPage from '../InputsPage';
import CollectionPage from '../CollectionPage';
import { collection_part } from '../collections/__tests__/answers';
import './viewerCode';

// the image viewer needs a canvas, that jsdom doesn't have: inputPicture.test.jsx checks what it's given
vi.mock('../InputImage', () => ({ default: () => null }));

const public_id = 'abcdefgh234567xy';
const street = { id: 1, public_id, database: '/data/street', path: 'night/a.png', name: 'a.png', full_path: '/data/street/night/a.png', runs: 2 };
const other = { ...street, id: 2, public_id: 'bbbbbbbbbbbbbbbb', database: 's3://frames/v2', full_path: 's3://frames/v2/night/a.png' };

describe('the address', () => {
  // what the page reads back from the link
  const back = link => parse_address(Object.fromEntries(new URLSearchParams(link.split('?')[1])));

  test('the path, readable; the database when others have the path, or may', () => {
    expect(input_link('a/b', street, [])).toBe('/a/b/inputs?input=night/a.png');
    expect(input_link('a/b', street, [other])).toBe('/a/b/inputs?input=night/a.png&in=/data/street');
    expect(input_link('a/b', other)).toBe('/a/b/inputs?input=night/a.png&in=s3://frames/v2');
    // projects that don't share their inputs: the same database and path, twice
    expect(input_link('p', street, [{ id: 3, database: '/data/street' }])).toBe(`/p/inputs?input=${public_id}`);
    // a run's input, from servers that only say its id
    expect(input_link('p', { public_id })).toBe(`/p/inputs?input=${public_id}`);
    // a region of it, in a collection
    expect(input_address({ ...street, region: { type: 'bbox', x: 1, y: 2, w: 3, h: 4 } }, [])).toEqual({ input: 'night/a.png', in: '', region: '1,2,3,4' });
    expect(input_address({ ...street, region: { type: 'interval', start: 12.4, end: 15 } }, []).region).toBe('12.4-15s');
  });

  test("an id or a path: never the other one, whatever the path", () => {
    for (const id of ['12', '0', public_id]) expect(parse_address({ input: id })).toMatchObject({ id });
    const paths = ['night/a.png', '0042', '12', public_id, './a.png', '././x', '', '.', './', 'a b/ü+&=?#%2F.png', 's3://x', "it's.png", 'A,B:C.png'];
    for (const path of paths) for (const database of ['/data', '', '.', './', '12', 's3://b/k'])
      for (const same_path of [undefined, [{ database: '/elsewhere' }]])
        expect(back(input_link('p', { ...street, path, database }, same_path)), `${path} in ${database}`).toEqual({ path, database, region: '' });
    expect(input_link('p', { ...street, path: '0042' }, [])).toBe('/p/inputs?input=./0042');
    // nothing opened, and what isn't text
    for (const query of [{}, { input: '' }, { input: ['a', 'b'] }]) expect(parse_address(query)).toBe(null);
  });

  test('a path people pasted: between quotes, or as Windows writes it', () => {
    expect(parse_address({ input: '"/data/night/1.png"' }).path).toBe('/data/night/1.png');
    setPathMappings([['\\\\nas\\data', '/data']]);
    try {
      expect(parse_address({ input: '"\\\\nas\\data\\night\\1.png"' }).path).toBe('/data/night/1.png');
    } finally {
      setPathMappings([]);
    }
    // a name can have these
    expect(parse_address({ input: 'a\\b "c".png' }).path).toBe('a\\b "c".png');
  });
});

describe('opening', () => {
  let calls;
  // `rows`: the project's inputs; `listed`: those of the list shown
  const open = (url, { rows = [street], listed = rows, collection } = {}) => {
    calls = [];
    const answers = async address => {
      const { pathname, searchParams } = new URL(address, 'http://localhost');
      calls.push(address);
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
      if (pathname === '/api/v1/inputs/by-path') {
        const found = rows.filter(i => i.path === searchParams.get('path') && [null, i.database].includes(searchParams.get('database')));
        return found.length ? json({ inputs: found }) : json({ error: 'No run of p used this input', reason: 'input_not_found' }, 404);
      }
      const id = /^\/api\/v1\/inputs\/([^/]+)$/.exec(pathname)?.[1];
      if (id) {
        const input = rows.find(i => String(i.id) === id || i.public_id === id);
        return input ? json({ ...input, runs: [], same_path: rows.filter(i => i !== input && i.path === input.path) }) : json({ reason: 'input_not_found' }, 404);
      }
      if (pathname === '/api/v1/inputs') return json({ inputs: listed, total: listed.length, databases: [], folders: [] });
      if (collection && pathname === '/api/v1/collections/7') return json(collection);
      if (collection && pathname === '/api/v1/collections/7/inputs') return json({ inputs: listed, total: listed.length });
      if (collection_part(address)) return json(collection_part(address));
      if (pathname.endsWith('/annotations')) return json({ annotations: [], sets: [] });
      return json({});
    };
    vi.stubGlobal('fetch', vi.fn(answers));
    history.replace(url);
    const [route, Page, params] = collection ? ['collection', CollectionPage, { project_id: 'p', collection_id: '7' }] : ['inputs', InputsPage, { project_id: 'p' }];
    renderWithProviders(<HistoryRouter history={history}><RouteMatch match={{ path: route_paths[route], url: url.split('?')[0], params }}><Page/></RouteMatch></HistoryRouter>,
      { user: { is_logged: true, user_id: 1, user_name: 'alice' } });
  };
  const search = () => window.location.search;
  const by_path = () => calls.filter(url => url.includes('/by-path'));
  afterEach(() => vi.unstubAllGlobals());

  test('an input that is not in the list (other filters): one request, and the tab says its name', async () => {
    open('/p/inputs?q=day&input=night/a.png', { listed: [] });
    expect(await screen.findByRole('dialog', { name: /^a\.png/ })).toBeInTheDocument();
    expect(by_path()).toEqual(['/api/v1/inputs/by-path?project=p&path=night%2Fa.png']);
    expect(document.title).toBe('a.png · Inputs · p');
    expect(search()).toBe('?q=day&input=night/a.png');
  });

  test('from the grid: at once, then the shortest address that is right', async () => {
    open('/p/inputs');
    fireEvent.click(await screen.findByRole('gridcell', { name: 'a.png' }));
    expect(search()).toBe('?input=night/a.png&in=/data/street');
    await screen.findByRole('dialog', { name: /^a\.png/ });
    await waitFor(() => expect(search()).toBe('?input=night/a.png'));
    expect(by_path()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Close the viewer' }));
    await waitFor(() => expect(search()).toBe(''));
  });

  // bug: the address of the one on the way, made shorter, took them back to it
  test('three times Page Down at once: three inputs further, and there', async () => {
    const names = ['a', 'b', 'c', 'd', 'e'];
    open('/p/inputs', { rows: names.map((name, i) => ({ ...street, id: i + 1, public_id: undefined, path: `night/${name}.png`, name: `${name}.png` })) });
    fireEvent.click(await screen.findByRole('link', { name: 'a.png' }));
    await screen.findByRole('dialog', { name: /^a\.png/ });
    await waitFor(() => expect(calls.some(url => url.startsWith('/api/v1/inputs/2?'))).toBe(true));
    await waitFor(() => expect(search()).toBe('?input=night/a.png'));
    act(() => { for (let n = 0; n < 3; n++) fireEvent.keyDown(screen.getByRole('dialog'), { key: 'PageDown' }); });
    await screen.findByRole('dialog', { name: /^d\.png/ });
    await waitFor(() => expect(search()).toBe('?input=night/d.png'));
  });

  // bug: opening replaced the address, Back left the page
  test('Back closes the viewer, whichever input people went to; the name opens it too', async () => {
    open('/p/inputs?q=night', { rows: [street, { ...street, id: 2, public_id: undefined, path: 'night/b.png', name: 'b.png' }] });
    const name = await screen.findByRole('link', { name: 'a.png' });
    expect(name).toHaveAttribute('href', expect.stringContaining('/p/inputs?input=night/a.png'));
    fireEvent.click(name);
    await screen.findByRole('dialog', { name: /^a\.png/ });
    fireEvent.click(await screen.findByRole('button', { name: /^Next/ }));
    await screen.findByRole('dialog', { name: /^b\.png/ });
    history.back();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(search()).toBe('?q=night');
  });

  // bug: closing left a step, the next Back did nothing visible
  test.each([['the Inputs page', '/p/inputs?q=night', undefined], ['a collection', '/p/collections/7?q=night', { id: 7, name: 'hard', project: 'p', latest_version: 1, version: { version: 1 }, versions: [{ version: 1 }], count: 2 }]])(
    'from %s, closing goes back, wherever people went in it: the next Back leaves the page', async (_, url, collection) => {
      const go = vi.spyOn(window.history, 'go');
      const rows = [street, { ...street, id: 2, public_id: undefined, path: 'night/b.png', name: 'b.png' }];
      open(url, { rows, collection });
      fireEvent.click(await screen.findByRole('link', { name: 'a.png' }));
      await screen.findByRole('dialog', { name: /^a\.png/ });
      fireEvent.click(await screen.findByRole('button', { name: /^Next/ }));
      await screen.findByRole('dialog', { name: /^b\.png/ });
      // the address was made shorter meanwhile: it's still the same step
      await waitFor(() => expect(search()).toBe('?q=night&input=night/b.png'));
      // twice before the browser went back: once
      const close = screen.getByRole('button', { name: 'Close the viewer' });
      fireEvent.click(close);
      fireEvent.click(close);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect([search(), go.mock.calls]).toEqual(['?q=night', [[-1]]]);
      // the tile they were on has the focus
      await waitFor(() => expect(screen.getByRole('gridcell', { name: 'b.png' })).toHaveFocus());
      go.mockRestore();
    });

  test('a filter changed under the viewer, or a link opened it: closing keeps the page as it is', async () => {
    const go = vi.spyOn(window.history, 'go');
    open('/p/inputs');
    fireEvent.click(await screen.findByRole('link', { name: 'a.png' }));
    await screen.findByRole('dialog', { name: /^a\.png/ });
    await waitFor(() => expect(search()).toBe('?input=night/a.png'));
    act(() => updateSelected({ q: 'night' }, { replace: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Close the viewer' }));
    expect(search()).toBe('?q=night');
    cleanup();
    open('/p/inputs?q=night&input=night/a.png');
    await screen.findByRole('dialog', { name: /^a\.png/ });
    fireEvent.click(await screen.findByRole('button', { name: 'Close the viewer' }));
    expect(search()).toBe('?q=night');
    expect(go).not.toHaveBeenCalled();
    go.mockRestore();
  });

  test('older links with an id, public or not: they open, and show the path', async () => {
    open(`/p/inputs?input=${public_id}`, { rows: [street, other], listed: [] });
    await screen.findByRole('dialog', { name: /^a\.png/ });
    await waitFor(() => expect(search()).toBe('?input=night/a.png&in=/data/street'));
  });

  test('an integer id', async () => {
    open('/p/inputs?input=1');
    await screen.findByRole('dialog', { name: /^a\.png/ });
    await waitFor(() => expect(search()).toBe('?input=night/a.png'));
  });

  test('several databases have the path: people choose, also when the list has only one of them', async () => {
    open('/p/inputs?input=night/a.png', { rows: [street, other], listed: [street] });
    const dialog = await screen.findByRole('dialog', { name: /Which input/ });
    expect(screen.queryByRole('dialog', { name: /^a\.png/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('menuitem', { name: /s3:\/\/frames\/v2/ }));
    expect(await screen.findByRole('dialog', { name: /^a\.png/ })).toBeInTheDocument();
    expect(search()).toBe('?input=night/a.png&in=s3://frames/v2');
    expect(await screen.findByText(full_text('s3://frames/v2/night/a.png'))).toBeInTheDocument();
  });

  test('gone, or of a project people do not see: the same answer by path and by id', async () => {
    for (const input of ['night/other.png', 'cccccccccccccccc']) {
      open(`/p/inputs?input=${input}`);
      expect((await screen.findAllByText(input)).at(-1).parentElement).toHaveTextContent(`This project has no input ${input}, or you don't see it.`);
      expect(screen.queryByRole('dialog')).toBeNull();
      vi.unstubAllGlobals();
    }
  });

  test("a collection's regions: the one that was opened, not the first of its input", async () => {
    const region = x => ({ type: 'bbox', x, y: 0, w: 10, h: 10, image_width: 100, image_height: 100, annotation: { labels: [`car ${x}`] } });
    const listed = [0, 50].map((x, position) => ({ ...street, position, region: region(x) }));
    const collection = { id: 7, name: 'cars', project: 'p', latest_version: 1, size: 2, versions: [{ version: 1, size: 2 }], version: { version: 1, size: 2 } };
    open('/p/collections/7?input=night/a.png&region=50,0,10,10', { listed, collection });
    const viewer = await screen.findByRole('dialog', { name: 'a.png, 2 of 2' });
    expect(viewer).toHaveTextContent('cars@1 · car 50');
    expect(document.title).toBe('a.png · cars · p');
    fireEvent.click(within(viewer).getByRole('button', { name: 'Previous input' }));
    await screen.findByRole('dialog', { name: 'a.png, 1 of 2' });
    await waitFor(() => expect(search()).toBe('?input=night/a.png&region=0,0,10,10'));
  });
});

const full_text = text => (_, element) => element?.tagName === 'CODE' && element.textContent === text;
