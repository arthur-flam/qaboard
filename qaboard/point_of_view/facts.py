"""
The facts a point of view is made from: small enough for one cheap call, and all it may mention.

`facts_of()` reads the server's comparison through qaboard/evidence.py (its numbers, its sign test, its new failures), and adds
what a list of medians doesn't say:
- **slices**: the runs that get worse have something in common the others don't have (a folder of inputs, a configuration);
- **hidden regressions**: a metric whose summary is the same or better, and that gets much worse on some runs;
- **runs that are gone**: the reference has runs that nothing here matches.
"""
import copy
import hashlib
import json
import math
import re
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .. import evidence
from ..evidence_base import Api, format_number, one_line, reference_ref, run_ref

# Relative changes up to this are small, like the web app's (small_change in webapp/src/selectors/attention.js)
SMALL_CHANGE = 0.002
# Times measured once move by themselves: QA-Board doesn't know by how much (docs/quality-ledger-plan.md)
SMALL_TIME_CHANGE = 0.10
TIME_UNITS = {'s', 'ms', 'us', 'µs', 'μs', 'ns', 'min', 'fps', 'req/s'}
TIME_NAME = re.compile(r'(^|_)(runtime|latency|duration|time|elapsed|throughput|goodput|fps)(_|$)', re.IGNORECASE)
# not about the results (automatic_metrics in webapp/src/defaultViews.js)
AUTOMATIC_METRICS = {'is_failed', 'compute_time'}
MAX_METRICS = 9
MAX_RUNS = 6
MAX_SLICES = 4


@dataclass
class MetricFacts:
  key: str
  label: str                       # short: "Overshoot"
  name: str                        # in full, once per text: "Edge overshoot (halos)"
  about: str                       # the project's description of the metric
  better: str                      # higher, lower
  main: bool                       # one of those the project summarizes its results with
  time: bool
  target: Optional[str]
  ref: str
  new: str
  change: str
  summary: str                     # better, worse, same: the summary's change, small changes are "same"
  aggregation: str
  compared: int
  better_runs: int
  worse_runs: int
  worst_change: Optional[str] = None    # of the run it gets worse on most
  worst_run: Optional[str] = None
  best_change: Optional[str] = None
  newly_missed: int = 0            # runs that met its target in the reference, and don't here
  newly_met: int = 0               # the other way
  mostly: Optional[str] = None     # the run, or the folder, where it's at least 3 times worse than on the others
  consistency: str = ''
  # how much it matters, to order them: not shown
  severity: float = 0.0
  gain: float = 0.0


@dataclass
class SliceFacts:
  """Runs that get worse on a metric together, when the others don't"""
  name: str
  metric: str
  worse_runs: int
  runs: int
  change: str                      # the median change of those that get worse in the slice
  elsewhere_worse: int
  elsewhere_runs: int


@dataclass
class RunFacts:
  alias: str                       # r1, r2...: how models name runs
  run_id: Any
  reference_run_id: Any
  name: str
  what: str
  new: bool = False                # crashed, or misses its targets, when its reference run doesn't


@dataclass
class Facts:
  project: str
  commit: str
  batch: str
  message: str
  reference: str
  reference_commit: Optional[str]
  status: str                      # complete, running, missing
  notes: List[str]
  runs: int
  unfinished: int
  failed: int
  new_failures: int
  misses: int
  new_misses: int
  new_miss_reasons: List[str]
  added: int                       # runs without a reference run
  removed: int                     # reference runs that nothing matches
  other_settings: int
  passed_after_retry: int
  metrics: List[MetricFacts] = field(default_factory=list)
  others_worse: int = 0            # metrics left out of `metrics`, that get worse on some runs
  slices: List[SliceFacts] = field(default_factory=list)
  first: List[RunFacts] = field(default_factory=list)

  def metric(self, key: str) -> Optional[MetricFacts]:
    return next((m for m in self.metrics if m.key == key), None)

  def run(self, alias: str) -> Optional[RunFacts]:
    return next((r for r in self.first if r.alias == alias), None)

  def fingerprint(self) -> str:
    """Changes when what we'd say may change. Who can't read the same results doesn't get the same one."""
    return hashlib.sha256(json.dumps(asdict(self), sort_keys=True, default=str).encode()).hexdigest()

  def as_text(self) -> str:
    """What models read. Everything here was computed by QA-Board, except names and the commit's message."""
    lines = [f"Runs: {self.runs}, compared with {quoted(self.reference)}."]
    if self.status == 'running':
      lines.append(f"PARTIAL: {self.unfinished} runs haven't finished.")
    lines += [f"Note: {note}" for note in self.notes]
    if self.failed:
      lines.append(f"Crashed: {self.failed}, of which {self.new_failures} didn't crash in the reference.")
    if self.misses:
      lines.append(f"Miss their targets (they ran, their result isn't good enough): {self.misses}, of which {self.new_misses} new."
                   + (f" New: {'; '.join(quoted(r) for r in self.new_miss_reasons)}." if self.new_miss_reasons else ''))
    if self.removed:
      lines.append(f"GONE: {self.removed} runs of the reference have no counterpart here.")
    if self.added:
      lines.append(f"New: {self.added} runs have no counterpart in the reference.")
    if self.other_settings:
      lines.append(f"{self.other_settings} runs are compared with a reference run of other settings: their changes may come from that.")
    if self.passed_after_retry:
      lines.append(f"{self.passed_after_retry} runs only passed after another attempt.")
    lines.append('')
    lines.append("Metrics (the project's main ones first; runs: better/worse of those compared):")
    for m in self.metrics:
      parts = [f"- {m.name}{f' ({m.label})' if m.label != m.name else ''}, {m.better} is better: {m.ref} -> {m.new} ({m.change}, {m.aggregation}); runs {m.better_runs}/{m.worse_runs} of {m.compared}"]
      if m.worst_change:
        parts.append(f"worst {m.worst_change}" + (f" on {m.worst_run}" if m.worst_run else '') + (f", mostly on {quoted(m.mostly)}" if m.mostly else ''))
      if m.best_change:
        parts.append(f"best {m.best_change}")
      if m.target:
        parts.append(f"target {m.target}" + (f", newly missed by {m.newly_missed}" if m.newly_missed else '') + (f", newly met by {m.newly_met}" if m.newly_met else ''))
      if m.time:
        parts.append("a measured time: it moves from run to run")
      if m.about:
        parts.append(f"about: {quoted(m.about)}")
      lines.append('; '.join(parts))
    if self.others_worse:
      lines.append(f"- {self.others_worse} other metrics, that aren't main ones, get worse on some runs")
    if self.slices:
      lines.append('')
      lines.append("Runs that get worse together, when others don't:")
      lines += [f"- {quoted(s.name)}: {s.metric} worse on {s.worse_runs} of {s.runs} (median {s.change}); elsewhere on {s.elsewhere_worse} of {s.elsewhere_runs}" for s in self.slices]
    if self.first:
      lines.append('')
      lines.append("Runs to look at first:")
      lines += [f"- {r.alias} {quoted(r.name)}: {r.what}" for r in self.first]
    lines.append('')
    lines.append("What the author wrote (a claim, not evidence):")
    lines.append(evidence.fenced(self.message or '(no message)'))
    return '\n'.join(lines)


def quoted(text: Any) -> str:
  """A name or a text from runs, on one line, that can't close its quotes"""
  return '"' + ' '.join(str(text).replace('"', "'").split())[:160] + '"'


def is_time(key: str, suffix: str) -> bool:
  return suffix.strip().lower() in TIME_UNITS or bool(TIME_NAME.search(key))


def in_units(info: Dict[str, Any]) -> bool:
  """Whether changes read in the metric's unit: a relative change of a dB or of a percentage says little"""
  suffix = (info.get('suffix') or '').strip()
  return info.get('change') == 'absolute' or suffix in ('dB', '%')


def number_text(value: Optional[float], info: Dict[str, Any]) -> str:
  """Like the web app's, and counts without decimals"""
  suffix, scale = info.get('suffix') or '', info.get('scale') or 1.0
  if isinstance(value, (int, float)) and math.isfinite(value) and float(value * scale).is_integer() and abs(value * scale) < 1e6 and not suffix:
    return str(int(value * scale))
  # 4.000% says no more than 4%
  return re.sub(r'(\.\d*?)0+(?!\d)', r'\1', format_number(value, suffix, scale)).replace('. ', ' ').replace('.%', '%')


def rounded(value: float) -> float:
  """Three digits are enough for a change"""
  return float(f"{value:.3g}") if math.isfinite(value) else value


def change_text(new: float, ref: float, info: Dict[str, Any]) -> str:
  """In the metric's unit where it's how people think (dB, percentages, counts), else relative"""
  suffix, scale = info.get('suffix') or '', info.get('scale') or 1.0
  delta = (new - ref) * scale
  if not suffix and float(new * scale).is_integer() and float(ref * scale).is_integer():
    return f"{int(delta):+d}"
  if in_units(info) or ref == 0:
    unit = ' pts' if suffix.strip() == '%' else suffix
    return f"{rounded(delta):+g}{unit}"
  relative = 100 * (new - ref) / abs(ref)
  if relative >= 900 and ref > 0:
    return f"×{new / ref:.3g}"
  return f"{relative:+.0f}%" if abs(relative) >= 10 else f"{relative:+.2g}%"


def size_of(new: float, ref: float, info: Dict[str, Any]) -> float:
  """How big a change is, to compare metrics: relative, capped. 1 dB is about 12% of an amplitude."""
  if (info.get('suffix') or '').strip() == 'dB':
    return min(3.0, abs(new - ref) * 0.12)
  if new > 0 and ref > 0:
    # five times faster is as big as five times slower: 80% less, and 400% more
    return min(3.0, abs(math.log(new / ref)))
  change = evidence.change_of(new, ref)
  return min(3.0, abs(change)) if change is not None else 0.0


def shown_size(change: 'Change', info: Dict[str, Any]) -> float:
  """What change_text() writes, to find the largest: 10 pts is more than 8 pts, whatever they were before"""
  delta = abs(change.new - change.ref)
  return delta if in_units(info) or change.ref == 0 else delta / abs(change.ref)


def attributes(test: Dict[str, Any]) -> List[str]:
  """What a run can share with others: the folders of its input, the input, its configurations"""
  path = str(test.get('test_input_path') or '')
  folders = path.split('/')[:-1]
  names = ['/'.join(folders[:i + 1]) + '/' for i in range(len(folders))]
  configs = [c for c in (test.get('configurations') or []) if isinstance(c, str)]
  # the words of its name: steady-high and bursty-high have "high" in common
  words = [w for w in re.split(r'[-_. ]+', path.split('/')[-1].rsplit('.', 1)[0]) if len(w) > 2 and not w.isdigit()]
  return [*names, *configs, path, *words]


@dataclass
class Change:
  test: Dict[str, Any]
  new: float
  ref: float
  gain: float      # > 0: better
  size: float


def changes_of(tests: Sequence[Dict[str, Any]], key: str, info: Dict[str, Any]) -> List[Change]:
  changes = []
  for test in tests:
    cell = (test.get('metrics') or {}).get(key) or {}
    gain = evidence.improvement(cell, bool(info['smaller_is_better']))
    if gain is None or test.get('is_failed'):
      continue
    changes.append(Change(test, cell['new'], cell['ref'], gain, size_of(cell['new'], cell['ref'], info)))
  return changes


def misses(value: float, info: Dict[str, Any]) -> bool:
  target = info.get('target')
  if not isinstance(target, (int, float)) or isinstance(target, bool):
    return False
  return value > target if info['smaller_is_better'] else value < target


def find_slices(changes: List[Change], threshold: float, key: str, info: Dict[str, Any]) -> List[Tuple[float, SliceFacts]]:
  worse = [c.gain < -threshold for c in changes]
  if not any(worse) or all(worse):
    return []
  members: Dict[str, List[int]] = {}
  for i, change in enumerate(changes):
    for name in dict.fromkeys(attributes(change.test)):
      members.setdefault(name, []).append(i)
  found = []
  for name, inside in members.items():
    outside = [i for i in range(len(changes)) if i not in set(inside)]
    if len(inside) < 2 or not outside:
      continue
    inside_worse, outside_worse = sum(worse[i] for i in inside), sum(worse[i] for i in outside)
    # fewer of them are enough when no other run gets worse, the more so when there are many
    enough = 0.75 if outside_worse else 0.5 if inside_worse < 4 else 0.25
    if inside_worse < 2 or inside_worse / len(inside) < enough or outside_worse / len(outside) > 0.25:
      continue
    ordered = sorted((changes[i] for i in inside if worse[i]), key=lambda c: c.gain)
    typical = ordered[(len(ordered) - 1) // 2]
    slice_ = SliceFacts(name=name, metric=info.get('label') or key, worse_runs=inside_worse, runs=len(inside),
                        change=change_text(typical.new, typical.ref, info), elsewhere_worse=outside_worse, elsewhere_runs=len(outside))
    coverage = inside_worse / sum(worse)
    # what has all the bad runs says more than what has only the worst of them
    found.append((coverage ** 2 * (inside_worse / len(inside) - outside_worse / len(outside)) * (1 + typical.size), slice_))
  return sorted(found, key=lambda f: -f[0])[:1]


def concentrated(worse: List[Change], index: Any) -> Optional[str]:
  """Where a metric gets much worse than on the other runs it gets worse on (largest first): an input, or a folder"""
  if len(worse) < 3:
    return None
  most = [c for c in worse if c.size * 3 >= worse[0].size]
  if len(most) == len(worse):
    return None
  if len(most) == 1:
    return evidence.test_name(most[0].test, index)
  shared = set(attributes(most[0].test)).intersection(*(attributes(c.test) for c in most[1:]))
  # the most precise thing they share, that the others don't
  only = [name for name in shared if not any(name in attributes(c.test) for c in worse if c not in most)]
  return max(only, key=len) if only else None


def remembering(api: Api) -> Api:
  """The same API, asked once for each thing: the comparison is read here and by evidence.compare()"""
  api = copy.copy(api)
  ask, answers = api.get, {}

  def get(path: str, params: Optional[Dict[str, Any]] = None) -> Any:
    key = (path, json.dumps(params or {}, sort_keys=True))
    if key not in answers:
      answers[key] = ask(path, params)
    return answers[key]
  api.get = get
  return api


def deciding_metrics(project: Dict[str, Any]) -> List[str]:
  """Like attention_metrics in webapp/src/selectors/attention.js: what the page orders runs by"""
  metrics = project.get('qatools_metrics') or {}
  default = metrics.get('default_metric')
  for keys in (metrics.get('summary_metrics'), metrics.get('main_metrics'), [default] if default else None):
    if usable := [k for k in keys or [] if k not in AUTOMATIC_METRICS]:
      return usable
  return []


def facts_of(api: Api, selection: evidence.Selection) -> Facts:
  api = remembering(api)
  data = evidence.compare(api, selection).data
  comparison, _ = evidence.fetch_comparison(api, selection)
  if data['reference'].get('batch') and (comparison.get('reference') or {}).get('id') != data['reference'].get('id'):
    # compare() fell back on the reference's CI runs: read the same
    selection = copy.copy(selection)
    selection.reference_label = data['reference']['batch']
    comparison, _ = evidence.fetch_comparison(api, selection)
  tests: List[Dict[str, Any]] = comparison.get('tests') or []
  index = evidence.tests_by_name(tests)
  project = api.project(selection.project)
  definitions = evidence.metric_definitions(project)
  main = deciding_metrics(project)
  commit, ref = data['commit'], data['reference']
  runs, ref_runs = commit.get('runs') or {}, ref.get('runs') or {}
  matched = {t['reference_id'] for t in tests if t.get('reference_id') is not None}
  complete = data['status'] == 'complete'
  # the page asks for the commit it compares with: people know it by its branch
  ref_name = str(ref.get('name') or 'its reference')
  if evidence.is_sha(ref_name):
    ref_name = str(ref.get('branch') or '').removeprefix('origin/') or ref_name[:8]

  facts = Facts(
    project=selection.project, commit=commit.get('id') or selection.commit, batch=selection.label,
    message=one_line(commit.get('message'), 160), reference=ref_name, reference_commit=ref.get('id'),
    status=data['status'], notes=[m for m in data['messages'] if not m.startswith('Some runs are still running')],
    runs=runs.get('total', len(tests)), unfinished=runs.get('pending', 0) + ref_runs.get('pending', 0),
    failed=data['failed'], new_failures=data['new_failures'], misses=data['missed'], new_misses=data['new_misses'],
    new_miss_reasons=list(dict.fromkeys(m['reason'] for m in data['misses'] if m['reference_missed'] is False))[:3],
    added=data['unmatched'], removed=max(0, ref_runs.get('total', 0) - len(matched)) if complete else 0,
    other_settings=data['mismatched'],
    passed_after_retry=sum((commit.get('reruns') or {}).get(k, 0) for k in ('after_failure', 'after_unfinished')),
  )

  infos = comparison.get('metrics') or {}
  worst_runs: Dict[Any, List[Tuple[float, str]]] = {}
  slices: List[Tuple[float, SliceFacts]] = []
  for row in data['metrics']:
    key, info = row['metric'], infos.get(row['metric']) or {}
    if row['smaller_is_better'] is None or key in AUTOMATIC_METRICS:
      continue
    changes = changes_of(tests, key, info)
    if not changes:
      continue
    time = is_time(key, info.get('suffix') or '')
    threshold = SMALL_TIME_CHANGE if time else SMALL_CHANGE
    worse = sorted((c for c in changes if c.gain < -threshold), key=lambda c: -c.size)
    better = sorted((c for c in changes if c.gain > threshold), key=lambda c: -c.size)
    newly_missed = [c for c in changes if misses(c.new, info) and not misses(c.ref, info) and c.gain < 0]
    newly_met = [c for c in changes if misses(c.ref, info) and not misses(c.new, info)]
    worst = max(worse, key=lambda c: shown_size(c, info)) if worse else None
    best = max(better, key=lambda c: shown_size(c, info)) if better else None
    fmt = lambda v: number_text(v, info)  # noqa: E731
    new, reference = row['new'], row['ref']
    change = evidence.change_of(new, reference)
    summary = 'same' if change is None or abs(change) <= threshold else 'better' if (change < 0) == row['smaller_is_better'] else 'worse'
    is_main = key in main or not main
    weight = (1.0 if is_main else 0.3) * (0.5 if time else 1.0)
    share = lambda some: math.sqrt(len(some) / len(changes))  # noqa: E731
    target = info.get('target')
    facts.metrics.append(MetricFacts(
      key=key, label=info.get('short_label') or info.get('label') or key, name=info.get('label') or key, about=one_line((definitions.get(key) or {}).get('description'), 110),
      better='lower' if row['smaller_is_better'] else 'higher', main=is_main, time=time,
      target=f"{'≤' if row['smaller_is_better'] else '≥'} {fmt(target)}" if isinstance(target, (int, float)) else None,
      ref=fmt(reference), new=fmt(new), change=change_text(new, reference, info) if new is not None and reference is not None else '-',
      summary=summary, aggregation=row['aggregation'] or 'median', compared=len(changes), better_runs=len(better), worse_runs=len(worse),
      worst_change=change_text(worst.new, worst.ref, info) if worst else None,
      best_change=change_text(best.new, best.ref, info) if best else None,
      newly_missed=len(newly_missed), newly_met=len(newly_met), mostly=concentrated(worse, index), consistency=row['consistency'],
      severity=weight * (worse[0].size * share(worse) + (1.0 if newly_missed else 0)) if worse else 0.0,
      gain=weight * (better[0].size * share(better) + (0.5 if newly_met else 0)) if better else 0.0,
    ))
    label = facts.metrics[-1].label
    for c in worse:
      worst_runs.setdefault(c.test['id'], []).append((weight * c.size, f"{label} {fmt(c.ref)} -> {fmt(c.new)} ({change_text(c.new, c.ref, info)})"))
    slices += [(score * weight, s) for score, s in find_slices(changes, threshold, key, {**info, 'label': label})]

  # what moves nowhere and isn't main says nothing. Of the others, what moved most, either way
  ordered = sorted((m for m in facts.metrics if m.main or m.worse_runs or m.better_runs), key=lambda m: (not m.main, -max(m.severity, m.gain)))
  facts.metrics, facts.others_worse = ordered[:MAX_METRICS], sum(1 for m in ordered[MAX_METRICS:] if m.worse_runs)
  facts.slices = [s for _, s in sorted(slices, key=lambda s: -s[0]) if any(m.label == s.metric for m in facts.metrics)][:MAX_SLICES]
  facts.first = first_runs(tests, index, data, worst_runs)
  for m in facts.metrics:
    m.worst_run = next((r.alias for r in facts.first if m.worst_change and f"{m.label} " in r.what and f"({m.worst_change})" in r.what), None)
  return facts


def first_runs(tests: List[Dict[str, Any]], index: Any, data: Dict[str, Any], worst_runs: Dict[Any, List[Tuple[float, str]]]) -> List[RunFacts]:
  """Crashes first, then missed targets, then what gets worse most. One run per kind before a second of the same"""
  by_ref = {str(run_ref(t)): t for t in tests}
  chosen: List[RunFacts] = []

  def add(test: Dict[str, Any], what: str, new: bool = False):
    if len(chosen) < MAX_RUNS and all(r.run_id != run_ref(test) for r in chosen):
      chosen.append(RunFacts(f"r{len(chosen) + 1}", run_ref(test), reference_ref(test), evidence.test_name(test, index), what, new))
  worse = sorted(worst_runs.items(), key=lambda w: -max(size for size, _ in w[1]))
  what_of = {id_: '; '.join(text for _, text in sorted(texts, key=lambda t: -t[0])[:3]) for id_, texts in worst_runs.items()}
  tests_by_id = {t['id']: t for t in tests}
  failures = sorted(data['failures'], key=lambda f: f['reference_failed'] is not False)
  for f in [f for f in failures if f['reference_failed'] is not True][:2]:
    add(by_ref[str(f['run_id'])], 'crashed' + ('' if f['reference_failed'] is False else ', no reference run'), f['reference_failed'] is False)
  for m in [m for m in data['misses'] if m['reference_missed'] is False][:2]:
    test = by_ref[str(m['run_id'])]
    add(test, '; '.join(filter(None, [f"now misses its target: {m['reason']}", what_of.get(test['id'])])), True)
  for id_, _ in worse[:MAX_RUNS]:
    add(tests_by_id[id_], what_of[id_])
  return chosen
