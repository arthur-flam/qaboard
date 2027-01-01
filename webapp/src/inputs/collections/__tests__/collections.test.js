// The Collections page's order, and what a collection's page filters by
import { sections_of } from '../order';
import { active_filters, filters_from_query, filters_params, in_the_gallery, no_filters, toggled_range, toggled_value } from '../filters';
import { parse_compare } from '../Compare';

const named = (...names) => names.map((name, id) => ({ id, name, project: 'p', updated_at: `2026-01-0${id + 1}T00:00:00Z`, size: id }));
const words = sections => sections.map(({ title, collections }) => [title, collections.map(c => c.name)]);

describe('sections', () => {
  test('folders of three have theirs, of two when they are a word; the others are together', () => {
    expect(words(sections_of(named('n/a', 'n/b', 'n/c', 'z', 'v2/a', 'v2/b', 'release/a', 'release/b', 'night/a'), 'p')))
      .toEqual([['n', ['n/a', 'n/b', 'n/c']], ['release', ['release/a', 'release/b']], ['Others', ['night/a', 'v2/a', 'v2/b', 'z']]]);
    // no folders: no titles
    expect(words(sections_of(named('b', 'a/x'), 'p'))).toEqual([[null, ['a/x', 'b']]]);
    expect(sections_of([], 'p')).toEqual([]);
  });

  test('pinned and favorites show once, and count for their folder', () => {
    const list = named('n/a', 'n/b', 'n/c', 'z');
    list[0] = { ...list[0], favorite: true };
    const sections = sections_of(list, 'p');
    expect(words(sections)).toEqual([['Favorites', ['n/a']], ['n', ['n/b', 'n/c']], ['Others', ['z']]]);
    expect(sections[1].above).toBe(1);
  });

  test('sorted: a flat list', () => {
    const list = named('b', 'n/a', 'c');
    list[0].last_run = { at: '2026-05-01T00:00:00Z' };
    const order = sort => words(sections_of(list, 'p', sort))[0][1];
    expect([order('changed'), order('size'), order('name'), order('ran')]).toEqual([['c', 'n/a', 'b'], ['c', 'n/a', 'b'], ['b', 'c', 'n/a'], ['b', 'c', 'n/a']]);
  });
});

describe('filters', () => {
  test('from the URL to the server, and back in words', () => {
    const filters = filters_from_query({ q: ' cat ', kind: 'image', meta: '{"scene":["night"]}', missing: 'only', never_run: '1' });
    expect(filters_params(filters)).toEqual({ q: 'cat', kind: 'image', meta: '{"scene":["night"]}', missing: 'only', never_run: 1 });
    expect(active_filters(filters).map(({ key }) => key)).toEqual(['kind', 'meta:scene', 'missing', 'never_run']);
    // each is removed alone
    expect(active_filters(filters).find(({ key }) => key === 'meta:scene').clear).toEqual({ meta: '' });
    expect(filters_params(filters_from_query({}))).toEqual({});
    expect(filters_params(filters_from_query(no_filters))).toEqual({});
  });

  test('links that say nonsense filter nothing', () => {
    expect(filters_params(filters_from_query({ q: ['a'], kind: 'constructor', meta: '{', missing: 'x', never_run: '2' }))).toEqual({});
    // both can't be: the server refuses them
    expect(filters_params(filters_from_query({ has_annotations: '1', without_annotations: '1' }))).toEqual({ without_annotations: 1 });
  });

  test('a value, a range: again to remove it', () => {
    const none = filters_from_query({});
    const night = filters_from_query(toggled_value(none, 'scene', 'night'));
    expect(night.meta).toEqual({ scene: ['night'] });
    expect(toggled_value(night, 'scene', 'night')).toEqual({ meta: '' });
    const range = filters_from_query(toggled_range(none, 'iso', { min: 100, max: 200 }));
    expect(range.meta.iso).toMatchObject({ min: 100, max: 200 });
    expect(toggled_range(range, 'iso', { min: 100, max: 200 })).toEqual({ meta: '' });
    // another one
    for (const other of [{ min: 100, max: 300 }, { min: 50, max: 200 }]) expect(filters_from_query(toggled_range(range, 'iso', other)).meta.iso).toMatchObject(other);
  });

  test('on the Annotations page: those it has, and what it leaves out in words', () => {
    const of = query => in_the_gallery(filters_from_query(query));
    expect(of({ q: ' cat ', folder: '/data/night', label: 'car', annotation_set: 's', has_annotations: '1' })).toEqual({ query: { q: 'cat', folder: '/data/night', label: 'car', set: 's' }, left_out: [] });
    expect(of({ kind: 'image', never_run: '1' }).left_out).toEqual(['images', 'never run']);
  });
});

test('versions to compare', () => {
  expect([parse_compare('2..4', 4), parse_compare('4..2', 4), parse_compare('0..2', 4), parse_compare('2..9', 4), parse_compare('', 4), parse_compare(undefined, 4)]).toEqual([[2, 4], [4, 2], null, null, null, null]);
});
