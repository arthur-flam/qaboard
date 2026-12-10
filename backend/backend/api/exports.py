"""
Exports made later (backend/export_jobs.py): asked for here, made by the `export` job, followed by the web app's
dialog, listed in Storage usage → Exports (api/storage.py) with the others.

- POST /api/v1/exports/<destination>/preview: what the export would be, like the preview of a zip, with what its
  destination says (export_jobs.DESTINATIONS): an archive's `delivery`: "link", the project's bucket's `bucket_folder`
  (api/export_bucket.py), an agent's folder (`agent`: backend/export_agents.py).
- POST /api/v1/exports/<destination>: checks the export like its preview (access, the plan, the names, the limit,
  what the destination refuses), then creates its row and its job (or leaves it for its agent to claim). 201 with
  the export (serialize). The body is the same as a zip's, with the destination's options, e.g. `agent`: {name, root}.
- GET /api/v1/exports/<id>: an export, its state and progress, for who asked and admins (others: 404).
- GET /api/v1/exports/<id>/download: an archive, once ready, to who asked and admins. Signed in: that's what lets the
  link go by email. Browsers that aren't signed in sign in first, and come back.
"""
import os
import logging
from functools import wraps
from pathlib import Path
from urllib.parse import quote

from flask import request, jsonify, g, send_file, redirect

from qaboard.conventions import Reason
from qaboard.export_names import ExportNameError
from backend import app, db_session
from ..audit import audit
from ..models import Export
from ..public_ids import resolves, MISSING
from .auth import login_required, hidden_refusal
from .export_files import ExportError, read_request, plan_request, check_names, describe

logger = logging.getLogger(__name__)


NOT_FOUND = ({"error": "This export doesn't exist, or isn't yours.", "reason": "not_found"}, 404)


@app.route("/api/v1/exports/<kind>/preview", methods=['POST'])
@app.route("/api/v1/exports/<kind>", methods=['POST'])
@login_required
def export_later(kind):
  """The preview of an export made later, or the export: its row and its job. `kind`: one of export_jobs.DESTINATIONS"""
  from .. import export_jobs
  if kind not in export_jobs.DESTINATIONS:
    return jsonify({"error": f"Exports go to: {', '.join(export_jobs.DESTINATIONS)}, not {kind!r}.", "reason": "not_found"}), 404
  dry_run = request.path.rstrip('/').endswith('/preview')
  cls = export_jobs.destination_class(kind)
  body = request.get_json(silent=True) or {}
  try:
    req, refused = read_request(body, kind)
    if refused:
      return refused
    destination = cls.of_request(req, body)
    plan = plan_request(req)
    result = {**describe(plan, req.items, destination), "type": "copy", "windows": req.windows,
              "link": export_jobs.link_info(g.user.get('user_name'))}
    if dry_run:
      return jsonify(result)
    if why := destination.refusal():
      return jsonify({"error": why[0], "reason": why[1]}), 400
    if result["limit"]["error"]:
      raise ExportError(result["limit"]["error"], 413)
    check_names(plan)
  except ExportNameError as e:
    return jsonify({"error": str(e)}), 400
  except ExportError as e:
    return jsonify({"error": str(e)}), e.status
  export = export_jobs.start(req, body, destination, g.actor.user)
  audit('storage.start_export', 'export', export.public_id or export.id, (export.data or {}).get('name') or Path(export.path).name, project_id=req.project_id,
        meta={"destination": kind, "nb_files": result["nb_files"], "nb_runs": result["nb_runs"], "bytes": result["limit"]["bytes"], "job_id": export.job_id})
  db_session.commit()
  logger.info("Export made later", extra={"project": req.project_id, "destination": kind, "nb_files": result["nb_files"], "zip_bytes": result["limit"]["bytes"]})
  return jsonify({**serialized(export), "preview": result}), 201


def is_theirs(export) -> bool:
  actor = g.get('actor')
  return bool(actor is not None and actor.is_admin) or export.created_by == g.user.get('user_name')


def found(export_id):
  """(the export, None), or (None, the 404): only who asked and admins see an export, in a project they can read"""
  export = None if export_id is MISSING else db_session.get(Export, export_id)
  if export is None or export.deleted_at is not None or not is_theirs(export):
    return None, (jsonify(NOT_FOUND[0]), NOT_FOUND[1])
  if export.project_id and (refused := hidden_refusal(export.project_id, (jsonify(NOT_FOUND[0]), NOT_FOUND[1]))):
    return None, refused
  return export, None


def serialized(export) -> dict:
  from ..exports import serialize
  return serialize(export)


@app.route("/api/v1/exports/<ref:export_id>", methods=['GET'])
@login_required
@resolves(Export, 'export_id')
def get_export(export_id):
  export, refused = found(export_id)
  if refused:
    return refused
  return jsonify(serialized(export))


def signs_in_browsers(view):
  """Links people open from an email: a browser that isn't signed in signs in first (the web app's /login), then comes back"""
  @wraps(view)
  def wrapper(*args, **kwargs):
    actor = g.get('actor')
    if (actor is None or actor.user is None) and 'text/html' in request.headers.get('Accept', ''):
      return redirect(f"/login?next={quote(request.full_path.rstrip('?'), safe='')}")
    return view(*args, **kwargs)
  return wrapper


@app.route("/api/v1/exports/<ref:export_id>/download", methods=['GET'])
@signs_in_browsers
@login_required
@resolves(Export, 'export_id')
def download_export(export_id):
  """An archive, once ready: a zip QA-Board wrote, in its archives' folder (Export.path)"""
  from .. import export_jobs
  from ..storage import check_inside, UnsafePathError
  export, refused = found(export_id)
  if refused:
    return refused
  if export.destination != 'archive':
    return jsonify({"error": "This export isn't a zip to download: see where it went in Storage usage → Exports.", "reason": Reason.EXPORT_NOT_READY}), 409
  if export.state != 'done':
    message = {"failed": f"This export failed: {export.message or 'see Storage usage → Exports'}"}.get(export.state, "This export isn't ready yet: you'll get a link when it is.")
    return jsonify({"error": message, "reason": Reason.EXPORT_NOT_READY}), 409
  root = export_jobs.archives_root()
  path = Path(export.path)
  try:
    # only what QA-Board wrote there, also if admins moved the exports folder since
    if root is None:
      raise UnsafePathError("no archives' folder")
    check_inside(path, root)
  except UnsafePathError:
    return jsonify({"error": "This export's zip isn't where QA-Board keeps them anymore: ask your QA-Board admins.", "reason": "not_found"}), 404
  if not os.path.isfile(path):
    return jsonify({"error": "This export's zip is gone: export again.", "reason": "not_found"}), 404
  return send_file(path, mimetype='application/zip', as_attachment=True, download_name=(export.data or {}).get('filename') or path.name,
                   conditional=True, max_age=0)
