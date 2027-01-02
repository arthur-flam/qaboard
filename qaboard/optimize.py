"""
`qa optimize`: searches the parameters that optimize the project's metrics. Each evaluation is a `qa batch` in a batch of its own, "<label>-eval<N>".

This module runs those batches, reads what they measured from QA-Board, and tells QA-Board how the search goes. What to try, scores, when
to stop: qaboard/tuning/. Design, and what the web app gets: docs/design/auto-tuning.md.
"""
import os
import sys
import uuid
import yaml
import json
import logging
import datetime
import shlex
import subprocess
from pathlib import Path
from typing import Any

import click

from . import ui
from .completion import complete_batches

from .lazy import lazy_function
# qaboard.api imports requests: not needed by `qa --help` (tests/test_startup.py)
makeNumpyEncoder = lazy_function('.api', 'makeNumpyEncoder')
batch_info = lazy_function('.api', 'batch_info')
notify_qa_database = lazy_function('.api', 'notify_qa_database')
print_url = lazy_function('.api', 'print_url')
from .config import default_platform
from .conventions import batch_dir, evaluation_label, serialize_config
from .utils import PathType, getenvs
from . import disk_full
from .batch_logs import saves_logs, batch_log, run_in_log
from .public_ids import new_public_id

logger = logging.getLogger(__name__)
# A command's argument can't be longer than 128 KB on Linux: larger parameters (curves of thousands of values) go in a file
MAX_TUNING_ARGUMENT = 32_000
# Metrics shown with each evaluation, besides those of the objective: what else the parameters change
MAX_METRICS = 30


def iteration_args(ctx, batch_label: str, params: dict, tuning_file: Path | None = None) -> list[str]:
  """
  The arguments of an evaluation's `qa ... batch`. They are run without a shell: labels and batches' names come from
  requests when an agent runs us, and the arguments people forward stay one argument each.
  `tuning_file`: where to write parameters that are too long for an argument.
  """
  obj = ctx.obj
  tuning = json.dumps(params, sort_keys=True, cls=makeNumpyEncoder())
  if tuning_file is not None and len(tuning) > MAX_TUNING_ARGUMENT:
    tuning_file.parent.mkdir(parents=True, exist_ok=True)
    tuning_file.write_text(tuning, encoding='utf-8')
    tuning_args = ['--tuning-filepath', str(tuning_file)]
  else:
    tuning_args = ['--tuning', tuning]
  return [
    '--label', batch_label,
    *(['--offline'] if obj['offline'] or not obj['share'] else []),
    *(['--platform', str(obj['platform'])] if obj['platform'] != default_platform else []),
    *(['--configuration', str(obj['configuration'])] if ctx.params.get('configurations') else []),
    *tuning_args,
    'batch',
    *[arg for file in obj['batches_files'] for arg in ('--batches-file', str(file))],
    *[arg for batch in obj['batches'] for arg in ('--batch', str(batch))],
    # we notably forward --batch
    *obj['forwarded_args'],
  ]


def _run_on_option(f):
  from .on_server import run_on_option
  return run_on_option(f)

@click.command(context_settings=dict(
    ignore_unknown_options=True,
))
@_run_on_option
@click.option('--commit', 'on_commit', help="Have QA-Board run the optimization on this pushed commit (id, branch, tag), as from its web app, from the commit's artifacts. Batches come from the commit's inputs.batches, then your shared and private batches in QA-Board, then the --batches-file you send (read last, they win). Needs --label. Prints the batch's page and returns.")
@click.option('--batch', '-b', 'batches', required=True, multiple=True, shell_complete=complete_batches, help="Use the inputs+configs+database in those batches")
@click.option('--batches-file', 'batches_files', multiple=True, help="YAML file listing batches of inputs+config+database selected from the database.")
@click.option('--config-file', required=True, type=PathType(), help="YAML file with what to tune and what to improve: the search space, the objective, the budget.")
@click.option('--checkpoint', type=PathType(), help="Where to save the search, to resume it if it's interrupted. Default: in the batch's directory.")
@click.option('--parallel-param-sampling', type=int, help="How many parameter sets to evaluate at the same time (default: `parallel_sampling` in the config, or 1).")
@click.argument('forwarded_args', nargs=-1, type=click.UNPROCESSED)
@click.pass_context
@saves_logs
def optimize(ctx, on_commit, batches, batches_files, config_file, checkpoint, parallel_param_sampling, forwarded_args):
  """
  Search for the parameters that optimize your metrics.
  The first evaluation is the batch as it is, and the others are compared with it. Each runs `qa batch` in a batch
  of its own, <label>-eval<N>, and the best one's runs end up in <label>. Running the same command again continues the search.
  """
  if on_commit is not None:
    from .on_server import start_on_server
    return start_on_server(ctx, on_commit, list(batches), batches_files, optimize_config=config_file, forwarded_args=forwarded_args)
  from .qa import check_storage
  check_storage(ctx)
  from .conventions import with_extra_batches_files
  ctx.obj['batches'] = batches
  ctx.obj['batches_files'] = with_extra_batches_files(batches_files)
  ctx.obj['forwarded_args'] = forwarded_args

  log = batch_log(ctx)
  command_id = os.environ.get('QA_BATCH_COMMAND_ID', log['command_id'] if log else str(uuid.uuid4())) # unique IDs for triggered runs makes it easier to wait/cancel them
  # QA-Board knows the batch by it: if we run out of disk space, it emails who started it (disk_full.py)
  disk_full.ready(command_id)
  command_data = {
    "command_created_at_datetime":  datetime.datetime.now(datetime.UTC).replace(tzinfo=None).isoformat(), # UTC, without offset like qa batch
    "argv": sys.argv,
    **ctx.obj,
  }
  if log:
    command_data['log'] = log['path'] # relative to the batch directory
  job_url = getenvs(('BUILD_URL', 'CI_JOB_URL', 'CIRCLE_BUILD_URL', 'TRAVIS_BUILD_WEB_URL')) # jenkins, gitlabCI, cirlceCI, travisCI
  if job_url:
    command_data['job_url'] = job_url
  # Each iteration runs `qa batch`: they are part of this command (and never send QA_NOTIFY emails)
  from .config import is_ci
  from .notify import inherit_root_command, is_nested, notify_channel
  if channel := notify_channel(is_ci, is_nested(), 'QA_BATCH_COMMAND_ID' in os.environ):
    command_data['notify'] = {"channel": channel, "batches": list(batches)}
  inherit_root_command(ctx, os.environ.get('QA_BATCH_ROOT_COMMAND_ID') or command_id)

  # read now, not when this module was imported: the storage's folders are the current project's and environment's
  from .config import outputs_commit
  optim_dir = batch_dir(outputs_commit, ctx.obj['batch_label'], save_with_ci=True)
  optim_dir.mkdir(parents=True, exist_ok=True)
  os.environ["QA_OPTIM_DIR"] = str(optim_dir)
  print_url(ctx)

  try:
    tuning = Tuning(ctx, config_file, optim_dir, checkpoint, parallel_param_sampling, command={command_id: command_data})
  except (ValueError, ImportError) as e:
    report_refused(ctx, command_id, command_data, str(e))
    raise click.ClickException(str(e))
  from .signals import interrupted_by_sigterm
  # stopping the batch sends SIGTERM: the search says it was interrupted rather than stay "running"
  with interrupted_by_sigterm():
    tuning.run()


def report_refused(ctx, command_id: str, command_data: dict[str, Any], error: str) -> None:
  """
  The search won't start: a mistake in its configuration, a package it needs that isn't installed here... Who started it from QA-Board isn't
  watching: the batch's page says why (`failed` of its command: backend/api/batch.py). In a terminal, people read it there.
  """
  if 'QA_BATCH_COMMAND_ID' not in os.environ or ctx.obj.get('offline') or ctx.obj.get('dryrun'):
    return
  failed = {"reason": "refused", "error": error, "at": datetime.datetime.now(datetime.UTC).replace(tzinfo=None).isoformat() + 'Z'}
  try:
    notify_qa_database(object_type='batch', command={command_id: {**command_data, "failed": failed}}, **ctx.obj)
  except Exception as e:
    ui.warning(f"Could not tell QA-Board why the search didn't start: {e}")


class Tuning:
  """An automated tuning: its search (tuning/search.py), the batches it runs, and what it tells QA-Board"""
  def __init__(self, ctx, config_file: Path, optim_dir: Path, checkpoint: Path | None = None, parallel_sampling: int | None = None, command: dict | None = None):
    """Checks everything before anything runs: raises ValueError"""
    from .tuning.config import check_config, parse_options, read_yaml
    from .tuning.history import FILENAME, History
    from .tuning.report import Progress
    from .tuning.samplers import check_solver
    from .tuning.search import Search
    from .tuning.space import ConfigError
    self.ctx, self.optim_dir, self.command, self.stopped = ctx, optim_dir, command or {}, False
    try:
      self.config = read_yaml(config_file.read_text(encoding='utf-8'))
    except yaml.YAMLError as e:
      raise ValueError(f"{config_file} is not valid YAML: {e}") from None
    if errors := check_config(self.config):
      raise ConfigError(*errors)
    self.options = options = parse_options(self.config)
    # before what takes time (asking the project about its parameters), or removes the previous search (`resume: false`)
    check_solver(options['solver'], options['pareto'])
    if parallel_sampling:
      options['parallel_sampling'] = parallel_sampling
    self.space = self._read_space()
    if options['evaluations'] is None:
      from .tuning.bayesian import recommended_evaluations
      options['evaluations'] = recommended_evaluations(self.space.knobs, options['noisy'])

    # wrong metrics would only fail after the first evaluation, maybe hours later
    self.directions = Directions(options['objective'])
    check_objective(self.directions)
    self._print_plan()

    # The search is saved as it goes: running the same tuning again continues it
    path = Path(checkpoint or optim_dir / FILENAME)
    self._keep_annotations(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    self.search = Search(self.space, options, History(path), self.evaluate, self.report, log=lambda message: click.secho(message, fg='blue'))
    # to continue the search from the web app: the same config and batches, a bigger budget
    self.progress = Progress(self.search, self.directions.goals, about={"config": self.config, "batches": list(ctx.obj['batches'])})
    self._check_measured()
    # the runs of the best evaluation so far, in the experiment's batch: a better one replaces them
    best = self.search.best()
    self._kept: int | None = best.number if best else None

  def _read_space(self):
    """The search space, completed by what the project says of its parameters"""
    from .tuning.space import parse_space
    described, problem = None, None
    if describes_params():
      try:
        described = self._describe_params()
      except ValueError as e:
        problem = str(e)
    try:
      space = parse_space(self.config['search_space'], described, self.options['preset_params'])
    except ValueError as e:
      if problem:
        raise ValueError(f"{e}\nThe project's params() could not say more: {problem}") from None
      raise
    if problem:
      ui.warning(f"Could not read the parameters the project describes: {problem}", hint="The search doesn't need them, but it can't know the current values")
    for error in {c['error'] for c in (described or {}).get('configurations', []) if c.get('error')}:
      ui.warning(error)
    return space

  def _describe_params(self) -> dict:
    """`qa batch --list-params`, apart: the project's code runs in its own process"""
    from .params_contract import read_description
    args = iteration_args(self.ctx, self.ctx.obj['raw_batch_label'], self.options['preset_params'], self.optim_dir / 'tuning-params.json')
    result = subprocess.run([sys.executable, '-m', 'qaboard', *args, '--list-params'], cwd=project_cwd(), capture_output=True, encoding='utf-8', errors='replace')
    return read_description(result.returncode, result.stdout, result.stderr)

  def _print_plan(self):
    from .tuning.report import plan_lines
    for line in plan_lines(self.space, self.options):
      click.secho(line, fg="blue", dim=line.startswith(' '), err=True)
    for note in self.space.notes:
      ui.warning(note)

  def _keep_annotations(self, path: Path):
    """The annotations the runs got are part of what an evaluation means: the search keeps those it started with"""
    from shutil import rmtree
    from .run_annotations import KEPT_ENV
    annotations = path.with_name(f'{path.name}.annotations')
    if not self.options['resume'] and path.exists():
      click.secho(f"Starting over (resume: false): removing {path}", fg='blue', err=True)
      path.unlink()
    if not path.exists() and annotations.exists():
      rmtree(annotations)
    os.environ[KEPT_ENV] = str(annotations.resolve())
    if annotations.exists():
      click.secho("The runs get the annotations the search started with, not the changes made since: with other ones, its evaluations couldn't be compared. "
                  "`resume: false` starts over with those of now.", fg='blue', err=True)

  def _check_measured(self):
    """A metric the past evaluations didn't measure can't be compared"""
    measured = [e.measures for e in self.search.history.evaluations if e.measures and e.measures.succeeded]
    if not measured:
      return
    missing = [m for m in self.search.metrics if not any(m in (values or {}) for measures in measured for values in measures.tests.values())]
    if missing:
      raise ValueError(f"The past evaluations of this tuning didn't measure {', '.join(missing)}, so they can't be compared with new ones. "
                       "Start over with `resume: false`, or use another --label.")

  # ---- an evaluation

  def label(self, number: int, raw=False) -> str:
    return evaluation_label(self.ctx.obj['raw_batch_label' if raw else 'batch_label'], number)

  def evaluate(self, number: int, knobs: dict[str, Any] | None, params: dict[str, Any]):
    """Runs the batch with those parameters, and returns what each of its runs measured. None when it gave nothing."""
    ctx = self.ctx
    params = {**self.options['preset_params'], **params}
    args = iteration_args(ctx, self.label(number, raw=True), params, self.optim_dir / 'parameters' / f'{number}.json')
    if knobs is None:
      click.secho("The baseline: the batch without the parameters to tune.", fg='blue', bold=True)
    click.secho(shlex.join(['qa', *args])[:2000], fg="blue")
    if not ctx.obj['dryrun']:
      # the qaboard we are: helps make sure we run the right thing when testing
      command = [sys.executable, '-m', 'qaboard', *args]
      # (the evaluations don't save their own logs, they would be lost with their batches)
      returncode = run_in_log(command, cwd=project_cwd()) if batch_log(ctx) else subprocess.run(command, cwd=project_cwd()).returncode
      if returncode != 0:
        ui.error(f"Evaluation {number}'s batch failed (exit code {returncode}).", hint="Its runs' logs in QA-Board say which failed, and why")
    try:
      measures = self.read_measures(number, params)
    except Exception as e:
      ui.error(f"Evaluation {number}: could not read its results: {e}")
      return None
    if measures and measures.succeeded:
      # code declares its metrics when it runs: the first time, the server may not have known them
      self.directions.refresh()
      for metric, options in self.options['objective'].items():
        if options['goal'] is None:
          smaller_is_better = self.directions.smaller_is_better(metric)
          if smaller_is_better is None:
            raise ObjectiveError(unknown_direction(metric))
          options['goal'] = 'min' if smaller_is_better else 'max'
    return measures

  def read_measures(self, number: int, params: dict[str, Any]):
    from .config import project, commit_id
    from .tuning.objective import Measures
    from .tuning.space import is_number
    metrics = self.search.metrics
    info = batch_info(reference=commit_id, is_branch=False, batch=self.label(number), project=project, metrics=metrics)
    expected = json.loads(json.dumps(params, cls=makeNumpyEncoder()))
    tests: dict[str, dict[str, float] | None] = {}
    for output in info['outputs'].values():
      if output.get('output_type') == 'optim_iteration':
        continue
      # runs of another evaluation with the same label, left by a search that was started over
      had = output.get('extra_parameters')
      if isinstance(had, dict) and any(k in had and had[k] != v for k, v in expected.items()):
        continue
      values = output.get('metrics') or {}
      failed = output.get('is_failed') or output.get('is_pending') or values.get('is_failed')
      tests[test_name(output)] = None if failed else {m: float(v) for m, v in values.items() if is_number(v) and m not in ('is_failed', 'iteration')}
      if failed:
        ui.error(f"A run failed: {output.get('output_dir_url', '')[2:] or output.get('test_input_path')}")
    if not tests:
      return None
    # the metrics most runs have, those of the objective first: the history stays small
    names = list(dict.fromkeys([*metrics, *(m for values in tests.values() for m in values or {})]))[:len(metrics) + MAX_METRICS]
    return Measures({test: values if values is None else {m: values[m] for m in names if m in values} for test, values in tests.items()})

  # ---- what QA-Board is told

  def update_batch(self, data: dict[str, Any]) -> dict[str, Any]:
    answer = notify_qa_database(object_type='batch', command=self.command, **self.ctx.obj, data=data)
    answer = answer if isinstance(answer, dict) else {}
    if answer.get('stopped') and not self.stopped:
      self.stopped = True
      click.secho("Someone stopped this tuning from QA-Board.", fg='yellow', err=True)
      self.search.stop('stopped')
    return answer

  def start_reporting(self):
    if done := len(self.search.history.evaluations):
      click.secho(f"Resuming: {done} evaluations were already done", fg='blue', bold=True)
    from .api import exit_if_results_refused
    from .notify import print_notification
    answer = self.update_batch(self.progress.started())
    print_notification(answer.get('notification'))
    # in CI, results QA-Board refuses are lost: don't compute them
    exit_if_results_refused()

  def report(self, report):
    """Tells QA-Board of a finished evaluation, in order (see tuning/search.py)"""
    from .config import outputs_commit
    from .tuning.report import describe_violations, evaluation_line
    evaluation, score = report.evaluation, report.score
    number, label = evaluation.number, self.label(evaluation.number)
    iteration_dir = batch_dir(outputs_commit, label, save_with_ci=True)
    if report.failure:
      ui.error(f"Evaluation {number} failed: {report.failure}.", hint="Its runs are kept, their logs say why")
    elif line := evaluation_line(self.search, report):
      click.secho(line, fg='green')
    if evaluation.baseline and score and not score.feasible:
      ui.warning(f"The current values are over your limits: {describe_violations(score.violations)}.")
    sent = True
    try:
      notify_qa_database(**{
        **self.ctx.obj,
        # TODO: we really should to tuning/platform in make_batch_conf_dir
        #       1. make change, 2. rename existing folders)
        "output_directory": iteration_dir,
        'input_path': '|'.join(self.ctx.obj['batches']),
        # a new run per iteration: we choose its public id (qaboard/public_ids.py)
        "public_id": new_public_id(),
        # the server tells a batch's runs apart by their input, configurations and parameters: evaluations of the same values are several runs
        # (`noisy: true`, or a curve rounded to the same table)
        "configuration": serialize_config([{"evaluation": number}]), "configurations": [{"evaluation": number}],
        **self.progress.iteration_run(report),
      }, command=self.command)
      self.update_batch({
        **self.progress.evaluated(report),
        "iteration_label": label,
        # the server then moves its runs to the experiment's batch
        **({
          "is_best_iter": True,
          "best_params": self.progress.params_of(evaluation),
          "keep_all_best_iters": self.options['keep_all_best_iters'],
          "best_metrics": self.progress.best_metrics(evaluation),
        } if report.is_best else {}),
      })
    except Exception as e:
      ui.warning(f"Could not update QA-Board for evaluation {number}: {e}")
      sent = False
    # Results we don't keep are removed, here too: the server can only delete what is in its storage.
    # Failed evaluations are kept: their logs explain what went wrong.
    if report.is_best:
      # (QA-Board still shows the previous best's runs if it doesn't know of the new one)
      if self._kept is not None and sent and not self.options['keep_all_best_iters']:
        self._remove_files(self._kept)
      self._kept = number
    elif score is not None:
      self._remove_files(number)

  def _remove_files(self, number: int):
    from shutil import rmtree
    from .config import outputs_commit
    iteration_dir = batch_dir(outputs_commit, self.label(number), save_with_ci=True)
    logger.info("Removing %s", iteration_dir)
    rmtree(iteration_dir, ignore_errors=True)
    (self.optim_dir / 'parameters' / f'{number}.json').unlink(missing_ok=True)

  # ---- the search

  def run(self):
    from .tuning.search import SearchError
    self.start_reporting()
    status, error, ended = "interrupted", None, None
    try:
      ended = self.search.run()
      status = "interrupted" if ended == "stopped" else "stopped_early" if ended == "stopped_early" else "done" if self.search.scores else "failed"
    except (ObjectiveError, SearchError) as e:
      status, error = "failed", str(e)
    except Exception as e:
      # a bug or a broken setup: only KeyboardInterrupt (SIGINT, SIGTERM) leaves the search "interrupted"
      status, error = "failed", f"{type(e).__name__}: {e}"
      raise
    finally:
      try:
        self.update_batch(self.progress.ended(status, ended, error))
      except Exception as e:
        ui.warning(f"Could not update QA-Board: {e}")
    if error:
      raise click.ClickException(error)
    if status == "interrupted":
      raise ui.QAError("The tuning was stopped from QA-Board.", hint="Run the same command again to continue it")
    if status == "failed":
      raise ui.QAError("No evaluation succeeded.", hint="The logs of the evaluations' runs say why")
    self.print_results()

  def print_results(self):
    from .tuning.report import result_lines
    for line in result_lines(self.progress):
      click.secho(line, fg='green', bold=not line.startswith(' '))


def test_name(output: dict[str, Any]) -> str:
  """What makes two evaluations' runs the same test: the input, its configurations and the platform"""
  return json.dumps([output.get('test_input_database'), output['test_input_path'], output.get('configurations'), output.get('platform')], sort_keys=True, default=str)


def project_cwd() -> Path | None:
  from .config import subproject
  return subproject if str(subproject) != '.' else None


def describes_params() -> bool:
  """Whether the project's entrypoint has a params(context): read without running it"""
  from .config import config
  from .params_contract import has_params_hook
  entrypoint = ((config or {}).get('project') or {}).get('entrypoint')
  try:
    return bool(entrypoint) and has_params_hook(Path(entrypoint).read_text(encoding='utf-8', errors='replace'))
  except OSError:
    return False


class ObjectiveError(Exception):
  """The objective can't be computed for any evaluation: the search stops instead of failing every evaluation"""


def code_definitions() -> dict[str, dict[str, Any]]:
  """
  The definitions of the metrics this commit's runs declared in code (qaboard.Metric, define_metric,
  metrics_definitions.json), as QA-Board's server keeps them. {} if it can't tell.
  """
  from .config import project, commit_id
  import requests
  from .api import api_prefix, api_verify, api_timeout, headers
  from .credentials import check_destination
  from .http_client import LOG_HOOKS
  try:
    check_destination(api_prefix)
    r = requests.get(f'{api_prefix}/commit/{commit_id}', params={
      "project": Path(project).as_posix() if project else '',
      "with_outputs": "false",
      "metrics": json.dumps({"none-required": 0}),
    }, headers=headers, verify=api_verify, timeout=api_timeout, hooks=LOG_HOOKS)
    r.raise_for_status()
    definitions = (r.json().get('data') or {}).get('metrics_definitions') or {}
    return definitions if isinstance(definitions, dict) else {}
  except Exception:
    return {}


def unknown_direction(metric: str) -> str:
  return (
    f"qa optimize doesn't know whether higher or lower values of {metric} are better. Say it in the objective: "
    f"`{metric}: max` (higher is better) or `{metric}: min`. Or where your code computes it: "
    f"`qaboard.Metric(value, smaller_is_better=...)`."
  )


class Directions:
  """
  Which way is better for each metric of the objective: what the configuration says, else what the code that computes it
  declared, else the metrics file (outputs.metrics in qaboard.yaml). Code declares metrics when it runs: until the
  first evaluation, the server may not know them.
  """
  def __init__(self, objective: dict[str, dict[str, Any]], code: dict[str, dict[str, Any]] | None = None):
    self.objective = objective
    self.code = code if code is not None else {}

  def refresh(self):
    """Asks the server again, while a direction is unknown"""
    if any(self.smaller_is_better(m) is None for m in self.objective):
      self.code = code_definitions()

  def declared(self, metric: str) -> bool:
    from .config import available_metrics
    return metric in self.code or metric in available_metrics

  def smaller_is_better(self, metric: str) -> bool | None:
    goal = self.objective[metric]['goal']
    if goal is not None:
      return goal == 'min'
    from .gate.command import smaller_is_better
    from .config import available_metrics
    declared = self.code.get(metric)
    return smaller_is_better(metric, available_metrics, {"declared": True, **declared} if declared else None)

  def goals(self) -> dict[str, str | None]:
    """{metric: 'max', 'min' or None}, for the web app"""
    directions = {m: self.smaller_is_better(m) for m in self.objective}
    return {m: None if d is None else ('min' if d else 'max') for m, d in directions.items()}


def check_objective(directions: Directions):
  """
  Raises if we can't know which way is better for a metric, before running anything. Metrics nothing declared yet may be
  declared by the code when it runs: they are checked after the first evaluation.
  """
  directions.refresh()
  for metric in directions.objective:
    if directions.smaller_is_better(metric) is None:
      if directions.declared(metric):
        raise ValueError(unknown_direction(metric))
      ui.warning(f"qa optimize will read which way is better for {metric} from your runs, if they declare it.",
                 hint=f"Or say it in the objective: `{metric}: max` (higher is better) or `{metric}: min`")
