"""
The SQL of the Annotations page (api/annotations_browse.py): the annotations seen from a project, filtered, by pages, and what there is of them
(counts by set, label, type, person and week). Who sees what is decided as for POST /annotations/find: the sets are the caller's, the inputs those of
annotation_catalog.seen_sql. Contract: docs/design/data-pages.md, "Browsing annotations: the API".

The page people open first, the latest of some sets, is read in the order of an index (latest_ids). The others read every annotation of the sets once, then sort
them (found_sql) or count them (cells_sql). Figures: docs/todo/annotations.md, "Known limits".
"""
import datetime
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from . import catalog
from .annotation_catalog import ANNOTATION_COLUMNS, ANNOTATION_FROM, seen_sql, who_looks
from .annotations import AnnotationError
from .collection_contents import VERSION_SCOPE
from .file_kinds import kind_sql
from ..hybrid_cache import get_many, set_many
from ..search import escape_like

# what a region is: its type, and `whole`, an annotation about the whole input (no region)
TYPES = ('bbox', 'polygon', 'point', 'interval', 'lines', 'whole')
TYPE = "CASE WHEN a.region IS NULL THEN 'whole' ELSE coalesce(a.region ->> 'type', 'bbox') END"
# who made it isn't known: their account was deleted
NOBODY = 'none'

MAX_LABELS = 200
WEEKS = 26
# what took longer to count is kept (seconds), for this long at most
SLOW = 0.5
KEPT_FOR = 5 * 60

SORTS = ('recent', 'oldest', 'largest', 'smallest', 'label', 'input')
GROUPS = ('label', 'set', 'input')


# What each person says of a whole input in a set, all their labels together ("nothing to mark" is one), then the inputs on which they don't say the
# same. Notes without a label say nothing to compare. Those whose account was deleted are one person
DISAGREEING = """
  opinions AS (
    SELECT a.set_id, a.input_id, coalesce(a.created_by, 0) AS person, array_agg(DISTINCT l.label ORDER BY l.label) AS labels
    FROM annotations a CROSS JOIN LATERAL unnest(a.labels) AS l(label)
    WHERE a.deleted_at IS NULL AND a.region IS NULL AND a.set_id = ANY(CAST(:set_ids AS integer[])) {inputs}
    GROUP BY 1, 2, 3
  ),
  disagreeing AS MATERIALIZED (SELECT set_id, input_id FROM opinions GROUP BY 1, 2 HAVING min(labels) <> max(labels))
"""
DISAGREES = "{type} = 'whole' AND cardinality(a.labels) > 0 AND (a.set_id, a.input_id) IN (SELECT d.set_id, d.input_id FROM disagreeing d)"


@dataclass
class AnnotationFilters:
  """
  `set_ids`: the sets looked at. `chosen`: those filtered by, among them (None: no filter). `labels`: one of them, '' for those without any label.
  `by`: users' ids, None in it for people who left. `week`: a Monday. `tokens`: words that the labels, the description, the quote or the input's path
  have, all of them. `collection_version`: only on the inputs of this version of a collection. `annotation`: only this one. `disagree`: only what people said
  of a whole input when others said something else of it in the same set (DISAGREEING)
  """
  set_ids: Sequence[int] = ()
  chosen: Optional[Sequence[int]] = None
  labels: Sequence[str] = ()
  types: Sequence[str] = ()
  by: Optional[Sequence[Optional[int]]] = None
  week: Optional[datetime.date] = None
  tokens: Sequence[str] = ()
  folder: str = ''
  collection_version: Optional[int] = None
  annotation: Optional[int] = None
  disagree: bool = False
  params: Dict[str, Any] = field(default_factory=dict, init=False)

  def __post_init__(self):
    self.params = {
      "set_ids": list(self.set_ids), "chosen": list(self.chosen or []), "labels": [label for label in self.labels if label], "types": list(self.types),
      "by": [user_id for user_id in self.by or [] if user_id is not None], "week": self.week, "next_week": self.week and self.week + datetime.timedelta(days=7),
      "folder_like": f"{escape_like(self.folder)}/%", "collection_version": self.collection_version, "annotation": self.annotation,
      **{f"token_{i}": f"%{escape_like(token)}%" for i, token in enumerate(self.tokens)},
    }

  def conditions(self, type: str = TYPE, made: str = 'a.created_at') -> Dict[str, str]:
    """The filters that the page lists choices for, on annotations or on cells_sql's `cells`, whose columns `type` and `made` are"""
    answer = {}
    if self.chosen is not None:
      answer['set'] = "a.set_id = ANY(CAST(:chosen AS integer[]))"
    if self.labels:
      answer['label'] = ' OR '.join([
        *(["a.labels && CAST(:labels AS text[])"] if any(self.labels) else []), *(["cardinality(a.labels) = 0"] if '' in self.labels else []),
      ])
    if self.types:
      answer['type'] = f"{type} = ANY(CAST(:types AS text[]))"
    if self.by is not None:
      # never null: null AND ... would leave out what the other lists count
      answer['by'] = ' OR '.join(["coalesce(a.created_by = ANY(CAST(:by AS integer[])), false)", *(["a.created_by IS NULL"] if None in self.by else [])])
    if self.week is not None:
      answer['week'] = f"{made} >= CAST(:week AS timestamp) AND {made} < CAST(:next_week AS timestamp)"
    if self.disagree:
      answer['disagree'] = DISAGREES.format(type=type)
    return answer

  def only_sets_and_week(self) -> bool:
    return not self.conditions().keys() - {'set', 'week'} and not self.tokens and not self.inputs() and self.annotation is None

  def about(self) -> List[str]:
    """What all the annotations looked at have, whatever is counted"""
    clauses = ["a.deleted_at IS NULL", "a.set_id = ANY(CAST(:set_ids AS integer[]))"]
    if self.annotation is not None:
      clauses.append("a.id = CAST(:annotation AS bigint)")
    text = "concat_ws(' ', array_to_string(a.labels, ' '), a.description, a.region ->> 'quote', ti.full_path)"
    return clauses + [f"{text} ILIKE :token_{i} ESCAPE '\\'" for i in range(len(self.tokens))]

  def inputs(self) -> List[str]:
    clauses = []
    if self.folder:
      clauses.append(f"ti.{'full_path' if self.folder.startswith('/') or '://' in self.folder else 'path'} LIKE :folder_like ESCAPE '\\'")
    if self.collection_version is not None:
      # IS TRUE: the version is read once. Without it, PostgreSQL can look for each input in all the versions
      clauses.append("(ti.id IN (SELECT m.test_input_id FROM collection_members m WHERE m.version_id = CAST(:collection_version AS integer))) IS TRUE")
    return clauses


def clean_types(values: Sequence[str]) -> List[str]:
  if unknown := [value for value in values if value not in TYPES]:
    raise AnnotationError(f"`type` is one of: {', '.join(TYPES)}, not {unknown[0][:50]}")
  return list(dict.fromkeys(values))


def clean_week(value: Optional[str]) -> Optional[datetime.date]:
  """The Monday of the week that this day is in"""
  if not value:
    return None
  try:
    day = datetime.date.fromisoformat(value)
    # also that the week after exists
    day + datetime.timedelta(days=7)
    return day - datetime.timedelta(days=day.weekday())
  except (ValueError, OverflowError):
    raise AnnotationError("`week` is a day of it, like 2027-01-04") from None


def clean_choice(value: Optional[str], name: str, allowed: Sequence[str]) -> Optional[str]:
  if value and value not in allowed:
    raise AnnotationError(f"`{name}` is one of: {', '.join(allowed)}")
  return value or None


def found_sql(filters: AnnotationFilters, columns: str = 'a.input_id') -> str:
  """WITH found: these columns of the annotations that pass the filters, on the inputs that the project sees"""
  conditions = [f"({condition})" for condition in filters.conditions().values()]
  return f"""
    WITH {DISAGREEING.format(inputs='') + ',' if filters.disagree else ''}
    {seen_ctes(filters)},
    found AS (
      SELECT {columns} FROM annotations a JOIN seen ON seen.id = a.input_id {'JOIN test_inputs ti ON ti.id = a.input_id' if filters.tokens or 'ti.' in columns else ''}
      {catalog.where(filters.about() + conditions)}
    )
  """


def seen_ctes(filters: AnnotationFilters, input_ids: Optional[str] = None) -> str:
  """seen: those of `input_ids` (a query, else the inputs that have annotations in the sets) that the project sees. Asked once per input, not per annotation"""
  inputs = filters.inputs()
  input_ids = input_ids or f"""
    SELECT DISTINCT a.input_id FROM annotations a
    WHERE a.deleted_at IS NULL AND a.set_id = ANY(CAST(:set_ids AS integer[])) {'AND a.id = CAST(:annotation AS bigint)' if filters.annotation is not None else ''}
  """
  return f"""
    seen AS MATERIALIZED (
      SELECT here.input_id AS id FROM ({input_ids} OFFSET 0) here {'JOIN test_inputs ti ON ti.id = here.input_id' if inputs else ''}
      {catalog.where([*inputs, seen_sql('here.input_id')])}
    )
  """


def cells_sql(filters: AnnotationFilters) -> str:
  """
  WITH cells: how many annotations (`n`, the last made at `last`) each input has that all the lists of the summary count the same, whether they pass each of the
  `conditions` (`in_...`), and whether people disagree on them. Each list reads them all: detections imported by the hundred on each image are 4 times faster to
  count like this; when nothing is alike, it takes a fifth to two thirds longer
  """
  conditions = {**filters.conditions(type='a.type', made='a.day'), 'disagreeing': DISAGREES.format(type='a.type')}
  return f"""
    WITH {DISAGREEING.format(inputs='')},
    alike AS MATERIALIZED (
      SELECT a.input_id, a.set_id, a.labels, a.created_by, {TYPE} AS type, CAST(a.created_at AS date) AS day, count(*) AS n, max(a.created_at) AS last
      FROM annotations a {'JOIN test_inputs ti ON ti.id = a.input_id' if filters.tokens else ''} {catalog.where(filters.about())} GROUP BY 1, 2, 3, 4, 5, 6
    ),
    {seen_ctes(filters, 'SELECT DISTINCT alike.input_id FROM alike')},
    cells AS MATERIALIZED (SELECT a.* {''.join(f', ({condition}) AS in_{name}' for name, condition in conditions.items())} FROM alike a JOIN seen ON seen.id = a.input_id)
  """


def but(filters: AnnotationFilters, name: Optional[str] = None) -> str:
  """The filters on `cells`, without the one named: each list counts without its own"""
  return " AND ".join([f"cells.in_{other}" for other in filters.conditions() if other != name]) or "true"


# How large a region is, compared with its kind only: boxes and outlines first (pixels), then times (seconds), lines, and what has no size
SIZE_KIND = "CASE found.type WHEN 'bbox' THEN 0 WHEN 'polygon' THEN 0 WHEN 'interval' THEN 1 WHEN 'lines' THEN 2 ELSE 3 END"
SIZE = """CASE a.region ->> 'type'
    WHEN 'interval' THEN CAST(a.region ->> 'end' AS float) - CAST(a.region ->> 'start' AS float)
    WHEN 'lines' THEN CAST(a.region ->> 'last_line' AS float) - CAST(a.region ->> 'first_line' AS float)
    ELSE CAST(a.region ->> 'w' AS float) * CAST(a.region ->> 'h' AS float) END AS size"""
FULL_PATH = 'ti.full_path COLLATE "C" AS path'
RECENT = "found.created_at DESC, found.id DESC"
ORDERS = {
  'recent': RECENT,
  'oldest': "found.created_at, found.id",
  'largest': f"{SIZE_KIND}, found.size DESC NULLS LAST, found.id",
  'smallest': f"{SIZE_KIND}, found.size NULLS LAST, found.id",
  # its first label is its main one (webapp/src/inputs/picked.js, relabel)
  'label': f"found.label NULLS LAST, {RECENT}",
  'input': "found.path, found.input_id, found.id",
}
# the columns of `found` that these orders and groups read, besides those they all have
COLUMNS = {
  'largest': [f"{TYPE} AS type", SIZE],
  'smallest': [f"{TYPE} AS type", SIZE],
  'label': ["a.labels[1] AS label"],
  'input': [FULL_PATH],
}
# what tells groups apart, and their order: the most used labels first, sets and inputs by name
GROUPED = {
  'label': ("found.label", "found.label IS NULL, group_count DESC, found.label"),
  'set': ("found.set_id", "(SELECT s.name FROM annotation_sets s WHERE s.id = found.set_id), found.set_id"),
  'input': ("found.input_id", "found.path, found.input_id"),
}


def latest_ids(filters: AnnotationFilters, params: dict, oldest: bool, limit: int, offset: int) -> List[int]:
  """A page of the latest annotations of the sets, or of the oldest: the first ones of each set, in the order of ix_annotations_live_set_id_created_at"""
  order = lambda alias: f"{alias}.created_at, {alias}.id" if oldest else f"{alias}.created_at DESC, {alias}.id DESC"  # noqa: E731
  row = catalog.one_of(f"""
    SELECT ARRAY(
      SELECT first.id FROM unnest(CAST(:in_sets AS integer[])) AS s(id) CROSS JOIN LATERAL (
        SELECT a.id, a.created_at FROM annotations a
        {catalog.where(["a.set_id = s.id", "a.deleted_at IS NULL", *week_of(filters), seen_sql('a.input_id')])} ORDER BY {order('a')} LIMIT :upto
      ) first
      ORDER BY {order('first')} LIMIT :limit OFFSET :offset
    ) AS ids
  """, {**params, "limit": limit, "offset": offset, "upto": limit + offset}) or {}
  return row.get('ids') or []


def count_latest(filters: AnnotationFilters, params: dict) -> int:
  """How many annotations latest_ids goes through. It only reads its index"""
  row = catalog.one_of(f"""
    SELECT sum(here.n) AS total FROM (
      SELECT a.input_id, count(*) AS n FROM annotations a
      {catalog.where(["a.set_id = ANY(CAST(:in_sets AS integer[]))", "a.deleted_at IS NULL", *week_of(filters)])} GROUP BY a.input_id OFFSET 0
    ) here WHERE {seen_sql('here.input_id')}
  """, params) or {}
  return int(row.get('total') or 0)


def week_of(filters: AnnotationFilters) -> List[str]:
  return [condition for name, condition in filters.conditions().items() if name == 'week']


def sorted_page(filters: AnnotationFilters, params: dict, sort: str, group: Optional[str], limit: int, offset: int, with_total: bool) -> Tuple[List[Tuple[int, Optional[int]]], Optional[int]]:
  """([(id, how many its group has)], the total): a page of what the filters keep, all read then sorted"""
  columns = ["a.id", "a.input_id", "a.set_id", "a.created_at", *dict.fromkeys(COLUMNS.get(sort, []) + COLUMNS.get(group or '', []))]
  order, listed = ORDERS[sort], "SELECT found.*, CAST(NULL AS bigint) AS group_count FROM found"
  if group:
    key, by_group = GROUPED[group]
    # those without a label are a group: null equals nothing, not even null
    listed = f"""
      SELECT found.*, coalesce(groups.n, (SELECT unnamed.n FROM groups unnamed WHERE unnamed.key IS NULL)) AS group_count
      FROM found LEFT JOIN groups ON groups.key = {key}"""
    # the opinions on one input side by side, then those of another set
    order = f"{by_group}, {'found.set_id, ' if filters.disagree and group == 'input' else ''}{order}"
  row = catalog.one_of(f"""
    {found_sql(filters, ', '.join(columns))}
    {f", groups AS MATERIALIZED (SELECT {GROUPED[group][0]} AS key, count(*) AS n FROM found GROUP BY 1)" if group else ''}
    SELECT {'(SELECT count(*) FROM found)' if with_total else 'NULL'} AS total,
           ARRAY(SELECT ARRAY[found.id, found.group_count] FROM ({listed}) found ORDER BY {order} LIMIT :limit OFFSET :offset) AS page
  """, {**params, "limit": limit, "offset": offset}) or {}
  return [tuple(pair) for pair in row.get('page') or []], int(row.get('total') or 0) if with_total else None


def page_of_annotations(filters: AnnotationFilters, scope: Sequence[str], projects: Sequence[str], user_id: Optional[int], sort: str = 'recent', group: Optional[str] = None,
                        limit: int = 60, offset: int = 0, with_total: bool = True) -> dict:
  """
  {annotations, total}: a page of rows of ANNOTATION_COLUMNS, each with its input's columns (`ti_...`) and `group_count`, how many its group has. Ties are
  ordered by id: pages follow each other. `recent` is when they were made, not changed: what people fix stays where it was. `total`: None without `with_total`
  """
  if not filters.set_ids:
    return {"annotations": [], "total": 0 if with_total else None}
  catalog.no_jit()
  params = {**who_looks(scope, projects, user_id), **filters.params}
  # an index has them in this order
  if sort in ('recent', 'oldest') and not group and filters.only_sets_and_week():
    params["in_sets"] = [set_id for set_id in filters.set_ids if filters.chosen is None or set_id in filters.chosen]
    page = [(annotation_id, None) for annotation_id in latest_ids(filters, params, sort == 'oldest', limit, offset)]
    total = count_latest(filters, params) if with_total else None
  else:
    page, total = sorted_page(filters, params, sort, group, limit, offset, with_total)
  # apart, for those of the page only: what takes joins
  by_id = {} if not page else {r['id']: r for r in catalog.rows_of(f"""
    SELECT {ANNOTATION_COLUMNS}, ti.database AS ti_database, ti.path AS ti_path, ti.image_width AS ti_image_width, ti.image_height AS ti_image_height,
           ti.file_missing_since AS ti_file_missing_since
    {ANNOTATION_FROM} WHERE a.id = ANY(CAST(:ids AS bigint[]))
  """, {"ids": [annotation_id for annotation_id, _ in page]})}
  return {"annotations": [{**by_id[annotation_id], "group_count": count} for annotation_id, count in page if annotation_id in by_id], "total": total}


def summary(filters: AnnotationFilters, scope: Sequence[str], projects: Sequence[str], user_id: Optional[int], today: Optional[datetime.date] = None,
            label_query: str = '', rare_first: bool = False) -> dict:
  """
  {total, inputs, sets: [{id, count, inputs}], labels: [{label, count, inputs}], labels_total, unlabeled, types: [{type, count}], people: [{user_id, count}],
  weeks: [{week: its monday, count}], disagreements: {count, inputs}, last_at: when the last of those that match was made}, each list without its own filter. `labels`: MAX_LABELS at most, those that contain `label_query`, the most used first (`rare_first`: the least)
  """
  today = today or catalog.utcnow().date()
  first = today - datetime.timedelta(days=today.weekday() + 7 * (WEEKS - 1))
  answer: dict = {"total": 0, "inputs": 0, "sets": [], "labels": [], "labels_total": 0, "unlabeled": 0, "types": [], "people": [], "weeks": [], "disagreements": {"count": 0, "inputs": 0}, "last_at": None}
  if filters.set_ids:
    catalog.no_jit()
    count, inputs = "CAST(sum(cells.n) AS bigint) AS count", "count(DISTINCT cells.input_id) AS inputs"
    lists = {
      'sets': f"SELECT cells.set_id AS id, {count}, {inputs} FROM cells WHERE {but(filters, 'set')} GROUP BY cells.set_id",
      'labels': f"SELECT label, count, inputs FROM labeled ORDER BY count {'' if rare_first else 'DESC'}, label LIMIT {MAX_LABELS}",
      'types': f"SELECT cells.type, {count} FROM cells WHERE {but(filters, 'type')} GROUP BY cells.type ORDER BY 2 DESC, cells.type",
      'people': f"SELECT cells.created_by AS user_id, {count} FROM cells WHERE {but(filters, 'by')} GROUP BY cells.created_by ORDER BY 2 DESC, cells.created_by",
      'weeks': f"SELECT CAST(date_trunc('week', cells.day) AS date) AS week, {count} FROM cells WHERE cells.day >= CAST(:first_week AS date) AND {but(filters, 'week')} GROUP BY 1",
    }
    like = r"AND l.label ILIKE :label_like ESCAPE '\'" if label_query else ''
    row = catalog.one_of(f"""{cells_sql(filters)},
      labeled AS MATERIALIZED (
        SELECT l.label, {count}, {inputs} FROM cells CROSS JOIN LATERAL unnest(cells.labels) AS l(label) WHERE {but(filters, 'label')} {like} GROUP BY l.label
      )
      SELECT
        matching.count AS total, matching.inputs, matching.last_at,
        (SELECT count(*) FROM labeled) AS labels_total,
        (SELECT CAST(sum(cells.n) AS bigint) FROM cells WHERE cardinality(cells.labels) = 0 AND {but(filters, 'label')}) AS unlabeled,
        (SELECT json_build_object('count', coalesce(CAST(sum(cells.n) AS bigint), 0), 'inputs', count(DISTINCT cells.input_id)) FROM cells WHERE cells.in_disagreeing AND {but(filters, 'disagree')}) AS disagreements,
        {', '.join(f"(SELECT coalesce(json_agg(r), '[]') FROM ({query}) r) AS {name}" for name, query in lists.items())}
      FROM (SELECT {count}, {inputs}, max(cells.last) AS last_at FROM cells WHERE {but(filters)}) matching
    """, {**who_looks(scope, projects, user_id), **filters.params, "first_week": first, "label_like": f"%{escape_like(label_query)}%"}) or {}
    answer.update({key: value for key, value in row.items() if value is not None})
  by_week = {week['week']: week['count'] for week in answer['weeks']}
  mondays = [(first + datetime.timedelta(days=7 * i)).isoformat() for i in range(WEEKS)]
  return {**answer, "weeks": [{"week": monday, "count": by_week.get(monday, 0)} for monday in mondays]}


def kept_when_slow(count: Callable[[], dict], scope: Sequence[str], *asked) -> dict:
  """
  count(), or what it answered to the same question (`asked`) while no annotation, set nor input of the scope changed: catalog.facets_version and
  annotations_generation say so. What they don't see (who sees a collection) shows within KEPT_FOR. Only what's slow: elsewhere, nothing can be stale
  """
  key = f"annotations-summary:{list(scope)}:{asked}:{catalog.utcnow().date()}:{catalog.facets_version(scope) + catalog.annotations_generation()}"
  if key in (kept := get_many([key])):
    return kept[key]
  started = time.monotonic()
  answer = count()
  if time.monotonic() - started > SLOW:
    set_many({key: answer}, KEPT_FOR)
  return answer


def coverage(scope: Sequence[str], inputs: catalog.InputFilters, set_ids: Sequence[int], version: Optional[int] = None, by_kind: bool = False) -> dict:
  """
  {annotated, of, all_inputs, kinds}: how many inputs the Inputs page lists with these filters, or a version of a collection has, and how many of
  them have annotations in the sets. The others are those that it lists with `without_annotations`: the same filters, for the same count.
  `by_kind`: only the kinds of files that some of those annotated have, `kinds` ([]: that's all of them). `all_inputs`: of any kind
  """
  row = catalog.one_of(f"""
    WITH s AS ({catalog.scope_sql(scope) if version is None else VERSION_SCOPE}),
    with_some AS MATERIALIZED (SELECT DISTINCT a.input_id FROM annotations a WHERE a.deleted_at IS NULL AND a.set_id = ANY(CAST(:coverage_sets AS integer[]))),
    kinds AS (
      SELECT {kind_sql('ti.path') if by_kind else "'any'"} AS kind, count(*) AS inputs, count(with_some.input_id) AS annotated
      FROM {catalog.SCOPE_INPUTS} LEFT JOIN with_some ON with_some.input_id = ti.id
      {catalog.where(inputs.search() + inputs.narrow())} GROUP BY 1
    )
    SELECT json_agg(kinds) AS kinds FROM kinds
  """, {**catalog.query_params(scope, inputs), "coverage_sets": list(set_ids), "version_id": version}) or {}
  kinds = row.get('kinds') or []
  shown = [kind for kind in kinds if kind['annotated']] or kinds
  return {
    "annotated": sum(kind['annotated'] for kind in shown), "of": sum(kind['inputs'] for kind in shown), "all_inputs": sum(kind['inputs'] for kind in kinds),
    "kinds": sorted(kind['kind'] for kind in shown) if len(shown) < len(kinds) else [],
  }


def missing_files(filters: AnnotationFilters, scope: Sequence[str], projects: Sequence[str], user_id: Optional[int]) -> int:
  """How many of the inputs that these annotations are on have a file that the server found missing"""
  row = catalog.one_of(f"""{found_sql(filters)}
    SELECT count(*) AS missing FROM test_inputs ti WHERE ti.file_missing_since IS NOT NULL AND ti.id IN (SELECT found.input_id FROM found)
  """, {**who_looks(scope, projects, user_id), **filters.params}) or {}
  return int(row.get('missing') or 0)


def disagreements(input_ids: Sequence[int], set_ids: Sequence[int]) -> Dict[int, List[dict]]:
  """{input id: [{set_id, said: [{user_id: None when they left, labels}]}]}: the sets in which people don't say the same of the whole of it"""
  if not input_ids or not set_ids:
    return {}
  answer: Dict[int, List[dict]] = {}
  for row in catalog.rows_of(f"""
    WITH {DISAGREEING.format(inputs='AND a.input_id = ANY(CAST(:input_ids AS integer[]))')}
    SELECT o.input_id, o.set_id, json_agg(json_build_object('user_id', nullif(o.person, 0), 'labels', o.labels) ORDER BY o.person) AS said
    FROM opinions o JOIN disagreeing d ON d.set_id = o.set_id AND d.input_id = o.input_id GROUP BY o.input_id, o.set_id ORDER BY o.input_id, o.set_id
  """, {"input_ids": list(input_ids), "set_ids": list(set_ids)}):
    answer.setdefault(row['input_id'], []).append({"set_id": row['set_id'], "said": row['said']})
  return answer


def users_by_ids(user_ids: Sequence[int]) -> Dict[int, dict]:
  """{id: its columns as collections.user_of reads them}"""
  if not user_ids:
    return {}
  return {row['created_by_id']: row for row in catalog.rows_of("""
    SELECT u.id AS created_by_id, u.public_id AS created_by_public_id, u.user_name AS created_by_user_name, u.full_name AS created_by_full_name
    FROM users u WHERE u.id = ANY(CAST(:ids AS integer[]))
  """, {"ids": list(user_ids)})}
