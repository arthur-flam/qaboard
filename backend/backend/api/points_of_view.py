"""
What the commit page says of its results at a glance (backend/points_of_view.py).

GET  /api/v1/commit/<sha>/point-of-view?project=&batch=&reference=&reference_batch=   what to think of them, now:
     {tone, text, start: [{run_id, name, what}], findings: [{text, runs}], source: rules|model, model, asking, can_ask, closer}
POST the same, with {"kind": "glance"|"closer"}   asks the server's model for the sentence, or for a deeper analysis,
     in the background: then GET again. Answers like GET.

For who reads the project; asking takes an account. The parameters are those of GET /api/v1/commit/<sha>/compare.
"""
import re

from flask import jsonify, request

from backend import app, db_session
from qaboard.evidence import EvidenceError
from .. import points_of_view
from ..audit import audit
from .auth import login_required, reads_only, require_project_access
from .compare import find_commit


def asked(project_id: str, commit_id: str):
  """(api, user id, selection, facts, commit's row id, None), or the refusal last. The route checked the project"""
  nothing = (None,) * 5
  if not re.fullmatch(r'[0-9a-fA-F]{4,64}', commit_id):
    return *nothing, (jsonify({"error": f"Not a commit sha: {commit_id}"}), 400)
  commit = find_commit(project_id, commit_id)
  if commit is None:
    return *nothing, (jsonify({"error": f"No results for commit {commit_id} in project {project_id}"}), 404)
  row_id, sha = commit.id, commit.hexsha
  api, user_id = points_of_view.caller()
  selection = points_of_view.selection_of(project_id, sha, request.args.get('batch') or 'default', request.args.get('reference'), request.args.get('reference_batch'))
  # the facts are read by requests of their own: this one holds no connection meanwhile
  db_session.remove()
  try:
    return api, user_id, selection, points_of_view.read_facts(api, selection), row_id, None
  except EvidenceError as e:
    return *nothing, (jsonify({"error": str(e), "reason": "no_comparison"}), 404)


@app.route("/api/v1/commit/<commit_id>/point-of-view", methods=['GET'])
def get_point_of_view(commit_id):
  project_id = request.args.get('project')
  if not project_id:
    return jsonify({"error": "Missing the ?project= parameter"}), 400
  if refused := require_project_access(None, project_id, 'project.read'):
    return refused
  api, user_id, selection, facts, _, refused = asked(project_id, commit_id)
  if refused:
    return refused
  return jsonify(points_of_view.describe(api, selection.project, facts, user_id is not None))


@app.route("/api/v1/commit/<commit_id>/point-of-view", methods=['POST'])
@login_required
@reads_only
def ask_point_of_view(commit_id):
  kind = (request.get_json(silent=True) or {}).get('kind', 'glance')
  if kind not in ('glance', 'closer'):
    return jsonify({"error": "`kind` is glance or closer"}), 400
  project_id = request.args.get('project')
  if not project_id:
    return jsonify({"error": "Missing the ?project= parameter"}), 400
  if refused := require_project_access(None, project_id, 'project.read'):
    return refused
  api, user_id, selection, facts, ci_commit_id, refused = asked(project_id, commit_id)
  if refused:
    return refused
  row = points_of_view.stored(kind, selection.project, facts)
  if points_of_view.may_ask(kind, selection.project, facts, row):
    if kind == 'closer':
      if points_of_view.asked_today(user_id) >= points_of_view.MAX_CLOSER_PER_DAY:
        return jsonify({"error": f"You asked for {points_of_view.MAX_CLOSER_PER_DAY} deeper analyses in a day: that's the most.", "reason": "too_many"}), 429
      # results leave the server because someone asked
      audit('point_of_view.look_closer', 'commit', facts.commit, facts.commit[:8], project_id=selection.project,
            meta={"batch": selection.label, "reference": facts.reference, "model": points_of_view.models(selection.project)[kind]})
    points_of_view.start(kind, api, selection, facts, ci_commit_id, user_id)
  return jsonify(points_of_view.describe(api, selection.project, facts, True))
