"""
Automated tuning (`qa optimize`), as the server sees it: a batch for the experiment, with a run per evaluation (output_type
"optim_iteration") and the best evaluation's runs, and a batch "<label>-eval<N>" per evaluation, with its runs. Design:
docs/design/auto-tuning.md. `qa optimize` tells us how it goes with POST /api/v1/batch and `data: {optimization: true...}`.

- Evaluations are reported in order. Once one is, its batch is deleted, unless it failed: its runs' logs say why.
  Those go with the experiment, when it's deleted or starts over.
- The batch's `optimization_status` is "running" until `qa optimize` says how it ended. When it can't (stopped from the web
  app, killed, its machine died), we do: it would be "running" forever.
- `optimization_stopped_at`: someone stopped it from QA-Board. `qa optimize` may run where we can't stop it (a terminal):
  we answer `stopped: true` to what it reports, and it ends.
"""
import datetime
import logging
import re
from typing import Any, Optional

from sqlalchemy.orm.attributes import flag_modified

from . import clock
from .clock import iso
from .storage import UnsafePathError
from qaboard.conventions import evaluation_label, evaluation_number

logger = logging.getLogger(__name__)


RUNNING = 'running'
# how `qa optimize` says it ended
ENDED = ('done', 'stopped_early', 'interrupted', 'failed')

# What only the server writes in the batch's data
SERVER_KEYS = ('optimization_stopped_at', 'optimization_reported_at', 'evaluation_of', 'evaluation')
# What a search says of itself, that the next one in the same batch doesn't inherit when it starts over
SEARCH_KEYS = ('iteration', 'iterations', 'iteration_label', 'is_best_iter', 'best_iter', 'best_params', 'best_metrics', 'evaluations_completed',
               'evaluations_failed', 'importances', 'pareto_front')

# Between two evaluations `qa optimize` only thinks for seconds: without any run pending nor news for that long, it's gone
SILENT_AFTER = datetime.timedelta(hours=1)
# The statuses of submissions that didn't end, and how long a `qa optimize` on a cluster may take to say it began
LIVE = ('submitting', 'submitted')
STARTS_WITHIN = datetime.timedelta(minutes=15)
# older batches aren't looked at, to keep it cheap
LOOKED_AT = datetime.timedelta(days=60)


def iteration_batches(session, batch) -> list[tuple[int, Any]]:
  """[(N, its batch)] of an experiment, in order. Only those we know are its own (`marks`): people may name a batch "x-eval1" themselves"""
  from .models import Batch
  found = session.query(Batch).filter(Batch.ci_commit_id == batch.ci_commit_id, Batch.label.startswith(batch.label, autoescape=True)).all()
  numbered = [(number, b) for b in found if (number := evaluation_number(b.label, batch.label)) is not None
              and ((b.data or {}).get('evaluation_of') == batch.label or '|iter' in b.label)]
  return sorted(numbered, key=lambda item: item[0])


def marks(label: str, number: int) -> dict[str, Any]:
  """What says, in its data, that a batch is an experiment's evaluation"""
  return {"evaluation_of": label, "evaluation": number}


def marks_of_new(label: str, find_batch) -> dict[str, Any]:
  """The marks of a batch that is being created: {} unless it's an evaluation of an experiment that said it began. `find_batch`: label -> batch"""
  match = re.fullmatch(r"(.+)-eval([0-9]{1,9})", label, re.DOTALL)
  experiment = find_batch(match.group(1)) if match else None
  return marks(match.group(1), int(match.group(2))) if match and experiment is not None and (experiment.data or {}).get('optimization') else {}


def mark(session, batch, number: int) -> None:
  """An evaluation the experiment reports whose batch was created before we knew the experiment (QA-Board couldn't be reached...). The caller commits"""
  from .models import Batch
  found = session.query(Batch).filter(Batch.ci_commit_id == batch.ci_commit_id, Batch.label == evaluation_label(batch.label, number)).one_or_none()
  if found is not None and (found.data or {}).get('evaluation_of') != batch.label:
    found.data = {**(found.data or {}), **marks(batch.label, number)}


def _evaluations(session, batch):
  from .models import Output
  return session.query(Output).filter(Output.batch_id == batch.id, Output.output_type == 'optim_iteration').all()


def delete_run(session, output) -> None:
  """Forgets a run of the search, and its files if the server may delete them: `qa optimize` deletes those it saved elsewhere. The caller commits"""
  try:
    output.delete(soft=False)
  except UnsafePathError as e:
    logger.warning("The files of %s are kept: %s", output, e)
  session.delete(output)


def _delete(session, batches) -> None:
  for number, b in batches:
    logger.info("Deleting the tuning iteration %s: %s", number, b)
    for output in list(b.outputs):
      delete_run(session, output)
    session.delete(b)
    session.commit()


def clean_up(session, batch, iteration: int) -> None:
  """
  Deletes the batches of the evaluations up to `iteration`: the best one's runs are in the experiment's batch already.
  Not of those that failed. Later ones may still run, when several do at once.
  """
  failed = {(o.metrics or {}).get('iteration') for o in _evaluations(session, batch) if o.is_failed}
  _delete(session, [(n, b) for n, b in iteration_batches(session, batch) if n <= iteration and n not in failed])


def delete_results(session, batch) -> None:
  """
  What a search left, before another one starts over in the same batch: its evaluations, its best runs, its iterations' batches,
  and what it said. Never other runs.
  """
  # first the iterations: their runs are in the folders of the experiment's evaluations
  _delete(session, iteration_batches(session, batch))
  for o in list(batch.outputs):
    if o.output_type == 'optim_iteration' or (o.data or {}).get('optimization_best'):
      delete_run(session, o)
  batch.data = {k: v for k, v in (batch.data or {}).items() if k not in SEARCH_KEYS and not k.startswith('optimization_')}
  flag_modified(batch, 'data')
  session.commit()


def refusal(batch, command_id: str) -> Optional[str]:
  """Why the `qa optimize` QA-Board started with this id said that it won't start (its `failed`: api/batch.py)"""
  failed = (((batch.data or {}).get('commands') or {}).get(command_id) or {}).get('failed')
  return failed.get('error') if isinstance(failed, dict) and failed.get('reason') == 'refused' else None


def is_running(batch) -> bool:
  return bool(batch is not None and (batch.data or {}).get('optimization_status') == RUNNING)


def is_starting(batch, now: Optional[datetime.datetime] = None) -> bool:
  """
  Whether a `qa optimize` was asked for from QA-Board and didn't report yet: it loads the project, or waits for its turn on a cluster.
  We know when those the server or an agent runs end before that (refresh_drivers, agents.py), not the others: they have STARTS_WITHIN.
  """
  data = (batch.data or {}) if batch is not None else {}
  # (one that ended or was stopped before it reported, and one that reported, aren't starting)
  since = max(str(data.get(key) or '') for key in ('optimization_started_at', 'optimization_stopped_at'))
  for submission in (data.get('submissions') or {}).values():
    if not isinstance(submission, dict) or submission.get('status') not in LIVE:
      continue
    created_at = str(submission.get('created_at') or '')
    if ((submission.get('request') or {}).get('tuning_search') or {}).get('search_type') != 'optimize' or created_at <= since:
      continue
    if submission.get('runner') in ('local', 'agent') or created_at > str(iso((now or clock.utcnow()) - STARTS_WITHIN)):
      return True
  return False


def merge_report(before: dict, reported: dict, now: Optional[datetime.datetime] = None) -> dict:
  """
  The batch's data once `qa optimize` reported (`reported`: what it sent, without what only the server writes).
  Someone may have stopped it meanwhile, or we took it for dead: then a search that goes on says so by reporting.
  """
  now = now or clock.utcnow()
  data = {**before, **reported, 'optimization_reported_at': iso(now)}
  status = reported.get('optimization_status')
  if status == RUNNING:
    # a new `qa optimize`, maybe of a search that was stopped. (with our clock: driver_ended compares it with a submission's)
    data = {k: v for k, v in data.items() if k not in ('optimization_stopped_at', 'optimization_ended_at', 'optimization_stop_reason')}
    data['optimization_started_at'] = iso(now)
  elif data.get('optimization_stopped_at'):
    data['optimization_status'] = 'interrupted'
  elif status is None and before.get('optimization_status') not in (None, RUNNING):
    data['optimization_status'] = RUNNING
    data = {k: v for k, v in data.items() if k not in ('optimization_ended_at', 'optimization_error')}
  return data


def mark_ended(session, batch, status: str, error: Optional[str] = None, stopped: bool = False) -> bool:
  """`qa optimize` won't say how it ended: we do. Whether it was running. The caller commits."""
  if not is_running(batch):
    return False
  now = iso(clock.utcnow())
  batch.data = {
    **batch.data, 'optimization_status': status, 'optimization_ended_at': now,
    **({'optimization_error': error} if error else {}), **({'optimization_stopped_at': now} if stopped else {}),
  }
  flag_modified(batch, 'data')
  session.add(batch)
  return True


def driver_ended(session, batch, submission: dict, error: Optional[str] = None, status: str = 'failed') -> bool:
  """
  A `qa optimize` started from QA-Board ended (its submission is over). If it didn't say how, e.g. it was killed, we do.
  Commits, and sends the email. Whether that was so. It may not even have started its search: the batch says nothing of it.
  """
  if batch is None or not isinstance(submission, dict):
    return False
  if ((submission.get('request') or {}).get('tuning_search') or {}).get('search_type') != 'optimize':
    return False
  created_at = str(submission.get('created_at') or '')
  later = [s for s in ((batch.data or {}).get('submissions') or {}).values() if isinstance(s, dict) and str(s.get('created_at') or '') > created_at]
  if later:
    return False
  error = error or "qa optimize ended without saying how: it was killed, or it lost QA-Board."
  from .notifications.batches import on_tuning_ended
  if str((batch.data or {}).get('optimization_started_at') or '') < created_at:
    # the batch's search, if any, is a previous one
    on_tuning_ended(session, batch, never_started=error)
    return False
  if not mark_ended(session, batch, status, error if status == 'failed' else None):
    return False
  session.commit()
  on_tuning_ended(session, batch)
  return True


def refresh_drivers(session, batch) -> None:
  """Reads whether the `qa optimize` the server itself ran for the batch still run: if they were killed, the search is over"""
  from .local_jobs import persist_final_status, refresh_status
  for id, submission in ((batch.data or {}).get('submissions') or {}).items():
    refreshed = refresh_status(submission, id)
    if isinstance(refreshed, dict) and refreshed.get('status') != submission.get('status'):
      persist_final_status(batch.id, {**refreshed, 'id': id})
  session.refresh(batch)


def end_silent(session, now: Optional[datetime.datetime] = None) -> int:
  """
  The searches nobody heard of for SILENT_AFTER, without any run pending: they're over. Called by the jobs worker. Those that
  report again are running again (merge_report). Returns how many.
  """
  from sqlalchemy import func, or_
  from .models import Batch, Output
  now = now or clock.utcnow()
  ended = 0
  searches = session.query(Batch).filter(
    Batch.data['optimization_status'].astext == RUNNING,
    or_(Batch.created_date > now - LOOKED_AT, Batch.data['optimization_reported_at'].astext > iso(now - LOOKED_AT)),
  ).all()
  for batch in searches:
    reported_at = batch.data.get('optimization_reported_at')
    if not reported_at or reported_at > iso(now - SILENT_AFTER):
      # (without: it was running before we kept it)
      if not reported_at:
        batch.data = {**batch.data, 'optimization_reported_at': iso(now)}
        session.commit()
      continue
    ids = [batch.id, *(b.id for _, b in iteration_batches(session, batch))]
    pending, finished_at = session.query(func.bool_or(Output.is_pending), func.max(Output.finished_at)).filter(Output.batch_id.in_(ids)).one()
    if pending or finished_at and finished_at > now - SILENT_AFTER:
      continue
    if mark_ended(session, batch, 'failed', f"qa optimize stopped reporting at {reported_at}: its machine was killed, or it lost QA-Board."):
      session.commit()
      ended += 1
      from .notifications.batches import on_tuning_ended
      on_tuning_ended(session, batch)
  return ended
