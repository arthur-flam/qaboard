"""
What a project measures and how its reference branch does, for its Quality page: the metrics of the latest finished CI
batch of that branch, with their value over its runs and how its code defines them. Design: docs/rfcs/metrics.md

Computed when people open the page, from at most MAX_RUNS runs: nothing is stored.
"""
import statistics
from collections import Counter
from typing import Any, Dict, Iterable, List, Optional

from qaboard.key_metrics import key_metrics, marked_metrics, chosen_metrics, with_key_metrics

from .compare import is_number

MAX_RUNS = 1000
# more, e.g. a metric per benchmark, don't make a table people read: the first ones, and how many there are
MAX_METRICS = 500
# a label with more values than this is free text: we only count them
MAX_VALUES = 20
MAX_VALUE_LENGTH = 100
# commits looked at to find a batch that finished
MAX_BATCHES = 20
# what the page says QA-Board picks when nobody chose
MAX_AUTOMATIC = 6


def describe_metric(key: str, values: List[Any], definition: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
  """
  A metric over the runs. kind: number (`value`, by the metric's aggregation), check (`value`: the share of runs that
  pass) or label (`values`: how many runs have each, null when it's free text). None when it's something else.
  """
  described = {'metric': key, 'definition': definition}
  numbers = [v for v in values if is_number(v)]
  if numbers:
    aggregation = (definition or {}).get('aggregation')
    aggregation = aggregation if aggregation in ('sum', 'average') else 'median'
    value = {'sum': sum, 'average': statistics.fmean, 'median': statistics.median}[aggregation](numbers)
    return {**described, 'kind': 'number', 'runs': len(numbers), 'aggregation': aggregation, 'value': value if is_number(value) else None}
  checks = [v for v in values if isinstance(v, bool)]
  if checks:
    return {**described, 'kind': 'check', 'runs': len(checks), 'value': sum(checks) / len(checks)}
  labels = [v for v in values if isinstance(v, str)]
  if labels:
    counts = Counter(labels)
    few = len(counts) <= MAX_VALUES and all(len(v) <= MAX_VALUE_LENGTH for v in counts)
    return {**described, 'kind': 'label', 'runs': len(labels), 'distinct': len(counts),
            'values': [{'value': value, 'runs': runs} for value, runs in counts.most_common()] if few else None}
  return None


def describe_metrics(runs: Iterable[Dict[str, Any]], metrics_config: Dict[str, Any]) -> Dict[str, Any]:
  """
  runs: the metrics of each run. metrics_config: the metrics file with those declared in code, without what the owners set.
  default_key: the metrics shown first when the owners don't choose, and who chose them: code, file or automatic.
  """
  by_key: Dict[str, List[Any]] = {}
  for metrics in runs:
    for key, value in (metrics if isinstance(metrics, dict) else {}).items():
      # is_failed has its own count
      if key != 'is_failed' and not key.startswith('.'):
        by_key.setdefault(key, []).append(value)
  definitions = metrics_config.get('available_metrics') or {}
  described = {key: metric for key, values in by_key.items() if (metric := describe_metric(key, values, definitions.get(key)))}
  resolved = with_key_metrics(metrics_config)
  order = [key for key in dict.fromkeys([*key_metrics(resolved, described), *key_metrics({'available_metrics': definitions}, described), *described])]
  # those chosen count even when no run has them: the page says it
  source, keys = ('code', marked_metrics(definitions)) if marked_metrics(definitions) \
            else ('file', chosen_metrics(metrics_config)) if chosen_metrics(metrics_config) \
            else ('automatic', key_metrics(metrics_config, described)[:MAX_AUTOMATIC])
  return {
    'metrics': [described[key] for key in order[:MAX_METRICS]],
    'total': len(described),
    'default_key': {'source': source, 'metrics': keys},
  }


def latest_batch(session, project_id: str, branch: Optional[str]):
  """The latest finished CI batch of the branch, else its latest with results, else the project's latest with results"""
  from sqlalchemy import or_
  from .models import Batch, CiCommit
  from .models.Batch import batches_stats
  batches = session.query(Batch).join(CiCommit, Batch.ci_commit_id == CiCommit.id).filter(CiCommit.project_id == project_id)
  on_branch = batches.filter(or_(CiCommit.branch == branch, CiCommit.branch == f'origin/{branch}'), Batch.label == 'default')
  for query, is_reference in [(on_branch, True), (batches, False)] if branch else [(batches, False)]:
    candidates = query.order_by(CiCommit.authored_datetime.desc(), Batch.id.desc()).limit(MAX_BATCHES).all()
    stats = batches_stats(session, [b.id for b in candidates])
    with_results = [b for b in candidates if stats.get(b.id, {}).get('valid_outputs')]
    finished = [b for b in with_results if not stats[b.id].get('pending_outputs')]
    for found in [*finished, *with_results][:1]:
      return found, is_reference
  return None, False


def metrics_recap(session, project_id: str) -> Dict[str, Any]:
  from .missed import declared_definitions
  from .models import Output, Project
  from .reference_branch import reference_branch_of
  project = session.get(Project, project_id)
  branch = reference_branch_of(project.data if project is not None else None)
  recap: Dict[str, Any] = {'project': project_id, 'branch': branch, 'batch': None}
  batch, is_reference = latest_batch(session, project_id, branch) if project is not None else (None, False)
  if batch is None:
    return {**recap, **describe_metrics([], {})}
  commit = batch.ci_commit
  # one more tells whether there are others
  rows = (session.query(Output.metrics)
          .filter(Output.batch_id == batch.id, Output.is_failed.isnot(True), Output.is_pending.isnot(True), Output.deleted.isnot(True))
          .order_by(Output.id).limit(MAX_RUNS + 1).all())
  file = next((data['qatools_metrics'] for data in (batch.data, commit.data, project.data) if isinstance((data or {}).get('qatools_metrics'), dict)), {})
  return {
    **recap,
    'batch': {
      'label': batch.label, 'commit': commit.hexsha, 'message': (commit.message or '').strip().split('\n')[0][:200], 'branch': commit.branch,
      'authored_datetime': commit.authored_datetime.isoformat() if commit.authored_datetime else None,
      'is_reference': is_reference, 'runs': min(len(rows), MAX_RUNS), 'more_runs': len(rows) > MAX_RUNS,
    },
    **describe_metrics([metrics for metrics, in rows[:MAX_RUNS]], {**file, 'available_metrics': declared_definitions(batch, commit)}),
  }
