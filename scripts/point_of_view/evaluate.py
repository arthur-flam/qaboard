#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["qaboard", "pyyaml>=6"]
#
# [tool.uv.sources]
# qaboard = { path = "../../", editable = true }
# ///
"""
Is a model's point of view on a commit better than the rules'? On the cases of cases/ (recorded from real runs of the stories in
examples/, or constructed), against the answers written in cases/expected.yaml before any was read.

  uv run scripts/point_of_view/evaluate.py                                      # the rules only, no gateway
  QABOARD_LLM_GATEWAY_URL=https://.../v1 QABOARD_LLM_GATEWAY_KEY=... \
    uv run scripts/point_of_view/evaluate.py --model <small> --model <larger> --repeat 3 --price <small>=0.10/0.40 [--json out.json]

Per writer:
- names it: the text says the thing that matters (every `names` of the case), its tone is right, and a right run to start with;
- false: it says one of the `false` things of the case, or calls broken results fine. For models, before the checks
  (what they'd say alone) and after (what people would see);
- refused: answers the checks refused: people see the rules' text instead;
- seconds and tokens per answer, and the dollars for 1000 commits, when --price says what a million tokens cost.

Regular expressions judge the texts: read the answers too (--show), they are short.
"""
import argparse
import json
import os
import re
import statistics
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import yaml

from qaboard.point_of_view.check import Refused, check_glance
from qaboard.point_of_view.gateway import Gateway, GatewayError
from qaboard.point_of_view.glance import MAX_TOKENS, messages_for, parse, worth_asking
from qaboard.point_of_view.rules import view_of
from replay import CASES, case_names, facts_of_case

EXPECTED = yaml.safe_load((CASES / 'expected.yaml').read_text())


def matches(pattern, text):
  return re.search(pattern, text, re.IGNORECASE) is not None


def judge(name, facts, view):
  """{named, false}, and why not"""
  expected, why = EXPECTED[name], []
  missing = [p for p in expected['names'] if not matches(p, view.text)]
  if missing:
    why.append(f"doesn't say {missing}")
  if view.tone not in expected['tone']:
    why.append(f"tone {view.tone}")
  runs = [facts.run(a) for a in view.start]
  if expected.get('start') and not any(r and matches(expected['start'], r.name) for r in runs):
    why.append("doesn't start with the right run")
  false = [p for p in expected.get('false', []) if matches(p, view.text)]
  if view.tone == 'fine' and 'fine' not in expected['tone']:
    false.append('calls it fine')
  return {'named': not why, 'false': bool(false), 'why': '; '.join([*why, *(f"FALSE: {f}" for f in false)])}


def ask(gateway, model, name):
  facts = facts_of_case(name)
  rules = view_of(facts)
  row = {'case': name, 'writer': model, 'asked': worth_asking(facts)}
  try:
    reply = gateway.chat(model, messages_for(facts), MAX_TOKENS)
  except GatewayError as e:
    return {**row, 'error': str(e)}
  row.update(input_tokens=reply.input_tokens, output_tokens=reply.output_tokens, seconds=reply.seconds, answer=reply.text)
  try:
    raw = parse(reply.text)
  except Refused as e:
    return {**row, 'refused': str(e), 'alone': {'named': False, 'false': False, 'why': str(e)}, 'shown': judge(name, facts, rules)}
  row['alone'] = judge(name, facts, raw)
  try:
    shown = check_glance(facts, rules, raw)
  except Refused as e:
    row['refused'], shown = str(e), rules
  return {**row, 'text': raw.text, 'shown': judge(name, facts, shown)}


def percent(rows, of):
  return f"{100 * sum(map(of, rows)) / len(rows):.0f}%" if rows else '-'


def table(rows, writers, prices):
  print("| writer | answers | names it, alone | names it, shown | false, alone | false, shown | refused | seconds (median, max) | tokens in/out | $ per 1000 commits |")
  print("|---|---|---|---|---|---|---|---|---|---|")
  for writer in writers:
    own = [r for r in rows if r['writer'] == writer]
    good = [r for r in own if 'error' not in r]
    line = [writer, f"{len(good)}" + (f" ({len(own) - len(good)} errors)" if len(good) < len(own) else '')]
    line += [percent(good, lambda r, w=w, k=k: r[w][k]) for k in ('named', 'false') for w in ('alone', 'shown')]
    if writer == 'rules' or not good:
      line += ['-', '0', '0', '0']
    else:
      seconds, tokens = [r['seconds'] for r in good], [statistics.mean(r[k] for r in good) for k in ('input_tokens', 'output_tokens')]
      cost = f"{(tokens[0] * prices[writer][0] + tokens[1] * prices[writer][1]) / 1000:.2f}" if writer in prices else '?'
      line += [percent(good, lambda r: 'refused' in r), f"{statistics.median(seconds):.1f}, {max(seconds):.1f}", f"{tokens[0]:.0f}/{tokens[1]:.0f}", cost]
    print(f"| {' | '.join(line)} |")


def main():
  parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  parser.add_argument('--model', action='append', default=[])
  parser.add_argument('--repeat', type=int, default=1, help="Answers per case and model: they vary")
  parser.add_argument('--price', action='append', default=[], metavar='MODEL=IN/OUT', help="Dollars per million tokens")
  parser.add_argument('--show', action='store_true', help="Print every text")
  parser.add_argument('--json', type=Path)
  args = parser.parse_args()
  names = case_names()
  rows = []
  for name in names:
    facts = facts_of_case(name)
    view = view_of(facts)
    judged = judge(name, facts, view)
    rows.append({'case': name, 'writer': 'rules', 'asked': worth_asking(facts), 'text': view.text, 'alone': judged, 'shown': judged})
  if args.model:
    gateway = Gateway(os.environ['QABOARD_LLM_GATEWAY_URL'], os.environ.get('QABOARD_LLM_GATEWAY_KEY'), timeout=60)
    # what the rules answer without a model (a batch still running) isn't asked
    asked = [n for n in names if facts_of_case(n).status == 'complete']
    with ThreadPoolExecutor(4) as pool:
      rows += pool.map(lambda job: ask(gateway, *job), [(m, n) for m in args.model for _ in range(args.repeat) for n in asked])

  prices = {m: tuple(map(float, p.split('/'))) for m, p in (price.rsplit('=', 1) for price in args.price)}
  for title, held_out in (('Cases the rules were written with', False), ('Held out', True)):
    print(f"\n{title}:\n")
    table([r for r in rows if bool(EXPECTED[r['case']].get('held_out')) == held_out], ['rules', *args.model], prices)
  for row in rows:
    problem = row.get('error') or '; '.join(filter(None, [row['alone']['why'], f"refused: {row['refused']}" if 'refused' in row else '']))
    if args.show or problem:
      print(f"\n{row['writer']} on {row['case']}{'' if row['asked'] else ' (not asked on the page)'}: {row.get('text', row.get('answer', ''))}" + (f"\n  -> {problem}" if problem else ''))
  if args.json:
    args.json.write_text(json.dumps(rows, indent=1, ensure_ascii=False))


if __name__ == '__main__':
  main()
