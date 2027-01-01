"""What `qa optimize` tries next (qaboard/tuning/bayesian.py). How good it is compared with others: tests/scripts/bench_tuning.py"""
import json
import math
import subprocess
import sys
import unittest

import numpy as np

from qaboard.tuning.bayesian import (
  GP, Evaluation, LimitWarp, Warp, _cells, _log_ehvi, _log_ei, explain, recommended_evaluations, recommended_startup, suggest,
)
from qaboard.tuning.knobs import Knob

X, Y = Knob('x', low=0, high=1), Knob('y', low=-5, high=5)
N, KIND = Knob('n', 'integer', 1, 9, step=2), Knob('kind', 'categorical', categories=('a', 'b', True, None))


def search(knobs, f, evaluations, seed=1, **options):
  """`f` gives a loss, (losses, violations), or None for a failure"""
  done = []
  for _ in range(evaluations):
    s = suggest(knobs, done, seed=seed, **options)
    if s is None:
      break
    result = f(s.knobs)
    losses, violations = result if isinstance(result, tuple) else (result if result is None else [result], [])
    done.append(Evaluation(s.knobs, losses, violations))
  return done


def best(done):
  return min((e for e in done if e.losses and all(v <= 0 for v in e.violations)), key=lambda e: e.losses[0])


class TestSearch(unittest.TestCase):
  def test_finds_the_best(self):
    def loss(p):
      return (p['x'] - 0.3)**2 + (p['y'] - 2)**2 / 50 + 0.1 * (p['kind'] != 'b') + 0.01 * abs(p['n'] - 5)
    done = search([X, Y, N, KIND], loss, 35)
    found = best(done).knobs
    self.assertAlmostEqual(found['x'], 0.3, delta=0.05)
    self.assertAlmostEqual(found['y'], 2, delta=0.6)
    self.assertEqual((found['kind'], found['n']), ('b', 5))

  def test_same_arguments_same_answer(self):
    f = lambda p: (p['x'] - 0.3)**2 + p['y']
    first, again, other = (search([X, Y], f, 12, seed=seed) for seed in (1, 1, 2))
    self.assertEqual(first, again)
    self.assertNotEqual(first, other)

  def test_values_are_ones_the_knobs_can_have(self):
    log = Knob('log', 'integer', 1, 1000, log=True)
    for e in search([X, N, KIND, log], lambda p: p['x'], 20):
      self.assertTrue(0 <= e.knobs['x'] <= 1)
      self.assertIn(e.knobs['n'], [1, 3, 5, 7, 9])
      self.assertIs(type(e.knobs['n']), int)
      self.assertTrue(any(e.knobs['kind'] is c or e.knobs['kind'] == c for c in KIND.categories))
      self.assertTrue(1 <= e.knobs['log'] <= 1000)
      json.dumps(e.knobs)

  def test_never_twice_and_stops_when_all_were_tried(self):
    done = search([N, Knob('k', 'categorical', categories=(1, True, '1'))], lambda p: p['n'], 50)
    self.assertEqual(len(done), 15)
    self.assertEqual(len({repr(e.knobs) for e in done}), 15)
    # those that run or failed aren't tried again either
    values = [{'n': n} for n in (1, 3, 5, 7, 9)]
    s = suggest([N], [Evaluation(values[0], [1.0]), Evaluation(values[1], None), Evaluation(values[2], [0.5])], [values[3]], seed=1)
    self.assertEqual(s.knobs, values[4])
    self.assertIsNone(suggest([N], [Evaluation(v, [1.0]) for v in values], seed=1))

  def test_parallel_evaluations_go_elsewhere(self):
    knobs = [X, Y]
    done = search(knobs, lambda p: (p['x'] - 0.3)**2 + p['y']**2, 10)
    pending = []
    for _ in range(4):
      pending.append(suggest(knobs, done, pending, seed=1).knobs)
    for i, a in enumerate(pending):
      for b in pending[:i]:
        self.assertGreater(max(abs(a['x'] - b['x']), abs(a['y'] - b['y']) / 10), 0.0029)

  def test_first_evaluations_cover_the_ranges(self):
    done = search([X, Y], lambda p: 0.0, 8, n_startup=8)
    self.assertEqual(len({int(e.knobs['x'] * 4) for e in done}), 4)
    self.assertTrue(all(suggest([X], [], seed=s).why == 'explore' for s in range(3)))

  def test_stays_within_limits(self):
    # the best is where x + y/10 is 0.5, the best loss without the limit is at x = 1
    f = lambda p: ([-p['x']], [p['x'] + abs(p['y']) / 10 - 0.5])
    done = search([X, Y], f, 25)
    self.assertLess(best(done).losses[0], -0.45)
    late = done[12:]
    self.assertGreater(sum(e.violations[0] <= 0.02 for e in late), len(late) / 3)

  def test_looks_for_the_limits_when_all_are_over(self):
    f = lambda p: ([p['y']], [abs(p['x'] - 0.77) - 0.02])
    self.assertTrue(any(e.violations[0] <= 0 for e in search([X, Y], f, 25)))

  def test_avoids_failures(self):
    f = lambda p: None if p['x'] > 0.5 else (p['x'] - 0.45)**2 + p['y']**2 / 50
    done = search([X, Y], f, 25)
    self.assertLess(best(done).losses[0], 0.002)
    self.assertLess(sum(e.losses is None for e in done[8:]), 9)

  def test_trade_offs(self):
    done = search([X, Y], lambda p: ([p['x']**2 + p['y']**2, (p['x'] - 1)**2 + p['y']**2], []), 30)
    front = sorted(e.knobs['x'] for e in done if abs(e.knobs['y']) < 0.3)
    self.assertGreater(len(front), 8)
    self.assertLess(max(b - a for a, b in zip([0, *front], [*front, 1])), 0.35)


class TestHistory(unittest.TestCase):
  """Searches go on after their ranges changed, from what was measured"""
  def test_narrower_wider_and_new_knobs(self):
    f = lambda p: (p['x'] - 0.3)**2 + 0.5 * abs(p.get('z', 0.2) - 0.9)
    done = search([X], f, 10)
    narrowed = Knob('x', low=0.25, high=0.35)
    self.assertTrue(0.25 <= suggest([narrowed], done, seed=1).knobs['x'] <= 0.35)
    self.assertEqual(suggest([narrowed], done, seed=1).why, 'model')
    # added: what was tried had its current value
    knobs = [X, Knob('z', low=0, high=1, value=0.2)]
    s = suggest(knobs, done, seed=1)
    self.assertEqual(s.why, 'model')
    for _ in range(12):
      s = suggest(knobs, done, seed=1)
      done.append(Evaluation(s.knobs, [f(s.knobs)]))
    self.assertGreater(best(done).knobs['z'], 0.7)
    # or we can't tell, and start over
    self.assertEqual(suggest([X, Knob('w')], done[:10], seed=1, n_startup=2).why, 'explore')

  def test_a_choice_that_is_gone_or_a_number_now(self):
    done = [Evaluation({'k': c}, [float(i)]) for i, c in enumerate('abc')]
    self.assertIn(suggest([Knob('k', 'categorical', categories=('a', 'd', 'e'))], done, seed=1, n_startup=1).knobs['k'], 'de')
    self.assertEqual(suggest([Knob('k')], done, seed=1, n_startup=1).why, 'explore')

  def test_a_baseline_we_cannot_place_is_the_one_to_beat(self):
    done = [Evaluation(None, [0.0]), *search([X], lambda p: 1 + p['x'], 6)]
    self.assertLess(suggest([X], done, seed=1).expected_gain, 0.1)
    self.assertEqual(suggest([X], [Evaluation(None, [0.0])], seed=1).why, 'explore')


class TestRobust(unittest.TestCase):
  def test_degenerate_histories(self):
    values = search([X, Y], lambda p: 0.0, 8)
    for losses in ([3.0] * 8, [1e12, -1e12, *[0.0] * 6], [float('nan'), float('inf'), *[1.0] * 6], [1e-300 * i for i in range(8)]):
      done = [Evaluation(e.knobs, [v]) for e, v in zip(values, losses)]
      with self.subTest(losses=losses):
        s = suggest([X, Y], done, seed=1)
        self.assertEqual(s.why, 'model')
        self.assertTrue(s.expected_gain is None or math.isfinite(s.expected_gain))
        json.dumps(explain([X, Y], done), allow_nan=False)
    self.assertEqual(suggest([X], [Evaluation({'x': 0.5}, [1.0])] * 5, seed=1, n_startup=1).why, 'model')  # the same point 5 times
    self.assertEqual(suggest([X], [Evaluation({'x': 0.5}, [1.0])], seed=1, n_startup=1).why, 'explore')
    self.assertIsNotNone(suggest([X], [Evaluation({'x': i / 9}, None) for i in range(10)], seed=1))
    self.assertIsNone(suggest([], [], seed=1))

  def test_limits_broken_everywhere_or_missing(self):
    done = [Evaluation({'x': i / 9}, [float(i)], [v]) for i, v in enumerate([5.0] * 9)]
    self.assertIsNotNone(suggest([X], done, seed=1))
    done[3].violations = []
    self.assertIsNotNone(suggest([X], done, seed=1))

  def test_expected_gain_is_in_the_loss_unit(self):
    for scale in (1, 1000):
      done = search([X], lambda p: scale * (p['x'] - 0.5)**2, 5)
      gain = suggest([X], done, seed=1).expected_gain
      self.assertTrue(0 < gain / scale < 0.2, gain)

  def test_imports_neither_optuna_nor_torch_and_scipy_late(self):
    code = "import sys, qaboard.tuning.bayesian; print([m for m in ('scipy', 'optuna', 'torch') if m in sys.modules])"
    self.assertEqual(subprocess.run([sys.executable, '-c', code], capture_output=True, text=True, check=True).stdout.strip(), '[]')


class TestMath(unittest.TestCase):
  def setUp(self):
    self.rng = np.random.default_rng(0)

  def test_gradients(self):
    x = self.rng.random((20, 3))
    gp = GP(x, Warp(y := np.sin(5 * x[:, 0]) + x[:, 1])(y), np.array([False, False, True]))
    at, eps = np.array([0.4, 0.6, x[3, 2]]), 1e-5
    _, _, by_mean, by_sd = gp.gradients(at)
    for i in range(2):
      step = np.eye(3)[i] * eps
      (up, down), (sd_up, sd_down) = (v.tolist() for v in gp.predict(np.stack([at + step, at - step])))
      self.assertAlmostEqual(by_mean[i], (up - down) / 2 / eps, places=3)
      self.assertAlmostEqual(by_sd[i], (sd_up - sd_down) / 2 / eps, places=3)

  def test_log_expected_improvement(self):
    mean, sd = np.array([0.0, 1.0, 3.0]), np.array([1.0, 0.5, 1.0])
    samples = self.rng.normal(size=(400_000, 1)) * sd + mean
    np.testing.assert_allclose(np.exp(_log_ei(mean, sd, 0.5)), np.maximum(0, 0.5 - samples).mean(0), rtol=0.15)
    far = _log_ei(np.array([10.0, 100.0, 1e6]), np.ones(3), 0.0)
    self.assertTrue(np.all(np.isfinite(far)) and np.all(np.diff(far) < 0))

  def test_expected_hypervolume(self):
    for losses in (2, 3):
      front = np.array([[0.1, 0.9, 0.5], [0.5, 0.5, 0.2], [0.9, 0.1, 0.9]])[:, :losses]
      reference = np.ones(losses)
      lower, upper = _cells(front, reference)
      points = self.rng.random((20_000, losses))
      inside = ((points[:, None] >= lower) & (points[:, None] < upper)).all(2).sum(1)
      dominated = (points[:, None] >= front).all(2).any(1)
      np.testing.assert_array_equal(inside, ~dominated)
      # the average, over what the point may be, of what it would add
      mean, sd = np.full((1, losses), 0.4), np.full((1, losses), 0.2)
      y = self.rng.normal(size=(2000, 1, losses)) * sd + mean
      added = np.prod(np.maximum(0, upper - np.maximum(lower, y)), axis=2).sum(1).mean()
      self.assertAlmostEqual(float(np.exp(_log_ehvi(mean, sd, (lower, upper)))[0]), added, delta=0.1 * added)

  def test_warps(self):
    y = np.array([1, 2, 3, 4, 1e6])
    warp = Warp(y)
    self.assertTrue(np.all(np.diff(warp(y)) > 0))
    np.testing.assert_allclose(warp.inverse(warp(y)), y, rtol=1e-6)
    self.assertLess(warp(1e6), 5)
    limit = LimitWarp(np.array([-3.0, 0.5, 1e9]))
    self.assertLess(limit(-3.0), limit(0))
    self.assertLess(limit(0), limit(0.5))


class TestExplain(unittest.TestCase):
  def test_what_matters(self):
    knobs = [X, Y, KIND, *[Knob(f'c[{i}]', low=-1, high=1, parameter='c') for i in range(3)]]
    f = lambda p: 3 * (p['x'] - 0.3)**2 + 0.2 * (p['kind'] == 'a') + 0.3 * sum(p[f'c[{i}]'] for i in range(3))**2
    explained = explain(knobs, search(knobs, f, 35))
    json.dumps(explained, allow_nan=False)
    importances = explained['importances']
    self.assertEqual(set(importances), {'x', 'y', 'kind', 'c'})
    self.assertAlmostEqual(sum(importances.values()), 1, places=2)
    self.assertLess(importances['y'], 0.1)
    self.assertEqual(max(importances, key=importances.get), 'c')
    self.assertEqual(set(explained['effects']), {'x', 'y', 'kind'})
    effect = explained['effects']['x']
    self.assertAlmostEqual(effect['x'][int(np.argmin(effect['mean']))], 0.3, delta=0.12)
    self.assertTrue(all(a <= b <= c for a, b, c in zip(effect['low'], effect['mean'], effect['high'])))
    self.assertEqual(effect['x'], sorted(effect['x']))
    self.assertEqual(explained['effects']['kind']['x'], list(KIND.categories))

  def test_too_early_and_trade_offs(self):
    self.assertIsNone(explain([X, Y], search([X, Y], lambda p: p['x'], 4)))
    explained = explain([X, Y], search([X, Y], lambda p: ([p['x'], -p['x']], []), 12))
    self.assertEqual(explained['effects'], {})
    self.assertGreater(explained['importances']['x'], 0.8)


class TestRecommended(unittest.TestCase):
  def test_budgets(self):
    knobs = lambda n: [Knob(f'k{i}') for i in range(n)]
    budgets = [recommended_evaluations(knobs(n)) for n in (1, 2, 5, 10, 30)]
    self.assertEqual(budgets, sorted(budgets))
    self.assertLessEqual(budgets[-1], 100)
    self.assertEqual(recommended_evaluations([N]), 5)  # all its values
    for n in (1, 5, 20):
      self.assertLess(recommended_startup(knobs(n)), recommended_evaluations(knobs(n)))


if __name__ == '__main__':
  unittest.main()
