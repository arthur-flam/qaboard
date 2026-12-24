"""The metrics shown first: the same cases as the web app's (webapp/src/__tests__/keyMetrics.test.js)"""
import json
import unittest
from pathlib import Path

from qaboard.key_metrics import chosen_metrics, key_metrics

CASES = json.loads((Path(__file__).parent / 'fixtures/key-metrics.json').read_text())['cases']


class TestKeyMetrics(unittest.TestCase):
  def test_cases_shared_with_the_web_app(self):
    for case in CASES:
      with self.subTest(case['name']):
        self.assertEqual(key_metrics(case['metrics'], case['used']), case['expected'])

  def test_a_default_metric_alone_isnt_a_choice_of_metrics(self):
    self.assertEqual(chosen_metrics({'default_metric': 'psnr'}), [])
    self.assertEqual(chosen_metrics({'default_metric': 'psnr', 'summary_metrics': ['ssim', 'psnr']}), ['psnr', 'ssim'])
    self.assertEqual(chosen_metrics(None), [])
