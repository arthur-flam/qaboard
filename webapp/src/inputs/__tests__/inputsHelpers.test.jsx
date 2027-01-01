/**
 * Inputs and collections (docs/design/inputs-and-collections.md), without a page: what the API is asked, the helpers, the grid's selection.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/inputsHelpers
 */
import { QueryClient } from '@tanstack/react-query';

import {
  inputsQuery, inputs_params, inputs_filters_from_query, collectionQuery, collectionInputsQuery, fetchMemberIds, checkFiles, add_checks, folder_children, shared_folder,
  in_folder, meta_sort, parse_meta_sort, sort_label, folder_from, foldersQuery, facetsQuery, refetch_while_stale, stale_refetch_ms, max_stale_refetches, exclude_meta,
  invert_meta, is_excluded, is_range, full_path, toggle_meta, stringify_meta, describe_filters, set_meta_range, describe_meta, format_number, parse_meta, normalize_folder,
  normalize_name, name_problem, collection_ref, parse_ref, in_repository, python_snippet, region_snippet, yaml_snippet, batch_name, next_members, organize_collections,
  collections_tree, pin_key, pin_label, is_pinned_for, thumbnail_url, input_file_url, is_browser_image, input_name, collection_path, inputs_path, database_label, setPin,
  selection_provenance, filters_key, fetchMatchingIds,
  is_smart,
} from '../api';
import { pick_in_selection, select_all, move_focus, empty_selection, select_matching, selected_inputs } from '../gridSelection';
import { grid_layout, default_input_meta } from '../InputGrid';
import { check_summary } from '../CheckFiles';
import { facet_kind } from '../Metadata';
import { run_location } from '../InputViewer';
import { input, collection, stubApi } from './server';

describe('the API', () => {
  test('the ids of every matching input', async () => {
    const calls = stubApi({ 'GET /api/v1/inputs?': { ids: [3, 1], total: 2, too_many: false, max: 50000 } });
    expect(await fetchMatchingIds('p/q', { q: ' night ', folder: 'a/b', live: false, sort: 'path' })).toEqual({ ids: [3, 1], total: 2, too_many: false, max: 50000 });
    const url = new URL(calls[0].url, 'http://x');
    expect(Object.fromEntries(url.searchParams)).toEqual({ project: 'p/q', q: 'night', folder: 'a/b', live: '0', unreachable: 'hide', sort: 'path', fields: 'id' });
  });

  test('inputs: the defaults stay out of the cache key', async () => {
    const options = inputsQuery('p', inputs_filters_from_query({}));
    expect(options.queryKey).toEqual(['inputs', 'p', { project: undefined, q: undefined, folder: undefined, database: undefined, meta: undefined, live: 1, missing: undefined, unreachable: 'hide', sort: 'last_run' }]);
    const filtered_filters = inputs_filters_from_query({ q: ' night ', folder: '/data//night/', live: '0', sort: 'path', database: '/data/a', meta: '{"weather":["rain"]}' });
    const filtered = inputsQuery('p', filtered_filters);
    expect(filtered.queryKey[2]).toEqual({ project: undefined, q: 'night', folder: '/data/night', database: '/data/a', meta: '{"weather":["rain"]}', live: 0, missing: undefined, unreachable: 'hide', sort: 'path' });
    expect(inputs_params('p', { live: false })).toMatchObject({ project: 'p', live: 0 });

    const calls = stubApi({ 'GET /api/v1/inputs': { inputs: [input(1)], total: 1, databases: [], folders: [] } });
    const queryClient = new QueryClient();
    await queryClient.fetchInfiniteQuery(filtered);
    expect(calls[0].url).toBe('/api/v1/inputs?project=p&q=night&folder=%2Fdata%2Fnight&database=%2Fdata%2Fa&meta=%7B%22weather%22%3A%5B%22rain%22%5D%7D&live=0&unreachable=hide&sort=path&facets=0&limit=200&offset=0');
    // the counts are asked for apart: the folders with the count, and the metadata
    expect([foldersQuery('p', filtered_filters, '/data/night').queryKey[3], facetsQuery('p', filtered_filters).queryKey[3]].map(k => [k.facets, k.folder, k.sort, k.limit])).toEqual([['folders', '/data/night', undefined, 1], ['metadata', '/data/night', undefined, 1]]);
  });

  test('smart search: a text or an input ranks the matches, the sort and the metadata facets leave it out', () => {
    const filters = inputs_filters_from_query({ ask: ' a cyclist at night ', similar: '7', sort: 'path', folder: '/data' });
    expect(is_smart(filters)).toBe(true);
    expect(is_smart(inputs_filters_from_query({ sort: 'path' }))).toBe(false);
    // the text wins over the input, and the sort doesn't apply
    expect(inputs_params('p', filters)).toMatchObject({ ask: 'a cyclist at night', similar: undefined, sort: undefined, folder: '/data' });
    expect(inputs_params('p', { similar: 'abc', sort: 'path' })).toMatchObject({ ask: undefined, similar: 'abc', sort: undefined });
    // the metadata facets count every match: the same request with or without a ranking
    expect(facetsQuery('p', filters).queryKey[3]).toMatchObject({ ask: undefined, similar: undefined, facets: 'metadata' });
    expect(foldersQuery('p', filters, '').queryKey[3]).toMatchObject({ ask: 'a cyclist at night', facets: 'folders' });
    // a ranked selection isn't the same selection as the unranked one
    expect(filters_key(filters)).not.toBe(filters_key({ ...filters, ask: '' }));
    expect(describe_filters({ ask: 'lens flare', live: false })).toEqual(['smart search "lens flare"']);
    expect(describe_filters({ similar: 'abc', live: false })).toEqual(['looking like input abc']);
  });

  test('unknown sorts and folders are normalized from the URL', () => {
    expect(inputs_filters_from_query({ sort: 'size', folder: ' a//b/ ', live: 'false', meta: 'not json' })).toEqual({ q: '', folder: 'a/b', database: '', meta: {}, recorded: '', modified: '', live: false, missing: 'hide', unreachable: 'hide', origin: '', sort: 'last_run', ask: '', similar: '', annotation_set: '', label: '', has_annotations: false, without_annotations: false, kind: '' });
    expect(inputs_filters_from_query({ meta: '{"iso": [800, true], "x": [], "w": "rain"}' }).meta).toEqual({ iso: ['800', 'true'], w: ['rain'] });
  });

  test('inputs made from runs: a filter, out of the URL and the cache keys by default', () => {
    expect(inputs_filters_from_query({}).origin).toBe('');
    expect(inputs_filters_from_query({ origin: 'runs' }).origin).toBe('runs');
    expect(inputs_filters_from_query({ origin: 'mars' }).origin).toBe('');
    expect(inputs_params('p', { origin: '' }).origin).toBeUndefined();
    expect(inputs_params('p', { origin: 'runs' }).origin).toBe('runs');
    expect(describe_filters({ live: false, origin: 'runs' })).toEqual(['only inputs made from runs']);
  });

  test('inputs whose file is missing: hidden by default, and checked a chunk at a time', async () => {
    expect(inputs_filters_from_query({}).missing).toBe('hide');
    expect(inputs_filters_from_query({ missing: 'only' }).missing).toBe('only');
    expect(inputs_filters_from_query({ missing: 'maybe' }).missing).toBe('hide');
    // the default stays out of the URL and the cache keys
    expect(inputs_params('p', { missing: 'hide' }).missing).toBeUndefined();
    expect(inputs_params('p', { missing: 'show' }).missing).toBe('show');
    expect(describe_filters({ live: false, missing: 'only' })).toEqual(['only inputs whose file is missing']);
    expect(describe_filters({ live: false, missing: 'hide' })).toEqual([]);
    // not on the server: hidden by default too, which the server must be told (scripts see them by default)
    expect(inputs_filters_from_query({}).unreachable).toBe('hide');
    expect(inputs_filters_from_query({ unreachable: 'only' }).unreachable).toBe('only');
    expect(inputs_params('p', {}).unreachable).toBe('hide');
    expect(inputs_params('p', { unreachable: 'show' }).unreachable).toBeUndefined();
    expect(describe_filters({ live: false, unreachable: 'only' })).toEqual(['only inputs not on the server']);

    const calls = stubApi({ 'POST /api/v1/inputs/check-files': { checked: 2, found: 1, missing: 1, unknown: 0, marked: 1, cleared: 0, after: 9, done: true, unreachable: [] } });
    await checkFiles('p', { q: 'night', missing: 'only', live: true, sort: 'path' }, 4);
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/v1/inputs/check-files?project=p&q=night&live=1', body: { after: 4 } });
    const first = add_checks(null, { checked: 500, found: 480, missing: 10, unknown: 10, marked: 10, cleared: 0, after: 500, done: false, unreachable: [{ folder: '/data/usb', count: 10 }] });
    const total = add_checks(first, { checked: 20, found: 18, missing: 0, unknown: 2, marked: 0, cleared: 3, after: 530, done: true, unreachable: [{ folder: '/data/usb', count: 2 }] });
    expect(total).toEqual({ checked: 520, found: 498, missing: 10, unknown: 12, marked: 10, cleared: 3, hidden_folders: 0, folders_back: 0, after: 530, done: true, unreachable: [{ folder: '/data/usb', count: 12 }] });
    expect(check_summary(total)).toBe('Checked 520 inputs: 10 files are missing (10 newly hidden), 3 files are back');
    expect(check_summary({ checked: 1, missing: 0, cleared: 0 })).toBe('Checked 1 input: no file is missing');
  });

  test('collections: keys, the project users look from, every member', async () => {
    // keyed by the id as the URL says it: an integer id, or a public id (publicIds.js)
    expect(collectionQuery('7', null, 'p/sub').queryKey).toEqual(['collection', '7', 'latest', 'p/sub']);
    expect(collectionQuery(7, '2').queryKey).toEqual(['collection', '7', 2, null]);
    expect(collectionQuery('abcdefgh234567ab').queryKey).toEqual(['collection', 'abcdefgh234567ab', 'latest', null]);
    expect(collectionQuery('abcdefgh234567ab').enabled).toBe(true);
    expect(collectionQuery('nope').enabled).toBe(false);
    expect(collectionInputsQuery(7, 2, { q: 'a', project: 'p' }).queryKey).toEqual(['collection-inputs', '7', 2, { q: 'a', project: 'p' }]);
    const calls = stubApi({
      'GET /api/v1/collections/7/inputs?version=2&project=p&limit=2&offset=0': { inputs: [input(1), input(2)], total: 3 },
      'GET /api/v1/collections/7/inputs?version=2&project=p&limit=2&offset=2': { inputs: [input(3)], total: 3 },
    });
    expect(await fetchMemberIds(7, 2, { page: 2, project: 'p' })).toEqual([1, 2, 3]);
    expect(calls).toHaveLength(2);
  });

  test('pins are sent in the query string too: proxies drop the body of DELETEs', async () => {
    const calls = stubApi();
    await setPin(7, null, true);
    await setPin(7, 12, false);
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/v1/collections/7/pins?group=', body: { group: null } });
    expect(calls[1]).toMatchObject({ method: 'DELETE', url: '/api/v1/collections/7/pins?group=12' });
  });
});

describe('counts the server is still counting', () => {
  it('are asked for again while the answer is stale, a few times at most', () => {
    const query = (data, dataUpdateCount = 1) => ({ state: { data, dataUpdateCount } });
    expect(facetsQuery('p', {}).refetchInterval).toBe(refetch_while_stale);
    expect(refetch_while_stale(query({ stale: true, metadata: [] }))).toBe(stale_refetch_ms);
    expect(refetch_while_stale(query({ stale: false, metadata: [] }))).toBe(false);
    // an older server says nothing, a request that failed has no data
    expect(refetch_while_stale(query({ metadata: [] }))).toBe(false);
    expect(refetch_while_stale(query(undefined, 0))).toBe(false);
    expect(refetch_while_stale(query({ stale: true }, max_stale_refetches + 1))).toBe(false);
  });
});

describe('helpers', () => {
  test('inputs added before any run say so', () => {
    expect(default_input_meta({ runs: 0, database: '/data' })).toMatch(/^no runs · /);
    expect(default_input_meta({ runs: 1, database: '/data' })).toMatch(/^1 run · /);
    expect(default_input_meta({ runs: 3 })).toBe('3 runs');
    expect(default_input_meta({ runs: 3, database: 'tests/data', path: 'a.png' }, { folder: false })).toBe('in the repository · 3 runs');
  });

  test("a selection's provenance, for its version's notes", () => {
    const filters = { q: ' night ', folder: 'night/street', database: '', live: true };
    expect(selection_provenance({ count: 212, filters, matching: { filters, count: 212 } }))
      .toBe('search "night", folder night/street — 212 inputs');
    expect(selection_provenance({ count: 2431, filters, matching: { filters: { database: '/data/lab', live: false }, count: 2432 } }))
      .toBe('database /data/lab — 2,431 of the 2,432 matching inputs');
    expect(selection_provenance({ count: 1, filters: { live: false } })).toBe('picked by hand — 1 input');
    expect(selection_provenance({ count: 3, filters: { live: true, meta: { scene: ['night'] } } })).toBe('picked by hand: scene night — 3 inputs');
    // the sort orders the same inputs
    expect(filters_key({ ...filters, sort: 'path' })).toBe(filters_key({ ...filters, q: 'night' }));
    expect(filters_key(filters)).not.toBe(filters_key({ ...filters, live: false }));
  });

  test('folders: of the full paths, from the folder every input is in', () => {
    expect(normalize_folder(' /data//night/ ')).toBe('/data/night');
    expect(normalize_folder('night//street/')).toBe('night/street');
    expect(normalize_folder('/')).toBe('');
    // inputs in buckets keep their URL's scheme
    expect(normalize_folder(' s3://frames//night/ ')).toBe('s3://frames/night');
    expect(normalize_folder('s3://')).toBe('');
    expect(folder_children('', { location: '', folders: [{ folder: 's3://frames', name: 's3://frames', count: 2 }] })).toEqual([{ folder: 's3://frames', name: 's3://frames', count: 2 }]);
    expect(folder_children('s3://frames', { location: 's3://frames/drives', total: 2, folders: [] })).toEqual([{ folder: 's3://frames/drives', name: 'drives', count: 2 }]);
    // the tree's rows under a folder: its subfolders, named from it
    const night = { folder: '/mnt/x/night', name: 'night', count: 3 };
    expect(folder_children('', { location: '/mnt/x', folders: [night], total: 5 })).toEqual([night]);
    // inputs in absolute and relative folders: no common folder, the rows say which
    expect(folder_children('', { location: '', folders: [{ folder: '/mnt', name: 'mnt', count: 3 }, { folder: 'inputs', name: 'inputs', count: 2 }] }).map(f => f.name)).toEqual(['/mnt', 'inputs']);
    // single folders are skipped: "2024/night"
    expect(folder_children('/mnt/x', { location: '/mnt/x/2024', folders: [{ folder: '/mnt/x/2024/night', name: 'night', count: 3 }] })).toEqual([{ folder: '/mnt/x/2024/night', name: '2024/night', count: 3 }]);
    // every input in one deeper folder: that one
    expect(folder_children('/mnt/x', { location: '/mnt/x/a/b', folders: [], total: 7 })).toEqual([{ folder: '/mnt/x/a/b', name: 'a/b', count: 7 }]);
    expect(folder_children('/mnt/x', { location: '/mnt/x', folders: [], total: 7 })).toEqual([]);
    expect(folder_children('/mnt/x', undefined)).toEqual([]);
    expect([in_folder('/a/b/c', '/a/b'), in_folder('/a/b', '/a/b'), in_folder('/a/bc', '/a/b'), in_folder('', '/a')]).toEqual([true, true, false, false]);
    // sorts: by a metadata key too
    expect(inputs_filters_from_query({ sort: 'meta_desc:iso' }).sort).toBe('meta_desc:iso');
    expect(inputs_filters_from_query({ sort: 'nope' }).sort).toBe('last_run');
    expect([meta_sort('iso'), meta_sort('a:b', true)]).toEqual(['meta:iso', 'meta_desc:a:b']);
    expect(parse_meta_sort('meta_desc:a:b')).toEqual({ key: 'a:b', descending: true });
    expect(parse_meta_sort('path')).toBeNull();
    expect([sort_label('meta:iso'), sort_label('meta_desc:iso'), sort_label('path')]).toEqual(['iso, lowest first', 'iso, highest first', 'Path, A to Z']);
    expect(full_path({ database: '/data/', path: '/night/a.png' })).toBe('/data/night/a.png');
    expect(full_path({ database: '.', path: 'a.png' })).toBe('a.png');
    expect(full_path({ full_path: '/x/a.png', database: '/y', path: 'a.png' })).toBe('/x/a.png');
    // relative databases: in the project's repository
    expect(in_repository({ database: 'tests/data', path: 'a.png' })).toBe(true);
    expect(in_repository({ database: '.', path: 'a.png' })).toBe(true);
    for (const database of ['/data', 'C:/data', '//server/share', '\\\\server\\share']) expect(in_repository({ database, path: 'a.png' })).toBe(false);
    expect(in_repository({})).toBe(false);
    expect(folder_from('/data/x/night/cam0/1.png', '/data/x')).toBe('./night/cam0');
    expect(folder_from('/data/x/1.png', '/data/x')).toBe('./');
    expect(folder_from('/data/x/1.png', '/data/x/')).toBe('./');
    // no folder in common ("/" or none): the full folder, its "/" kept
    expect(folder_from('/data/x/1.png', '')).toBe('/data/x');
    expect(folder_from('/data/x/1.png', '/')).toBe('/data/x');
    expect(folder_from('/data/x/1.png', undefined)).toBe('/data/x');
    expect(folder_from('/1.png', '')).toBe('/');
    expect(folder_from('/other/1.png', '/data')).toBe('/other');
    // in the repository: relative, as they are
    expect(folder_from('tests/data/1.png', '')).toBe('tests/data');
    expect(folder_from('1.png', '')).toBe('');
  });

  test('what the names of folders all start with is said once', () => {
    expect(shared_folder(['user/results/night', 'user/results/street', 'user/results/a/b'])).toBe('user/results/');
    expect(shared_folder(['a/b', 'a/b/c'])).toBe('a/');
    expect(shared_folder(['night', 'night/cam0'])).toBe('');
    expect(shared_folder(['user/results/night'])).toBe('');
    expect(shared_folder([])).toBe('');
  });

  test('metadata filters', () => {
    expect(toggle_meta({}, 'weather', 'rain')).toEqual({ weather: ['rain'] });
    expect(toggle_meta({ weather: ['rain'] }, 'weather', 'snow')).toEqual({ weather: ['rain', 'snow'] });
    expect(toggle_meta({ weather: ['rain'] }, 'weather', 'rain')).toEqual({});
    expect(stringify_meta({})).toBe('');
    expect(stringify_meta({ iso: ['800'] })).toBe('{"iso":["800"]}');
    expect(describe_filters({ meta: { weather: ['rain', 'snow'] }, live: false })).toEqual(['weather rain or snow']);
    // values to leave out: {not: [values]}
    expect(exclude_meta({}, 'weather', 'rain')).toEqual({ weather: { not: ['rain'] } });
    expect(exclude_meta({ weather: { not: ['rain'] } }, 'weather', 'snow')).toEqual({ weather: { not: ['rain', 'snow'] } });
    expect(exclude_meta({ weather: { not: ['rain'] } }, 'weather', 'rain')).toEqual({});
    // keeping a value replaces those left out, and the other way
    expect(toggle_meta({ weather: { not: ['rain'] } }, 'weather', 'snow')).toEqual({ weather: ['snow'] });
    expect(exclude_meta({ weather: ['snow'], iso: { min: 1, max: null } }, 'weather', 'rain')).toEqual({ weather: { not: ['rain'] }, iso: { min: 1, max: null } });
    expect(invert_meta({ weather: ['rain', 'snow'] }, 'weather')).toEqual({ weather: { not: ['rain', 'snow'] } });
    expect(invert_meta({ weather: { not: ['rain'] } }, 'weather')).toEqual({ weather: ['rain'] });
    expect(invert_meta({ iso: { min: 1, max: 2 } }, 'iso')).toEqual({ iso: { min: 1, max: 2 } });
    expect(parse_meta('{"weather": {"not": ["rain", 3]}, "x": {"not": []}}')).toEqual({ weather: { not: ['rain', '3'] } });
    expect(stringify_meta({ weather: { not: ['rain'] } })).toBe('{"weather":{"not":["rain"]}}');
    expect([is_excluded({ not: ['a'] }), is_range({ not: ['a'] }), is_range({ min: 1, max: null }), is_excluded(['a'])]).toEqual([true, false, true, false]);
    expect(describe_filters({ meta: { weather: { not: ['rain', 'snow'] } }, live: false })).toEqual(['weather not rain or snow']);
  });

  test('metadata ranges', () => {
    expect(parse_meta('{"iso": {"min": 200, "max": 800}, "lux": {"min": "a", "max": 2}, "x": {"min": null}, "w": ["rain"]}'))
      .toEqual({ iso: { min: 200, max: 800 }, lux: { min: null, max: 2 }, w: ['rain'] });
    expect(set_meta_range({ w: ['rain'] }, 'iso', { min: 200 })).toEqual({ w: ['rain'], iso: { min: 200, max: null } });
    expect(set_meta_range({ iso: { min: 200, max: null } }, 'iso', null)).toEqual({});
    // ticking a value replaces the range
    expect(toggle_meta({ iso: { min: 200, max: 800 } }, 'iso', '100')).toEqual({ iso: ['100'] });
    expect(stringify_meta({ iso: { min: 200, max: null } })).toBe('{"iso":{"min":200,"max":null}}');
    expect(describe_meta('iso', { min: 200, max: 800 })).toBe('iso 200 to 800');
    expect(describe_meta('scene', { text: 'tunnel -rain' })).toBe('scene contains "tunnel -rain"');
    expect(describe_meta('iso', { min: 200, max: null })).toBe('iso ≥ 200');
    expect(describe_meta('iso', { min: null, max: 1600 })).toBe('iso ≤ 1,600');
    expect(describe_meta('iso', { min: 800, max: 800 })).toBe('iso 800');
    expect(describe_filters({ meta: { lux: { min: 0.00123, max: 2.456 } }, live: false })).toEqual(['lux 0.00123 to 2.46']);
    expect(format_number(0)).toBe('0');
    // numbers with a few values are ticked, a filter in the URL wins
    const iso = { key: 'iso', type: 'number', distinct: 6, histogram: [{ start: 100, end: 255, count: 3 }], values: [] };
    expect(facet_kind(iso, undefined)).toBe('range');
    expect(facet_kind(iso, ['800'])).toBe('values');
    expect(facet_kind({ ...iso, distinct: 3 }, undefined)).toBe('values');
    expect(facet_kind({ ...iso, distinct: 3 }, { min: 1, max: null })).toBe('range');
    expect(facet_kind({ ...iso, type: 'string' }, undefined)).toBe('values');
  });

  test('names, like the server normalizes them', () => {
    expect(normalize_name(' night / hard  cases ')).toBe('night/hard cases');
    expect(name_problem('')).toMatch(/Give the collection a name/);
    expect(name_problem('night/hard-cases_2.v1')).toBeNull();
    expect(name_problem('night:hard?')).toMatch(/not “:” “\?”/);
    expect(name_problem('a'.repeat(201))).toMatch(/at most 200/);
  });

  test('references', () => {
    expect(collection_ref(collection())).toBe('night/hard-cases');
    expect(collection_ref(collection(), 2)).toBe('night/hard-cases@2');
    expect(collection_ref(collection({ ref: undefined, inherited: true, project: 'a' }), 'latest')).toBe('a:night/hard-cases@latest');
    expect(parse_ref('a/b:night/hard@2')).toEqual({ project: 'a/b', name: 'night/hard', version: 2 });
    expect(parse_ref('night/hard')).toEqual({ project: null, name: 'night/hard', version: null });
    expect(parse_ref('night/hard@latest').version).toBe('latest');
    expect(collection_path('a/b', collection(), 2)).toBe('/a/b/collections/7?version=2');
    expect(inputs_path('p', { add_to: 7, q: '' })).toBe('/p/inputs?add_to=7');
  });

  test('code to copy', () => {
    // it starts runs, from any folder (bug: it only printed paths)
    expect(python_snippet('night/hard-cases@2', { project: 'a/b' })).toBe([
      'import qaboard as qb', '', 'project = "a/b"', 'collection = qb.collections.get("night/hard-cases@2", project=project)', 'for item in collection:',
      '    with qb.start_run(item, project=project, experiment="hard-cases") as run:',
      '        path = item.absolute_path', '        run.log_metrics({"bytes": path.stat().st_size})  # what your code measures',
    ].join('\n'));
    // collections have their own key, next to `inputs`
    expect(yaml_snippet('night/hard-cases@2', 'night/Hard Cases')).toBe([
      'hard-cases:', '  configurations: [base]', '  collections:', '    - night/hard-cases@2',
    ].join('\n'));
    expect(batch_name('a/!!!')).toBe('collection');
  });

  test('code for regions reads what their type has', () => {
    // outlines have their bounds: they're cut like boxes
    expect(python_snippet('a@1', { types: ['bbox', 'polygon'] })).toContain('x, y, w, h = (region[key] for key in "xywh")');
    expect(region_snippet(['polygon'])).toContain('image.crop((x, y, x + w, y + h))');
    // points only have x and y
    for (const code of [python_snippet('a@1', { types: ['point'] }), region_snippet(['point'])]) {
      expect(code).toContain('x, y = region["x"], region["y"]');
      expect(code).not.toMatch(/xywh|crop/);
    }
    expect(region_snippet(['lines'])).toContain('region["first_line"], region["last_line"]');
    expect(region_snippet(['interval'])).toContain('region["start"], region["end"]');
    // several types: by type, those read the same way together
    const mixed = python_snippet('a@1', { types: ['bbox', 'point', 'polygon'], whole: true });
    expect(mixed).toContain('if region is None:');
    expect(mixed).toContain('elif region["type"] in ("bbox", "polygon"):');
    expect(mixed).toContain('elif region["type"] == "point":');
    // one type: nothing to choose from
    expect(region_snippet(['point'])).not.toContain('region["type"]');
  });

  test('the next version: removed inputs go, added ones come once, at the end', () => {
    expect(next_members([1, 2, 3], { removed: [2], added: [3, 4, 4, 5] })).toEqual([1, 3, 4, 5]);
  });

  test('pinned, favorites, groups, then the ancestors', () => {
    const list = [
      collection({ id: 1, name: 'night/b' }),
      collection({ id: 2, name: 'night/a', favorite: true }),
      collection({ id: 3, name: 'ci', pinned_for: [{ id: null, name: null }], pinned: true }),
      collection({ id: 4, name: 'calib', project: 'parent', inherited: true }),
    ];
    const { pinned, favorites, own, ancestors } = organize_collections(list, 'p');
    expect(pinned.map(c => c.id)).toEqual([3]);
    expect(favorites.map(c => c.id)).toEqual([2]);
    expect(own.map(c => c.id)).toEqual([3, 2, 1]);
    expect(ancestors).toEqual([{ project: 'parent', collections: [list[3]] }]);
    const tree = collections_tree(own, 'x');
    expect(tree.collections.map(c => c.name)).toEqual(['ci']);
    expect(tree.groups[0]).toMatchObject({ name: 'night', path: 'x/night', count: 2 });
    expect(tree.groups[0].collections.map(c => c.name)).toEqual(['night/a', 'night/b']);
    expect(pin_key({ id: null })).toBe('everyone');
    expect(pin_key(null)).toBe('everyone');
    expect(pin_label({ id: 3, name: 'af-team' })).toBe('af-team');
    expect(is_pinned_for(list[2], null)).toBe(true);
  });

  test('inputs', () => {
    // the project it's seen from: the server checks it sees the input
    expect(thumbnail_url('p', input(1))).toBe('/api/v1/inputs/1/thumbnail?project=p');
    expect(thumbnail_url('group/repo', input(1), 1024)).toBe('/api/v1/inputs/1/thumbnail?project=group%2Frepo&size=1024');
    expect(input_file_url('group/repo', input(1))).toBe('/api/v1/inputs/1/file?project=group%2Frepo');
    expect(is_browser_image('a/b.JPG')).toBe(true);
    expect(is_browser_image('a/b.raw')).toBe(false);
    expect(input_name({ id: 3, path: 'a\\b\\c.png' })).toBe('c.png');
    expect(database_label('/data/indoor/2024')).toBe('indoor/2024');
    expect(run_location('a/b', { commit: 'abc', batch: 'nightly' }, { path: 'x/y.raw' })).toBe('/a/b/commit/abc?batch=nightly&filter=x%2Fy.raw');
  });
});

describe('selecting in the grid', () => {
  const loaded = [input(1), input(2), undefined, input(4), input(5)];
  const item_at = i => loaded[i];
  const ids = state => [...state.selected.keys()];

  test('one by one, and up to another', () => {
    const pick = (state, index, options) => pick_in_selection(state, index, item_at, options);
    let state = pick(empty_selection, 0);
    expect(ids(state)).toEqual([1]);
    state = pick(state, 1);
    expect(ids(state)).toEqual([1, 2]);
    state = pick(state, 1);
    expect(ids(state)).toEqual([1]);
    expect(state.anchor).toBe(1);
    // the range skips what isn't loaded
    state = pick(pick(empty_selection, 0), 4, { shift: true });
    expect(ids(state)).toEqual([1, 2, 4, 5]);
    // its start stays, for another range
    state = pick(state, 1, { shift: true });
    expect(ids(state)).toEqual([1, 2, 4, 5]);
    expect(state.anchor).toBe(0);
    // a range adds to what was selected
    state = pick({ ...pick(pick(empty_selection, 4), 3), anchor: 0 }, 1, { shift: true });
    expect(ids(state).sort()).toEqual([1, 2, 4, 5]);
    expect(pick(state, 2)).toBe(state);
    expect(ids(select_all(5, item_at))).toEqual([1, 2, 4, 5]);
  });

  test('every matching input, loaded or not', () => {
    const matching = { key: 'k', filters: { q: 'night', live: true } };
    const state = select_matching([9, 1, 2, 7], new Map([[1, input(1)]]), matching);
    // the server's order; those not loaded are known by their id
    expect(ids(state)).toEqual([9, 1, 2, 7]);
    expect(state.matching).toEqual({ ...matching, count: 4 });
    expect(selected_inputs(state, new Map([[2, input(2)]])).map(i => i.id)).toEqual([1, 2]);
    // without one of them, it's still said where the selection came from
    const toggled = pick_in_selection(state, 0, item_at);
    expect(ids(toggled)).toEqual([9, 2, 7]);
    expect(toggled.matching.count).toBe(4);
  });

  test('arrows move in rows and columns', () => {
    expect(move_focus(5, 'ArrowRight', { count: 10, columns: 4 })).toBe(6);
    expect(move_focus(5, 'ArrowDown', { count: 10, columns: 4 })).toBe(9);
    expect(move_focus(8, 'ArrowDown', { count: 10, columns: 4 })).toBe(9);
    expect(move_focus(1, 'ArrowUp', { count: 10, columns: 4 })).toBe(0);
    expect(move_focus(3, 'End', { count: 10, columns: 4 })).toBe(9);
    expect(move_focus(3, 'x', { count: 10, columns: 4 })).toBeNull();
  });

  test('as many columns as fit', () => {
    expect(grid_layout(1000).columns).toBe(5);
    expect(grid_layout(100).columns).toBe(1);
  });
});
