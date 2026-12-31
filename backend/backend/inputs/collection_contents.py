"""
What's in a collection's version, for its page and the list of collections (docs/design/data-pages.md): its covers, a summary
that filters it, the inputs those filters keep, the batches that ran on it, and what differs between two versions.
The collections themselves are in catalog.py, with the Inputs page's filters and facets, that this reuses: a version's inputs
are a scope like a project's.
"""
import json
from typing import Any, Dict, List, Optional, Sequence, Tuple

from qaboard.input_folders import PICTURES, RAW, VIDEO_FILES
from . import annotation_catalog, catalog
from .catalog import InputFilters, rows_of, one_of, where

# What a file is, from its name: the web app's file_kind (webapp/src/inputs/api.js), with the images only the server shows.
# No extension: a folder (a scene with its frames), as databases hold very few files without one
KINDS = {
  'image': sorted(PICTURES | RAW | {'.svg', '.ico', '.apng', '.npy', '.hex', '.bayer'}),
  'video': sorted((VIDEO_FILES | {'.m4v'}) - {'.ts'}),
  'audio': ['.aac', '.aif', '.aiff', '.flac', '.m4a', '.mp3', '.oga', '.ogg', '.opus', '.wav', '.weba'],
  'text': ['.c', '.cc', '.cfg', '.conf', '.cpp', '.csv', '.diff', '.h', '.hpp', '.htm', '.html', '.ini', '.js', '.json', '.jsonl', '.log', '.md',
           '.ndjson', '.patch', '.py', '.sh', '.srt', '.toml', '.ts', '.tsv', '.txt', '.vtt', '.xml', '.yaml', '.yml'],
}
KIND_NAMES = (*KINDS, 'folder', 'other')


def extension_sql(path: str) -> str:
  return f"lower(substring({path} from '\\.[^./]+$'))"


def quoted(extensions: Sequence[str]) -> str:
  return ', '.join(f"'{e}'" for e in extensions)


def kind_sql(path: str) -> str:
  cases = " ".join(f"WHEN e.extension IN ({quoted(extensions)}) THEN '{kind}'" for kind, extensions in KINDS.items())
  return f"(SELECT CASE WHEN e.extension IS NULL THEN 'folder' {cases} ELSE 'other' END FROM (SELECT {extension_sql(path)} AS extension OFFSET 0) e)"


def is_kind_sql(path: str, kind: str) -> str:
  extension = extension_sql(path)
  if kind == 'folder':
    return f"{extension} IS NULL"
  if kind == 'other':
    return f"{extension} NOT IN ({quoted([e for extensions in KINDS.values() for e in extensions])})"
  return f"{extension} IN ({quoted(KINDS[kind])})"


def has_region_label(alias: str) -> str:
  return f"coalesce({alias}.region #> '{{annotation,labels}}', '[]') @> to_jsonb(CAST(:region_label AS text))"


NEVER_RUN = "NOT EXISTS (SELECT 1 FROM input_projects never WHERE never.test_input_id = {alias}.id AND never.project_id = ANY(:projects) AND never.runs > 0)"


class MemberFilters(InputFilters):
  """
  The Inputs page's filters, and a collection's: `kind` of file (KIND_NAMES), `never_run` in the projects, and `region_label`, a label the region
  itself has (the annotation it came from, as it was when it was saved)
  """
  def __init__(self, kind: Optional[str] = None, never_run: bool = False, region_label: Optional[str] = None, **filters):
    super().__init__(**filters)
    self.kind, self.never_run, self.region_label = kind or None, bool(never_run), region_label or None

  def params(self) -> dict:
    return {**super().params(), **({"region_label": self.region_label} if self.region_label else {})}

  def but(self, **changes) -> 'MemberFilters':
    own = {name: changes.pop(name, getattr(self, name)) for name in ('kind', 'never_run', 'region_label')}
    return MemberFilters(**own, **{**json.loads(self.key()), **changes})

  def in_files(self, alias: str = 'ti', missing: bool = True, reach: bool = True, origin: bool = True) -> List[str]:
    # every list of clauses has in_files: these are about the file too
    return super().in_files(alias, missing=missing, reach=reach, origin=origin) + self.in_version(alias)

  def in_version(self, alias: str) -> List[str]:
    clauses = []
    if self.kind:
      clauses.append(is_kind_sql(f"{alias}.path", self.kind))
    if self.never_run:
      clauses.append(NEVER_RUN.format(alias=alias))
    if self.region_label:
      clauses.append(f"EXISTS (SELECT 1 FROM collection_members labeled WHERE labeled.version_id = :version_id AND labeled.test_input_id = {alias}.id AND {has_region_label('labeled')})")
    return clauses

  def is_active(self) -> bool:
    return bool(self.tokens or self.folder or self.metadata or self.kind or self.never_run or self.region_label or self.missing != 'show'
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


def summary(version_id: int, projects: Sequence[str], filters: MemberFilters) -> dict:
  """
  What's in a version, among what the filters keep: each fact is counted without its own filter, so the others' values stay
  there to switch to, and numbers' histograms have the bins of the whole version. Counts are of inputs, but `members` and `regions`.
  `projects`: where its inputs' runs are counted.
  """
  params = params_of(version_id, projects, filters)
  facets = catalog.facets_of(VERSION_SCOPE, params, filters, memory=False, extent=VERSION_EXTENT if filters.is_active() else '')
  all_annotations = {"annotation_set": None, "label": None, "has_annotations": False}
  if hasattr(filters, 'without_annotations'):
    all_annotations['without_annotations'] = False
  def keeps(**changes) -> str:
    """Whether an input `m` passes the filters, but for some of them"""
    return " AND ".join(filters.but(**changes).narrow('m')) or "true"
  reads_meta = bool(filters.matches or filters.meta_keys)
  p = filters.prefix
  # each input once, with what it is and which filters it passes, then counts of them. `IN (...) IS TRUE`: hashed, whatever PostgreSQL
  # expects of these CTEs (a row: it would then read them again for each member)
  counts = one_of(f"""
    WITH s AS (
      SELECT test_input_id, count(*) AS members, count(region) AS regions, NULL::timestamp AS first_run_at FROM collection_members WHERE version_id = :version_id
      {f"AND {has_region_label('collection_members')}" if filters.region_label else ''} GROUP BY 1
    ),
    m AS MATERIALIZED (
      SELECT ti.id, ti.database, ti.path, {catalog.full_path_sql()} AS full_path, {catalog.metadata_sql() if reads_meta else "CAST(NULL AS jsonb)"} AS meta,
             ti.file_missing_since, ti.recorded_at, ti.file_created_at, ti.file_modified_at, s.members, s.regions
      FROM {catalog.SCOPE_INPUTS} {where(filters.search())}
    ),
    x AS MATERIALIZED (
      SELECT m.id, m.members, m.regions, {kind_sql('m.path')} AS kind, {NEVER_RUN.format(alias='m')} AS never_run,
             EXISTS (SELECT 1 FROM annotations a WHERE a.input_id = m.id AND a.deleted_at IS NULL AND a.set_id = ANY(CAST(:{p}_annotation_sets AS integer[]))) AS annotated,
             ({keeps()}) AS kept, ({keeps(kind=None)}) AS any_kind, ({keeps(never_run=False)}) AS any_runs, ({keeps(**all_annotations)}) AS any_annotations,
             ({keeps(label=None)}) AS any_label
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
  regions_there = has_regions(version_id)
  # the labels of its regions, without their own filter: the inputs that pass the others
  others = filters.but(region_label=None)
  region_labels = rows_of(f"""
    WITH m AS MATERIALIZED (
      SELECT ti.id, ti.database, ti.path, {catalog.full_path_sql()} AS full_path, {catalog.metadata_sql() if reads_meta else "CAST(NULL AS jsonb)"} AS meta,
             ti.file_missing_since, ti.recorded_at, ti.file_created_at, ti.file_modified_at
      FROM (SELECT DISTINCT test_input_id, NULL::timestamp AS first_run_at FROM collection_members WHERE version_id = :version_id AND region IS NOT NULL) {catalog.SCOPE_INPUTS}
      {where(others.search())}
    )
    SELECT l.label, count(*) AS count
    FROM (
      SELECT cm.region #> '{{annotation,labels}}' AS labels FROM collection_members cm
      WHERE cm.version_id = :version_id AND cm.region IS NOT NULL AND (cm.test_input_id IN (SELECT m.id FROM m {where(others.narrow('m'))})) IS TRUE
    ) r CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(r.labels) = 'array' THEN r.labels ELSE '[]' END) l(label)
    GROUP BY 1 ORDER BY count(*) DESC, l.label LIMIT {MAX_LABELS_LISTED}
  """, params) if regions_there else []
  types = rows_of("""
    SELECT coalesce(m.region ->> 'type', 'bbox') AS type, count(*) AS count FROM collection_members m WHERE m.version_id = :version_id AND m.region IS NOT NULL
    GROUP BY 1 ORDER BY count(*) DESC, 1
  """, params) if regions_there else []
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
    "region_types": [{"type": row['type'], "count": int(row['count'])} for row in types],
    "region_labels": counted(region_labels),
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
    WHERE {' AND '.join(['m.version_id = :version_id', *filters.search(), *filters.narrow('ti'), *([has_region_label('m')] if filters.region_label else [])])}"""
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


def last_runs(rows: Sequence[dict], projects: Sequence[str]) -> Dict[int, dict]:
  """{collection: {at, batch_id}}: the last batch of `projects` that ran on it. Two probes in the index per collection, more when other projects ran on it since"""
  refs = [(row['id'], ref) for row in rows for ref in ids_of(row)]
  if not refs:
    return {}
  last: Dict[int, dict] = {}
  for row in rows_of(f"""
    WITH RECURSIVE asked AS (
      SELECT id, ref, CAST(:newest AS integer) AS before, 1 AS wanted FROM unnest(CAST(:ids AS integer[]), CAST(:refs AS text[])) AS named(id, ref)
    ), {LAST_BATCHES}
    SELECT ran.id, b.id AS batch_id, b.latest_output_datetime, b.created_date FROM ran JOIN batches b ON b.id = ran.batch_id WHERE ran.here
  """, {"ids": [r[0] for r in refs], "refs": [r[1] for r in refs], "projects": list(projects), "newest": NEWEST, "looked_at": MAX_LOOKED_AT_FOR_LAST}):
    at = row['latest_output_datetime'] or row['created_date']
    known = last.get(row['id'])
    if at is not None and (known is None or at > known['at']):
      last[row['id']] = {"at": at, "batch_id": row['batch_id']}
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

# What says it's the same region (collections.REGION_PLACE)
PLACE = """concat_ws(',', CASE WHEN m.region ->> 'type' IN ('point', 'lines') THEN m.region ->> 'type' END, m.region ->> 'x', m.region ->> 'y', m.region ->> 'w', m.region ->> 'h', m.region ->> 'start', m.region ->> 'end',
  m.region ->> 'points', m.region ->> 'first_line', m.region ->> 'last_line')"""
SAID = "concat(m.region #>> '{annotation,labels}', '|', m.region #>> '{annotation,description}')"

DIFFERENCES = ('added', 'removed', 'moved', 'changed')
MAX_DIFFERENCES = 200


def compare_versions(before_id: int, after_id: int, limit: int = MAX_DIFFERENCES) -> dict:
  """
  {counts, added: [{input, region}], removed, moved: [{input, region, was}], changed}: from a version to another, the first `limit` of each.
  `moved`: the region of an annotation that is elsewhere now. `changed`: at the same place, with other labels or another description.
  """
  rows = rows_of(f"""
    WITH one AS (SELECT m.position, m.test_input_id AS input_id, {PLACE} AS place, {SAID} AS said, m.region FROM collection_members m WHERE m.version_id = :before),
    other AS (SELECT m.position, m.test_input_id AS input_id, {PLACE} AS place, {SAID} AS said, m.region FROM collection_members m WHERE m.version_id = :after)
    SELECT coalesce(other.input_id, one.input_id) AS input_id, one.position AS old_position, other.position, one.region AS was, other.region
    FROM one FULL JOIN other ON other.input_id = one.input_id AND other.place = one.place
    WHERE one.position IS NULL OR other.position IS NULL OR one.said <> other.said
    ORDER BY coalesce(other.position, one.position)
  """, {"before": before_id, "after": after_id})
  found: Dict[str, List[dict]] = {name: [] for name in DIFFERENCES}
  gone: Dict[tuple, List[dict]] = {}
  for row in rows:
    if row['position'] is None and (key := annotation_key(row['input_id'], row['was'])):
      gone.setdefault(key, []).append(row)
  moved_from = set()
  for row in rows:
    if row['position'] is None:
      continue
    if row['old_position'] is not None:
      found['changed'].append(row)
    elif (key := annotation_key(row['input_id'], row['region'])) and gone.get(key):
      old = gone[key].pop()
      moved_from.add(old['old_position'])
      found['moved'].append({**row, 'was': old['was']})
    else:
      found['added'].append(row)
  found['removed'] = [row for row in rows if row['position'] is None and row['old_position'] not in moved_from]
  listed = {name: items[:limit] for name, items in found.items()}
  inputs = {row['id']: row for row in rows_of("""
    SELECT ti.id, ti.public_id, ti.database, ti.path, ti.data, ti.file_missing_since, ti.image_width, ti.image_height FROM test_inputs ti WHERE ti.id = ANY(:ids)
  """, {"ids": sorted({row['input_id'] for items in listed.values() for row in items})})}
  return {
    "counts": {name: len(items) for name, items in found.items()},
    **{name: [{"input": inputs[row['input_id']], "region": row['was'] if name == 'removed' else row['region'],
               **({"was": row['was']} if name in ('moved', 'changed') else {})} for row in items if row['input_id'] in inputs]
       for name, items in listed.items()},
  }


def annotation_key(input_id: int, region: Any) -> Optional[tuple]:
  annotation = region.get('annotation') if isinstance(region, dict) else None
  return (input_id, str(annotation['id'])) if isinstance(annotation, dict) and annotation.get('id') is not None else None
