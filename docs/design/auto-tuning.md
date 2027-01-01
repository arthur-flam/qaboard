# Automated tuning (`qa optimize`)

How the search works, its configuration, and what the web app gets. User docs: `website/docs/auto-optimization.mdx` and
`website/docs/user-guide/automated-tuning.mdx`. Code: `qaboard/optimize.py` (the command), `qaboard/tuning/` (everything
that doesn't talk to QA-Board), `webapp/src/components/tuning/`.

## Principles
- **Start from what you have.** Evaluation 1 is the *baseline*: the batch without any tuned parameter. The score of every
  evaluation is its change from the baseline, so "-0.05" reads "5% better than today", and metrics of any unit add up.
- **The project's own words.** A parameter is written with the fields of the `params(context)` contract
  (`qaboard/params_contract.py`): `type`, `min`, `max`, `step`, `categories`, `value`... What the hook says is the default of each.
- **Your code gets plain values.** A curve is searched through a few knobs; `run()` gets the whole vector, under its name.
- **No setting needs an optimization background.** What people must choose: parameters, metrics. The rest has a default that says itself.
- **Never fool people**: an evaluation whose runs crashed isn't a good one, a limit isn't a weight, a guess says it is one.

## The configuration
```yaml
objective:
  psnr: max
  latency_ms: {goal: min, weight: 0.5}
  luma: {goal: target, target: 0.18}
  sharpness: {goal: max, over: worst}    # over the batch's runs: mean (default), median, worst
constraints:                             # limits, not trade-offs
  latency_ms: {max: 20}                  # every run (over: worst, the default), or over: mean
search_space:                            # {name: what differs from params()'s description}
  denoise.strength:                      # params() says all
  denoise.radius: {type: Integer, min: 1, max: 9, step: 2}
  sharpen.gain: {min: 0.1, max: 10.0, log: true}
  denoise.kernel: {categories: [box, gaussian]}
  color.*: {around: 0.3}                 # every number of the block, within 30% of its current value
  gamma.table: {type: Curve, points: 4, around: 0.2, monotonic: true}
evaluations: 40                          # default: recommended for the number of knobs, the baseline included
preset_params: {debug: false}
baseline: true                           # false: don't run it (code that can't run without the parameters)
parallel_sampling: 1
early_stopping: true
pareto: false
solver: {sampler: auto, seed: 101, n_startup_trials: 8}   # auto|random
resume: true
keep_all_best_iters: false
```
- `type`: Integer, Real, Bool, Categorical, Curve. Guessed when it can't be wrong: `categories` → Categorical, a bound with a
  decimal (`1.0`) → Real, a list as `value` or a `shape` → Curve. `{min: 0, max: 10}` alone is refused: a kernel size of 3.7 crashes runs,
  a threshold that only tries 0 and 1 wastes them.
- `value`: the current value, where the search starts. From params() when all the batch's configurations agree.
- `around: 0.3`: within ±30% of `value`, and inside `min`/`max`. Without `min`, `max` nor `around`, a described number is
  searched from half to twice its value.
- The previous dialect (`- Real: {name:, low:, high:, prior:}`, `loss`, `reduce`, `margin`) is refused with what to write.

## Pieces (`qaboard/tuning/`)
| Module | What |
|---|---|
| `knobs.py` | `Knob`: one number or choice the search moves, and its place in [0, 1] |
| `space.py` | The `search_space` section + params()'s description → parameters, their knobs, and the values for `run()` |
| `curves.py` | A vector or a matrix through a few knobs. Same answers as `webapp/src/components/tuning/curves.js` |
| `objective.py` | `objective`, `constraints`; from an evaluation's runs to its score and by how much it breaks limits |
| `bayesian.py` | What to try next, from what was tried: pure numpy/scipy |
| `history.py` | The evaluations, saved as they end (JSON lines): resuming reads it |
| `search.py` | The loop: budget, parallel evaluations, early stopping, reports in order |
| `config.py` | `check_config`: what's wrong with a configuration, for the CLI, the server and the web app's same messages |

**History, not a study.** We save what was measured (knobs' values, each metric's mean, median, min and max over the runs), not
scores. Scores are computed again when a search resumes: ranges, weights, limits and even the metrics' directions can change, as long as
the metrics were measured.

## Curves
A knob is a point on the curve, with monotone cubics (PCHIP) between points. Measured on 5 kinds of changes to find (level, tilt, a local
bump, gamma, a smooth random one; 12 seeds each, 1% noise), with a Gaussian process that starts from the current value. Mean share of the initial
error left after 20, 40 and 60 evaluations, lower is better:

| Knobs | @20 | @40 | @60 |
|---|---|---|---|
| PCHIP, 3 points | .064 | .058 | .058 |
| **PCHIP, 4 points** (the default) | **.041** | .029 | .027 |
| PCHIP, 5 points | .062 | .017 | .015 |
| PCHIP, 7 points | .162 | .023 | .017 |
| Linear, 5 points | .052 | .017 | .014 |
| Natural cubic, 5 points | .052 | .015 | .013 |
| B-spline, 5 coefficients | .081 | .031 | .027 |
| Bezier, 5 control points | .097 | .041 | .036 |
| Cosines (level, tilt, bend...), 5 | .133 | .031 | .027 |
| Radial bumps, 5 | .105 | .037 | .031 |
| 16 independent entries | .565 | .184 | .057 |

- PCHIP, linear and natural cubics are equal within noise: PCHIP has no kinks and never overshoots. Bezier and B-splines are worse, and their knobs aren't
  on the curve: people can't read them.
- **Monotonic curves** (tone curves): points move at most about half way to their neighbors, and the values in between follow a monotone function of
  the *values*. Projecting curves to make them monotonic left 20 to 30% of them flat, which posterizes images, and .44 of the error instead of .125.
- **From scratch, monotonic**: each point is a fraction of the way between its neighbors. Any knobs give a valid curve. Without it, 99% of random ones aren't.
- Left out: 3D LUTs, positions in another unit than entries, a radial model for lens shading.

## From code: `qaboard.tune()`
`qaboard/active_tuning.py`: the same search for code that calls `start_run()` (or returns its metrics), without `qa batch`.
- It calls a function rather than give a loop: an exception is a failed evaluation, and threads can call it at the same time.
- start_run() finds the evaluation in a context variable: existing code, and code written for W&B or MLflow, needs no change. The values tried are
  the runs' tuning parameters (`extra_parameters`), like those of `qa --tuning`: runs of two evaluations are the same test, with other parameters.
- The baseline gets the current values, when the search space has them all: code from a script has no configuration of its own.
- All the runs are kept, in the experiment's batch. `optimization_config.sdk` says that the web app can't continue the search.
- Not done: several processes or machines on one search, stopping an evaluation from its first steps (pruning).

## The search, measured
`tests/scripts/bench_tuning.py`: synthetic problems and small simulations like people's (registers, codecs, trackers, curves, choices that interact,
limits, runs that crash). Mean share of what there was to win from the current values that is still left (0: the optimum), over several seeds:

| | 15 evaluations | 30 | 50 |
|---|---|---|---|
| ours, 12 problems it was designed on | .35 | .16 | .11 |
| ours, 9 others, run once at the end | .42 | .20 | .11 |
| Optuna's TPE, on those 9 | .56 | .37 | .23 |
| Optuna's GP (needs PyTorch), on those 9 | .48 | .23 | .16 |
| random, on those 9 | .65 | .55 | .48 |

- So Optuna is gone. Its GP ties with ours at 30 and 50 evaluations but for the problems where runs crash, which it ignores. None is a real project's batch.
- What mattered most: starting from the current values, and drawing half of the first evaluations around the best so far.
- We lose when a few choices interact (`quantization`: it settles on a good combination, TPE is better at 100 evaluations), and on an 8-point curve.
- `patience: 10` loses a good result (more than .1) in 4 searches of 10. `early_stopping: true` in 1 to 6 of 100, and saves 1 evaluation in 6: off by
  default, the saving is modest.
- With noise, it doesn't evaluate the same point twice: points close by average it out.

## How it starts and ends, with the server
`backend/backend/tuning_experiments.py`.
- The first report says `starts_over: true` when the search has no history: the server deletes what another search left in the batch.
- The server answers `stopped: true` when someone stopped it from the web app: it may run where the server can't stop it. We ask for the email there too.
- A search that says nothing for an hour, without any pending run, failed: killed, or its machine died. If it reports again, it runs again.
- Evaluations without any result (the server refuses us, the disk is full) teach the model nothing, and 5 in a row end the search.

## What the web app gets
One run per evaluation (`output_type: optim_iteration`): `extra_parameters` has the values `run()` got (whole curves), `metrics` has `iteration`,
`objective` (the score, absent when it failed; lower is better, 0 is the baseline) and the metrics; `data.tuning` has
`{baseline: bool, feasible: bool, violations: {metric: by how much}, why: "explore"|"model"|"baseline"}`.

The batch's `data`: `optimization: true`, `optimization_status`, `iterations`, `iteration`, `best_iter` (the best *within the limits*), `best_params`,
`best_metrics`, `evaluations_completed`, `evaluations_failed`, `importances`: {parameter: 0..1} (a curve is one), `pareto_front`, and
- `optimization_config`: `{search_space: [...], objective, constraints, reference: {metric: the baseline's value}, pareto, sampler,
  n_startup_trials, parallel_sampling, early_stopping, preset_params, config, batches}`. Each parameter of `search_space`:
  `{name, type: real|integer|categorical|curve, low, high, log, step, choices, value, unit, description, curve: {the spec of curves.py}}`
- `optimization_model`, what the model learned: `{effects: {parameter: {x: [...], mean: [...], low: [...], high: [...]}}, expected_gain: number}`:
  the score along each parameter, the others at their best, with its uncertainty; what the next evaluation may still win.
