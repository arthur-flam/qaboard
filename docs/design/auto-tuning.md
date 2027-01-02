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
  isp.threshold: {min: 0, max: 65535, focus: true}   # mostly near its current value
  gamma.table: {type: Curve, points: 4, around: 0.2, monotonic: true}
evaluations: 40                          # default: recommended for the number of knobs, the baseline included
preset_params: {debug: false}
baseline: true                           # false: don't run it (code that can't run without the parameters)
parallel_sampling: 1
early_stopping: false                    # true, or {patience: N}
noisy: false
pareto: false
solver: {sampler: auto, seed: 101, n_startup_trials: 8}   # auto|gp|optuna|optuna-tpe|optuna-gp|optuna-cmaes|random
resume: true
keep_all_best_iters: false
```
- `type`: Integer, Real, Bool, Categorical, Curve. Guessed when it can't be wrong: `categories` → Categorical, a bound with a
  decimal (`1.0`) → Real, a list as `value` or a `shape` → Curve. `{min: 0, max: 10}` alone is refused: a kernel size of 3.7 crashes runs,
  a threshold that only tries 0 and 1 wastes them.
- `value`: the current value, where the search starts. From params() when all the batch's configurations agree.
- `around: 0.3`: within ±30% of `value`, and inside `min`/`max`. Without `min`, `max` nor `around`, a described number is
  searched from half to twice its value.
- `focus`: a prior, not a limit. The knob's range is warped so that most of it is within `focus` × |value| of `value`. `true` is 1. By default, when nothing else
  says how to search (`around`, `log`) and the range goes further than 10 times |value| from it.
- The previous dialect (`- Real: {name:, low:, high:, prior:}`, `loss`, `reduce`, `margin`) is refused with what to write.

## Pieces (`qaboard/tuning/`)
| Module | What |
|---|---|
| `knobs.py` | `Knob`: one number or choice the search moves, and its place in [0, 1] |
| `space.py` | The `search_space` section + params()'s description → parameters, their knobs, and the values for `run()` |
| `curves.py` | A vector or a matrix through a few knobs. Same answers as `webapp/src/components/tuning/curves.js` |
| `objective.py` | `objective`, `constraints`; from an evaluation's runs to its score and by how much it breaks limits |
| `bayesian.py` | What to try next, from what was tried: pure numpy/scipy |
| `optuna_backend.py` | The same with Optuna's samplers, or people's own: a study made again from the history each time |
| `samplers.py` | Which of them a configuration asks for |
| `history.py` | The evaluations, saved as they end (JSON lines): resuming reads it |
| `search.py` | The loop: budget, parallel evaluations, early stopping, reports in order |
| `config.py` | `check_config`: what's wrong with a configuration, for the CLI, the server and the web app's same messages |

**History, not a study.** We save what was measured (knobs' values, each metric's mean, median, min and max over the runs), not
scores. Scores are computed again when a search resumes: ranges, weights, limits and even the metrics' directions can change, as long as
the metrics were measured.

## Curves
By default a knob is a point on the curve, with monotone cubics (PCHIP) between points. `curve:` chooses something else, because people have good reasons to
(their hardware interpolates linearly, their tools have Bézier curves), and `basis:` takes the project's own vectors. Each family is in
`qaboard/tuning/curves.py` and in the web app's `curves.js`:

| `curve:` | Between knobs | A monotonic curve stays so because |
|---|---|---|
| `smooth` | PCHIP through the points, never beyond them | the change is a PCHIP of the *values*, whose points stay in order |
| `linear` | straight lines | same, with lines |
| `cubic` | the natural cubic spline, continuous second derivative. May go a bit beyond `around`, never beyond `min` and `max` | it can't: refused |
| `bezier` | one Bernstein polynomial: each control point moves everything | control points stay in order, along the values |
| `bspline` | uniform cubic, clamped: each control point moves its part. With 4, it's `bezier` | same |
| `tone` | two knobs: a gamma for the mid-tones, an S for the contrast. Ends stay | both functions only go up |
| `basis` | a sum of the project's vectors | it's put back in order after: half way between its running maximum and minimum. This can make flat parts |

**What applies of Raph Levien's work on splines** ([From Spiral to Spline](https://levien.com/phd/thesis.pdf), [hyperbeziers](https://linebender.org/blog/hyperbezier/)).
His curves are drawn in a plane, a table is `y = f(entry)`:
- Applies: points *on* the curve rather than control points that pull it, for people who read them. A change that stays local. Few parameters.
  It's why points on the curve are the default.
- Doesn't: curvature, and so Euler spirals, G2 continuity and hyperbeziers. Entries and values have different units: stretch an axis and the curvature changes, while the
  table is the same. Such curves can also turn back, which isn't a function. When slopes are small, curvature is nearly the second
  derivative, and the spline made of Euler spirals nearly the natural cubic: `cubic` is what is left of it for a table.
- For tone curves, [Bennett and Finlayson](https://ueaeprints.uea.ac.uk/94629/1/CIC_2023_20_James_Bennett.pdf) found that curves with one inflexion at most are close to nearly
  all those that experts draw: hence `tone`. Monotone cubics are also what photo editors offer.

**Measured** with the real search, from the current value: 5 kinds of changes to find, 3 seeds each, 1% noise. Share of the initial error (RMS) left after 20, 40 and 60
evaluations, and with the best possible knobs. Differences under about .06 are noise. *Any curve*: a level, a tilt, a local bump, a gamma, a smooth random one. *Tone curves*:
brightness, contrast, both, shadows only, a random monotonic one.

| | Any curve: @20 | @40 | @60 | best | Tone curves: @20 | @40 | @60 | best |
|---|---|---|---|---|---|---|---|---|
| **`smooth`, 4 knobs** (the default) | .20 | .11 | .10 | .06 | .23 | .23 | .21 | .17 |
| `smooth`, 5 | .30 | .13 | .11 | .03 | .29 | .16 | .15 | .13 |
| `linear`, 5 (tone curves: 4) | .28 | .15 | .11 | .04 | .36 | .30 | .30 | .27 |
| `cubic`, 5 | .21 | .11 | .08 | .03 | | | | |
| `bezier`, 4 | .31 | .21 | .17 | .07 | .26 | .21 | .21 | .19 |
| `bezier`, 5 | .31 | .17 | .14 | .05 | | | | |
| `bspline`, 5 | .28 | .19 | .16 | .04 | .23 | .18 | .16 | .13 |
| `bspline`, 6 | .36 | .22 | .18 | .02 | | | | |
| `tone`, 2 | | | | | .25 | .23 | .23 | .22 |
| `basis`, 3 vectors | .14 | .13 | .13 | .12 | .26 | .13 | .11 | .06 |

- No family beats `smooth` as the default. `cubic` is as good on curves of any shape.
- Bézier curves and B-splines are worse on any curve: control points work against each other, so the search needs more evaluations for what the knobs could reach.
  On tone curves they're as good as `smooth` with as many knobs.
- `tone` finds a change of brightness almost exactly (.02 left, `smooth` leaves .06), and can't lift the shadows alone. It has two knobs: use it when many other parameters are searched too.
- `basis` had the first 3 principal components of 15 good tables that differed in the same ways as the one to find. It's the best case: what the past tables don't have,
  it can't find.
- With 40 evaluations or more for a tone curve alone, a point more is worth it (`points: 6`, the first stays at 0).
- Measured before and left out (another set of changes): cosines and radial bumps were worse than points on the curve, 16 independent entries far worse.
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

**Is it better than Optuna? No: as good as its best sampler, without PyTorch.** A second benchmark, made independently of the search, used problems we didn't write: 41 of BBOB's
(2 to 10 numbers) and 9 real scikit-learn tunings. Ratio of the regrets left, [95% interval], under 1 when ours is better:

| | 15 evaluations | 30 | 50 |
|---|---|---|---|
| The same first 10 random points, ours / Optuna's GP | .99 [.80, 1.20] | 1.03 [.75, 1.42] | .99 [.72, 1.37] |
| Our first points for both, ours / Optuna's GP | 1.00 [.85, 1.16] | .92 [.72, 1.18] | .79 [.60, 1.05] |
| Our first points for both, ours / TPE | .77 (p=.02) | .82 (p=.06) | .73 (p=.01) |
| As each comes, ours / Optuna's GP | .65 [.51, .81] | .83 [.66, 1.04] | .71 [.53, .95] |

- **The model isn't what wins.** With the same first points, nothing separates it from Optuna's GP. On the scikit-learn tunings alone, TPE does as well too.
- **The first points are**: fewer of them, half around the best so far. 35% less regret at 15 evaluations, and as much for Optuna's GP when it's given them. Little is left of it at
  50. Knowing the current value itself changed nothing there: it matters when people's values are good ones, as in our own problems, and to say what was won.
- **The table of our 9 problems flatters us.** It tells Optuna of crashes as `FAIL`, which its GP ignores: it tries the same values again. Without that problem, it's a tie at 50.
  `optuna_backend.py` tells crashes as the worst result so far. Ours still avoided them better (regret .00, against .03 to .06).
- No difference was found with 10% of noise. At 10 parameters, TPE may be better (12 runs: a hint). Ax was better than both at 30 evaluations on 5 problems: worth a look.

**So `auto` is ours, and Optuna is a choice, in an extra** (`qaboard[optuna]`). `qa` is installed in each project's environment, where PyTorch is 800 MB: Optuna's GP can't be the default. TPE, its sampler without
PyTorch, is behind with limits (regret .43 against .04, .22 against .01) and crashes. The price is 700 lines to maintain. If PyTorch stops being a problem, `AUTO = 'optuna-gp'`
in `config.py` with our first points is as good: only `explain()` would still need our model.

**Others**
- `patience: 10` loses a good result (more than .1) in 4 searches of 10. `early_stopping: true` in 1 to 6 of 100, and saves 1 evaluation in 6: off by
  default, the saving is modest.
- We lose when a few choices interact (`quantization`: it settles on a good combination, TPE is better at 100 evaluations), and on an 8-point curve.

### Mostly near the current value (`focus`)
Median regret after 30 evaluations, for ranges 10 to 300 times wider than the current value:

| | `focus` | without |
|---|---|---|
| The best is near, 4 problems | 0 to .005 | .002 to 1 |
| The best is far, 4 problems | .006 to .098 | 0 to .19 |
| A range people chose well | 0 | 0 |

- It warps the knob's range, so every sampler has it. Weighting the acquisition by a prior instead ([πBO](https://arxiv.org/abs/2204.11051)) did worse: .158 on average, against .019.
- On by default from 10 times the current value: at 8 times it changes nothing, at 16 it clearly helps.

### Noisy metrics (`noisy: true`)
On 4 noisy problems, 30 evaluations: the best as measured announced a gain of .67, and gave .25. As the model believes: .31 announced, .26 given. So what we win is a number people can trust.
- Repeats before the end only help when nothing is close to a value already tried: with choices only, the median regret goes from .14 to 0. For numbers, points close by average the noise out.
- Running the best again at the end hardly finds better parameters (.52 to .50), but it shows people several runs of what they'll adopt.
- The last evaluation may make the model prefer values whose runs are gone: we keep the last best we reported, its runs are those people see.

## Not built: dropping a bad evaluation partway
An evaluation of 40 tests is often lost after 10. Decided: not worth it. Few evaluations run at a time, and ending the whole search early
(`early_stopping`) is enough. If that changes, what we worked out:
- **Nobody has to say "it was bad"**: `qa optimize` reads runs' metrics as they end, and compares them with the best evaluation's *on the same
  tests*. That difference says far more than an average would, as tests differ more from each other than evaluations do.
- **When**: after a third of the tests and at least 3, when even the best the remaining tests ever gave wouldn't make it the new best. And at once when
  a test crashes that worked with the current values: the evaluation has failed already.
- **What the search learns**: the missing tests are filled with the best evaluation's, moved by the difference so far, and said to be estimates.
  Left out, good values of easy tests would look like progress.
- **What it costs**: stopping the runs that are left on each runner (`runner_jobs.stop_batch_jobs` on the server does it for the web app's Stop, `qa` from a
  terminal only for local runs); running the slowest or the most telling tests first. Results on a cluster where all the tests start together: compute is
  saved, not time.
- **What exists**: a run that returns `is_failed: true`, or raises, makes its evaluation failed, and the search avoids such values. Code that sees early that its
  result is useless can end there.
- **From scripts** (`qaboard.tune()`): Optuna's pruning, `if run.looks_bad(step, loss): return`, needs curves at the same steps of the past evaluations. It saves the most for
  trainings, and the loss early on often misleads: only worth it if people ask.

## How it starts and ends, with the server
`backend/backend/tuning_experiments.py`.
- The first report says `starts_over: true` when the search has no history: the server deletes what another search left in the batch.
- The server answers `stopped: true` when someone stopped it from the web app: it may run where the server can't stop it. We ask for the email there too.
- A search that says nothing for an hour, without any pending run, failed: killed, or its machine died. If it reports again, it runs again.
- A search that refuses to start (its configuration, or a package like Optuna that isn't installed where it runs, which only it can know) says why
  when QA-Board started it: `failed: {reason: 'refused', error}` with its command (`report_refused` in `qaboard/optimize.py`), shown on the
  batch's page and in the email asked for its end. The batch's previous search stays as it was.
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
