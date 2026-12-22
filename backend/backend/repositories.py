"""
Which git repository the server reads for a project.

The server clones repositories, and calls their host's API, with its own credentials: it may read repositories that a
project's members can't. Clients say where their project's code is (`project_root`, qaboard.yaml's `project.url`), so
that alone decides nothing. A project's repository is:
- the one it is named after: group/repo, for the projects group/repo and group/repo/sub. Who creates projects in
  `group` is the namespace's policy (backend/projects.py);
- another one, when its link (`project_repos`) is confirmed: made by an admin, or by someone who owns the project or
  the namespace that has the repository's name, who could read it with a project named after it anyway. A confirmed
  link counts for the project's sub-projects too.
Other links are kept, to show them and for someone to confirm (POST /api/v1/project/repository).

`Project.repo_path` is the repository, `Project.id_git` the project at its root (the folder of its files).
"""
from typing import Optional

from backend import clock


def named_after(project_id: str, repo_path) -> bool:
  """Whether the project has the repository's name, or is a sub-project of the one that has it"""
  if not isinstance(repo_path, str) or not repo_path.strip('/'):
    return False
  return project_id == repo_path or project_id.startswith(repo_path.rstrip('/') + '/')


def is_confirmed(project_id: str, repo_path: str) -> bool:
  """Whether someone confirmed that the project, or one it is a sub-project of, is in this repository"""
  from .access.policy import prefixes
  from .models import ProjectRepo
  return ProjectRepo.query.filter(ProjectRepo.project_id.in_(prefixes(project_id)), ProjectRepo.repo_path == repo_path,
                                  ProjectRepo.confirmed_at.isnot(None)).first() is not None


def may_confirm(actor, repo_path: str) -> bool:
  """Whether the actor speaks for the repository: admins, and the owners of what has its name in QA-Board"""
  from .access import authorize
  if actor is None or actor.user is None:
    return False
  return authorize(actor, 'project.access', repo_path).allowed


def links_of(git_host: Optional[str], repo_path: str) -> list:
  """
  The links of the projects that are in a repository: named after it, or confirmed.
  Any host when it's unknown, or when the link doesn't say.
  """
  from .git_hosts.base import hostname_of
  from .models import ProjectRepo
  # links have hostnames (from clone URLs) or URLs (from push events)
  host = hostname_of(git_host)
  links = ProjectRepo.query.filter(ProjectRepo.repo_path == repo_path.strip('/')).order_by(ProjectRepo.project_id).all()
  return [link for link in links
          if (link.confirmed_at is not None or named_after(link.project_id, link.repo_path))
          and (not host or not link.git_host or hostname_of(link.git_host) == host)]


def root_projects(git_host: Optional[str], repo_path: str) -> list:
  """The ids of the projects at the root of a repository: what its push events update, with their sub-projects"""
  from backend import db_session
  from .models import Project
  roots = {link.project_id for link in links_of(git_host, repo_path) if not link.subdir and (link.confirmed_at is not None or link.project_id == repo_path)}
  if not roots or db_session.get(Project, repo_path) is not None:
    roots.add(repo_path)
  return sorted(roots)


def confirm(actor, project, link):
  """Makes the link's repository the project's, and its sub-projects' (the caller checked `may_confirm`, and commits)"""
  from sqlalchemy.orm.attributes import flag_modified
  from .models import Project
  link.confirmed_at, link.confirmed_by_id = clock.utcnow(), actor.user.id
  root = project.id
  if link.subdir and root.endswith('/' + link.subdir):
    root = root[:-len(link.subdir) - 1]
  for each in [project, *Project.query.filter(Project.id.startswith(f"{project.id}/", autoescape=True)).all()]:
    each.data = {**(each.data or {}), 'git': git_data(link, root, (each.data or {}).get('git'))}
    flag_modified(each, 'data')


def git_data(link, root: str, known=None) -> dict:
  """Project.data['git'] for a link: what push events said of this repository, else what we know without them"""
  from .git_hosts import git_hosts
  from .git_hosts.base import hostname_of
  known = known if isinstance(known, dict) else {}
  same_host = not link.git_host or hostname_of(known.get('host') or known.get('web_url')) == hostname_of(link.git_host)
  if known.get('path_with_namespace') != link.repo_path or not same_host:
    # (its default branch: what runs say of the repository they're in)
    known = {"path_with_namespace": link.repo_path, **{k: known[k] for k in ('default_branch',) if k in known}}
    if link.git_host:
      host = git_hosts.find(link.git_host)
      known["web_url"] = f"{host.url if host else f'https://{hostname_of(link.git_host)}'}/{link.repo_path}"
      known = host.describe(known) if host else known
  return with_root(known, root)


def with_root(git: dict, root: str) -> dict:
  """
  The repository's data, with the project at its root when it has another name (`root_project`): sub-projects' ids start
  with it, and it's the folder of their files.
  """
  git = {k: v for k, v in git.items() if k != 'root_project'}
  return git if git.get('path_with_namespace') == root else {**git, 'root_project': root}
