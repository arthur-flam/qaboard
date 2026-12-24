"""
What the commit page says of its results at a glance, by rules (qaboard/point_of_view/).

GET /api/v1/commit/<sha>/point-of-view?project=&batch=&reference=&reference_batch=
     {status, tone, failures, text, start: {run_id, name, what} | null, details: [text]}
- `failures`: of the runs that crashed, which are new. `text`: the rest. Each can be empty.
- `start`: the run to open first.

The parameters are those of GET /api/v1/commit/<sha>/compare. For who reads the project; computed for each request, from what
the server answers them.
"""
import re

from flask import jsonify, request

from backend import app, db_session
from qaboard import evidence
from qaboard.point_of_view.facts import facts_of
from qaboard.point_of_view.rules import view_of
from ..caller_api import CallerApi, in_thread
from .auth import require_project_access
from .compare import find_commit


@app.route("/api/v1/commit/<commit_id>/point-of-view", methods=['GET'])
def get_point_of_view(commit_id):
  project_id = request.args.get('project')
  if not project_id:
    return jsonify({"error": "Missing the ?project= parameter"}), 400
  if refused := require_project_access(None, project_id, 'project.read'):
    return refused
  if not re.fullmatch(r'[0-9a-fA-F]{4,64}', commit_id):
    return jsonify({"error": f"Not a commit sha: {commit_id}"}), 400
  commit = find_commit(project_id, commit_id)
  if commit is None:
    return jsonify({"error": f"No results for commit {commit_id} in project {project_id}"}), 404
  selection = evidence.Selection(project=project_id, commit=commit.hexsha, label=request.args.get('batch') or 'default',
                                 reference=request.args.get('reference') or None, reference_label=request.args.get('reference_batch') or None)
  api = CallerApi()
  # the facts are read by requests of their own: this one holds no connection meanwhile
  db_session.remove()
  try:
    facts = in_thread(lambda: facts_of(api, selection))
  except evidence.EvidenceError as e:
    return jsonify({"error": str(e), "reason": "no_comparison"}), 404
  view = view_of(facts)
  start = facts.run(view.start) if view.start else None
  return jsonify({
    'status': facts.status, 'tone': view.tone, 'failures': view.failures, 'text': view.text, 'details': view.details,
    'start': {'run_id': start.run_id, 'name': start.name, 'what': start.what} if start else None,
  })
