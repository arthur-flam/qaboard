"""Vectors and matrices tuned as a whole (qaboard/tuning/curves.py), like in the web app (curves.test.js)"""
import json
import unittest
from pathlib import Path

import numpy as np

from qaboard.tuning.curves import check_curve, from_description, parse_curve, pchip

FIXTURE = json.loads((Path(__file__).parent / 'fixtures/curves.json').read_text())
TONE = [round(1023 * (i / 255) ** (1 / 2.2)) for i in range(256)]


def random_knobs(curve, rng):
  return {k.name: k.low + rng.random() * (k.high - k.low) for k in curve.knobs()}


class TestFixture(unittest.TestCase):
  def test_curves(self):
    for case in FIXTURE['curves']:
      with self.subTest(case['what']):
        self.assertEqual(check_curve('c', case['spec']), [])
        curve = parse_curve('c', case['spec'])
        self.assertEqual(json.loads(json.dumps(curve.describe())), case['describe'])
        for decoded in case['decoded']:
          value = curve.decode(decoded['knobs'])
          np.testing.assert_allclose(value, decoded['value'], rtol=1.5e-5, atol=1e-9)
          self.assertEqual({type(v) for v in np.array(value, dtype=object).ravel()}, {int if curve.describe()['integer'] else float})

  def test_errors(self):
    for spec, message in FIXTURE['errors']:
      with self.subTest(spec=spec):
        self.assertEqual(check_curve('c', spec), [message])
        with self.assertRaises(ValueError):
          parse_curve('c', spec)

  def test_descriptions(self):
    for description, spec, expected in FIXTURE['descriptions']:
      self.assertEqual(from_description(description, spec), expected)
      self.assertEqual(check_curve('c', expected), [])


class TestCurve(unittest.TestCase):
  def test_interpolates_like_scipy(self):
    from scipy.interpolate import PchipInterpolator
    rng = np.random.default_rng(0)
    for n in (2, 3, 4, 7):
      for _ in range(20):
        x, y = np.cumsum(rng.uniform(0.1, 2, n)), rng.choice([-2.0, 0.0, 1.0, 1.5, 4.0], n)
        at = np.linspace(x[0], x[-1], 50)
        np.testing.assert_allclose(pchip(x, y, at), PchipInterpolator(x, y)(at), atol=1e-12)

  def test_knobs_at_0_give_the_current_value(self):
    """Exactly, whatever its digits and its step: the baseline and the search's start are the same runs"""
    for spec in ({'value': [0.1234567891, 2.5, 3.1, 7.7, 1, 2]}, {'value': [1, 4, 6, 9, 5, 5], 'step': 2}, {'value': [5, 1, 9, 2, 2, 3], 'max': 6, 'integer': True}, {'value': TONE}):
      curve = parse_curve('c', spec)
      self.assertEqual(curve.decode({}), spec['value'])
      self.assertEqual(curve.decode({k.name: k.value for k in curve.knobs()}), spec['value'])
      for knob in curve.knobs():
        self.assertEqual((knob.value, knob.parameter), (0, 'c'))
        self.assertTrue(knob.low <= 0 <= knob.high)

  def test_stays_around_the_current_one(self):
    rng = np.random.default_rng(0)
    current = rng.uniform(1, 10, 40)
    for around in (0.1, 0.5, 1):
      curve = parse_curve('c', {'value': current.tolist(), 'around': around, 'points': 6})
      for _ in range(50):
        change = np.array(curve.decode(random_knobs(curve, rng))) / current - 1
        self.assertLessEqual(np.abs(change).max(), around + 1e-5)

  def test_a_tone_curve_stays_one(self):
    """Any knobs give whole numbers that only go up, within the codes of the current one, black and all"""
    rng = np.random.default_rng(0)
    for around in (0.1, 0.5, 1):
      curve = parse_curve('lut', {'value': TONE, 'around': around})
      self.assertEqual(curve.describe()['monotonic'], 'increasing')
      for _ in range(100):
        value = curve.decode(random_knobs(curve, rng))
        self.assertTrue(np.all(np.diff(value) >= 0))
        self.assertEqual(value[0], 0)
        self.assertLessEqual(value[-1], 1023)
        # no flat part: what's between the points follows them
        self.assertGreater(len(set(value)), 100)

  def test_monotonic_from_scratch(self):
    rng = np.random.default_rng(0)
    curve = parse_curve('lut', {'size': 64, 'min': 0, 'max': 1, 'monotonic': True})
    line = parse_curve('lut', {'size': 5, 'min': 0, 'max': 1, 'monotonic': True, 'fixed_ends': True})
    self.assertEqual(line.decode({}), [0, 0.25, 0.5, 0.75, 1])
    for _ in range(100):
      self.assertTrue(np.all(np.diff(curve.decode(random_knobs(curve, rng))) >= 0))

  def test_keep_sum(self):
    rng = np.random.default_rng(0)
    matrix = [[1.7, -0.5, -0.2], [-0.3, 1.5, -0.2], [0.0, -0.6, 1.6]]
    curve = parse_curve('ccm', {'value': matrix, 'keep_sum': True})
    self.assertEqual(len(curve.knobs()), 6)  # not the diagonal
    for _ in range(20):
      np.testing.assert_allclose(np.sum(curve.decode(random_knobs(curve, rng)), axis=1), 1, atol=1e-9)

  def test_whole_numbers(self):
    """Integers when they can't be anything else. In between, people say"""
    self.assertTrue(parse_curve('c', {'value': TONE}).describe()['integer'])
    self.assertFalse(parse_curve('c', {'value': [[1, 0, 0], [0, 1, 0], [0, 0, 1]]}).describe()['integer'])
    self.assertFalse(parse_curve('c', {'size': 9, 'min': 0, 'max': 1}).describe()['integer'])
    self.assertIn('integer: true', check_curve('c', {'value': [64, 128, 256, 512]})[0])
    self.assertEqual(parse_curve('c', {'value': [64, 128, 256, 512], 'integer': True}).decode({'c[0]': 0.1}), [70, 128, 256, 512])

  def test_bounds(self):
    rng = np.random.default_rng(0)
    curve = parse_curve('c', {'value': [1.0, 3.5, 2.0, 5.0, 4.0, 4.0], 'min': 0.9, 'max': 5, 'around': 1})
    for _ in range(50):
      value = curve.decode(random_knobs(curve, rng))
      self.assertTrue(0.9 <= min(value) and max(value) <= 5)

  def test_a_long_table_is_fast_and_short(self):
    import time
    curve = parse_curve('lut', {'value': [i / 4095 for i in range(4096)]})
    started = time.process_time()
    text = json.dumps(curve.decode({k.name: k.high / 2 for k in curve.knobs()}))
    self.assertLess(time.process_time() - started, 1)
    self.assertLess(len(text), 4096 * 12)


if __name__ == '__main__':
  unittest.main()
