/**
 * The filters of the Inputs page, by folder and metadata: in the address, and asked to the server.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/inputsMetadata
 */
import { screen, fireEvent, waitFor, within } from '@testing-library/react';

import { is_text, set_meta_text, is_range, parse_meta } from '../api';
import InputsPage from '../InputsPage';
import { copyWithToast } from '../../utils/clipboard';
import { usePrefsStore } from '../../stores/prefs';
import { inputs, stubApi, renderAt, query_of, inputs_answer } from './server';
import './viewerCode';

vi.mock('../../utils/clipboard', async original => ({ ...await original(), copyWithToast: vi.fn() }));

describe('filters of the Inputs page', () => {
  test('lists the inputs, filters by folder, metadata and search in the URL', async () => {
    const calls = stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs?folder=%2Fdata%2Fcaptures%2Fnight', <InputsPage/>);
    expect(await screen.findByRole('gridcell', { name: 'IMG_0001.raw' })).toBeInTheDocument();
    expect(calls.find(c => c.url.startsWith('/api/v1/inputs?') && !c.url.includes('facets=folders')).url).toContain('folder=%2Fdata%2Fcaptures%2Fnight');

    // a tree from the folder every input is in, by its full path, asked without the folder filter
    const folders = screen.getByRole('navigation', { name: 'Folders' });
    const root = await within(folders).findByTitle('Show the inputs of every folder of /data/captures/night');
    expect(root).toHaveAttribute('aria-pressed', 'false');
    expect(calls.find(c => c.url.includes('facets=folders')).url).not.toContain('folder=');
    // the arrow looks inside a folder: its subfolders are asked for, the inputs shown don't change
    fireEvent.click(within(folders).getByRole('button', { name: 'Show the folders in street' }));
    await waitFor(() => expect(calls.some(c => c.url.includes('facets=folders') && c.url.includes('folder=%2Fdata%2Fcaptures%2Fnight%2Fstreet'))).toBe(true));
    expect(query_of().folder).toBe('/data/captures/night');
    expect(within(folders).getByRole('button', { name: 'Hide the folders in street' })).toHaveAttribute('aria-expanded', 'true');
    // its name shows its inputs; the tree stays where it is
    fireEvent.click(within(folders).getByTitle('Show the inputs in /data/captures/night/street'));
    await waitFor(() => expect(query_of().folder).toBe('/data/captures/night/street'));
    expect(await within(folders).findByTitle('Show the inputs in /data/captures/night/street')).toHaveAttribute('aria-pressed', 'true');
    expect(root).toBeInTheDocument();
    // the filter is also a tag next to the count
    expect(screen.getByTitle('In /data/captures/night/street')).toBeInTheDocument();
    fireEvent.click(root);
    await waitFor(() => expect(query_of().folder).toBeUndefined());
    expect(root).toHaveAttribute('aria-pressed', 'true');
    // where each input is, from the folder shown
    expect(await screen.findByRole('gridcell', { name: 'IMG_0001.raw' })).toHaveTextContent('street');

    fireEvent.click(within(screen.getByRole('region', { name: 'Metadata' })).getByRole('checkbox', { name: /rain/ }));
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ weather: ['rain'] }));
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Metadata' })).findByRole('checkbox', { name: /snow/ }));
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ weather: ['rain', 'snow'] }));

    fireEvent.click(screen.getByRole('switch', { name: 'Hide inputs whose runs were deleted' }));
    await waitFor(() => expect(query_of().live).toBe('0'));

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search inputs' }), { target: { value: 'IMG_0001' } });
    await waitFor(() => expect(query_of().q).toBe('IMG_0001'));
  });

  test('metadata: numbers as a range over their histogram, true/false, a search in many values', async () => {
    const histogram = [{ start: 100, end: 255, count: 3 }, { start: 255, end: 410, count: 0 }, { start: 410, end: 565, count: 2 }];
    const metadata = [
      { key: 'iso', count: 5, distinct: 6, type: 'number', min: 100, max: 565, integers: true, histogram, values: [{ value: '100', count: 3 }] },
      { key: 'hdr', count: 6, distinct: 2, type: 'boolean', values: [{ value: 'false', count: 4 }, { value: 'true', count: 2 }] },
      { key: 'scene', count: 6, distinct: 240, type: 'string', values: Array.from({ length: 20 }, (_, i) => ({ value: `street-${i}`, count: 1 })) },
    ];
    const calls = stubApi({
      'GET /api/v1/inputs/metadata-values': { key: 'scene', count: 1, distinct: 1, type: 'string', values: [{ value: 'tunnel-015', count: 16 }] },
      'GET /api/v1/inputs?': inputs_answer(inputs, { metadata }),
      'GET /api/v1/collections': { collections: [] },
    });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const region = await screen.findByRole('region', { name: 'Metadata' });
    // a bin of the histogram: its range, the integers in it
    fireEvent.click(await within(region).findByRole('button', { name: '100 to 254: 3 inputs' }));
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ iso: { min: 100, max: 254 } }));
    expect(await screen.findByText('iso 100 to 254')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Clear the range of iso' }));
    await waitFor(() => expect(query_of().meta).toBeUndefined());
    // typed bounds, the other left open
    const at_least = await within(screen.getByRole('region', { name: 'Metadata' })).findByRole('textbox', { name: 'iso at least' });
    fireEvent.change(at_least, { target: { value: '200' } });
    fireEvent.blur(at_least);
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ iso: { min: 200, max: null } }));
    expect(calls.at(-1).url).toContain(`meta=${encodeURIComponent('{"iso":{"min":200,"max":null}}')}`);

    // true/false
    expect(await within(await screen.findByRole('region', { name: 'Metadata' })).findByRole('checkbox', { name: /True/ })).toBeInTheDocument();

    // more values than listed: a search on the server, with the page's filters
    fireEvent.click(within(await screen.findByRole('region', { name: 'Metadata' })).getByRole('button', { name: /^scene/ }));
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search the values of scene' }), { target: { value: 'tunnel' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: /tunnel-015/ }));
    const search = calls.find(c => c.url.startsWith('/api/v1/inputs/metadata-values'));
    expect(search.url).toContain('key=scene');
    expect(search.url).toContain('search=tunnel');
    expect(search.url).toContain(`meta=${encodeURIComponent('{"iso":{"min":200,"max":null}}')}`);
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ iso: { min: 200, max: null }, scene: ['tunnel-015'] }));
  });

  test('metadata: a filter on text in the URL, none without a word', () => {
    expect(parse_meta('{"scene":{"text":" tunnel -rain "}}')).toEqual({ scene: { text: 'tunnel -rain' } });
    // while people type: no filter yet, like on the server
    for (const text of ['', ' - ', '"', '""', '-"', 3]) expect(parse_meta({ scene: { text } })).toEqual({});
    expect(parse_meta({ scene: { text: '-r' }, sensor: { text: 'a-' } })).toEqual({ scene: { text: '-r' }, sensor: { text: 'a-' } });
    expect([is_text({ text: 'a' }), is_range({ text: 'a' }), is_text(['a']), is_text({ min: 1 })]).toEqual([true, false, false, false]);
    expect(set_meta_text({ scene: ['a'], iso: ['1'] }, 'scene', 'b')).toEqual({ scene: { text: 'b' }, iso: ['1'] });
    expect(set_meta_text({ scene: { text: 'b' } }, 'scene', '')).toEqual({});
  });

  test('metadata: typing keeps the inputs whose value has the words, ticking values replaces it', async () => {
    const scenes = names => names.map(value => ({ value, count: 2 }));
    const metadata = [
      { key: 'scene', count: 16, distinct: 8, type: 'string', values: scenes(['street', 'tunnel', 'tunnel exit', 'park', 'beach', 'indoor', 'snow', 'fog']) },
      { key: 'weather', count: 16, distinct: 3, type: 'string', values: scenes(['rain', 'snow', 'sun']) },
    ];
    const calls = stubApi({
      'GET /api/v1/inputs/metadata-values': { key: 'scene', count: 4, distinct: 2, type: 'string', values: scenes(['tunnel', 'tunnel exit']) },
      'GET /api/v1/inputs?': inputs_answer(inputs, { metadata }),
      'GET /api/v1/collections': { collections: [] },
    });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const meta = () => query_of().meta && JSON.parse(query_of().meta);
    const box = await screen.findByRole('searchbox', { name: 'Search the values of scene' });
    // a few values: ticking them is enough
    expect(screen.queryByRole('searchbox', { name: 'Search the values of weather' })).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'tunnel ' } });
    await waitFor(() => expect(meta()).toEqual({ scene: { text: 'tunnel' } }));
    expect(await screen.findByText('scene contains "tunnel"')).toBeInTheDocument();
    expect(calls.some(c => c.url.includes(`meta=${encodeURIComponent('{"scene":{"text":"tunnel"}}')}`))).toBe(true);
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /park/ })).not.toBeInTheDocument());
    // a value it found: the filter is the value, the box keeps its text to tick others
    fireEvent.click(screen.getByRole('checkbox', { name: /tunnel exit/ }));
    await waitFor(() => expect(meta()).toEqual({ scene: ['tunnel exit'] }));
    expect(box).toHaveValue('tunnel ');
    // none ticked anymore: the text again
    fireEvent.click(await screen.findByRole('checkbox', { name: /tunnel exit/, checked: true }));
    await waitFor(() => expect(meta()).toEqual({ scene: { text: 'tunnel' } }));
    // the ticked value's tag, removed above the grid: the box doesn't keep a text that filters nothing
    fireEvent.click(await screen.findByRole('checkbox', { name: /tunnel exit/ }));
    fireEvent.click(within((await screen.findByText('scene tunnel exit')).closest('.bp6-tag')).getByRole('button'));
    await waitFor(() => expect(box).toHaveValue(''));
    expect(meta()).toBeUndefined();
    fireEvent.change(box, { target: { value: 'tunnel' } });
    await waitFor(() => expect(meta()).toEqual({ scene: { text: 'tunnel' } }));
    // cleared from the tag above the grid
    fireEvent.click(within((await screen.findByText('scene contains "tunnel"')).closest('.bp6-tag')).getByRole('button'));
    await waitFor(() => expect(meta()).toBeUndefined());
    await waitFor(() => expect(box).toHaveValue(''));
  });

  test('metadata: a value per input (capture ids) is only searched, the values ticked stay to be removed', async () => {
    const ids = n => Array.from({ length: Math.min(n, 20) }, (_, i) => ({ value: `cap-${i}`, count: 1 }));
    const metadata = [
      { key: 'capture', count: 240, distinct: 240, type: 'string', values: ids(240) },
      // all their values are listed: ticked like others
      { key: 'station', count: 4, distinct: 4, type: 'string', values: ids(4) },
      // most are different, not all
      { key: 'scene', count: 241, distinct: 240, type: 'string', values: ids(240).map((v, i) => i ? v : { ...v, count: 2 }) },
    ];
    stubApi({
      'GET /api/v1/inputs/metadata-values': { key: 'capture', count: 1, distinct: 1, type: 'string', values: [{ value: 'cap-137', count: 1 }] },
      'GET /api/v1/inputs?': inputs_answer(inputs, { metadata }),
      'GET /api/v1/collections': { collections: [] },
    });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const region = () => screen.findByRole('region', { name: 'Metadata' });
    const key = async name => within((await within(await region()).findByRole('button', { name })).closest('.qa-meta-key'));
    fireEvent.click(await within(await region()).findByRole('button', { name: /^capture/ }));
    expect((await key(/^capture/)).getByText('Each input has its own value: search them above')).toBeInTheDocument();
    expect((await key(/^capture/)).queryByRole('checkbox')).not.toBeInTheDocument();
    expect((await key(/^capture/)).queryByRole('button', { name: /more$/ })).not.toBeInTheDocument();
    expect((await key(/^station/)).getAllByRole('checkbox')).toHaveLength(4);
    fireEvent.click((await key(/^scene/)).getByRole('button', { name: /^scene/ }));
    expect((await key(/^scene/)).getAllByRole('checkbox')).toHaveLength(5);

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the values of capture' }), { target: { value: '137' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: /cap-137/ }));
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ capture: ['cap-137'] }));
    // not among the 20 the server lists: shown without the search, to remove it. Its name has no count then: until the
    // typing pauses, the search's answer still shows, "cap-137 1"
    fireEvent.change(await screen.findByRole('searchbox', { name: 'Search the values of capture' }), { target: { value: '' } });
    await waitFor(async () => expect((await key(/^capture/)).getByRole('checkbox', { name: 'cap-137' })).toBeChecked());
    expect((await key(/^capture/)).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click((await key(/^capture/)).getByRole('checkbox', { name: 'cap-137' }));
    await waitFor(() => expect(query_of().meta).toBeUndefined());
  });

  test('metadata: numbers written as text get a range, on a log scale when they span decades', async () => {
    usePrefsStore.setState({ metadataScales: {} });
    const log_histogram = Array.from({ length: 20 }, (_, i) => ({ start: 100 * 2 ** (i / 20 * 6), end: 100 * 2 ** ((i + 1) / 20 * 6), count: i % 4 ? 0 : 2 }));
    log_histogram[0].start = 100;
    log_histogram[19].end = 6400;
    const histogram = Array.from({ length: 20 }, (_, i) => ({ start: 100 + i * 315, end: 100 + (i + 1) * 315, count: i < 2 ? 5 : 0 }));
    const metadata = [
      { key: 'iso', count: 10, distinct: 7, type: 'number', numbers_as_text: true, min: 100, max: 6400, integers: true, histogram, log_histogram, values: [{ value: '800', count: 3 }] },
    ];
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(inputs, { metadata }), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const region = await screen.findByRole('region', { name: 'Metadata' });
    // guessed from its name: log
    expect(await within(region).findByRole('group', { name: 'Histogram of iso, log scale' })).toBeInTheDocument();
    expect(within(region).getByTitle(/written as text/)).toBeInTheDocument();
    // a log bin: the integers in it
    fireEvent.click(within(region).getByRole('button', { name: '100 to 123: 2 inputs' }));
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ iso: { min: 100, max: 123 } }));
    // back to linear: remembered for the project's key (the sidebar is drawn again with the new filters)
    const again = await screen.findByRole('region', { name: 'Metadata' });
    fireEvent.click(await within(again).findByRole('radio', { name: 'Linear' }));
    expect(await within(again).findByRole('group', { name: 'Histogram of iso' })).toBeInTheDocument();
    expect(usePrefsStore.getState().metadataScales).toEqual({ p: { iso: 'linear' } });
    // the guess again: nothing to remember
    fireEvent.click(within(again).getByRole('radio', { name: 'Log' }));
    expect(usePrefsStore.getState().metadataScales).toEqual({ p: {} });
  });

  test('open an input from its tile, sort by a metadata key, copy the folder', async () => {
    const metadata = [
      { key: 'iso', count: 6, distinct: 6, type: 'number', min: 100, max: 565, integers: true, histogram: [{ start: 100, end: 565, count: 6 }], values: [] },
      { key: 'sensor', count: 6, distinct: 1, type: 'string', values: [{ value: 'imx', count: 6 }] },
    ];
    const calls = stubApi({ 'GET /api/v1/inputs?': inputs_answer(inputs, { metadata }), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    fireEvent.click(await screen.findByRole('gridcell', { name: 'IMG_0002.raw' }));
    await waitFor(() => expect(query_of().input).toBe('night/street/IMG_0002.raw'));
    expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Close the viewer' }));
    await waitFor(() => expect(query_of().input).toBeUndefined());

    // the keys that tell inputs apart, both ways
    const sort = screen.getByRole('combobox', { name: 'Sort by' });
    expect(within(sort).getAllByRole('option').map(o => o.textContent)).toEqual(['Last used', 'Newest', 'Recorded last', 'Modified last', 'File owner', 'Most runs', 'Path, A to Z', 'Path, Z to A', 'File name', 'iso, lowest first', 'iso, highest first']);
    fireEvent.change(sort, { target: { value: 'meta_desc:iso' } });
    await waitFor(() => expect(query_of().sort).toBe('meta_desc:iso'));
    await waitFor(() => expect(calls.some(c => c.url.includes('sort=meta_desc%3Aiso'))).toBe(true));
    // the previous inputs stay while the next ones load: no skeletons
    expect(screen.getByRole('gridcell', { name: 'IMG_0001.raw' })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: "Copy the folder's path" }));
    expect(copyWithToast).toHaveBeenCalledWith('/data/captures/night', expect.objectContaining({ what: 'the folder' }));
  });

  test('metadata: leave values out, invert, clear', async () => {
    const calls = stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const metadata = () => screen.findByRole('region', { name: 'Metadata' });
    fireEvent.click(await within(await metadata()).findByRole('button', { name: 'Leave out weather rain' }));
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ weather: { not: ['rain'] } }));
    await waitFor(() => expect(calls.some(c => c.url.includes('facets=0') && c.url.includes(`meta=${encodeURIComponent('{"weather":{"not":["rain"]}}')}`))).toBe(true));
    expect(await screen.findByText('weather not rain')).toBeInTheDocument();
    expect(await within(await metadata()).findByRole('button', { name: 'Leave out weather rain' })).toHaveAttribute('aria-pressed', 'true');
    // all but rain => only rain
    fireEvent.click(within(await metadata()).getByRole('button', { name: 'Invert' }));
    await waitFor(() => expect(JSON.parse(query_of().meta)).toEqual({ weather: ['rain'] }));
    expect(await within(await metadata()).findByRole('checkbox', { name: /rain/ })).toBeChecked();
    fireEvent.click(within(await metadata()).getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(query_of().meta).toBeUndefined());
  });

  test('the inputs show before they are counted', async () => {
    let count;
    const counted = new Promise(resolve => { count = resolve; });
    vi.stubGlobal('fetch', vi.fn(async url => {
      // the page of inputs answers at once, the counts when the test says
      if (!String(url).includes('facets=0') && String(url).startsWith('/api/v1/inputs?')) await counted;
      return new Response(JSON.stringify(String(url).startsWith('/api/v1/inputs?') ? (String(url).includes('facets=0') ? { inputs, total: null, folders: null, metadata: null } : inputs_answer()) : { collections: [] }), { status: 200 });
    }));
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    expect(await screen.findByRole('gridcell', { name: 'IMG_0001.raw' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Metadata' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Select all/ })).not.toBeInTheDocument();
    count();
    expect(await screen.findByRole('region', { name: 'Metadata' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Select all 6' })).toBeInTheDocument();
  });

  test('many folders: a filter, the metadata still in view', async () => {
    const folders = Array.from({ length: 40 }, (_, i) => ({ folder: `/data/captures/night/drive_${String(i).padStart(3, '0')}`, name: `drive_${String(i).padStart(3, '0')}`, count: 3 }));
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(inputs, { folders }), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const nav = await screen.findByRole('navigation', { name: 'Folders' });
    await within(nav).findByTitle('Show the inputs in /data/captures/night/drive_039');
    fireEvent.change(within(nav).getByRole('searchbox', { name: 'Filter the folders' }), { target: { value: '_01' } });
    expect(within(nav).getAllByTitle(/Show the inputs in .*drive_/)).toHaveLength(10);
    expect(screen.getByRole('region', { name: 'Metadata' })).toBeInTheDocument();
  });
});
