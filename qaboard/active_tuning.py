"""
`qaboard.tune()`: automated tuning for code that isn't started by `qa`: training loops, notebooks, evaluation scripts.

    def train(params):
      with qb.start_run(input="coco-mini") as run:
        run.log_metrics({"mAP": fit(lr=params["lr"], gamma=params["gamma"])})

    best = qb.tune(train, experiment="detector/lr-search", objective={"mAP": "max"}, evaluations=30,
                   search_space={"lr": {"min": 1e-5, "max": 0.1, "log": True}, "gamma": {"value": 1.0, "min": 0.5, "max": 2.0}})
    print(best.params)

It's the search of `qa optimize` (qaboard/tuning/), that calls a function instead of `qa batch`: same settings, same scores, same page in
the web app. What differs:
- The runs `evaluate` starts are its measures: start_run() finds the evaluation in `active_run.current_trial`, a context variable, so that
  code written for start_run(), or for W&B or MLflow with our shims, works as it is. Or it returns its metrics, without runs.
- The baseline gets the current values (`value` of each parameter): without them all, there is none, and the first evaluation is the reference.
- Runs are all kept, in the experiment: a training costs more than its files, and its curves are what people compare.
"""
from __future__ import annotations

import json
import sys
import traceback
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

from .active_run import TIMEOUT, ActiveRun, RunPlan, _say, current_trial, jsonable, plan_run
from .conventions import batch_folder_name, slugify
from .http_client import FINAL_RETRY_DELAYS
from .payloads import results_payload
from .public_ids import new_public_id
from .results import ResultsError, _request


class TuningError(RuntimeError):
  """The search can't go on: a setting that is wrong, or evaluations that all fail"""


@dataclass(frozen=True)
class Evaluated:
  """An evaluation: what it tried, and what it gave"""
  number: int                       # as in the web app's "iteration"
  params: dict[str, Any]
  metrics: dict[str, float]         # the mean over its runs
  score: float | None               # the change from the baseline, lower is better: -0.05 is 5% better. None: it failed
  within_limits: bool = True
  failure: str | None = None        # why it has no score


@dataclass(frozen=True)
class TuningResult:
  """What `tune()` found. `params`: the best ones."""
  best: Evaluated
  reference: Evaluated              # what scores compare with: the baseline, or the first evaluation that worked
  evaluations: list[Evaluated] = field(repr=False)
  front: list[Evaluated] = field(repr=False, default_factory=list)   # pareto=True: the best trade-offs
  url: str | None = None
  expected_score: float | None = None   # noisy=True: the best one's score without luck

  @property
  def params(self) -> dict[str, Any]:
    return self.best.params

  @property
  def metrics(self) -> dict[str, float]:
    return self.best.metrics

  @property
  def score(self) -> float | None:
    """The change from the reference: -0.05 is 5% better"""
    return self.best.score


class Trial:
  """An evaluation that is running: what start_run() reads, and the runs it started"""
  def __init__(self, experiment: str, params: dict[str, Any], run_arguments: dict[str, Any]):
    self.experiment, self.params, self.run_arguments = experiment, params, run_arguments
    self.runs: list[ActiveRun] = []

  def add(self, run: ActiveRun):
    self.runs.append(run)

  def test_name(self, run: ActiveRun) -> str:
    """What makes two evaluations' runs the same test. Code may also write the values it tries in its configurations: they don't count"""
    configs = [c if isinstance(c, str) else {k: v for k, v in c.items() if k not in self.params} for c in run.configs]
    return json.dumps([str(run.database), run.input, [c for c in configs if c], run.platform, run.region], sort_keys=True, default=str)

  def measures(self, returned: Any, error: BaseException | None):
    from .tuning.objective import Measures
    from .tuning.space import is_number
    for run in self.runs:
      if run.state != 'finished':
        run.fail(error) if error is not None else run.finish()
    numbers = lambda metrics: {m: float(v) for m, v in jsonable(dict(metrics)).items() if is_number(v)}
    tests = {self.test_name(run): None if run.is_failed else numbers(run.metrics) for run in self.runs}
    if error is not None:
      # whatever its first runs measured
      return Measures({**tests, 'evaluate()': None})
    if returned is not None:
      if not isinstance(returned, Mapping):
        raise TuningError(f"evaluate() returns its metrics as a mapping, like {{'mAP': 0.41}}, or None when it logs them in runs, not {returned!r}")
      return Measures({'evaluate()': numbers(returned)})
    if not tests:
      raise TuningError("evaluate() started no run and returned nothing: log its metrics in a run (qaboard.start_run()), or return them, like {'mAP': 0.41}")
    return Measures(tests)


class _Reporter:
  """Tells the server of the search, when its runs are shared. Like runs, a search never stops because the server is away"""
  def __init__(self, plan: RunPlan, token: str | None):
    self.plan, self.token = plan, token
    self.active = plan.share and not plan.offline
    self._warned = False

  @property
  def url(self) -> str | None:
    if not self.active:
      return None
    query = urlencode({'batch': self.plan.batch, 'selected_views': 'tuning-analysis'})
    return f"{self.plan.server}/{quote(self.plan.project)}/commit/{quote(self.plan.commit, safe='')}?{query}"

  def _send(self, path: str, fields: dict[str, Any], retries=()) -> dict[str, Any]:
    if not self.active:
      return {}
    setup = self.plan.setup
    assert setup is not None
    payload = results_payload({
      'project': self.plan.project, 'project_root': setup.project_root, 'subproject': setup.subproject, 'user': setup.user, 'share': True,
      'batch_label': self.plan.batch, 'raw_batch_label': self.plan.raw_batch, 'platform': self.plan.platform,
      **fields,
    }, is_ci=setup.is_ci, run_context=setup.run_context, commit_id=self.plan.commit, commit=jsonable(setup.commit_data),
       config=setup.config if setup.has_qaboard_yaml else None, metrics_file=jsonable(setup.metrics_file),
       uploads_files=self.plan.uploads_files, default_branch=setup.default_branch)
    try:
      answer = _request(self.plan.server, path, method='POST', json=payload, token=self.token, timeout=TIMEOUT, retries=retries)
      return answer if isinstance(answer, dict) else {}
    except ResultsError as e:
      if not self._warned:
        _say(f"WARNING: could not tell QA-Board how the tuning goes: {e}")
      self._warned = True
    return {}

  def batch(self, data: dict[str, Any], final: bool = False) -> dict[str, Any]:
    return self._send('batch/', {'data': jsonable(data)}, retries=FINAL_RETRY_DELAYS if final else ())

  def iteration(self, number: int, run: dict[str, Any]):
    self._send('output/', {
      'database': '/', 'input_path': f'tuning/{number}', 'rel_input_path': f'tuning/{number}', 'configurations': [], 'public_id': new_public_id(),
      # (where its files would be: it has none)
      'output_directory': self.folder / 'evaluations' / str(number),
      **jsonable(run),
    })

  @property
  def folder(self) -> Path:
    """The experiment's, next to its runs'"""
    setup = self.plan.setup
    assert setup is not None
    base = setup.outputs_commit if self.plan.in_storage else setup.local_dir
    assert base is not None
    return base / batch_folder_name(self.plan.batch)


def _goals(objective: dict[str, dict[str, Any]], definitions: Mapping[str, Any]) -> dict[str, str | None]:
  """{metric: max or min}, as the code or the metrics file declares them"""
  from .gate.command import smaller_is_better
  goals: dict[str, str | None] = {}
  for metric in objective:
    definition = definitions.get(metric)
    smaller = smaller_is_better(metric, {}, {"declared": True, **definition}) if definition else None
    goals[metric] = None if smaller is None else 'min' if smaller else 'max'
  return goals


def _as_written(given: Any) -> Any:
  """A vector of 1.0 and 2.0 has real entries: in Python it says so, in YAML or JSON we ask"""
  given = jsonable(given)
  if not isinstance(given, dict) or not isinstance(given.get('value'), list) or 'integer' in given:
    return given
  entries = [v for row in given['value'] for v in (row if isinstance(row, list) else [row])]
  return {**given, 'integer': False} if any(isinstance(v, float) for v in entries) else given


def tune(evaluate: Callable[[dict[str, Any]], Any], *, experiment: str, objective: Mapping[str, Any], search_space: Mapping[str, Any],
         evaluations: int | None = None, constraints: Mapping[str, Any] | None = None, pareto: bool = False, noisy: bool = False,
         early_stopping: bool | int | None = None, parallel: int = 1, solver: Mapping[str, Any] | None = None, resume: bool = True,
         project: str | None = None, commit: str | None = None, share: bool | None = None, server: str | None = None,
         token: str | None = None) -> TuningResult:
  """
  Searches the parameters that give your code the best metrics: calls `evaluate(params)` again and again, each time with values chosen from
  what the previous ones gave, and returns the best. The web app shows the search as it goes, in the experiment's Tuning analysis.

  - `evaluate(params)`: your code. The runs it starts (`qaboard.start_run()`) are measured: their metrics are averaged, and tests are matched
    between evaluations by input and configurations. Or it returns its metrics, `{"mAP": 0.41}`. When it raises, the evaluation
    failed, and the search goes on.
  - `experiment`: where its runs go, as in start_run(experiment=). They have the values tried as parameters, and are all kept.
  - `objective`: `{"mAP": "max"}`, or several metrics, `{"mAP": "max", "latency_ms": {"goal": "min", "weight": 0.5}}`: each counts by how
    much it changes from its value now.
  - `constraints`: limits to stay within, `{"latency_ms": {"max": 20}}`.
  - `search_space`: `{"lr": {"min": 1e-5, "max": 0.1, "log": True}, "depth": {"type": "Integer", "min": 2, "max": 8}, "optimizer":
    {"categories": ["adam", "sgd"]}}`. Give the current values (`"value": 1e-3`) when you have them: the search starts there, and says what it
    gains. A list of numbers is tuned as a curve: `{"gamma": {"value": table, "around": 0.2}}`.
  - `evaluations`: how many times to call `evaluate`, by default what suits the number of parameters. `early_stopping=True`: stop
    before, once it's unlikely to find much better. `parallel=4`: in 4 threads.
  - `pareto=True`: with 2 or 3 metrics, the best trade-offs between them (`result.front`) rather than one best.
  - `noisy=True`: when the same parameters don't give the same metrics twice. The best is then the one that is likely the best, not the
    luckiest, and the last evaluations run the best ones again.
  - `solver`: `{"seed": 1}`, `{"sampler": "optuna"}` to have Optuna choose the values, or one of its samplers, OptunaHub's or your own:
    `{"sampler": optuna.samplers.CmaEsSampler()}`.
  - `resume`: running the same tuning again on the same commit continues it, up to `evaluations` in all. `False` starts over.
  - `project`, `commit`, `share`, `server`, `token`: as in start_run(), for all its runs.

  All the settings: https://samsung.github.io/qaboard/docs/auto-optimization
  """
  from .tuning.config import check_config, parse_options, parse_solver
  from .tuning.history import History
  from .tuning.report import Progress, evaluation_line, plan_lines, result_lines
  from .tuning.samplers import check_solver
  from .tuning.search import Report, Search, SearchError
  from .tuning.space import parse_space

  space_given = {name: _as_written(given) for name, given in dict(search_space).items()}
  if not callable(evaluate):
    raise TypeError(f"tune(evaluate, ...) is a function that gets the parameters to try, not {evaluate!r}")
  if current_trial.get() is not None:
    raise TuningError("tune() was called by the evaluate() of another tuning")
  solver = dict(solver or {})
  # an object: checked and used as it is, and told by its name
  own_sampler = solver if not isinstance(solver.get('sampler', ''), str) else None
  config = jsonable({k: v for k, v in {
    'objective': objective, 'search_space': space_given, 'constraints': constraints, 'evaluations': evaluations, 'pareto': pareto, 'noisy': noisy,
    'early_stopping': early_stopping, 'parallel_sampling': parallel, 'solver': {k: v for k, v in solver.items() if not own_sampler or k != 'sampler'},
  }.items() if v is not None})
  if errors := check_config(config):
    raise ValueError('\n'.join(errors))
  options = parse_options(config)
  if own_sampler:
    options['solver'] = parse_solver(own_sampler)
  # before `resume=False` removes the previous search
  check_solver(options['solver'], bool(pareto))
  space = parse_space(config['search_space'])
  current = space.baseline_knobs()
  options['baseline'] = current is not None
  if options['evaluations'] is None:
    from .tuning.bayesian import recommended_evaluations
    options['evaluations'] = recommended_evaluations(space.knobs, noisy)

  run_arguments = {'project': project, 'commit': commit, 'share': share, 'server': server, 'token': token}
  plan = plan_run('tuning', label=experiment, project=project, commit=commit, share=share, server=server)
  assert plan.setup is not None
  reporter = _Reporter(plan, token)
  definitions: dict[str, Any] = dict(plan.setup.available_metrics or {})
  # a folder of the shared storage is a commit's. The project's output/ isn't: a search says nothing of another commit's code
  path = reporter.folder / ('tuning-history.jsonl' if plan.in_storage else f'tuning-history.{slugify(plan.commit)[:12]}.jsonl')
  path.parent.mkdir(parents=True, exist_ok=True)
  if not resume:
    path.unlink(missing_ok=True)

  last_error: list[Exception] = []

  def run_evaluation(number: int, knobs: dict[str, Any] | None, params: dict[str, Any]):
    _say(f"evaluation {number} of {options['evaluations']}{' (the current values)' if knobs is None else ''}: {_short(params)}")
    trial = Trial(experiment, dict(params), run_arguments)
    returned, error = None, None
    token_ = current_trial.set(trial)
    try:
      # (its own copy: changing it doesn't change what we remember we tried)
      returned = evaluate(json.loads(json.dumps(params)))
    except Exception as e:
      error = e
      last_error[:] = [e]
      traceback.print_exc(file=sys.stderr)
    finally:
      current_trial.reset(token_)
    if error is not None and knobs is None:
      # not bad parameters: the code doesn't work
      trial.measures(None, error)
      raise error
    measures = trial.measures(returned, error)
    for run in trial.runs:
      definitions.update(run._all_definitions(run.metrics))
    if measures.succeeded:
      for metric, goal in _goals(options['objective'], definitions).items():
        if options['objective'][metric]['goal'] is None:
          if goal is None:
            raise TuningError(f"tune() doesn't know whether higher or lower values of {metric} are better: say it, objective={{'{metric}': 'max'}} or 'min'.")
          options['objective'][metric]['goal'] = goal
    return measures

  def on_evaluation(report: Report):
    if report.failure:
      _say(f"evaluation {report.evaluation.number} failed: {report.failure}")
    elif line := evaluation_line(search, report):
      _say(line)
    reporter.iteration(report.evaluation.number, progress.iteration_run(report))
    best = search.best()
    answer = reporter.batch({
      **progress.evaluated(report),
      **({"best_iter": best.number, "best_params": progress.params_of(best), "best_metrics": progress.best_metrics(best)} if best else {}),
    })
    if answer.get('stopped'):
      _say("someone stopped this tuning from QA-Board: going no further")
      search.stop('stopped')

  for metric, goal in _goals(options['objective'], definitions).items():
    options['objective'][metric]['goal'] = options['objective'][metric]['goal'] or goal
  search = Search(space, options, History(path), run_evaluation, on_evaluation, log=_say, baseline_params=space.decode(current) if current is not None else None)
  # (`sdk`: the web app can't continue it, this script does)
  progress = Progress(search, lambda: _goals(options['objective'], definitions), about={"sdk": True})
  for line in [*plan_lines(space, options), *space.notes]:
    _say(line)
  if done := len(search.history.evaluations):
    _say(f"{done} evaluations were already done on this commit: going on from them. If your code changed since, start over with resume=False")
  if reporter.url:
    _say(f"the tuning in QA-Board: {reporter.url}")

  reporter.batch(progress.started())
  status, ended, failure = 'interrupted', None, None
  try:
    ended = search.run()
    status = 'interrupted' if ended == 'stopped' else 'stopped_early' if ended == 'stopped_early' else 'done' if search.scores else 'failed'
  except SearchError as e:
    status, failure = 'failed', str(e)
    raise TuningError(str(e)) from (last_error[0] if last_error else None)
  except Exception as e:
    status, failure = 'failed', f"{type(e).__name__}: {e}"
    raise
  finally:
    reporter.batch(progress.ended(status, ended, failure), final=True)
  if not search.scores:
    raise TuningError("no evaluation succeeded") from (last_error[0] if last_error else None)
  for line in result_lines(progress):
    _say(line)
  return _result(progress, reporter.url)


def _short(params: dict[str, Any]) -> str:
  return ', '.join(f"{k}={v:.6g}" if isinstance(v, float) else f"{k}=[{len(v)} values]" if isinstance(v, list) else f"{k}={v}" for k, v in params.items())


def _result(progress, url: str | None) -> TuningResult:
  search = progress.search
  evaluated = {}
  for e in search.history.evaluations:
    score = search.scores.get(e.number)
    evaluated[e.number] = Evaluated(
      e.number, progress.params_of(e), {**progress.means(e), **(score.metrics if score else {})},
      score.score if score else None, score.feasible if score else False, search.failures.get(e.number),
    )
  return TuningResult(
    best=evaluated[search.best().number], reference=evaluated[search.reference.number], evaluations=list(evaluated.values()),
    front=[evaluated[e.number] for e in search.front()] if search.options['pareto'] else [], url=url,
    expected_score=((progress.noise() or {}).get('best') or {}).get('expected'),
  )
