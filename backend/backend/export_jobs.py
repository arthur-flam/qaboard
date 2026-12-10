"""
Exports people get later, rather than in the answer to their request: an archive (a zip ready to download), a folder
in the project's bucket (api/export_bucket.py) or a folder on a team's machine (export_agents.py). One record, one
job, several destinations:

- The record: a row of `exports` (models/Export.py, what `path` holds per destination) with its `destination`, its
  `state` (queued, running, done, failed), the `request` it plans again, and `message`, `expires_at`, `job_id`.
  People see theirs in Storage usage → Exports, with the others, and delete them there (the delete_exports job).
- Creating one (start): the request is read and checked like any export (api/export_files.py read_request, the same
  plan, names and limits as the preview), then the row and, for destinations the server writes itself, a job of the
  `export` kind (jobs/export.py) are created. POST /api/v1/exports/<destination> (api/exports.py).
- The job (run): plans the request again, as who asked (as_requester: their access is checked again), writes it with
  the destination's writer (export_files.write_files, report_files: the same files, names, crops and report as every
  export), saves the state, size and files, and tells who asked (notify: an email when emails are set up; always the
  row, which the dialog and Storage usage show).
- Retention (expire, from the jobs worker's housekeeping): archives are deleted `storage.export_link_days` after
  they're ready, by a delete_exports job; exports whose job ended without them (an admin cancelled it, its worker
  died too often), and exports for agents that nobody took or that went silent, are failed.
- Deleting (the delete_exports job, jobs/storage_actions.py delete_files): with the destination's `delete` if it has
  one (a bucket's folder; an agent's export is only forgotten, its files stay on the team's machine), else its folder
  or archive in the server's storage.

Destinations (DESTINATIONS): a class with `kind` (Export.destination), `made_by` ("server": the export job writes it;
else who claims it, e.g. an agent), and the methods of Destination below. Adding one is adding a class there, its
name in openapi.yaml's `{destination}` (api/exports.py routes DESTINATIONS' keys), and its choice in the web app's
dialog: the record, the job, the list, the emails are shared.

Who sees, downloads, deletes: who asked (Export.created_by) and admins, like other exports (api/storage.py is_theirs).
"""
from __future__ import annotations

import logging
import datetime
from contextlib import contextmanager
from dataclasses import dataclass, field
from importlib import import_module
from pathlib import Path
from typing import TYPE_CHECKING, ClassVar, Optional, Protocol

from backend import clock
from .settings import setting

if TYPE_CHECKING:
  from .models import Export

logger = logging.getLogger(__name__)


ACTIVE = ('queued', 'running')
STATES = ('queued', 'running', 'done', 'failed')
# where the server keeps archives, in its exports folder (else its uploads' folder)
ARCHIVES = '.archives'
# how often a running export saves its progress and checks if it should stop, in seconds
TICK_EVERY = 2.0
# kind: (module, class), imported when needed: the classes live next to their writers, in api/
DESTINATIONS = {
  'archive': ('backend.api.export_zip', 'Archive'),
  # a folder in the project's bucket for exports (buckets' purpose `exports`)
  'bucket': ('backend.api.export_bucket', 'ProjectBucket'),
  # a folder on a team's machine, written by its agent (qa agent run --export-to)
  'agent': ('backend.export_agents', 'AgentFolder'),
}


class ExportFailed(Exception):
  """The export can't be made, for people: the row's message"""


class Stopped(Exception):
  """The export stops: its job was cancelled, its worker is stopping (`interrupted`: it runs again), or it was deleted"""
  def __init__(self, interrupted=False, deleted=False):
    super().__init__('interrupted' if interrupted else 'deleted' if deleted else 'cancelled')
    self.interrupted, self.deleted = interrupted, deleted


@dataclass
class Written:
  """What a destination wrote: export_files.write_files' results, and what the export weighs now"""
  exported: list
  problems: object  # export_problems.Problems
  bytes: Optional[int] = None
  files: Optional[int] = None
  details: dict = field(default_factory=dict)


class Destination(Protocol):
  """
  Where an export made later goes. Also a destination of export_files.describe (`kind`, `describe`, `size`): the
  preview of the request says what it would do there.
  """
  kind: ClassVar[str]
  # "server": the export job writes it. Else who makes it, e.g. "agent": the row waits to be claimed
  made_by: ClassVar[str]
  # whether it's deleted after `storage.export_link_days`, once ready
  expires: ClassVar[bool]

  @classmethod
  def of_request(cls, req, body) -> 'Destination':
    """Its options, from the request (ExportRequest) and its JSON. Raises export_files.ExportError"""
    ...

  def refusal(self) -> Optional[tuple]:
    """(message, Reason) when the server can't make it, else None"""
    ...

  def describe(self, plan) -> dict:
    ...

  def size(self, plan) -> tuple:
    """(bytes, why it's too much or None)"""
    ...

  def path(self, key: str) -> str:
    """Export.path, chosen when the row is created. Unique. `key`: random, hexadecimal"""
    ...

  def row_data(self) -> dict:
    """What the row keeps of it in Export.data, e.g. the archive's file name"""
    ...

  def write(self, export, req, plan, tick) -> Written:
    """In the job, as who asked: writes the plan, calls tick(nb files written) often (it raises Stopped)"""
    ...

  def links(self, export) -> dict:
    """How people get it once done, for the API, the list and the email, e.g. {"download_url"}"""
    ...

  @classmethod
  def discard(cls, export) -> None:
    """Removes what it wrote of an export that failed"""
    ...

  # Optional, `delete(export) -> Optional[str]`: what the delete_exports job does instead of deleting Export.path in
  # the server's storage (jobs/storage_actions.py delete_files). Returns why files stay, if some do: the export is
  # forgotten anyway. Raises if it can't delete them now: the export is kept


def destination_class(kind: str):
  if kind not in DESTINATIONS:
    raise KeyError(kind)
  module, name = DESTINATIONS[kind]
  return getattr(import_module(module), name)


def utcnow():
  return clock.utcnow()


# --- settings ---

def link_from() -> int:
  """Zips bigger than this many bytes are prepared and sent by link, not downloaded at once (storage.export_link_from_mb)"""
  return max(0, int(setting('storage.export_link_from_mb') or 0)) * 1024 * 1024


def link_days() -> int:
  return max(1, int(setting('storage.export_link_days') or 7))


def archives_root() -> Optional[Path]:
  """Where archives are kept: <storage.exports_root>/.archives, else <QABOARD_UPLOAD_ROOT>/.archives, else nowhere"""
  root = setting('storage.exports_root')
  if root:
    return Path(root) / ARCHIVES
  from . import uploads
  upload_root = uploads.upload_root()
  return Path(upload_root) / ARCHIVES if upload_root else None


def delivery(size: int) -> str:
  """How the web app gets a zip of `size` bytes: "download" at once, or "link" (an archive, prepared, then a link)"""
  if archives_root() is None:
    return 'download'
  threshold = link_from()
  return 'link' if threshold == 0 or size > threshold else 'download'


def email_to(user_name: Optional[str]) -> Optional[str]:
  """Where we email about exports made later, if emails are set up"""
  from .notifications.mail import email_settings, recipient_for
  settings = email_settings()
  if not settings.enabled or not user_name:
    return None
  try:
    return recipient_for(user_name, settings=settings)
  except Exception:
    return None


def link_info(user_name: Optional[str]) -> dict:
  """What the preview says about links: from what size, for how long, and whom we email"""
  return {"from": link_from(), "days": link_days(), "available": archives_root() is not None, "email": email_to(user_name)}


# --- creating ---

def start(req, body, destination, user) -> Export:
  """
  The row of an export made later, and its job if the server makes it: `req` was checked (read_request, the plan,
  the names, the limit). The caller audits and commits.
  """
  import os
  from .database import db_session
  from .models import Export
  from .jobs import queue
  key = os.urandom(8).hex()
  new = req.sides.get('new') or {}
  now = utcnow()
  # what read_request reads: the job plans it again
  request_json = dict(body)
  export = Export(
    path=destination.path(key), destination=destination.kind, state='queued', request=request_json,
    project_id=req.project_id, hexsha=new.get('commit'), batch_label=new.get('batch'), created_by=user.user_name, owner=user.user_name,
    source='web', created_at=now, updated_at=now,
    data={"name": req.details.get('name'), "user_id": user.id, "key": req.key, "nb_files": None, "nb_done": 0,
          "exports": [{"at": now.isoformat() + 'Z', "by": user.user_name, "project": req.project_id, "commit": new.get('commit'),
                       "batch": new.get('batch'), "filter": new.get('filter'), "type": destination.kind}],
          "exported_by": [user.user_name], **destination.row_data()},
  )
  db_session.add(export)
  db_session.flush()
  if destination.made_by == 'server':
    job = queue.create('export', {"export_id": export.id, "description": describe(export)}, user=user)
    export.job_id = job.id
  return export


def describe(export: Export) -> str:
  what = {"archive": "a zip to download", "bucket": "files in the project's bucket",
          "agent": f"files on {(export.data or {}).get('location')}"}.get(export.destination, export.destination)
  name = (export.data or {}).get('name')
  return f"Export {f'{name!r} ' if name else ''}of {export.project_id} as {what}, for {export.created_by}"


# --- running ---

@contextmanager
def as_requester(export: Export):
  """
  A request context as who asked for the export: their access is what read_request checks again. Raises
  ExportFailed if they can't sign in anymore.
  """
  from .database import db_session
  from flask import g
  from backend import app
  from .actor import Actor
  from .models import User
  user_id = (export.data or {}).get('user_id')
  user = db_session.get(User, user_id) if user_id else None
  if user is None and export.created_by:
    user = User.query.filter(User.user_name == export.created_by).one_or_none()
  if user is None or getattr(user, 'status', 'active') != 'active':
    raise ExportFailed(f"{export.created_by}'s account can't sign in anymore: the export isn't made.")
  with app.test_request_context(f"/api/v1/exports/{export.public_id or export.id}", method='POST', query_string={"project": export.project_id or ''}):
    from .api.auth import get_current_user
    g.actor = Actor(user)
    g.user = get_current_user(to_jsonify=False)
    yield user


def error_of(response) -> str:
  """The message of a refusal (a Flask response, or (response, status))"""
  response = response[0] if isinstance(response, tuple) else response
  try:
    return (response.get_json() or {}).get('error') or "The export was refused."
  except Exception:
    return "The export was refused."


class Ticker:
  """Called often while an export is written: saves its progress, and raises Stopped when it should stop"""
  def __init__(self, export: Export, report):
    import time
    self.export, self.report, self.monotonic = export, report, time.monotonic
    self.at = self.monotonic()

  def __call__(self, nb_done: int):
    from .database import db_session
    from .models import Export
    if self.monotonic() - self.at < TICK_EVERY:
      return
    self.at = self.monotonic()
    self.export.data = {**(self.export.data or {}), "nb_done": nb_done}
    # also ends the transaction: writing can take longer than the database lets transactions idle
    db_session.commit()
    deleted_at = db_session.query(Export.deleted_at).filter(Export.id == self.export.id).scalar()
    db_session.commit()
    if deleted_at is not None:
      raise Stopped(deleted=True)
    if self.report.should_stop():
      # the worker is stopping (a deploy): it runs again later. Else it was cancelled
      raise Stopped(interrupted=bool(getattr(self.report, 'interrupted', False)) and not getattr(self.report, 'cancelled', False))


def run(export_id: int, report) -> Optional[str]:
  """
  Makes an export (the `export` job, jobs/export.py): plans its request again as who asked, writes it with its
  destination, saves the result and tells them. Returns its state. Raises what isn't the export's fault, after
  failing it: the job is failed too.
  """
  from .database import db_session
  from .models import Export
  export = db_session.get(Export, export_id)
  if export is None or export.deleted_at is not None or export.state not in ACTIVE:
    report.log("Nothing to do: the export was deleted, or is over")
    return export.state if export is not None else None
  cls = destination_class(export.destination)
  export.state, export.message = 'running', None
  db_session.commit()
  session = db_session()
  expire_on_commit = session.expire_on_commit
  # the plan's runs are read once: commits (each tick) don't make us read them again
  session.expire_on_commit = False
  try:
    with as_requester(export):
      written = write(export, cls, report)
    report.set(files=written.files or 0, bytes=written.bytes or 0)
  except Stopped as stopped:
    db_session.rollback()
    if stopped.interrupted:
      export.state = 'queued'
      db_session.commit()
      return 'queued'
    if stopped.deleted:
      report.log("The export was deleted meanwhile")
      return 'failed'
    return fail(export, "Cancelled.")
  except ExportFailed as e:
    db_session.rollback()
    return fail(export, str(e))
  except Exception as e:
    db_session.rollback()
    from qaboard.export_names import ExportNameError
    from .api.export_files import ExportError
    from .storage import UnsafePathError
    if isinstance(e, (ExportError, ExportNameError, UnsafePathError)):
      return fail(export, str(e))
    if isinstance(e, OSError):
      # e.g. the server's disk is full
      logger.warning("Could not write the export %s: %s", export_id, e)
      return fail(export, f"QA-Board could not write the export ({e.strerror or e}): try again later, or tell your QA-Board admins.")
    fail(export, "Something went wrong while making the export: try again, or tell your QA-Board admins.")
    raise
  finally:
    session.expire_on_commit = expire_on_commit
  notify(export)
  return export.state


def write(export: Export, cls, report) -> Written:
  """Plans the request again (read_request, the plan, its checks), then the destination writes it. Saves the row"""
  from .database import db_session
  from .api.export_files import read_request, plan_request, check_names
  req, refused = read_request(export.request or {}, export.destination)
  if refused:
    raise ExportFailed(error_of(refused))
  destination = cls.of_request(req, export.request or {})
  if why := destination.refusal():
    raise ExportFailed(why[0])
  plan = plan_request(req)
  size, error = destination.size(plan)
  if error:
    raise ExportFailed(error)
  check_names(plan)
  export.data = {**(export.data or {}), "nb_files": len(plan['files']), "nb_done": 0, "planned_bytes": size}
  db_session.commit()
  report.set(files_planned=len(plan['files']))
  written = destination.write(export, req, plan, Ticker(export, report))
  if not written.exported and plan['files']:
    first = (written.problems.describe('the export') or [{}])[0]
    raise ExportFailed(f"None of the {len(plan['files'])} files could be exported. {first.get('message', '')} {first.get('hint', '')}".strip())
  now = utcnow()
  export.state = 'done'
  export.bytes, export.files, export.measured_at, export.updated_at = written.bytes, written.files, now, now
  export.expires_at = now + datetime.timedelta(days=link_days()) if cls.expires else None
  failed = written.problems.count + written.problems.not_attempted
  export.message = (f"{failed} of the {len(plan['files'])} files aren't there: 0.export-errors.txt in the export says why."
                    if failed else None)
  export.data = {**(export.data or {}), "nb_done": len(written.exported), "nb_failed": failed, **written.details}
  db_session.commit()
  return written


def fail(export: Export, message: str) -> str:
  """The export failed, for people: why. Its partial files were removed by its destination. Tells who asked"""
  from .database import db_session
  from .models import Export
  export = db_session.get(Export, export.id)
  if export is None:
    return 'failed'
  try:
    destination_class(export.destination).discard(export)
  except Exception as e:
    logger.warning("Could not remove what the export %s wrote: %s", export.id, e)
  export.state, export.message, export.updated_at = 'failed', message[:2000], utcnow()
  db_session.commit()
  notify(export)
  return 'failed'


# --- telling people ---

def page_url(export: Export) -> str:
  """Where people find it in the web app: Storage usage → Exports, this export first"""
  from .quotas import public_url
  return f"{public_url()}/storage/exports?export={export.public_id or export.id}"


def notify(export: Export) -> bool:
  """Emails who asked that their export is ready, or failed, once, when emails are set up. Never raises"""
  from .database import db_session
  data = export.data or {}
  if data.get('emailed') or export.state not in ('done', 'failed'):
    return False
  to = email_to(export.created_by)
  if not to:
    return False
  try:
    from .notifications.mail import send_email
    from .notifications.exports import render_export_email
    subject, html, text = render_export_email(export, serialize(export), page_url(export))
    send_email(to, subject, html, text, headers={'X-QABoard-Project': export.project_id})
  except Exception as e:
    logger.warning("Could not email %s about their export %s: %s", export.created_by, export.id, e)
    return False
  export.data = {**(export.data or {}), "emailed": utcnow().isoformat() + 'Z'}
  db_session.commit()
  return True


def serialize(export: Export) -> dict:
  """What the record says of an export made later, merged into exports.serialize"""
  if export.destination in (None, 'folder'):
    return {"destination": 'folder', "state": export.state or 'done'}
  data = export.data or {}
  answer = {
    "destination": export.destination,
    "state": export.state,
    "message": export.message,
    "expires_at": f"{export.expires_at.isoformat()}Z" if export.expires_at else None,
    "progress": {"files": data.get('nb_files'), "done": data.get('nb_done'), "failed": data.get('nb_failed')},
    "filename": data.get('filename'),
    # where it goes, for exports that aren't downloaded, e.g. "<agent>: <root>/<folder>"
    **({"location": data['location']} if data.get('location') else {}),
  }
  if export.state == 'done' and export.deleted_at is None:
    try:
      answer.update(destination_class(export.destination).links(export))
    except KeyError:
      pass
  return answer


# --- retention ---

def expire(now=None) -> dict:
  """
  From the jobs worker's housekeeping: fails the exports whose job ended without them, and queues the deletion of the
  expired ones (a delete_exports job, like people's, by "retention"). The caller doesn't commit: this does.
  """
  from .database import db_session
  from .models import Export
  from .models import Job
  from .jobs import queue
  from .audit import system_audit
  now = now or utcnow()
  stuck = (Export.query.join(Job, Job.id == Export.job_id)
           .filter(Export.state.in_(ACTIVE), Export.deleted_at.is_(None), Job.status.in_(queue.FINISHED)).all())
  for export in stuck:
    fail(export, "The export's job ended without it (cancelled, or its worker stopped too often): try again.")
  # exports for agents that nobody took, or whose agent went silent (also checked when agents ask for work)
  from .export_agents import expire_stale
  stuck_agents = expire_stale(now)
  expired = (Export.query.filter(Export.expires_at < now, Export.deleted_at.is_(None)).order_by(Export.id).limit(1000).all())
  busy = Job.query.filter(Job.kind == 'delete_exports', Job.status.in_(queue.ACTIVE), Job.created_by_label == 'retention').first()
  if not expired or busy is not None:
    db_session.commit()
    return {"failed": len(stuck) + stuck_agents, "expired": 0}
  job = queue.create('delete_exports', {
    "export_ids": [e.id for e in expired], "requested_by": 'retention',
    "description": f"{len(expired)} expired export{'s' if len(expired) > 1 else ''}",
  }, label='retention')
  system_audit('storage.delete_exports', label='retention', target_type='job', target_id=job.id, target_label=job.params['description'],
               meta={"paths": [e.path for e in expired][:50], "bytes": sum(e.bytes or 0 for e in expired), "expired": True})
  db_session.commit()
  return {"failed": len(stuck) + stuck_agents, "expired": len(expired)}
