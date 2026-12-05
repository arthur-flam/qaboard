"""
Tests for backend/notifications/events.py: notifications of audit events (project.create, auth.first_login...)
by email, Telegram and webhooks, configured in the setting notifications.rules.
"""
from unittest.mock import MagicMock

import pytest

from backend import settings
from backend.notifications import events


def audit_event(action='project.create', **kwargs):
  return {
    "id": 1, "created_at": "2026-12-05T10:00:00Z", "actor_kind": 'user', "actor_user_id": 3, "actor_token_id": None,
    "actor_label": 'jdoe', "ip": None, "user_agent": None, "action": action, "target_type": 'project',
    "target_id": 'isp/denoiser', "target_label": 'isp/denoiser', "project_id": 'isp/denoiser', "changes": {}, "meta": {},
    **kwargs,
  }


def rule(**kwargs):
  return {"name": 'r', "events": ['project.create'], "channel": 'webhook', "url": 'https://hooks.example.com/x',
          "emails": [], "chat_ids": [], "bot_token": None, "bearer_token": None, "enabled": True, **kwargs}


def test_names_and_derived_events():
  assert events.names_of(audit_event()) == ['project.create']
  login = audit_event('auth.login', target_type='user', target_id='3', project_id=None)
  assert events.names_of(login) == ['auth.login']
  first = audit_event('auth.login', target_type='user', target_id='3', project_id=None, meta={"first_login": True})
  assert events.names_of(first) == ['auth.login', 'auth.first_login']
  assert 'auth.first_login' in events.event_names() and 'project.create' in events.event_names()
  assert events.label_of('auth.first_login') == "Signed in for the first time"
  assert events.label_of('project.create') == "Created a project"


def test_deliveries_match_patterns_once_per_rule():
  first = audit_event('auth.login', meta={"first_login": True})
  rules = [
    rule(name='first', events=['auth.first_login']),
    rule(name='all sign-ins', events=['auth.*']),
    rule(name='projects', events=['project.*']),
  ]
  sent = [(r['name'], name) for r, name, _ in events.deliveries([first, audit_event(), audit_event('auth.login')], rules)]
  assert sent == [
    ('first', 'auth.first_login'),
    # matched by both of its names: sent once, as the most specific
    ('all sign-ins', 'auth.first_login'),
    ('projects', 'project.create'),
    ('all sign-ins', 'auth.login'),
  ]


def test_check_rules():
  events.check_rules([rule(events=['auth.*', 'auth.first_login', 'project.create'])])
  with pytest.raises(ValueError, match="no event is called 'projet.create'"):
    events.check_rules([rule(events=['projet.create'])])


def test_the_setting_validates_rules():
  # the fields of other channels are emptied
  value = settings.validate('notifications.rules', [{"name": 'New projects', "events": 'project.create, auth.signup', "channel": 'email',
                                                     "emails": 'admins', "url": 'https://left.over', "chat_ids": ['1']}])
  assert value == [{"name": 'New projects', "events": ['project.create', 'auth.signup'], "channel": 'email', "emails": ['admins'],
                    "chat_ids": [], "bot_token": None, "url": None, "bearer_token": None, "enabled": True}]
  with pytest.raises(ValueError, match="no event is called"):
    settings.validate('notifications.rules', [{"name": 'x', "events": ['nope'], "channel": 'email', "emails": ['admins']}])
  with pytest.raises(ValueError, match="listed twice"):
    settings.validate('notifications.rules', [{"name": 'x', "events": ['auth.*'], "channel": 'email', "emails": ['admins']}] * 2)
  # what each channel needs
  with pytest.raises(ValueError, match="To is required"):
    settings.validate('notifications.rules', [{"name": 'x', "events": ['auth.*'], "channel": 'email'}])
  with pytest.raises(ValueError, match="Bot token is required"):
    settings.validate('notifications.rules', [{"name": 'x', "events": ['auth.*'], "channel": 'telegram', "chat_ids": ['-100']}])
  with pytest.raises(ValueError, match="URL is required"):
    settings.validate('notifications.rules', [{"name": 'x', "events": ['auth.*'], "channel": 'webhook'}])


def test_the_form_describes_events_and_channels():
  described = {f.name: settings.describe_field(f) for f in settings.DEFINITIONS['notifications.rules'].fields}
  options = described['events']['options']
  by_value = {o['value']: o for o in options}
  assert by_value['project.create'] == {"value": 'project.create', "label": "Created a project", "group": "Project settings"}
  assert by_value['auth.first_login']['group'] == "Sign-in"
  assert by_value['auth.*']['group'] == "Patterns"
  assert described['bot_token']['when'] == {"channel": ['telegram']}
  assert described['name'].get('when') is None


def test_environment_variable(monkeypatch):
  monkeypatch.setenv('QABOARD_NOTIFICATIONS', '[{"name": "signups", "events": ["auth.signup"], "channel": "webhook", "url": "https://hooks.example.com/a"}]')
  is_set, value = settings.from_env('notifications.rules')
  assert is_set and value[0]["url"] == 'https://hooks.example.com/a'
  monkeypatch.setenv('QABOARD_NOTIFICATIONS', '{"not": "a list"}')
  assert settings.from_env('notifications.rules') == (False, None)


def test_text(monkeypatch):
  monkeypatch.setattr(settings, 'app_name', lambda: 'QA-Board')
  text = events.text_of('project.create', audit_event())
  assert text.splitlines()[0] == "[QA-Board] Created a project: isp/denoiser"
  assert "By jdoe" in text and text.splitlines()[-1].endswith('/isp/denoiser')
  signup = audit_event('auth.signup', actor_label='alice', target_type='user', target_id='9', target_label='alice', project_id=None)
  text = events.text_of('auth.signup', signup)
  # who signed up is who acted: said once
  assert "By" not in text and text.splitlines()[-1].endswith('/admin/users/9')


@pytest.fixture
def post(monkeypatch):
  import requests
  post = MagicMock()
  monkeypatch.setattr(requests, 'post', post)
  monkeypatch.setattr(settings, 'app_name', lambda: 'QA-Board')
  return post


def test_webhook(post):
  post.return_value.raise_for_status.return_value = None
  events.send(rule(bearer_token='s3cret'), 'project.create', audit_event())
  (url,), kwargs = post.call_args
  assert url == 'https://hooks.example.com/x'
  assert kwargs['headers'] == {"Authorization": "Bearer s3cret"}
  assert kwargs['json']['event'] == 'project.create' and kwargs['json']['audit']['target_label'] == 'isp/denoiser'
  assert kwargs['json']['text'].startswith("[QA-Board] Created a project")
  # failures raise
  post.return_value.raise_for_status.side_effect = RuntimeError("500")
  with pytest.raises(RuntimeError):
    events.send(rule(), 'project.create', audit_event())


def test_telegram(post):
  post.return_value.ok = True
  events.send(rule(channel='telegram', chat_ids=['-1001', '42'], bot_token='123:abc'), 'project.create', audit_event())
  assert [c.args[0] for c in post.call_args_list] == ['https://api.telegram.org/bot123:abc/sendMessage'] * 2
  assert [c.kwargs['json']['chat_id'] for c in post.call_args_list] == ['-1001', '42']
  post.return_value.ok = False
  post.return_value.status_code, post.return_value.text = 400, '{"description": "chat not found"}'
  with pytest.raises(RuntimeError, match="chat not found") as error:
    events.send(rule(channel='telegram', chat_ids=['1'], bot_token='123:abc'), 'project.create', audit_event())
  assert '123:abc' not in str(error.value)


def test_email(monkeypatch):
  from backend.notifications import mail
  from backend.jobs import alerts
  sent = MagicMock()
  monkeypatch.setattr(mail, 'send_email', sent)
  configured = mail.email_settings({"QABOARD_SMTP_HOST": 'smtp', "QABOARD_EMAIL_DOMAIN": 'example.com'})
  monkeypatch.setattr(mail, 'email_settings', lambda: configured)
  monkeypatch.setattr(mail, 'recipient_for', lambda name, email, settings: f"{name}@example.com")
  monkeypatch.setattr(alerts, 'recipients', lambda: ['root@example.com', 'jdoe@example.com'])
  monkeypatch.setattr(settings, 'app_name', lambda: 'QA-Board')
  events.send(rule(channel='email', emails=['admins', 'jdoe', 'ops@example.com']), 'project.create', audit_event())
  (to, subject, html, text), kwargs = sent.call_args
  assert to == 'root@example.com, jdoe@example.com, ops@example.com'
  assert subject == "[QA-Board] Created a project: isp/denoiser"
  assert kwargs['headers']['X-QABoard-Notification'] == 'project.create'


def test_send_all_logs_failures_and_carries_on(monkeypatch, caplog):
  import backend
  monkeypatch.setattr(backend, 'db_session', MagicMock(), raising=False)
  calls = []
  def fail(rule, name, event):
    calls.append(rule['name'])
    if rule['name'] == 'broken':
      raise RuntimeError("down")
  monkeypatch.setattr(events, 'send', fail)
  monkeypatch.setattr(events, 'rules', lambda: [rule(name='broken'), rule(name='ok')])
  events.send_all([audit_event()])
  assert calls == ['broken', 'ok']
  assert "Notification 'broken' (webhook) of project.create failed" in caplog.text


def test_send_test(post, monkeypatch):
  post.return_value.raise_for_status.return_value = None
  monkeypatch.setattr(events, 'sample', lambda rule, actor: ('project.create', audit_event()))
  sent = events.send_test(rule(), 'admin')
  assert sent['event'] == 'project.create' and sent['text'].startswith("[QA-Board] Test: Created a project")
  assert post.call_args.kwargs['json']['test'] is True
