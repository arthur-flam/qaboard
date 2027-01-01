"""
What the web app's editor needs to save each change once, as who made it (docs/design/annotations-editor.md): annotations whose public id the
client chose, sent again when their answer was lost, and the header that says who it thinks is signed in.
"""
from concurrent.futures import ThreadPoolExecutor

import pytest

from .test_annotations_sharing import REGION, world  # noqa: F401 (a fixture)

CHOSEN, OTHER = 'chosenbyalicexyz', 'chosenbybobabcde'
HEADER = 'X-QABoard-Signed-In-As'


@pytest.fixture
def add(world):  # noqa: F811
  """Adds an annotation with a public id, as alice on x.png unless said"""
  def add(client=world['alice'], input_id=world['x.png'], project='optics/denoise', public_id=CHOSEN, **fields):
    return client.post(f'/api/v1/inputs/{input_id}/annotations', json={"project": project, "region": REGION, "labels": ["car"], "public_id": public_id, **fields})
  return add


def rows():
  """(public id, its version, its changes, how many times it was audited) of all annotations"""
  from sqlalchemy import text
  from backend.database import db_session
  db_session.remove()
  return [tuple(row) for row in db_session.execute(text("""
    SELECT a.public_id, a.version, (SELECT count(*) FROM annotation_changes c WHERE c.annotation_id = a.id),
      (SELECT count(*) FROM audit_events e WHERE e.action = 'annotation.create' AND e.target_id = CAST(a.id AS text))
    FROM annotations a ORDER BY a.id
  """))]


def test_sent_again(add):
  first = add()
  assert (first.status_code, first.get_json()['public_id']) == (201, CHOSEN)
  again = add()
  assert (again.status_code, again.get_json()) == (200, first.get_json())
  assert rows() == [(CHOSEN, 1, 1, 1)]


def test_at_the_same_time(add, world):  # noqa: F811
  # each with their first annotation: the set it makes for them is made once too
  with ThreadPoolExecutor(6) as pool:
    answers = list(pool.map(lambda _: add(), range(6)))
  assert sorted(a.status_code for a in answers) == [200] * 5 + [201], [a.get_json() for a in answers]
  assert len({a.get_json()['id'] for a in answers}) == 1
  assert rows() == [(CHOSEN, 1, 1, 1)]
  assert [s['name'] for s in world['alice'].get('/api/v1/annotation-sets?project=optics/denoise').get_json()['sets']] == ['alice/annotations']


def test_one_waits_for_the_other(add, world):  # noqa: F811
  """The first isn't done when the second comes: a proxy gave up on it (504), and it was sent again"""
  import time
  from backend.database import db_session
  from backend.inputs import annotation_catalog
  from backend.models import User
  set_id = add(public_id=None).get_json()['set_id']
  alice = User.query.filter_by(user_name='alice').one().id
  annotation_catalog.create_annotation(set_id, world['x.png'], {'region': {'type': 'bbox', **REGION}, 'labels': ['car']}, alice, public_id=CHOSEN)
  with ThreadPoolExecutor(1) as pool:
    second = pool.submit(add)
    time.sleep(0.5)
    assert not second.done()
    db_session.commit()
    answer = second.result(timeout=20)
  assert (answer.status_code, answer.get_json()['public_id']) == (200, CHOSEN)
  assert [row[0] for row in rows()].count(CHOSEN) == 1


def test_as_it_is_now(add, world):  # noqa: F811
  alice, root = world['alice'], world['root']
  made = add().get_json()
  url, project = f"/api/v1/annotations/{CHOSEN}", {"project": "optics/denoise"}
  assert root.patch(url, json={**project, "version": 1, "labels": ["truck"], "region": {"x": 9}}).status_code == 200
  again = add()
  assert again.status_code == 200
  assert (again.get_json()['version'], again.get_json()['labels'], again.get_json()['region']['x'], again.get_json()['updated_by']['user_name']) == (2, ['truck'], 9, 'root')
  # deleted: it says so, and doesn't bring it back
  assert root.delete(f"{url}?version=2&project=optics/denoise").status_code == 200
  again = add()
  assert (again.status_code, again.get_json()['id'], again.get_json()['version']) == (200, made['id'], 3) and again.get_json()['deleted_at']
  assert alice.get(f"/api/v1/inputs/{world['x.png']}/annotations?project=optics/denoise").get_json()['annotations'] == []
  # its set was archived since: nothing is added to it
  assert alice.post(f"{url}/restore", json=project).status_code == 200
  assert alice.patch(f"/api/v1/annotation-sets/{made['set_id']}", json={**project, "archived": True}).status_code == 200
  assert add(set=made['set_id']).status_code == 200
  assert add(set=made['set_id'], public_id=OTHER).get_json()['reason'] == 'archived_set'


def test_in_a_set_they_dont_see_anymore(add, world):  # noqa: F811
  alice, bob, project = world['alice'], world['bob'], {"project": "optics/denoise"}
  set_id = add(public_id=None).get_json()['set_id']
  assert alice.patch(f'/api/v1/annotation-sets/{set_id}', json={**project, "editors": "everyone"}).status_code == 200
  again = lambda: add(bob, project='mobile/night', set=set_id, public_id=OTHER)
  assert [again().status_code for _ in range(2)] == [201, 200]
  assert alice.patch(f'/api/v1/annotation-sets/{set_id}', json={**project, "visibility": "personal"}).status_code == 200
  assert (again().status_code, again().get_json()['reason']) == (404, 'annotation_not_found')


def test_public_ids_we_dont_take_get_one_answer(add, world):  # noqa: F811
  add()
  refused = [
    *[add(public_id=value) for value in ('2222222222222222', 'ABCDEFGHIJKLMNOP', 'short', 12, '')],
    # alice's, sent by someone who sees it, by an admin, and about another input
    add(world['bob'], project='mobile/night'), add(world['root']), add(input_id=world['y.png']),
  ]
  assert {a.status_code for a in refused} == {400}
  assert len({a.get_data(as_text=True) for a in refused}) == 1 and refused[0].get_json()['reason'] == 'invalid_public_id'
  assert rows() == [(CHOSEN, 1, 1, 1)]
  # without one, the server chooses
  assert len(add(public_id=None).get_json()['public_id']) == 16


def test_nothing_is_saved_as_someone_else(add, world):  # noqa: F811
  """Bob signed in in another tab: alice's still sends what she does"""
  from backend.models import User
  alice, bob, x = world['alice'], world['bob'], world['x.png']
  ids = {user.user_name: (user.id, user.public_id) for user in User.query.all()}
  add()
  url, project, by_alice = f"/api/v1/annotations/{CHOSEN}", {"project": "mobile/night"}, {HEADER: str(ids['alice'][0])}
  new = {**project, "region": REGION, "public_id": OTHER}
  refused = [
    bob.post(f'/api/v1/inputs/{x}/annotations', json=new, headers=by_alice),
    bob.patch(url, json={**project, "version": 1, "labels": ["truck"]}, headers=by_alice),
    bob.delete(f"{url}?version=1&project=mobile/night", headers=by_alice),
    bob.post(f"{url}/restore", json=project, headers=by_alice),
    *[bob.post(f'/api/v1/inputs/{x}/annotations', json=new, headers={HEADER: said}) for said in (ids['alice'][1], 'nobody', '')],
  ]
  assert [(a.status_code, a.get_json()['reason']) for a in refused] == [(409, 'signed_in_as_another')] * len(refused)
  assert rows() == [(CHOSEN, 1, 1, 1)]
  # his own, with either id, and what says nothing
  assert bob.post(f'/api/v1/inputs/{x}/annotations', json=new, headers={HEADER: str(ids['bob'][0])}).status_code == 201
  assert bob.post(f'/api/v1/inputs/{x}/annotations', json=new, headers={HEADER: ids['bob'][1]}).status_code == 200
  assert bob.post(f'/api/v1/inputs/{x}/annotations', json=new).status_code == 200
