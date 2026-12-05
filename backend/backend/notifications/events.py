"""
Telling admins when things happen on the server: a project is created, someone signs up or signs in for the first
time... by email, Telegram or a webhook. Configured in Admin → Settings → Notifications (`notifications.rules`).

The events are the audit log's (backend/audit_actions.py), and a few named after them (DERIVED, e.g. a first sign-in):
a new audit action can be notified with no change here. Rules pick events with patterns: `project.create`, `auth.*`.

Sent once the transaction that recorded the event commits (audit.on_commit), in a thread: never in the way of the
request, never for changes that were rolled back. No delivery state, no retries: a channel that fails raises, and
the failure is logged (one rule failing doesn't stop the others).
"""
import fnmatch
import logging
import threading
from html import escape
from typing import Iterable, List, Optional

logger = logging.getLogger(__name__)

CHANNELS = ('email', 'telegram', 'webhook')
TIMEOUT = 10

# Events that are audit events with something more, e.g. auth.login with meta.first_login: {name: (label, test)}
DERIVED = {
  'auth.first_login': ("Signed in for the first time", lambda e: e["action"] == 'auth.login' and bool((e.get("meta") or {}).get("first_login"))),
}


def event_names() -> List[str]:
  """Every event a rule can pick"""
  from ..audit_actions import ACTIONS
  return sorted([*ACTIONS, *DERIVED])


def label_of(name: str) -> str:
  from ..audit_actions import ACTIONS
  if name in DERIVED:
    return DERIVED[name][0]
  action = ACTIONS.get(name)
  return action.label if action else name


def names_of(event: dict) -> List[str]:
  """The names of an audit event (serialized, audit.serialize): its action, and the derived events it is"""
  return [event["action"], *(name for name, (_, test) in DERIVED.items() if test(event))]


def matches(patterns: Iterable[str], name: str) -> bool:
  return any(fnmatch.fnmatchcase(name, p) for p in patterns)


def check_rules(rules: list):
  """Definition.check of notifications.rules: raises ValueError with a sentence for people"""
  known = event_names()
  for rule in rules:
    name = rule.get('name')
    for pattern in rule.get('events') or []:
      if not any(fnmatch.fnmatchcase(n, pattern) for n in known):
        raise ValueError(f"({name}): no event is called {pattern!r}, e.g. project.create, auth.signup, auth.first_login, auth.*")
    channel = rule.get('channel')
    if channel == 'email' and not rule.get('to'):
      raise ValueError(f"({name}): emails need recipients in To: user names, emails, or admins")
    if channel == 'telegram' and (not rule.get('to') or not rule.get('token')):
      raise ValueError(f"({name}): Telegram needs the chat ids in To, and the bot's token")
    if channel == 'webhook' and not rule.get('url'):
      raise ValueError(f"({name}): webhooks need a URL")


def rules() -> List[dict]:
  from ..settings import setting
  return [r for r in setting('notifications.rules') or [] if r.get('enabled', True)]


# Rendering

def link_of(event: dict) -> Optional[str]:
  from ..config import qaboard_url
  from urllib.parse import quote
  base = qaboard_url.rstrip('/')
  if event.get("target_type") == 'user' and event.get("target_id"):
    return f"{base}/admin/users/{event['target_id']}"
  if event.get("project_id"):
    return f"{base}/{quote(event['project_id'], safe='/')}"
  return None


def text_of(name: str, event: dict) -> str:
  """One or a few lines, for chats and email subjects (the first line)"""
  from ..settings import app_name
  target = f": {event['target_label']}" if event.get("target_label") else ''
  lines = [f"[{app_name()}] {label_of(name)}{target}"]
  actor = event.get("actor_label")
  if actor and actor != event.get("target_label"):
    lines.append(f"By {actor}")
  if event.get("project_id") and event["project_id"] != event.get("target_label"):
    lines.append(f"Project: {event['project_id']}")
  link = link_of(event)
  if link:
    lines.append(link)
  return '\n'.join(lines)


# Channels: each raises when it fails

def send_email(rule: dict, name: str, event: dict, text: str):
  from .mail import send_email as send, email_settings, recipient_for, is_email
  settings = email_settings()
  to = []
  for who in rule.get('to') or []:
    if who == 'admins':
      from ..jobs.alerts import recipients as admins
      to += admins()
    else:
      to.append(who if is_email(who) else recipient_for(who, None, settings))
  to = [t for t in dict.fromkeys(to) if t]
  if not to:
    raise RuntimeError(f"Notification {rule.get('name')!r}: no email address for {rule.get('to')}")
  html = '<p>' + escape(text).replace('\n', '<br>') + '</p>'
  send(', '.join(to), text.splitlines()[0], html, text, settings=settings,
       headers={'X-QABoard-Notification': name, 'X-QABoard-Project': event.get("project_id")})


def send_telegram(rule: dict, name: str, event: dict, text: str):
  import requests
  for chat_id in rule.get('to') or []:
    response = requests.post(f"https://api.telegram.org/bot{rule['token']}/sendMessage", timeout=TIMEOUT,
                             json={"chat_id": chat_id, "text": text, "disable_web_page_preview": True})
    if not response.ok:
      # the URL has the token: say what Telegram answered, not the request
      raise RuntimeError(f"Telegram refused the message to {chat_id}: {response.status_code} {response.text[:300]}")


def send_webhook(rule: dict, name: str, event: dict, text: str):
  """POSTs {"text", "event", "label", "audit": the audit event}: `text` is what Slack, Mattermost or Teams' incoming webhooks show"""
  import requests
  headers = {"Authorization": f"Bearer {rule['token']}"} if rule.get('token') else {}
  response = requests.post(rule['url'], timeout=TIMEOUT, headers=headers,
                           json={"text": text, "event": name, "label": label_of(name), "audit": event})
  response.raise_for_status()


SENDERS = {'email': send_email, 'telegram': send_telegram, 'webhook': send_webhook}


def send(rule: dict, name: str, event: dict):
  """Sends one event with one rule. Raises when it fails."""
  SENDERS[rule['channel']](rule, name, event, text_of(name, event))


def deliveries(events: List[dict], all_rules: List[dict]):
  """(rule, name, event) to send: an event matched by several of its names (auth.login, auth.first_login) is sent once per rule"""
  for event in events:
    for rule in all_rules:
      name = next((n for n in reversed(names_of(event)) if matches(rule.get('events') or [], n)), None)
      if name is not None:
        yield rule, name, event


def send_all(events: List[dict]):
  from backend import db_session
  try:
    for rule, name, event in deliveries(events, rules()):
      try:
        send(rule, name, event)
      except Exception:
        logger.exception("Notification %r (%s) of %s failed", rule.get('name'), rule.get('channel'), name,
                         extra={"notification": rule.get('name'), "event": name})
  finally:
    # this thread's session (scoped per greenlet/thread), used to read the settings
    db_session.remove()


def dispatch(events: List[dict]):
  """Called after commits (audit.on_commit) with the audit events created by the transaction"""
  if not events:
    return
  # Not a daemon: scripts (qaboard-admin) wait for their notifications before they exit. Requests are bounded by TIMEOUT.
  threading.Thread(target=send_all, args=(events,), name='notifications').start()
