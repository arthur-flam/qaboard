"""
Saving the annotations of many inputs at once (POST /annotations/import), without the
database: reading the request, and planning what changes. The SQL is in backend/inputs/annotation_catalog.py. Design: docs/design/annotations.md, "Imports".

For each input, the request has one of:
- `annotations`, all that a source says of it, e.g. a file of labels: what's new is added, what changed is updated, what the source doesn't
  have anymore is deleted. An import only touches what imports made, and only as they left it (`imported_version` is still the
  annotation's version): what people drew, changed or deleted since stays as it is.
  Neither does it delete what one that it refuses may be: a mistake in the source never costs what it said before.
- `edits`, annotations read in QA-Board (`annotation`: which, `version`: as it was read), changed or not, maybe with new ones. Compared with what they said when they were
  read, a change is an edit like a person's: later imports keep it. It's for those of the set: those of others are copied in it, like a source's.
  Another name than `annotations`, and not a flag: servers from before it refuse the request, rather than delete what they don't find in it.

Which annotation is which: tools give new ids at each export (CVAT's COCO files number the boxes from 1, one more in the first image shifts all the
next ones). So what an annotation says comes before its id: `pair`.
"""
import hashlib
import json
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Mapping, Optional, Set, Tuple

from qaboard.regions import PLACE

from .annotations import EDITED, AnnotationError, MAX_ANNOTATIONS, clean_method, clean_ref, clean_region, clean_said, clean_version, require_said

# per request. One input's annotations are always in one request: as many as an input can have
MAX_IMPORTED = MAX_ANNOTATIONS
MAX_IMPORTED_INPUTS = 5_000
MAX_EXTERNAL_ID = 200
# the ids we give to those that came without
AUTO = 'auto:'
# the keys of an annotation: a source's, and one that was read
SENT = {'id', *EDITED}
READ = {'annotation', 'version', *EDITED}


def clean_external_id(value) -> Optional[str]:
  """What the source calls an annotation: text, or a whole number (COCO's ids)"""
  if value is None:
    return None
  if isinstance(value, bool) or not isinstance(value, (str, int)):
    raise AnnotationError("`id` is text or a whole number: what your file or tool calls the annotation", reason='invalid_id')
  text = str(value).strip()
  if not text or len(text) > MAX_EXTERNAL_ID or not text.isprintable():
    raise AnnotationError(f"`id` has 1 to {MAX_EXTERNAL_ID} characters: what your file or tool calls the annotation", reason='invalid_id')
  return text


def where(region: dict) -> dict:
  """The region without its input's size, that the server can learn later, nor the text of lines: they're the same lines. The first boxes don't say that they're boxes"""
  return {'type': 'bbox', **{key: value for key, value in region.items() if key in ('type', *PLACE)}} if region else {}


# written as they are: most of what annotations say. An import reads each value of thousands of them, several times
PLAIN = frozenset({int, str, bool, type(None)})


def canonical(value):
  """The same number is written the same way (3.0 and 3, not True and 1)"""
  if isinstance(value, dict):
    return {key: item if type(item) in PLAIN else canonical(item) for key, item in value.items()}
  if isinstance(value, list):
    return [item if type(item) in PLAIN else canonical(item) for item in value]
  return int(value) if isinstance(value, float) and value.is_integer() else value


# json.dumps(value, sort_keys=True), which makes an encoder at each call
encode = json.JSONEncoder(sort_keys=True).encode


def as_text(value) -> str:
  return encode(canonical(value))


def place(values: dict) -> Optional[str]:
  """None for an annotation about the whole input: several can be, and it's no place that tells one from another"""
  return None if values['region'] is None else as_text(where(values['region']))


def content(values: dict) -> str:
  """All that an annotation says. The order of its labels doesn't mean anything"""
  return as_text([where(values['region'] or {}), sorted(values.get('labels') or []), values.get('description') or '', values.get('color'), values.get('attributes') or None])


def id_from_what_it_says(values: dict, given: Dict[str, int]) -> str:
  """
  The id of an annotation the source gave none: from its region and labels, so that importing the same file twice changes nothing. Without a region nor
  labels, from its description. `given`: how many had it already, identical ones are numbered
  """
  said = [where(values['region'] or {}), sorted(values['labels'])]
  digest = hashlib.sha256(as_text(said if values['region'] or values['labels'] else [*said, values['description']]).encode()).hexdigest()[:16]
  given[digest] = n = given.get(digest, 0) + 1
  return f"{AUTO}{digest}{f'-{n}' if n > 1 else ''}"


@dataclass
class Read:
  """One that was read in QA-Board, and given back"""
  ref: object  # its integer or public id
  version: int
  index: int
  values: dict


@dataclass
class Asked:
  """What's asked of an input"""
  input_ref: object
  # {external id: {region, labels, description, color, attributes}}
  annotations: Dict[str, dict] = field(default_factory=dict)
  # where they are in the request
  indexes: Dict[str, int] = field(default_factory=dict)
  # those that were read, by their place in the request
  read: Dict[int, Read] = field(default_factory=dict)
  # those that aren't valid, [{input, id, index, error}]: they're not saved, and what QA-Board has of them stays
  refused: List[dict] = field(default_factory=list)
  refused_ids: Set[str] = field(default_factory=set)
  # one of them has no id: it could be any of those QA-Board has
  refused_without_id: bool = False
  refused_refs: Set[object] = field(default_factory=set)
  # whether what imports made and that isn't there anymore is deleted
  complete: bool = True

  def refuse(self, external_id: Optional[str], index: int, error: str):
    said = None if external_id is None or external_id.startswith(AUTO) else external_id
    if said is None:
      self.refused_without_id = True
    else:
      self.refused_ids.add(said)
    self.refused.append({"input": self.input_ref, "id": said, "index": index, "error": error})

  def refuse_annotation(self, external_id: str, error: str):
    del self.annotations[external_id]
    self.refuse(external_id, self.indexes[external_id], error)

  def refuse_ref(self, ref, index: int, error: str):
    self.refused_refs.add(ref)
    self.refused.append({"input": self.input_ref, "id": None, "annotation": ref, "index": index, "error": error})

  def refuse_read(self, read: Read, error: str):
    del self.read[read.index]
    self.refuse_ref(read.ref, read.index, error)


def clean_import(body: dict) -> Tuple[List[Asked], str]:
  """([what's asked of each input], the method). Raises AnnotationError when it isn't readable; one annotation that's wrong is only refused"""
  items = body.get('inputs')
  if not isinstance(items, list) or not all(isinstance(item, dict) and ('annotations' in item) != ('edits' in item) and isinstance(item.get('annotations', item.get('edits')), list) for item in items):
    raise AnnotationError("`inputs` must be a list of {input, annotations: [...]}, with all the annotations of each input, or of {input, edits: [...]}, with some that were read in QA-Board", reason='invalid_inputs')
  total = sum(len(item.get('annotations', item.get('edits'))) for item in items)
  if total > MAX_IMPORTED or len(items) > MAX_IMPORTED_INPUTS:
    raise AnnotationError(f"At most {MAX_IMPORTED:,} annotations of {MAX_IMPORTED_INPUTS:,} inputs per request: {total:,} of {len(items):,} were sent. Import the inputs in several requests", status=413, reason='too_many')
  asked: Dict[object, Asked] = {}
  for item in items:
    ref = clean_ref(item.get('input'), 'input')
    if ref in asked:
      raise AnnotationError(f"The input {ref} is there twice: send all its annotations together", reason='invalid_inputs')
    asked[ref] = clean_annotations(ref, item.get('annotations', item.get('edits')), edits='edits' in item)
    if 'edits' in item:
      asked[ref].complete = item.get('complete', False)
    if not isinstance(asked[ref].complete, bool) or ('complete' in item and 'edits' not in item):
      raise AnnotationError(f"`complete` of the input {ref} is true or false, next to `edits`: whether those that aren't there are deleted", reason='invalid_inputs')
  return list(asked.values()), clean_method(body.get('method') or 'import')


def clean_annotations(ref, items: list, edits: bool = False) -> Asked:
  of_input = Asked(ref)
  without_id = []
  for index, item in enumerate(items):
    external_id = read_ref = version = None
    is_read = edits and isinstance(item, dict) and 'annotation' in item
    try:
      if not isinstance(item, dict):
        raise AnnotationError("Annotations are objects: {id, region, labels, description, color, attributes}")
      if is_read:
        read_ref = clean_ref(item['annotation'], 'annotation')
        version = clean_version(item.get('version'))
      else:
        external_id = clean_external_id(item.get('id'))
      keys = READ if is_read else SENT
      if unknown := [str(key) for key in item if key not in keys]:
        raise AnnotationError(f"Unknown keys: {', '.join(unknown[:5])}. Annotations have {', '.join(sorted(keys))}")
      values = {'labels': [], 'description': '', 'color': None, 'attributes': None, **clean_said(item)}
      if 'region' not in item:
        raise AnnotationError("`region` is required: null (None in Python) for an annotation about the whole input")
      values['region'] = None if item['region'] is None else clean_region(item['region'])
      require_said(values['region'], values)
    except AnnotationError as e:
      if read_ref is None:
        of_input.refuse(external_id, index, str(e))
      else:
        of_input.refuse_ref(read_ref, index, str(e))
      continue
    if read_ref is not None and version is not None:
      of_input.read[index] = Read(read_ref, version, index, values)
    elif external_id is None:
      without_id.append((index, values))
    elif external_id in of_input.annotations:
      raise AnnotationError(f"The input {ref} has two annotations with the id {external_id}: ids must be unique for an input", reason='duplicate_id')
    else:
      of_input.annotations[external_id], of_input.indexes[external_id] = values, index
  given: Dict[str, int] = {}
  for index, values in without_id:
    external_id = id_from_what_it_says(values, given)
    of_input.annotations[external_id], of_input.indexes[external_id] = values, index
  return of_input


@dataclass
class Plan:
  add: List[dict] = field(default_factory=list)       # {input_id, external_id, **EDITED}
  # (the annotation as it is, its new values)
  update: List[Tuple[dict, dict]] = field(default_factory=list)
  # the same, of those given back changed: like a person's edits
  edit: List[Tuple[dict, dict]] = field(default_factory=list)
  restore: List[Tuple[dict, dict]] = field(default_factory=list)
  delete: List[dict] = field(default_factory=list)
  # people changed them to what the source says now: the next imports follow the source again
  follow: List[dict] = field(default_factory=list)
  unchanged: int = 0
  # people changed or deleted them since they were imported, or since they were read, or they may be some that are refused
  kept: List[dict] = field(default_factory=list)
  # imported ones that aren't in `edits` that don't say they're complete
  not_given: int = 0
  # (annotation id, what the source calls it now)
  new_ids: List[Tuple[int, str]] = field(default_factory=list)

  def grows(self) -> Dict[int, int]:
    """{input id: how many more annotations it has}"""
    more: Dict[int, int] = {}
    for input_id, n in (*((new['input_id'], 1) for new in self.add), *((a['input_id'], 1) for a, _ in self.restore), *((a['input_id'], -1) for a in self.delete)):
      more[input_id] = more.get(input_id, 0) + n
    return more


def is_edited(annotation: dict) -> bool:
  """Someone changed or deleted it since the last import"""
  return annotation['version'] != annotation['imported_version']


def has_new_quote(annotation: dict, values: dict) -> bool:
  """Lines saved without what they said, that the source now gives: the only time it's a change"""
  return bool((values['region'] or {}).get('quote')) and not (annotation['region'] or {}).get('quote')


def with_its_quote(annotation: dict, values: dict) -> dict:
  """`values`, with what we know that the lines say when the source doesn't tell: they're the same lines"""
  before, region = annotation['region'] or {}, values['region'] or {}
  if not before.get('quote') or region.get('quote') or as_text(where(before)) != as_text(where(region)):
    return values
  return {**values, 'region': {**region, 'quote': before['quote']}}


def since_it_was_read(read: Read, known: dict, annotation: dict) -> Optional[dict]:
  """
  What someone who gives back an annotation (`known`: as it was read, annotation_catalog.annotations_read) changed of it: its new values, None when it's nothing.
  `annotation`: as it is now. Not the text of its lines, which whoever saves can read again in the file
  """
  values, was = as_it_was_written(read.values, known), known['read']
  if content(values) in (was and content(was), content(annotation)):
    return None
  if place(values) == place(annotation):
    # its input's size and the text of its lines are still right
    values = {**values, 'region': annotation['region']}
  return values


def as_it_was_written(values: dict, known: dict) -> dict:
  """Without what find() says for it: the color of its set when it has none. Nor the text of its lines once they're others"""
  was = known['read']
  if was is None:
    return values
  if was['color'] is None and values['color'] is not None and values['color'] == known['set_color']:
    values = {**values, 'color': None}
  quote = (values['region'] or {}).get('quote')
  if quote and quote == (was['region'] or {}).get('quote') and place(values) != place(was):
    values = {**values, 'region': {key: value for key, value in values['region'].items() if key != 'quote'}}
  return values


def other_kind_of_region(annotation: dict, values: dict) -> Optional[str]:
  """Why these values can't be this annotation's, like an edit of one annotation says it"""
  was, now = (said['region'] and (said['region'].get('type') or 'bbox') for said in (annotation, values))
  if was == now:
    return None
  return f"This annotation is about {f'a region of type {was}' if was else 'the whole input'}, which doesn't change: add another one, without `annotation`"


def as_imported(annotation: dict) -> dict:
  return (annotation.get('as_imported') if is_edited(annotation) else None) or annotation


def content_once() -> Callable[[dict], str]:
  """content(), computed once for each dict: for the time of an import, which keeps them all and changes none"""
  known: Dict[int, str] = {}

  def of(values: dict) -> str:
    said = known.get(id(values))
    if said is None:
      known[id(values)] = said = content(values)
    return said
  return of


def pair(asked: Dict[str, dict], imported: List[dict], content: Callable[[dict], str] = content) -> List[Tuple[dict, str]]:
  """
  [(annotation, id)]: which annotations of an input (`imported`) are those of the source (`asked`: {id: what it says}). In this order:
  1. what the source still says the same, whatever its id: compared with what the last import said, not with what people made of it
  2. people already changed it to what the source says now
  3. at the same place, with other labels...
  4. with the same id: moved. Not when 1 to 3 found ids that went from an annotation to another: the source gives new ones at each export
  In each, the one with the same id first, then those that aren't deleted.
  """
  pairs: List[Tuple[dict, str]] = []
  left, waiting = dict(asked), sorted(imported, key=lambda a: a['deleted_at'] is not None)
  ids = {annotation['external_id'] for annotation in imported}

  def matching(of_annotation, of_values):
    nonlocal waiting
    if not waiting or not left:
      return
    keys = [(annotation, of_annotation(annotation)) for annotation in waiting]
    key_of = {external_id: key for external_id, values in left.items() if (key := of_values(values)) is not None}
    others = []
    for annotation, key in keys:
      if key is not None and key_of.get(annotation['external_id']) == key:
        del left[annotation['external_id']], key_of[annotation['external_id']]
        pairs.append((annotation, annotation['external_id']))
      else:
        others.append((annotation, key))
    by_key: Dict[str, List[str]] = {}
    for external_id, key in reversed(key_of.items()):
      by_key.setdefault(key, []).append(external_id)
    waiting = []
    # those whose id the source still has could be there, moved: of identical ones, the others first
    for annotation, key in sorted(others, key=lambda other: other[0]['external_id'] in asked):
      if key is not None and by_key.get(key):
        external_id = by_key[key].pop()
        del left[external_id]
        pairs.append((annotation, external_id))
      else:
        waiting.append(annotation)

  matching(lambda a: content(as_imported(a)), content)
  matching(lambda a: content(a) if is_edited(a) and a['deleted_at'] is None else None, content)
  matching(lambda a: place(as_imported(a)) if a['deleted_at'] is None else None, place)
  if not any(annotation['external_id'] != external_id and (external_id in ids or annotation['external_id'] in asked) for annotation, external_id in pairs):
    pairs.extend(pair_by_id(left, waiting))
  return pairs


def pair_by_id(asked: Dict[str, dict], imported: List[dict]) -> List[Tuple[dict, str]]:
  """pair(), for those with the same id only. An annotation about the whole input never gets a region, nor the reverse: it's another one"""
  return [(annotation, annotation['external_id']) for annotation in imported
          if (values := asked.get(annotation['external_id'])) is not None and (values['region'] is None) == (annotation['region'] is None)]


def plan_import(asked: Dict[int, Asked], annotations: List[dict], known: Mapping[object, dict] = {}) -> Plan:
  """
  `asked`: by input id. `annotations`: those of the set on these inputs that imports made or that are given back, deleted ones too, each with EDITED, input_id,
  external_id, version, imported_version, deleted_at, and as_imported when it changed since. `known`: those given back, by what the request calls them
  (annotation_catalog.annotations_read)
  """
  plan = Plan()
  content = content_once()
  of_inputs: Dict[int, Dict[int, dict]] = {input_id: {} for input_id in asked}
  for annotation in annotations:
    of_inputs[annotation['input_id']][annotation['id']] = annotation
  for input_id, of_input in asked.items():
    plan_input(plan, input_id, of_input, of_inputs[input_id], known, content)
  return plan


def plan_input(plan: Plan, input_id: int, of_input: Asked, there: Dict[int, dict], known: Mapping[object, dict], content: Callable[[dict], str]):
  """`there`: its annotations, by id"""
  given_back = plan_edits(plan, of_input, there, known)
  for annotation_id, values in given_back.items():
    # a script that added one before, and now gives it back and adds it again
    name = there[annotation_id]['external_id']
    if name in of_input.annotations and content(of_input.annotations[name]) == content(values):
      del of_input.annotations[name]
      plan.unchanged += 1
  for external_id in {a['public_id'] for a in there.values() if a['external_id'] is None}.intersection(of_input.annotations):
    # from a `qa` that gave drawn annotations back like a source's: it would make a copy
    of_input.refuse_annotation(external_id, "This is the id of an annotation that someone drew in this set. To change it, send it in `edits`, with its `annotation` and `version`: upgrade `qa`")
  rows = [a for a in there.values() if a['id'] not in given_back and a['external_id'] is not None]
  # when the others stay, one at the same place as a new one isn't what it was before
  pairs = pair(of_input.annotations, rows, content) if of_input.complete else pair_by_id(of_input.annotations, rows)
  paired = {annotation['id']: external_id for annotation, external_id in pairs}
  # an id is for one annotation: another one's now. We still remember those that had it, for people's changes
  plan.new_ids.extend((a['id'], f"was:{a['id']}") for a in there.values() if a['external_id'] in of_input.annotations and a['id'] not in paired)
  # a refused one may be any that the source seems not to have anymore: without an id, or with one we don't know, or when it gives new ones
  keeps_all = (of_input.refused_without_id or not of_input.refused_ids <= {a['external_id'] for a in there.values()}
               or bool(of_input.refused_ids) and any(paired.get(a['id'], a['external_id']) != a['external_id'] for a in rows))
  for annotation in rows:
    external_id, deleted = paired.get(annotation['id']), annotation['deleted_at'] is not None
    if external_id is None:
      if deleted:
        continue
      if not of_input.complete:
        plan.not_given += 1
      elif keeps_all or annotation['external_id'] in of_input.refused_ids or is_edited(annotation):
        plan.kept.append(annotation)
      else:
        plan.delete.append(annotation)
      continue
    values = of_input.annotations[external_id]
    if external_id != annotation['external_id']:
      plan.new_ids.append((annotation['id'], external_id))
    same = not deleted and content(annotation) == content(values)
    if is_edited(annotation):
      if same:
        plan.follow.append(annotation)
        plan.unchanged += 1
      else:
        plan.kept.append(annotation)
    elif deleted:
      plan.restore.append((annotation, with_its_quote(annotation, values)))
    elif same and not has_new_quote(annotation, values):
      plan.unchanged += 1
    else:
      plan.update.append((annotation, with_its_quote(annotation, values)))
  taken = set(paired.values())
  plan.add.extend({'input_id': input_id, 'external_id': external_id, **values} for external_id, values in of_input.annotations.items() if external_id not in taken)


def plan_edits(plan: Plan, of_input: Asked, there: Dict[int, dict], known: Mapping[object, dict]) -> Dict[int, dict]:
  """
  What's given back of those that are `there`: {id: what it says after}. The others, of other sets or inputs, become annotations to save like a source's, that calls them by their
  id in QA-Board: saving them again updates the copies
  """
  given_back: Dict[int, dict] = {}
  for read in list(of_input.read.values()):
    found = known.get(read.ref)
    annotation = there.get(found['id']) if found else None
    if found is None or annotation is None:
      name = str(found['public_id'] or found['id'] if found else read.ref)
      if name in of_input.annotations:
        of_input.refuse_read(read, f"Another annotation of this input has the id {name}")
        continue
      of_input.annotations[name], of_input.indexes[name] = as_it_was_written(read.values, found) if found else read.values, read.index
    elif annotation['id'] in given_back:
      of_input.refuse_read(read, "This annotation is there twice")
    else:
      given_back[annotation['id']] = annotation
      values = since_it_was_read(read, found, annotation)
      if values is None:
        plan.unchanged += 1
      elif annotation['version'] != read.version:
        plan.kept.append(annotation)
      elif why := other_kind_of_region(annotation, values):
        of_input.refuse_read(read, why)
        plan.kept.append(annotation)
      else:
        plan.edit.append((annotation, values))
        given_back[annotation['id']] = values
  for ref in of_input.refused_refs:
    found = known.get(ref)
    annotation = there.get(found['id']) if found else None
    if annotation is not None and annotation['id'] not in given_back:
      given_back[annotation['id']] = annotation
      if annotation['deleted_at'] is None:
        plan.kept.append(annotation)
    elif annotation is None:
      # its copy
      of_input.refused_ids.add(str(found['public_id'] or found['id'] if found else ref))
  return given_back
