"""
The SQL of the Annotations page (backend/inputs/annotation_browse.py) on a real PostgreSQL (QABOARD_TEST_DATABASE_URL): which annotations are seen, from
which project and by whom, whatever the order, the groups and the filters. What the page shows through the API: integration_tests/test_annotations_browse.py.
"""
import itertools

import pytest

from backend.access.policy import prefixes
from backend.inputs import annotation_browse as browse, annotation_catalog as annotations, catalog
from backend.inputs.annotations import sees
from .test_annotation_catalog import labelled, make_set
from .test_input_catalog import db, inputs, people, NOW  # noqa: F401

# `db` is for the metadata's facets, in memory and in SQL: there are none here
pytestmark = pytest.mark.parametrize('db', ['sql'], indirect=True)

# the projects of the fixture `inputs`, with those under them
SCOPES = {'a': ['a', 'a/b'], 'a/b': ['a/b'], 'ab': ['ab'], 'c': ['c']}


@pytest.fixture
def mixed(db, inputs, people):  # noqa: F811
  """Sets that people see or not, with annotations on inputs that projects see by their runs, by a collection (a personal one too), or not at all"""
  sets = [make_set('all'), make_set('a-only', 'project', 'a'), make_set('b-only', 'project', 'a/b', user_id=2), make_set('mine', 'personal', user_id=1), make_set('his', 'personal', user_id=2)]
  made = []
  for n, (set_id, input_id) in enumerate(itertools.product(sets, vars(inputs).values())):
    made.append((annotations.create_annotation(set_id, input_id, labelled(*(['car'] if n % 3 else []), *(['night'] if n % 2 else [])), 1 + n % 2, NOW), set_id, input_id))
  db.cursor.execute("INSERT INTO projects (id) VALUES ('c') ON CONFLICT DO NOTHING")
  collections = [('a', [inputs.ab], True, 1), ('a', [inputs.ab, inputs.b_only], False, 2), ('a/b', [inputs.other], True, 1), ('c', [inputs.street], False, 1), ('c', [inputs.rain1], True, 2)]
  for n, (project, members, shared, user_id) in enumerate(collections):
    collection = catalog.create_collection(project, f'n{n}', '', members, '', user_id, shared=shared)
    # seen by what any version has
    catalog.add_version(collection, 1, [inputs.sun] if n == 4 else [], '', user_id)
    members.extend([inputs.sun] if n == 4 else [])
  ran = {'a': {inputs.street, inputs.rain1, inputs.rain2, inputs.sun, inputs.other}, 'a/b': {inputs.b_only}, 'ab': {inputs.ab}, 'c': set()}
  every_set = [annotations.set_by_id(set_id) for set_id in sets]

  def expected(project, user_id):
    """(the sets that they see from the project, {annotation: (its set, its input)})"""
    shown = [s['id'] for s in every_set if sees(s, project, user_id)]
    there = set().union(*(ran[p] for p in SCOPES[project]), *(members for where, members, shared, owner in collections if where in prefixes(project) and (shared or owner == user_id)))
    return shown, {id: (set_id, input_id) for id, set_id, input_id in made if set_id in shown and input_id in there}
  return expected


@pytest.mark.parametrize('user_id', [None, 1, 2])
@pytest.mark.parametrize('project', list(SCOPES))
def test_what_is_seen(mixed, project, user_id):
  shown, expected = mixed(project, user_id)
  who = SCOPES[project], prefixes(project), user_id
  filters = browse.AnnotationFilters(set_ids=shown)
  for sort, group in itertools.product(browse.SORTS, (None, *browse.GROUPS)):
    page = browse.page_of_annotations(filters, *who, sort, group, limit=200)
    assert sorted(a['id'] for a in page['annotations']) == sorted(expected) and page['total'] == len(expected), (sort, group)
    parts = [a['id'] for offset in range(0, len(expected), 7) for a in browse.page_of_annotations(filters, *who, sort, group, 7, offset, with_total=False)['annotations']]
    assert parts == [a['id'] for a in page['annotations']], (sort, group)
  found = browse.summary(filters, *who)
  assert (found['total'], found['inputs']) == (len(expected), len({input_id for _, input_id in expected.values()}))
  assert {s['id']: s['count'] for s in found['sets']} == {set_id: n for set_id in shown if (n := [s for s, _ in expected.values()].count(set_id))}
  # the same as where code reads them
  assert sorted(a['id'] for a in annotations.find_annotations(shown, *who, whole_inputs=True)) == sorted(expected)
  # one list of the filters, and the page of its choice, say the same
  for label in found['labels']:
    assert browse.page_of_annotations(browse.AnnotationFilters(set_ids=shown, labels=[label['label']]), *who, limit=1)['total'] == label['count']


@pytest.mark.parametrize('sort', ['recent', 'label'])
def test_collections_seen_are_asked_once(mixed, monkeypatch, sort):
  """Apart from the annotations: in their query, PostgreSQL reads all the members of all the versions of big collections (annotation_catalog.who_looks)"""
  asked, execute = [], catalog.execute
  monkeypatch.setattr(catalog, 'execute', lambda sql, params: asked.append(sql) or execute(sql, params))
  shown, _ = mixed('a', 1)
  for call in (lambda: browse.page_of_annotations(browse.AnnotationFilters(set_ids=shown), SCOPES['a'], ['a'], 1, sort),
               lambda: browse.summary(browse.AnnotationFilters(set_ids=shown), SCOPES['a'], ['a'], 1)):
    asked.clear()
    call()
    assert [' annotations a' in sql for sql in asked if 'collection_versions' in sql] == [False]
    assert any('collection_members' in sql for sql in asked)
