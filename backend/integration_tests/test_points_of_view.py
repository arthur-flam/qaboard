"""
The commit page's point of view (api/points_of_view.py) end to end, with a gateway that isn't a model
(scripts/point_of_view/fake_gateway.py): when a model is asked, what is stored, and who gets it.
"""
import sys
import threading
from pathlib import Path

import pytest

from .conftest import new_token, bearer
from .test_access import ingest, team, PROJECT, SHA, STORAGE  # noqa: F401 (fixture)
from .test_public_ids import setting  # noqa: F401 (fixture)

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'point_of_view'))
import fake_gateway  # noqa: E402

NEW = 'd' * 40
METRICS = {'available_metrics': {'loss': {'label': 'Loss', 'smaller_is_better': True}, 'psnr': {'label': 'PSNR', 'suffix': ' dB', 'smaller_is_better': False}}, 'main_metrics': ['loss', 'psnr']}
URL = f'/api/v1/commit/{NEW}/point-of-view?project={PROJECT}&reference={SHA}'


def files_of(name):
  folder = STORAGE / name
  folder.mkdir(parents=True, exist_ok=True)
  from PIL import Image
  Image.new('RGB', (200, 100), 'red' if name == 'new' else 'blue').save(folder / 'out.png')
  import json
  (folder / 'manifest.outputs.json').write_text(json.dumps({'out.png': {'st_size': 300, 'md5': name}}))
  return str(folder)


@pytest.fixture
def results(client, team):  # noqa: F811
  """A commit worse than its reference on 3 inputs, of a private project: carol reads it, dave doesn't"""
  token = bearer(new_token(team['alice'])['token'])
  for i in range(3):
    assert ingest(client, headers=token, rel_input_path=f'inputs/{i}.txt', metrics={"loss": 1.0, "psnr": 30}, qaboard_metrics=METRICS, output_directory=files_of('ref')).status_code == 200
    assert ingest(client, headers=token, rel_input_path=f'inputs/{i}.txt', metrics={"loss": 1.5, "psnr": 33}, qaboard_metrics=METRICS, output_directory=files_of('new'),
                  commit_sha=NEW, commit_branch='feature', commit_message='a secret plan', commit_authored_datetime="2026-10-02T12:00:00+00:00").status_code == 200
  return team


@pytest.fixture
def gateway(setting):  # noqa: F811
  server = fake_gateway.make_server()
  threading.Thread(target=server.serve_forever, daemon=True).start()
  setting('QABOARD_LLM_GATEWAY_URL', f'http://127.0.0.1:{server.server_port}/v1')
  setting('QABOARD_LLM_GATEWAY_KEY', 'the-key')
  setting('QABOARD_LLM_MODEL', 'small')
  setting('QABOARD_LLM_CLOSER_MODEL', 'large')
  yield server
  server.shutdown()
  server.server_close()


def test_without_a_model(results):
  answer = results['carol'].get(URL).get_json()
  assert (answer['source'], answer['tone'], answer['can_ask'], answer['closer']) == ('rules', 'mixed', False, None)
  assert 'Loss got worse on all 3 runs (up to +50%)' in answer['text']
  assert len(answer['start'][0]['run_id']) == 16
  # nor when someone insists
  assert results['carol'].post(URL, json={"kind": "closer"}).get_json()['closer'] is None


def test_the_sentence_is_written_once(results, gateway):
  carol, bob = results['carol'], results['bob']
  # opening the page sends nothing
  assert carol.get(URL).get_json()['can_ask'] is True
  assert gateway.requests == []
  answer = carol.post(URL).get_json()
  assert (answer['source'], answer['model'], answer['asking'], answer['can_ask']) == ('model', 'small', False, False)
  assert 'a fake model wrote this' in answer['text']
  # for others too
  assert bob.get(URL).get_json()['text'] == answer['text']
  bob.post(URL)
  [request] = gateway.requests
  sent = request['body']['messages'][-1]['content']
  assert '```text\na secret plan\n```' in sent and 'Alice' not in sent
  assert request['authorization'] == 'Bearer the-key'


def test_new_results_make_a_new_sentence(client, results, gateway):
  carol = results['carol']
  carol.post(URL)
  token = bearer(new_token(results['alice'])['token'])
  assert ingest(client, headers=token, rel_input_path='inputs/0.txt', metrics={"loss": 9, "psnr": 33}, qaboard_metrics=METRICS, output_directory=files_of('new'),
                commit_sha=NEW, commit_branch='feature').status_code == 200
  answer = carol.get(URL).get_json()
  assert (answer['source'], answer['can_ask']) == ('rules', True)


def test_nothing_is_asked_while_runs_are_pending(client, results, gateway):
  token = bearer(new_token(results['alice'])['token'])
  assert ingest(client, headers=token, rel_input_path='inputs/new.txt', metrics={}, is_pending=True, qaboard_metrics=METRICS, output_directory=files_of('new'), commit_sha=NEW, commit_branch='feature').status_code == 200
  answer = results['carol'].post(URL).get_json()
  assert (answer['tone'], answer['source'], answer['can_ask']) == ('wait', 'rules', False)
  assert gateway.requests == []


def test_a_wrong_sentence_isnt_shown_nor_asked_again(results, gateway, monkeypatch):
  monkeypatch.setattr(fake_gateway, 'glance', lambda facts, wrong: '{"tone": "look", "text": "PSNR dropped by 73.21 dB.", "start": []}')
  answer = results['carol'].post(URL).get_json()
  assert (answer['source'], answer['can_ask']) == ('rules', False)
  assert '73.21' not in answer['text']
  results['bob'].post(URL)
  assert len(gateway.requests) == 1


def test_who_cant_read_the_project_gets_nothing(client, results, gateway):
  results['carol'].post(URL)
  results['carol'].post(URL, json={"kind": "closer"})
  sent = len(gateway.requests)
  elsewhere = bearer(new_token(results['alice'], projects=['other/project'])['token'])
  for who, headers in ((results['dave'], {}), (client, {}), (client, elsewhere)):
    for response in (who.get(URL, headers=headers), who.post(URL, headers=headers), who.post(URL, json={"kind": "closer"}, headers=headers)):
      assert response.status_code in (401, 403), response.get_json()
      assert 'fake model' not in response.get_data(as_text=True)
  # someone else's project in the URL doesn't help
  assert results['dave'].get(f'/api/v1/commit/{NEW}/point-of-view?project=group/other&reference={SHA}').status_code == 404
  assert len(gateway.requests) == sent


def test_projects_left_out_send_nothing(results, gateway, setting):  # noqa: F811
  setting('QABOARD_LLM_PROJECTS', '!group/*')
  answer = results['carol'].post(URL, json={"kind": "closer"}).get_json()
  assert (answer['source'], answer['can_ask'], answer['closer']) == ('rules', False, None)
  assert gateway.requests == []


def test_looking_closer(results, gateway):
  assert results['carol'].get(URL).get_json()['closer'] == {'status': None, 'can_ask': True}
  closer = results['carol'].post(URL, json={"kind": "closer"}).get_json()['closer']
  assert closer['status'] == 'done', closer
  assert closer['steps'][-1] == "Writing it up"
  # its made-up number is left out
  assert (len(closer['findings']), closer['left_out']) == (1, 1)
  assert len(closer['findings'][0]['run_id']) == 16
  # it was sent the run's image and its reference's
  images = [part['image_url']['url'] for part in gateway.requests[-1]['body']['messages'][-1]['content'] if part['type'] == 'image_url']
  assert len(images) >= 2 and all(url.startswith('data:image/png;base64,') for url in images)
  # who asked is in the audit log: results left the server
  events = results['alice'].get(f'/api/v1/project/audit?project={PROJECT}').get_json()
  assert 'point_of_view.look_closer' in str(events)


def test_what_is_said_of_files_is_for_who_reads_them(results, gateway, monkeypatch):
  results['carol'].post(URL, json={"kind": "closer"})
  from backend.api import files
  readable = files.check_read_access

  def not_bob(path, missing=None):
    from flask import g
    return ('no', 403) if g.actor.user is not None and g.actor.user.user_name == 'bob' else readable(path, missing)
  monkeypatch.setattr(files, 'check_read_access', not_bob)
  assert results['bob'].get(URL).get_json()['closer'] == {'status': 'private', 'can_ask': False}
  assert results['carol'].get(URL).get_json()['closer']['status'] == 'done'
