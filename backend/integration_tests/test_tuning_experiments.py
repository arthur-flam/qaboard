"""
Automated tunings (backend/tuning_experiments.py): what `qa optimize` reports, what is deleted as it goes, and how a search
ends when `qa optimize` can't say so: stopped from the web app, killed, silent.
"""
import datetime
from types import SimpleNamespace

import pytest

from .conftest import bearer, new_token
from .test_access import team, ingest, PROJECT, SHA  # noqa: F401 (fixtures)
from .test_agents import agent_for, claim, start, accepts_uploads, no_server_runner  # noqa: F401 (fixtures)
from .test_jobs import storage  # noqa: F401 (fixture)

SEARCH = {"search_type": "optimize", "parameter_search": "evaluations: 3\nobjective: {loss: min}\nsearch_space:\n  threshold: {type: Integer, min: 1, max: 9}\n"}


@pytest.fixture
def sent(monkeypatch):
  """The emails that leave: [(to, subject, text)]"""
  from backend.notifications import batches
  emails = []
  settings = batches.email_settings({'QABOARD_SMTP_HOST': 'smtp', 'QABOARD_EMAIL_DOMAIN': 'example.com'})
  monkeypatch.setattr(batches, 'email_settings', lambda: settings)
  monkeypatch.setattr(batches, 'send_email', lambda to, subject, html, text, headers=None: emails.append((to, subject, text)))
  return emails


@pytest.fixture
def qa(team, client, storage):
  """`qa optimize` of bob, in a terminal"""
  headers = bearer(new_token(team['bob'], scopes=['read', 'ingest'])["token"])

  class Optimize:
    def run(self, label, name='a.jpg', **body):
      response = ingest(client, headers=headers, **{
        "batch_label": label, "rel_input_path": name, "is_pending": False, "is_failed": False, "metrics": {"loss": 1}, "output_directory": str(storage / label / name), **body})
      assert response.status_code == 200, response.get_json()
      return response.get_json()

    def says(self, label='tune', command=None, **data):
      response = client.post('/api/v1/batch/', headers=headers, json={
        "project": PROJECT, "git_commit_sha": SHA, "batch_label": label, "data": {"optimization": True, "iteration": 1, **data},
        **({"command": command} if command else {}),
      })
      assert response.status_code == 200, response.get_json()
      return response.get_json()

    def refuses(self, command, label='tune'):
      response = client.post('/api/v1/batch/', headers=headers, json={"project": PROJECT, "git_commit_sha": SHA, "batch_label": label, "command": command})
      assert response.status_code == 200, response.get_json()

    def evaluation(self, n, label='tune', failed=False, is_best=False, tuning=None, params=None):
      """One evaluation: its batch's runs, then what it gives, then the experiment's batch"""
      self.run(f"{label}-eval{n}", is_failed=failed)
      self.run(label, name='images', input_type='optim_iteration', is_failed=failed, output_directory=str(storage / f"{label}-eval{n}"),
               configurations=[{"evaluation": n}], extra_parameters=params or {"threshold": n}, data={"tuning": tuning or {"why": "model"}},
               metrics={"iteration": n, **({} if failed else {"objective": -n / 100})})
      return self.says(label, iteration=n, iteration_label=f"{label}-eval{n}", **({"is_best_iter": True} if is_best else {}))
  return Optimize()


def batch_of(label='tune'):
  from backend.database import db_session
  from backend.models import Batch
  db_session.expire_all()
  return Batch.query.filter(Batch.label == label).one()


def labels():
  from backend.database import db_session
  from backend.models import Batch
  db_session.rollback()
  return sorted(label for label, in db_session.query(Batch.label).filter(Batch.label.startswith('tune')))


def test_evaluations_that_failed_keep_their_runs(qa, team):
  # someone's own batch, from before: named like an evaluation, but the search didn't make it
  qa.run('tune-eval99')
  qa.says(optimization_status='running')
  qa.evaluation(1, is_best=True)
  qa.evaluation(2, failed=True)
  qa.run('tune-evaluate')
  qa.run('tune_-eval1')
  assert labels() == ['tune', 'tune-eval2', 'tune-eval99', 'tune-evaluate', 'tune_-eval1']
  # the web app reads whose they are there
  assert {k: batch_of('tune-eval2').data[k] for k in ('evaluation_of', 'evaluation')} == {'evaluation_of': 'tune', 'evaluation': 2}
  # what the evaluation says of itself is kept
  evaluations = {o.metrics['iteration']: o for o in batch_of().outputs if o.output_type == 'optim_iteration'}
  assert evaluations[1].data['tuning'] == {"why": "model"} and evaluations[2].is_failed
  # a later one may still run
  qa.run('tune-eval4')
  qa.evaluation(3, is_best=True)
  assert labels() == ['tune', 'tune-eval2', 'tune-eval4', 'tune-eval99', 'tune-evaluate', 'tune_-eval1']
  # the best one's runs are in the experiment's batch: only the latest best one's
  assert [o.data['optimization_best'] for o in batch_of().outputs if o.output_type != 'optim_iteration'] == ['tune-eval3']
  # they follow the experiment
  assert team['bob'].post('/api/v1/batch/rename/', json={"id": batch_of().id, "label": "tune-b"}).status_code == 200
  assert labels() == ['tune-b', 'tune-b-eval2', 'tune-b-eval4', 'tune-eval99', 'tune-evaluate', 'tune_-eval1']
  assert batch_of('tune-b-eval2').data['evaluation_of'] == 'tune-b'
  assert team['bob'].delete(f"/api/v1/batch/{batch_of('tune-b').id}").status_code == 200
  assert labels() == ['tune-eval99', 'tune-evaluate', 'tune_-eval1']


def test_the_same_values_evaluated_again_are_another_evaluation(qa):
  """`noisy: true`"""
  qa.says(optimization_status='running')
  for n in (1, 2, 3):
    qa.evaluation(n, is_best=True, params={"threshold": 1})
  assert sorted(o.metrics['iteration'] for o in batch_of().outputs if o.output_type == 'optim_iteration') == [1, 2, 3]
  assert [o.data['optimization_best'] for o in batch_of().outputs if o.output_type != 'optim_iteration'] == ['tune-eval3']


def test_starting_over_forgets_the_previous_search(qa):
  qa.says(optimization_status='running')
  qa.evaluation(1, is_best=True)
  qa.evaluation(2, failed=True)
  qa.says(iteration=2, optimization_status='done', importances={"threshold": 1}, best_params={"threshold": 1})
  # runs that aren't the search's stay
  qa.run('tune', name='other.jpg')
  qa.says(optimization_status='running', starts_over=True)
  batch = batch_of()
  assert labels() == ['tune'] and [o.test_input.filename for o in batch.outputs] == ['other.jpg']
  assert batch.data['optimization_status'] == 'running' and not {'starts_over', 'importances', 'best_iter', 'best_params'} & set(batch.data)


def test_stopping_reaches_a_search_in_a_terminal(qa, team, sent):
  notify = {"c1": {"user": "bob", "notify": {"channel": "email", "batches": ["images"]}}}
  assert qa.says(optimization_status='running', command=notify)["notification"]["recipient"]
  qa.evaluation(1, is_best=True)
  qa.run('tune-eval2', is_pending=True)
  assert team['bob'].post('/api/v1/batch/stop/', json={"id": batch_of().id}).get_json() == {}
  batch = batch_of()
  assert batch.data['optimization_status'] == 'interrupted' and batch.data['optimization_ended_at']
  run, = batch_of('tune-eval2').outputs
  assert run.is_failed and not run.is_pending
  # `qa optimize` learns it with what it reports, and can't undo it
  assert qa.says(iteration=2)["stopped"] is True
  assert qa.says(iteration=2, optimization_status='failed')["stopped"] is True
  assert batch_of().data['optimization_status'] == 'interrupted'
  assert sent == []
  # until it's started again
  assert "stopped" not in qa.says(iteration=2, optimization_status='running')
  assert "stopped" not in qa.says(iteration=3)
  assert batch_of().data['optimization_status'] == 'running'


def test_an_email_when_the_search_ends(qa, sent):
  ask = lambda id: {id: {"user": "bob", "notify": {"channel": "email", "batches": ["images"]}}}  # noqa: E731
  # killed, then continued: one email
  qa.says(optimization_status='running', command=ask('c1'))
  qa.says(optimization_status='running', command=ask('c2'))
  qa.evaluation(1, tuning={"baseline": True})
  # its runs all ended: the search goes on
  assert sent == []
  qa.evaluation(2, is_best=True)
  qa.evaluation(3, failed=True)
  qa.says(iteration=3, optimization_status='done')
  (_, subject, text), = sent
  assert subject == f"tune: 2% better than the current values · {PROJECT}"
  assert "Evaluations: 3" in text and "Failed: 1" in text and "threshold=2" in text
  qa.says(iteration=3, optimization_status='done')
  assert len(sent) == 1


def test_a_search_that_refuses_to_start_says_why(qa, sent):
  ask = lambda id: {id: {"user": "bob", "notify": {"channel": "email"}}}  # noqa: E731
  qa.says(optimization_status='running', command=ask('c1'))
  qa.evaluation(1, is_best=True)
  qa.says(iteration=1, optimization_status='done')
  # asked again, with what isn't installed there: the web app asked for an email at its end
  qa.says(iteration=1, command=ask('c2'), optimization_status='done')
  sent.clear()
  from backend.database import db_session
  from backend.models import BatchNotification
  db_session.query(BatchNotification).filter(BatchNotification.command_id == 'c2').update({'status': 'waiting'})
  db_session.commit()
  error = '`solver.sampler: optuna` needs Optuna. Install it: `pip install "qaboard[optuna]"`'
  qa.refuses(command={"c2": {"argv": ["qa", "optimize"], "failed": {"reason": "refused", "error": error}}})
  data = batch_of().data
  assert data['commands']['c2']['failed'] == {"reason": "refused", "error": error}
  # the previous search is still there, with its results
  assert data['optimization_status'] == 'done' and data['best_iter'] == 1
  (_, subject, text), = sent
  assert 'failed' in subject and 'qaboard[optuna]' in text


def test_a_search_nobody_hears_of_is_over(qa, sent):
  from backend import tuning_experiments
  from backend.clock import utcnow
  from backend.database import db_session
  qa.says(optimization_status='running', command={"c1": {"user": "bob", "notify": {"channel": "email"}}})
  qa.run('tune-eval1', is_pending=True)
  later = utcnow() + datetime.timedelta(hours=2)
  # runs can take days, or wait in a queue
  assert tuning_experiments.end_silent(db_session, later) == 0
  qa.evaluation(2)
  run, = batch_of('tune-eval1').outputs if 'tune-eval1' in labels() else (None,)
  assert run is None
  assert tuning_experiments.end_silent(db_session, utcnow()) == 0
  assert tuning_experiments.end_silent(db_session, later) == 1
  batch = batch_of()
  assert batch.data['optimization_status'] == 'failed' and 'stopped reporting' in batch.data['optimization_error']
  assert len(sent) == 1 and 'the tuning failed' in sent[0][1]
  # it was only cut from the server
  qa.evaluation(3)
  batch = batch_of()
  assert batch.data['optimization_status'] == 'running' and 'optimization_error' not in batch.data
  qa.says(iteration=3, optimization_status='done')
  assert tuning_experiments.end_silent(db_session, later) == 0


def test_an_agents_search_that_dies_is_failed(qa, team, client, make_client):
  headers, _ = agent_for(team['alice'], PROJECT, make_client)
  claim(client, headers)
  def run(**end):
    assert start(team['bob'], tuning_search=SEARCH).status_code == 200
    request = claim(client, headers)
    qa.says(optimization_status='running')
    response = client.post(f"/api/v1/agents/requests/{request['id']}/report", json={"claim_id": request["claim_id"], **end}, headers=headers)
    assert response.status_code == 200
    return batch_of().data
  data = run(status='failed', exit_code=137, message="Killed")
  assert (data['optimization_status'], data['optimization_error']) == ('failed', 'Killed')
  # who runs the agent stopped it
  assert run(status='stopped')['optimization_status'] == 'interrupted'


def test_one_search_at_a_time_in_a_batch(qa, team, client, make_client):
  headers, _ = agent_for(team['alice'], PROJECT, make_client)
  claim(client, headers)
  qa.says(optimization_status='running')
  refused = start(team['bob'], tuning_search=SEARCH)
  assert refused.status_code == 409 and "still running" in refused.get_json()["error"]
  checked = team['bob'].post(f'/api/v1/commit/{SHA}/batch/check', query_string={"project": PROJECT}, json={"batch_label": "tune", "selected_group": "images", "tuning_search": SEARCH})
  assert "still running" in checked.get_json()["errors"][0]
  assert start(team['bob'], label='tune2', tuning_search=SEARCH).status_code == 200
  qa.says(optimization_status='done')
  assert start(team['bob'], tuning_search=SEARCH).status_code == 200


def test_no_second_search_before_the_first_reports(team, client, make_client):
  headers, _ = agent_for(team['alice'], PROJECT, make_client)
  claim(client, headers)
  assert start(team['bob'], tuning_search=SEARCH).status_code == 200
  assert start(team['bob'], tuning_search=SEARCH).status_code == 409
  request = claim(client, headers)
  assert start(team['bob'], tuning_search=SEARCH).status_code == 409
  # it ended without a word: another can start
  client.post(f"/api/v1/agents/requests/{request['id']}/report", json={"claim_id": request["claim_id"], "status": "failed", "message": "No such batch"}, headers=headers)
  assert start(team['bob'], tuning_search=SEARCH).status_code == 200


def test_a_search_on_a_cluster_that_never_reports_blocks_only_for_a_while():
  from backend import tuning_experiments
  from backend.clock import iso, utcnow
  def batch(**submission):
    return SimpleNamespace(data={'submissions': {'a': {'status': 'submitted', 'runner': 'lsf', 'created_at': iso(utcnow()), 'request': {'tuning_search': SEARCH}, **submission}}})
  starting = tuning_experiments.is_starting
  assert starting(batch())
  assert not starting(batch(), now=utcnow() + datetime.timedelta(minutes=16))
  assert starting(batch(runner='local'), now=utcnow() + datetime.timedelta(minutes=16))
  assert not starting(batch(status='stopped'))
  assert not starting(batch(request={'tuning_search': {'search_type': 'grid'}}))
  reported = batch()
  reported.data['optimization_started_at'] = iso(utcnow())
  assert not starting(reported) and not starting(None)
