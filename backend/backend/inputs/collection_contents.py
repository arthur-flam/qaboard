"""
What's in a collection's version, for its page and the list of collections (docs/design/data-pages.md): its covers, a summary
that filters it, the inputs those filters keep, the batches that ran on it, and what differs between two versions.
The collections themselves are in catalog.py, with the Inputs page's filters and facets, that this reuses: a version's inputs
are a scope like a project's.
"""
import datetime
import json
from typing import Dict, List, Optional, Sequence, Tuple

from . import annotation_catalog, catalog
from .catalog import DIFFERENCES, InputFilters, rows_of, one_of, where
from .file_kinds import kind_sql

def has_region_label(alias: str) -> str:
  return f"coalesce({alias}.region #> '{{annotation,labels}}', '[]') @> to_jsonb(CAST(:region_label AS text))"


NEVER_RUN = "NOT EXISTS (SELECT 1 FROM input_projects never WHERE never.test_input_id = {alias}.id AND never.project_id = ANY(:projects) AND never.runs > 0)"


class MemberFilters(InputFilters):
  """
  The Inputs page's filters, and a collection's: `never_run` in the projects, and `region_label`, a label the region
  itself has (the annotation it came from, as it was when it was saved)
  """
  def __init__(self, never_run: bool = False, region_label: Optional[str] = None, **filters):
    super().__init__(**filters)
    self.never_run, self.region_label = bool(never_run), region_label or None

  def params(self) -> dict:
    return {**super().params(), **({"region_label": self.region_label} if self.region_label else {})}

  def but(self, **changes) -> 'MemberFilters':
    own = {name: changes.pop(name, getattr(self, name)) for name in ('never_run', 'region_label')}
    return MemberFilters(**own, **{**json.loads(self.key()), **changes})

  def in_files(self, alias: str = 'ti', missing: bool = True, reach: bool = True, origin: bool = True) -> List[str]:
    # every list of clauses has in_files: these are about the file too
    return super().in_files(alias, missing=missing, reach=reach, origin=origin) + self.in_version(alias)

  def in_version(self, alias: str) -> List[str]:
    clauses = []
    if self.never_run:
      clauses.append(NEVER_RUN.format(alias=alias))
    if self.region_label:
      # IN ... IS TRUE: hashed, of this version. EXISTS read the input's rows of all the versions, for each input
      clauses.append(f"({alias}.id IN (SELECT labeled.test_input_id FROM collection_members labeled WHERE labeled.version_id = :version_id AND {has_region_label('labeled')})) IS TRUE")
    return clauses

  def is_active(self) -> bool:
    return bool(self.tokens or self.folder or self.metadata or self.kinds or self.never_run or self.region_label or self.missing != 'show'
                or self.dates or self.search() or self.has_annotation_filters())


# The inputs of a version once each, as a scope of facets_of (catalog.scope_sql is a project's)
VERSION_SCOPE = """
  SELECT m.test_input_id, NULL::timestamp AS first_run_at, NULL::timestamp AS last_run_at, 0 AS runs, 0 AS fewest_runs, false AS hidden
  FROM (SELECT DISTINCT test_input_id FROM collection_members WHERE version_id = :version_id) m
"""
# The numbers of the whole version: their histograms keep their bins when filters change
VERSION_EXTENT = """
  SELECT im.key_id, min(d.number) AS min, max(d.number) AS max, bool_and(d.number = trunc(d.number)) AS integers
  FROM (SELECT DISTINCT im.key_id, im.value_id FROM collection_members cm JOIN input_metadata im ON im.test_input_id = cm.test_input_id WHERE cm.version_id = :version_id) im
  JOIN metadata_values d ON d.id = im.value_id WHERE d.number IS NOT NULL GROUP BY 1
"""

MAX_LABELS_LISTED = 200


def params_of(version_id: int, projects: Sequence[str], filters: MemberFilters) -> dict:
  return {**filters.params(), "version_id": version_id, "projects": list(projects)}


def counted(rows: Optional[Sequence[dict]]) -> List[dict]:
  return [{"label": row['label'], "count": int(row['count'])} for row in rows or []]


def has_regions(version_id: int) -> bool:
  return bool(rows_of("SELECT 1 AS found FROM collection_members WHERE version_id = :version_id AND region IS NOT NULL LIMIT 1", {"version_id": version_id}))


def files_sql(filters: MemberFilters, scope: str, more: str = '') -> str:
  """The inputs of a `scope` (s) that the search keeps, with what the other filters read of them"""
  return f"""
      SELECT ti.id, ti.database, ti.path, {catalog.full_path_sql()} AS full_path, {catalog.metadata_sql() if filters.matches or filters.meta_keys else "CAST(NULL AS jsonb)"} AS meta,
             ti.file_missing_since, ti.recorded_at, ti.file_created_at, ti.file_modified_at{more}
      FROM {scope} {where(filters.search())}"""


# What summary() lists, each counted without its own filter: {whether an input is counted in it: that filter}
WITHOUT: Dict[str, dict] = {
  "kept": {},
  "any_kind": {"kinds": ()},
  "any_runs": {"never_run": False},
  "any_label": {"label": None},
  "any_annotations": {"annotation_set": None, "label": None, "has_annotations": False, "without_annotations": False},
}


def counts_of(params: dict, filters: MemberFilters) -> dict:
  """
  {kinds: {kind: count}, members: [members, regions, inputs with regions], annotated: [inputs, those annotated], never_run, labels: [{label, count}]}.
  Each input once, with what it is and which filters it passes, then counts of them
  """
  p = filters.prefix
  passes = ", ".join(f"({' AND '.join(filters.but(**without).narrow('m')) or 'true'}) AS {name}" for name, without in WITHOUT.items())
  return one_of(f"""
    WITH s AS (
      SELECT test_input_id, count(*) AS members, count(region) AS regions, NULL::timestamp AS first_run_at FROM collection_members WHERE version_id = :version_id
      {f"AND {has_region_label('collection_members')}" if filters.region_label else ''} GROUP BY 1
    ),
    m AS MATERIALIZED ({files_sql(filters, catalog.SCOPE_INPUTS, ', s.members, s.regions')}),
    x AS MATERIALIZED (
      SELECT m.id, m.members, m.regions, {kind_sql('m.path')} AS kind, {NEVER_RUN.format(alias='m')} AS never_run,
             EXISTS (SELECT 1 FROM annotations a WHERE a.input_id = m.id AND a.deleted_at IS NULL AND a.set_id = ANY(CAST(:{p}_annotation_sets AS integer[]))) AS annotated,
             {passes}
      FROM m
    )
    SELECT
      (SELECT json_object_agg(k.kind, k.count) FROM (SELECT x.kind, count(*) AS count FROM x WHERE x.any_kind GROUP BY 1) k) AS kinds,
      (SELECT json_build_array(coalesce(sum(x.members), 0), coalesce(sum(x.regions), 0), count(*) FILTER (WHERE x.regions > 0)) FROM x WHERE x.kept) AS members,
      (SELECT json_build_array(count(*), count(*) FILTER (WHERE x.annotated)) FROM x WHERE x.any_annotations) AS annotated,
      (SELECT count(*) FROM x WHERE x.any_runs AND x.never_run) AS never_run,
      (SELECT coalesce(json_agg(l), '[]') FROM (
         SELECT l.label, count(DISTINCT x.id) AS count
         FROM x JOIN annotations a ON a.input_id = x.id AND a.deleted_at IS NULL AND a.set_id = ANY(CAST(:{p}_annotation_set_ids AS integer[]))
         {annotation_catalog.LABELS_OF}
         WHERE x.any_label AND x.annotated GROUP BY 1 ORDER BY count(DISTINCT x.id) DESC, l.label LIMIT {MAX_LABELS_LISTED}
       ) l) AS labels
  """, params) or {}


def region_labels_of(params: dict, filters: MemberFilters) -> List[dict]:
  """The labels of the regions, without their own filter: of the inputs that pass the others. `IN (...) IS TRUE`: hashed, whatever PostgreSQL expects of `m`"""
  others = filters.but(region_label=None)
  of_regions = f"(SELECT DISTINCT test_input_id, NULL::timestamp AS first_run_at FROM collection_members WHERE version_id = :version_id AND region IS NOT NULL) {catalog.SCOPE_INPUTS}"
  return rows_of(f"""
    WITH m AS MATERIALIZED ({files_sql(others, of_regions)})
    SELECT l.label, count(*) AS count
    FROM (
      SELECT cm.region #> '{{annotation,labels}}' AS labels FROM collection_members cm
      WHERE cm.version_id = :version_id AND cm.region IS NOT NULL AND (cm.test_input_id IN (SELECT m.id FROM m {where(others.narrow('m'))})) IS TRUE
    ) r CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(r.labels) = 'array' THEN r.labels ELSE '[]' END) l(label)
    GROUP BY 1 ORDER BY count(*) DESC, l.label LIMIT {MAX_LABELS_LISTED}
  """, params)


def region_types_of(version_id: int) -> List[dict]:
  return rows_of("""
    SELECT coalesce(m.region ->> 'type', 'bbox') AS type, count(*) AS count FROM collection_members m WHERE m.version_id = :version_id AND m.region IS NOT NULL
    GROUP BY 1 ORDER BY count(*) DESC, 1
  """, {"version_id": version_id})


def summary(version_id: int, projects: Sequence[str], filters: MemberFilters) -> dict:
  """
  What's in a version, among what the filters keep: each fact is counted without its own filter, so the others' values stay
  there to switch to, and numbers' histograms have the bins of the whole version. Counts are of inputs, but `members` and `regions`.
  `projects`: where its inputs' runs are counted.
  """
  params = params_of(version_id, projects, filters)
  facets = catalog.facets_of(VERSION_SCOPE, params, filters, memory=False, extent=VERSION_EXTENT if filters.is_active() else '')
  counts = counts_of(params, filters)
  regions_there = has_regions(version_id)
  among, annotated = counts.get('annotated') or (0, 0)
  members, regions, region_inputs = counts.get('members') or (0, 0, 0)
  kinds = counts.get('kinds') or {}
  return {
    "inputs": facets['total'],
    "members": int(members),
    "regions": int(regions),
    "region_inputs": int(region_inputs),
    "kinds": [{"kind": kind, "count": int(kinds[kind])} for kind in sorted(kinds, key=lambda k: (-kinds[k], k))],
    # the folders under the one they're all in (`location`), and how many are there directly
    "location": facets['location'],
    "here": facets['here'],
    "folders": facets['folders'],
    # like the Inputs page's
    "metadata": facets['metadata'],
    # `of`: the inputs looked at, without the annotations' filters
    "annotations": {"annotated": int(annotated), "of": int(among), "labels": counted(counts.get('labels'))},
    # of the whole version, whatever the filters: what code that reads it can meet
    "region_types": [{"type": row['type'], "count": int(row['count'])} for row in (region_types_of(version_id) if regions_there else [])],
    "region_labels": counted(region_labels_of(params, filters) if regions_there else []),
    "missing_files": facets['missing'],
    "never_run": int(counts.get('never_run') or 0),
  }


def filtered_members(version_id: int, projects: Sequence[str], filters: MemberFilters, limit: int = 100, offset: int = 0) -> dict:
  """catalog.members, of those the filters keep"""
  if not filters.is_active():
    return catalog.members(version_id, projects, (), limit, offset)
  params = {**params_of(version_id, projects, filters), "limit": limit, "offset": offset}
  # with a label of its region: these regions only, not the others of their input
  of_version = f"""FROM collection_members m JOIN test_inputs ti ON ti.id = m.test_input_id
    WHERE {' AND '.join(['m.version_id = :version_id', *filters.search(), *filters.but(region_label=None).narrow('ti'), *([has_region_label('m')] if filters.region_label else [])])}"""
  rows = rows_of(f"""
    SELECT m.position, m.region, m.total, {catalog.INPUT_COLUMNS.replace('s.runs', 'coalesce(s.runs, 0) AS runs')}
    FROM (SELECT m.position, m.region, m.test_input_id, count(*) OVER () AS total {of_version} ORDER BY m.position LIMIT :limit OFFSET :offset) m
    JOIN test_inputs ti ON ti.id = m.test_input_id
    LEFT JOIN LATERAL (
      SELECT min(ip.first_run_at) AS first_run_at, max(ip.last_run_at) AS last_run_at, sum(ip.runs)::int AS runs
      FROM input_projects ip WHERE ip.test_input_id = ti.id AND ip.project_id = ANY(:projects)
    ) s ON true
    ORDER BY m.position
  """, params)
  if rows or offset == 0:
    total = int(rows[0]['total']) if rows else 0
  else:
    total = int((one_of(f"SELECT count(*) AS total {of_version}", params) or {}).get('total') or 0)
  for row in rows:
    row.pop('total', None)
  return {"inputs": rows, "total": total, "missing": catalog.missing_members(version_id) if offset == 0 else None}


# The list of collections

MAX_COVERS = 6


def covers_of(collection_ids: Sequence[int], count: int) -> Dict[int, List[dict]]:
  """
  {collection: `count` members of its latest version}, in their order, spread over it: the first ones are often frames of one scene.
  A probe in the primary key per cover, whatever the collections' sizes.
  """
  if not collection_ids or count < 1:
    return {}
  covers: Dict[int, List[dict]] = {}
  for row in rows_of("""
    WITH latest AS (
      SELECT c.id, v.id AS version_id, v.size FROM collections c JOIN collection_versions v ON v.collection_id = c.id AND v.version = c.latest_version
      WHERE c.id = ANY(:ids)
    ),
    wanted AS (
      SELECT latest.id, latest.version_id, CASE WHEN latest.size <= :count THEN i ELSE (i::bigint * latest.size / :count)::int END AS position
      FROM latest CROSS JOIN generate_series(0, :count - 1) i WHERE i < latest.size
    )
    SELECT wanted.id AS collection_id, m.position, m.region, ti.id, ti.public_id, ti.database, ti.path, ti.file_missing_since, ti.image_width, ti.image_height
    FROM wanted JOIN collection_members m ON m.version_id = wanted.version_id AND m.position = wanted.position
    JOIN test_inputs ti ON ti.id = m.test_input_id
    ORDER BY wanted.id, m.position
  """, {"ids": list(collection_ids), "count": min(count, MAX_COVERS)}):
    covers.setdefault(row['collection_id'], []).append(row)
  return covers


# The batches that ran on a collection: its runs say it (qaboard/payloads.py RUN_DATA_FIELDS), and the index
# ix_outputs_collection_batch has only those that do. Their `collection_id` is the id the client got: integer or public
RAN_ON = "(outputs.data ->> 'collection_id')"


def ids_of(row: dict) -> List[str]:
  return [str(row['id']), *([row['public_id']] if row.get('public_id') else [])]


# The last batches that ran on what `asked(id, ref, before, wanted)` names, from the newest: a step is a probe of the index, for the next batch, whatever its
# number of runs. Those of other projects are looked at too (`here`: false), so it goes on until it found the ones wanted, or looked at :looked_at.
# Needs :projects and :looked_at
LAST_BATCHES = f"""
  ran(id, ref, wanted, batch_id, here, found, looked) AS (
    SELECT asked.id, asked.ref, asked.wanted, asked.before, FALSE, 0, 0 FROM asked
    UNION ALL
    SELECT ran.id, ran.ref, ran.wanted, next.batch_id, next.here, ran.found + next.here::int, ran.looked + 1
    FROM ran CROSS JOIN LATERAL (
      SELECT o.batch_id, COALESCE(c.project_id = ANY(:projects), FALSE) AS here
      FROM (SELECT outputs.batch_id FROM outputs WHERE {RAN_ON} = ran.ref AND outputs.batch_id < ran.batch_id ORDER BY outputs.batch_id DESC LIMIT 1) o
      LEFT JOIN batches b ON b.id = o.batch_id LEFT JOIN ci_commits c ON c.id = b.ci_commit_id
    ) next
    WHERE ran.found < ran.wanted AND ran.looked < :looked_at
  )"""
# past every batch's id
NEWEST = 2**31 - 1
# how many batches, with those of the projects people don't look from, are looked at for a page of them, and for the last one of each collection
MAX_BATCHES_LOOKED_AT = 1000
MAX_LOOKED_AT_FOR_LAST = 10_000


def last_runs(rows: Sequence[dict], projects: Sequence[str]) -> Dict[int, datetime.datetime]:
  """{collection: when the last batch of `projects` ran on it}. Two probes in the index per collection, more when other projects ran on it since"""
  refs = [(row['id'], ref) for row in rows for ref in ids_of(row)]
  if not refs:
    return {}
  last: Dict[int, datetime.datetime] = {}
  for row in rows_of(f"""
    WITH RECURSIVE asked AS (
      SELECT id, ref, CAST(:newest AS integer) AS before, 1 AS wanted FROM unnest(CAST(:ids AS integer[]), CAST(:refs AS text[])) AS named(id, ref)
    ), {LAST_BATCHES}
    SELECT ran.id, b.latest_output_datetime, b.created_date FROM ran JOIN batches b ON b.id = ran.batch_id WHERE ran.here
  """, {"ids": [r[0] for r in refs], "refs": [r[1] for r in refs], "projects": list(projects), "newest": NEWEST, "looked_at": MAX_LOOKED_AT_FOR_LAST}):
    at = row['latest_output_datetime'] or row['created_date']
    if at is not None:
      last[row['id']] = max(at, last.get(row['id'], at))
  return last


# runs of a batch read for their status and version: past it, `more` says there are others
MAX_BATCH_RUNS = 2000


def batches_on(row: dict, projects: Sequence[str], limit: int = 10, before: Optional[int] = None) -> Tuple[List[dict], Optional[int]]:
  """
  (the last batches of `projects` that ran on the collection, the newest first, the `before` of the next ones or None). They come with their
  commit, and of their runs on it (a batch can have others): how many, by status, and on which versions. `before`: a batch's id, those from before
  it. There can be next ones and few here, or none: we stop looking when many batches of other projects ran on it.
  """
  refs, looked_at = ids_of(row), MAX_BATCHES_LOOKED_AT
  ran = rows_of(f"""
    WITH RECURSIVE asked AS (SELECT 0 AS id, ref, CAST(:before AS integer) AS before, CAST(:wanted AS integer) AS wanted FROM unnest(CAST(:refs AS text[])) AS named(ref)),
    {LAST_BATCHES}
    SELECT batch_id, here, looked = :looked_at AND found < wanted AS stopped FROM ran WHERE here OR looked = :looked_at
  """, {"refs": refs, "projects": list(projects), "before": NEWEST if before is None else before, "wanted": limit + 1, "looked_at": looked_at})
  # an id of the collection may have been looked for further than the other: what's before where one stopped is for the next page
  stopped = max((r['batch_id'] for r in ran if r['stopped']), default=None)
  found = sorted({r['batch_id'] for r in ran if r['here'] and (stopped is None or r['batch_id'] >= stopped)}, reverse=True)
  ids = found[:limit]
  following = ids[-1] if len(found) > limit else stopped
  if not ids:
    return [], following
  return rows_of(f"""
    SELECT b.id, b.public_id, b.label, b.created_date, b.latest_output_datetime, b.user_name, c.project_id, c.hexsha, c.branch, c.message, c.committer_name, r.*
    FROM batches b JOIN ci_commits c ON c.id = b.ci_commit_id CROSS JOIN LATERAL (
      SELECT count(*) AS runs, count(*) FILTER (WHERE o.is_pending) AS pending, count(*) FILTER (WHERE o.is_failed AND o.is_pending IS NOT TRUE) AS failed,
             count(*) FILTER (WHERE o.deleted) AS deleted, array_agg(DISTINCT o.version) FILTER (WHERE o.version IS NOT NULL) AS versions
      FROM (
        SELECT outputs.is_pending, outputs.is_failed, outputs.deleted, outputs.data ->> 'collection_version' AS version FROM outputs
        WHERE outputs.batch_id = b.id AND {RAN_ON} = ANY(CAST(:refs AS text[])) LIMIT {MAX_BATCH_RUNS}
      ) o
    ) r
    WHERE b.id = ANY(CAST(:ids AS integer[])) ORDER BY b.id DESC
  """, {"refs": refs, "ids": ids}), following


# What two versions don't have in common

MAX_DIFFERENCES = 200


def compare_versions(before_id: int, after_id: int, limit: int = MAX_DIFFERENCES) -> dict:
  """
  {counts, added: [{input, region}], removed, moved: [{input, region, was}], changed}: from a version to another (catalog.differences), the first `limit` of
  each. Only the regions of those are read: an outline's has up to 1,000 points.
  """
  places = catalog.members_by_place([before_id, after_id])
  found = catalog.differences(places[before_id], places[after_id])
  listed = {name: found[name][:limit] for name in DIFFERENCES}
  asked = [(version_id, position) for items in listed.values() for item in items for version_id, position in zip((before_id, after_id), item) if position is not None]
  members = {(row['version_id'], row['position']): row for row in rows_of("""
    SELECT m.version_id, m.position, m.region, m.test_input_id FROM unnest(CAST(:versions AS integer[]), CAST(:positions AS integer[])) AS asked(version_id, position)
    JOIN collection_members m ON m.version_id = asked.version_id AND m.position = asked.position
  """, {"versions": [version_id for version_id, _ in asked], "positions": [position for _, position in asked]})}
  inputs = {row['id']: row for row in rows_of("""
    SELECT ti.id, ti.public_id, ti.database, ti.path, ti.data, ti.file_missing_since, ti.image_width, ti.image_height FROM test_inputs ti WHERE ti.id = ANY(:ids)
  """, {"ids": sorted({row['test_input_id'] for row in members.values()})})}
  def said(old: Optional[int], new: Optional[int]) -> dict:
    was, now = members.get((before_id, old), {}), members.get((after_id, new), {})
    member = now or was
    return {"input": inputs[member['test_input_id']], "region": member['region'], **({"was": was['region']} if was and now else {})}
  return {"counts": {name: len(items) for name, items in found.items()}, **{name: [said(*item) for item in items] for name, items in listed.items()}}
