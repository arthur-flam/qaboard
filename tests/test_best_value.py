"""Metrics whose best value isn't an end (qaboard/best_value.py), on the cases the web app is tested on too"""
import json
import unittest
from pathlib import Path
from unittest import mock

from qaboard import evidence, gate
from qaboard.best_value import best_of, change_of, distance, within
from qaboard.metrics import Metric, clean_definition
from qaboard.targets import describe, missed_targets

CASES = json.loads((Path(__file__).parent / 'fixtures' / 'metrics' / 'best-value.json').read_text())['cases']


def check(rule, definition, new, ref, tests=(), declared=True):
  """A gate's check, on what the server answers for the medians and each test"""
  info = {'label': 'Bias', 'scale': 1, 'smaller_is_better': None, 'declared': True, **definition,
          'new': {'median': new, 'count': 1}, 'ref': {'median': ref, 'count': 1}, 'delta': new - ref, 'delta_relative': (new - ref) / abs(ref) if ref else None}
  if not declared:
    info = {k: v for k, v in info.items() if k != 'best'}
  data = {'metrics': {'bias': info}, 'tests': [
    {'id': i, 'reference_id': 100 + i, 'test_input_path': f't{i}', 'metrics': {'bias': {'new': a, 'ref': b, 'delta': a - b, 'delta_relative': None}}} for i, (a, b) in enumerate(tests)]}
  parsed = gate.parse_config({'gate': {'rules': [{'metric': 'bias', **rule}]}}).rules[0]
  return gate.check_rule(parsed, data, {} if declared else {'bias': definition})


class TestBestValue(unittest.TestCase):
  def test_same_verdicts_as_the_web_app(self):
    for case in CASES:
      with self.subTest(case['name']):
        definition, new, ref = case['definition'], case['new'], case['ref']
        best = best_of(definition)
        verdict = evidence.verdict(evidence.judged_change(new, ref, best), True)
        # as far on the other side: the web app says it changed, in neutral
        self.assertEqual(verdict, case['verdict'] or 'same')
        # the gate lets it get closer, and stops what gets further
        result = check({'max_regression': '0%'}, definition, new, ref)
        self.assertEqual(result['status'], 'fail' if case['verdict'] == 'worse' else 'pass')
        self.assertEqual((result['new'], result['ref']), (new, ref))
        if case['meets'] is not None:
          self.assertEqual(within(new, definition['target'], best), case['meets'])
          missed = missed_targets({'m': new}, {'m': {**definition, 'target_passfail': True}})
          self.assertEqual(missed, [] if case['meets'] else [{'metric': 'm', 'value': new, 'target': definition['target'], 'smaller_is_better': None, 'best': best}])

  def test_definitions(self):
    self.assertEqual(clean_definition({'best': 0}), ({'best': 0}, []))
    self.assertEqual(clean_definition({'best': 'zero'}), ({}, ['best']))
    self.assertEqual(Metric(-1.2, best=0).definition, {'best': 0})
    for nothing in (None, {}, {'best': None}, {'best': True}, {'best': float('nan')}, {'best': '0'}):
      self.assertIsNone(best_of(nothing))
    self.assertEqual((change_of({'best': 0}), change_of({'best': 0, 'change': 'relative'}), change_of({'smaller_is_better': True})), ('absolute', 'relative', None))
    self.assertEqual(distance(-3, 1), 4)

  def test_targets_in_words(self):
    miss = {'metric': 'bias', 'value': -3.1, 'target': 2, 'smaller_is_better': None, 'best': 0}
    self.assertEqual(describe([miss], {'bias': {'label': 'Bias', 'suffix': ' mm'}}), 'Bias -3.1 mm (target ± 2 mm)')
    self.assertEqual(describe([{'metric': 'fb', 'value': 1.4, 'target': 1.1, 'best': 1}]), 'fb 1.4 (target 1 ± 0.1)')

  def test_the_gate_says_how_far(self):
    mm = {'best': 0, 'suffix': ' mm', 'change': 'absolute'}
    result = check({'max_regression': '0.5 mm'}, mm, -2, 1)
    self.assertEqual((result['status'], result['regression'], result['best']), ('fail', 1, 0))
    self.assertEqual((gate.check_change(result), gate.check_limit(result)), ('1 mm further from 0 mm', '0.5 mm further from 0 mm'))
    result = check({'max_regression': '10%'}, {'best': 5}, 6, 9)
    self.assertEqual((result['status'], gate.check_change(result)), ('pass', '75.0% closer to 5'))
    # each test: errors on both sides don't hide behind a good median
    result = check({'per_test_max_regression': '0.5 mm'}, mm, 0, 0, tests=[(-3, 1), (3, 1), (0, 1)])
    self.assertEqual((result['status'], result['over_limit'], result['regression']), ('fail', 2, 2))
    # an older server doesn't say `best`: the metrics file does
    self.assertEqual(check({'max_regression': '0.5 mm'}, mm, -2, 1, declared=False)['status'], 'fail')

  def test_automated_tuning_minimizes_the_distance(self):
    from qaboard import optimize
    options = {'loss': 'identity', 'weight': 1, 'reduce': 'sum', 'margin': 0, 'goal': None, 'target': None}
    runs = {i: {'metrics': {'bias': value}, 'output_dir_url': '/s/x', 'test_input_path': str(i)} for i, value in enumerate((-5, 5))}
    objective = {'bias': options}
    directions = optimize.Directions(objective, {'bias': {'best': 0}})
    self.assertEqual((directions.smaller_is_better('bias'), directions.goals()), (True, {'bias': None}))
    with mock.patch.object(optimize, 'batch_info', return_value={'outputs': runs}):
      # not 0, their average
      self.assertEqual(optimize.batch_objective_components('p', 'c', 'b', {'bias': options}, directions), {'bias': 5})
      # what the objective says wins
      objective['bias'] = {**options, 'goal': 'max'}
      self.assertEqual(optimize.batch_objective_components('p', 'c', 'b', {'bias': options}, directions), {'bias': 0})


if __name__ == '__main__':
  unittest.main()
