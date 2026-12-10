"""
Exports that `qa agent run --export-to NAME=FOLDER` writes on this machine: people choose "A folder on <agent>'s
machine" in the web app's export dialog, the agent claims the export like a batch (backend/export_agents.py).

The server says what to write: the export's files (the plan), each fetched with the claim's token (it only reaches
this export's files, as who asked), and the report's files. Here we decide where: always inside the folder named
NAME, never outside it, in a new folder (`<user>/<project>/<export>`). Files are written as `.part` then renamed.
What failed is said to the server, which writes it in 0.export-errors.txt like for its own exports.
"""
from __future__ import annotations

import errno
import logging
import os
import shutil
import time
from pathlib import Path, PurePosixPath
from typing import Any, Callable

import click

logger = logging.getLogger(__name__)

# when the first files all fail, the others would too: we stop
GIVE_UP_AFTER = 50
# how often we tell the server how far we are (and learn whether to stop), in seconds
REPORT_EVERY = 10
# the server's names for what went wrong with a file it serves (backend/api/export_agents.py, error_of)
STATUS_CODES = {403: 'refused_file', 404: 'gone'}


class ExportRefused(Exception):
  """The agent doesn't write this export: said to who asked"""


class Stopped(Exception):
  """The export was deleted or failed on the server meanwhile (it knows), or the agent is stopping (it doesn't)"""
  def __init__(self, message: str, by_agent: bool = False):
    super().__init__(message)
    self.by_agent = by_agent


def parse_export_roots(values: tuple[str, ...] | list[str]) -> dict[str, Path]:
  """--export-to NAME=FOLDER options: {name: the existing folder}"""
  import re
  roots: dict[str, Path] = {}
  for value in values:
    name, sep, folder = value.partition('=')
    name = name.strip()
    if not sep or not folder.strip():
      raise click.BadParameter(f"{value!r}: NAME=FOLDER, e.g. results=/data/qaboard-exports", param_hint='--export-to')
    if not re.match(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$', name):
      raise click.BadParameter(f"{name!r}: names are letters, digits, '.', '_' and '-' (64 at most)", param_hint='--export-to')
    if name in roots:
      raise click.BadParameter(f"{name!r} is given twice", param_hint='--export-to')
    path = Path(folder.strip()).expanduser()
    if not path.is_dir():
      raise click.BadParameter(f"{folder!r} isn't a folder here", param_hint='--export-to')
    roots[name] = path.resolve()
  return roots


def inside(root: Path, relative: str) -> Path:
  """root/relative, for names from the server: relative, without '..', and still in root once links are resolved"""
  if not isinstance(relative, str) or not relative or '\\' in relative or '\0' in relative:
    raise ExportRefused(f"{relative!r} isn't a name this agent writes.")
  parts = PurePosixPath(relative).parts
  if PurePosixPath(relative).is_absolute() or any(part in ('', '.', '..') for part in parts) or (os.name == 'nt' and ':' in relative):
    raise ExportRefused(f"{relative!r} isn't a name this agent writes.")
  path = root.joinpath(*parts)
  if not path.resolve().is_relative_to(root.resolve()):
    raise ExportRefused(f"{relative!r} would be outside {root}.")
  return path


def error_code(e: Exception) -> tuple[str, str]:
  """(step, code) of a file that failed, in the server's terms (backend/export_problems.py)"""
  from .http_client import ResultsError
  if isinstance(e, ResultsError):
    from .conventions import Reason
    if e.reason == Reason.BUCKET_REFUSED:
      return 'download', 'Unreachable' if e.status is None else f"HTTP{e.status}"
    code = e.body.get('code') if isinstance(e.body, dict) else None
    if e.status == 422:
      return 'crop', str(code or 'ValueError')
    if e.status in STATUS_CODES:
      return 'copy', STATUS_CODES[e.status]
    return 'download', str(code or ('Unreachable' if e.status is None else f"HTTP{e.status}"))
  code = errno.errorcode.get(e.errno) if isinstance(e, OSError) and e.errno is not None else None
  if code:
    return 'copy', code
  return 'copy', type(e).__name__


class Writer:
  """One export: its plan, its files, what we tell the server"""
  def __init__(self, request: dict[str, Any], settings, api, should_stop: Callable[[], bool]):
    self.request, self.settings, self.api, self.should_stop = request, settings, api, should_stop
    self.id, self.token = request['id'], str(request.get('token') or '')
    self.done = self.failed = self.bytes = 0
    self.created: Path | None = None
    self.last_report = time.monotonic()

  def _server(self, path: str, **kwargs):
    from . import http_client
    return http_client.request(self.settings.server, f"agents/exports/{self.id}/{path}", token=self.token, keep_cookies=False,
                               retries=http_client.RETRY_DELAYS, **kwargs)

  def folder(self) -> Path:
    """The export's new folder, inside the root it was asked for"""
    root = self.settings.export_roots.get(self.request.get('root'))
    if root is None:
      raise ExportRefused(f"This agent doesn't export to {self.request.get('root')!r}: its folders are {', '.join(self.settings.export_roots) or 'none'} (--export-to).")
    folder = inside(root, str(self.request.get('folder') or ''))
    if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
      raise ExportRefused(f"{folder} already exists: exports go to new folders.")
    return folder

  def fetch(self, f: dict[str, Any], to: Path) -> str | None:
    """Writes one planned file at `to`. Returns its crop's box, for crops"""
    from . import http_client
    params = {"item": f['item'], "file": f['file'], **({"region": f['region']} if f.get('region') is not None else {})}
    part = to.with_name(to.name + '.part')
    to.parent.mkdir(parents=True, exist_ok=True)
    with self._server('file', params=params, stream=True, timeout=http_client.FILE_TIMEOUT) as r:
      box = r.headers.get('X-QABoard-Crop')
      if r.headers.get('X-QABoard-Bucket'):
        # a file runs keep in their project's bucket: we get it from there, with the URL the server signed for it
        url = r.json().get('url')
        if not isinstance(url, str):
          raise http_client.ResultsError("The server didn't sign the file's URL.", status=502)
        http_client.download_from_storage(url, part, retries=http_client.RETRY_DELAYS)
      else:
        with open(part, 'wb') as out:
          for chunk in r.iter_content(http_client.CHUNK):
            out.write(chunk)
    os.replace(part, to)
    self.bytes += to.stat().st_size
    return box

  def report(self, status: str, **more: Any) -> dict[str, Any]:
    answer = self.api.report(self.request, status, done=self.done, failed=self.failed, **more)
    if status == 'running' and answer.get('stop'):
      raise Stopped(f"the export is {answer.get('state')} on QA-Board")
    return answer

  def progress(self) -> None:
    if self.should_stop():
      raise Stopped("the agent is stopping", by_agent=True)
    if time.monotonic() - self.last_report >= REPORT_EVERY:
      self.last_report = time.monotonic()
      try:
        self.report('running')
      except Stopped:
        raise
      except Exception as e:  # the server is away: we go on, and say how it went at the end
        logger.warning("could not report on the export %s: %s", self.id, e)

  def write(self) -> str:
    folder = self.folder()
    plan = self._server('plan', method='POST').json()
    files = plan.get('files') or []
    click.echo(f"{self.request.get('project')}: exports {len(files)} files to {folder} (for {self.request.get('requested_by')})")
    folder.mkdir(parents=True, exist_ok=True)
    self.created = folder
    failures: list[dict[str, Any]] = []
    crops: dict[str, str] = {}
    for f in files:
      self.progress()
      try:
        box = self.fetch(f, inside(folder, f['to']))
        if box:
          crops[f['to']] = box
        self.done += 1
      except (ExportRefused, KeyError) as e:
        self.failed += 1
        failures.append({"to": str(f.get('to')), "file": str(f.get('file')), "step": 'copy', "code": 'UnsafePathError', "error": str(e)})
      except Exception as e:
        step, code = error_code(e)
        self.failed += 1
        failures.append({"to": f['to'], "file": f['file'], "step": step, "code": code, "error": str(e)[:500]})
      if self.failed >= GIVE_UP_AFTER and not self.done:
        raise ExportRefused(f"The first {self.failed} files failed: {failures[0]['error']}")
    report = self._server('report-files', method='POST', json={"digest": plan.get('digest'), "failed": failures, "crops": crops}).json()
    written = 0
    for name, text in (report.get('files') or {}).items():
      path = inside(folder, name)
      path.write_text(str(text), encoding='utf-8')
      self.bytes += path.stat().st_size
      written += 1
    self.report('done', files=self.done + written, bytes=self.bytes, path=str(folder))
    return 'done'

  def remove(self) -> None:
    if self.created is not None:
      shutil.rmtree(self.created, ignore_errors=True)


def handle_export(request: dict[str, Any], settings, api, should_stop: Callable[[], bool] = lambda: False) -> str:
  """Writes one export the agent claimed, and reports how it went. Returns its final status. Never raises."""
  writer = Writer(request, settings, api, should_stop)
  try:
    return writer.write()
  except Stopped as e:
    writer.remove()
    click.echo(f"Export {request.get('id')}: stopped ({e}).")
    if e.by_agent:
      _quietly(writer, 'failed', message="The agent was stopped while it wrote the export: export again.")
    return 'stopped'
  except ExportRefused as e:
    writer.remove()
    _quietly(writer, 'failed', message=str(e))
    return 'failed'
  except Exception as e:
    logger.exception("export %s failed", request.get('id'))
    writer.remove()
    _quietly(writer, 'failed', message=f"The agent couldn't write the export: {e}"[:2000])
    return 'failed'


def _quietly(writer: Writer, status: str, **more: Any) -> None:
  try:
    writer.report(status, **more)
  except Exception as e:
    logger.warning("could not report that the export %s %s: %s", writer.id, status, e)
