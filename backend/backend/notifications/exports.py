"""
The email who asked for an export made later gets when it's ready, or failed (backend/export_jobs.py notify):
templates/export_ready.html and .txt.
"""
from pathlib import Path

from jinja2 import Environment, FileSystemLoader, select_autoescape


_environment = Environment(
  loader=FileSystemLoader(Path(__file__).parent / 'templates'),
  autoescape=select_autoescape(['html']),
  trim_blocks=True,
  lstrip_blocks=True,
)


def human_size(size) -> str:
  size = float(size or 0)
  for unit in ('B', 'KB', 'MB', 'GB', 'TB'):
    if size < 1024 or unit == 'TB':
      return f"{size:.0f} {unit}" if unit == 'B' else f"{size:.1f} {unit}"
    size /= 1024
  return f"{size:.1f} TB"


def plural(n, word):
  return f"{n} {word}{'' if n == 1 else 's'}"


def export_email_content(export, serialized: dict, page_url: str) -> dict:
  """What the email says: `serialized` is export_jobs.serialize's answer, `page_url` the export in Storage usage"""
  from ..quotas import public_url
  from ..settings import setting, DEFAULT_APP_NAME
  app_name = (setting('web.app_name') or '').strip() or DEFAULT_APP_NAME
  data = export.data or {}
  name = data.get('name')
  ready = export.state == 'done'
  what = f"Your export {name!r}" if name else "Your export"
  # exports that aren't downloaded say where they are: a folder in the project's bucket (api/export_bucket.py: people
  # get it with their tools), on a team's machine, "<agent>: <root>/<folder>" (backend/export_agents.py)
  bucket_url = serialized.get('bucket_url')
  location = bucket_url or (serialized.get('location') if not serialized.get('download_url') else None)
  if ready and bucket_url:
    subject = f"{what} is in the project's bucket"
    summary = f"{plural(export.files or 0, 'file')}, {human_size(export.bytes)}, in {bucket_url}"
  elif ready and location:
    subject = f"{what} is ready"
    where = f" ({serialized['agent_path']})" if serialized.get('agent_path') else ''
    summary = f"{plural(export.files or 0, 'file')} in {location}{where}."
  elif ready:
    subject = f"{what} is ready to download"
    summary = f"{plural(export.files or 0, 'file')}, {human_size(export.bytes)}, in {serialized.get('filename') or 'a zip'}."
  else:
    subject = f"{what} failed"
    summary = "QA-Board couldn't make it."
  commit_url = f"{public_url()}/{export.project_id}/commit/{export.hexsha}" if export.project_id and export.hexsha else None
  return {
    "subject": subject,
    "headline": subject,
    "summary": summary,
    "message": export.message,
    "ready": ready,
    "location": location,
    "filename": serialized.get('filename') or 'the zip',
    "download_url": f"{public_url()}{serialized['download_url']}" if serialized.get('download_url') else page_url,
    "bucket_url": bucket_url,
    "sync_command": serialized.get('sync_command'),
    "console_url": serialized.get('console_url'),
    "page_url": page_url,
    "expires": f"{export.expires_at:%A %B %-d, %H:%M} UTC" if export.expires_at else None,
    "project": export.project_id or '',
    "commit_url": commit_url,
    "app_name": app_name,
  }


def render_export_email(export, serialized: dict, page_url: str):
  """(subject, html, text)"""
  context = export_email_content(export, serialized, page_url)
  html = _environment.get_template('export_ready.html').render(**context)
  text = _environment.get_template('export_ready.txt').render(**context)
  return context['subject'], html, text
