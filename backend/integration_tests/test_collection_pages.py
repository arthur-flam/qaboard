"""
What the pages of collections show (backend/inputs/collection_contents.py), on the real app: what the server answers is what openapi.yaml says,
who sees the batches that ran on a collection, and an old version made the latest again.
"""
import datetime

import pytest

from .test_annotations_sharing import world  # noqa: F401
from .test_openapi import differences


def get(client, url, status=200):
  answer = client.get(f'/api/v1/collections{url}')
  assert answer.status_code == status, (url, answer.get_json())
  return answer.get_json()


@pytest.fixture
def collection(world, monkeypatch):  # noqa: F811
  """Version 1: a region of x.png, and y.png. Version 2: the region was moved. Version 3: x.png alone"""
  from backend.database import db_session
  from sqlalchemy import text
  db_session.execute(text("UPDATE input_projects SET runs = 0"))
  db_session.commit()
  monkeypatch.setattr('backend.storage.shared_paths', lambda: False)
  alice, x, y = world['alice'], world['x.png'], world['y.png']
  region = {"type": "bbox", "x": 1, "y": 2, "w": 3, "h": 4}
  marked = alice.post(f'/api/v1/inputs/{x}/annotations', json={"project": "optics/denoise", "region": region, "labels": ["flare"]}).get_json()
  region["annotation"] = {"id": marked['id']}
  made = alice.post('/api/v1/collections', json={"project": "optics/denoise", "name": "night/hard", "shared": False, "inputs": [{"input": x, "region": region}, y]})
  assert made.status_code == 201, made.get_json()
  made = made.get_json()
  for version, inputs in ((1, [{"input": x, "region": {**region, "x": 5}}, y]), (2, [x])):
    answer = alice.post(f"/api/v1/collections/{made['id']}/versions", json={"base_version": version, "inputs": inputs})
    assert answer.status_code == 201, answer.get_json()
  return made


def test_what_the_pages_get(world, collection):  # noqa: F811
  alice, id = world['alice'], collection['public_id']
  listed = get(alice, '?project=optics/denoise&covers=4')['collections'][0]
  assert [cover['input']['name'] for cover in listed['covers']] == ['x.png'] and listed['last_run'] is None
  page = get(alice, f'/{id}')
  assert [(v['version'], v['added'], v['removed'], v['moved']) for v in page['versions']] == [(3, 1, 2, 0), (2, 0, 0, 1), (1, None, None, None)]
  found = get(alice, f'/{id}/summary?version=1')
  assert (found['inputs'], found['members'], found['regions'], found['kinds']) == (2, 2, 1, [{'kind': 'image', 'count': 2}])
  assert found['region_labels'] == [{'label': 'flare', 'count': 1}] and found['annotations']['annotated'] == 1
  # (runs that were deleted don't count)
  assert found['never_run'] == 2
  # of all its inputs, whether those shown are annotated or not
  assert [get(alice, f'/{id}/summary?version=1&{which}_annotations=1')['annotations']['of'] for which in ('has', 'without')] == [2, 2]
  # the filters are the same in both
  for query in ('kind=image', 'kind=text', 'kind=image,text', 'never_run=1', 'without_annotations=1', 'has_annotations=1', 'label=flare', 'region_label=flare', 'missing=only', 'q=x.png', 'q=x&kind=image&never_run=1', 'folder=/nowhere'):
    summary, inputs = (get(alice, f'/{id}/{path}?version=1&{query}') for path in ('summary', 'inputs'))
    assert summary['members'] == inputs['total'] == len(inputs['inputs']), query
    assert not differences('CollectionSummary', summary), query
  # without `from`: what the version changed
  assert [(c['from'], c['to']) for c in (get(alice, f'/{id}/compare'), get(alice, f'/{id}/compare?to=2'))] == [(2, 3), (1, 2)]
  moved = get(alice, f'/{id}/compare?from=1&to=2')
  assert moved['counts'] == {'added': 0, 'removed': 0, 'moved': 1, 'changed': 0} and (moved['moved'][0]['was']['x'], moved['moved'][0]['region']['x']) == (1, 5)
  answers = [('Collection', listed), ('CollectionSummary', found), *(('CollectionVersion', v) for v in page['versions']), ('MemberDifference', moved['moved'][0]),
             *(('Input', i) for i in get(alice, f'/{id}/inputs?version=1')['inputs']), *(('MemberDifference', d) for d in get(alice, f'/{id}/compare')['removed'])]
  problems = [difference for schema, answer in answers for difference in differences(schema, answer)]
  assert not problems, problems


def test_go_back_to_a_version(world, collection):  # noqa: F811
  alice, id = world['alice'], collection['public_id']
  # its annotation was deleted since: the version had it
  annotation = get(alice, f'/{id}/inputs?version=1')['inputs'][0]['region']['annotation']['id']
  assert alice.delete(f'/api/v1/annotations/{annotation}?version=1&project=optics/denoise').status_code == 200
  answer = alice.post(f'/api/v1/collections/{id}/versions', json={"base_version": 3, "restore": 1})
  assert (answer.status_code, answer.get_json()['version']['version'], answer.get_json()['version']['notes']) == (201, 4, 'Back to @1')
  assert get(alice, f'/{id}/compare?from=1&to=4')['counts'] == {'added': 0, 'removed': 0, 'moved': 0, 'changed': 0}
  # once: there's nothing else to go back to
  again = alice.post(f'/api/v1/collections/{id}/versions', json={"base_version": 4, "restore": 1})
  assert (again.status_code, again.get_json()['reason']) == (400, 'nothing_changed')


def test_batches_that_ran_on_it(world, collection, monkeypatch):  # noqa: F811
  from backend.database import db_session
  from backend.models import Batch, CiCommit, Output, Project, TestInput
  alice, id, x = world['alice'], collection['public_id'], world['x.png']
  assert get(alice, f'/{id}/batches') == {'batches': [], 'next': None}
  def run(project_id, collection_id, version, day=None, **is_):
    commit = CiCommit(f'{version:02x}' * 20, project=db_session.get(Project, project_id), branch='main', message='Less noise\n\nmore', authored_datetime=datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc))
    batch = Batch(ci_commit=commit, label='nightly', data={}, latest_output_datetime=datetime.datetime(2026, 1, day or version))
    db_session.add_all([batch, Output(batch=batch, test_input=db_session.get(TestInput, x), platform='linux', configurations=[], extra_parameters={}, **{"is_pending": False, **is_}, data={"collection": "night/hard", "collection_id": collection_id, "collection_version": version})])
    db_session.commit()
  run('optics/denoise', id, 2)
  # elsewhere, by someone who named it: not told
  run('mobile/night', collection['id'], 3)
  # nor does it hide the last run here (bug: "never run")
  assert get(alice, '?project=optics/denoise&covers=4')['collections'][0]['last_run'] == {'at': '2026-01-02T00:00:00Z'}
  found = get(alice, f'/{id}/batches')
  assert [(b['project'], b['label'], b['message'], b['runs'], b['versions'], b['last_run_at']) for b in found['batches']] == [('optics/denoise', 'nightly', 'Less noise', 1, [2], '2026-01-02T00:00:00Z')]
  assert not differences('CollectionBatch', found['batches'][0])
  # a page at a time
  run('optics/denoise', id, 1)
  page = get(alice, f'/{id}/batches?limit=1')
  last, older = page['batches'][0], get(alice, f"/{id}/batches?limit=1&before={page['next']}")
  assert last['versions'] == [1] and ([b['versions'] for b in older['batches']], older['next']) == ([[2]], None)
  for before in (last['id'], last['public_id']):
    get(alice, f'/{id}/batches?before={before}', 400)
  # runs say one of its ids, or the other: the last one counts, whichever it says
  last_run = lambda: get(alice, '?project=optics/denoise&covers=4')['collections'][0]['last_run']['at'][:10]
  run('optics/denoise', collection['id'], 4, day=6)
  assert last_run() == '2026-01-06'
  # (sent again, it didn't fail yet)
  run('optics/denoise', id, 5, is_pending=True, is_failed=True)
  # (a run was added since to the batch before)
  assert last_run() == '2026-01-06'
  assert [{key: b[key] for key in ('runs', 'pending', 'failed')} for b in get(alice, f'/{id}/batches?limit=2')['batches']] == [{'runs': 1, 'pending': 1, 'failed': 0}, {'runs': 1, 'pending': 0, 'failed': 0}]
  last = get(alice, f'/{id}/batches?limit=1')['batches'][0]
  # with api.hide_integer_ids
  monkeypatch.setattr('backend.integer_ids.hidden', lambda: True)
  assert get(alice, f'/{id}/batches?limit=1')['batches'][0]['id'] == last['public_id']


@pytest.mark.parametrize('query', ['q=%00', 'folder=/data%00', 'meta={"a":"\\u0000"}', 'meta={"a":["\\ud800"]}', 'region_label=%00', 'label=%00&q=%00'])
def test_characters_the_database_refuses(world, collection, query):  # noqa: F811
  """Bug: the database's error, a 500"""
  for page in ('summary', 'inputs'):
    get(world['alice'], f"/{collection['public_id']}/{page}?{query}", 400)
  if 'region_label' not in query:
    assert world['alice'].get(f'/api/v1/inputs?project=optics/denoise&{query}').status_code == 400
