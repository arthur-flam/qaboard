"""
What the Annotations page shows (backend/inputs/annotation_browse.py): the filters, what each list counts, who sees what, the inputs without annotations.
"""
import pytest

from .test_annotations_sharing import world  # noqa: F401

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
    (f'set={cars}', ['point', 'large', 'small']),
    ('label=car&label=bike', ['point', 'large', 'small']),
    ('label=', ['photo']),
    ('label=&label=sign', ['bobs', 'photo']),
    ('type=whole&type=point', ['photo', 'point']),
    (f'by={bob_id}', ['bobs']),
    (f'by={alice_id},{bob_id}&type=bbox', ['bobs', 'large', 'small']),
    ('by=aaaaaaaaaaaaaaaa', []),
    ('by=none', []),
    # links written by hand
    ('set=labels/cars', ['point', 'large', 'small']),
    (f'set=labels/cars,{cars}&by=alice', ['point', 'large', 'small']),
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
    ('limit=2&offset=1', ['photo', 'point']),
  ):
    assert names(annotated, query) == expected, query
  assert [a['group_count'] for a in browse(annotated['alice'], 'group_by=label')['annotations']] == [2, 2, 1, 1, 1]
  page = browse(annotated['alice'], f'set={cars}&limit=1')
  assert (page['total'], [s['name'] for s in page['sets']]) == (3, ['labels/cars'])
  assert {key: page['annotations'][0]['input'][key] for key in ('id', 'name', 'full_path')} == {"id": annotated['y.png'], "name": "y.png", "full_path": "/data/y.png"}


def test_each_list_ignores_its_own_filter(annotated):
  cars = annotated['made']['cars']
  counts = lambda rows, key: {row[key]: row['count'] for row in rows}
  everything = browse(annotated['alice'], path='/summary')
  assert [everything[key] for key in ('total', 'inputs', 'project_inputs', 'annotated', 'labels_total', 'unlabeled')] == [5, 2, 2, 2, 4, 1]
  assert everything['labels'][0] == {"label": "car", "count": 2, "inputs": 2}
  assert (len(everything['weeks']), everything['weeks'][-1][1]) == (26, 5)
  assert everything['last_at'] == annotated['made']['bobs']['created_at']
  assert browse(annotated['alice'], 'label=no-such-label', path='/summary')['last_at'] is None

  one = browse(annotated['alice'], f"set={cars['id']}&label=car&week={everything['weeks'][-1][0]}", path='/summary')
  assert (one['total'], one['inputs']) == (2, 2)
  # with the label, in every set. In the set, every label
  assert counts(one['sets'], 'id') == {cars['id']: 2}
  assert counts(one['labels'], 'label') == {"car": 2, "bike": 1, "night": 1}
  assert counts(one['types'], 'type') == {"bbox": 2}
  assert [(p['user']['user_name'], p['count']) for p in one['people']] == [('alice', 2)]
  by_type = browse(annotated['alice'], 'type=point', path='/summary')
  assert counts(by_type['types'], 'type') == {"bbox": 3, "point": 1, "whole": 1}
  # the labels are searched and listed from the server: there can be thousands
  assert [row['label'] for row in browse(annotated['alice'], 'labels_q=I&labels_sort=rare', path='/summary')['labels']] == ['bike', 'night', 'sign']


def test_who_sees_what(annotated):
  # from bob's project: only what's on its inputs
  assert names(annotated, client='bob', project='mobile/night') == ['bobs', 'small']
  assert browse(annotated['bob'], project='mobile/night', path='/summary')['project_inputs'] == 1
  assert annotated['bob'].get('/api/v1/annotations?project=optics/denoise').status_code in (403, 404)
  cars = annotated['made']['cars']['public_id']
  change = lambda **fields: annotated['alice'].patch(f'/api/v1/annotation-sets/{cars}', json={"project": "optics/denoise", **fields}).status_code == 200
  # archived: only by name
  assert change(archived=True)
  assert names(annotated) == ['bobs', 'photo'] and names(annotated, f'set={cars}') == ['point', 'large', 'small']
  assert change(archived=False) and change(visibility='personal')
  assert names(annotated, client='bob', project='mobile/night') == ['bobs']
  hidden = annotated['bob'].get(f'/api/v1/annotations/summary?project=mobile/night&set={cars}')
  assert (hidden.status_code, hidden.get_json()['reason'], 'labels/cars' in hidden.get_json()['error']) == (404, 'annotation_set_not_found', False)
  # its name answers like one that no set has
  by_name = [annotated['bob'].get(f'/api/v1/annotations?project=mobile/night&set={name}') for name in ('labels/cars', 'labels/none')]
  assert [(a.status_code, a.get_json()['error'].replace('labels/none', 'labels/cars')) for a in by_name] == [(404, by_name[0].get_json()['error'])] * 2


def test_the_inputs_of_a_collection(annotated):
  alice, project = annotated['alice'], {"project": "optics/denoise"}
  made = alice.post('/api/v1/collections', json={**project, "name": "night", "inputs": [annotated['y.png']], "shared": False}).get_json()
  assert names(annotated, f"collection={made['public_id']}") == ['photo', 'point', 'large']
  assert annotated['bob'].get(f"/api/v1/annotations?project=mobile/night&collection={made['public_id']}").status_code == 404


def test_inputs_without_annotations(annotated):
  """The Inputs page lists what the coverage says is left"""
  cars = annotated['made']['cars']['public_id']
  paths = lambda query: [i['path'] for i in annotated['alice'].get(f'/api/v1/inputs?project=optics/denoise&{query}').get_json()['inputs']]
  assert paths('without_annotations=1') == []
  assert paths(f'without_annotations=1&annotation_set={cars}&label=bike') == ['x.png']
  assert annotated['alice'].delete(f"/api/v1/annotations/{annotated['made']['small']['id']}?version=1&project=optics/denoise").status_code == 200
  assert paths(f'without_annotations=1&annotation_set={cars}') == ['x.png']
  left = browse(annotated['alice'], f'set={cars}', path='/summary')
  assert (left['project_inputs'], left['annotated']) == (2, 1)
  assert annotated['alice'].get('/api/v1/inputs?project=optics/denoise&without_annotations=1&has_annotations=1').status_code == 400


@pytest.mark.parametrize('query', ['type=circle', 'sort=random', 'group_by=person', 'week=soon', 'week=9999-12-31', 'limit=a', 'q=%00', 'labels_sort=no'])
def test_filters_that_mean_nothing(annotated, query):
  codes = [annotated['alice'].get(f'/api/v1/annotations{path}?project=optics/denoise&{query}').status_code for path in ('', '/summary')]
  assert 400 in codes and set(codes) <= {200, 400}
