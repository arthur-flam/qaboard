"""
Exports to a folder on a team's machine, written by its agent (`qa agent run --export-to NAME=FOLDER`): for servers
that can't write where people want their files (on-premises servers without a shared storage, a laptop's disk...).
A destination of the exports made later (backend/export_jobs.py: one record, the same list and emails), that the
server doesn't write itself: an agent claims it, like the batches people start (backend/agents.py).

- Agents opt in: `--export-to NAME=FOLDER` (repeatable) gives them roots, which they advertise when they ask for work
  (`export_roots`, kept with what agents say of themselves: agents.mark_seen). Only agents that advertise roots ever
  get exports: older agents never do.
- People choose "A folder on <agent>'s machine" in the export dialog, among the project's agents that are online and
  have roots: the export names its agent and root, and the server chooses its folder in the root,
  <user>/<project>/<date>-<name>-<id> (like storage.exports_root's folders). Export.path: "agent:<agent>:<root>/<folder>".
- Claim (claim, from agents.claim when no batch waits for the agent): the oldest export queued for this agent, in a
  root it has, of a project its token covers. queued → running, once (an UPDATE of the queued row: one wins). With it
  the agent gets a token of who asked, kind "export", for this export's endpoints only (actor.EXPORT_TOKEN_ENDPOINTS,
  revoked when it ends): its plan, each of its files, its report's files (api/export_agents.py). Their access is
  checked again with each, as for any export (read_request).
- The agent plans the export (the same plan, names, crops and checks as every export: export_files.plan_request),
  fetches each file and writes it under its root (never outside: the agent checks), then asks for the report's files
  (0.export.csv... with what failed: report_files), and reports done or failed, with counts (report). It reports
  while it works, at least every few seconds: it learns there when the export was deleted.
- Retention: never deleted by QA-Board (`expires`: False): deleting the export forgets it, its files stay on the
  team's machine. It doesn't count in the server's storage (Export.bytes stays null; data.agent_bytes says).
- Timeouts (expire_stale, from the agents' claims and the jobs worker's housekeeping): queued for longer than
  agents.EXPIRE_AFTER while its agent isn't online, or running without a word for agents.SILENT_AFTER: failed.
"""
import datetime
import logging
import re
import uuid
from dataclasses import dataclass
from typing import ClassVar, Optional

from qaboard.conventions import Reason

logger = logging.getLogger(__name__)

KIND = 'agent'
# what an export root is called: what people choose in the dialog
ROOT_NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
MAX_ROOTS = 20
# how long the token of a claim works, at most: an export that takes longer is failed by its silence first
TOKEN_LIFETIME = datetime.timedelta(days=2)
# what the agent says failed, at most (the report's files list them)
MAX_FAILED = 20_000
REPORTED = ('running', 'done', 'failed')


def utcnow() -> datetime.datetime:
  from . import clock
  return clock.utcnow()


def clean_roots(value) -> Optional[list]:
  """The roots an agent advertises: their names (ROOT_NAME), None if it has none"""
  if not isinstance(value, list):
    return None
  roots = [str(v) for v in value[:MAX_ROOTS] if isinstance(v, str) and ROOT_NAME.match(v)]
  return sorted(set(roots)) or None


def location_of(agent: str, root: str, folder: str) -> str:
  """Where people find it: <agent>: <root>/<folder>"""
  return f"{agent}: {root}/{folder}"


def folder_for(user_name: str, project_id: str, name: Optional[str], key: str) -> str:
  """The export's folder in the root: <user>/<project>/<date>-<name>-<id>, like storage.exports_root's (exports.default_dir)"""
  from .exports import safe, folder_name
  return '/'.join([safe(user_name), *(safe(part) for part in project_id.split('/')), folder_name(name or '', key)])


@dataclass
class AgentFolder:
  """
  An export made later into a folder of a team's machine, by its agent: a destination of backend/export_jobs.py.
  `folder`: in the agent's root `root`, chosen by the server (folder_for).
  """
  project_id: str
  agent: str
  root: str
  folder: str
  kind: ClassVar[str] = KIND
  made_by: ClassVar[str] = 'agent'
  expires: ClassVar[bool] = False

  @classmethod
  def of_request(cls, req, body):
    from .api.export_files import ExportError
    options = body.get('agent')
    if not isinstance(options, dict) or not isinstance(options.get('name'), str) or not isinstance(options.get('root'), str):
      raise ExportError("Which agent, and which of its folders? `agent`: {name, root}")
    name, root = options['name'].strip()[:200], options['root'].strip()
    if not name or not ROOT_NAME.match(root):
      raise ExportError("`agent`: {name, root}, the name of one of the agent's folders (qa agent run --export-to NAME=FOLDER)")
    return cls(req.project_id, name, root, folder_for(req.details.get('by') or 'unknown', req.project_id, req.details.get('name'), req.key))

  def found(self) -> Optional[dict]:
    """The agent, as the project's agents page shows it, if the project has one by that name"""
    from . import agents
    return next((a for a in agents.serving(self.project_id) if a['name'] == self.agent), None)

  def refusal(self):
    agent = self.found()
    if agent is None:
      return (f"{self.project_id} has no agent named {self.agent!r}: export elsewhere, or ask its owners to start one "
              "with export folders (qa agent run --export-to NAME=FOLDER).", Reason.NO_EXPORT_AGENT)
    if self.root not in (agent.get('export_roots') or []):
      roots = ', '.join(agent.get('export_roots') or []) or "none"
      return (f"The agent {self.agent} doesn't export to a folder named {self.root!r} (its folders: {roots}).", Reason.NO_EXPORT_AGENT)
    if not agent['online']:
      return (f"The agent {self.agent} isn't running: start it where it runs (qa agent run --export-to ...), or export elsewhere.",
              Reason.NO_EXPORT_AGENT)
    return None

  def describe(self, plan) -> dict:
    agent = self.found()
    return {"agent": {"name": self.agent, "root": self.root, "folder": self.folder, "online": bool(agent and agent['online']),
                      "location": location_of(self.agent, self.root, self.folder)}, "delivery": "agent"}

  def size(self, plan):
    """(what its files weigh, crops not counted; no limit: the agent fetches them one by one, without a deadline)"""
    from .api.export_zip import zip_bytes
    return zip_bytes(plan), None

  def path(self, key):
    # (the folder has the export's key: unique)
    return f"agent:{self.agent}:{self.root}/{self.folder}"

  def row_data(self):
    return {"agent": self.agent, "root": self.root, "folder": self.folder, "location": location_of(self.agent, self.root, self.folder)}

  def write(self, export, req, plan, tick):
    raise NotImplementedError("Its agent writes it (backend/export_agents.py)")

  @staticmethod
  def links(export):
    data = export.data or {}
    return {"agent_path": data.get('agent_path'), "agent_bytes": data.get('agent_bytes')}

  @staticmethod
  def discard(export):
    """Nothing on the server: its agent removes what it wrote of an export that failed"""
    revoke_tokens(export, "its export failed")

  @staticmethod
  def delete(export) -> Optional[str]:
    """
    Deleting it (the delete_exports job) forgets it: its files stay on the team's machine, QA-Board doesn't reach
    them. Its agent stops writing it, if it still was, when it next reports (report: `stop`)
    """
    return None


# --- the claim -------------------------------------------------------------------------------------------------------

def requester(export):
  """Who asked for the export, if they can still sign in"""
  from backend import db_session
  from .models import User
  user_id = (export.data or {}).get('user_id')
  user = db_session.get(User, user_id) if user_id else None
  if user is None and export.created_by:
    user = User.query.filter(User.user_name == export.created_by).one_or_none()
  return user if user is not None and getattr(user, 'status', 'active') == 'active' else None


def claim(token, roots, now: Optional[datetime.datetime] = None) -> Optional[dict]:
  """
  The oldest export queued for this agent (by its name), in one of its roots, claimed for it, with what it needs to
  write it, and the claim's token (the only time it is shown). None when there is none. Commits.
  """
  from backend import db_session
  from sqlalchemy.orm.attributes import flag_modified
  from .models import Export
  from . import agents, export_jobs, tokens as tokens_lib
  from .actor import Actor
  from .audit import audit
  roots = clean_roots(roots) or []
  if not roots:
    return None
  now = now or utcnow()
  queued = (Export.query.filter(Export.destination == KIND, Export.state == 'queued', Export.deleted_at.is_(None),
                                Export.data['agent'].astext == token.name)
            .order_by(Export.created_at, Export.id).limit(50).all())
  for export in queued:
    data = export.data or {}
    if data.get('root') not in roots or not agents._covers(token, export.project_id):
      continue
    user = requester(export)
    if user is None:
      export_jobs.fail(export, f"{export.created_by}'s account can't sign in anymore: the export isn't made.")
      continue
    # one agent gets it: whoever changes the row first, the others see no row to change
    claimed = Export.query.filter(Export.id == export.id, Export.state == 'queued', Export.deleted_at.is_(None)).update(
      {"state": 'running', "updated_at": now}, synchronize_session=False)
    if not claimed:
      db_session.rollback()
      continue
    db_session.refresh(export)
    claim_id = uuid.uuid4().hex
    _, secret = tokens_lib.mint(
      user, name=f"Export {export.public_id or export.id} by the agent {token.name}", scopes=['read', 'act'], kind='export',
      expires_at=now + TOKEN_LIFETIME, idle_expiry_days=1, created_by=user, actor=Actor(user), audit_action=None,
      data={"export_id": export.id, "claim_id": claim_id, "agent": token.name},
    )
    export.data = {**(export.data or {}), "nb_done": 0,
                   "claim": {"id": claim_id, "token_id": token.id, "agent": token.name, "at": now.isoformat(), "reported_at": now.isoformat()}}
    flag_modified(export, "data")
    audit('storage.claim_export', 'export', export.public_id or export.id, data.get('name') or data.get('location'), project_id=export.project_id,
          actor=Actor(token.user, token), meta={"agent": token.name, "root": data.get('root'), "folder": data.get('folder'), "requested_by": user.user_name})
    db_session.commit()
    return {
      "kind": "export", "id": str(export.public_id or export.id), "claim_id": claim_id, "project": export.project_id,
      "requested_by": user.user_name, "token": secret, "name": data.get('name'), "root": data.get('root'), "folder": data.get('folder'),
    }
  db_session.commit()
  return None


# --- what the agent says ---------------------------------------------------------------------------------------------

class ReportError(Exception):
  def __init__(self, message: str, status: int = 400, reason: Optional[str] = None):
    super().__init__(message)
    self.status, self.reason = status, reason


def claim_of(export) -> dict:
  return (export.data or {}).get('claim') or {}


def stopped(export) -> bool:
  """The agent stops writing it: deleted, or failed meanwhile (e.g. for its silence)"""
  return export.deleted_at is not None or export.state != 'running'


def report(token, export_id, body: dict) -> dict:
  """
  What the agent says of an export it claimed: {claim_id, status: running|done|failed, done, failed, files, bytes,
  path, message}. Answers {state, stop}: stop when it was deleted or failed meanwhile. Commits.
  """
  from backend import db_session
  from sqlalchemy.orm.attributes import flag_modified
  from .models import Export
  from . import export_jobs
  export = Export.query.filter(Export.id == export_id).with_for_update().one_or_none() if export_id is not None else None
  # the same answer whether it exists or is another agent's
  if export is None or export.destination != KIND or claim_of(export).get('token_id') != token.id or not body.get('claim_id') \
     or body.get('claim_id') != claim_of(export).get('id'):
    raise ReportError("This isn't an export this agent claimed.", 404, 'not_claimed')
  status = body.get('status')
  if status not in REPORTED:
    raise ReportError(f"`status` is one of: {', '.join(REPORTED)}")
  if stopped(export):
    db_session.commit()
    return {"state": 'deleted' if export.deleted_at is not None else export.state, "stop": True}
  now = utcnow()
  def count(key):
    value = body.get(key)
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None
  data = {**(export.data or {}), "claim": {**claim_of(export), "reported_at": now.isoformat()}}
  if count('done') is not None:
    data['nb_done'] = count('done')
  if count('failed') is not None:
    data['nb_failed'] = count('failed')
  export.data = data
  flag_modified(export, "data")
  message = str(body['message'])[:2000] if body.get('message') else None
  if status == 'running':
    db_session.commit()
    return {"state": export.state, "stop": False}
  if status == 'failed':
    db_session.commit()
    export_jobs.fail(export, message or f"The agent {token.name} couldn't write the export.")
    return {"state": 'failed', "stop": True}
  nb_files, failed = data.get('nb_files'), data.get('nb_failed') or 0
  export.state, export.message = 'done', message or (
    f"{failed} of the {nb_files} files aren't there: 0.export-errors.txt in the export says why." if failed and nb_files else None)
  export.files, export.measured_at, export.updated_at, export.expires_at = count('files'), now, now, None
  path = body.get('path')
  export.data = {**export.data, "agent_bytes": count('bytes'), **({"agent_path": path[:2000]} if isinstance(path, str) and path else {})}
  db_session.commit()
  revoke_tokens(export, "its export is done")
  export_jobs.notify(export)
  return {"state": 'done', "stop": False}


def revoke_tokens(export, reason: str) -> int:
  """The tokens of the export's claims stop working. Never raises: it comes after what people asked for"""
  from backend import db_session
  from .models import Token
  from . import tokens as tokens_lib
  try:
    found = Token.query.filter(Token.kind == 'export', Token.revoked.isnot(True), Token.data['export_id'].astext == str(export.id)).all()
    revoked = [t for t in found if tokens_lib.revoke(t, reason=reason)]
    if revoked:
      db_session.commit()
    return len(revoked)
  except Exception as e:
    logger.warning("Could not revoke the tokens of the export %s: %s", export.id, e)
    db_session.rollback()
    return 0


def expire_stale(now: Optional[datetime.datetime] = None) -> int:
  """
  Exports for agents that nobody takes: queued for longer than agents.EXPIRE_AFTER while their agent isn't online
  (a busy agent is online: its queue isn't a reason), or running without a word for agents.SILENT_AFTER. They fail.
  Returns how many. Commits.
  """
  from .models import Export
  from . import agents, export_jobs
  now = now or utcnow()
  failed = 0
  online: dict = {}
  active = Export.query.filter(Export.destination == KIND, Export.state.in_(export_jobs.ACTIVE), Export.deleted_at.is_(None)).all()
  for export in active:
    data = export.data or {}
    agent = data.get('agent')
    if export.state == 'queued':
      if export.created_at >= now - agents.EXPIRE_AFTER:
        continue
      if export.project_id not in online:
        online[export.project_id] = {t.name for t in agents.agent_tokens(export.project_id) if agents.is_online(t, now)}
      if agent in online[export.project_id]:
        continue
      minutes = int(agents.EXPIRE_AFTER.total_seconds() // 60)
      export_jobs.fail(export, f"The agent {agent} didn't ask for work in {minutes} minutes: start it where it runs (qa agent run --export-to ...), and export again.")
      failed += 1
      continue
    try:
      reported = datetime.datetime.fromisoformat(claim_of(export).get('reported_at') or '')
    except ValueError:
      reported = export.updated_at
    if reported < now - agents.SILENT_AFTER:
      minutes = int(agents.SILENT_AFTER.total_seconds() // 60)
      export_jobs.fail(export, f"The agent {agent} said nothing for {minutes} minutes while it wrote the export: its machine stopped, or lost the server. Export again.")
      failed += 1
  return failed
