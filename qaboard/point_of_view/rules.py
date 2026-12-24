"""
The point of view without a model: what a reviewer who knows the usual traps would say from the facts, in this order.
Nothing to compare, a batch still running, new crashes, tests that are gone, what got worse (and where, and whether the
summary hides it), what it bought, else what got better, else nothing.

It always shows: a server without a model, a call that failed, an answer that was refused. So it says what matters by
itself, and `findings` are the details people open, each with the run to look at.
"""
import re
from dataclasses import dataclass, field
from typing import List, Optional

from .facts import Facts, MetricFacts, SliceFacts

# look: something got worse. mixed: worse and better. fine: better, or nothing moved. wait: not finished. unknown: no comparison
TONES = ('look', 'mixed', 'fine', 'wait', 'unknown')
MAX_START = 3


@dataclass
class Finding:
  text: str
  runs: List[str] = field(default_factory=list)   # the facts' aliases (r1...), the first is the one to open


@dataclass
class View:
  tone: str
  text: str
  start: List[str] = field(default_factory=list)
  findings: List[Finding] = field(default_factory=list)


def plural(count: int, noun: str, many: Optional[str] = None) -> str:
  return f"{count} {noun if count == 1 else many or noun + 's'}"


def runs_of(facts: Facts, m: MetricFacts, count: int) -> str:
  """"3 of 10 runs". A metric that only some runs have says so: "both runs" of 10 would read as all of them"""
  some = " that measure it" if m.compared < facts.runs - facts.failed - facts.added else ''
  if count == m.compared:
    return {1: "the only run" + (" that measures it" if some else ''), 2: "both runs" + some}.get(count, f"all {count} runs{some}")
  return f"{count} of {plural(m.compared, 'run')}{some}"


def slice_of(facts: Facts, m: MetricFacts) -> Optional[SliceFacts]:
  return next((s for s in facts.slices if s.metric == m.label), None)


def regressions(facts: Facts) -> List[MetricFacts]:
  worse = sorted((m for m in facts.metrics if m.worse_runs), key=lambda m: -m.severity)
  # counters beside what matters (a metric that isn't a main one) are for the details
  return [m for m in worse if m.main or not any(o.main for o in worse)]


def improvements(facts: Facts) -> List[MetricFacts]:
  better = sorted((m for m in facts.metrics if m.better_runs > m.worse_runs and m.summary != 'worse'), key=lambda m: -m.gain)
  # beside the main metrics, only what is large: a benchmark that takes half the time
  return [m for m in better if m.main] or [m for m in better if m.gain >= 0.1 and m.better_runs >= 0.75 * m.compared]


def is_only_noise(facts: Facts, m: MetricFacts) -> bool:
  """Times that move both ways, on a few runs, or beside what the project watches: nothing says it's the change"""
  if not m.time or m.newly_missed:
    return False
  return not m.main or m.worse_runs * 3 <= m.compared and not slice_of(facts, m) or m.better_runs * 2 >= m.worse_runs and m.severity < 0.35


def regression_text(facts: Facts, m: MetricFacts) -> str:
  s = slice_of(facts, m)
  by = f"up to {m.worst_change}" if m.worse_runs > 1 else str(m.worst_change)
  # QA-Board's own name for the failed tests of a test report (qaboard/junit.py)
  what = "Tests now fail" if m.key == 'failed' and m.better == 'lower' and m.newly_missed else f"{m.name} got worse"
  if s and not (s.runs == m.worse_runs == m.compared):
    where = ("both" if s.runs == 2 else f"all {s.runs}") if s.worse_runs == s.runs else f"{s.worse_runs} of the {s.runs}"
    elsewhere = " and nowhere else" if s.elsewhere_worse == 0 else f" and on {s.elsewhere_worse} of the {s.elsewhere_runs} others"
    text = f"{what} on {where} {clean(s.name)} runs{elsewhere} ({by})"
  else:
    text = f"{what} on {runs_of(facts, m, m.worse_runs)} ({by})"
  if m.mostly:
    text += f", most of all on {clean(m.mostly)}{'' if any(m.mostly == r.name for r in facts.first) or '/' in m.mostly else ' runs'}"
  if m.newly_missed and m.key != 'failed':
    text += f", and {plural(m.newly_missed, 'run')} now {'misses' if m.newly_missed == 1 else 'miss'} its target {m.target}"
  return text


def clean(name: str) -> str:
  return f'"{" ".join(name.split())[:60]}"'


def tests_text(facts: Facts) -> Optional[str]:
  """Fewer tests than in the reference: a suite goes green too when its failing tests are deleted"""
  tests, failed = facts.metric('tests'), facts.metric('failed')
  if tests is None or not tests.worse_runs or tests.better != 'higher':
    return None
  green = failed is not None and failed.new.split()[0] in ('0', '0.0')
  start = "No test fails, but fewer tests ran" if green else "Fewer tests ran"
  s = slice_of(facts, tests)
  return f"{start}: {tests.ref} → {tests.new}" + (f", all on {clean(s.name)}" if s and not s.elsewhere_worse else '')


def hidden(m: MetricFacts) -> bool:
  return m.summary != 'worse' and m.compared > 2


def names(metrics: List[MetricFacts], most: int = 2) -> str:
  shown = [m.label for m in metrics[:most]]
  if len(metrics) > most:
    return ', '.join(shown) + f" and {len(metrics) - most} more"
  return ' and '.join(shown)


def gain_text(facts: Facts, m: MetricFacts) -> str:
  if m.summary == 'better':
    return f"{m.label} improved ({m.change})"
  return f"{m.label} improved on {runs_of(facts, m, m.better_runs)} (up to {m.best_change})"


def capitalized(sentence: str) -> str:
  """But not names like mAP or p99"""
  first = sentence.split()[0]
  return sentence if any(c.isupper() or c.isdigit() for c in first[1:]) else sentence[0].upper() + sentence[1:]


def findings_of(facts: Facts) -> List[Finding]:
  found: List[Finding] = []
  new = [r.alias for r in facts.first if r.new]
  crashed = [r.alias for r in facts.first if r.what.startswith('crashed')]
  if facts.failed:
    found.append(Finding(f"{plural(facts.failed, 'run')} crashed" + (f", {facts.new_failures} of them not in {facts.reference}" if facts.reference_commit else ''), crashed))
  if facts.removed:
    found.append(Finding(f"{plural(facts.removed, 'run')} of {facts.reference} {'has' if facts.removed == 1 else 'have'} no counterpart here: removed, or renamed"))
  if text := tests_text(facts):
    found.append(Finding(text, runs_with(facts, 'tests')))
  # those of a metric are said with it, below
  if facts.new_misses and not any(m.newly_missed >= facts.new_misses for m in regressions(facts)[:4]):
    found.append(Finding(f"{plural(facts.new_misses, 'run')} now {'misses' if facts.new_misses == 1 else 'miss'} {'its' if facts.new_misses == 1 else 'their'} targets: {'; '.join(facts.new_miss_reasons)}",
                         [a for a in new if a not in crashed]))
  worse = [m for m in regressions(facts) if m.key != 'tests' or not tests_text(facts)]
  for m in worse[:4]:
    text = regression_text(facts, m)
    if hidden(m):
      text += f". The {aggregation_name(m)} doesn't show it: {m.ref} → {m.new}"
    if m.time and is_small(m):
      text += ". It's a measured time: run it again before trusting it"
    found.append(Finding(text, runs_with(facts, m.key)))
  for m in improvements(facts)[:3]:
    change = f"{m.ref} → {m.new} ({m.change})" if m.summary == 'better' else f"up to {m.best_change}"
    found.append(Finding(f"{m.name} improved on {runs_of(facts, m, m.better_runs)}: {change}" + (f". {plural(m.newly_met, 'run')} now {'meets' if m.newly_met == 1 else 'meet'} its target {m.target}" if m.newly_met else '')))
  if facts.others_worse:
    found.append(Finding(f"{plural(facts.others_worse, 'other metric')} got worse on some runs, none of the project's main ones"))
  if facts.added:
    found.append(Finding(f"{plural(facts.added, 'run')} {'has' if facts.added == 1 else 'have'} nothing to compare with in {facts.reference}"))
  if facts.other_settings:
    found.append(Finding(f"{plural(facts.other_settings, 'run')} {'is' if facts.other_settings == 1 else 'are'} compared with a run of other settings: changes may come from that"))
  if facts.passed_after_retry:
    found.append(Finding(f"{plural(facts.passed_after_retry, 'run')} only passed after another attempt"))
  return found


def is_small(m: MetricFacts) -> bool:
  """A time that noise could move that much: less than half as much again"""
  match = re.fullmatch(r'[+-](\d+)%', m.worst_change or '')
  return match is not None and int(match.group(1)) < 50


def aggregation_name(m: MetricFacts) -> str:
  return {'sum': 'total', 'mean': 'average'}.get(m.aggregation, m.aggregation)


def runs_with(facts: Facts, key: str) -> List[str]:
  """The runs to open about a metric, the worst first"""
  m = facts.metric(key)
  if m is None:
    return []
  aliases = [r.alias for r in facts.first if f"{m.label} " in r.what]
  return sorted(aliases, key=lambda a: a != m.worst_run)[:MAX_START]


def view_of(facts: Facts) -> View:
  findings = findings_of(facts)
  if facts.status == 'missing':
    return View('unknown', facts.notes[0] if facts.notes else "There is nothing to compare these results with.")
  if facts.status == 'running':
    text = f"Too early to say: {plural(facts.unfinished, 'run')} not finished."
    if facts.new_failures:
      text += f" So far, {plural(facts.new_failures, 'run')} crashed that didn't in {facts.reference}."
    return View('wait', text, [r.alias for r in facts.first if r.what.startswith('crashed')][:MAX_START], findings)
  if not facts.metrics and not facts.failed:
    return View('unknown', "These runs have no metrics in common with the reference: only their outputs can tell.", [], findings)

  worse = [m for m in regressions(facts) if not is_only_noise(facts, m)]
  noisy = [m for m in regressions(facts) if is_only_noise(facts, m)]
  better = improvements(facts)
  tests = tests_text(facts)
  sentences: List[str] = []
  start: List[str] = []
  if facts.new_failures:
    sentences.append(f"{plural(facts.new_failures, 'run')} {'crashes' if facts.new_failures == 1 else 'crash'} that worked in {facts.reference}.")
    start += [r.alias for r in facts.first if r.what.startswith('crashed')][:2]
  elif facts.failed and not facts.reference_commit:
    sentences.append(f"{plural(facts.failed, 'run')} crashed.")
  if tests:
    sentences.append(f"{tests}.")
    start += runs_with(facts, 'tests')[:1]
    worse = [m for m in worse if m.key != 'tests']
  if facts.removed:
    sentences.append(f"{plural(facts.removed, 'run')} of {facts.reference} {'is' if facts.removed == 1 else 'are'} gone.")
  if worse and len(sentences) < 2:
    first, others = worse[0], worse[1:]
    text = regression_text(facts, first)
    others = [m for m in others if m.severity >= 0.25 * first.severity]
    if others:
      text += f"; {names(others)} too"
    both_ways = first.better_runs >= first.worse_runs and not first.time
    if both_ways:
      text += f". {first.label} improved on {first.better_runs} others (up to {first.best_change})"
    if hidden(first):
      text += f"{', and' if both_ways else '. The'}{' the' if both_ways else ''} {aggregation_name(first)} hides {'both' if both_ways else 'it'}"
    sentences.append(text + '.')
    start += runs_with(facts, first.key)
  bad = bool(sentences)
  both_ways = bool(worse) and worse[0].better_runs >= worse[0].worse_runs and not worse[0].time
  # deleting the tests that fail isn't an improvement
  gains = [m for m in better if m not in worse and not (tests and m.key == 'failed')][:2]
  if gains and len(sentences) < 3:
    text = ' and '.join(gain_text(facts, m) for m in gains)
    if not bad:
      sentences.append(f"{text}{'' if facts.others_worse or any(m.worse_runs for m in facts.metrics) else ', and nothing got worse'}.")
    elif not facts.new_failures and not tests and worse and gains[0].gain > 2 * worse[0].severity:
      # what the change is about comes first
      sentences = [f"{text}.", *[f"But {s if s.split()[0].isupper() else s[0].lower() + s[1:]}" for s in sentences]]
    else:
      sentences.append(f"In exchange, {text}.")
  if noisy and not sentences:
    sentences.append(f"Nothing worth your time here: only {names(noisy)} moved, which looks like noise ({'measured times' if len(noisy) > 1 else 'a measured time'}).")
  if facts.new_misses and not any(m.newly_missed for m in worse[:1]) and len(sentences) < 3 and not tests:
    bad = True
    sentences.insert(0, f"{plural(facts.new_misses, 'run')} now {'misses its' if facts.new_misses == 1 else 'miss their'} targets.")
    start = [r.alias for r in facts.first if r.new][:1] + start
  if not sentences:
    sentences.append("Nothing worth your time here: no metric moved enough to matter." if not facts.failed else
                     f"Nothing new: the {plural(facts.failed, 'crash', 'crashes')} {'was' if facts.failed == 1 else 'were'} already in {facts.reference}.")
  if facts.other_settings and facts.other_settings * 2 >= facts.runs:
    sentences.append("Careful, most runs are compared with a run of other settings.")
  text = ' '.join(capitalized(s) for s in sentences)
  return View('mixed' if bad and (gains or both_ways) else 'look' if bad else 'fine', text, list(dict.fromkeys(start))[:MAX_START], findings)
