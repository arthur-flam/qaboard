"""
Tests for qaboard/active_tuning.py: `qaboard.tune()`, automated tuning for code that calls start_run(). Scripts like a user's, against the
fake server of test_active_run.py.
"""
import importlib.util
import json
import unittest

from tests.test_active_run import ActiveRunTestCase


TUNE = """
import json, os, qaboard as qb
def train(params):
  for input in ('street', 'night'):
    with qb.start_run(input=input, configs=['resnet50'], capture_output=False) as run:
      assert run.params['lr'] == params['lr'], run.params
      run.log_metrics({'loss': 1 + (params['lr'] - 0.3) ** 2, 'ms': 10})
best = qb.tune(train, experiment='lr-search', objective={'loss': 'min'}, search_space={'lr': {'value': 0.8, 'min': 0.0, 'max': 1.0}},
               evaluations=int(os.environ.get('EVALUATIONS', 8)))
print(json.dumps({'params': best.params, 'score': best.best.score, 'metrics': best.metrics, 'from': best.reference.params, 'n': len(best.evaluations), 'url': best.url}))
"""


class TestTune(ActiveRunTestCase):
  def tune(self, code=TUNE, server=None, **env):
    return self.python(code=code, server=server, **env)

  def test_finds_better_values_and_says_it(self):
    server = self.server()
    result = self.tune(server=server)
    self.assertEqual(result.returncode, 0, result.stderr)
    found = json.loads(result.stdout.splitlines()[-1])
    self.assertLess(abs(found['params']['lr'] - 0.3), 0.15)
    self.assertLess(found['score'], -0.15)
    self.assertEqual((found['from'], found['n'], found['metrics']['ms']), ({'lr': 0.8}, 8, 10))
    self.assertIn('/kitefin/detector/commit/', found['url'])

    ended = [body for body in server.outputs() if not body.get('is_pending')]
    runs = [body for body in ended if body['input_type'] != 'optim_iteration']
    iterations = [body for body in ended if body['input_type'] == 'optim_iteration']
    # the runs are in the experiment, with what was tried as tuning parameters: the configurations stay those of the test
    self.assertEqual(len(runs), 16)
    self.assertEqual({body['batch_label'] for body in ended}, {'@alice| lr-search'})
    self.assertTrue(all(body['configurations'] == ['resnet50'] for body in runs))
    self.assertEqual(len({body['output_directory'] for body in runs}), 16)
    # the first evaluation is the current values
    self.assertEqual([body['metrics']['iteration'] for body in iterations], list(range(1, 9)))
    self.assertEqual(iterations[0]['extra_parameters'], {'lr': 0.8})
    self.assertEqual((iterations[0]['metrics']['objective'], iterations[0]['data']['tuning']['baseline']), (0, True))

    batches = [body['data'] for _, path, body, *_ in server.requests if path == '/api/v1/batch/']
    self.assertEqual((batches[0]['optimization_status'], batches[-1]['optimization_status']), ('running', 'done'))
    self.assertTrue(all(data['optimization'] and not data.get('is_best_iter') for data in batches))
    self.assertTrue(batches[0]['optimization_config']['sdk'])
    self.assertEqual(batches[-2]['best_params'], found['params'])

  def test_running_it_again_continues(self):
    server = self.server()
    self.assertEqual(self.tune(server=server).returncode, 0)
    again = self.tune(server=server, EVALUATIONS='10')
    self.assertEqual(again.returncode, 0, again.stderr)
    self.assertIn('8 evaluations were already done on this commit', again.stderr)
    self.assertEqual(json.loads(again.stdout.splitlines()[-1])['n'], 10)
    iterations = [body['metrics']['iteration'] for body in server.outputs() if body['input_type'] == 'optim_iteration']
    self.assertEqual(iterations, list(range(1, 11)))

  def test_without_runs_nor_server(self):
    """The function returns its metrics. A crash is a failed evaluation, and the search goes on"""
    result = self.tune("""
import qaboard as qb
def evaluate(params):
  if params['x'] > 0.5: raise MemoryError('too big')
  return {'loss': 1 - params['x'], 'notes': 'text'}
best = qb.tune(evaluate, experiment='x', objective={'loss': 'min'}, search_space={'x': {'min': 0.0, 'max': 1.0}}, evaluations=12, share=False)
failed = [e for e in best.evaluations if e.score is None]
assert failed and all(e.params['x'] > 0.5 and 'crashed' in e.failure for e in failed), best.evaluations
assert 0.3 < best.params['x'] <= 0.5 and best.url is None, best
""")
    self.assertEqual(result.returncode, 0, result.stderr)
    self.assertIn('MemoryError: too big', result.stderr)

  def test_curves_limits_and_threads(self):
    result = self.tune("""
import numpy as np, qaboard as qb
table = np.linspace(0, 1, 33)
def evaluate(params):
  gamma = np.array(params['gamma'])
  assert gamma.shape == (33,) and (np.diff(gamma) >= 0).all()
  with qb.start_run(input='chart', capture_output=False) as run:
    run.log_metrics({'error': float(abs(gamma - table ** 0.9).mean()) + 0.01, 'size': params['size']})
best = qb.tune(evaluate, experiment='gamma', objective={'error': 'min'}, constraints={'size': {'max': 5}}, parallel=3, evaluations=15,
               search_space={'gamma': {'value': table, 'around': 0.3}, 'size': {'type': 'Integer', 'value': 4, 'min': 1, 'max': 9}})
assert best.best.score < 0 and best.best.within_limits and best.params['size'] <= 5, best
assert len(best.params['gamma']) == 33 and len(best.evaluations) == 15
""", QA_OFFLINE='1')
    self.assertEqual(result.returncode, 0, result.stderr)

  @unittest.skipUnless(importlib.util.find_spec('optuna'), "needs qaboard[optuna]")
  def test_an_optuna_sampler_and_noisy_metrics(self):
    server = self.server()
    result = self.tune("""
import optuna, random, qaboard as qb
random.seed(1)
def evaluate(params):
  return {'loss': 1 + (params['x'] - 0.3) ** 2 + random.gauss(0, 0.01)}
best = qb.tune(evaluate, experiment='x', objective={'loss': 'min'}, search_space={'x': {'min': 0.0, 'max': 1.0, 'value': 0.9}}, evaluations=20,
               noisy=True, solver={'sampler': optuna.samplers.TPESampler(seed=1)})
assert abs(best.params['x'] - 0.3) < 0.2 and -0.3 < best.expected_score < -0.2, best
assert best.evaluations[-1].params in [e.params for e in best.evaluations[:-1]]
""", server=server)
    self.assertEqual(result.returncode, 0, result.stderr)
    self.assertIn('Without luck, probably', result.stderr)
    batches = [body['data'] for _, path, body, *_ in server.requests if path == '/api/v1/batch/']
    config = batches[0]['optimization_config']
    self.assertEqual((config['sampler'], config['noisy']), ('TPESampler', True))
    self.assertEqual(batches[-1]['optimization_noise']['identical'], False)

  def test_problems(self):
    """Said at once: nothing ran for hours"""
    ok = "objective={'loss': 'min'}, search_space={'x': {'min': 0.0, 'max': 1.0}}"
    for code, expected in [
      (f"lambda p: None, {ok}", "evaluate() started no run and returned nothing"),
      (f"lambda p: 3, {ok}", "returns its metrics as a mapping"),
      ("lambda p: {'loss': 1}, objective={'loss': None}, search_space={'x': {'min': 0.0, 'max': 1.0}}", "whether higher or lower values of loss are better"),
      ("lambda p: {'loss': 1}, objective={'loss': 'min'}, search_space={'x': {'min': 0, 'max': 1}}", "say `type: Integer`"),
      ("lambda p: p['y'], objective={'loss': 'min'}, search_space={'x': {'min': 0.0, 'max': 1.0, 'value': 0.5}}", "KeyError: 'y'"),
      (f"lambda p: p['y'], {ok}", "The first 5 evaluations all failed"),
    ]:
      with self.subTest(code=code):
        result = self.tune(f"import qaboard as qb\nqb.tune({code}, experiment='x', evaluations=8, resume=False)", QA_OFFLINE='1')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(expected, result.stderr)

  def test_which_way_is_better_as_the_code_declares_it(self):
    result = self.tune("""
import qaboard as qb
def evaluate(params):
  with qb.start_run(input='a', capture_output=False) as run:
    run.log_metrics({'mAP': qb.Metric(params['x'], smaller_is_better=False)})
best = qb.tune(evaluate, experiment='x', objective={'mAP': None}, search_space={'x': {'min': 0.1, 'max': 1.0}}, evaluations=8)
assert best.params['x'] > 0.8, best
""", QA_OFFLINE='1')
    self.assertEqual(result.returncode, 0, result.stderr)

  def test_code_written_for_wandb(self):
    """It names its own group: its runs are measured, in the tuning's experiment"""
    server = self.server()
    result = self.tune("""
import qaboard as qb, qaboard.integrations.wandb as wandb
def train(params):
  with wandb.init(project="kitefin/detector", group="my-group", name="coco", config={"lr": params["lr"]}) as run:
    run.log({"loss": (params["lr"] - 0.3) ** 2 + 1})
best = qb.tune(train, experiment='lr-search', objective={'loss': 'min'}, search_space={'lr': {'min': 0.0, 'max': 1.0}}, evaluations=4)
assert len(best.evaluations) == 4 and not any(e.failure for e in best.evaluations), best.evaluations
""", server=server)
    self.assertEqual(result.returncode, 0, result.stderr)
    self.assertEqual({body['batch_label'] for body in server.outputs()}, {'@alice| lr-search'})
