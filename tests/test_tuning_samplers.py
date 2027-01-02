"""
Optuna's samplers in an automated tuning (qaboard/tuning/optuna_backend.py): what works with ours works with them. How good each is:
tests/scripts/bench_tuning.py
"""
import importlib.util
import json
import sys
import unittest
from unittest import mock

try:
  import optuna
except ImportError:
  optuna = None

from qaboard.tuning.bayesian import Evaluation
from qaboard.tuning.config import SAMPLERS, parse_solver
from qaboard.tuning.knobs import Knob
from qaboard.tuning.samplers import check_solver, suggest
from qaboard.tuning.space import ConfigError

KNOBS = [
  Knob('x', low=0, high=1, value=0.9), Knob('step', low=0.1, high=1.05, step=0.1, value=0.3), Knob('n', 'integer', 1, 5000, value=3, focus=(3.0, 3.0)),
  Knob('size', 'integer', 1, 512, log=True, step=3, value=4), Knob('kind', 'categorical', categories=('a', True, None), value='a'),
]
CURRENT = {k.name: k.value for k in KNOBS}
# (optuna-gp: seconds per evaluation, and PyTorch isn't among our dependencies)
NAMES = [name for name in SAMPLERS if name not in ('auto', 'optuna-gp')]


def loss(p):
  return (p['x'] - 0.3)**2 + abs(p['n'] - 8) / 100 + 0.1 * (p['kind'] == 'a') + abs(p['step'] - 0.6) / 5


def solver(name, **more):
  return parse_solver({'sampler': name, 'seed': 1, **more})


class TestWithoutOptuna(unittest.TestCase):
  """Optuna is an extra: what's missing is said before anything runs, with what to do"""
  def refused(self, name, installed=(), version='5.0.0', **more):
    with mock.patch('importlib.util.find_spec', side_effect=lambda package: package in installed or None), \
         mock.patch('qaboard.tuning.optuna_backend._version', return_value=version), self.assertRaises(ConfigError) as context:
      check_solver(parse_solver({'sampler': name}), **more)
    return str(context.exception)

  def test_what_is_missing_and_what_to_do(self):
    for name, installed, *expected in (
      ('optuna', (), 'needs Optuna', 'pip install "qaboard[optuna]"'),
      ('optuna-gp', (), 'needs Optuna', 'pip install "qaboard[optuna]"'),
      ('optuna-gp', ('optuna',), 'needs PyTorch', 'pip install torch'),
      ('optuna-cmaes', ('optuna',), 'needs `cmaes`', 'pip install "qaboard[optuna]"'),
    ):
      with self.subTest(name, installed=installed):
        message = self.refused(name, installed)
        for text in (f'`solver.sampler: {name}`', *expected, sys.executable, '`sampler: auto`'):
          self.assertIn(text, message)
    self.assertIn('4.5.0 is installed', self.refused('optuna', ('optuna',), version='4.5.0'))

  def test_trade_offs(self):
    self.assertIn('trade-offs', self.refused('optuna-cmaes', ('optuna', 'cmaes'), pareto=True))

  def test_ours_do_without(self):
    with mock.patch.dict(sys.modules, {'optuna': None}), mock.patch('importlib.util.find_spec', return_value=None):
      for name in ('auto', 'gp', 'random'):
        check_solver(solver(name))
        self.assertIsNotNone(suggest(solver(name), KNOBS, [Evaluation(CURRENT, [1.0])] * 12, []))


@unittest.skipUnless(optuna, "needs qaboard[optuna]")
class TestSamplers(unittest.TestCase):
  def each(self, names=NAMES):
    for name in names:
      with self.subTest(name):
        yield name
    with self.subTest("an Optuna sampler"):
      yield optuna.samplers.TPESampler(seed=1, n_startup_trials=5)

  def run_search(self, name, evaluations, knobs=KNOBS, done=None, f=lambda p: ([loss(p)], []), parallel=1, settings=None):
    settings, done, running = settings or solver(name), done if done is not None else [Evaluation(CURRENT, *f(CURRENT))], []
    while len(done) < evaluations:
      while len(running) < parallel:
        suggestion = suggest(settings, knobs, done, running)
        self.assertNotIn(suggestion.knobs, running)
        running.append(suggestion.knobs)
      # (not in the order they started)
      values = running.pop()
      done.append(Evaluation(values, *(f(values) or (None, []))))
    return done

  def assertValid(self, values, knobs=KNOBS):
    json.dumps(values)
    self.assertEqual(set(values), {k.name for k in knobs})
    for k in knobs:
      if k.kind == 'categorical':
        self.assertTrue(any(values[k.name] is c or values[k.name] == c for c in k.categories))
      else:
        self.assertEqual(k.from_unit(k.to_unit(values[k.name])), values[k.name])
        self.assertIs(type(values[k.name]), int if k.kind == 'integer' else float)

  def test_finds_better_values_and_never_twice(self):
    for name in self.each():
      done = self.run_search(name, 30)
      self.assertEqual(len({json.dumps(e.knobs, sort_keys=True) for e in done}), 30)
      for e in done:
        self.assertValid(e.knobs)
      self.assertLess(min(e.losses[0] for e in done), loss(CURRENT) / 2)

  def test_the_same_from_the_same_history(self):
    """So a search that was interrupted goes on as if it had not been"""
    for name in NAMES:
      with self.subTest(name):
        done = self.run_search(name, 15)
        self.assertEqual(*(suggest(solver(name), KNOBS, done, []).knobs for _ in range(2)))

  def test_ranges_that_changed_since(self):
    narrow = [Knob('x', low=0.2, high=0.5, value=0.9), *KNOBS[1:4], Knob('kind', 'categorical', categories=('a', 'new'), value='a'), Knob('added', low=0, high=1)]
    for name in self.each():
      done = self.run_search(name, 12)
      for e in self.run_search(name, 20, narrow, done)[12:]:
        self.assertValid(e.knobs, narrow)

  def test_crashes_limits_and_parallel(self):
    def f(p):
      return None if p['x'] > 0.85 else ([loss(p)], [0.4 - p['x']])
    for name in self.each():
      start = {**CURRENT, 'x': 0.8}
      done = self.run_search(name, 40, done=[Evaluation(start, *f(start))], f=f, parallel=3)
      within = [e for e in done if e.losses and e.violations[0] <= 0]
      self.assertGreater(len(within), 10)
      self.assertLess(min(e.losses[0] for e in within), loss(start))

  def test_everything_crashed(self):
    for name in self.each():
      self.assertValid(suggest(solver(name), KNOBS, [Evaluation(CURRENT, None)] * 9, []).knobs)

  def test_trade_offs(self):
    f = lambda p: ([loss(p), p['x']], [])
    for name in self.each([n for n in NAMES if n != 'optuna-cmaes']):
      self.assertEqual(len(self.run_search(name, 20, f=f)), 20)

  @unittest.skipUnless(importlib.util.find_spec('torch'), "needs PyTorch")
  def test_optunas_gaussian_processes(self):
    f = lambda p: None if p['x'] > 0.95 else ([loss(p)], [p['x'] - 0.92])
    done = self.run_search('optuna-gp', 16, f=f, parallel=2)
    self.assertEqual(len({json.dumps(e.knobs, sort_keys=True) for e in done}), 16)
    self.assertLess(min(e.losses[0] for e in done if e.losses), loss(CURRENT))

  def test_every_combination(self):
    few = [Knob('a', 'categorical', categories=('x', 'y', 'z'), value='x'), Knob('b', 'integer', 1, 2, value=1)]
    for name in NAMES:
      with self.subTest(name):
        done = [Evaluation({'a': 'x', 'b': 1}, [1.0])]
        while s := suggest(solver(name), few, done, []):
          done.append(Evaluation(s.knobs, [float(len(done))]))
        self.assertEqual(len(done), 6)
        if name != 'random':  # noisy: nothing is near a choice, trying it again says more
          self.assertIsNotNone(suggest(solver(name), few, done, [], noisy=True))

  def test_a_sampler_of_ones_own(self):
    settings = solver(sampler := optuna.samplers.RandomSampler(seed=2))
    self.assertEqual((settings['sampler'], settings['instance']), ('RandomSampler', sampler))
    for wrong in (optuna.samplers.RandomSampler, 3, None):
      with self.assertRaises(ConfigError):
        solver(wrong)

  def test_says_nothing_and_leaves_optunas_settings(self):
    level = optuna.logging.get_verbosity()
    with mock.patch('sys.stderr.write') as write:
      self.run_search('optuna-cmaes', 15)
      self.run_search('optuna', 15)
    write.assert_not_called()
    self.assertEqual(optuna.logging.get_verbosity(), level)
