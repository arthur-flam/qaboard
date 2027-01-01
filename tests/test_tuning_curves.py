"""Vectors and matrices tuned as a whole (qaboard/tuning/curves.py), like in the web app (curves.test.js)"""
import json
import unittest
from pathlib import Path

import numpy as np

from qaboard.tuning.curves import _centers, _knots, check_curve, control_weights, from_description, natural_cubic, parse_curve, pchip

FAMILIES = ('smooth', 'linear', 'cubic', 'bezier', 'bspline', 'tone', 'basis')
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


class TestFamilies(unittest.TestCase):
  """What `curve:` chooses. What each promises holds for any knobs"""
  def test_like_scipy(self):
    from scipy.interpolate import BPoly, BSpline, CubicSpline
    rng = np.random.default_rng(0)
    u = np.linspace(0, 1, 33)
    for n in (2, 3, 4, 5, 9):
      y = rng.normal(size=n)
      degree, knots = _knots(n)
      np.testing.assert_allclose(control_weights('bspline', n, u) @ y, BSpline(np.array(knots), y, degree)(u), atol=1e-12)
      np.testing.assert_allclose(control_weights('bezier', n, u) @ y, BPoly(y[:, None], [0, 1])(u), atol=1e-12)
      if n > 2:
        x = np.cumsum(rng.uniform(0.1, 2, n))
        at = np.linspace(x[0], x[-1], 50)
        np.testing.assert_allclose(natural_cubic(x, y, at), CubicSpline(x, y, bc_type='natural')(at), atol=1e-12)

  def test_control_points_on_a_line_give_the_line(self):
    u = np.linspace(0, 1, 33)
    for family in ('bezier', 'bspline'):
      for n in (2, 3, 4, 7):
        np.testing.assert_allclose(control_weights(family, n, u) @ np.array(_centers(family, n)), u, atol=1e-12)

  def test_no_change_is_the_current_one(self):
    values = [0.1234567891, 0.5, 2.5, 3.1, 7.7, 9, 11, 12]
    vectors = [[1, 0, 0, 0, 1, 0, 0, 0], [1, 2, 3, 4, 5, 6, 7, 8]]
    for family in FAMILIES:
      for monotonic in (True, False):
        if (family, monotonic) in (('cubic', True), ('tone', False)):
          continue
        curve = parse_curve('c', {'value': values, 'curve': family, 'monotonic': monotonic, **({'basis': vectors} if family == 'basis' else {})})
        self.assertEqual(curve.decode({}), values, family)
        self.assertEqual(curve.decode({k.name: k.value for k in curve.knobs()}), values, family)

  def test_monotonic(self):
    """Each that accepts `monotonic` keeps it, with the largest changes too, whole numbers or not"""
    rng = np.random.default_rng(0)
    vectors = rng.normal(size=(3, 256)).tolist()
    down = [1 - (i / 32) ** 2 for i in range(33)]
    specs = [{'value': TONE, 'curve': family} for family in FAMILIES if family not in ('cubic', 'basis')]
    specs += [{'value': down, 'curve': family} for family in FAMILIES if family not in ('cubic', 'basis')]
    specs += [{'value': TONE, 'basis': vectors}]
    specs += [{'size': 65, 'min': 0, 'max': 1, 'monotonic': way, 'curve': family} for family in FAMILIES if family not in ('cubic', 'basis') for way in ('increasing', 'decreasing')]
    for spec in specs:
      for around in ((0.1, 0.9) if 'value' in spec else (None,)):
        curve = parse_curve('c', {**spec, **({'around': around, 'monotonic': True} if around else {})})
        sign = 1 if curve.describe()['monotonic'] == 'increasing' else -1
        ends = [{k.name: k.low if rng.random() < 0.5 else k.high for k in curve.knobs()} for _ in range(10)]
        for knobs in [*ends, *(random_knobs(curve, rng) for _ in range(20))]:
          self.assertTrue(np.all(sign * np.diff(curve.decode(knobs)) >= 0), (spec.get('curve'), around))

  def test_within_around(self):
    """Control points hold the change: it's never more than theirs. Cubic splines may go a bit beyond"""
    rng = np.random.default_rng(0)
    current = rng.uniform(1, 10, 40)
    for family in ('linear', 'bezier', 'bspline'):
      curve = parse_curve('c', {'value': current.tolist(), 'around': 0.2, 'points': 6, 'curve': family})
      for _ in range(50):
        self.assertLessEqual(np.abs(np.array(curve.decode(random_knobs(curve, rng))) / current - 1).max(), 0.2 + 1e-5)

  def test_limits_whole_numbers_and_ends(self):
    rng = np.random.default_rng(0)
    value = [5, 1, 9, 2, 2, 3, 8, 4]
    for family in ('smooth', 'linear', 'cubic', 'bezier', 'bspline'):
      curve = parse_curve('c', {'value': value, 'min': 1, 'max': 9, 'step': 2, 'integer': True, 'fixed_ends': True, 'around': 1, 'points': 5, 'curve': family})
      for _ in range(30):
        found = curve.decode(random_knobs(curve, rng))
        self.assertTrue(1 <= min(found) and max(found) <= 9, family)
        self.assertEqual((found[0], found[-1]), (5, 4))
        self.assertTrue(all(isinstance(v, int) for v in found))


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
