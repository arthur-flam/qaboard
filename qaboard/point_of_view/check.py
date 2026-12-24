"""
What a model's answer must pass before anyone sees it: else the rules' sentence shows (rules.py). In code, and strict: a
refused answer costs little, a wrong number costs the reader's trust.

- Each number is in the evidence, as written or rounded, and with the metric the sentence names it for.
- Each run and each quoted name is in the evidence.
- A metric isn't said to improve where no run improves, nor to get worse where none does.
- It doesn't call fine what the rules found broken, and it says when runs crash.
- It gives no verdict: whether a change can ship is the quality gate's to say, and people's.

What this can't check: whether an explanation is right ("draws halos around edges"), or what was seen in an image.
"""
import re
from typing import Iterable, List, Optional, Set

from .facts import Facts
from .rules import View

NUMBER = re.compile(r'(?<![\w.])([+\-−]?)(\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)')
WORDS = {word: n for n, word in enumerate('two three four five six seven eight nine ten eleven twelve'.split(), 2)}
# sizes we can't look up: "twice as slow"
RATIOS = re.compile(r'\b(twice|thrice|doubl\w+|tripl\w+|quadrupl\w+|half|halv\w+|third|quarter|tenfold|\w+-?fold|order of magnitude)\b', re.IGNORECASE)
VERDICTS = re.compile(r'\b(ship(ped|s|ping)?|mergeable?|merg(e|ing) (it|this)|to merge|approve[ds]?|approval|lgtm|quality gate|the gate|pass(es)? the gate|release it|block(ed|s|er|ing)?)\b', re.IGNORECASE)
MAX_LENGTH = 420


class Refused(Exception):
  """Why an answer isn't shown"""


def numbers_of(text: str) -> Set[float]:
  return {float(sign.replace('−', '-') + digits.replace(',', '')) for sign, digits in NUMBER.findall(text)}


def is_known(sign: str, digits: str, known: Iterable[float]) -> bool:
  """Whether a number is one of the known ones, as written or rounded to its digits"""
  digits = digits.replace(',', '')
  value, decimals = float(digits), len(digits.partition('.')[2])
  for number in known:
    # a sign must be right: "-5%" of a metric that went up isn't rounding
    if sign and number and (number < 0) != (sign != '+'):
      continue
    if abs(number) == value:
      return True
    # "7" isn't 7.4: with one digit, nearly every number would match one
    if len(digits.replace('.', '').lstrip('0')) >= 2 and round(abs(number), decimals) == value:
      return True
  return False


def check_numbers(text: str, evidence: str, what: str = "the evidence") -> None:
  known = numbers_of(evidence)
  for sign, digits in NUMBER.findall(text):
    if not is_known(sign, digits, known):
      raise Refused(f"{sign}{digits} isn't in {what}")
  for word in re.findall(r'\b[a-z]+\b', text.lower()):
    if word in WORDS and WORDS[word] not in known:
      raise Refused(f"\"{word}\" isn't in {what}")
  if match := RATIOS.search(text):
    raise Refused(f"\"{match.group(0)}\" can't be checked")


def names_of(facts: Facts) -> List[str]:
  """What an answer may name, the longest first"""
  names = {facts.reference, facts.project, *(r.name for r in facts.first), *(s.name for s in facts.slices)}
  names |= {n for m in facts.metrics for n in (m.key, m.label, m.name, m.mostly) if n}
  names |= {part for r in facts.first for part in re.split(r'[\s(),]+', r.name) if part}
  names |= {n.rstrip('/') for n in names}
  return sorted((n for n in names if n), key=len, reverse=True)


def mentions(text: str, name: str) -> bool:
  return re.search(rf'(?<!\w){re.escape(name)}(?!\w)', text, re.IGNORECASE) is not None


def without(text: str, names: Iterable[str]) -> str:
  for name in names:
    text = re.sub(rf'(?<!\w){re.escape(name)}(?!\w)', '…', text, flags=re.IGNORECASE)
  return text


def clauses(text: str) -> List[str]:
  return [c for c in re.split(r'(?<=[.;:!?])\s+|\s*,\s*(?:but|and|while|though)\s+|\s+(?:but|while|whereas)\s+', text) if c]


def check_metrics(facts: Facts, text: str) -> None:
  lines = facts.as_text().split("What the author wrote")[0].splitlines()
  names = names_of(facts)
  every = {id(m): [line for line in lines if mentions(line, m.label) or mentions(line, m.name)] for m in facts.metrics}
  # about no metric: how many runs, crashes, missed targets
  others = [line for line in lines if not any(line in about for about in every.values())]
  for clause in clauses(text):
    metrics = [m for m in facts.metrics if any(mentions(clause, n) for n in (m.label, m.name, m.key))]
    # a label inside another one: "Latency p99" is in "Latency p99.9"
    metrics = [m for m in metrics if not any(o is not m and m.label.lower() in o.label.lower() and mentions(clause, o.label) and
                                             not mentions(re.sub(re.escape(o.label), '…', clause, flags=re.IGNORECASE), m.label) for o in metrics)]
    if any(m.key == 'tests' for m in metrics) and re.search(r'\bfail', clause, re.IGNORECASE):
      # "tests fail" is about both of a test report's metrics
      metrics += [m for m in facts.metrics if m.key == 'failed' and m not in metrics]
    if not metrics:
      continue
    known = numbers_of('\n'.join(line for m in metrics for line in every[id(m)]))
    known_counts = known | numbers_of('\n'.join(others))
    bare = without(clause, names)
    for match in NUMBER.finditer(bare):
      sign, digits = match.groups()
      is_count = not sign and '.' not in digits and bare[match.end():match.end() + 1] != '%'
      if not is_known(sign, digits, known_counts if is_count else known):
        raise Refused(f"{sign}{digits} isn't about {', '.join(m.label for m in metrics)}")
    for word in re.findall(r'\b[a-z]+\b', bare.lower()):
      if word in WORDS and WORDS[word] not in known_counts:
        raise Refused(f"\"{word}\" isn't about {', '.join(m.label for m in metrics)}")
    if len(metrics) == 1:
      [m] = metrics
      if re.search(r'\b(improv\w+|better|gains?)\b', clause, re.IGNORECASE) and not re.search(r"\b(no|not|n't|without|worse)\b", clause) and not m.better_runs and m.summary != 'better':
        raise Refused(f"{m.label} didn't improve")
      if re.search(r'\b(worse|worsen\w*|regress\w*|degrad\w*)\b', clause, re.IGNORECASE) and not re.search(r"\b(no|not|n't|nothing|without|better)\b", clause) and not m.worse_runs:
        raise Refused(f"{m.label} didn't get worse")


def check_glance(facts: Facts, rules: View, answer: View) -> View:
  """The answer, with the runs it names by alias named for people. Raises Refused."""
  text = ' '.join(answer.text.split())
  if not text or len(text) > MAX_LENGTH:
    raise Refused("empty or too long")
  if re.search(r'https?:|www\.|[<>`*\[\]]', without(text, names_of(facts))):
    raise Refused("it isn't plain text")
  if match := VERDICTS.search(text):
    raise Refused(f"\"{match.group(0)}\": it gives a verdict")
  for alias in [*re.findall(r'\br\d+\b', text), *answer.start]:
    if facts.run(alias) is None:
      raise Refused(f"no run {alias}")
  text = re.sub(r'["“]?\b(r\d+)\b["”]?', lambda m: f'"{run.name if (run := facts.run(m.group(1))) else m.group(1)}"', text)
  names = names_of(facts)
  for quoted in re.findall(r'["“]([^"“”]+)["”]', text):
    if without(quoted, names).strip('… ,./()'):
      raise Refused(f"\"{quoted}\" isn't in the evidence")
  # the commit's message isn't evidence: its numbers are claims
  evidence = facts.as_text().split("What the author wrote")[0]
  check_numbers(without(text, names), evidence)
  check_metrics(facts, text)
  tests = facts.metric('tests')
  serious = facts.new_failures or facts.new_misses or facts.removed or (tests is not None and tests.worse_runs)
  if answer.tone not in ('look', 'mixed', 'fine') or (answer.tone == 'fine' and (rules.tone == 'look' or (rules.tone == 'mixed' and serious))):
    raise Refused(f"it says \"{answer.tone}\", the rules \"{rules.tone}\"")
  if facts.new_failures and not re.search(r'crash|fail|broke|break', text, re.IGNORECASE):
    raise Refused("it doesn't say that runs crash")
  if answer.tone == 'fine' and answer.start and rules.tone != 'fine':
    raise Refused("fine, and runs to look at")
  return View(answer.tone, text, list(dict.fromkeys(answer.start))[:3], rules.findings)


def refusal_of(check, *args) -> Optional[str]:
  try:
    check(*args)
  except Refused as e:
    return str(e)
  return None
