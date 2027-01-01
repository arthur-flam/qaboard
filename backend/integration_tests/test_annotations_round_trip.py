"""
What qaboard.annotations.find() gives, changed with update() and delete() or copied with save(), then the file of labels saved again: the real SDK, on the real server.
What the SDK sends by itself: tests/test_data_sdk.py. What the server decides, without a database: backend/tests/test_annotations_api.py
"""
import threading

import pytest

from qaboard.input_collections import CollectionError

from .test_annotations_sharing import world  # noqa: F401

PROJECT, IMAGE, SET = "optics/denoise", ("/data", "x.png"), "labels/road-users"
BOX = {"y": 20, "w": 30, "h": 40}
CAR, BUS = {"id": 1, "label": "car", "x": 10, **BOX}, {"id": 2, "label": "bus", "x": 40, **BOX}


@pytest.fixture
def sdk(world, monkeypatch):  # noqa: F811
  """The SDK as alice, a developer: its requests go to the server under test"""
  import qaboard.annotations
  import qaboard.results
  from backend.database import db_session
  from backend.models import RoleGrant
  RoleGrant.query.filter_by(resource_id=PROJECT).update({"role": 'developer'})
  db_session.commit()

  def request(server, path, params=None, token=None, method='GET', json=None):
    answer = world['alice'].open(f'/api/v1/{path}', method=method, json=json, query_string=params)
    if answer.status_code >= 400:
      raise qaboard.results.ResultsError(str(answer.get_json()), status=answer.status_code, body=answer.get_json())
    return answer.get_json()
  monkeypatch.setattr(qaboard.results, '_request', request)
  monkeypatch.setenv('QABOARD_URL', 'http://qaboard.test')
  return qaboard.annotations


def save(sdk, annotations, name=SET, **options):
  """What it says, without the set's name"""
  return str(sdk.save(name, {IMAGE: annotations}, project=PROJECT, **options)).split(': ', 1)[1]


def update(sdk, annotations):
  return str(sdk.update(annotations, project=PROJECT))


def delete(sdk, annotations):
  return str(sdk.delete(annotations, project=PROJECT))


def found(sdk, name=SET, **options):
  return [item.annotation for item in sdk.find(name, project=PROJECT, **{"whole_inputs": True, **options})]


def rows(world, name=SET):  # noqa: F811
  return [a for a in world['alice'].get(f"/api/v1/inputs/{world['x.png']}/annotations?project={PROJECT}&sets={name}").get_json()['annotations']]


def described(annotations):
  """["car@10"]: their labels, and where they are"""
  return sorted(f"{'+'.join(a['labels'])}@{a['region']['x'] if a['region'] else 'all'}" for a in annotations)


def state(world, name=SET):  # noqa: F811
  there = rows(world, name)
  # none gets a color of its own, whatever its set's
  assert not any(a['color'] for a in there)
  return described(there)


def edit(world, label, **values):  # noqa: F811
  """Someone changes the annotation with this label"""
  annotation = next(a for a in rows(world) if a['labels'] == [label])
  answer = world['root'].patch(f"/api/v1/annotations/{annotation['id']}", json={"version": annotation['version'], "project": PROJECT, **values})
  assert answer.status_code == 200, answer.get_json()


def draw(world, **annotation):  # noqa: F811
  answer = world['alice'].post(f"/api/v1/inputs/{world['x.png']}/annotations", json={"project": PROJECT, "set": SET, **annotation})
  assert answer.status_code == 201, answer.get_json()


def moved(annotation):
  return {**annotation, "region": {**annotation['region'], "x": annotation['region']['x'] + 5}}


# what the file says, what someone does then, the label of the annotation that the script is about, and everything that's there
KINDS = {
  'drawn': ([BUS], lambda world: draw(world, region={"x": 10, **BOX}, labels=["car"]), 'car', ['bus@40', 'car@10']),
  'imported': ([CAR, BUS], None, 'car', ['bus@40', 'car@10']),
  'corrected': ([CAR, BUS], lambda world: edit(world, 'car', labels=['truck']), 'truck', ['bus@40', 'truck@10']),
  'whole input': ([{"id": 1, "region": None, "label": "blurry"}, BUS], None, 'blurry', ['blurry@all', 'bus@40']),
  'two of the same': ([CAR, BUS, {**CAR, "id": 3}], None, 'car', ['bus@40', 'car@10', 'car@10']),
}
# what a script does to one of those that find() gave. None: it deletes it
CHANGES = {
  'as is': lambda annotation: annotation,
  'labeled': lambda annotation: {**annotation, "labels": ["van"]},
  'moved': moved,
  'deleted': None,
}
# (the annotations, the change): what update() or delete() says, what's there, and what save() says once the file is saved again. That never changes what's there
EXPECTED = {
  ('drawn', 'as is'): ('2 unchanged', ['bus@40', 'car@10'], '1 unchanged'),
  ('drawn', 'labeled'): ('1 updated, 1 unchanged', ['bus@40', 'van@10'], '1 unchanged'),
  ('drawn', 'moved'): ('1 updated, 1 unchanged', ['bus@40', 'car@15'], '1 unchanged'),
  ('drawn', 'deleted'): ('1 deleted', ['bus@40'], '1 unchanged'),
  ('imported', 'as is'): ('2 unchanged', ['bus@40', 'car@10'], '2 unchanged'),
  ('imported', 'labeled'): ('1 updated, 1 unchanged', ['bus@40', 'van@10'], '1 unchanged, 1 kept as they were'),
  ('imported', 'moved'): ('1 updated, 1 unchanged', ['bus@40', 'car@15'], '1 unchanged, 1 kept as they were'),
  ('imported', 'deleted'): ('1 deleted', ['bus@40'], '1 unchanged, 1 kept as they were'),
  ('corrected', 'as is'): ('2 unchanged', ['bus@40', 'truck@10'], '1 unchanged, 1 kept as they were'),
  ('corrected', 'labeled'): ('1 updated, 1 unchanged', ['bus@40', 'van@10'], '1 unchanged, 1 kept as they were'),
  ('corrected', 'moved'): ('1 updated, 1 unchanged', ['bus@40', 'truck@15'], '1 unchanged, 1 kept as they were'),
  ('corrected', 'deleted'): ('1 deleted', ['bus@40'], '1 unchanged, 1 kept as they were'),
  ('whole input', 'as is'): ('2 unchanged', ['blurry@all', 'bus@40'], '2 unchanged'),
  ('whole input', 'labeled'): ('1 updated, 1 unchanged', ['bus@40', 'van@all'], '1 unchanged, 1 kept as they were'),
  ('whole input', 'deleted'): ('1 deleted', ['bus@40'], '1 unchanged, 1 kept as they were'),
  ('two of the same', 'as is'): ('3 unchanged', ['bus@40', 'car@10', 'car@10'], '3 unchanged'),
  ('two of the same', 'labeled'): ('1 updated, 2 unchanged', ['bus@40', 'car@10', 'van@10'], '2 unchanged, 1 kept as they were'),
  ('two of the same', 'moved'): ('1 updated, 2 unchanged', ['bus@40', 'car@10', 'car@15'], '2 unchanged, 1 kept as they were'),
  ('two of the same', 'deleted'): ('1 deleted', ['bus@40', 'car@10'], '2 unchanged, 1 kept as they were'),
}


def set_up(sdk, world, kind, color):  # noqa: F811
  """(what the file says, the label of the annotation that changes)"""
  source, then, label, there = KINDS[kind]
  save(sdk, source, color=color)
  if then:
    then(world)
  assert state(world) == there
  return source, label


def one(annotations, label):
  return next(a for a in annotations if a['labels'] == [label])


def changed(annotations, label, change):
  """The annotations, the first with this label changed"""
  which = one(annotations, label)
  return [(CHANGES[change](a) if CHANGES[change] else None) if a is which else a for a in annotations if a is not which or CHANGES[change]]


@pytest.mark.parametrize('color', [None, '#e5484d'])
@pytest.mark.parametrize('kind,change', EXPECTED)
def test_changed_then_the_file_again(sdk, world, kind, change, color):  # noqa: F811
  source, label = set_up(sdk, world, kind, color)
  said, there, said_again = EXPECTED[kind, change]
  versions, read = {a['id']: (a['version'], a['method']) for a in rows(world)}, found(sdk)
  done = delete(sdk, [one(read, label)]) if change == 'deleted' else update(sdk, changed(read, label, change))
  assert (done, state(world)) == (said, there)
  # one version more for the one that changed, and how it was made is still true
  now = {a['id']: (a['version'], a['method']) for a in rows(world)}
  assert [(version - versions[id][0], method == versions[id][1]) for id, (version, method) in now.items() if now[id] != versions[id]] == ([(1, True)] if change in ('labeled', 'moved') else [])
  # the same script again, from what it read, then from what's there: nothing to change
  again = delete(sdk, [one(read, label)]) if change == 'deleted' else update(sdk, changed(read, label, change))
  assert again == ('1 unchanged' if change == 'deleted' else f'{len(there)} unchanged')
  assert (update(sdk, found(sdk)), state(world)) == (f'{len(there)} unchanged', there)
  for _ in range(2):
    assert (save(sdk, source), state(world)) == (said_again, there)


@pytest.mark.parametrize('color', [None, '#e5484d'])
@pytest.mark.parametrize('change', CHANGES)
@pytest.mark.parametrize('kind', KINDS)
def test_copied_to_another_set(sdk, world, kind, change, color):  # noqa: F811
  """Copies, that follow what they're copies of, as long as nobody changes them. The set they come from doesn't change"""
  if (kind, change) == ('whole input', 'moved'):
    return
  source, label = set_up(sdk, world, kind, color)
  before, copies = rows(world), changed(found(sdk), label, change)
  expected = described(copies)
  assert (save(sdk, copies, name='copy'), state(world, 'copy')) == (f'{len(copies)} added', expected)
  assert (save(sdk, copies, name='copy'), state(world, 'copy')) == (f'{len(copies)} unchanged', expected)
  assert rows(world) == before
  # without the change: the copies follow
  save(sdk, found(sdk), name='copy')
  assert state(world, 'copy') == state(world)
  # what the copies become is theirs, and the next copy keeps it
  copy = found(sdk, 'copy')
  assert update(sdk, [{**a, "labels": ["mine"]} for a in copy]) == f'{len(copy)} updated'
  assert save(sdk, found(sdk), name='copy') == f'{len(copy)} kept as they were'
  save(sdk, source)
  assert rows(world) == before


def test_a_set_is_never_saved_from_itself(sdk, world):  # noqa: F811
  """Taken for all that a source says, what find() left out would be deleted, and people's corrections undone. By any of its names, and with others around"""
  save(sdk, [CAR, BUS])
  draw(world, region={"x": 70, **BOX}, labels=["dog"])
  read, of_set = found(sdk), rows(world)[0]
  assert world['alice'].patch(f"/api/v1/annotation-sets/{of_set['set_public_id']}", json={"name": "labels/new-name", "project": PROJECT}).status_code == 200
  before = rows(world, 'labels/new-name')
  for name in (of_set['set_public_id'], SET, 'labels/new-name'):
    for which in (read, found(sdk, 'labels/new-name')):
      for annotations in (which, which[:1], [{"id": 9, "label": "cat", "x": 90, **BOX}, one(which, 'dog')], changed(which, 'car', 'labeled')):
        with pytest.raises(CollectionError) as refused:
          save(sdk, annotations, name=name)
        assert 'qaboard.annotations.update(' in str(refused.value) and rows(world, 'labels/new-name') == before
  # the same file, for another input: they're copies there
  assert str(sdk.save('copy', {("/data", "y.png"): read}, project=PROJECT)) == 'copy (new set): 3 added'


def test_empty_lists(sdk, world):  # noqa: F811
  """Bug: next to the corrections of another file, an empty list deleted all that the set had of its file"""
  other = ("/data", "y.png")
  sdk.save(SET, {IMAGE: [CAR, BUS], other: [BUS]}, project=PROJECT)
  cars = [item for item in sdk.find(SET, project=PROJECT) if item.annotation['labels'] == ['car']]
  by_file = {(item.database, item.path): [a for a in (item.annotation for item in cars)] if item.path == 'x.png' else [] for item in sdk.find(SET, project=PROJECT)}
  with pytest.raises(CollectionError):
    sdk.save(SET, by_file, project=PROJECT)
  assert len(list(sdk.find(SET, project=PROJECT))) == 3
  assert update(sdk, []) == delete(sdk, []) == 'nothing to change'
  # from a source, it's all there is
  assert str(sdk.save(SET, {other: []}, project=PROJECT)) == f'{SET}: 1 deleted' and state(world) == ['bus@40', 'car@10']


def test_someone_changed_it_since_it_was_read(sdk, world):  # noqa: F811
  save(sdk, [CAR, BUS])
  read = found(sdk)
  car = one(read, 'car')
  edit(world, 'car', labels=['truck'])
  stale = sdk.update(changed(read, 'car', 'labeled'), project=PROJECT)
  assert (str(stale), bool(stale), state(world)) == ('1 unchanged, 1 kept as they were', False, ['bus@40', 'truck@10'])
  assert stale.kept_annotations == [{"annotation": car['id'], "set": SET}]
  assert delete(sdk, [car]) == '1 kept as they were' and state(world) == ['bus@40', 'truck@10']
  # what wasn't changed isn't overwritten either, nor what both changed to the same
  assert update(sdk, read) == '2 unchanged'
  assert update(sdk, [{**a, "labels": ["truck"]} if a is car else a for a in read]) == '2 unchanged'
  # nor is one that was deleted
  truck = one(rows(world), 'truck')
  assert world['alice'].delete(f"/api/v1/annotations/{truck['id']}?version={truck['version']}&project={PROJECT}").status_code == 200
  assert update(sdk, read) == '2 unchanged' and state(world) == ['bus@40']
  assert update(sdk, changed(read, 'car', 'moved')) == '1 unchanged, 1 kept as they were' and state(world) == ['bus@40']
  # bug: said to be done, with the version that deleted it
  assert update(sdk, [{**car, "version": truck['version'] + 1, "labels": ["van"]}]) == '1 kept as they were' and state(world) == ['bus@40']
  # versions that it never had
  assert update(sdk, [{**one(read, 'bus'), "version": 9}]) == '1 kept as they were'
  # a script made all its changes from what it read at first: each is once
  assert update(sdk, changed(read, 'bus', 'labeled')) == '1 updated, 1 unchanged'
  assert update(sdk, changed(read, 'bus', 'labeled')) == '2 unchanged' and state(world) == ['van@40']


def test_edits_are_in_the_history_like_a_persons(sdk, world):  # noqa: F811
  from backend.models import AuditEvent
  save(sdk, [CAR], method='model:detector')
  update(sdk, changed(found(sdk), 'car', 'labeled'))
  annotation, = rows(world)
  history = lambda: [(c['action'], c['version'], c['changed_by']['user_name'], c['after']['labels'], c['after']['method'])  # noqa: E731
                     for c in reversed(world['alice'].get(f"/api/v1/annotations/{annotation['id']}/history?project={PROJECT}").get_json()['changes'])]
  assert history() == [('create', 1, 'alice', ['car'], 'model:detector'), ('update', 2, 'alice', ['van'], 'model:detector')]
  # when people change it to what the file says now, it follows the file again
  assert save(sdk, [{**CAR, "label": "van"}]) == '1 unchanged'
  assert save(sdk, [CAR]) == '1 updated'
  delete(sdk, found(sdk))
  assert history()[-1][:2] == ('delete', 4)
  event = AuditEvent.query.filter_by(action='annotation_set.edit').order_by(AuditEvent.id.desc()).first()
  assert (event.target_label, event.meta) == (SET, {"updated": 0, "deleted": 1, "inputs": 1})
  # and it's undone like theirs
  assert world['alice'].post(f"/api/v1/annotations/{annotation['id']}/restore", json={"version": 4, "project": PROJECT}).status_code == 200 and state(world) == ['car@10']


def test_the_docs_recipe(sdk, world):  # noqa: F811
  """website/docs/data-lifecycle.mdx: a label with a typo, in what people corrected, drew or said of whole inputs too, in several sets"""
  file = [{**CAR, "label": "cyclits"}, {"id": 3, "region": None, "label": "blurry"}, BUS]
  save(sdk, file)
  save(sdk, [{**CAR, "label": "cyclits"}], name='labels/night')
  draw(world, region={"x": 60, **BOX}, labels=["cyclits"])
  wrong = list(sdk.find("labels/*", labels='cyclits', project=PROJECT))
  for item in wrong:
    item.annotation["labels"] = ["cyclist"]
  assert update(sdk, wrong) == '3 updated'
  assert (state(world), state(world, 'labels/night')) == (['blurry@all', 'bus@40', 'cyclist@10', 'cyclist@60'], ['cyclist@10'])
  assert (save(sdk, file), state(world)) == ('2 unchanged, 1 kept as they were', ['blurry@all', 'bus@40', 'cyclist@10', 'cyclist@60'])
  # an item's region is its annotation's
  for item in wrong[:1]:
    item = next(i for i in sdk.find(SET, labels='bus', project=PROJECT))
    item.region["x"] = 45
    assert update(sdk, [item]) == '1 updated' and 'bus@45' in state(world)


def test_what_can_be_taken_off(sdk, world):  # noqa: F811
  save(sdk, [{**CAR, "description": "by night", "color": "#00ff00", "attributes": {"iscrowd": True}}], color='#e5484d')
  said = lambda: {key: rows(world)[0][key] for key in ('labels', 'description', 'color', 'attributes')}  # noqa: E731
  before = {"labels": ["car"], "description": "by night", "color": "#00ff00", "attributes": {"iscrowd": True}}
  annotation, = found(sdk)
  # what isn't there stays
  assert update(sdk, [{key: annotation[key] for key in ('id', 'version', 'method', 'labels')}]) == '1 unchanged' and said() == before
  assert update(sdk, [{**annotation, "description": None, "color": None, "attributes": None}]) == '1 updated'
  assert said() == {"labels": ["car"], "description": "", "color": None, "attributes": None}
  # its set's, then one of its own
  annotation, = found(sdk)
  assert annotation['color'] == annotation['set_color'] == '#e5484d'
  assert update(sdk, [{**annotation, "color": "#0000ff"}]) == '1 updated' and said()['color'] == '#0000ff' and 'set_color' not in found(sdk)[0]


def test_the_regions_of_items(sdk, world):  # noqa: F811
  """Given another region, like the recipe gives other labels; and a box taken off a time"""
  save(sdk, [CAR])
  draw(world, region={"type": "interval", "start": 1, "end": 2, "x": 40, **BOX}, labels=["bus"])
  for item in (items := list(sdk.find(SET, project=PROJECT))):
    off = {"x": None, "y": None, "w": None, "h": None} if item.region['type'] == 'interval' else {"x": 30}
    item.annotation['region'] = {**item.region, **off}
  assert update(sdk, items) == '2 updated'
  car, bus = (one(rows(world), label)['region'] for label in ('car', 'bus'))
  assert (car['x'], car['w']) == (30, 30)
  assert (bus['start'], bus['end'], bus.get('x')) == (1, 2, None)
  assert save(sdk, [CAR]) == '1 kept as they were'
  assert update(sdk, sdk.find(SET, project=PROJECT)) == '2 unchanged'


def test_the_color_of_the_set_changes_meanwhile(sdk, world):  # noqa: F811
  """Bug: compared with the one the set has now, the color of before became the annotations' own"""
  save(sdk, [CAR, BUS], color='#e5484d')
  read = found(sdk)
  assert world['alice'].patch(f"/api/v1/annotation-sets/{rows(world)[0]['set_public_id']}", json={"project": PROJECT, "color": "#00ff00"}).status_code == 200
  assert update(sdk, changed(read, 'car', 'labeled')) == '1 updated, 1 unchanged' and state(world) == ['bus@40', 'van@10']
  # nor is it the copies'
  assert save(sdk, read, name='copy') == '2 added' and state(world, 'copy') == ['bus@40', 'car@10']


def test_tables(sdk, world):  # noqa: F811
  """pandas has NaN where a row has no value, and then floats for the versions"""
  nan = float('nan')
  save(sdk, [CAR, BUS])
  read = found(sdk)
  columns = {key for a in read for key in a}
  table = [{**dict.fromkeys(columns, nan), "description": nan, "color": nan, "attributes": nan, **a, "version": float(a['version'])} for a in read]
  assert update(sdk, table) == '2 unchanged'
  assert update(sdk, changed(table, 'car', 'labeled')) == '1 updated, 1 unchanged'
  # new ones in the same table: only for another set
  new = {**dict.fromkeys(table[0], nan), "region": {"type": "bbox", "x": 90, **BOX}, "labels": ["dog"]}
  assert save(sdk, [*table, new], name='copy') == '3 added' and state(world, 'copy') == ['bus@40', 'car@10', 'dog@90']
  assert save(sdk, [*table, new], name='copy') == '3 unchanged'
  with pytest.raises(CollectionError, match="To add annotations: qaboard.annotations.save"):
    update(sdk, [*table, new])
  assert delete(sdk, [{**a, "version": float(a['version'])} for a in found(sdk)]) == '2 deleted'


def test_as_they_were_on_a_day(sdk, world):  # noqa: F811
  """An older version given back as it was read changes nothing: update() isn't an undo"""
  save(sdk, [CAR, BUS])
  read = found(sdk)
  edit(world, 'car', labels=['truck'])
  edit(world, 'truck', region={"x": 12})
  assert update(sdk, read) == '2 unchanged' and state(world) == ['bus@40', 'truck@12']


def test_what_cant_be_an_edit(sdk, world):  # noqa: F811
  save(sdk, [{**CAR, "region": {"image_width": 100, "image_height": 80}}, {"id": 3, "region": None, "label": "blurry"}, BUS])
  read = found(sdk)
  car, blurry = one(read, 'car'), one(read, 'blurry')
  point = {"type": "point", "x": 10, "y": 20}
  out = {**car['region'], "x": 80}
  for wrong, why in (({**car, "region": None}, "about a region"), ({**blurry, "region": point}, "about the whole input"), ({**car, "region": point}, "a region's type doesn't change"), ({**car, "region": out}, "goes out of the image"),
                     ({**car, "version": "two"}, "version"), ({**blurry, "labels": []}, "label"), ({**car, "labels": 5}, "labels"), ({**car, "id": "nope"}, "must be an id")):
    saved = sdk.update([*[a for a in read if a['labels'] != wrong['labels'] and a['id'] != wrong['id']], wrong], project=PROJECT)
    assert why in saved.refused[0]['error'] and saved.refused[0]['annotation'] == wrong['id'] and saved.refused[0]['index'] >= 2, saved
    # it stays as it was
    assert not saved and described(rows(world)) == described(read), (why, saved)
  # twice in the list, also by both its ids, or to delete it too
  number = one(rows(world), 'car')['id']
  for second in ({**car, "labels": ["van"]}, {**car, "id": number, "labels": ["van"]}):
    twice = sdk.update([car, second], project=PROJECT)
    assert (twice.unchanged, twice.refused[0]['error']) == (1, "This annotation is there twice") and len(rows(world)) == 3
  twice = sdk.delete([{**car, "id": number}, car], project=PROJECT)
  assert (twice.deleted, len(twice.refused)) == (1, 1)


def send(client, *edits, project=PROJECT):
  answer = client.post('/api/v1/annotations/edit', json={"project": project, "edits": list(edits)})
  return answer.status_code, answer.get_json()


def test_who_can(sdk, world):  # noqa: F811
  """In a set that someone else edits, nothing of it changes"""
  answer = world['root'].post('/api/v1/annotations/import', json={"project": PROJECT, "set": SET, "inputs": [{"input": world['x.png'], "annotations": [{"region": {"x": 10, **BOX}, "labels": ["car"]}]}]})
  assert answer.status_code == 200
  save(sdk, [BUS], name='alice/mine')
  read = found(sdk, [SET, 'alice/mine'])
  for refuses in (lambda: update(sdk, [{**a, "labels": ["van"]} for a in read]), lambda: delete(sdk, read)):
    with pytest.raises(CollectionError) as refused:
      refuses()
    assert refused.value.status == 403 and (state(world), state(world, 'alice/mine')) == (['car@10'], ['bus@40'])
  # a copy is theirs
  assert save(sdk, found(sdk), name='alice/copy') == '1 added'


def test_what_one_cant_see(sdk, world):  # noqa: F811
  """Bug: the answer said whether an annotation exists, and its public id. Whatever is asked of one, it's the answer of those that don't exist"""
  bob, number = world['bob'], 99_999_999
  save(sdk, [CAR, BUS], name='alice/secret', visibility='personal', color='#123456')
  truck, bus = sorted(rows(world, 'alice/secret'), key=lambda a: a['region']['x'])
  assert world['alice'].patch(f"/api/v1/annotations/{truck['id']}", json={"version": 1, "project": PROJECT, "labels": ["truck"]}).status_code == 200
  assert world['alice'].delete(f"/api/v1/annotations/{bus['id']}?version=1&project={PROJECT}").status_code == 200
  asked = [{"version": version, **values} for version in (1, 2, 3) for values in ({"labels": ["truck"]}, {"labels": ["car"]}, {"color": "#123456"}, {"region": None}, {"labels": 5}, {}, {"deleted": True})]
  for project in (PROJECT, 'mobile/night'):
    for hidden, unknown in ((truck['id'], number), (bus['id'], number), (truck['public_id'], 'a' * 16), (bus['public_id'], 'a' * 16)):
      for edit_ in asked:
        answers = [send(bob, {"annotation": ref, **edit_}, project=project) for ref in (hidden, unknown)]
        assert [(status, {**answer, "refused": [{**refused, "annotation": None} for refused in answer.get('refused', [])]}) for status, answer in answers][0] == (
          answers[1][0], {**answers[1][1], "refused": [{**refused, "annotation": None} for refused in answers[1][1].get('refused', [])]}), edit_
    # twice, by both its ids: nothing says that they're the same
    both = send(bob, {"annotation": truck['id'], "version": 1, "labels": ["x"]}, {"annotation": truck['public_id'], "version": 1, "labels": ["x"]}, project=project)[1]
    assert both.get('refused') is None or [refused['error'] for refused in both['refused']] == ["This annotation doesn't exist"] * 2
  # an import that names them: new ones, called so
  for name in (truck['public_id'], 'a' * 16):
    answer = bob.post('/api/v1/annotations/import', json={"project": 'mobile/night', "set": f"bob/{name[:3]}", "inputs": [{"input": world['x.png'], "annotations": [{"id": name, "region": {"x": 1, **BOX}}]}]}).get_json()
    assert (answer['added'], answer['refused']) == (1, [])
  # seen from a project that doesn't have the input: neither for who owns the set
  y = world['alice'].post(f"/api/v1/inputs/{world['y.png']}/annotations", json={"project": PROJECT, "region": {"x": 1, **BOX}}).get_json()
  assert send(world['alice'], {"annotation": y['id'], "version": 1, "labels": ["x"]}, project='mobile/night')[1].get('updated', 0) == 0


def test_an_older_qa(sdk, world):  # noqa: F811
  """It gives back those of find() like a file's: by their file's id, by QA-Board's when they were drawn, with the color of the set"""
  save(sdk, [CAR, BUS], color='#e5484d')
  draw(world, region={"x": 70, **BOX}, labels=["dog"])
  def import_(name, *annotations):
    inputs = [{"input": world['x.png'], "annotations": [{"id": a.get('external_id') or a['id'], **{key: a[key] for key in ('region', 'labels')}} for a in annotations]}]
    return world['alice'].post('/api/v1/annotations/import', json={"project": PROJECT, "set": name, "inputs": inputs})
  read = found(sdk)
  # one that someone drew there: it isn't copied, and nothing is deleted
  refused = import_(SET, one(read, 'dog'))
  assert (refused.status_code, refused.get_json()['reason']) == (400, 'already_in_set') and '/annotations/edit' in refused.get_json()['error']
  assert state(world) == ['bus@40', 'car@10', 'dog@70']
  # bug: in another set, the copies that it made were made again by today's `qa`, that names them otherwise
  assert import_('copy', *read).get_json()['added'] == 3
  assert save(sdk, read, name='copy') == '3 unchanged'
  assert save(sdk, changed(read, 'car', 'moved'), name='copy') == '1 updated, 2 unchanged'


def test_ids_that_are_taken(sdk, world):  # noqa: F811
  """Two sets whose files number them the same, in a third"""
  save(sdk, [CAR, BUS])
  save(sdk, [{**CAR, "label": "dog"}, {**BUS, "label": "cat"}], name='labels/animals')
  for said in ('4 added', '4 unchanged'):
    assert save(sdk, found(sdk, [SET, 'labels/animals']), name='all') == said and state(world, 'all') == ['bus@40', 'car@10', 'cat@40', 'dog@10']
  # with what the script adds, each time it runs
  new = {"label": "van", "x": 70, **BOX}
  for said in ('1 added, 4 unchanged', '5 unchanged'):
    assert save(sdk, [*found(sdk, [SET, 'labels/animals']), new], name='all') == said


def test_someone_changes_it_while_it_runs(sdk, world, monkeypatch):  # noqa: F811
  """Between what it read and its locks"""
  from backend.inputs import annotation_catalog
  save(sdk, [CAR, BUS])
  read, real = found(sdk), annotation_catalog.lock_annotations
  def lock(ids):
    monkeypatch.setattr(annotation_catalog, 'lock_annotations', real)
    person = threading.Thread(target=lambda: edit(world, 'car', labels=['truck']))
    person.start()
    person.join()
    return real(ids)
  monkeypatch.setattr(annotation_catalog, 'lock_annotations', lock)
  assert update(sdk, [{**a, "labels": ["van"]} for a in read]) == '1 updated, 1 kept as they were' and state(world) == ['truck@10', 'van@40']


def test_several_requests(sdk, world, monkeypatch):  # noqa: F811
  """Of which one fails: it says what's done, and the script can run again"""
  import qaboard.results
  monkeypatch.setattr(sdk, 'SAVED_ANNOTATIONS', 2)
  save(sdk, [{"id": n, "label": "car", "x": n, **BOX} for n in range(5)])
  read, real, asked = found(sdk), qaboard.results._request, []
  def request(server, path, *args, **kwargs):
    asked.append(path)
    if asked.count('annotations/edit') == 2 and path == 'annotations/edit':
      raise qaboard.results.ResultsError('Bad gateway', status=502)
    return real(server, path, *args, **kwargs)
  monkeypatch.setattr(qaboard.results, '_request', request)
  wrong = [{**a, "labels": ["van"] if n != 4 else 5} for n, a in enumerate(read)]
  with pytest.raises(CollectionError, match="The first 2 of 5 are done: 2 updated"):
    update(sdk, wrong)
  again = sdk.update(wrong, project=PROJECT)
  assert (str(again), again.refused[0]['index']) == ('2 updated, 2 unchanged, 1 refused', 4)


def test_an_older_server(sdk, world, monkeypatch):  # noqa: F811
  import qaboard.results
  save(sdk, [CAR])
  read, real = found(sdk), qaboard.results._request
  def request(server, path, *args, **kwargs):
    # no such route, and no JSON
    if path == 'annotations/edit':
      raise qaboard.results.ResultsError('Not found', status=404)
    return real(server, path, *args, **kwargs)
  monkeypatch.setattr(qaboard.results, '_request', request)
  for function in (sdk.update, sdk.delete):
    with pytest.raises(CollectionError, match="server is older than your `qa`.*Nothing was changed"):
      function(read, project=PROJECT)
  # copies are like a source's
  assert save(sdk, read, name='copy') == '1 added' and state(world) == ['car@10']
