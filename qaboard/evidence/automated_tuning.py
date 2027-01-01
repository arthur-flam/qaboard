"""
What an automated tuning found (`qa optimize`, `qaboard.tune()`), for `tuning_results` (runs.py): its evaluations, the best first, what it
compares them with, its limits, and how it goes. Each evaluation is a run of the batch that people don't see (`optim_iteration`). What
each field is: docs/design/auto-tuning.md.
"""
import json
from typing import Any, Dict, List, Optional

from .answers import Selection, setting_text
from .base import Answer, Api, EvidenceError, MAX_ITEMS, code, format_number, one_line

STATUS = {
  'running': 'it is still running', 'done': 'it ended', 'stopped_early': 'it stopped early, without improvement for a while',
  'interrupted': 'it was interrupted: running it again continues it', 'failed': 'it failed',
}
# a curve's values: in full only for the best evaluation
MAX_LIST = 6


def is_evaluation(output: Dict[str, Any]) -> bool:
  return output.get('output_type') == 'optim_iteration' and not output.get('deleted')


def _short(value: Any) -> str:
  return f"[{len(value)} values]" if isinstance(value, list) and len(value) > MAX_LIST else setting_text(value)


def automated_results(api: Api, selection: Selection, batch_data: Dict[str, Any], evaluations: List[Dict[str, Any]], definitions: Dict[str, Any],
                      metrics: Optional[List[str]] = None, top: int = 10) -> Answer:
  from .runs import describe_metric, numbers_of
  config = batch_data.get('optimization_config') or {}
  objective: Dict[str, Dict[str, Any]] = config.get('objective') or {}
  constraints: Dict[str, Dict[str, Any]] = config.get('constraints') or {}
  # the scores as they are now: the objective may have changed since the evaluation ran
  rescored = batch_data.get('optimization_scores') or {}
  space = [p for p in config.get('search_space') or [] if isinstance(p, dict) and p.get('name')]
  names = [p['name'] for p in space] or list(dict.fromkeys(k for e in evaluations for k in e.get('extra_parameters') or {}))
  rows: List[Dict[str, Any]] = []
  for e in evaluations:
    values, said = numbers_of(e.get('metrics')), (e.get('data') or {}).get('tuning') or {}
    number = int(values.pop('iteration', 0))
    score = {**said, **(rescored.get(str(number)) or {})}
    objective_value = score.get('objective', values.pop('objective', None))
    failed = bool(e.get('is_failed')) or objective_value is None
    rows.append({
      'iteration': number, 'params': {n: (e.get('extra_parameters') or {}).get(n) for n in names}, 'baseline': bool(said.get('baseline')),
      'runs': 1, 'failed': int(failed), 'unfinished': 0, 'missed': 0, 'tests': 1, 'metrics': {**({} if failed else {'objective': objective_value}), **values},
      'within_limits': score.get('feasible', True) is not False, 'over': sum((score.get('violations') or {}).values()), 'why_failed': said.get('failure'),
    })
  for row in rows:
    if row['baseline']:
      # it ran without them: what they are in the code, when the project says
      row['params'] = {p['name']: p.get('value') for p in space}
  ranked = sorted((r for r in rows if not r['failed']), key=lambda r: (not r['within_limits'], r['over'], r['metrics']['objective'], r['iteration']))
  for i, row in enumerate(ranked, 1):
    row['rank'] = i
  failed = [r for r in rows if r['failed']]
  status = batch_data.get('optimization_status')
  link = api.page(selection.project, 'commit', selection.commit, batch=selection.label, selected_views='tuning-analysis')
  if not ranked:
    why = batch_data.get('optimization_error') or next((r['why_failed'] for r in reversed(failed) if r['why_failed']), None)
    raise EvidenceError(f"The automated tuning {selection.label} has no evaluation that worked yet ({len(failed)} failed{': ' + one_line(str(why), 300) if why else ''}). "
                        f"Status: {STATUS.get(str(status), 'unknown')}. {link}")
  best, baseline = ranked[0], next((r for r in ranked if r['baseline']), None)
  measured = list(dict.fromkeys(m for r in ranked for m in r['metrics'] if m != 'objective'))
  order = [m for m in dict.fromkeys([*(metrics or []), *objective, *constraints, *measured]) if m in measured][:6]
  infos: List[Dict[str, Any]] = [{'metric': 'objective', 'label': 'Change', 'suffix': '%', 'scale': 100.0, 'smaller_is_better': True, 'direction_guessed': False, 'target': None, 'aggregation': 'mean'},
           *(describe_metric(definitions, m) for m in order)]
  for info in infos[1:]:
    goal = (objective.get(info['metric']) or {}).get('goal')
    if goal in ('min', 'max'):
      info.update(smaller_is_better=goal == 'min', direction_guessed=False)

  shown = lambda row, info: format_number(row['metrics'].get(info['metric']), info['suffix'], info['scale'])
  goal_text = lambda metric, o: f"{code(metric)} {'close to ' + str(o.get('target')) if o.get('goal') == 'target' else o.get('goal')}" + (f" (weight {o['weight']:g})" if o.get('weight') not in (None, 1) else '')
  limit_text = lambda metric, c: f"{code(metric)} " + ' and '.join(f"{sign} {c[k]:g}" for k, sign in (('min', '≥'), ('max', '≤')) if c.get(k) is not None)
  lines = [f"## Automated tuning of {selection.project} {selection.commit[:8]} (label `{selection.label}`): {len(rows)} evaluations of {batch_data.get('iterations') or '?'}, {STATUS.get(str(status), 'status unknown')}"]
  if selection.chosen:
    lines.append(f"Commit: {selection.chosen}.")
  if batch_data.get('optimization_error'):
    lines.append(f"Error: {one_line(str(batch_data['optimization_error']), 400)}")
  lines.append("Goal: " + ', '.join(goal_text(m, o) for m, o in objective.items()) + (". Limits: " + ', '.join(limit_text(m, c) for m, c in constraints.items()) if constraints else '') + '.')
  lines.append(f"`Change` is the weighted relative change from {'the current values' if baseline else 'the first evaluation that worked'}: negative is better, -5% is 5% better. Metrics are averages over the batch's tests.")
  if baseline and best is not baseline:
    lines.append("Best, next to the current values: " + ', '.join(f"{code(i['metric'])} {shown(baseline, i)} → {shown(best, i)}" for i in infos[1:]) + '.')
  elif best is baseline:
    lines.append("**Nothing beat the current values.**")
  if not best['within_limits']:
    lines.append("**No evaluation is within the limits**: the closest is first.")
  lines.append(f"Parameters of the best (evaluation {best['iteration']}): `{json.dumps(best['params'], default=str)[:3000]}`")
  lines += ['', f"| rank | evaluation | {' | '.join(code(n) for n in names)} | {' | '.join(i['label'] if i['metric'] == 'objective' else code(i['metric']) for i in infos)} |{' within limits |' if constraints else ''}",
            '|' + '---|' * (2 + len(names) + len(infos) + bool(constraints))]
  for row in ranked[:top]:
    lines.append(f"| {row['rank']} | {row['iteration']}{' (current values)' if row['baseline'] else ''} | " + ' | '.join(code(_short(row['params'].get(n))) for n in names) + ' | '
                 + ' | '.join(shown(row, i) for i in infos) + ' |' + (f" {'yes' if row['within_limits'] else 'no'} |" if constraints else ''))
  if failed:
    why = next((r['why_failed'] for r in reversed(failed) if r['why_failed']), None)
    lines.append(f"{len(failed)} evaluation(s) failed{': ' + one_line(str(why), 300) if why else ''}.")
  importances = {k: v for k, v in (batch_data.get('importances') or {}).items() if isinstance(v, (int, float))}
  if importances:
    lines.append("How much each parameter matters: " + ', '.join(f"{code(k)} {v:.0%}" for k, v in sorted(importances.items(), key=lambda i: -i[1])) + '.')
  edges = [p['name'] for p in space if p.get('low') is not None and p.get('high') is not None and best['params'].get(p['name']) in (p['low'], p['high'])]
  if edges:
    lines.append(f"The best is at the edge of the range of {', '.join(code(e) for e in edges)}: better values may be outside.")
  lines.append("It was chosen on these tests: check it on others before keeping it.")
  lines.append(f"For people: {link}")
  reference = {'name': 'the current values', 'metrics': {i['metric']: baseline['metrics'].get(i['metric']) for i in infos}, 'tests': 1} if baseline else None
  data = {'view': 'tuning', 'version': 1, 'automated': {'status': status, 'evaluations': batch_data.get('iterations')}, 'project': selection.project,
          'commit': {'id': selection.commit, 'batch': selection.label}, 'params': names, 'metrics': infos, 'ranked_by': 'objective',
          'combinations': [*ranked, *failed][:MAX_ITEMS], 'count': len(rows), 'runs': len(rows), 'failed': len(failed), 'unfinished': 0, 'effects': [], 'edges': edges,
          'tests': 1, 'tests_left_out': 0, 'same_tests': True, 'tests_with_other_annotations': 0, 'reference': reference, 'links': {'tuning': link}}
  return Answer('\n'.join(lines), data)
