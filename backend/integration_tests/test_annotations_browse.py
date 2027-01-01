"""
What the Annotations page shows (backend/inputs/annotation_browse.py): the filters, what each list counts, who sees what, the inputs without annotations.
"""
import datetime
import functools

import pytest

from .test_annotations_sharing import world  # noqa: F401
from .test_openapi import differences

BOX = {"x": 1, "y": 2, "w": 3, "h": 4, "image_width": 100, "image_height": 80}


@pytest.fixture
def annotated(world, monkeypatch):  # noqa: F811
  """alice marked both inputs, in two sets; bob the one that he sees too, in his own"""
  from backend.database import db_session
  from sqlalchemy import text
  alice, bob, x, y = world['alice'], world['bob'], world['x.png'], world['y.png']
  # inputs that were added, not of deleted runs: the project's inputs are those that the Inputs page lists
  db_session.execute(text("UPDATE input_projects SET runs = 0"))
  db_session.commit()
  monkeypatch.setattr('backend.storage.shared_paths', lambda: False)
  made = {}
  def add(name, client, project, input_id, **body):
    answer = client.post(f'/api/v1/inputs/{input_id}/annotations', json={"project": project, **body})
    assert answer.status_code == 201, answer.get_json()
    made[name] = answer.get_json()
  cars = alice.post('/api/v1/annotation-sets', json={"project": "optics/denoise", "name": "labels/cars"}).get_json()
  add('small', alice, 'optics/denoise', x, set=cars['id'], region=BOX, labels=["car"])
  add('large', alice, 'optics/denoise', y, set=cars['id'], region={**BOX, "w": 50, "h": 50}, labels=["car", "night"])
  add('point', alice, 'optics/denoise', y, set=cars['id'], region={"type": "point", "x": 5, "y": 6}, labels=["bike"])
  add('photo', alice, 'optics/denoise', y, region=None, labels=[], description="Too 100% dark")
  add('bobs', bob, 'mobile/night', x, region=BOX, labels=["sign"])
  return {**world, "made": {**made, "cars": cars}}


def browse(client, query='', project='optics/denoise', path=''):
  answer = client.get(f'/api/v1/annotations{path}?project={project}&{query}')
  assert answer.status_code == 200, answer.get_json()
  return answer.get_json()


def names(world, query='', client='alice', project='optics/denoise'):
  """The names in `made` of what a page has, in order"""
  by_id = {a['id']: name for name, a in world['made'].items() if name != 'cars'}
  return [by_id[a['id']] for a in browse(world[client], query, project)['annotations']]


def test_filters_and_orders(annotated):
  cars, alice_id, bob_id = annotated['made']['cars']['public_id'], *(annotated['made'][name]['created_by']['public_id'] for name in ('small', 'bobs'))
  for query, expected in (
    ('', ['bobs', 'photo', 'point', 'large', 'small']),
    ('sort=oldest', ['small', 'large', 'point', 'photo', 'bobs']),
    # boxes, then what has no size
    ('sort=largest', ['large', 'small', 'bobs', 'point', 'photo']),
    ('sort=smallest', ['small', 'bobs', 'large', 'point', 'photo']),
    ('sort=label', ['point', 'large', 'small', 'bobs', 'photo']),
    ('sort=input', ['small', 'bobs', 'large', 'point', 'photo']),
    # the most used labels first, those without any last
    ('group_by=label', ['large', 'small', 'point', 'bobs', 'photo']),
    ('group_by=input&sort=oldest', ['small', 'bobs', 'large', 'point', 'photo']),
    # alice/annotations, bob/annotations, labels/cars
    ('group_by=set', ['photo', 'bobs', 'point', 'large', 'small']),
    (f'sets={cars}', ['point', 'large', 'small']),
    ('label=car&label=bike', ['point', 'large', 'small']),
    ('label=', ['photo']),
    ('label=&label=sign', ['bobs', 'photo']),
    ('type=whole&type=point', ['photo', 'point']),
    (f'by={bob_id}', ['bobs']),
    (f'by={alice_id},{bob_id}&type=bbox', ['bobs', 'large', 'small']),
    ('by=aaaaaaaaaaaaaaaa', []),
    ('by=none', []),
    # links written by hand
    ('sets=labels/cars', ['point', 'large', 'small']),
    (f'sets=labels/cars,{cars}&by=alice', ['point', 'large', 'small']),
    (f'sets=Labels/Cars&sets={cars}&by=alice&by=bob', ['point', 'large', 'small']),
    ('type=whole,point', ['photo', 'point']),
    (f'by=bob,{alice_id}&type=bbox', ['bobs', 'large', 'small']),
    ('by=nobody.here', []),
    # words anywhere: labels, description, path. % is a percent sign
    ('q=100%25', ['photo']),
    ('q=y.png+CAR', ['large']),
    ('q=no_thing', []),
    ('folder=/data', ['bobs', 'photo', 'point', 'large', 'small']),
    ('folder=/dat', []),
    ('week=2001-01-01', []),
    (f"annotation={annotated['made']['large']['public_id']}", ['large']),
    ('annotation=aaaaaaaaaaaaaaaa', []),
    ('limit=2&offset=1', ['photo', 'point']),
  ):
    assert names(annotated, query) == expected, query
  assert [a['group_count'] for a in browse(annotated['alice'], 'group_by=label')['annotations']] == [2, 2, 1, 1, 1]
  page = browse(annotated['alice'], f'sets={cars}&limit=1')
  assert (page['limit'], page['offset']) == (1, 0) and not differences('BriefInput', page['annotations'][0]['input']) and 'data' not in page['annotations'][0]['input']
  assert (page['total'], [s['name'] for s in page['sets']]) == (3, ['labels/cars'])
  assert {key: page['annotations'][0]['input'][key] for key in ('id', 'name', 'full_path')} == {"id": annotated['y.png'], "name": "y.png", "full_path": "/data/y.png"}


def test_times_lines_weeks_and_folders(annotated):
  """What the annotations of the fixture don't have: times, lines, other folders, other dates, and someone whose account was deleted"""
  from backend.database import db_session
  from backend.models import TestInput
  from sqlalchemy import text
  alice, project = annotated['alice'], {"project": "optics/denoise"}
  files = [TestInput(database=database, path=path) for database, path in (('s3://bucket', 'night/a_b/1.wav'), ('/data', 'night/axb/2.log'))]
  db_session.add_all(files)
  db_session.flush()
  for file in files:
    db_session.execute(text("INSERT INTO input_projects (project_id, test_input_id, runs, first_run_at, last_run_at) VALUES ('optics/denoise', :i, 0, now(), now())"), {"i": file.id})
  db_session.commit()
  sound, log = (file.id for file in files)
  for name, input_id, region, day in (
    ('long', sound, {"type": "interval", "start": 0, "end": 5}, '2026-01-05 00:00'),
    ('short', sound, {"type": "interval", "start": 10, "end": 12}, '2026-01-11 23:59'),
    ('error', log, {"type": "lines", "first_line": 3, "last_line": 4, "quote": "Timeout after 30 s"}, '2026-01-12 00:00'),
  ):
    made = alice.post(f'/api/v1/inputs/{input_id}/annotations', json={**project, "set": annotated['made']['cars']['id'], "region": region, "labels": ["heard"]})
    assert made.status_code == 201, made.get_json()
    annotated['made'][name] = made.get_json()
    db_session.execute(text("UPDATE annotations SET created_at = :day WHERE id = :id"), {"day": day, "id": made.get_json()['id']})
  db_session.execute(text("UPDATE annotations SET created_by = NULL WHERE id = :id"), {"id": annotated['made']['error']['id']})
  db_session.commit()
  for query, expected in (
    # how long, not when it ends
    ('type=interval&sort=largest', ['long', 'short']),
    ('q=timeout', ['error']),
    # of the folder itself: _ isn't any character
    ('folder=night', ['error', 'short', 'long']),
    ('folder=night/a_b', ['short', 'long']),
    ('folder=s3://bucket/night', ['short', 'long']),
    # from its Monday to its Sunday, whichever day is given
    ('week=2026-01-05', ['short', 'long']),
    ('week=2026-01-07', ['short', 'long']),
    ('week=2026-01-11&type=interval', ['short', 'long']),
    ('by=none', ['error']),
    ('by=none,alice&label=heard', ['error', 'short', 'long']),
  ):
    assert names(annotated, query) == expected, query
  # made at once, by an import: the last ones first too
  db_session.execute(text("UPDATE annotations SET created_at = '2026-01-05' WHERE labels = '{heard}'"))
  db_session.commit()
  assert names(annotated, 'label=heard') == ['error', 'short', 'long']


def test_names_come_before_ids(annotated):
  """A set or a user can be called like the id of another"""
  from backend.database import db_session
  from backend.models import User
  alice, cars, alice_id = annotated['alice'], annotated['made']['cars'], annotated['made']['small']['created_by']['id']
  assert names(annotated, f"sets={cars['id']}") == ['point', 'large', 'small'] and names(annotated, f'by={alice_id}&type=point') == ['point']
  named = alice.post('/api/v1/annotation-sets', json={"project": "optics/denoise", "name": str(cars['id'])}).get_json()
  assert named['name'] == str(cars['id']) and named['id'] != cars['id']
  assert names(annotated, f"sets={cars['id']}") == [] and names(annotated, f"sets={cars['public_id']}") == ['point', 'large', 'small']
  assert names(annotated, f"sets={cars['id']},{cars['public_id']}") == ['point', 'large', 'small']
  User.query.filter_by(user_name='bob').one().user_name = str(alice_id)
  db_session.commit()
  assert names(annotated, f'by={alice_id}') == ['bobs']


def test_the_pages_after_the_first_are_not_counted(annotated):
  alice = annotated['alice']
  for query in ('sort=recent', 'sort=oldest', 'sort=label', 'sort=input', 'group_by=label'):
    everything = browse(alice, query)
    pages = [browse(alice, f'{query}&limit=2&offset={offset}&total=0') for offset in (0, 2, 4, 6)]
    assert [page['total'] for page in pages] == [None] * 4 and everything['total'] == 5
    assert [a['id'] for page in pages for a in page['annotations']] == [a['id'] for a in everything['annotations']]


def test_a_slow_summary_is_kept_until_an_annotation_changes(annotated, monkeypatch):
  from backend.hybrid_cache import redis_client
  from backend.inputs import annotation_browse
  alice, small = annotated['alice'], annotated['made']['small']
  counted, count = [], annotation_browse.summary
  monkeypatch.setattr(annotation_browse, 'summary', lambda *args, **kwargs: counted.append(1) or count(*args, **kwargs))
  summary = lambda: browse(alice, 'label=car', path='/summary')
  # not slow: always counted
  monkeypatch.setattr(annotation_browse, 'SLOW', 3600)
  assert summary() == summary() and len(counted) == 2
  try:
    redis_client.ping()
  except Exception:
    pytest.skip("No Redis: nothing is kept")
  monkeypatch.setattr(annotation_browse, 'SLOW', -1)
  first = summary()
  assert summary() == first and len(counted) == 3
  # someone else, who sees other annotations
  assert browse(annotated['bob'], 'label=car', 'mobile/night', '/summary')['total'] == 1 and first['total'] == 2
  assert alice.patch(f"/api/v1/annotations/{small['id']}", json={"project": "optics/denoise", "version": small['version'], "labels": ["bus"]}).status_code == 200
  assert summary()['total'] == 1
  # in the same project, with the same sets: an input is there only for who sees the collection it's in
  monkeypatch.setattr('backend.api.inputs.HOME_FOLDERS', [])
  from backend.database import db_session
  from sqlalchemy import text
  assert alice.post(f"/api/v1/inputs/{annotated['x.png']}/annotations", json={"project": "optics/denoise", "region": BOX}).status_code == 201
  assert alice.post('/api/v1/collections', json={"project": "optics/denoise", "name": "mine", "inputs": [annotated['y.png']], "shared": False}).status_code == 201
  db_session.execute(text("DELETE FROM input_projects WHERE test_input_id = :id"), {"id": annotated['y.png']})
  db_session.commit()
  assert browse(alice, 'label=night', path='/summary')['total'] == 1
  assert browse(annotated['root'], 'label=night', path='/summary')['total'] == 0


def test_nothing_is_locked_while_files_are_read(annotated, monkeypatch):
  """The size of an image that nobody looked at is read from its file, on a storage that can hang: migrations of these tables would wait, then everyone"""
  from backend.database import engine
  from sqlalchemy import text
  alice, y = annotated['alice'], annotated['y.png']
  alice.post(f'/api/v1/inputs/{y}/annotations', json={"project": "optics/denoise", "region": {"type": "point", "x": 1, "y": 1}})
  with engine.begin() as connection:
    connection.execute(text("UPDATE annotations SET region = region - 'image_width' - 'image_height' WHERE region IS NOT NULL"))
    connection.execute(text("UPDATE test_inputs SET image_width = NULL, image_height = NULL"))
  locked = []
  def image_size(path):
    with engine.connect() as connection:
      locked.append(connection.execute(text("""
        SELECT count(*) FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_database d ON d.oid = l.database
        WHERE d.datname = current_database() AND c.relname IN ('annotations', 'annotation_sets', 'test_inputs', 'collections', 'outputs') AND l.pid <> pg_backend_pid()
      """)).scalar())
    return 640, 480
  monkeypatch.setattr('backend.thumbnails.image_size', image_size)
  monkeypatch.setattr('backend.api.inputs.readable_file', lambda url: (__file__, None))
  monkeypatch.setattr('backend.api.inputs.probes_failed', set())
  sizes = {a['input']['name']: (a['input']['image_width'], a['input']['image_height']) for a in browse(alice)['annotations']}
  assert sizes == {'x.png': (640, 480), 'y.png': (640, 480)} and locked == [0, 0]
  # recorded: the next pages have them
  assert browse(alice) and len(locked) == 2


def test_each_list_ignores_its_own_filter(annotated, monkeypatch):
  from backend.database import db_session
  from backend.inputs import annotation_browse
  from sqlalchemy import text
  # on a Sunday, the last day of the week of its Monday
  monkeypatch.setattr(annotation_browse, 'summary', functools.partial(annotation_browse.summary, today=datetime.date(2026, 1, 11)))
  db_session.execute(text("UPDATE annotations SET created_at = timestamp '2026-01-05' + id * interval '1 minute'"))
  db_session.commit()
  cars = annotated['made']['cars']
  counts = lambda rows, key: {row[key]: row['count'] for row in rows}
  everything = browse(annotated['alice'], path='/summary')
  assert [everything[key] for key in ('total', 'inputs', 'coverage', 'labels_total', 'unlabeled')] == [5, 2, {'annotated': 2, 'of': 2, 'all_inputs': 2, 'kinds': []}, 4, 1]
  assert everything['labels'][0] == {"label": "car", "count": 2, "inputs": 2}
  assert [(p['user']['user_name'], p['count']) for p in everything['people']] == [('alice', 4), ('bob', 1)]
  assert (len(everything['weeks']), everything['weeks'][-1]) == (26, {"week": "2026-01-05", "count": 5})
  assert everything['last_at'] == f"2026-01-05T00:{annotated['made']['bobs']['id']:02}:00Z"
  assert browse(annotated['alice'], 'label=no-such-label', path='/summary')['last_at'] is None

  one = browse(annotated['alice'], f"sets={cars['id']}&label=car&week=2026-01-05", path='/summary')
  assert (one['total'], one['inputs']) == (2, 2)
  # with the label, in every set. In the set, every label
  assert counts(one['sets'], 'id') == {cars['id']: 2}
  assert counts(one['labels'], 'label') == {"car": 2, "bike": 1, "night": 1}
  assert counts(one['types'], 'type') == {"bbox": 2}
  assert [(p['user']['user_name'], p['count']) for p in one['people']] == [('alice', 2)]
  # those without a label are a choice of the same list
  assert browse(annotated['alice'], 'label=car', path='/summary')['unlabeled'] == 1
  # a set they chose stays in the list, next to the others to choose
  assert counts(browse(annotated['alice'], f"sets={cars['id']}&label=sign", path='/summary')['sets'], 'id') == {cars['id']: 0, annotated['made']['bobs']['set_id']: 1}
  by_type = browse(annotated['alice'], 'type=point', path='/summary')
  assert counts(by_type['types'], 'type') == {"bbox": 3, "point": 1, "whole": 1}
  # the labels are searched and listed from the server: there can be thousands
  assert [row['label'] for row in browse(annotated['alice'], 'labels_q=I&labels_sort=rare', path='/summary')['labels']] == ['bike', 'night', 'sign']


def test_who_sees_what(annotated):
  # from bob's project: only what's on its inputs
  assert names(annotated, client='bob', project='mobile/night') == ['bobs', 'small']
  page = browse(annotated['bob'], project='mobile/night')
  assert (page['total'], [a['can_edit'] for a in page['annotations']]) == (2, [True, False])
  assert browse(annotated['bob'], project='mobile/night', path='/summary')['coverage']['of'] == 1
  assert annotated['bob'].get('/api/v1/annotations?project=optics/denoise').status_code in (403, 404)
  cars = annotated['made']['cars']['public_id']
  change = lambda **fields: annotated['alice'].patch(f'/api/v1/annotation-sets/{cars}', json={"project": "optics/denoise", **fields}).status_code == 200
  # archived: only by name
  assert change(archived=True)
  assert names(annotated) == ['bobs', 'photo'] and names(annotated, f'sets={cars}') == ['point', 'large', 'small']
  assert change(archived=False) and change(visibility='personal')
  assert names(annotated, client='bob', project='mobile/night') == ['bobs']
  hidden = annotated['bob'].get(f'/api/v1/annotations/summary?project=mobile/night&sets={cars}')
  assert (hidden.status_code, hidden.get_json()['reason'], 'labels/cars' in hidden.get_json()['error']) == (404, 'annotation_set_not_found', False)
  # its name answers like one that no set has. So does one that everyone sees, without anything on the inputs of bob's project
  assert annotated['alice'].post(f"/api/v1/inputs/{annotated['y.png']}/annotations", json={"project": "optics/denoise", "region": BOX}).status_code == 201
  for name in ('labels/cars', 'alice/annotations', 'labels/none'):
    answer = annotated['bob'].get(f'/api/v1/annotations?project=mobile/night&sets={name}')
    assert (answer.status_code, answer.get_json()['error']) == (404, f"No set {name} in mobile/night: it was deleted, or you don't see it.")


def test_the_inputs_of_a_collection(annotated):
  alice, project = annotated['alice'], {"project": "optics/denoise"}
  made = alice.post('/api/v1/collections', json={**project, "name": "night", "inputs": [annotated['y.png']], "shared": False}).get_json()
  assert names(annotated, f"collection={made['public_id']}") == ['photo', 'point', 'large']
  # only hers, and only from its project
  asked = lambda client, project, ref=made['public_id']: client.get(f"/api/v1/annotations?project={project}&collection={ref}").status_code
  assert asked(annotated['root'], 'optics/denoise') == 404
  shared = annotated['root'].post('/api/v1/collections', json={**project, "name": "shared", "inputs": [annotated['x.png']]}).get_json()['public_id']
  assert asked(annotated['root'], 'optics/denoise', shared) == 200 and [asked(annotated[who], 'mobile/night', shared) for who in ('root', 'bob')] == [404, 404]
  # its versions, by its name or its id
  assert alice.post(f"/api/v1/collections/{made['id']}/versions", json={"base_version": 1, "inputs": [annotated['x.png']]}).status_code == 201
  for ref, expected in (('night', ['bobs', 'small']), ('night@1', ['photo', 'point', 'large']), (f"{made['public_id']}@1", ['photo', 'point', 'large']), ('night@latest', ['bobs', 'small'])):
    assert names(annotated, f'collection={ref}') == expected, ref
  for ref, reason in (('night@3', 'version_not_found'), ('evening', 'collection_not_found')):
    answer = alice.get(f'/api/v1/annotations?project=optics/denoise&collection={ref}')
    assert (answer.status_code, answer.get_json()['reason']) == (404, reason)


def test_inputs_without_annotations(annotated):
  """The Inputs page lists what the coverage says is left"""
  cars = annotated['made']['cars']['public_id']
  paths = lambda query: [i['path'] for i in annotated['alice'].get(f'/api/v1/inputs?project=optics/denoise&{query}').get_json()['inputs']]
  assert paths('without_annotations=1') == []
  assert paths(f'without_annotations=1&annotation_set={cars}&label=bike') == ['x.png']
  assert annotated['alice'].delete(f"/api/v1/annotations/{annotated['made']['small']['id']}?version=1&project=optics/denoise").status_code == 200
  assert paths(f'without_annotations=1&annotation_set={cars}') == ['x.png']
  left = browse(annotated['alice'], f'sets={cars}', path='/summary')['coverage']
  assert (left['of'], left['annotated']) == (2, 1)
  assert annotated['alice'].get('/api/v1/inputs?project=optics/denoise&without_annotations=1&has_annotations=1').status_code == 400


def test_what_is_left_is_of_the_kinds_of_the_set(annotated, monkeypatch):
  """A set of texts: photos aren't left to annotate in it. The numbers say what they leave out"""
  from backend.database import db_session
  from backend.models import TestInput
  from sqlalchemy import text
  alice, project = annotated['alice'], {"project": "optics/denoise"}
  texts = [TestInput(database='/data', path=path) for path in ('a.txt', 'B.LOG', 'scene')]
  db_session.add_all(texts)
  db_session.flush()
  ids = [i.id for i in texts]
  for input_id in ids:
    db_session.execute(text("INSERT INTO input_projects (project_id, test_input_id, runs, first_run_at, last_run_at) VALUES ('optics/denoise', :i, 0, now(), now())"), {"i": input_id})
  db_session.commit()
  replies = alice.post('/api/v1/annotation-sets', json={**project, "name": "replies"}).get_json()['public_id']
  coverage = lambda query: [browse(alice, query, path='/summary')['coverage'][key] for key in ('of', 'annotated', 'all_inputs', 'kinds')]
  # nothing says yet what it's about
  assert coverage(f'sets={replies}') == [5, 0, 5, []]
  assert alice.post(f'/api/v1/inputs/{ids[0]}/annotations', json={**project, "set": replies, "region": None, "labels": ["good"]}).status_code == 201
  # (kept: each question has its answer)
  with monkeypatch.context() as slow:
    slow.setattr('backend.inputs.annotation_browse.SLOW', -1)
    assert coverage(f'sets={replies}') == [2, 1, 5, ['text']]
    assert coverage(f'sets={replies}&coverage=all') == [5, 1, 5, []]
  assert coverage('') == [5, 3, 5, []]
  paths = lambda query: [i['path'] for i in alice.get(f'/api/v1/inputs?project=optics/denoise&{query}').get_json()['inputs']]
  assert paths(f'annotation_set={replies}&without_annotations=1&kind=text') == ['B.LOG']
  assert sorted(paths('kind=image,folder')) == ['scene', 'x.png', 'y.png']
  assert alice.get('/api/v1/inputs?project=optics/denoise&kind=sculpture').status_code == 400
  # a collection has what people chose, of any kind
  night = alice.post('/api/v1/collections', json={**project, "name": "night", "inputs": [annotated['x.png'], ids[0], ids[1]], "shared": False}).get_json()['public_id']
  assert coverage(f'sets={replies}&collection={night}') == [3, 1, 3, []]
  assert coverage(f'sets={replies}&collection={night}&folder=/data/none') == [0, 0, 0, []]
  # annotated, and not listed: its file is gone
  assert browse(alice, path='/summary')['unlisted'] == {"count": 0, "missing_files": 0}
  db_session.execute(text("UPDATE test_inputs SET file_missing_since = now() WHERE id = :i"), {"i": annotated['x.png']})
  db_session.commit()
  gone = browse(alice, path='/summary')
  assert (gone['inputs'], gone['coverage']['annotated'], gone['unlisted']) == (3, 2, {"count": 1, "missing_files": 1})
  # the collection's page lists it
  assert coverage(f'sets={replies}&collection={night}') == [3, 1, 3, []]
  # other filters: the numbers aren't about the same things
  assert browse(alice, 'label=car', path='/summary')['unlisted'] == {"count": 0, "missing_files": 0}
  # nor what the server doesn't reach, where people read the files at the same paths
  monkeypatch.setattr('backend.inputs.files.unreachable_folders', lambda: ['/data'])
  assert browse(alice, path='/summary')['coverage']['of'] == 4
  monkeypatch.setattr('backend.storage.shared_paths', lambda: True)
  assert browse(alice, path='/summary')['coverage']['of'] == 0


def test_people_disagree(annotated):
  alice, root, x, y, project = annotated['alice'], annotated['root'], annotated['x.png'], annotated['y.png'], {"project": "optics/denoise"}
  sets = [alice.post('/api/v1/annotation-sets', json={**project, "name": name, "editors": "everyone"}).get_json()['id'] for name in ('ratings', 'others')]
  def say(client, input_id, labels, annotation_set=sets[0], **body):
    answer = client.post(f'/api/v1/inputs/{input_id}/annotations', json={**project, "set": annotation_set, "region": None, "labels": labels, **body})
    assert answer.status_code == 201, answer.get_json()
    return answer.get_json()
  disagree = lambda query='': [a['labels'] for a in browse(alice, f'disagree=1&{query}')['annotations']]
  # one person changes their mind, two people in two sets, a note, a region: nobody disagrees
  say(alice, x, ["good"])
  say(alice, x, ["night"])
  say(root, x, ["bad"], sets[1])
  say(root, x, [], description="Which one?")
  say(root, x, ["bad"], region=BOX)
  # the same, said in another order
  say(alice, y, ["dark", "noisy"])
  same = say(root, y, ["noisy", "dark"])
  summary = lambda query='': browse(alice, query, path='/summary')
  assert disagree() == [] and summary()['disagreements'] == {"count": 0, "inputs": 0}
  tiles = lambda: {i['path']: i.get('disagreements') for i in alice.get('/api/v1/inputs?project=optics/denoise').get_json()['inputs']}
  assert tiles() == {"x.png": None, "y.png": None}

  say(root, x, ["nothing to mark"])
  assert disagree('group_by=input&sort=oldest') == [["good"], ["night"], ["nothing to mark"]]
  assert summary()['disagreements'] == {"count": 3, "inputs": 1} and summary('label=good')['disagreements'] == {"count": 1, "inputs": 1}
  assert [row['label'] for row in summary('disagree=1')['labels']] == ['good', 'night', 'nothing to mark']
  assert disagree('by=root') == [["nothing to mark"]] and disagree(f'sets={sets[1]}') == [] and disagree('q=night') == [["night"]]
  [said] = tiles()['x.png']
  assert said['set_id'] == sets[0] and [(o['user']['user_name'], o['labels']) for o in said['said']] == [('alice', ['good', 'night']), ('root', ['nothing to mark'])]
  # they come to agree
  assert tiles()['y.png'] is None
  assert root.patch(f"/api/v1/annotations/{same['id']}", json={**project, "version": same['version'], "labels": ["dark"]}).status_code == 200
  assert summary()['disagreements'] == {"count": 5, "inputs": 2}
  assert [(o['user']['user_name'], o['labels']) for o in tiles()['y.png'][0]['said']] == [('alice', ['dark', 'noisy']), ('root', ['dark'])]
  assert alice.get('/api/v1/inputs?project=optics/denoise&q=y.png').get_json()['inputs'][0]['whole_labels'] == ['dark', 'noisy']
  # an input's opinions are side by side in each set
  say(alice, x, ["fine"], sets[1])
  assert disagree('group_by=input&sort=oldest&q=x.png') == [["good"], ["night"], ["nothing to mark"], ["bad"], ["fine"]]


def test_filters_that_mean_nothing(annotated):
  for query, page, summary in (
    ('type=circle', 400, 400), ('week=soon', 400, 400), ('week=9999-12-31', 400, 400), ('q=%00', 400, 400), ('label=car&label=%00', 400, 400),
    ('sort=random', 400, 400), ('group_by=person', 400, 400), ('labels_sort=no', 400, 400), ('coverage=some', 400, 400),
    ('limit=a', 400, 400), ('limit=0', 400, 400), ('limit=201', 400, 400), ('offset=-1', 400, 400),
    # the other endpoint's parameters, and typos
    ('sort=recent', 200, 400), ('labels_q=car', 400, 200), ('set=labels/cars', 400, 400), ('sort=recent&colour=red', 400, 400),
    # as many people as it takes, and one more. The same one again isn't more
    (f"by={','.join(map(str, range(200)))}", 200, 200), (f"by={','.join(map(str, range(201)))}", 413, 413), (f"by={','.join(['alice'] * 201)}", 200, 200),
  ):
    codes = tuple(annotated['alice'].get(f'/api/v1/annotations{path}?project=optics/denoise&{query}').status_code for path in ('', '/summary'))
    assert codes == (page, summary), query
  typo = annotated['alice'].get('/api/v1/annotations?project=optics/denoise&set=labels/cars').get_json()
  assert typo['reason'] == 'unknown_parameter' and 'do you mean `sets`?' in typo['error']
