"""
The lists of commits (api.py commit_is_listed): those with batches, and those that had runs, e.g. after people deleted
their batches to run tests on them again. Not the commits older servers created for each push, which never had runs.
"""
import datetime

from .test_ingest import send, set_ingest_auth, PROJECT, SHA


SINCE = {"from": "2020-01-01T00:00:00.000Z"}


def listed(client):
  response = client.get('/api/v1/commits', query_string={"project": PROJECT, **SINCE})
  assert response.status_code == 200, response.get_json()
  return {commit["id"]: commit for commit in response.get_json()}


def counted(client):
  response = client.get('/api/v1/commit-counts', query_string={"project": PROJECT, **SINCE})
  assert response.status_code == 200, response.get_json()
  return response.get_json()["all"]


def test_commits_whose_batches_were_deleted_stay_listed(logged_in, monkeypatch):
  from backend.database import db_session
  from backend.models import Project, CiCommit
  set_ingest_auth(monkeypatch, 'off')
  alice = logged_in('alice')
  assert send(alice, 'output').status_code == 200
  # what a webhook on pushes created in older versions: a commit without runs
  project = db_session.query(Project).filter(Project.id == PROJECT).one()
  db_session.add(CiCommit('c' * 40, project=project, branch='master', authored_datetime=datetime.datetime(2026, 10, 2, tzinfo=datetime.timezone.utc)))
  db_session.commit()

  commits = listed(alice)
  assert list(commits) == [SHA] and counted(alice) == 1
  batch_id = commits[SHA]["batches"]["default"]["id"]
  assert alice.delete(f'/api/v1/batch/{batch_id}').status_code == 200

  commits = listed(alice)
  assert list(commits) == [SHA] and counted(alice) == 1
  assert commits[SHA]["batches"] == {} and commits[SHA]["latest_output_datetime"]
