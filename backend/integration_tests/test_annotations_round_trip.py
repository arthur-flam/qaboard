"""
What qaboard.annotations.find() gives, saved back with save(), changed or not, then the file of labels saved again: the real SDK, on the real server.
What the SDK sends by itself: tests/test_data_sdk.py. What the server decides, without a database: backend/tests/test_annotations_api.py
"""
import json

import pytest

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
# what a script does to one of those that find() gave
CHANGES = {
  'as is': lambda annotation: [annotation],
  'labeled': lambda annotation: [{**annotation, "labels": ["van"]}],
  'moved': lambda annotation: [moved(annotation)],
  'removed': lambda annotation: [],
}
# (the annotations, the change): what save() says, what's there, and the same once the file is saved again
EXPECTED = {
  ('drawn', 'as is'): ('2 unchanged', ['bus@40', 'car@10'], '1 unchanged', ['bus@40', 'car@10']),
  ('drawn', 'labeled'): ('1 updated, 1 unchanged', ['bus@40', 'van@10'], '1 unchanged', ['bus@40', 'van@10']),
  ('drawn', 'moved'): ('1 updated, 1 unchanged', ['bus@40', 'car@15'], '1 unchanged', ['bus@40', 'car@15']),
  ('drawn', 'removed'): ('1 unchanged', ['bus@40', 'car@10'], '1 unchanged', ['bus@40', 'car@10']),
  ('drawn', 'removed, complete'): ('1 unchanged', ['bus@40', 'car@10'], '1 unchanged', ['bus@40', 'car@10']),
  ('imported', 'as is'): ('2 unchanged', ['bus@40', 'car@10'], '2 unchanged', ['bus@40', 'car@10']),
  ('imported', 'labeled'): ('1 updated, 1 unchanged', ['bus@40', 'van@10'], '1 unchanged, 1 kept as they were', ['bus@40', 'van@10']),
  ('imported', 'moved'): ('1 updated, 1 unchanged', ['bus@40', 'car@15'], '1 unchanged, 1 kept as they were', ['bus@40', 'car@15']),
  ('imported', 'removed'): ('1 unchanged, 1 not given, kept', ['bus@40', 'car@10'], '2 unchanged', ['bus@40', 'car@10']),
  # like when the file doesn't have it anymore: it still does
  ('imported', 'removed, complete'): ('1 deleted, 1 unchanged', ['bus@40'], '1 added, 1 unchanged', ['bus@40', 'car@10']),
  ('corrected', 'as is'): ('2 unchanged', ['bus@40', 'truck@10'], '1 unchanged, 1 kept as they were', ['bus@40', 'truck@10']),
  ('corrected', 'labeled'): ('1 updated, 1 unchanged', ['bus@40', 'van@10'], '1 unchanged, 1 kept as they were', ['bus@40', 'van@10']),
  ('corrected', 'moved'): ('1 updated, 1 unchanged', ['bus@40', 'truck@15'], '1 unchanged, 1 kept as they were', ['bus@40', 'truck@15']),
  ('corrected', 'removed'): ('1 unchanged, 1 not given, kept', ['bus@40', 'truck@10'], '1 unchanged, 1 kept as they were', ['bus@40', 'truck@10']),
  ('corrected', 'removed, complete'): ('1 unchanged, 1 kept as they were', ['bus@40', 'truck@10'], '1 unchanged, 1 kept as they were', ['bus@40', 'truck@10']),
  ('whole input', 'as is'): ('2 unchanged', ['blurry@all', 'bus@40'], '2 unchanged', ['blurry@all', 'bus@40']),
  ('whole input', 'labeled'): ('1 updated, 1 unchanged', ['bus@40', 'van@all'], '1 unchanged, 1 kept as they were', ['bus@40', 'van@all']),
  ('whole input', 'removed'): ('1 unchanged, 1 not given, kept', ['blurry@all', 'bus@40'], '2 unchanged', ['blurry@all', 'bus@40']),
  ('whole input', 'removed, complete'): ('1 deleted, 1 unchanged', ['bus@40'], '1 added, 1 unchanged', ['blurry@all', 'bus@40']),
  ('two of the same', 'as is'): ('3 unchanged', ['bus@40', 'car@10', 'car@10'], '3 unchanged', ['bus@40', 'car@10', 'car@10']),
  ('two of the same', 'labeled'): ('1 updated, 2 unchanged', ['bus@40', 'car@10', 'van@10'], '2 unchanged, 1 kept as they were', ['bus@40', 'car@10', 'van@10']),
  ('two of the same', 'moved'): ('1 updated, 2 unchanged', ['bus@40', 'car@10', 'car@15'], '2 unchanged, 1 kept as they were', ['bus@40', 'car@10', 'car@15']),
  ('two of the same', 'removed'): ('2 unchanged, 1 not given, kept', ['bus@40', 'car@10', 'car@10'], '3 unchanged', ['bus@40', 'car@10', 'car@10']),
  ('two of the same', 'removed, complete'): ('1 deleted, 2 unchanged', ['bus@40', 'car@10'], '1 added, 2 unchanged', ['bus@40', 'car@10', 'car@10']),
}


def set_up(sdk, world, kind, color):  # noqa: F811
  """(what the file says, the label of the annotation that changes)"""
  source, then, label, there = KINDS[kind]
  save(sdk, source, color=color)
  if then:
    then(world)
  assert state(world) == there
  return source, label


def changed(annotations, label, change):
  """The annotations, the first with this label changed"""
  which = next(a for a in annotations if a['labels'] == [label])
  return [new for a in annotations for new in (CHANGES[change](a) if a is which else [a])]


@pytest.mark.parametrize('color', [None, '#e5484d'])
@pytest.mark.parametrize('kind,change', EXPECTED)
def test_given_back_then_the_file_again(sdk, world, kind, change, color):  # noqa: F811
  source, label = set_up(sdk, world, kind, color)
  change, _, complete = change.partition(', ')
  said, there, said_again, there_again = EXPECTED[kind, f'{change}, {complete}' if complete else change]
  versions = {a['id']: (a['version'], a['method']) for a in rows(world)}
  assert (save(sdk, changed(found(sdk), label, change), complete=bool(complete)), state(world)) == (said, there)
  # one version more for the one that changed, and how it was made is still true
  now = {a['id']: (a['version'], a['method']) for a in rows(world)}
  assert {id: (version - versions[id][0], method == versions[id][1]) for id, (version, method) in now.items() if now[id] != versions[id]} == (
    {id: (1, True) for id in now if now[id] != versions[id]})
  assert sum(now[id] != versions[id] for id in now) == (change in ('labeled', 'moved'))
  # once more what was read, or what is there: nothing to change
  assert (save(sdk, found(sdk)), state(world)) == (f'{len(there)} unchanged', there)
  assert (save(sdk, source), state(world)) == (said_again, there_again)
  assert (save(sdk, source), state(world)) == (said_again.replace('1 added, 1 unchanged', '2 unchanged').replace('1 added, 2 unchanged', '3 unchanged'), there_again)


@pytest.mark.parametrize('color', [None, '#e5484d'])
@pytest.mark.parametrize('change', CHANGES)
@pytest.mark.parametrize('kind', KINDS)
def test_saved_in_another_set(sdk, world, kind, change, color):  # noqa: F811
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
  save(sdk, source)
  assert rows(world) == before


def test_someone_changed_it_since_it_was_read(sdk, world):  # noqa: F811
  save(sdk, [CAR, BUS])
  read = found(sdk)
  edit(world, 'car', labels=['truck'])
  stale = sdk.save(SET, {IMAGE: changed(read, 'car', 'labeled')}, project=PROJECT)
  assert (str(stale), state(world)) == (f'{SET}: 1 unchanged, 1 kept as they were', ['bus@40', 'truck@10'])
  assert stale.kept_annotations == [{"input": "/data/x.png", "id": "1", "annotation": next(a['id'] for a in read if a['labels'] == ['car'])}]
  # what wasn't changed isn't overwritten either, nor what both changed to the same
  assert save(sdk, read) == '2 unchanged'
  assert save(sdk, [{**a, "labels": ["truck"]} if a['labels'] == ['car'] else a for a in read]) == '2 unchanged'
  # nor is one that was deleted
  truck = next(a for a in rows(world) if a['labels'] == ['truck'])
  assert world['alice'].delete(f"/api/v1/annotations/{truck['id']}?version={truck['version']}&project={PROJECT}").status_code == 200
  assert save(sdk, read) == '2 unchanged' and state(world) == ['bus@40']
  assert save(sdk, changed(read, 'car', 'moved')) == '1 unchanged, 1 kept as they were' and state(world) == ['bus@40']
  # a script made all its changes from what it read at first: each is once
  assert save(sdk, changed(read, 'bus', 'labeled')) == '1 updated, 1 unchanged'
  assert save(sdk, changed(read, 'bus', 'labeled')) == '2 unchanged' and state(world) == ['van@40']


def test_an_edit_is_in_the_history_like_a_persons(sdk, world):  # noqa: F811
  save(sdk, [CAR], method='model:detector')
  save(sdk, changed(found(sdk), 'car', 'labeled'), method='script')
  annotation, = rows(world)
  first, second = reversed(world['alice'].get(f"/api/v1/annotations/{annotation['id']}/history?project={PROJECT}").get_json()['changes'])
  assert (second['action'], second['version'], second['changed_by']['user_name'], second['before']['labels'], second['after']['labels']) == ('update', 2, 'alice', ['car'], ['van'])
  assert annotation['method'] == first['after']['method'] == second['after']['method'] == 'model:detector'
  # when people change it to what the file says now, it follows the file again
  assert save(sdk, [{**CAR, "label": "van"}]) == '1 unchanged'
  assert save(sdk, [CAR]) == '1 updated'


def test_only_some_are_given_back(sdk, world):  # noqa: F811
  """The docs' recipe: a label with a typo, in what people corrected, drew or said of whole inputs too"""
  file = [{**CAR, "label": "cyclits"}, {"id": 3, "region": None, "label": "blurry"}, BUS]
  save(sdk, file)
  draw(world, region={"x": 60, **BOX}, labels=["cyclits"])
  fixed = [{**a, "labels": ["cyclist"]} for a in found(sdk, labels='cyclits')]
  assert (save(sdk, fixed), state(world)) == ('2 updated, 2 not given, kept', ['blurry@all', 'bus@40', 'cyclist@10', 'cyclist@60'])
  assert (save(sdk, file), state(world)) == ('2 unchanged, 1 kept as they were', ['blurry@all', 'bus@40', 'cyclist@10', 'cyclist@60'])


@pytest.mark.parametrize('complete', [False, True])
def test_ids_that_are_taken(sdk, world, complete):  # noqa: F811
  """Bug: what find() left out kept its id, and a new annotation that the script called the same made every save() fail"""
  save(sdk, [{"id": 1, "region": None, "label": "blurry"}, BUS])
  boxes = found(sdk, whole_inputs=False)
  assert save(sdk, [*boxes, CAR, {**CAR, "id": 2, "x": 70}], complete=complete) == ('2 added, 1 deleted, 1 unchanged' if complete else '2 added, 1 unchanged, 1 not given, kept')
  # those of another set, numbered like the ones that are there
  save(sdk, [{**CAR, "label": "dog"}, {**BUS, "label": "cat"}], name='labels/animals')
  assert save(sdk, found(sdk, 'labels/animals')).startswith('2 added')
  assert state(world) == sorted([*([] if complete else ['blurry@all']), 'bus@40', 'car@10', 'car@70', 'cat@40', 'dog@10'])
  # and two sets whose files number them the same, in a third
  save(sdk, found(sdk, [SET, 'labels/animals']), name='all')
  assert state(world, 'all') == sorted([*state(world), 'cat@40', 'dog@10'])


def test_found_and_new_ones_together(sdk, world):  # noqa: F811
  """A script that adds some to what find() gives, each time it runs: once. Where there's one already, it's another one"""
  save(sdk, [CAR])
  new = {"label": "dog", "x": 10, **BOX}
  assert save(sdk, [*found(sdk), new]) == '1 added, 1 unchanged'
  for _ in range(2):
    assert save(sdk, [*found(sdk), new]) == '3 unchanged' and state(world) == ['car@10', 'dog@10']
  # without what it found: it's there too
  assert save(sdk, [{**new, "label": "cat"}, *[a for a in found(sdk) if a['labels'] == ['car']]]) == '1 added, 1 unchanged, 1 not given, kept'
  # it changed the one it had added
  assert save(sdk, [*changed(found(sdk), 'dog', 'labeled'), new]) == '1 added, 1 updated, 2 unchanged' and state(world) == ['car@10', 'cat@10', 'dog@10', 'van@10']


def test_every_name_of_the_set(sdk, world):  # noqa: F811
  """Bug: the SDK compared names, so with its id or a name it had, what was drawn in it was copied"""
  save(sdk, [BUS])
  draw(world, region={"x": 10, **BOX}, labels=["car"])
  of_set = rows(world)[0]
  read = found(sdk)
  renamed = world['alice'].patch(f"/api/v1/annotation-sets/{of_set['set_public_id']}", json={"name": "labels/new-name", "project": PROJECT})
  assert renamed.status_code == 200, renamed.get_json()
  for name in (of_set['set_public_id'], SET, 'labels/new-name'):
    assert save(sdk, read, name=name) == '2 unchanged'
  assert save(sdk, changed(read, 'car', 'labeled'), name=SET) == '1 updated, 1 unchanged' and len(rows(world, 'labels/new-name')) == 2


def test_as_they_were_on_a_day(sdk, world):  # noqa: F811
  """An older version given back as it was read changes nothing: save() isn't an undo"""
  save(sdk, [CAR, BUS])
  read = found(sdk)
  edit(world, 'car', labels=['truck'])
  edit(world, 'truck', region={"x": 12})
  assert save(sdk, read) == '2 unchanged' and state(world) == ['bus@40', 'truck@12']


def test_what_cant_be_an_edit(sdk, world):  # noqa: F811
  save(sdk, [CAR, {"id": 3, "region": None, "label": "blurry"}, BUS])
  read = found(sdk)
  car, blurry = (next(a for a in read if a['labels'] == [label]) for label in ('car', 'blurry'))
  point = {"type": "point", "x": 10, "y": 20}
  out = {**car['region'], "x": 10_000, "image_width": 100, "image_height": 80}
  for wrong, why in (({**car, "region": None}, "about a region of type bbox, which doesn't change"), ({**blurry, "region": point}, "about the whole input, which doesn't change"),
                     ({**car, "region": point}, "about a region of type bbox"), ({**car, "region": out}, "image"), ({**car, "version": None}, "version"), ({**blurry, "labels": []}, "needs a label")):
    saved = sdk.save(SET, {IMAGE: [wrong, *[a for a in read if a['id'] != wrong['id']]]}, project=PROJECT, complete=True)
    assert why in saved.refused[0]['error'] and saved.refused[0]['annotation'] == wrong['id'], saved
    # it stays as it was
    assert (bool(saved), saved.unchanged, saved.kept) == (False, 2, 1) and described(rows(world)) == described(read), (why, saved)
  # twice in the list
  twice = sdk.save(SET, {IMAGE: [car, {**car, "labels": ["van"]}]}, project=PROJECT)
  assert (twice.unchanged, twice.refused[0]['error']) == (1, "This annotation is there twice") and len(rows(world)) == 3


def test_who_can(sdk, world):  # noqa: F811
  """In a set that someone else edits, nothing of it changes"""
  answer = world['root'].post('/api/v1/annotations/import', json={"project": PROJECT, "set": SET, "inputs": [{"input": world['x.png'], "annotations": [{"region": {"x": 10, **BOX}, "labels": ["car"]}]}]})
  assert answer.status_code == 200
  from qaboard.input_collections import CollectionError
  with pytest.raises(CollectionError) as refused:
    save(sdk, changed(found(sdk), 'car', 'labeled'))
  assert refused.value.status == 403 and state(world) == ['car@10']
  # a copy is theirs
  assert save(sdk, found(sdk), name='alice/mine') == '1 added'


def test_an_older_qa(sdk, world):  # noqa: F811
  """It gives them back like a file's: by their file's id, by QA-Board's when they were drawn, with the color of the set"""
  save(sdk, [CAR], color='#e5484d')
  draw(world, region={"x": 40, **BOX}, labels=["bus"])
  def send(name, *annotations):
    inputs = [{"input": world['x.png'], "annotations": [{"id": a.get('external_id') or a['id'], **{key: a[key] for key in ('region', 'labels')}} for a in annotations]}]
    return world['alice'].post('/api/v1/annotations/import', json={"project": PROJECT, "set": name, "inputs": inputs}).get_json()
  car, bus = sorted(found(sdk), key=lambda a: a['region']['x'])
  # not a copy, and nothing is deleted
  answer = send(SET, bus)
  assert (answer['added'], answer['deleted'], answer['kept']) == (0, 0, 1) and "someone drew in this set" in answer['refused'][0]['error'], json.dumps(answer)
  assert state(world) == ['bus@40', 'car@10']
  # in another set, the same copies as the ones of today's
  assert send('copy', bus)['added'] == 1
  assert save(sdk, [bus], name='copy') == '1 unchanged'
