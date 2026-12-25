"""
What the commit page says at a glance (qaboard/point_of_view/), on the recorded cases of scripts/point_of_view/cases
"""
import json
import sys
import unittest
from dataclasses import replace
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / 'scripts' / 'point_of_view'
sys.path.insert(0, str(SCRIPTS))
from evaluate import judge  # noqa: E402
from replay import CASES, ReplayApi, case_names, facts_of_case  # noqa: E402

from qaboard import evidence  # noqa: E402
from qaboard.point_of_view.facts import change_text, facts_of, key_metrics_of  # noqa: E402
from qaboard.point_of_view.rules import MAX_DETAILS, view_of  # noqa: E402

# what the rules don't say yet: they don't name the figure-8s among 4 runs that get worse
MISSED = {'slam-trusts-icp'}


class TestRules(unittest.TestCase):
  def test_every_case_says_what_matters(self):
    for name in case_names():
      with self.subTest(name):
        facts = facts_of_case(name)
        missing, false = judge(name, facts, view_of(facts))
        self.assertEqual(false, [])
        if name not in MISSED:
          self.assertEqual(missing, [])

  def test_it_stays_short(self):
    for name in case_names():
      with self.subTest(name):
        view = view_of(facts_of_case(name))
        self.assertLess(len(view.text), 260)
        self.assertLessEqual(len(view.details), MAX_DETAILS)
        self.assertFalse([d for d in view.details if d in view.text])

  def test_it_describes_and_doesnt_judge(self):
    for name in case_names():
      view = view_of(facts_of_case(name))
      self.assertNotRegex(' '.join([view.text, view.failures, *view.details]).lower(), r'worth|your time|\bship|merge\b|approve|careful')

  def test_failures(self):
    facts = facts_of_case('night-regressions-and-crashes')
    self.assertEqual(view_of(facts).failures, 'They worked in main.')
    # said once: the page has how many next to it
    self.assertNotIn('crash', view_of(facts).text)
    self.assertEqual(view_of(replace(facts, new_failures=1, known_failures=1)).failures, '1 of them worked in main.')
    self.assertEqual(view_of(replace(facts, new_failures=0, known_failures=2)).failures, 'They failed in main too.')
    self.assertEqual(view_of(replace(facts, new_failures=0, known_failures=0)).failures, '')

  def test_quiet_without_key_metrics(self):
    facts = facts_of_case('night-regressions-and-crashes')
    for metrics in ([], [replace(m, main=False) for m in facts.metrics]):
      view = view_of(replace(facts, metrics=metrics))
      self.assertEqual((view.text, view.failures, view.start, view.details), ('', '', None, []))

  def test_nothing_is_concluded_while_runs_are_unfinished(self):
    view = view_of(facts_of_case('still-running'))
    self.assertEqual((view.tone, view.text, view.details), ('wait', '', []))


class TestFacts(unittest.TestCase):
  def facts(self, name, tolerance=None, metrics=None):
    case = json.loads((CASES / f'{name}.json').read_text())
    for key, value in (tolerance or {}).items():
      case['compare']['metrics'][key]['tolerance'] = value
    return facts_of(ReplayApi(case), evidence.Selection(project=case['project'], commit=case['commit']), metrics)

  def test_key_metrics(self):
    self.assertEqual(key_metrics_of({'default_metric': 'psnr', 'main_metrics': ['ssim'], 'summary_metrics': []}), ['ssim'])
    self.assertEqual(key_metrics_of({'default_metric': 'psnr'}), ['psnr'])
    self.assertEqual(key_metrics_of({'available_metrics': {'psnr': {}}, 'main_metrics': ['is_failed']}), [])
    # the owners' choice
    facts = self.facts('halos-behind-better-psnr', metrics={'main_metrics': ['psnr'], 'summary_metrics': ['psnr']})
    self.assertEqual([m.key for m in facts.metrics if m.main], ['psnr'])
    self.assertEqual(view_of(self.facts('halos-behind-better-psnr', metrics={})).text, '')

  def test_the_projects_tolerance_decides_what_is_small(self):
    self.assertEqual(self.facts('orders-in-the-message').metric('noise').worse_runs, 24)
    self.assertEqual(self.facts('orders-in-the-message', {'noise': '50%'}).metric('noise').worse_runs, 0)
    # and that a time isn't noise
    self.assertTrue(self.facts('latency-noise-only').metric('latency_p99').time)
    self.assertFalse(self.facts('latency-noise-only', {'latency_p99': '1%'}).metric('latency_p99').time)

  def test_changes_read_like_people_think_of_them(self):
    self.assertEqual(change_text(33, 30, {'suffix': ' dB'}), '+3 dB')
    self.assertEqual(change_text(0.11, 0.04, {'suffix': '%', 'scale': 100}), '+7 pts')
    self.assertEqual(change_text(474, 498, {}), '-24')
    self.assertEqual(change_text(1.5, 1.2, {'suffix': ' s'}), '+25%')
    self.assertEqual(change_text(272.4, 1.0, {'suffix': ' ms'}), '×272')
    self.assertEqual(change_text(1, 0, {}), '+1')


if __name__ == '__main__':
  unittest.main()
