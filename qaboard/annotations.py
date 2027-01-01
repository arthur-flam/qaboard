"""
Annotations from Python: the regions people marked on inputs, in sets (docs/design/annotations.md).

    import qaboard
    # like the items of a collection, one per region: a test set of what a set marks
    missed = qaboard.annotations.find("dana/missed", labels="car")
    qaboard.collections.create("street/missed-cars", missed)

    for item in qaboard.annotations.find("dana/missed"):
      item.absolute_path, item.annotation["labels"], [item.region[key] for key in "xywh"]
      # a region of a sound or a video is some time of it: item.region["start"], item.region["end"], in seconds

    # an outline has the box around it too, and its item.region["points"], a point has x and y, lines of a text item.region["first_line"], ["last_line"].
    # and what's said of whole inputs, whose item.region is None: a photo is blurry, an answer is wrong
    ratings = qaboard.annotations.find("review/answers", whole_inputs=True)

    # the ground truth of some images, from several sets
    truth = qaboard.annotations.find(["labels/*", "dana/missed"], inputs=["/mnt/data/street/0001.png", "/mnt/data/street/0002.png"])

    # as they were on a day (UTC), or at a time: "labels/cars@2027-09-01T14:05Z"
    truth = qaboard.annotations.find("labels/cars@2027-09-01")

    # the labels of a dataset, again each time they change: people's corrections in QA-Board stay
    qaboard.annotations.save("labels/road-users", {"/mnt/data/street/0001.png": [{"id": 17, "label": "car", "x": 10, "y": 20, "w": 64, "h": 48}]})
    qaboard.annotations.save("labels/road-users", qaboard.annotations.from_coco("labels.json", images="/mnt/data/street"))

    # corrections by a script: like people's, those stay too
    wrong = list(qaboard.annotations.find("labels/road-users", labels="lorry"))
    for item in wrong:
      item.annotation["labels"] = ["truck"]
    qaboard.annotations.update(wrong)
    qaboard.annotations.delete(qaboard.annotations.find("labels/road-users", labels="test"))

From a terminal: `qa annotations import labels/road-users labels.json --images /mnt/data/street`.
"""
import builtins
import json
import math
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Dict, Generator, Iterable, Iterator, List, Mapping, Optional, Sequence, Set, Tuple, Union

import click

from .input_collections import CollectionError, CollectionInput, CollectionNotFound, _call, _input_from, current_project
from .regions import BOX, LINES, MAX_POINTS, PLACE, TIMES, type_of
from .run_annotations import NOT_FOR_RUNS, asking

if TYPE_CHECKING:
  from .inputs import AddedInputs, InputLike

# annotations per page, and inputs per request: at most 5,000 of each (backend/inputs/annotations.py MAX_ANNOTATIONS_FOUND, MAX_INPUTS_ASKED)
PAGE = 5000
CHUNK = 5000

Names = Union[str, Sequence[str], None]


def find(sets: Names = None, *, labels: Names = None, inputs: "Optional[Iterable[Union[InputLike, CollectionInput]]]" = None,
         database: Union[str, Path, None] = None, project: Optional[str] = None, server: Optional[str] = None, token: Optional[str] = None,
         whole_inputs: bool = False, _for_a_batch: Optional[Dict[str, Any]] = None) -> Iterator[CollectionInput]:
  """
  What people marked on the project's inputs: items like those of collections, by input, each with its `region`:
  {type: 'bbox', x, y, w, h} in the input's pixels, {type: 'polygon', points: [[x, y], ...], x, y, w, h} (an outline, and the box around it),
  {type: 'point', x, y}, {type: 'interval', start, end} in seconds of a sound or a video (with x, y, w, h
  when it's also a box in the picture), {type: 'lines', first_line, last_line, quote?} of a text, and its `annotation`: {id, set, set_id, labels, description, color, attributes, version, region}, like context.annotations in run(),
  and `external_id`, what the file it was imported from calls it. A newer server can have other types of regions: look at `region["type"]`.
  - `sets`: a set's name, its id, a pattern like "noise/*", or a list of them. A renamed set also answers to its names of before.
    With a date, "labels/cars@2027-09-01", its annotations as they were at the end of that day (UTC), or at a time, "labels/cars@2027-09-01T14:05Z": what changed since doesn't count,
    and "noise/*@2027-09-01" leaves out the sets made since. By default every set that you see from the project, but the archived.
  - `labels`: only those that have this label, or one of these.
  - `inputs`: only those of these files: paths, absolute or in `database`, (database, path) pairs, or items of qaboard.inputs.find()
    and collections. By default all the inputs of the project.
  - `whole_inputs`: also what's said of inputs as a whole (a photo is blurry, an answer is wrong). Their `region` is None: without it, scripts that read regions
    don't meet any, and how many were left out is said on stderr, at the end.
  - `project`: by default the project of the current directory's qaboard.yaml.
  Each item's `annotation` also says who made it: `created_by` (a username), `created_at`, and `method`, "manual", "import", "script" or "model:<name>"; and `set_color` when its
  `color` is its set's. Runs don't get those. To change them in QA-Board: update(), delete().
  A generator, with a request per 5,000 annotations (and per 5,000 `inputs`). Raises CollectionNotFound when the project sees no set with one of the names,
  and a CollectionError for a date that isn't over yet, or before the set was made.
  """
  project = project or current_project()
  if not project:
    raise CollectionError("Which project's inputs? qaboard.annotations.find(..., project=\"group/repo\"), or run from the folder of a project's qaboard.yaml.")
  query: Dict[str, Any] = {"project": project, "limit": PAGE}
  if whole_inputs:
    query["whole_inputs"] = True
  if sets is not None:
    query['sets'] = _names(sets)
  if labels is not None:
    query['labels'] = _names(labels)
  if _for_a_batch is not None:
    # what the batch says of them (run_annotations.annotations_on) is written there: {at, renamed, archived}
    # one's own sets, only by their name: else the runs would depend on who starts the batch
    query['personal_sets'] = 'named'
  if inputs is None:
    _say_left_out((yield from _pages(query, project, server, token, _for_a_batch)), project)
    return
  files = _files(inputs, database, project, server, token)
  left_out = 0
  # two names of a file can be in two requests
  seen: Set[Any] = set()
  for start in range(0, len(files), CHUNK):
    pages = _pages({**query, "inputs": files[start:start + CHUNK]}, project, server, token, _for_a_batch)
    while True:
      try:
        item = next(pages)
      except StopIteration as done:
        left_out += done.value
        break
      if item.annotation and item.annotation['id'] not in seen:
        seen.add(item.annotation['id'])
        yield item
  _say_left_out(left_out, project)


def _say_left_out(count: int, project: str) -> None:
  if count:
    click.secho(f"qaboard: {count:,} annotation{'s' if count > 1 else ''} about whole inputs of {project} left out: find(..., whole_inputs=True) gives {'them' if count > 1 else 'it'} too, with `region` None", dim=True, err=True)


def _names(names: Union[str, Sequence[str]]) -> List[str]:
  return [names] if isinstance(names, str) else list(names)


def _files(inputs: "Iterable[Union[InputLike, CollectionInput]]", database: Union[str, Path, None], project: str, server: Optional[str], token: Optional[str]) -> List[Dict[str, str]]:
  """
  The files asked about. The server finds an absolute path in any absolute database. Runs of a project with a relative one (`database: data`) name its
  files in it: absolute paths in the repository, like context.input_path, are asked by that name too
  """
  files = [_file(item, database) for item in inputs]
  from .config import root_qatools
  if project != current_project() or not root_qatools:
    return files
  root = Path(root_qatools).resolve()
  ours = [path for file in files if file['database'].startswith('/') and (path := Path(file['database']) / file['path']).parent.resolve().is_relative_to(root)]
  if ours:
    from .inputs import _databases_of, _named_in
    databases = [(name, folder) for name, folder in _databases_of(project, server, token) if not Path(name).is_absolute()]
    files += [{"database": named[0], "path": named[1]} for path in ours if (named := _named_in(databases, path))]
  return files


def _file(item: "Union[InputLike, CollectionInput]", database: Union[str, Path, None]) -> Dict[str, str]:
  from .inputs import as_input
  if isinstance(item, dict) and item.keys() == {'database', 'path'}:
    return item  # as runs name it
  if isinstance(item, CollectionInput):
    return {"database": item.database, "path": item.path}
  named = as_input(item, database)
  return {"database": named['database'], "path": named['path']}


def _pages(query: Dict[str, Any], project: str, server: Optional[str], token: Optional[str], says: Optional[Dict[str, Any]] = None) -> Generator[CollectionInput, None, int]:
  """The items, then how many annotations about whole inputs the server left out"""
  after, ask, left_out = None, asking.get(), 0
  while True:
    body = {**query, **({"after": after} if after is not None else {})}
    if ask is not None:
      page = ask(body)
      if page.get('missing'):
        raise CollectionNotFound(f"No set of annotations {' nor '.join(repr(name) for name in page['missing'])} on the inputs of {project}.", ref=page['missing'][0], project=project, status=404)
    else:
      page, asked_server = _call(f"read the annotations of {project}", 'annotations/find', method='POST', json=body, project=project, server=server, token=token)
      if page.get('missing'):
        raise _no_such_set(page['missing'], project, asked_server, token)
      server = asked_server
    # (only with the first page. Older servers don't say)
    left_out += page.get('whole_inputs_left_out') or 0
    sets = {s['id']: s for s in page.get('sets') or []}
    inputs = {i['id']: i for i in page.get('inputs') or []}
    if says is not None:
      says.setdefault('at', page.get('at'))
      says.setdefault('renamed', {}).update(page.get('renamed') or {})
      says.setdefault('archived', set()).update(s['name'] for s in sets.values() if s.get('archived'))
    for annotation in page.get('annotations') or []:
      yield _item(annotation, sets[annotation['set_id']], inputs[annotation['input_id']])
    after = page.get('next')
    if after is None:
      return left_out


def _item(annotation: Dict[str, Any], annotation_set: Dict[str, Any], of: Dict[str, Any]) -> CollectionInput:
  color = annotation.get('color') or annotation_set.get('color')
  # as collections keep it with a region (said_of_box in backend/inputs/annotations.py)
  said = {"id": annotation.get('public_id') or annotation['id'], "set": annotation_set['name'], "set_id": annotation_set.get('public_id') or annotation_set['id'], "labels": list(annotation.get('labels') or []),
          **({"description": annotation['description']} if annotation.get('description') else {}), **({"color": color} if color else {}),
          # (given back to update() and save(), it stays the set's)
          **({"set_color": color} if color and not annotation.get('color') else {}),
          **({"attributes": annotation['attributes']} if annotation.get('attributes') else {}), "version": annotation.get('version'),
          **({"external_id": annotation['external_id']} if annotation.get('external_id') else {}),
          # who made it, when and how: runs don't get them (run_annotations.NOT_FOR_RUNS)
          **({"created_by": who} if (who := (annotation.get('created_by') or {}).get('user_name')) else {}), **{key: annotation[key] for key in ('created_at', 'method') if annotation.get(key)}}
  if not annotation.get('region'):
    return replace(_input_from(of), annotation={**said, "region": None})
  return _input_from({**of, "region": {**annotation['region'], "annotation": said}})


def _no_such_set(missing: List[str], project: str, server: str, token: Optional[str]) -> CollectionNotFound:
  answer, _ = _call(f"list the sets of annotations of {project}", 'annotation-sets', params={"project": project}, project=project, server=server, token=token)
  known = ', '.join(sorted({s['name'] for s in answer.get('sets') or []})[:20])
  return CollectionNotFound(f"No set of annotations {' nor '.join(repr(name) for name in missing)} on the inputs of {project}. {f'There are: {known}.' if known else 'There are none.'}",
                            ref=missing[0], project=project, status=404)


# save(): what a request has at most, whole inputs (backend/inputs/annotation_imports.py MAX_IMPORTED: 10,000 annotations, 5,000 inputs).
# Less than the server takes, for requests of some seconds
SAVED_ANNOTATIONS = 5000
SAVED_INPUTS = 2000
SAVED_SIZE = 5_000_000
MAX_SAVED = 10_000
# characters of JSON of an input's annotations, that are in one request: nginx takes at most 10 MB (services/nginx/conf.d/qaboard.conf), with the rest of it
MAX_SAVED_SIZE = 10_000_000

# what says a region next to its label, without a `region`
REGION_KEYS = (*PLACE, 'quote')
Annotations = Iterable[Mapping[str, Any]]


@dataclass
class Saved:
  """What save() did. Truthy when something changed"""
  set: str
  project: str
  # the set was made
  created: bool = False
  added: int = 0
  updated: int = 0
  deleted: int = 0
  unchanged: int = 0
  # left as they were: people changed or deleted them in QA-Board since they were saved, or one that's refused may be them
  kept: int = 0
  # the first of them: {"input", "id" (what you call it), "annotation" (its id in QA-Board)}
  kept_annotations: List[Dict[str, Any]] = field(default_factory=list)
  # not saved: {"input", "id", "index", "error"} of those the server refused, e.g. regions that go out of their image
  refused: List[Dict[str, Any]] = field(default_factory=list)
  # files new to QA-Board that its server looked for and didn't find, e.g. mistyped paths: their annotations are saved. It can't tell for those it doesn't see
  not_found: List[str] = field(default_factory=list)
  # files given an empty list that QA-Board doesn't know, e.g. mistyped too: there was nothing to save, nor to delete
  unknown: List[str] = field(default_factory=list)

  def __bool__(self) -> bool:
    return bool(self.created or self.added or self.updated or self.deleted)

  def __str__(self) -> str:
    counts = [f"{n:,} {what}" for n, what in ((self.added, 'added'), (self.updated, 'updated'), (self.deleted, 'deleted'), (self.unchanged, 'unchanged'),
                                               (self.kept, 'kept as they were'), (len(self.refused), 'refused')) if n]
    nothing = f"nothing to save{f', QA-Board does not know {len(self.unknown):,} of the inputs, e.g. {self.unknown[0]}' if self.unknown else ''}"
    return f"{self.set}{' (new set)' if self.created else ''}: {', '.join(counts) or nothing}"


def save(set: str, annotations: "Union[Mapping[Any, Annotations], Iterable[Tuple[Any, Annotations]]]", *, database: Union[str, Path, None] = None,
         method: str = 'import', description: Optional[str] = None, color: Optional[str] = None, visibility: Optional[str] = None, editors: Optional[str] = None,
         project: Optional[str] = None, server: Optional[str] = None, token: Optional[str] = None) -> Saved:
  """
  Saves the annotations of many inputs in a set: labels, detections, what a script found. Again when they change:

      saved = qaboard.annotations.save("labels/road-users", {
        "/mnt/data/street/0001.png": [{"id": 17, "label": "car", "x": 10, "y": 20, "w": 64, "h": 48}],
        "/mnt/data/street/0002.png": [],
      })
      print(saved, saved.refused)

  `annotations`: {input: all its annotations}, or (input, annotations) pairs, e.g. from a generator. An input is a path, absolute or in
  `database`, a (database, path) pair, or an item of qaboard.inputs.find() and collections. Files QA-Board doesn't know are added to the project's inputs, but those
  without annotations (`unknown`). Those its server looks for and doesn't find are in `not_found`, with a warning.
  Each annotation has:
  - `x`, `y`, `w`, `h` in the input's pixels, or `start`, `end` in seconds of a sound or a video, or both. Or `points`, [[x, y], ...], for an outline;
    `x`, `y` alone for a point; `first_line`, `last_line` of a text, from 1, both included, and maybe their `quote`: read in the file when it's on this machine. Or `region`, like find()'s items:
    `"region": None` for an annotation about the whole input, `{"region": None, "label": "blurry"}`, that needs a label or a description.
    A table can have several kinds of regions, each with its columns: a kind whose values are all missing (None, NaN) isn't there. One that has only some, `start` without `end`, is refused.
    So is `x`, `y` with an empty `w` and `h`, a box without its size or a point: for points, leave out `w` and `h`, or give a `region` with its type, {"type": "point", "x": 10, "y": 20}.
  - `label`, or `labels`, in any order. And maybe `description`, `color`, `attributes` ({name: any JSON value}).
  - `id`: what your file calls it, unique for its input. Tools can give others at each export: annotations that say the same are the same. Without it,
    one that moves is another one: the old one is deleted.
  For each input given, those saved before that aren't there anymore are deleted: give an empty list to delete them all. Inputs that aren't
  given stay as they are. So does all that people drew, changed or deleted in QA-Board: save() only changes what it saved, as it left it.
  The `annotation` of find()'s items, from another set, can be among them: they're copied, and when you save them again the copies follow.
  Those of the same set are refused: to change them, give them to update(), or to delete().
  Those that aren't valid are in `refused`, the others are saved. When one has no `id`, it could be any of its input: nothing is deleted there.
  `set`: its name, unique on the server, or its id. Made if there's none, with `description`, `color`, `visibility` (who sees it: "everyone", the default, "project"
  or "personal") and `editors` (who edits its annotations: you, "creator", the default, or "everyone" who sees it): later, change them in QA-Board. `method`: how they were made, "import", "script" or "model:<name>".
  """
  project = project or current_project()
  if not project:
    raise CollectionError(f"In which project? qaboard.annotations.save({set!r}, ..., project=\"group/repo\"), or run from the folder of a project's qaboard.yaml.")
  settings = {name: value for name, value in (('description', description), ('color', color), ('visibility', visibility), ('editors', editors)) if value is not None}
  saved = Saved(set=set, project=project)
  pairs = _pairs(annotations)
  done: Dict[Any, Any] = {}
  for chunk in _saved_chunks(pairs, set, database):
    ids = _ids_of(chunk, database, project, server, token, saved.not_found)
    # nothing to save, nor to delete: QA-Board doesn't know the file
    saved.unknown.extend(_name_of(item) for (item, _), input_id in zip(chunk, ids, strict=True) if input_id is None)
    chunk, ids = [pair for pair, input_id in zip(chunk, ids, strict=True) if input_id is not None], [input_id for input_id in ids if input_id is not None]
    if not chunk:
      continue
    for input_id, (item, _) in zip(ids, chunk, strict=True):
      if input_id in done:
        # the second would delete what the first saved
        raise CollectionError(f"{_name_of(item)} is there twice ({_name_of(done[input_id])}): give all the annotations of an input together.", project=project)
      done[input_id] = item
    asked = [{"input": input_id, "annotations": of_input} for input_id, (_, of_input) in zip(ids, chunk, strict=True)]
    answer, server = _call(f"save annotations in {set}", 'annotations/import', method='POST', json={"project": project, "set": set, "method": method, "inputs": asked, **settings},
                           project=project, server=server, token=token)
    saved.set = (answer.get('set') or {}).get('name') or set
    saved.created = saved.created or bool(answer.get('created'))
    for name in ('added', 'updated', 'deleted', 'unchanged', 'kept'):
      setattr(saved, name, getattr(saved, name) + int(answer.get(name) or 0))
    for name in ('refused', 'kept_annotations'):
      getattr(saved, name).extend({**one, "input": _name_of(done.get(one.get('input'), one.get('input')))} for one in answer.get(name) or [])
  return saved


def _pairs(annotations: Any) -> Iterator[Tuple[Any, Any]]:
  for pair in annotations.items() if isinstance(annotations, Mapping) else annotations:
    if not isinstance(pair, (tuple, list)) or len(pair) != 2:
      raise CollectionError(f"qaboard.annotations.save() takes {{input: its annotations}}, or (input, annotations) pairs, not {repr(pair)[:80]}.")
    yield pair[0], pair[1]


def _name_of(item: Any) -> str:
  if isinstance(item, CollectionInput):
    return str(item.absolute_path)
  return '/'.join(str(part) for part in item) if isinstance(item, tuple) else str(item)


def _ids_of(chunk: List[Tuple[Any, List[Dict[str, Any]]]], database: Union[str, Path, None], project: str, server: Optional[str], token: Optional[str],
            not_found: List[str]) -> List[Any]:
  """Their ids in QA-Board: files it doesn't know are added to the project's inputs, or have None when they have no annotations. `not_found` gets those its server doesn't find"""
  from . import inputs
  ids = [item.id if isinstance(item, CollectionInput) else None for item, _ in chunk]
  # QA-Board answers once for a file that's there twice
  first: Dict[Tuple[str, str], Any] = {}
  for only_known in (False, True):
    unknown = [i for i, (_, annotations) in enumerate(chunk) if ids[i] is None and bool(annotations) != only_known]
    if not unknown:
      continue
    named = [(item.database, item.path) if isinstance(item, CollectionInput) else item for item in (chunk[i][0] for i in unknown)]
    for item in named:
      asked = inputs.as_input(item, database)
      if (which := (asked['database'], asked['path'])) in first:
        raise CollectionError(f"{_name_of(item)} is there twice: give all the annotations of an input together.", project=project)
      first[which] = item
    known = _known_or_added(named, only_known, database=database, project=project, server=server, token=token)
    not_found.extend(known.not_found)
    if len(known) != len(named):
      raise CollectionError(f"{len(named) - len(known)} of the inputs are there twice, by other names (e.g. absolute, and in a database): give all the annotations of an input together.", project=project)
    for i, added in zip(unknown, known.inputs, strict=True):
      ids[i] = added.id
  return ids


def _known_or_added(named: List[Any], only_known: bool, **where: Any) -> "AddedInputs":
  from . import inputs
  if only_known:
    try:
      return inputs._known(named, **where)
    except CollectionError as e:
      # servers from before POST /inputs/find: they're added to the project, as `qa` did then
      if e.status not in (404, 405):
        raise
  return inputs.add(named, **where)


def _is_found(annotation: Any) -> bool:
  """Whether it's the `annotation` of an item of find(). In a table that also has new ones, those have its columns, without values"""
  return isinstance(annotation, Mapping) and not _is_missing(annotation.get('version')) and not _is_missing(annotation.get('set'))


def _is_missing(value: Any) -> bool:
  return value is None or (isinstance(value, float) and math.isnan(value))


def _saved_chunks(pairs: Iterable[Tuple[Any, Annotations]], set_name: str, database: Union[str, Path, None] = None) -> Iterator[List[Tuple[Any, List[Dict[str, Any]]]]]:
  """The inputs of each request: all the annotations of an input are in the same"""
  chunk: List[Tuple[Any, List[Dict[str, Any]]]] = []
  count = size = 0
  for item, annotations in pairs:
    if hasattr(annotations, 'columns') and callable(to_dict := getattr(annotations, 'to_dict', None)):
      annotations = to_dict('records')  # a pandas DataFrame
    if isinstance(annotations, (Mapping, str)):
      raise CollectionError(f"The annotations of {_name_of(item)} are a list, not {repr(annotations)[:80]}.")
    annotations = list(annotations)
    if its_own := next((a for a in annotations if _is_found(a) and set_name in (a['set'], a.get('set_id'))), None):
      raise CollectionError(f"The annotation {its_own.get('id')} of {_name_of(item)} is already in {its_own['set']}. save() is for all that a file or a tool says of an input: "
                            "to change what find() gave, qaboard.annotations.update(items), or qaboard.annotations.delete(items).", ref=set_name)
    of_input = [_to_send(annotation, item) for annotation in annotations]
    _quote_lines(of_input, item, database)
    corners = [corner for sent in of_input for corner in _corners(sent.get('region') or {})]
    if any(not float(number).is_integer() for corner in corners for number in corner) and all(number <= 1 for corner in corners for number in corner):
      raise CollectionError(f"The regions of {_name_of(item)} are all within its first pixel: they look like fractions of the image, from 0 to 1. Multiply x and w by its width, y and h by its height.")
    if len(of_input) > MAX_SAVED:
      raise CollectionError(f"{_name_of(item)} has {len(of_input):,} annotations: an input has at most {MAX_SAVED:,} per set.")
    of_input_size = len(json.dumps(of_input, default=str))
    if of_input_size > MAX_SAVED_SIZE:
      raise CollectionError(f"The annotations of {_name_of(item)} are too big to save: {of_input_size / 1e6:,.1f} MB, and the server takes at most {MAX_SAVED_SIZE / 1e6:,.0f} MB for an input, all sent together. "
                            "Give outlines with fewer points, shorter descriptions and attributes, or save them in several sets.")
    if chunk and (len(chunk) >= SAVED_INPUTS or count + len(of_input) > SAVED_ANNOTATIONS or size + of_input_size > SAVED_SIZE):
      yield chunk
      chunk, count, size = [], 0, 0
    chunk.append((item, of_input))
    count, size = count + len(of_input), size + of_input_size
  if chunk:
    yield chunk


def _quote_lines(of_input: List[Dict[str, Any]], item: Any, database: Union[str, Path, None]) -> None:
  """Says what lines without a `quote` say, when their file is on this machine: for the pages that show them without it, and to tell that it changed"""
  regions = [region for sent in of_input if (region := sent.get('region')) and region.get('type') == 'lines' and 'quote' not in region]
  if not regions:
    return
  from .text_lines import quote_of, read_lines
  try:
    file = _file(item, database)
    if '://' in file['database']:
      return
    lines = read_lines(CollectionInput(id=None, database=file['database'], path=file['path']).absolute_path) or []
    for region in regions:
      first, last = region.get('first_line'), region.get('last_line')
      # (the server says what's wrong with the others)
      if first is not None and last is not None and 1 <= first <= last <= len(lines) and (quote := quote_of(lines, int(first), int(last))).strip():
        region['quote'] = quote
  except Exception:
    # the file is elsewhere, or can't be read
    return


def _corners(region: Mapping[str, Any]) -> List[Tuple[float, float]]:
  """The points of a region, those of a box from its first to its last"""
  if points := region.get('points'):
    return [(point[0], point[1]) for point in points if len(point) == 2 and None not in point]
  x, y, w, h = (region.get(key) for key in BOX)
  return [] if x is None or y is None else [(x, y), (x + (w or 0), y + (h or 0))]


def _is_number(value: Any) -> bool:
  return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _plain(value: Any) -> Any:
  """numpy's numbers and arrays as Python's, for JSON. NaN, what pandas has when there's no value, is None"""
  if isinstance(value, Mapping):
    return {str(key): _plain(item) for key, item in value.items()}
  if hasattr(value, 'tolist') and not isinstance(value, (int, float)):
    value = value.tolist()
  if isinstance(value, (list, tuple, builtins.set)):
    return [_plain(item) for item in value]
  if isinstance(value, float):
    # numpy's float64 is a float
    return None if math.isnan(value) else float(value)
  return value


def _id_to_send(value: Any) -> Any:
  # a column of ids where some are missing has floats
  return int(value) if isinstance(value, float) and value.is_integer() else value


# what find() says of an annotation besides what people do
SAID_BY_FIND = ('set', 'set_id', 'version', 'external_id', *NOT_FOR_RUNS)
EDITED = ('region', 'labels', 'description', 'color', 'attributes')


def _to_send(annotation: Mapping[str, Any], item: Any) -> Dict[str, Any]:
  """As the server reads it: {id, region, labels, description, color, attributes}"""
  known = {'id', 'region', *REGION_KEYS, 'label', 'labels', 'description', 'color', 'attributes'}
  if _is_found(annotation):
    # a copy, that we call by the id of the one it's from
    annotation = {key: value for key, value in _without_set_color(annotation).items() if key not in SAID_BY_FIND}
  elif isinstance(annotation, Mapping):
    annotation = {key: value for key, value in annotation.items() if key not in SAID_BY_FIND or not _is_missing(value)}
  if not isinstance(annotation, Mapping) or (unknown := [str(key) for key in annotation if key not in known]):
    what = f"unknown {', '.join(unknown[:5])}" if isinstance(annotation, Mapping) else repr(annotation)[:80]
    raise CollectionError(f"An annotation of {_name_of(item)} can't be saved: {what}. They're like {{\"x\": 10, \"y\": 20, \"w\": 64, \"h\": 48, \"label\": \"car\", \"id\": 17}}; what else you know of them goes in `attributes`.")
  if 'label' in annotation and 'labels' in annotation:
    raise CollectionError(f"An annotation of {_name_of(item)} has both `label` and `labels`: give one of them.")
  if isinstance(missing := annotation.get('region'), float) and math.isnan(missing) and any(key in annotation for key in REGION_KEYS):
    # a row of a table with columns for the regions, x, y... Without a value in any, it's one that was forgotten, or about the whole input: only None says which.
    # When `region` is the only column for them, tables write None as NaN
    annotation = {key: value for key, value in annotation.items() if key != 'region'}
  annotation = _plain(annotation)
  region = {key: value for key, value in (annotation.get('region') or {}).items() if key != 'annotation'}
  # tables have the columns of every kind of region: those without a value aren't there. But x and y next to an empty w and h are maybe a box that misses its size, not a point: the server refuses it
  sizes = {key: None for key in ('w', 'h') if key in (region if any(place in region for place in REGION_KEYS) else annotation)}
  region.update({key: annotation[key] for key in REGION_KEYS if annotation.get(key) is not None})
  region = {key: value for key, value in region.items() if value is not None}
  if wrong := [key for key in (*BOX, *TIMES, *LINES) if region.get(key) is not None and not _is_number(region[key])]:
    raise CollectionError(f"An annotation of {_name_of(item)} can't be saved: {wrong[0]} is {region[wrong[0]]!r}, not a number.")
  points = region.get('points')
  if points is not None and not (isinstance(points, list) and all(isinstance(point, list) and len(point) == 2 and all(map(_is_number, point)) for point in points)):
    raise CollectionError(f"An annotation of {_name_of(item)} can't be saved: `points` is a list of points, [[x, y], ...], not {repr(points)[:80]}.")
  if region or annotation.get('region') is not None:
    region['type'] = region.get('type') or type_of({**sizes, **region})
  labels = [annotation['label']] if annotation.get('label') is not None else annotation.get('labels')
  sent = {'id': _id_to_send(annotation.get('id')), 'region': region or None, 'labels': [labels] if isinstance(labels, str) else list(labels or []),
          **{key: annotation[key] for key in ('description', 'color', 'attributes') if annotation.get(key)}}
  # a forgotten region isn't an annotation about the whole input: the server says so
  return {key: value for key, value in sent.items() if value is not None or (key == 'region' and 'region' in annotation)}


def _without_set_color(annotation: Mapping[str, Any]) -> Dict[str, Any]:
  """With no color when it has its set's: it follows it"""
  return {**annotation, **({'color': None} if not _is_missing(annotation.get('color')) and annotation['color'] == annotation.get('set_color') else {})}


@dataclass
class Edited:
  """What update() or delete() did. Truthy when something changed"""
  project: str
  updated: int = 0
  deleted: int = 0
  unchanged: int = 0
  # left as they were: someone changed or deleted them since find() gave them. find() them again to see
  kept: int = 0
  # the first of them: {"annotation" (its id), "set"}
  kept_annotations: List[Dict[str, Any]] = field(default_factory=list)
  # not done: {"annotation", "index" (among those given), "error"}
  refused: List[Dict[str, Any]] = field(default_factory=list)

  def __bool__(self) -> bool:
    return bool(self.updated or self.deleted)

  def __str__(self) -> str:
    return ', '.join(f"{n:,} {what}" for n, what in ((self.updated, 'updated'), (self.deleted, 'deleted'), (self.unchanged, 'unchanged'), (self.kept, 'kept as they were'),
                                                     (len(self.refused), 'refused')) if n) or "nothing to change"


# an item of find(), or its `annotation`
Found = Union[CollectionInput, Mapping[str, Any]]


def update(items: Iterable[Found], *, project: Optional[str] = None, server: Optional[str] = None, token: Optional[str] = None) -> Edited:
  """
  Saves what you changed of annotations that find() gave, in one or several sets:

      cars = list(qaboard.annotations.find("labels/road-users", labels="car"))
      for item in cars:
        item.annotation["attributes"] = {"blurry": is_blurry(item.absolute_path, item.region)}
      print(qaboard.annotations.update(cars))

  `items`: find()'s, or their `annotation`, e.g. in a table. What can change is their `region` (`item.region` is the same), `labels`, `description`, `color` and `attributes`: to take
  a value off, set it to None. Those you didn't change, or don't give, stay as they are.
  They're edits, like those that people make in the web app: they need the right to edit the set, are in the annotations' history, and the next save() of the labels' file keeps them.
  When someone changed or deleted one since find() gave it, it isn't overwritten: it's in `kept_annotations`. Those that aren't valid are in `refused`, the others are saved.
  To add annotations: save(), in a set of their own, or draw them in the web app.
  """
  return _edit("change annotations", [_to_update(annotation) for annotation in _annotations_of(items, 'update')], project, server, token)


def delete(items: Iterable[Found], *, project: Optional[str] = None, server: Optional[str] = None, token: Optional[str] = None) -> Edited:
  """
  Deletes annotations that find() gave: `qaboard.annotations.delete(qaboard.annotations.find("labels/road-users", labels="test"))`.
  Like when people delete them in the web app: their history stays, and the next save() of the labels' file doesn't bring them back. Those that someone changed since find() stay: `kept_annotations`.
  """
  return _edit("delete annotations", [{**_which(annotation), 'deleted': True} for annotation in _annotations_of(items, 'delete')], project, server, token)


def _annotations_of(items: Iterable[Found], function: str) -> Iterator[Mapping[str, Any]]:
  if hasattr(items, 'columns') and callable(to_dict := getattr(items, 'to_dict', None)):
    items = to_dict('records')  # a pandas DataFrame
  if isinstance(items, (Mapping, str, CollectionInput)):
    raise CollectionError(f"qaboard.annotations.{function}() takes a list of find()'s items, not {repr(items)[:80]}.")
  for item in items:
    annotation = item.annotation if isinstance(item, CollectionInput) else item
    if not isinstance(annotation, Mapping) or _is_missing(annotation.get('id')) or _is_missing(annotation.get('version')):
      raise CollectionError(f"qaboard.annotations.{function}() takes the items of qaboard.annotations.find(), or their `annotation`, not {repr(item)[:80]}. Nothing was changed. To add annotations: qaboard.annotations.save().")
    if function == 'update' and isinstance(item, CollectionInput) and item.region != annotation.get('region'):
      raise CollectionError(f"The annotation {annotation['id']} has two regions: change `item.annotation[\"region\"]`, the one that is saved. Nothing was changed.")
    yield annotation


def _which(annotation: Mapping[str, Any]) -> Dict[str, Any]:
  # a column of versions where some are missing has floats
  return {'annotation': annotation['id'], 'version': _id_to_send(_plain(annotation['version']))}


def _to_update(annotation: Mapping[str, Any]) -> Dict[str, Any]:
  """As the server reads it: {annotation, version, region, labels, description, color, attributes}, those that are there"""
  if _is_missing(annotation.get('method')):
    # a run's, or a collection's: they say the color of its set as its own
    raise CollectionError(f"The annotation {annotation['id']} isn't as qaboard.annotations.find() gives it: find() it again, and change that one. Nothing was changed.")
  if unknown := [str(key) for key, value in annotation.items() if key not in ('id', *SAID_BY_FIND, *EDITED) and not _is_missing(value)]:
    raise CollectionError(f"The annotation {annotation['id']} can't be changed: unknown {', '.join(unknown[:5])}. What can change is {', '.join(EDITED)}; what else you know of it goes in `attributes`. Nothing was changed.")
  sent = {key: value for key, value in _plain(_without_set_color(annotation)).items() if key in EDITED}
  if isinstance(sent.get('labels'), str):
    sent['labels'] = [sent['labels']]
  if isinstance(sent.get('region'), dict):
    sent['region'] = {key: value for key, value in sent['region'].items() if value is not None}
  return {**_which(annotation), **sent, **({'labels': []} if sent.get('labels', []) is None else {}), **({'description': ''} if sent.get('description', '') is None else {})}


def _edit(what: str, edits: List[Dict[str, Any]], project: Optional[str], server: Optional[str], token: Optional[str]) -> Edited:
  project = project or current_project()
  if not project:
    raise CollectionError("In which project? qaboard.annotations.update(..., project=\"group/repo\"), or run from the folder of a project's qaboard.yaml.")
  done, start = Edited(project=project), 0
  while start < len(edits):
    end, size = start, 0
    while end < len(edits) and end - start < SAVED_ANNOTATIONS and (end == start or size < SAVED_SIZE):
      size += len(json.dumps(edits[end], default=str))
      end += 1
    try:
      answer, server = _call(f"{what} of {project}", 'annotations/edit', method='POST', json={"project": project, "edits": edits[start:end]}, project=project, server=server, token=token)
    except CollectionError as e:
      if start:
        failure = CollectionError(f"{e.message} The first {start:,} of {len(edits):,} are done: {done}.", project=project, status=e.status)
        failure.body = e.body
        raise failure from e
      if e.status in (404, 405) and not e.body.get('reason'):
        raise CollectionError(f"This QA-Board server is older than your `qa`: it can't {what} that find() gave. Nothing was changed. Ask its admin to upgrade it.", project=project, status=e.status) from e
      raise
    for name in ('updated', 'deleted', 'unchanged', 'kept'):
      setattr(done, name, getattr(done, name) + int(answer.get(name) or 0))
    done.kept_annotations.extend(answer.get('kept_annotations') or [])
    done.refused.extend({**one, "index": start + one['index']} for one in answer.get('refused') or [])
    start = end
  return done


def from_coco(file: Union[str, Path, Dict[str, Any]], images: Union[str, Path, Callable[[Dict[str, Any]], Any], None] = None, outlines: bool = False) -> "Iterator[Tuple[Any, List[Dict[str, Any]]]]":
  """
  The boxes of a COCO file, for save(): qaboard.annotations.save("labels/road-users", qaboard.annotations.from_coco("labels.json", images="/mnt/data/street")).
  `file`: its path, or what's in it. `images`: the folder its `file_name`s are in, by default the file's own; or a function that gives an image's input from
  its entry in the file, e.g. `lambda image: ("s3://bucket", image["file_name"])`.
  Each image comes with its boxes, also those without any: boxes the file doesn't have anymore are deleted. Labeled with their category; `iscrowd`, `score` and
  `attributes` (CVAT's exports) are kept in their attributes, and their `area` when it's the one of a mask. Not their keypoints.
  `outlines`: the objects drawn as one polygon are outlines. Not by default, nor those in several parts, with holes (RLE) or of more than 1,000 points: only
  their box is kept, it says so on stderr. A box that goes out of its image by less than a pixel is cut to it, by more it's refused, and so are those of an image that QA-Board knows with another size.
  """
  if isinstance(file, (str, Path)):
    folder: Union[str, Path] = Path(file).resolve().parent
    name = str(file)
    with open(file, encoding='utf-8') as f:
      coco = json.load(f)
  else:
    folder, name, coco = '', "This", file
  if not isinstance(coco, dict) or not isinstance(coco.get('images'), list) or not isinstance(coco.get('annotations'), list):
    raise CollectionError(f"{name} isn't a COCO file of labels: it must have `images`, `annotations` and `categories`."
                          + (" It looks like a file of results: put its list in `annotations`, next to the `images` and `categories` of the labels." if isinstance(coco, list) else ""))
  if images is None:
    images = folder
  elif not callable(images) and '://' not in str(images) and Path(images).is_dir():
    images = Path(images).resolve()  # from the current folder: else save() would look for them in the project's database
  categories = {category['id']: category['name'] for category in coco.get('categories') or []}
  of_image: Dict[Any, List[Dict[str, Any]]] = {image['id']: [] for image in coco['images']}
  sizes = {image['id']: (image.get('width'), image.get('height')) for image in coco['images']}
  masks = 0
  for annotation in coco['annotations']:
    if annotation.get('image_id') not in of_image:
      raise CollectionError(f"{name}: the annotation {annotation.get('id')} is about the image {annotation.get('image_id')}, that isn't in `images`.")
    if not annotation.get('bbox'):
      continue  # a caption
    if annotation.get('category_id') not in categories:
      raise CollectionError(f"{name}: the annotation {annotation.get('id')} has the category {annotation.get('category_id')}, that isn't in `categories`.")
    attributes = {**(annotation.get('attributes') or {}), **({'iscrowd': True} if annotation.get('iscrowd') else {}),
                  **({'score': annotation['score']} if annotation.get('score') is not None else {})}
    width, height = annotation['bbox'][2:4]
    size, outline = sizes[annotation['image_id']], None
    if _has_mask(annotation, width * height):
      outline = _outline(annotation['segmentation'], *size) if outlines else None
      masks += outline is None
      if isinstance(annotation.get('area'), (int, float)):
        attributes['area'] = annotation['area']
    of_image[annotation['image_id']].append({
      **({'id': annotation['id']} if annotation.get('id') is not None else {}), **({'points': outline} if outline else _inside(annotation['bbox'], *size)),
      **({'region': {'image_width': size[0], 'image_height': size[1]}} if all(size) else {}),
      'label': categories[annotation['category_id']], **({'attributes': attributes} if attributes else {}),
    })
  if masks:
    click.secho(f"{masks:,} of the {len(coco['annotations']):,} annotations have a mask{' that is more than an outline' if outlines else ''}: only their boxes are kept.{'' if outlines else ' Their outlines too with outlines=True (--outlines).'}", fg='yellow', err=True)
  for image in coco['images']:
    yield images(image) if callable(images) else (Path(images) / image['file_name']).as_posix(), of_image[image['id']]


def _has_mask(annotation: Mapping[str, Any], box_area: float) -> bool:
  """Whether its segmentation says more than its box: tools that only know boxes write their 4 corners"""
  segmentation, area = annotation.get('segmentation'), annotation.get('area')
  if not segmentation:
    return False
  is_box = isinstance(segmentation, list) and len(segmentation) == 1 and len(segmentation[0]) in (8, 10) and (area is None or math.isclose(area, box_area, rel_tol=0.01, abs_tol=1))
  return not is_box


def _outline(segmentation: Any, width: Optional[float], height: Optional[float]) -> Optional[List[List[float]]]:
  """The points of a COCO segmentation in one part, [[x1, y1, x2, y2...]], cut to its image like _inside(). None for what isn't one outline: several parts, or RLE"""
  if not isinstance(segmentation, list) or len(segmentation) != 1 or not isinstance(segmentation[0], list):
    return None
  numbers = segmentation[0]
  if len(numbers) % 2 or not 3 <= len(numbers) // 2 <= MAX_POINTS or not all(map(_is_number, numbers)):
    return None
  def cut(value: float, size: Optional[float]) -> float:
    return 0 if -1 < value < 0 else size if size and size < value < size + 1 else value
  return [[cut(x, width), cut(y, height)] for x, y in zip(numbers[::2], numbers[1::2], strict=True)]


def _inside(bbox: Sequence[float], width: Optional[float], height: Optional[float]) -> Dict[str, float]:
  """A COCO box cut to its image when it goes out by less than a pixel: how tools round, not a mistake"""
  box = {}
  for start, length, value, extent, size in (('x', 'w', bbox[0], bbox[2], width), ('y', 'h', bbox[1], bbox[3], height)):
    first, last = value, value + extent
    if -1 < first < 0:
      first = 0
    if size and size < last < size + 1:
      last = size
    box[start], box[length] = first, extent if (first, last) == (value, value + extent) else last - first
  return box


@click.group(name='annotations')
def annotations():
  """What people and tools marked on inputs, in QA-Board."""
  pass


@annotations.command(name='import')
@click.argument('set_name', metavar='SET')
@click.argument('file', type=click.Path(exists=True, dir_okay=False))
@click.option('--images', default=None, help="The folder of the file's images, from the current folder. Default: the file's own folder.")
@click.option('--outlines', is_flag=True, help="Keep the outlines of objects drawn as one polygon, not only their boxes.")
@click.option('--allow-missing', is_flag=True, help="Also when the images aren't on this machine: only the server has them.")
@click.option('--project', default=None, help="Default: the project of the current qaboard.yaml.")
@click.option('--visibility', type=click.Choice(['everyone', 'project', 'personal']), default=None, help="Who sees the set, when it's made. Default: everyone.")
def import_command(set_name, file, images, outlines, allow_missing, project, visibility):
  """
  Save the boxes of a COCO file, and its outlines with --outlines, in a set of annotations, made if there's none:
  `qa annotations import labels/road-users labels.json --images /mnt/data/street`. Run it again when the file changes: annotations are added, updated and deleted
  to follow it, except what people changed in QA-Board. For other formats: qaboard.annotations.save().
  """
  project = project or current_project()
  if not project:
    raise click.UsageError("In which project? Give --project, or run from the folder of a project's qaboard.yaml.")
  try:
    if images is not None and '://' not in images:
      images = str(Path(images).resolve())
    found = list(from_coco(file, images, outlines=outlines))
    if '://' not in str(images) and not allow_missing:
      _check_images([path for path, _ in found])
    saved = save(set_name, found, project=project, visibility=visibility)
  except (CollectionError, ValueError, KeyError) as e:
    raise click.ClickException(f"{file} isn't a COCO file: {e!r}" if not isinstance(e, CollectionError) else str(e))
  for refused in saved.refused[:20]:
    which = refused.get('id') or f"number {refused['index'] + 1}"
    click.secho(f"{refused['input']}, annotation {which}: {refused['error']}", fg='yellow', err=True)
  if len(saved.refused) > 20:
    click.secho(f"...and {len(saved.refused) - 20:,} more", fg='yellow', err=True)
  for kept in saved.kept_annotations[:10]:
    which = f", annotation {kept['id']}" if kept.get('id') else ''
    click.secho(f"{kept['input']}{which}: kept as it was", dim=True, err=True)
  if saved.kept > 10 and saved.kept_annotations:
    click.secho(f"...and {saved.kept - 10:,} more", dim=True, err=True)
  click.secho(str(saved), fg='green' if not saved.refused else 'yellow', err=True)
  if saved.refused:
    raise SystemExit(1)


def _check_images(paths: List[str]):
  """Wrong --images: the labels would go to inputs that don't exist"""
  missing = [path for path in paths if not Path(path).exists()]
  if not missing:
    return
  if len(missing) == len(paths):
    raise CollectionError(f"None of the {len(paths):,} images are there, e.g. {missing[0]}. Give their folder with --images, or --allow-missing when only the server has them.")
  click.secho(f"{len(missing):,} of the {len(paths):,} images aren't there, e.g. {missing[0]}: their labels are saved too.", fg='yellow', err=True)
