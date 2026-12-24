"""
The commit page's point of view: what to think of its results, and where to look first. A proof of concept, see
docs/design/point-of-view.md. The facts, the rules, the prompts and the checks are in qaboard/point_of_view/: here is who asks,
what is stored, and when a model is called.

- **Without a model** (the default) the text comes from rules, computed for each request: nothing is stored or sent.
- **The sentence**: the page asks for it once it shows. One call, in the background, the first time someone opens these
  results; then it's stored.
- **The deeper analysis**: when someone clicks, in the background too; the page polls what it does.

**Who sees a stored answer.** It is found by a hash of the facts it was made from, computed from what the server
answers *the viewer* (caller_api.py), never by the commit's id. Who can't read the same results computes other facts, or none,
and never the key. It also changes when results do, so an answer about older results is never shown. A deeper analysis read
files too, and files can have rules of their own: it's shown to who can read each of them.

A refused answer (qaboard/point_of_view/check.py) isn't asked again: the rules' text shows. A failed call is, after a while.
"""
import datetime
import hashlib
import logging
from dataclasses import asdict
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import func, or_, and_
from sqlalchemy.dialects.postgresql import insert

from backend import clock, db_session
from qaboard import evidence
from qaboard.point_of_view import closer, glance
from qaboard.point_of_view.facts import Facts, facts_of
from qaboard.point_of_view.gateway import Gateway
from qaboard.point_of_view.rules import View, view_of

from . import background
from .caller_api import CallerApi, in_thread
from .models import PointOfView
from .settings import setting

logger = logging.getLogger(__name__)

# a process that was replaced doesn't say its work died
LOST_AFTER = {'glance': datetime.timedelta(minutes=2), 'closer': datetime.timedelta(minutes=5)}
RETRY_AFTER = datetime.timedelta(minutes=10)
# each costs cents, and a minute of a model's work
MAX_CLOSER_PER_DAY = 30


def gateway_for(project_id: str) -> Optional[Gateway]:
  """The gateway this project's results may be sent to, None: nothing leaves the server"""
  url = setting('point_of_view.gateway_url')
  if not url:
    return None
  from .embeddings import _matches
  patterns = [str(p).strip() for p in setting('point_of_view.projects') or [] if str(p).strip()]
  included, excluded = [p for p in patterns if not p.startswith('!')], [p[1:] for p in patterns if p.startswith('!')]
  if included and not any(_matches(project_id, p) for p in included) or any(_matches(project_id, p) for p in excluded):
    return None
  return Gateway(url, setting('point_of_view.gateway_key'))


def models(project_id: str) -> Dict[str, str]:
  """The model of each kind, for those that are on"""
  if gateway_for(project_id) is None:
    return {}
  chosen = {'glance': setting('point_of_view.model'), 'closer': setting('point_of_view.closer_model')}
  return {kind: model for kind, model in chosen.items() if model}


def key_of(kind: str, model: str, facts: Facts) -> str:
  version = {'glance': glance, 'closer': closer}[kind].PROMPT_VERSION
  return hashlib.sha256('\n'.join([kind, version, model, facts.fingerprint()]).encode()).hexdigest()


def read_facts(api: CallerApi, selection: evidence.Selection) -> Facts:
  """What the caller can read of this comparison. Raises evidence.EvidenceError"""
  return in_thread(lambda: facts_of(api, selection))


def lost(row: PointOfView) -> bool:
  return row.status == 'running' and row.updated_at < clock.utcnow() - LOST_AFTER[row.kind]


def stored(kind: str, project_id: str, facts: Facts) -> Optional[PointOfView]:
  model = models(project_id).get(kind)
  return db_session.query(PointOfView).filter_by(key=key_of(kind, model, facts)).one_or_none() if model else None


def may_ask(kind: str, project_id: str, facts: Facts, row: Optional[PointOfView]) -> bool:
  if kind not in models(project_id) or facts.status != 'complete' or (kind == 'glance' and not glance.worth_asking(facts)):
    return False
  if row is None or lost(row):
    return True
  return row.status == 'failed' and (kind == 'closer' or row.updated_at < clock.utcnow() - RETRY_AFTER)


def named(facts: Facts, view: View) -> Dict[str, Any]:
  """A view for the page: runs by id and name instead of the facts' aliases"""
  def runs(aliases: List[str]) -> List[Dict[str, Any]]:
    return [{'run_id': run.run_id, 'name': run.name, 'what': run.what} for run in map(facts.run, aliases) if run]
  return {'tone': view.tone, 'text': view.text, 'start': runs(view.start),
          'findings': [{'text': f.text, 'runs': runs(f.runs)} for f in view.findings]}


def describe(api: CallerApi, project_id: str, facts: Facts, signed_in: bool) -> Dict[str, Any]:
  """What the page shows: the stored answer of a model if there is one, else the rules' """
  rules = named(facts, view_of(facts))
  row = stored('glance', project_id, facts)
  answer: Dict[str, Any] = {**rules, 'source': 'rules', 'model': None, 'asking': False, 'status': facts.status}
  if row is not None and row.status == 'done':
    answer.update(row.answer, source='model', model=row.model)
  elif row is not None and row.status == 'running' and not lost(row):
    answer['asking'] = True
  # anyone who reads the project sees an answer; asking a model costs, so it takes an account
  answer['can_ask'] = signed_in and may_ask('glance', project_id, facts, row)
  answer['closer'] = describe_closer(api, project_id, facts, signed_in)
  return answer


def describe_closer(api: CallerApi, project_id: str, facts: Facts, signed_in: bool) -> Optional[Dict[str, Any]]:
  row = stored('closer', project_id, facts)
  can_ask = signed_in and may_ask('closer', project_id, facts, row)
  if row is None or lost(row):
    return {'status': None, 'can_ask': True} if can_ask else None
  answer = {'status': row.status, 'can_ask': can_ask, 'model': row.model, 'steps': row.steps or [], 'at': row.updated_at.isoformat() + 'Z'}
  if row.status != 'done':
    return answer
  content, reads = row.answer, list(row.reads or [])
  db_session.remove()
  if reads and not in_thread(lambda: api.may_read(reads)):
    return {'status': 'private', 'can_ask': False}
  return {**answer, **content}


def claim(kind: str, model: str, facts: Facts, ci_commit_id: int, user_id: Optional[int]) -> Optional[int]:
  """The row to fill, or None when someone is already on it: two people who open a page don't pay twice"""
  now = clock.utcnow()
  values = dict(ci_commit_id=ci_commit_id, kind=kind, key=key_of(kind, model, facts), status='running', model=model, answer=None, steps=[], reads=[],
                problem=None, asked_by_id=user_id, created_at=now, updated_at=now)
  statement = insert(PointOfView).values(**values)
  again = or_(and_(PointOfView.status == 'running', PointOfView.updated_at < now - LOST_AFTER[kind]), PointOfView.status == 'failed')
  row_id = db_session.execute(statement.on_conflict_do_update(
    index_elements=['key'], set_={k: v for k, v in values.items() if k != 'key'}, where=again).returning(PointOfView.id)).scalar()
  db_session.commit()
  return row_id


def update(row_id: int, **values) -> None:
  """In a transaction of its own: none stays open while a model answers"""
  db_session.query(PointOfView).filter_by(id=row_id).update({**values, 'updated_at': clock.utcnow()})
  db_session.commit()
  db_session.remove()


def asked_today(user_id: int) -> int:
  since = clock.utcnow() - datetime.timedelta(days=1)
  return db_session.query(func.count(PointOfView.id)).filter(PointOfView.asked_by_id == user_id, PointOfView.kind == 'closer', PointOfView.created_at > since).scalar()


def start(kind: str, api: CallerApi, selection: evidence.Selection, facts: Facts, ci_commit_id: int, user_id: Optional[int]) -> bool:
  """Asks the model in the background, unless it's done or being done: whether it started"""
  gateway, model = gateway_for(selection.project), models(selection.project).get(kind)
  if gateway is None or model is None:
    return False
  row_id = claim(kind, model, facts, ci_commit_id, user_id)
  if row_id is None:
    return False
  db_session.remove()
  work = {'glance': lambda: write_glance(row_id, gateway, model, facts), 'closer': lambda: write_closer(row_id, gateway, model, api, selection, facts)}[kind]
  if background.submit(('point-of-view', row_id), lambda: in_thread(lambda: guarded(row_id, work)), lane=kind):
    return True
  update(row_id, status='failed', problem='too many wait')
  return False


def guarded(row_id: int, work) -> None:
  try:
    work()
  except Exception as e:
    logger.exception("a point of view failed", extra={"point_of_view": row_id})
    db_session.rollback()
    update(row_id, status='failed', problem=type(e).__name__)


def costs(cost: Dict[str, Any]) -> Dict[str, Any]:
  return {k: cost.get(k) for k in ('input_tokens', 'output_tokens', 'seconds')}


def write_glance(row_id: int, gateway: Gateway, model: str, facts: Facts) -> None:
  view, cost = glance.ask(gateway, model, facts, view_of(facts))
  if view is None:
    status, problem = ('failed', cost['error']) if 'error' in cost else ('refused', f"{cost['refused']}: {cost['answer']}")
    logger.warning("no point of view from the model: %s", cost.get('error') or cost.get('refused'), extra={"point_of_view": row_id})
    update(row_id, status=status, problem=problem, **costs(cost))
    return
  shown = named(facts, view)
  update(row_id, status='done', answer={k: shown[k] for k in ('tone', 'text', 'start')}, **costs(cost))


def write_closer(row_id: int, gateway: Gateway, model: str, api: CallerApi, selection: evidence.Selection, facts: Facts) -> None:
  result = closer.look_closer(gateway, model, api, selection, facts, progress=lambda steps: update(row_id, steps=list(steps)))
  answer = {k: v for k, v in asdict(result).items() if k in ('summary', 'findings', 'left_out')}
  update(row_id, status='failed' if result.error else 'done', answer=answer, steps=result.steps, reads=api.files, problem=result.error, **costs(result.cost))


def selection_of(project_id: str, commit: str, batch: str, reference: Optional[str], reference_batch: Optional[str]) -> evidence.Selection:
  return evidence.Selection(project=project_id, commit=commit, label=batch, reference=reference or None, reference_label=reference_batch or None)


def caller() -> Tuple[CallerApi, Optional[int]]:
  """The API as who asks, and their id"""
  from flask import g
  user = g.actor.user if g.get('actor') is not None else None
  return CallerApi(), user.id if user is not None else None
