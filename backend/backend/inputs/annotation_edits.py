"""
Editing many annotations at once (POST /annotations/edit), without the database: reading the request, and what each edit does. The SQL is in
backend/inputs/annotation_catalog.py. Design: docs/design/annotations.md, "Edits of many".

Each says which annotation it's about and the version that was read: it's like PATCH and DELETE /annotations/<id>, for many. So imports keep them, like all that
people change. One that someone else changed since it was read stays as it is, and the answer says so.
"""
from collections import Counter
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Tuple

from .annotation_imports import place
from .annotations import EDITED, AnnotationError, MAX_ANNOTATIONS, clean_ref, clean_version

# per request
MAX_EDITED = MAX_ANNOTATIONS
KEYS = ('annotation', 'version', *EDITED, 'deleted')


@dataclass
class Edit:
  ref: object  # the annotation's integer or public id
  version: int
  # some of EDITED: what isn't there stays as it is. None: it's deleted
  sent: Optional[dict]
  index: int


@dataclass
class Plan:
  # [(the annotation as it is, its new values)]
  update: List[Tuple[dict, dict]] = field(default_factory=list)
  delete: List[Tuple[dict, dict]] = field(default_factory=list)
  unchanged: int = 0
  # someone changed or deleted them since they were read
  kept: List[dict] = field(default_factory=list)
  # [{annotation, index, error}]
  refused: List[dict] = field(default_factory=list)

  def keep_changed(self, versions: Dict[int, int]):
    """`versions`: {id: version} of those to change, once they're locked. Someone could have changed some since they were planned"""
    for changes in (self.update, self.delete):
      self.kept.extend(annotation for annotation, _ in changes if versions.get(annotation['id']) != annotation['version'])
      changes[:] = [(annotation, values) for annotation, values in changes if versions.get(annotation['id']) == annotation['version']]


def clean_edits(body: dict) -> Tuple[List[Edit], List[dict]]:
  """(the edits, those refused). Raises AnnotationError when it isn't readable; one that's wrong is only refused"""
  items = body.get('edits')
  if not isinstance(items, list):
    raise AnnotationError("`edits` must be a list of {annotation, version, region, labels...}, or {annotation, version, deleted: true}", reason='invalid_edits')
  if len(items) > MAX_EDITED:
    raise AnnotationError(f"At most {MAX_EDITED:,} annotations per request: {len(items):,} were sent. Send several requests", status=413, reason='too_many')
  edits, refused = [], []
  for index, item in enumerate(items):
    try:
      edits.append(clean_edit(item, index))
    except AnnotationError as e:
      refused.append(refusal(item.get('annotation') if isinstance(item, dict) else None, index, e))
  return edits, refused


def clean_edit(item, index: int) -> Edit:
  if not isinstance(item, dict):
    raise AnnotationError(f"Edits are objects: {{{', '.join(KEYS)}}}")
  if unknown := [str(key) for key in item if key not in KEYS]:
    raise AnnotationError(f"Unknown keys: {', '.join(unknown[:5])}. Edits have {', '.join(KEYS)}")
  ref, version, deleted = clean_ref(item.get('annotation'), 'annotation'), clean_version(item.get('version')), item.get('deleted', False)
  sent = {key: item[key] for key in EDITED if key in item}
  if not isinstance(deleted, bool) or (deleted and sent):
    raise AnnotationError("`deleted` is true or false. With true, the edit has nothing else than its `annotation` and `version`")
  assert version is not None
  return Edit(ref, version, None if deleted else sent, index)


def refusal(ref, index: int, error: AnnotationError) -> dict:
  return {"annotation": ref, "index": index, "error": str(error)}


def plan_edits(edits: List[Edit], refused: List[dict], found: Dict[object, dict], edited_values: Callable[[dict, dict], dict]) -> Plan:
  """
  `found`: {ref: annotation} of those that who asks sees, each with EDITED, id, version, deleted_at, and `read`, what it said at the version of its edit (None: it never had
  it). `edited_values(annotation, sent)`: what changes of it, as for an edit of one annotation. It raises AnnotationError
  """
  plan, seen = Plan(refused=list(refused)), set()
  for edit in edits:
    annotation = found.get(edit.ref)
    try:
      if annotation is None:
        # the same whether it exists or not
        raise AnnotationError("This annotation doesn't exist")
      if annotation['id'] in seen:
        raise AnnotationError("This annotation is there twice")
      seen.add(annotation['id'])
      plan_edit(plan, edit, annotation, edited_values)
    except AnnotationError as e:
      plan.refused.append(refusal(edit.ref, edit.index, e))
  return plan


def plan_edit(plan: Plan, edit: Edit, annotation: dict, edited_values: Callable[[dict, dict], dict]):
  deleted, stale = annotation['deleted_at'] is not None, annotation['version'] != edit.version
  if edit.sent is None:
    if deleted:
      plan.unchanged += 1
    elif stale:
      plan.kept.append(annotation)
    else:
      plan.delete.append((annotation, {}))
    return
  was = annotation['read']
  values = None if was is None else edited_values({**annotation, **was}, only_moves(edit.sent, was))
  if values is not None and (not values or (not deleted and all(annotation[key] == value for key, value in values.items()))):
    plan.unchanged += 1
  elif values is None or stale or deleted:
    plan.kept.append(annotation)
  else:
    plan.update.append((annotation, values))


def only_moves(sent: dict, was: dict) -> dict:
  """Without the region when it's where it was: nothing to check. Nor the text of its lines when it's what they said: once they move, it's other lines'"""
  region, before = sent.get('region'), was['region']
  if not isinstance(region, dict) or before is None:
    return sent
  region = {key: value for key, value in region.items() if key != 'quote' or value != before.get('quote')}
  if 'quote' not in region and place({'region': region}) == place({'region': before}):
    return {key: value for key, value in sent.items() if key != 'region'}
  return {**sent, 'region': region}


def sets_changed(plan: Plan) -> Dict[int, Dict[str, int]]:
  """{set id: {updated, deleted, inputs}}: how many in each"""
  updated, deleted = (Counter(annotation['set_id'] for annotation, _ in changes) for changes in (plan.update, plan.delete))
  inputs = Counter(set_id for set_id, _ in {(annotation['set_id'], annotation['input_id']) for annotation, _ in (*plan.update, *plan.delete)})
  return {set_id: {"updated": updated[set_id], "deleted": deleted[set_id], "inputs": n} for set_id, n in inputs.items()}
