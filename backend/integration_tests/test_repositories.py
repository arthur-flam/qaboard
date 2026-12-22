"""
Which git repository the server reads for a project (backend/repositories.py): the one it's named after, or one whose
link was confirmed. What clients say of it decides nothing.
"""
import sys

import pytest

from .conftest import new_token, bearer
from .test_projects import commit, policy, project_row, actions, ORIGIN

GITLAB = 'https://gitlab.example.com'


@pytest.fixture(autouse=True)
def git_host(monkeypatch):
  from backend.git_hosts import git_hosts, GitHosts
  from backend.git_hosts.gitlab import GitLabHost
  host = GitLabHost(url=GITLAB, token='server-token')
  monkeypatch.setattr(git_hosts, 'current', lambda: GitHosts([host], host))


@pytest.fixture
def opened(monkeypatch):
  """The repositories the server opens"""
  paths = []
  monkeypatch.setattr(sys.modules['backend.models.Project'].repos, 'get', lambda path, **kwargs: paths.append(path))
  return paths


def links(project_id):
  from backend.models import ProjectRepo
  project_row(project_id)
  return [(link.repo_path, link.confirmed_at is not None) for link in ProjectRepo.query.filter(ProjectRepo.project_id == project_id).all()]


def push(repo_path, host=GITLAB):
  from backend.database import db_session
  from backend.models.Project import update_project
  update_project({"ref": "refs/heads/main", "checkout_sha": "e" * 40, "project": {
    "path_with_namespace": repo_path, "host": host, "hosting_type": "gitlab", "web_url": f"{host}/{repo_path}", "default_branch": "main",
  }}, db_session)


def results_from(project, root, url=None):
  body = commit(project)
  body["project_root"] = root
  body["qaboard_config"]["project"]["url"] = url or f"{GITLAB}/{root}.git"
  return body


def test_the_repository_clients_name_isnt_read(client, logged_in, opened, monkeypatch):
  policy(monkeypatch, 'anywhere', 'anyone')
  mallory = logged_in('mallory')
  headers = bearer(new_token(mallory)["token"])
  assert client.post('/api/v1/commit/', json=results_from('mallory/x', 'acme/secret'), headers=headers).status_code == 200
  project = project_row('mallory/x')
  assert project.repo_path == project.id_git == 'mallory/x'
  project.repo
  assert opened == ['mallory/x']
  # nor its CI called with the server's token
  from backend.api import integrations
  monkeypatch.setattr(integrations, 'can', lambda permission, project_id: True)
  with pytest.raises(integrations.IntegrationError, match="The repository of mallory/x is mallory/x"):
    integrations.gitlab_project({"project": "mallory/x", "project_id": "acme/secret"}, 'runs.act')
  # the link is kept, to be confirmed: the repository's push events don't reach the project
  assert links('mallory/x') == [('acme/secret', False)]
  push('acme/secret')
  project = project_row('mallory/x')
  assert 'web_url' not in (project.data.get('git') or {}) and project.repo_path == 'mallory/x'


def test_projects_that_already_name_another_repository(opened, monkeypatch):
  """What older versions saved"""
  from backend.database import db_session
  from backend.models import Project
  db_session.add(Project(id='mallory/x', data={"git": {"path_with_namespace": "acme/secret"}}))
  db_session.commit()
  project = project_row('mallory/x')
  project.repo
  assert opened == ['mallory/x'] and project.id_git == 'mallory/x' and project.id_relative == ''


@pytest.mark.parametrize('repository', [{"url": f"{GITLAB}/acme/secret"}, {"repo_path": "acme/secret"}, {"git_host": GITLAB, "repo_path": "acme/secret"}])
def test_new_projects_with_someone_elses_repository(logged_in, monkeypatch, repository):
  policy(monkeypatch, 'anywhere', 'anyone')
  alice, mallory = logged_in('alice'), logged_in('mallory')
  assert alice.post('/api/v1/projects', json={"project": "acme/secret"}, headers=ORIGIN).status_code == 201
  response = mallory.post('/api/v1/projects', json={"project": "mallory/x", "repository": repository}, headers=ORIGIN)
  assert response.status_code == 201 and [r["confirmed"] for r in response.get_json()["repositories"]] == [False]
  push('acme/secret')
  assert project_row('mallory/x').repo_path == 'mallory/x'
  assert project_row('acme/secret').data['git']['web_url'] == f"{GITLAB}/acme/secret"
  # nor later
  response = mallory.post('/api/v1/project/repository', json={"project": "mallory/x", "repository": repository}, headers=ORIGIN)
  assert response.status_code == 403 and response.get_json()["reason"] == 'repository_not_confirmed'
  assert links('mallory/x') == [('acme/secret', False)]
  # only owners change their project's
  response = mallory.post('/api/v1/project/repository', json={"project": "acme/secret", "repository": {"repo_path": "mallory/x"}}, headers=ORIGIN)
  assert response.status_code == 403 and links('acme/secret') == [('acme/secret', False)]


def test_a_repositorys_owner_links_projects_with_another_name(logged_in, opened, monkeypatch):
  policy(monkeypatch, 'anywhere', 'anyone')
  alice = logged_in('alice')
  assert alice.post('/api/v1/projects', json={"project": "acme/other"}, headers=ORIGIN).status_code == 201
  # she owns the namespace acme
  response = alice.post('/api/v1/projects', json={"project": "camera/isp", "repository": {"url": "git@gitlab.example.com:acme/isp.git"}}, headers=ORIGIN)
  assert response.status_code == 201 and [r["confirmed"] for r in response.get_json()["repositories"]] == [True]
  project = project_row('camera/isp')
  assert project.data['git'] == {"path_with_namespace": "acme/isp", "web_url": f"{GITLAB}/acme/isp", "host": GITLAB, "hosting_type": "gitlab", "root_project": "camera/isp"}
  assert project.repo_path == 'acme/isp' and project.id_git == 'camera/isp' and project.id_relative == ''
  project.repo
  assert opened == ['acme/isp']
  # push events find it, and keep the folder of its files
  push('acme/isp')
  project = project_row('camera/isp')
  assert project.data['git']['default_branch'] == 'main' and project.repo_path == 'acme/isp' and project.id_git == 'camera/isp'
  assert project_row('acme/isp') is None
  # not those of the same path on another host
  push('acme/isp', host='https://gitlab.com')
  assert project_row('camera/isp').data['git']['host'] == GITLAB


def test_admins_confirm_a_link(client, logged_in, make_user, opened, monkeypatch):
  policy(monkeypatch, 'anywhere', 'anyone')
  bob = logged_in('bob')
  headers = bearer(new_token(bob)["token"])
  for project in ('camera/isp', 'camera/isp/tools'):
    assert client.post('/api/v1/commit/', json=results_from(project, 'camera/isp', f"{GITLAB}/acme/isp"), headers=headers).status_code == 200
  assert project_row('camera/isp').repo_path == 'camera/isp'
  root = logged_in('root', is_admin=True)
  response = root.post('/api/v1/project/repository', json={"project": "camera/isp", "repository": {"url": f"{GITLAB}/acme/isp"}}, headers=ORIGIN)
  assert response.status_code == 200, response.get_json()
  assert response.get_json()["repositories"] == [{"git_host": "gitlab.example.com", "repo_path": "acme/isp", "subdir": "", "confirmed": True}]
  assert actions().count('project.repository') == 1
  # its sub-projects follow
  for project_id, relative in (('camera/isp', ''), ('camera/isp/tools', 'tools')):
    project = project_row(project_id)
    assert (project.repo_path, project.id_git, project.id_relative) == ('acme/isp', 'camera/isp', relative)
  # back to the repository it's named after
  response = bob.post('/api/v1/project/repository', json={"project": "camera/isp", "repository": f"{GITLAB}/camera/isp"}, headers=ORIGIN)
  assert response.status_code == 200, response.get_json()
  assert project_row('camera/isp/tools').repo_path == 'camera/isp' and 'root_project' not in project_row('camera/isp').data['git']


def test_what_the_endpoint_refuses(client, logged_in, monkeypatch):
  policy(monkeypatch, 'anywhere', 'anyone')
  alice = logged_in('alice')
  send = lambda **body: alice.post('/api/v1/project/repository', json=body, headers=ORIGIN).status_code
  assert alice.post('/api/v1/projects', json={"project": "alice/isp"}, headers=ORIGIN).status_code == 201
  assert send(project='alice/isp') == 400 and send(project='alice/isp', repository={"url": "nothing"}) == 400
  assert send(project='alice/isp', repository={"repo_path": "acme/../../secret"}) == 403
  assert send(project='alice/none', repository={"repo_path": "alice/none"}) == 404
  assert client.post('/api/v1/project/repository', json={"project": "alice/isp", "repository": {"repo_path": "alice/isp"}}).status_code in (401, 403)
