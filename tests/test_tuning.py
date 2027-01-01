"""
Automated tuning without QA-Board: the configuration people write, what scores mean, the history that lets a search continue, and the loop.
Its configuration is a contract with people and the web app. What to try next: test_tuning_bayesian.py. Curves: test_tuning_curves.py.
The command: test_cli.py. Design: docs/design/auto-tuning.md
"""
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path

import numpy as np
import yaml

from qaboard.tuning.bayesian import recommended_evaluations, recommended_startup
from qaboard.tuning.config import check_config, parse_options, parse_solver, read_yaml
from qaboard.tuning.history import Evaluation, History
from qaboard.tuning.knobs import Knob
from qaboard.tuning.objective import Measures, Scorer, parse_constraints, parse_objective
from qaboard.tuning.report import Progress
from qaboard.tuning.search import Search, SearchError
from qaboard.tuning.space import ConfigError, parse_space


def described(*params, tests=4, configs=('base.yaml',)):
  """What `qa batch --list-params` answers"""
  return {"version": 1, "available": True, "configurations": [{"configs": list(configs), "tests": tests, "params": list(params)}], "warnings": []}


STRENGTH = {"key": "denoise.strength", "type": "Real", "value": 0.35, "min": 0.0, "max": 1.0, "unit": "a.u.", "description": "How much to denoise"}
RADIUS = {"key": "denoise.radius", "type": "Integer", "value": 3, "min": 1, "max": 9, "step": 2}
KERNEL = {"key": "denoise.kernel", "type": "Categorical", "value": "box", "categories": ["box", "gaussian"]}
GAIN = {"key": "sharpen.gain", "type": "Real", "value": 2.0}
CHIP = {"key": "denoise.chip", "type": "String", "value": "v2", "readonly": True}


class TestKnobs(unittest.TestCase):
  def test_there_and_back(self):
    for knob, value in [(Knob('x', low=-1, high=3), 0.5), (Knob('x', low=1e-5, high=0.1, log=True), 1e-3), (Knob('x', 'integer', 1, 9, step=2), 7)]:
      with self.subTest(knob=knob):
        self.assertAlmostEqual(knob.from_unit(knob.to_unit(value)), value)

  def test_focus(self):
    """Most of a search's space goes to the values near the current one, and the others can still be tried"""
    for knob in (Knob('register', 'integer', 0, 65535, focus=(220, 220)), Knob('gain', 'real', -5, 1000, focus=(3.0, 1.0)), Knob('log', 'real', 1e-4, 1e4, log=True, focus=(1.0, 0.7))):
      with self.subTest(knob.name):
        self.assertEqual((knob.from_unit(0), knob.from_unit(1)), (knob.low, knob.high))
        units = [i / 50 for i in range(51)]
        values = [knob.from_unit(u) for u in units]
        self.assertEqual(values, sorted(values))
        for unit, value in zip(units[1:-1], values[1:-1]):
          self.assertAlmostEqual(knob.to_unit(value), unit, delta=0.01)
    tried = [Knob('register', 'integer', 0, 65535, focus=(220, 220)).from_unit(i / 1000) for i in range(1001)]
    self.assertGreater(sum(v <= 1000 for v in tried), 500)
    self.assertGreater(sum(v > 10000 for v in tried), 50)
    # outside of a range that was narrowed since
    self.assertGreater(Knob('x', low=0, high=10, focus=(1, 1)).to_unit(11), 1)

  def test_only_values_it_can_have(self):
    knob = Knob('x', 'integer', 1, 9, step=2)
    self.assertEqual({knob.from_unit(i / 50) for i in range(51)}, {1, 3, 5, 7, 9})
    self.assertEqual(knob.count, 5)
    knob = Knob('x', low=0.0, high=0.35, step=0.1)
    self.assertEqual([knob.from_unit(u) for u in (0, 0.9, 1)], [0.0, 0.3, 0.3])


class TestSpace(unittest.TestCase):
  def knob(self, spec, answer=None, name='x'):
    return parse_space({name: spec}, answer).knobs[0]

  def assertRefused(self, spec, *expected, answer=None, name='x'):
    with self.assertRaises(ConfigError) as context:
      parse_space({name: spec}, answer)
    for text in expected:
      self.assertIn(text, str(context.exception))

  def test_complete_by_itself(self):
    self.assertEqual(self.knob({'min': 0.0, 'max': 1}), Knob('x', 'real', 0.0, 1.0, parameter='x'))
    self.assertEqual(self.knob({'type': 'Integer', 'min': 1, 'max': 9, 'step': 2}), Knob('x', 'integer', 1, 9, step=2, parameter='x'))
    self.assertEqual(self.knob({'min': 1e-5, 'max': 0.1, 'log': True}).log, True)
    self.assertEqual(self.knob({'categories': ['b', 'a']}).categories, ('b', 'a'))
    self.assertEqual(self.knob({'type': 'Bool'}).categories, (False, True))

  def test_an_ambiguous_range_is_refused(self):
    """3.7 for a kernel size crashes runs, and only 0 and 1 for a threshold wastes them: we don't guess"""
    self.assertRefused({'min': 0, 'max': 10}, '`x`', 'type: Integer', 'type: Real')

  def test_what_the_project_says(self):
    answer = described(STRENGTH, RADIUS, KERNEL)
    space = parse_space({'denoise.strength': None, 'denoise.radius': {'max': 7}, 'denoise.kernel': {}}, answer)
    self.assertEqual(space.knobs, [
      Knob('denoise.strength', 'real', 0.0, 1.0, value=0.35, parameter='denoise.strength'),
      Knob('denoise.radius', 'integer', 1, 7, step=2, value=3, parameter='denoise.radius'),
      Knob('denoise.kernel', 'categorical', categories=('box', 'gaussian'), value='box', parameter='denoise.kernel'),
    ])
    self.assertEqual(space.notes, [])
    self.assertEqual(space.baseline_knobs(), {'denoise.strength': 0.35, 'denoise.radius': 3, 'denoise.kernel': 'box'})
    self.assertEqual(space.describe()[0], {
      "name": "denoise.strength", "type": "real", "low": 0.0, "high": 1.0, "log": False, "value": 0.35, "unit": "a.u.", "description": "How much to denoise"})

  def test_around_the_current_value(self):
    knob = self.knob({'around': 0.3}, described(STRENGTH), 'denoise.strength')
    self.assertAlmostEqual(knob.low, 0.245)
    self.assertAlmostEqual(knob.high, 0.455)
    # inside the project's range, and an integer moves by one at least
    self.assertEqual(self.knob({'around': 5}, described(STRENGTH), 'denoise.strength').high, 1.0)
    knob = self.knob({'type': 'Integer', 'value': 2, 'around': 0.1})
    self.assertEqual((knob.low, knob.high), (1, 3))
    self.assertRefused({'around': 0.3}, 'current value')
    self.assertRefused({'type': 'Real', 'value': 0, 'around': 0.3}, 'is 0 now')

  def test_a_guessed_range_says_so(self):
    space = parse_space({'sharpen.gain': None}, described(GAIN))
    self.assertEqual((space.knobs[0].low, space.knobs[0].high), (1.0, 4.0))
    self.assertIn('no range', space.notes[0])

  def test_patterns(self):
    answer = described(STRENGTH, RADIUS, KERNEL, GAIN, CHIP, {"key": "denoise.table", "type": "Real", "value": [1, 2, 3], "shape": [3]},
                       {"key": "denoise.__Version__", "type": "Categorical", "value": "1", "categories": ["1", "2"], "structural": True})
    names = lambda space: [p.name for p in parse_space(space, answer, {'denoise.radius': 3}).parameters]
    self.assertEqual(names({'denoise.*': None}), ['denoise.strength', 'denoise.kernel'])
    self.assertEqual(names({'denoise.*': {'around': 0.2}}), ['denoise.strength'])
    self.assertEqual(names({'denoise.*': None, 'denoise.kernel': False}), ['denoise.strength'])
    self.assertIn('denoise.table', parse_space({'denoise.*': None}, answer).notes[0])
    self.assertRefused(None, 'matches no parameter', answer=answer, name='color.*')
    self.assertRefused(None, 'params(context)', name='color.*')
    # what a parameter misses is often what the project would have said of it
    self.assertRefused({'type': 'Curve', 'around': 0.2}, 'did you mean `denoise.table`?', answer=answer, name='denoise.tabel')

  def test_the_configurations_disagree(self):
    """Night scenes have another strength: one value for all is searched, and we don't know where the baseline is"""
    answer = described(STRENGTH)
    answer['configurations'].append({"configs": ["night.yaml"], "tests": 2, "params": [{**STRENGTH, "value": 0.7, "max": 0.9}]})
    space = parse_space({'denoise.strength': None}, answer)
    self.assertIsNone(space.baseline_knobs())
    self.assertEqual(space.knobs[0].high, 0.9)
    self.assertIn('same value in all the tests', space.notes[0])

  def test_curves(self):
    table = [i * 16 for i in range(17)]
    space = parse_space({'gamma': {'points': 3, 'around': 0.2}}, described({'key': 'gamma', 'type': 'Integer', 'shape': [17], 'value': table, 'min': 0, 'max': 255}))
    self.assertEqual(len(space.knobs), 2)  # the first entry is 0: it stays there
    self.assertEqual(space.decode(space.baseline_knobs()), {'gamma': table})
    moved = space.decode({k.name: k.high for k in space.knobs})['gamma']
    self.assertEqual((len(moved), {type(v) for v in moved}), (17, {int}))
    self.assertEqual(moved, sorted(moved))
    self.assertGreater(moved[8], table[8])
    self.assertEqual(space.describe()[0]['type'], 'curve')
    with self.assertRaisesRegex(ConfigError, "`gamma` has a single entry"):
      parse_space({'gamma': {'type': 'Curve', 'value': [1]}})
    with self.assertRaisesRegex(ConfigError, "`x` is a Real: `points` doesn't apply to it."):
      parse_space({'x': {'type': 'Real', 'min': 0, 'max': 1, 'points': 3}})

  def test_curves_without_a_value(self):
    space = parse_space({'gains': {'type': 'Curve', 'size': 8, 'min': 0.5, 'max': 2.0}})
    self.assertIsNone(space.baseline_knobs())
    self.assertEqual(len(space.decode({k.name: k.low for k in space.knobs})['gains']), 8)

  def test_curves_have_the_settings_of_curves_py(self):
    from qaboard.tuning import curves, space
    self.assertEqual(space.CURVE_FIELDS, curves.KEYS)

  def test_what_looks_wrong_is_said(self):
    notes = lambda space: ' '.join(parse_space(space, described(STRENGTH)).notes)
    self.assertIn('beyond what the project allows', notes({'denoise.strength': {'max': 2.0}}))
    self.assertIn('did you mean `denoise.strength`', notes({'denoise.strenght': {'min': 0.0, 'max': 1.0}}))
    self.assertIn('outside of the range', notes({'denoise.strength': {'min': 0.5}}))

  def test_errors(self):
    self.assertRefused({'min': 1.0, 'max': 0.0}, 'smaller')
    self.assertRefused({'min': 0.0, 'max': 1.0, 'log': True}, 'above 0')
    self.assertRefused({'type': 'Integer', 'min': 0.5, 'max': 3}, 'whole numbers')
    self.assertRefused({'categories': ['a']}, 'preset_params')
    self.assertRefused({'categories': ['a', 'a']}, 'twice')
    self.assertRefused({'categories': ['a', 'b'], 'min': 1}, "doesn't apply")
    self.assertRefused({'type': 'Float', 'min': 0, 'max': 1}, 'unknown `type: Float`')
    self.assertRefused({'mim': 0.0, 'max': 1.0}, 'Did you mean `min`')
    self.assertRefused({'low': 0.0, 'high': 1.0}, '`low`', '`min`')
    self.assertRefused({'min': 0.0}, '`max`')
    self.assertRefused(None, 'params(context)')
    self.assertRefused(None, 'read-only', answer=described(CHIP), name='denoise.chip')


class TestConfig(unittest.TestCase):
  VALID = {'objective': {'psnr': 'max'}, 'search_space': {'x': {'min': 0.0, 'max': 1.0}}}

  def test_valid(self):
    self.assertEqual(check_config(self.VALID), [])
    self.assertEqual(check_config({**self.VALID, 'evaluations': 20, 'solver': {'sampler': 'random', 'seed': 3}, 'early_stopping': 5, 'constraints': {'ms': {'max': 20}}}), [])
    # the project may say the rest: `qa optimize` tells
    self.assertEqual(check_config({**self.VALID, 'search_space': {'denoise.*': None, 'x': {'min': 0}, 'y': {'min': 0, 'max': 3}}}), [])

  def test_all_the_problems_at_once(self):
    errors = check_config({'evaluations': 0, 'search_space': {}, 'solver': {'nb_startup': 5}, 'objectives': {}})
    for text in ('`objective`', 'evaluations', 'search_space', 'nb_startup', 'Did you mean `objective`?'):
      self.assertTrue(any(text in e for e in errors), (text, errors))

  def test_the_same_messages_as_the_web_app(self):
    fixture = json.loads((Path(__file__).parent / 'fixtures/tuning-config.json').read_text(encoding='utf-8'))
    for case in fixture['cases']:
      with self.subTest(case['name']):
        config = read_yaml(case['config'])
        errors = check_config(config, docs='{docs}')
        if not errors and 'described' in case:
          try:
            parse_space(config['search_space'], case['described'], config.get('preset_params'))
          except ConfigError as e:
            errors = e.messages
        self.assertEqual(errors, case['errors'])

  def test_the_same_search_space_as_the_web_app(self):
    """With what the project's params() says: notes, how many knobs, the recommended budget, and what's searched mostly near its current value"""
    fixture = json.loads((Path(__file__).parent / 'fixtures/tuning-config.json').read_text(encoding='utf-8'))
    for case in fixture['described']:
      with self.subTest(case['name']):
        config = read_yaml(case['config'])
        try:
          space = parse_space(config['search_space'], fixture['answers'].get(case['answer']), config.get('preset_params'))
        except ConfigError as e:
          self.assertEqual(e.messages, case['errors'])
          continue
        self.assertEqual(case['errors'], [])
        self.assertEqual(space.notes, case['notes'])
        self.assertEqual([len(space.knobs), recommended_evaluations(space.knobs), recommended_startup(space.knobs)], [case['knobs'], case['evaluations'], case['startup']])
        if 'focus' in case:
          self.assertEqual({p['name']: p['focus'] for p in space.describe() if 'focus' in p}, case['focus'])

  def test_the_previous_format(self):
    docs = 'https://qa.example.com/docs/auto-optimization'
    errors = check_config({**self.VALID, 'search_space': [{'Real': {'name': 'x', 'low': 0, 'high': 1}}]}, docs=docs)
    self.assertIn('is a mapping now', errors[0])
    self.assertIn(docs, errors[-1])
    self.assertIn('constraints', check_config({**self.VALID, 'objective': {'ms': {'goal': 'min', 'loss': 'relu_shift'}}})[0])

  def test_others(self):
    for change, expected in [
      ({'pareto': True}, 'two or three metrics'), ({'pareto': 'yes'}, '`true` or `false`'), ({'early_stopping': {'wait': 3}}, 'wait'),
      ({'preset_params': {'x': 1}}, 'both in'), ({'solver': {'sampler': 'grid'}}, 'grid'), ({'constraints': {'ms': 20}}, '{max: 20}'),
      ({'search_space': {'x': 3}}, 'must be a mapping'),
    ]:
      with self.subTest(change=change):
        errors = check_config({**self.VALID, **change})
        self.assertEqual(len(errors), 1, errors)
        self.assertIn(expected, errors[0])
    self.assertEqual(len(check_config(['a'])), 1)
    self.assertEqual(len(check_config(None)), 1)

  def test_defaults(self):
    options = parse_options(self.VALID)
    self.assertEqual({k: options[k] for k in ('evaluations', 'parallel_sampling', 'pareto', 'baseline', 'resume')},
                     {'evaluations': None, 'parallel_sampling': 1, 'pareto': False, 'baseline': True, 'resume': True})
    self.assertEqual(parse_solver(None), {'sampler': 'gp', 'seed': 101, 'n_startup_trials': None})


class TestObjective(unittest.TestCase):
  def test_forms(self):
    objective = parse_objective(yaml.safe_load("""
      psnr: max
      ms: {goal: min, weight: 0.5, over: worst}
      luma: {target: 0.18}
      ssim:
    """))
    self.assertEqual([o['goal'] for o in objective.values()], ['max', 'min', 'target', None])
    self.assertEqual(objective['ms'], {'goal': 'min', 'weight': 0.5, 'target': None, 'over': 'worst'})

  def test_errors(self):
    for options, expected in [('higher', 'expected `max`'), (3, 'or a mapping'), ({'weight': 0}, 'positive'), ({'goal': 'target'}, '`target: <number>`'),
                              ({'goal': 'max', 'target': 3}, '`constraints`'), ({'over': 'p90'}, 'median'), ({'wieght': 2}, 'Did you mean `weight`')]:
      with self.subTest(options=options), self.assertRaises(ConfigError) as context:
        parse_objective({'psnr': options})
      self.assertIn(expected, str(context.exception))
      self.assertIn('psnr', str(context.exception))

  def scorer(self, objective, reference, constraints=None):
    return Scorer(parse_objective(objective), parse_constraints(constraints), Measures(reference), set(reference))

  def test_a_score_is_the_change_from_the_reference(self):
    """Metrics of any unit add up: 10% of 40 dB counts as much as 10% of 200 ms"""
    scorer = self.scorer({'psnr': 'max', 'ms': 'min'}, {'a': {'psnr': 40, 'ms': 100}, 'b': {'psnr': 40, 'ms': 300}})
    self.assertEqual(scorer.score(scorer_measures := Measures({'a': {'psnr': 40, 'ms': 100}, 'b': {'psnr': 40, 'ms': 300}})).score, 0)
    self.assertEqual(scorer_measures.succeeded, {'a', 'b'})
    score = scorer.score(Measures({'a': {'psnr': 44, 'ms': 100}, 'b': {'psnr': 44, 'ms': 300}}))
    self.assertAlmostEqual(score.losses['psnr'], -0.1)
    self.assertAlmostEqual(score.score, -0.05)

  def test_negative_and_null_references(self):
    score = self.scorer({'db': 'max'}, {'a': {'db': -20}}).score(Measures({'a': {'db': -18}}))
    self.assertAlmostEqual(score.score, -0.1)
    score = self.scorer({'errors': 'min'}, {'a': {'errors': 0}}).score(Measures({'a': {'errors': 2}}))
    self.assertAlmostEqual(score.score, 2)

  def test_over(self):
    reference, tried = {'a': {'v': 10}, 'b': {'v': 20}, 'c': {'v': 60}}, Measures({'a': {'v': 10}, 'b': {'v': 20}, 'c': {'v': 90}})
    metrics = lambda options: self.scorer({'v': options}, reference).score(tried).metrics['v']
    self.assertEqual(metrics({'goal': 'min'}), 40)
    self.assertEqual(metrics({'goal': 'min', 'over': 'median'}), 20)
    self.assertEqual(metrics({'goal': 'min', 'over': 'worst'}), 90)
    self.assertEqual(metrics({'goal': 'max', 'over': 'worst'}), 10)
    self.assertEqual(metrics({'target': 20, 'over': 'worst'}), 90)

  def test_targets(self):
    scorer = self.scorer({'luma': {'target': 0.2}}, {'a': {'luma': 0.3}})
    self.assertLess(scorer.score(Measures({'a': {'luma': 0.12}})).score, 0)
    self.assertGreater(scorer.score(Measures({'a': {'luma': 0.05}})).score, 0)

  def test_limits(self):
    """A limit holds for every run, unless said otherwise, and it's not a trade-off"""
    reference = {'a': {'psnr': 40, 'ms': 10}, 'b': {'psnr': 40, 'ms': 15}}
    scorer = self.scorer({'psnr': 'max'}, reference, {'ms': {'max': 20}})
    within, beyond = (scorer.score(Measures({'a': {'psnr': psnr, 'ms': 5}, 'b': {'psnr': psnr, 'ms': ms}})) for psnr, ms in ((39, 20), (60, 23)))
    self.assertTrue(within.feasible)
    self.assertFalse(beyond.feasible)
    self.assertEqual(beyond.violations, {'ms': 3})
    self.assertLess(within.rank, beyond.rank)
    self.assertTrue(self.scorer({'psnr': 'max'}, reference, {'ms': {'max': 20, 'over': 'mean'}}).score(Measures({'a': {'psnr': 60, 'ms': 5}, 'b': {'psnr': 60, 'ms': 23}})).feasible)


class TestHistory(unittest.TestCase):
  def setUp(self):
    folder = tempfile.TemporaryDirectory()
    self.addCleanup(folder.cleanup)
    self.path = Path(folder.name) / 'history.jsonl'

  def test_reads_what_it_wrote(self):
    history = History(self.path)
    self.assertTrue(history.empty)
    space = history.use_space([{"name": "x"}])
    history.start(1)
    history.end(Evaluation(1, None, 'baseline', Measures({'a': {'psnr': 31.123456789}, 'b': None}), space, baseline=True))
    history.start(2)
    history.end(Evaluation(2, {'x': 0.5, 'c': 'box'}, 'explore', None, space))
    history.start(3)
    again = History(self.path)
    self.assertEqual([(e.number, e.knobs, e.why, e.baseline) for e in again.evaluations], [(1, None, 'baseline', True), (2, {'x': 0.5, 'c': 'box'}, 'explore', False)])
    self.assertEqual(again.evaluations[0].measures.tests, {'a': {'psnr': 31.1235}, 'b': None})
    self.assertIsNone(again.evaluations[1].measures)
    # 3 was interrupted: its runs are in its batch, so its number isn't used again
    self.assertEqual(again.next_number(), 4)
    self.assertEqual(again.spaces, {space: [{"name": "x"}]})

  def test_two_searches_in_one_history_count_once(self):
    for knobs in ({'x': 0.1}, {'x': 0.9}):
      History(self.path).end(Evaluation(1, knobs, 'explore', None, ''))
    self.assertEqual([e.knobs for e in History(self.path).evaluations], [{'x': 0.9}])

  def test_the_tests_are_written_once(self):
    history = History(self.path)
    for number in (1, 2, 3):
      history.end(Evaluation(number, {'x': number}, 'explore', Measures({'some/long/name.jpg': {'psnr': 1.0}})))
    self.assertEqual(self.path.read_text().count('some/long/name.jpg'), 1)

  def test_killed_as_it_wrote(self):
    history = History(self.path)
    history.end(Evaluation(1, {'x': 1}, 'explore', Measures({'a': {'psnr': 1.0}})))
    with self.path.open('a') as f:
      f.write('{"evaluation": 2, "kno')
    history = History(self.path)
    self.assertEqual(len(history.evaluations), 1)
    history.end(Evaluation(2, {'x': 2}, 'explore', Measures({'a': {'psnr': 1.0}})))
    self.assertEqual(len(History(self.path).evaluations), 2)

  def test_not_a_history(self):
    self.path.write_text('{"op_code": 0, "worker_id": "..."}\n')
    with self.assertRaises(ValueError) as context:
      History(self.path)
    self.assertIn('--checkpoint', str(context.exception))


def measures(**tests):
  return Measures({name: None if value is None else {'loss': float(value)} for name, value in tests.items()})


class SearchCase(unittest.TestCase):
  def search(self, evaluate, history=None, space=None, **config):
    """`evaluate(params)` returns Measures, None, or the number its only run measured. What was reported is in self.reports"""
    options = parse_options({'objective': {'loss': 'min'}, 'evaluations': 10, 'solver': {'sampler': 'random'}, **config})
    self.reports = []
    def run(number, knobs, params):
      result = evaluate(params)
      return result if result is None or isinstance(result, Measures) else measures(a=result)
    return Search(parse_space(space or {'x': {'min': 0.0, 'max': 1.0}}), options, history or History(), run, self.reports.append)


class TestSearch(SearchCase):
  def test_the_baseline_first(self):
    search = self.search(lambda params: 2.0 if not params else 1 + (params['x'] - 0.3) ** 2)
    self.assertEqual(search.run(), 'done')
    self.assertEqual(len(self.reports), 10)
    first = self.reports[0]
    self.assertEqual((first.params, first.evaluation.baseline, first.score.score, first.is_best), ({}, True, 0, True))
    self.assertTrue(all('x' in r.params for r in self.reports[1:]))
    best = search.best()
    self.assertLess(search.scores[best.number].score, -0.4)
    self.assertEqual([r.evaluation.number for r in self.reports if r.is_best][-1], best.number)

  def test_nothing_beats_the_baseline(self):
    search = self.search(lambda params: 1.0)
    search.run()
    self.assertTrue(search.best().baseline)

  def test_without_a_baseline(self):
    search = self.search(lambda params: params['x'], baseline=False)
    search.run()
    self.assertTrue(all(r.params for r in self.reports))
    self.assertEqual(search.reference.number, 1)

  def test_crashing_on_hard_tests_is_not_better(self):
    """The mean of the tests that are left would say it is: the hard ones have the largest losses"""
    def evaluate(params):
      return measures(easy=1, hard=9) if params.get('x', 0) < 0.5 else measures(easy=1, hard=None)
    search = self.search(evaluate)
    search.run()
    failed = [r for r in self.reports if r.params.get('x', 0) >= 0.5]
    self.assertTrue(failed)
    for r in failed:
      self.assertIsNone(r.score)
      self.assertIn('crashed on 1 of 2 tests', r.failure)
      self.assertFalse(r.is_best)

  def test_tests_that_fail_in_the_baseline_are_left_out(self):
    search = self.search(lambda params: measures(ok=params.get('x', 1), broken=None if not params or params['x'] > 0.2 else 100))
    search.run()
    self.assertEqual(search.failures, {})
    self.assertEqual(search.scorer.tests, ['ok'])

  def test_a_baseline_that_fails(self):
    """Code that can't run without the parameters: the first evaluation that works is the reference"""
    search = self.search(lambda params: params['x'] if params else None)
    search.run()
    self.assertEqual(list(search.failures), [1])
    self.assertEqual(search.reference.number, 2)
    self.assertEqual(search.scores[2].score, 0)

  def test_gives_up_when_everything_fails(self):
    search = self.search(lambda params: measures(a=None), evaluations=50)
    with self.assertRaises(SearchError) as context:
      search.run()
    self.assertIn('crashed on 1 of 1 test', str(context.exception))
    self.assertEqual(len(self.reports), 5)

  def test_limits(self):
    """The best is within the limits, even if others score better"""
    def evaluate(params):
      x = params.get('x', 0.1)
      return Measures({'a': {'loss': 2 - x, 'ms': 100 * x}})
    search = self.search(evaluate, constraints={'ms': {'max': 50}}, evaluations=20)
    search.run()
    best = search.best()
    self.assertLessEqual(best.knobs['x'], 0.5)
    self.assertTrue(any(s.score < search.scores[best.number].score for s in search.scores.values()))

  def test_over_the_limit_from_the_start(self):
    """The closest to the limit is the best until one respects it"""
    search = self.search(lambda params: Measures({'a': {'loss': 1, 'ms': 100 - 10 * params.get('x', 0)}}), constraints={'ms': {'max': 50}})
    search.run()
    self.assertFalse(search.scores[search.best().number].feasible)
    self.assertEqual(search.best().knobs['x'], max(r.params.get('x', 0) for r in self.reports))

  def test_stops_once_it_converged(self):
    # a smooth bowl: solved long before the budget
    search = self.search(lambda params: 1 + (params.get('x', 0.9) - 0.3)**2, evaluations=60, early_stopping=True, solver={})
    self.assertEqual(search.run(), 'stopped_early')
    self.assertLess(len(search.scores), 30)
    self.assertLess(search.scores[search.best().number].losses['loss'], search.scores[1].losses['loss'])

  def test_early_stopping(self):
    search = self.search(lambda params: 1.0, evaluations=50, early_stopping=4)
    self.assertEqual(search.run(), 'stopped_early')
    self.assertEqual(len(self.reports), 5)

  def test_every_combination(self):
    search = self.search(lambda params: 1.0, space={'c': {'categories': ['a', 'b']}, 'b': {'type': 'Bool'}}, evaluations=50, baseline=False)
    self.assertEqual(search.run(), 'exhausted')
    self.assertEqual(len({json.dumps(r.params, sort_keys=True) for r in self.reports}), 4)

  def test_not_a_number(self):
    search = self.search(lambda params: Measures({'a': {} if params else {'loss': 1.0}}), evaluations=3)
    search.run()
    self.assertIn('returned no loss', search.failures[2])


class TestWithoutResults(SearchCase):
  def test_it_gives_up_and_goes_on_later(self):
    """The server refuses us, the disk is full...: it isn't the parameters' fault"""
    path = Path(tempfile.mkdtemp()) / 'history.jsonl'
    works = lambda number, knobs, params: Measures({'a': {'loss': 1 + params.get('x', 0.5)}})
    calls = []
    def breaks(number, knobs, params):
      calls.append(number)
      return works(number, knobs, params) if number < 4 else None
    with self.assertRaisesRegex(SearchError, '5 evaluations in a row gave no results'):
      self.raw_search(breaks, History(path), 30).run()
    self.assertEqual(calls, list(range(1, 9)))
    search = self.raw_search(works, History(path), 12)
    # the model doesn't think those parameters crash
    self.assertEqual(len(search.observations()), 3)
    self.assertEqual(search.run(), 'done')
    self.assertEqual(len(search.scores), 7)

  def raw_search(self, evaluate, history, evaluations):
    options = parse_options({'objective': {'loss': 'min'}, 'search_space': {}, 'evaluations': evaluations})
    return Search(parse_space({'x': {'min': 0.0, 'max': 1.0}}), options, history, evaluate)


class TestParallel(SearchCase):
  def test_uses_its_slots_and_reports_in_order(self):
    """QA-Board's server deletes the iterations' batches up to the one reported: an earlier one may still run"""
    running, most, calls, lock = [0], [0], [0], threading.Lock()
    def evaluate(params):
      with lock:
        running[0] += 1
        most[0] = max(most[0], running[0])
        calls[0] += 1
        wait = [0.15, 0.01, 0.08, 0.02][calls[0] % 4]
      time.sleep(wait)
      with lock:
        running[0] -= 1
      return params.get('x', 1)
    self.search(evaluate, evaluations=12, parallel_sampling=4).run()
    self.assertEqual(most[0], 4)
    self.assertEqual([r.evaluation.number for r in self.reports], list(range(1, 13)))

  def test_errors_stop_it(self):
    def explodes(params):
      raise RuntimeError("infrastructure on fire")
    with self.assertRaises(RuntimeError):
      self.search(explodes, parallel_sampling=2).run()


class TestNoisy(SearchCase):
  KINDS = {'kind': {'categories': ['a', 'b', 'c', 'd', 'e', 'f'], 'value': 'a'}}

  def noisy(self, loss, scale, **config):
    rng = np.random.default_rng(3)
    return self.search(lambda params: loss(params) + scale * rng.normal(), noisy=True, solver={'seed': 1}, **config)

  def test_the_best_is_not_the_luckiest(self):
    """One of 30 measures of a flat function is always much better than the others: it doesn't make its values better"""
    search = self.noisy(lambda params: 1.0, 0.1, evaluations=30)
    search.run()
    measured, best = min(s.score for s in search.scores.values()), search.best()
    believed = search.believed[best.number][0][0] - search.believed[1][0][0]
    self.assertLess(measured, -0.1)
    self.assertGreater(believed, measured / 2)

  def test_choices_run_again(self):
    search = self.noisy(lambda params: 1 - 0.2 * (params.get('kind') == 'c'), 0.1, evaluations=30, space=self.KINDS)
    self.assertEqual(search.run(), 'done')
    self.assertEqual(len(self.reports), 30)
    self.assertEqual(len({r.evaluation.number for r in self.reports}), 30)
    self.assertEqual(search.best().knobs, {'kind': 'c'})
    noise = Progress(search).noise()
    self.assertGreater(len(noise['best']['evaluations']), 2)
    self.assertAlmostEqual(noise['best']['expected'], -0.2, delta=0.12)
    last = [r for r in self.reports if r.is_best][-1]
    self.assertEqual(last.evaluation.knobs, {'kind': 'c'})
    self.assertEqual(Progress(search).iteration_run(self.reports[-1])['data']['tuning']['why'], 'confirm')

  def test_numbers_only_run_again_at_the_end(self):
    search = self.noisy(lambda params: (params.get('x', 0.9) - 0.3)**2, 0.02, evaluations=25)
    search.run()
    why = [e.why for e in search.history.evaluations]
    self.assertNotIn('confirm', why[:-3])
    self.assertEqual(why[-1], 'confirm')
    first = [e.knobs['x'] for e in search.history.evaluations if e.knobs and e.why != 'confirm']
    self.assertEqual(len(first), len(set(first)))
    self.assertAlmostEqual(search.best().knobs['x'], 0.3, delta=0.15)

  def test_metrics_that_are_not_noisy(self):
    said = []
    search = self.search(lambda params: 1 - 0.2 * (params.get('kind') == 'c'), noisy=True, solver={'seed': 1}, evaluations=30, space=self.KINDS)
    search.log = said.append
    self.assertEqual(search.run(), 'exhausted')
    self.assertEqual(len([m for m in said if 'aren\'t noisy' in m]), 1)
    self.assertLessEqual(len(self.reports), 10)
    self.assertEqual(Progress(search).noise(), {'identical': True})
    # the last one reported as the best, whose runs are kept: not the first that ran these values
    self.assertEqual(search.best().number, [r.evaluation.number for r in self.reports if r.is_best][-1])

  def test_the_best_named_at_the_end_is_the_one_whose_runs_are_kept(self):
    for seed in range(6):
      rng = np.random.default_rng(seed)
      search = self.search(lambda params: 1 + 0.1 * rng.normal(), noisy=True, solver={'seed': seed}, evaluations=12)
      search.run()
      last = [r.evaluation.number for r in self.reports if r.is_best][-1]
      self.assertEqual(search.best().number, last)
      self.assertEqual(Progress(search).noise()['best']['iteration'], last)
      self.reports.clear()

  def test_in_parallel_and_resumed(self):
    history = History()
    for evaluations in (10, 20):
      search = self.noisy(lambda params: 1 - 0.2 * (params.get('kind') == 'c'), 0.1, evaluations=evaluations, parallel_sampling=3, space=self.KINDS, history=history)
      search.run()
    self.assertEqual(sorted(e.number for e in history.evaluations), list(range(1, 21)))


class TestPareto(SearchCase):
  def test_front(self):
    search = self.search(lambda params: Measures({'a': {'a': 1 + params.get('x', 0), 'b': 2 - params.get('x', 0)}}),
                         objective={'a': 'min', 'b': 'min'}, pareto=True, evaluations=8)
    search.run()
    self.assertEqual(len(search.front()), 8)
    self.assertEqual(sum(r.is_best for r in self.reports) >= 1, True)


class TestResume(SearchCase):
  def setUp(self):
    folder = tempfile.TemporaryDirectory()
    self.addCleanup(folder.cleanup)
    self.path = Path(folder.name) / 'history.jsonl'

  def again(self, evaluate, **config):
    return self.search(evaluate, history=History(self.path), **config)

  def test_the_budget_is_the_total(self):
    f = lambda params: params.get('x', 1)
    self.again(f, evaluations=5).run()
    search = self.again(f, evaluations=8)
    search.run()
    self.assertEqual([r.evaluation.number for r in self.reports], [6, 7, 8])
    self.again(f, evaluations=8).run()
    self.assertEqual(self.reports, [])

  def test_another_objective_on_the_same_measures(self):
    """Weights, limits, even which way is better: scores are computed again from what was measured"""
    f = lambda params: Measures({'a': {'loss': params.get('x', 0.5), 'ms': 10}})
    self.again(f, evaluations=6, constraints={'ms': {'max': 20}}).run()
    lowest = self.again(f, evaluations=6, constraints={'ms': {'max': 20}}).best().knobs
    highest = self.again(f, evaluations=6, objective={'loss': 'max'}).best().knobs
    self.assertLess(lowest['x'], highest['x'])

  def test_a_wider_range_and_another_parameter(self):
    f = lambda params: 2 - params.get('x', 0)
    self.again(f, evaluations=8, solver={}).run()
    search = self.again(f, evaluations=14, solver={}, space={'x': {'min': 0.0, 'max': 3.0}, 'y': {'min': 0.0, 'max': 1.0}})
    search.run()
    # what it learned before says where to go
    self.assertGreater(search.best().knobs['x'], 2)
    self.assertTrue(all('y' in r.params for r in self.reports))

  def test_interrupted_during_the_baseline(self):
    def interrupted(params):
      raise KeyboardInterrupt
    with self.assertRaises(KeyboardInterrupt):
      self.again(interrupted, evaluations=3).run()
    search = self.again(lambda params: params.get('x', 1), evaluations=3)
    search.run()
    self.assertEqual([(e.number, e.baseline) for e in search.history.evaluations], [(2, True), (3, False), (4, False)])

  def test_a_curve_that_changed(self):
    """Further around the current value, its knobs are the same; with other points, they aren't"""
    f = lambda params: abs(params['c'][8] - 11) if params else 2
    space = lambda **fields: {'c': {'value': [10.0] * 9, 'points': 3, 'integer': False, **fields}}
    self.again(f, evaluations=6, space=space(around=0.1)).run()
    search = self.again(f, evaluations=6, space=space(around=0.3))
    search.run()
    self.assertEqual(len(search.observations()), 6)
    search = self.again(f, evaluations=7, space=space(points=4))
    search.run()
    self.assertEqual(len(search.observations()), 2)  # the baseline, and the new one
    self.assertEqual(len(search.scores), 7)


if __name__ == '__main__':
  unittest.main()
