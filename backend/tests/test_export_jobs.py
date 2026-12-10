"""
Exports made later (backend/export_jobs.py): when a zip goes by link, what the record says, the email.
The job itself, the download and the retention run on PostgreSQL: integration_tests/test_exports.py
"""
import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest


@pytest.fixture
def export_jobs(monkeypatch):
  from backend import export_jobs
  settings = {'storage.export_link_from_mb': 200, 'storage.export_link_days': 7, 'storage.exports_root': '/exports', 'web.app_name': ''}
  monkeypatch.setattr(export_jobs, 'setting', lambda key: settings.get(key))
  # api/export_zip.py's Archive needs the app: its links, like it says them
  class Archive:
    @staticmethod
    def links(export):
      return {"download_url": f"/api/v1/exports/{export.public_id or export.id}/download"}
  monkeypatch.setattr(export_jobs, 'destination_class', lambda kind: {'archive': Archive}[kind])
  monkeypatch.setattr(export_jobs, 'settings', settings, raising=False)
  return export_jobs


def test_big_zips_go_by_link(export_jobs, monkeypatch):
  MB = 1024 * 1024
  assert export_jobs.archives_root() == Path('/exports/.archives')
  assert export_jobs.delivery(200 * MB) == 'download' and export_jobs.delivery(200 * MB + 1) == 'link'
  # 0: always by link
  export_jobs.settings['storage.export_link_from_mb'] = 0
  assert export_jobs.delivery(1) == 'link'
  # nowhere to keep them: downloaded, as before
  monkeypatch.setattr(export_jobs, 'archives_root', lambda: None)
  assert export_jobs.delivery(10 ** 12) == 'download'
  monkeypatch.setattr(export_jobs, 'email_to', lambda user_name: None)
  assert export_jobs.link_info('alice') == {"from": 0, "days": 7, "available": False, "email": None}


def test_without_an_exports_folder_archives_go_with_uploads(export_jobs, monkeypatch):
  from backend import uploads
  export_jobs.settings['storage.exports_root'] = None
  monkeypatch.setattr(uploads, 'upload_root', lambda: '/uploads')
  assert export_jobs.archives_root() == Path('/uploads/.archives')
  monkeypatch.setattr(uploads, 'upload_root', lambda: None)
  assert export_jobs.archives_root() is None


def archive(**fields):
  return SimpleNamespace(**{
    "id": 3, "public_id": 'abcdefghijklmnop', "destination": 'archive', "state": 'done', "message": None, "deleted_at": None,
    "expires_at": datetime.datetime(2027, 4, 20, 10, 0), "files": 8, "bytes": 3 * 1024 ** 2, "project_id": 'proj', "hexsha": 'a' * 40,
    "data": {"name": 'night', "filename": 'proj-aaaaaaaa-night.zip', "nb_files": 8, "nb_done": 8, "nb_failed": 0}, **fields,
  })


def test_what_the_record_says(export_jobs):
  assert export_jobs.serialize(SimpleNamespace(destination='folder', state=None)) == {"destination": 'folder', "state": 'done'}
  done = export_jobs.serialize(archive())
  assert done == {
    "destination": 'archive', "state": 'done', "message": None, "expires_at": '2027-04-20T10:00:00Z',
    "progress": {"files": 8, "done": 8, "failed": 0}, "filename": 'proj-aaaaaaaa-night.zip',
    "download_url": '/api/v1/exports/abcdefghijklmnop/download',
  }
  # no link before it's ready
  assert 'download_url' not in export_jobs.serialize(archive(state='running'))
  # a destination this server doesn't know anymore
  assert 'download_url' not in export_jobs.serialize(archive(destination='elsewhere'))


def test_the_email(export_jobs, monkeypatch):
  from backend import quotas, settings
  from backend.notifications.exports import render_export_email
  monkeypatch.setattr(quotas, 'public_url', lambda: 'https://qa.example.com')
  monkeypatch.setattr(settings, 'setting', lambda key: None)
  export = archive()
  subject, html, text = render_export_email(export, export_jobs.serialize(export), 'https://qa.example.com/storage/exports?export=abcdefghijklmnop')
  assert subject == "Your export 'night' is ready to download"
  assert 'https://qa.example.com/api/v1/exports/abcdefghijklmnop/download' in html and 'https://qa.example.com/api/v1/exports/abcdefghijklmnop/download' in text
  assert '8 files, 3.0 MB' in text and 'Tuesday April 20' in text
  failed = archive(state='failed', message='The disk is full.', expires_at=None)
  subject, html, text = render_export_email(failed, export_jobs.serialize(failed), 'https://qa.example.com/storage/exports?export=abcdefghijklmnop')
  assert subject == "Your export 'night' failed" and 'The disk is full.' in text and '/download' not in text


def test_the_email_of_an_export_to_the_projects_bucket(export_jobs, monkeypatch):
  from backend import quotas, settings
  from backend.notifications.exports import render_export_email
  monkeypatch.setattr(quotas, 'public_url', lambda: 'https://qa.example.com')
  monkeypatch.setattr(settings, 'setting', lambda key: None)
  url = 's3://team-results/qaboard/exports/alice/2027-04-01-night-0123abcd/'
  export = archive(destination='bucket', expires_at=None, data={"name": 'night', "nb_files": 8, "nb_done": 8, "nb_failed": 0})
  serialized = {**export_jobs.serialize(export), "bucket_url": url, "sync_command": f"aws s3 sync {url} 2027-04-01-night-0123abcd",
                "console_url": "https://s3.console.aws.amazon.com/s3/buckets/team-results?region=eu-west-1"}
  subject, html, text = render_export_email(export, serialized, 'https://qa.example.com/storage/exports?export=abcdefghijklmnop')
  assert subject == "Your export 'night' is in the project's bucket"
  assert f"8 files, 3.0 MB, in {url}" in text and f"aws s3 sync {url}" in text and f"aws s3 sync {url}" in html
  assert 'Download' not in html and '/download' not in text and 'https://s3.console.aws.amazon.com' in html


def test_the_email_of_an_export_to_a_team_machine(export_jobs, monkeypatch):
  from backend import quotas, settings
  from backend.notifications.exports import render_export_email
  monkeypatch.setattr(quotas, 'public_url', lambda: 'https://qa.example.com')
  monkeypatch.setattr(settings, 'setting', lambda key: None)
  location = 'lab-pc: results/alice/proj/2027-04-01-night-0123abcd'
  export = archive(destination='agent', expires_at=None, bytes=None,
                   data={"name": 'night', "nb_files": 8, "nb_done": 8, "nb_failed": 0, "location": location})
  serialized = {**export_jobs.serialize(export), "agent_path": '/data/results/alice/proj/2027-04-01-night-0123abcd'}
  assert serialized['location'] == location
  subject, html, text = render_export_email(export, serialized, 'https://qa.example.com/storage/exports?export=abcdefghijklmnop')
  assert subject == "Your export 'night' is ready"
  assert f"8 files in {location} (/data/results/alice/proj/2027-04-01-night-0123abcd)." in text
  assert 'Download' not in html and '/download' not in text and 'aws s3' not in text and 'Storage usage' in html
