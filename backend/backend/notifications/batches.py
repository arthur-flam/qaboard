"""
Notify users when the batches they started end: requests, knowing when it's over, sending.

How we know a batch is over, cheaply even for batches with thousands of runs:
- `qa batch` tells QA-Board about all its runs (as pending) before it starts any of them.
- Runs remember the command that started them, in Output.data.root_command_id (nested `qa batch`
  commands, e.g. pipeline steps, pass on the first command's id: one email for the whole pipeline).
- When a run ends, we look for a notification waiting for its command (a lookup by a unique key, usually
  there is none). If there is one, we check whether the command has pending runs left, with an index of
  the pending runs only. When none are left, we claim the notification and send it, exactly once.
- Automated tunings (data.kind: TUNING) have no pending runs between two evaluations: `qa optimize` says when it
  ends, or we find out (backend/tuning_experiments.py), and on_tuning_ended sends their notification.
"""
import logging
import datetime
from backend import clock
from urllib.parse import urljoin

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from backend.config import qaboard_url
from qaboard.conventions import evaluation_label
from qaboard.key_metrics import with_key_metrics
from qaboard.matching import with_area
from qaboard.targets import describe
from backend.models import BatchNotification, Output, Batch
from backend.missed import definitions_of
from backend.project_settings import metrics_settings
from .mail import email_settings, recipient_for, send_email
from ..settings import app_name
from .batch_email import NO_AGENT, render_batch_email, summarize, summarize_tuning, tuning_params

logger = logging.getLogger(__name__)

# the data.kind of the notifications of automated tunings (`qa optimize`)
TUNING = 'tuning'


def of_runs():
  """The notifications sent when their command's runs end: not those of automated tunings"""
  return BatchNotification.data['kind'].astext.is_distinct_from(TUNING)


def shorten(value, max_length) -> str:
  """Keeps the end of paths, the most specific part"""
  value = str(value or '')
  return value if len(value) <= max_length else '…' + value[-(max_length - 1):]


def truncate(value, max_length) -> str:
  return value if len(value) <= max_length else value[:max_length - 1] + '…'


def request_batch_notification(session, command_id, ci_commit, batch, user_name, email=None, data=None):
  """
  Asks to email `user_name` when the runs of `qa batch` command `command_id` end.
  Returns (notification, None), or (None, why we can't).
  """
  settings = email_settings()
  if not settings.enabled:
    return None, "This QA-Board server can't send emails. Ask its administrators to set its SMTP server (Admin → Settings → Email)."
  recipient = recipient_for(user_name, email, settings)
  if not recipient:
    return None, f"QA-Board doesn't know the email address of {user_name}."
  existing = session.query(BatchNotification).filter(BatchNotification.command_id == command_id).one_or_none()
  if existing:
    return existing, None
  if (data or {}).get('kind') == TUNING and batch is not None:
    # a search that continues one that was killed: one email when it ends
    session.query(BatchNotification).filter(
      BatchNotification.batch_id == batch.id, BatchNotification.status == 'waiting', BatchNotification.data['kind'].astext == TUNING,
    ).update({'status': 'cancelled', 'error': "The tuning was started again."}, synchronize_session=False)
  notification = BatchNotification(
    command_id=command_id,
    channel='email',
    user_name=user_name,
    recipient=recipient,
    ci_commit_id=ci_commit.id,
    batch_id=batch.id if batch is not None else None,
    status='waiting',
    data=data or {},
  )
  session.add(notification)
  try:
    session.commit()
  except IntegrityError:
    # requested at the same time by another request for the same command
    session.rollback()
    return session.query(BatchNotification).filter(BatchNotification.command_id == command_id).one_or_none(), None
  return notification, None


def cancel_batch_notification(session, command_id, reason, only_of_runs=False):
  """`only_of_runs`: not if it's an automated tuning, that goes on when an evaluation's runs fail"""
  session.query(BatchNotification).filter(
    BatchNotification.command_id == command_id,
    BatchNotification.status == 'waiting',
    *([of_runs()] if only_of_runs else []),
  ).update({'status': 'cancelled', 'error': reason}, synchronize_session=False)
  session.commit()


# Uses idx_outputs_pending_root_command: it indexes only the pending runs
has_pending_runs = text("SELECT 1 FROM outputs WHERE is_pending AND (data->>'root_command_id') = :command_id LIMIT 1")


def on_run_ended(session, root_command_id):
  """Called when a run's ends. Sends the notification of the command that started it, if this was its last run."""
  if not root_command_id:
    return
  try:
    notification_id = (session
      .query(BatchNotification.id)
      .filter(BatchNotification.command_id == root_command_id, BatchNotification.status == 'waiting', of_runs())
      .scalar()
    )
    if notification_id is None:
      return
    if session.execute(has_pending_runs, {"command_id": root_command_id}).first():
      return
    # Runs that end at the same time all see that none are left: only one claims the notification
    claimed = (session
      .query(BatchNotification)
      .filter(BatchNotification.id == notification_id, BatchNotification.status == 'waiting')
      .update({'status': 'sending', 'finished_at': clock.utcnow()}, synchronize_session=False)
    )
    session.commit()
    if claimed:
      send_batch_notification(session, session.get(BatchNotification, notification_id))
  except Exception as e:
    # Notifications never get in the way of saving results
    logger.warning("Could not notify about the end of command %s: %s: %s", root_command_id, type(e).__name__, e)
    session.rollback()


def on_tuning_ended(session, batch, never_started=None, command_id=None):
  """
  The automated tuning of this batch ended, as its `optimization_status` says: sends the notifications that wait for it. None
  when it was interrupted: who stops a batch gets no email. `never_started`: why `qa optimize` ended before its search began.
  `command_id`: only that `qa optimize`'s.
  """
  try:
    waiting = [id for id, in session.query(BatchNotification.id).filter(
      BatchNotification.batch_id == batch.id, BatchNotification.status == 'waiting', BatchNotification.data['kind'].astext == TUNING,
      *([BatchNotification.command_id == command_id] if command_id else []))]
    interrupted = not never_started and (batch.data or {}).get('optimization_status') == 'interrupted'
    for notification_id in waiting:
      # only one process claims it, like in on_run_ended
      claimed = (session
        .query(BatchNotification)
        .filter(BatchNotification.id == notification_id, BatchNotification.status == 'waiting')
        .update({'status': 'cancelled', 'error': "The tuning was stopped."} if interrupted else {'status': 'sending', 'finished_at': clock.utcnow()},
                synchronize_session=False)
      )
      session.commit()
      if claimed and not interrupted:
        notification = session.get(BatchNotification, notification_id)
        if never_started:
          notification.data = {**(notification.data or {}), 'never_started': never_started}
        send_batch_notification(session, notification)
  except Exception as e:
    logger.warning("Could not notify about the end of the tuning %s: %s: %s", batch, type(e).__name__, e)
    session.rollback()


def notify_failure(session, command_id, ci_commit, batch, user_name, failure, data=None):
  """
  `qa batch` command `command_id` can't go on (e.g. out of disk space, qaboard/disk_full.py): we email now, rather
  than when its runs end. With the notification it asked for (the web app asks for the batches it starts), else a new
  one for `user_name`. Never twice: not if the email of the batch's end left already.
  Returns (notification, None), or (None, why we can't).
  """
  notification, error = request_batch_notification(session, command_id, ci_commit, batch, user_name, data=data)
  if error:
    return None, error
  claimed = (session
    .query(BatchNotification)
    .filter(BatchNotification.id == notification.id, BatchNotification.status == 'waiting')
    .update({'status': 'sending', 'finished_at': clock.utcnow()}, synchronize_session=False)
  )
  session.commit()
  if not claimed:
    return notification, None
  notification = session.get(BatchNotification, notification.id)
  notification.data = {**(notification.data or {}), 'failure': failure}
  send_batch_notification(session, notification)
  return notification, None


def notify_expired(session, request_id: str):
  """
  No agent took the batch in time (agents.expire_stale): who started it gets an email, once, unless they said they
  don't want any. Returns like notify_failure.
  """
  from backend.models import BatchRequest, CiCommit, User
  request = session.get(BatchRequest, request_id)
  if request is None or (request.request or {}).get('notify') is False:
    return None, "Nobody asked for an email."
  user = session.get(User, request.requested_by_id) if request.requested_by_id else None
  if user is None or user.status != 'active':
    return None, "Who started the batch doesn't have an account anymore."
  ci_commit = session.query(CiCommit).filter(CiCommit.project_id == request.project_id, CiCommit.hexsha == request.hexsha).first()
  if ci_commit is None:
    return None, "The commit was deleted."
  return notify_failure(session, request.id, ci_commit, session.get(Batch, request.batch_id), user.user_name, {"reason": NO_AGENT, "error": request.message}, data={
    "source": "webapp",
    "label": request.request.get('batch_label'),
    "selected_group": " ".join(request.request.get('batches') or []) or None,
    "platform": request.request.get('platform'),
    # the notification is created when the batch expires, not when it's started
    "started_at": request.created_at.isoformat(),
  })


# Sending an email takes seconds: a notification `sending` for longer lost the process that claimed it
SENDING_TIMEOUT = datetime.timedelta(hours=1)


def fail_stale_sending(session, now=None) -> int:
  """
  Called by the jobs worker: the notifications whose process died while sending them (e.g. a deploy) are failed
  rather than `sending` forever. Not sent again: the email may have left. Returns how many.
  """
  now = now or clock.utcnow()
  failed = (session
    .query(BatchNotification)
    .filter(BatchNotification.status == 'sending', BatchNotification.finished_at < now - SENDING_TIMEOUT)
    .update({'status': 'failed', 'error': "The server stopped while sending it."}, synchronize_session=False)
  )
  session.commit()
  return failed


def command_runs(session, notification):
  """The runs of the notification's command, in all the batches of its commit"""
  rows = (session
    .query(Output, Batch.label)
    .join(Batch, Output.batch_id == Batch.id)
    .filter(Batch.ci_commit_id == notification.ci_commit_id)
    .filter(Output.deleted.isnot(True))
    .filter(text("(outputs.data->>'root_command_id') = :command_id"))
    .params(command_id=notification.command_id)
    .all()
  )
  return described(rows, definitions_of(notification.batch, notification.ci_commit))


def tuning_summary(session, batch, ci_commit, metrics_config):
  """What the email says of an automated tuning: its evaluations, and the runs of the best one"""
  outputs = session.query(Output).filter(Output.batch_id == batch.id, Output.deleted.isnot(True)).all()
  evaluations = [{
    'iteration': (o.metrics or {}).get('iteration'), 'objective': (o.metrics or {}).get('objective'),
    'params': tuning_params(o.extra_parameters), 'is_failed': bool(o.is_failed), 'tuning': (o.data or {}).get('tuning'),
  } for o in outputs if o.output_type == 'optim_iteration']
  best = evaluation_label(batch.label, (batch.data or {}).get('best_iter') or 0)
  runs = [(o, batch.label) for o in outputs if (o.data or {}).get('optimization_best') == best]
  return summarize_tuning(evaluations, described(runs, definitions_of(batch, ci_commit)), batch.data or {}, metrics_config)


def described(rows, definitions):
  """[(run, its batch's label)] as summarize reads them"""
  return [{
    # what links to the run (filter=id:...): its public id, else its integer id (backend/public_ids.py)
    'id': output.public_id or output.id,
    'input': with_area(shorten(output.test_input.path if output.test_input else None, 72), {'extra_parameters': output.extra_parameters, 'data': output.data}),
    'platform': output.platform,
    'batch': label,
    'params': tuning_params(output.extra_parameters),
    'is_failed': bool(output.is_failed),
    # why it misses its targets, None if it doesn't (backend/missed.py). Failed runs are only failed
    'missed': describe(output.missed, definitions) if output.missed and not output.is_failed else None,
    'metrics': output.metrics if isinstance(output.metrics, dict) else {},
  } for output, label in rows]


def docs_url(page):
  from ..settings import setting
  docs_root = setting('web.docs_root') or '/'
  return urljoin(urljoin(qaboard_url.rstrip('/') + '/', docs_root.lstrip('/') if not docs_root.startswith('http') else docs_root), page)


def format_time(date):
  """In the email.timezone setting (e.g. Asia/Jerusalem, QABOARD_EMAIL_TIMEZONE), else UTC"""
  import pytz
  from ..settings import setting
  name = setting('email.timezone') or 'UTC'
  try:
    timezone = pytz.timezone(name)
  except pytz.UnknownTimeZoneError:
    timezone = pytz.utc
  local = pytz.utc.localize(date).astimezone(timezone)
  return local.strftime('%a %d %b, %H:%M ') + (local.tzname() or name)


def send_batch_notification(session, notification):
  """Sends the email of a notification that is `sending`, and records the outcome."""
  try:
    ci_commit = notification.ci_commit
    project = ci_commit.project
    batch = notification.batch
    data = notification.data or {}
    label = batch.label if batch is not None else data.get('label', 'default')
    metrics_config = ((batch.data or {}).get('qatools_metrics') if batch is not None else None) \
                     or (ci_commit.data or {}).get('qatools_metrics') \
                     or (project.data or {}).get('qatools_metrics')
    # with the metrics declared in code, like the web app
    metrics_config = with_key_metrics({**(metrics_config if isinstance(metrics_config, dict) else {}), 'available_metrics': definitions_of(batch, ci_commit)},
                                      metrics_settings(session, ci_commit.project_id))
    if data.get('kind') == TUNING and batch is not None:
      if never_started := data.get('never_started'):
        # (what the batch says is about a previous search)
        summary = summarize_tuning([], [], {'optimization_status': 'failed', 'optimization_error': never_started})
      else:
        summary = tuning_summary(session, batch, ci_commit, metrics_config)
    else:
      summary = summarize(command_runs(session, notification), metrics_config)
    tuning = summary.get('tuning')
    finished_at = notification.finished_at or clock.utcnow()
    started_at = datetime.datetime.fromisoformat(data['started_at']) if data.get('started_at') else notification.created_date
    message = (ci_commit.message or '').strip().splitlines() if ci_commit.message != '<NA>' else []
    subject, html, text_content = render_batch_email(summary, {
      'qaboard_url': qaboard_url,
      'project_id': ci_commit.project_id,
      'project_name': ci_commit.project_id,
      'hexsha': ci_commit.hexsha,
      'branch': (ci_commit.branch or '').replace('origin/', '') or None,
      'commit_message': truncate(message[0], 72) if message else None,
      'label': label,
      'selected_group': data.get('selected_group'),
      'platform': data.get('platform'),
      'source': data.get('source'),
      'user_name': notification.user_name,
      'duration_s': (finished_at - started_at).total_seconds(),
      'started_at': format_time(started_at),
      'docs_url': docs_url('docs/user-guide/running-from-the-webapp#emails-when-batches-end'),
      'app_name': app_name(),
      # `qa batch` ran out of disk space (notify_failure), or no agent took the batch (notify_expired)
      'failure': data.get('failure'),
    })
    send_email(notification.recipient, subject, html, text_content, headers={
      'X-QABoard-Project': ci_commit.project_id,
      'X-QABoard-Batch': label,
      'X-QABoard-Status': (data['failure'].get('reason') or 'disk_full') if data.get('failure') else
                         ('failed' if tuning['status'] == 'failed' else 'succeeded') if tuning else 'failed' if summary['failed'] else 'succeeded',
    })
    notification.status = 'sent'
    notification.sent_at = clock.utcnow()
    notification.data = {**data, 'runs': summary['total'], 'failed': summary['failed'], 'missed': summary['missed']}
    logger.info("Emailed %s: %s", notification.recipient, subject)
  except Exception as e:
    logger.warning("Could not send %s: %s: %s", notification, type(e).__name__, e)
    session.rollback()
    notification.status = 'failed'
    notification.error = f"{type(e).__name__}: {e}"
  session.add(notification)
  session.commit()
