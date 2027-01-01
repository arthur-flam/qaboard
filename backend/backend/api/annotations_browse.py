"""
What the Annotations page shows (webapp/src/inputs/annotationsPage/): the annotations that a project sees, filtered, by pages, and how many there are of each kind.
The SQL is in backend/inputs/annotation_browse.py, the contract in docs/design/data-pages.md.

GET /api/v1/annotations?project=&<filters>&sort=recent|oldest|largest|smallest|label|input&group_by=label|set|input&limit=60&offset=0&total=0
GET /api/v1/annotations/summary?project=&<filters>&labels_q=&labels_sort=rare&coverage=all
<filters>: sets=<names or ids>&label=&label=&type=&by=<user names or ids>&week=<a day of it>&q=&folder=&collection=<name, name@version or id>&disagree=1&annotation=<id>

Who sees what: as POST /annotations/find (backend/api/input_annotations.py). Archived sets only when `sets` names them.
"""
import time
from typing import Dict, List, Optional, Tuple

from flask import request, jsonify

from backend.database import db_session, end_transaction
from backend.flask_app import app
from .. import storage
from ..access.policy import prefixes
from ..inputs import annotation_browse as browse, annotation_catalog, catalog, files as input_files
from ..inputs.annotation_browse import AnnotationFilters, NOBODY, SORTS, GROUPS, clean_choice, clean_types, clean_week
from ..inputs.annotations import AnnotationError, MAX_LABELS_ASKED, MAX_SETS_ASKED, clean_ref, serialize_annotation
from ..inputs.asked import asked_page, asked_list, refuse_unknown
from ..inputs.collections import CollectionError, clean_project, flag, is_visible_from, is_visible_to, iso, lookup_projects, normalize_folder, parse_ref, refuse_unreadable, search_tokens, serialize_brief, user_of
from ..models import Annotation, Collection, User
from ..public_ids import MISSING, id_of, ids_of
from ..server_timing import timed
from .auth import require_project_access
from .input_annotations import Viewer, set_asked
from .inputs import error_response, own_folders, probe_image_size, readable_scope, record_image_size

DEFAULT_PAGE = 60
MAX_PAGE = 200
MAX_PEOPLE_ASKED = 200
# reading files' headers for a page, at most (seconds)
MAX_PROBING = 0.5


FILTERS = ('sets', 'label', 'type', 'by', 'week', 'q', 'folder', 'collection', 'disagree', 'annotation')


def chosen_sets(project_id: str, scope: List[str], viewer: Viewer) -> Tuple[Dict[int, dict], Optional[List[int]]]:
  """({id: set} those looked at, the ids of those that `sets` names or None): the sets listed in the project, and those named, also archived"""
  refs = asked_list(request.args.getlist('sets'), 'sets', MAX_SETS_ASKED)
  sets = {row['id']: row for row in annotation_catalog.sets_of(prefixes(project_id), scope, viewer.user_id)}
  if not refs:
    return sets, None
  chosen = []
  for ref in refs:
    if (annotation_set := set_asked(ref, project_id, viewer, sets)) is None:
      raise AnnotationError(f"No set {ref} in {project_id}: it was deleted, or you don't see it.", reason='annotation_set_not_found', status=404)
    sets.setdefault(annotation_set['id'], annotation_set)
    chosen.append(annotation_set['id'])
  return sets, list(dict.fromkeys(chosen))


def people_asked() -> Optional[List[Optional[int]]]:
  asked = asked_list(request.args.getlist('by'), 'by', MAX_PEOPLE_ASKED)
  if not asked:
    return None
  refs = [ref for ref in asked if ref != NOBODY]
  # like sets, names come first: some are numbers
  named = dict(User.query.with_entities(User.user_name, User.id).filter(User.user_name.in_(refs)).all())
  with_id = ids_of(User, [ref for ref in refs if ref not in named])
  # someone we don't know made none
  return [*named.values(), *(MISSING if user_id is None else user_id for user_id in with_id.values()), *([None] if NOBODY in asked else [])]


def collection_version(project_id: str, viewer: Viewer) -> Optional[int]:
  """The id of the version that ?collection= names, by default the latest: night/hard, night/hard@2, or the same with the collection's id. Names come first, some look like an id"""
  if not (text := request.args.get('collection')):
    return None
  ref = parse_ref(text)
  row = catalog.find_collection(lookup_projects(project_id, ref), ref.name, user_id=viewer.user_id)
  if row is None and ref.project is None and (collection_id := id_of(Collection, ref.name)):
    row = catalog.collection_by_id(collection_id)
  if row is None or not is_visible_to(row, viewer.user_id) or not is_visible_from(row['project_id'], project_id):
    raise CollectionError(f"No collection {text} in {project_id}: it was deleted, or you don't see it.", status=404, reason='collection_not_found')
  number = ref.version or row['latest_version']
  version = catalog.version_of(row['id'], number)
  if version is None and ref.version:
    raise CollectionError(f"{row['name']} has no version {number}: its latest is {row['latest_version']}.", status=404, reason='version_not_found')
  return version['id'] if version else MISSING


def filters_asked(project_id: str, scope: List[str], viewer: Viewer) -> Tuple[AnnotationFilters, Dict[int, dict]]:
  labels = list(dict.fromkeys(request.args.getlist('label')))
  if len(labels) > MAX_LABELS_ASKED:
    raise AnnotationError(f"`label` is at most {MAX_LABELS_ASKED} labels", status=413, reason='too_many')
  sets, chosen = chosen_sets(project_id, scope, viewer)
  annotation = request.args.get('annotation')
  return AnnotationFilters(
    set_ids=list(sets), chosen=chosen, labels=labels, types=clean_types(asked_list(request.args.getlist('type'), 'type', 100)), by=people_asked(), week=clean_week(request.args.get('week')),
    tokens=search_tokens(request.args.get('q')), folder=normalize_folder(request.args.get('folder')), collection_version=collection_version(project_id, viewer),
    annotation=(id_of(Annotation, clean_ref(annotation, 'annotation')) or MISSING) if annotation else None,
    disagree=flag(request.args.get('disagree'), False),
  ), sets


def annotations_asked(*others: str):
  """(project, scope, viewer, filters, {id: set}, None) or (..., an error response). `others`: the endpoint's own parameters"""
  refuse_unknown(request.args, ('project', *FILTERS, *others))
  project_id = clean_project(request.args.get('project'))
  refuse_unreadable(request.args)
  if forbidden := require_project_access(None, project_id, 'project.read'):
    return project_id, [], None, None, {}, forbidden
  viewer, scope = Viewer(), readable_scope(project_id)
  filters, sets = filters_asked(project_id, scope, viewer)
  return project_id, scope, viewer, filters, sets, None


def with_image_sizes(rows: List[dict]) -> List[dict]:
  """
  The page's rows, with the size of the images nobody looked at yet, from their header: without it a region can't be cut out of its image. It's recorded:
  the next pages have it
  """
  def has_no_size(row: dict) -> bool:
    region = row['region'] or {}
    return row['ti_image_width'] is None and region.get('image_width') is None and any(key in region for key in ('x', 'points'))
  files = {row['input_id']: {"database": row['ti_database'], "path": row['ti_path']} for row in rows if has_no_size(row)}
  if not files:
    return rows
  # a storage that hangs would hold the locks of what was read
  end_transaction(db_session)
  started, sizes = time.monotonic(), {}
  for input_id, file in files.items():
    if time.monotonic() - started > MAX_PROBING:
      break
    sizes[input_id] = probe_image_size(file)
  for input_id, size in sizes.items():
    record_image_size(input_id, size)
  for row in rows:
    if size := sizes.get(row['input_id']):
      row['ti_image_width'], row['ti_image_height'] = size
  return rows


@app.route("/api/v1/annotations", methods=['GET'])
@app.route("/api/v1/annotations/", methods=['GET'])
def browse_annotations():
  """
  {annotations: [Annotation, with its `input`, and with `group_by` its `group_count`], sets: [the Sets of the page], total, limit, offset}. `group_by`: those with the same first label,
  set or input follow each other, the most used labels first. `total=0`: don't count them, for the pages after the first: it's null
  """
  try:
    project_id, scope, viewer, filters, sets, refused = annotations_asked('sort', 'group_by', 'limit', 'offset', 'total')
    if refused:
      return refused
    limit, offset = asked_page(request.args, DEFAULT_PAGE, MAX_PAGE)
    sort, group = clean_choice(request.args.get('sort'), 'sort', SORTS) or 'recent', clean_choice(request.args.get('group_by'), 'group_by', GROUPS)
    with_total = flag(request.args.get('total'), True)
  except CollectionError as e:
    return error_response(e)
  with timed('page'):
    page = browse.page_of_annotations(filters, scope, prefixes(project_id), viewer.user_id, sort, group, limit, offset, with_total)
  editable = {set_id: viewer.can_edit(row) for set_id, row in sets.items()}
  return jsonify({
    "annotations": [{
      **serialize_annotation(row, editable[row['set_id']]),
      "input": serialize_brief({"id": row['input_id'], "public_id": row['input_public_id'], **{key[3:]: value for key, value in row.items() if key.startswith('ti_')}}, project_id),
      **({"group_count": row['group_count']} if group else {}),
    } for row in with_image_sizes(page['annotations'])],
    "sets": [viewer.set(sets[set_id], project_id) for set_id in dict.fromkeys(row['set_id'] for row in page['annotations'])],
    "total": page['total'], "limit": limit, "offset": offset,
  })


@app.route("/api/v1/annotations/summary", methods=['GET'])
@app.route("/api/v1/annotations/summary/", methods=['GET'])
def summarize_annotations():
  """
  What there is of the annotations that match, and of each filter's choices: each list ignores its own filter. `coverage`: how many inputs are `annotated` `of` those that
  these sets are about, {annotated, of, all_inputs, kinds}, like in a collection's summary
  """
  try:
    project_id, scope, viewer, filters, sets, refused = annotations_asked('labels_q', 'labels_sort', 'coverage')
    if refused:
      return refused
    label_query = (request.args.get('labels_q') or '').strip()[:100]
    rare_first = clean_choice(request.args.get('labels_sort'), 'labels_sort', ('used', 'rare')) == 'rare'
    every_kind = clean_choice(request.args.get('coverage'), 'coverage', ('all',)) == 'all'
  except CollectionError as e:
    return error_response(e)
  # as the Inputs page lists them, or the collection's: the inputs not annotated are a link to it
  version = filters.collection_version
  inputs = catalog.InputFilters(folder=filters.folder, missing='show', live=False) if version is not None else catalog.InputFilters(
    folder=filters.folder, reach='hide' if storage.shared_paths() else 'show', readable=input_files.readable_folders(), unreachable=input_files.unreachable_folders(), own=own_folders(),
  )
  only_sets = not filters.conditions().keys() - {'set'} and not filters.tokens and filters.annotation is None
  def count() -> dict:
    with timed('summary'):
      found = browse.summary(filters, scope, prefixes(project_id), viewer.user_id, label_query=label_query, rare_first=rare_first)
    with timed('coverage'):
      # a set of texts doesn't want photos: only the kinds of files it has. What's in a collection, people chose
      by_kind = filters.chosen is not None and version is None and not every_kind
      covered = browse.coverage(scope, inputs, filters.chosen if filters.chosen is not None else filters.set_ids, version, by_kind=by_kind)
      # annotations are also on inputs that those pages don't list: people see why the numbers differ
      unlisted = max(0, found['inputs'] - covered['annotated']) if only_sets else 0
      missing = min(unlisted, browse.missing_files(filters, scope, prefixes(project_id), viewer.user_id)) if unlisted else 0
    return {**found, "coverage": covered, "unlisted": {"count": unlisted, "missing_files": missing}}
  found = browse.kept_when_slow(count, scope, filters, inputs.key(), viewer.user_id, prefixes(project_id), label_query, rare_first, every_kind)
  # those filtered by also when nothing in them matches: people see what they chose
  by_set = {**{set_id: {"count": 0, "inputs": 0} for set_id in filters.chosen or []},
            **{s['id']: {"count": s['count'], "inputs": s['inputs']} for s in sorted(found['sets'], key=lambda s: -s['count'])}}
  users = browse.users_by_ids([person['user_id'] for person in found['people'] if person['user_id'] is not None])
  return jsonify({
    **found, "last_at": iso(found['last_at']),
    "sets": [{**viewer.set(sets[set_id], project_id), **counts} for set_id, counts in by_set.items()],
    "people": [{"user": user_of(users[p['user_id']]) if p['user_id'] in users else None, "count": p['count']} for p in found['people']],
  })
