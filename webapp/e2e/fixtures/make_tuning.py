"""
Writes tuning.json: automated tunings as the API returns them, for webapp/e2e/tuning.spec.js and the unit tests of
webapp/src/components/tuning/.

The searches are real: `qa optimize`'s engine (qaboard/tuning/) runs on made-up code, and the batches' data is what it sends for them.
Two projects: a detector shaped like examples/detection-eval (int8 quantization settings and thresholds, against AP and model size), and
an image pipeline with a tone curve to tune and a latency to stay under. Run it again when that data changes:
  uv run python webapp/e2e/fixtures/make_tuning.py
"""
import json
import math
import random
import zlib
from pathlib import Path

from qaboard.tuning.config import check_config, parse_options
from qaboard.tuning.history import History
from qaboard.tuning.objective import Measures
from qaboard.tuning.report import Progress
from qaboard.tuning.search import Search
from qaboard.tuning.space import parse_space

DETECTOR = {
  "objective": {"ap_small": "max", "map": "max", "model_mb": {"goal": "min", "weight": 0.2}},
  "search_space": {
    "quant_percentile": {"categories": [99.9, 99.99, 99.999], "value": 99.9},
    "quant_keep_fp32": {"categories": ["none", "first-conv", "head", "first-conv+head"], "value": "none"},
    "score_threshold": {"min": 0.2, "max": 0.45, "value": 0.35},
    "nms_iou": {"min": 0.4, "max": 0.7, "value": 0.65},
  },
  "evaluations": 40,
  "parallel_sampling": 2,
  "early_stopping": {"patience": 30},
  "solver": {"seed": 42},
}
GAMMA = [round(1023 * (i / 32) ** 0.6) for i in range(33)]
TONE = {
  "objective": {"tone_error": "min", "noise": "min"},
  "constraints": {"latency_ms": {"max": 20}},
  "search_space": {
    "denoise.strength": {"min": 0.0, "max": 1.0, "value": 0.35},
    "denoise.radius": {"type": "Integer", "min": 1, "max": 9, "value": 2},
    "sharpen.threshold": {"min": 0.0, "max": 0.1, "value": 0.02},
    "color.gamma": {"type": "Curve", "value": GAMMA, "integer": True, "points": 3, "around": 0.3},
  },
  "evaluations": 30,
  "solver": {"seed": 1},
}


def detector(params, rng, test):
  """Small objects need a low score threshold, NMS has a sweet spot, fp32 nodes help but cost MB"""
  percentile = {99.9: 0.0, 99.99: 0.6, 99.999: 1.0}[params.get("quant_percentile", 99.9)]
  keep = params.get("quant_keep_fp32", "none")
  first_conv, head = "first-conv" in keep, "head" in keep
  st, nms = params.get("score_threshold", 0.35), params.get("nms_iou", 0.65)
  ap_small = 0.17 + 0.05 * percentile + 0.035 * first_conv + 0.01 * head - 0.32 * (st - 0.2) - 0.45 * (nms - 0.56) ** 2 + rng.gauss(0, 0.002)
  map_ = 0.29 + 0.02 * percentile + 0.012 * first_conv + 0.025 * head - 0.6 * (st - 0.27) ** 2 - 0.35 * (nms - 0.5) ** 2 + rng.gauss(0, 0.002)
  return {  # the slices differ
    "ap_small": round(ap_small + (-0.04, 0.05)[test], 4), "map": round(map_ + (0.03, -0.03)[test], 4), "model_mb": round(6.4 + 2.3 * first_conv + 4.1 * head, 2),
  }


def pipeline(params, rng, test):
  """A stronger denoiser on more pixels is slower and softer. The best tone curve lifts the shadows."""
  strength, radius, gamma = params.get("denoise.strength", 0.35), params.get("denoise.radius", 2), params.get("color.gamma", GAMMA)
  wanted = [1023 * (i / 32) ** 0.45 for i in range(33)]
  tone_error = math.sqrt(sum((a - b) ** 2 for a, b in zip(gamma, wanted)) / 33) / 10 + 1
  return {
    "tone_error": round(tone_error * (1 + 0.1 * test) + rng.gauss(0, 0.02), 4),
    "noise": round((0.1 + 0.05 * test) * (1 - 0.6 * strength * (1 - 1 / (1 + radius))) + rng.gauss(0, 0.0005), 5),
    "sharpness": round(0.4 - 0.12 * strength * math.sqrt(radius) / 2, 4),
    "latency_ms": round(9 + 2.2 * radius + 0.5 * test, 2),
  }


def run_search(label, config, code, inputs, fail_at=(), stop_after=None, sdk=False):
  assert not (errors := check_config(config)), errors
  options, space = parse_options(config), parse_space(config["search_space"])
  budget = options["evaluations"]
  rng = random.Random(1)
  outputs, data = {}, {}

  def evaluate(number, knobs, params):
    if number in fail_at:
      return Measures({path: None if i else code(params, rng, i) for i, path in enumerate(inputs)})
    return Measures({path: code(params, rng, i) for i, path in enumerate(inputs)})

  def output(id_, path, **fields):
    return {
      "id": id_, "output_type": "", "platform": "linux", "test_input_database": "/", "test_input_path": path, "test_input_metadata": {},
      "configurations": [], "extra_parameters": {}, "metrics": {}, "is_pending": False, "is_running": False, "is_failed": False, "deleted": False,
      "output_dir_url": f"/s/outputs/{id_}", "data": {}, "created_date": "2026-10-26T12:00:00+00:00", **fields,
    }

  def runs_of(number, params, prefix):
    return {f"{prefix}-{i}": output(f"{prefix}-{i}", path, extra_parameters=params, metrics=code(params, random.Random(i), i),
                                    data={"optimization_best": f"{label}|iter{number}"}) for i, path in enumerate(inputs)}

  def on_evaluation(report):
    number = report.evaluation.number
    run = progress.iteration_run(report)
    outputs[f"{label}-iter{number}"] = output(
      f"{label}-iter{number}", "quant-search", output_type=run.pop("input_type"), **run,
      created_date=f"2026-10-26T{8 + number // 6:02d}:{(number * 9) % 60:02d}:00+00:00",
    )
    data.update({**progress.evaluated(report), "iteration_label": f"{label}|iter{number}"})
    if report.is_best:
      data.update({"is_best_iter": True, "best_iter": number, "best_params": progress.params_of(report.evaluation), "best_metrics": progress.best_metrics(report.evaluation)})

  # one at a time: with threads the order of the evaluations would change, and the fixture with it
  search = Search(space, {**options, "evaluations": stop_after or budget, "parallel_sampling": 1}, History(), evaluate, on_evaluation)
  progress = Progress(search, about={"sdk": True} if sdk else {"config": config, "batches": ["quant-search"]})
  data.update(progress.started())
  ended = search.run()
  if not stop_after:
    data.update(progress.ended("stopped_early" if ended == "stopped_early" else "done", ended, None))
    data["optimization_ended_at"] = "2026-10-26T15:42:00+00:00"
  data.update({"iterations": budget, "optimization_started_at": "2026-10-26T08:00:00+00:00"})
  data["optimization_config"]["parallel_sampling"] = options["parallel_sampling"]
  if sdk:  # all the runs are kept
    data.pop("is_best_iter", None)
    for e in search.history.evaluations:
      outputs.update(runs_of(e.number, progress.params_of(e), f"{label}-run{e.number}"))
  else:  # the best evaluation's runs, moved into the batch by the server
    best = search.best()
    outputs.update(runs_of(best.number, progress.params_of(best), f"{label}-best"))

  failed = sum(1 for o in outputs.values() if o["is_failed"])
  print(f"{label}: {len(search.history.evaluations)} evaluations, {ended}, best #{data.get('best_iter')} {data.get('best_metrics')}, importances {data.get('importances')}, "
        f"expected gain {(data.get('optimization_model') or {}).get('expected_gain')}, front {len(data.get('pareto_front') or [])}")
  return {
    "id": zlib.crc32(label.encode()) % 10000, "label": label, "batch_dir_url": f"/s/outputs/{label}", "data": data, "outputs": outputs,
    "valid_outputs": len(outputs) - failed, "running_outputs": 0, "pending_outputs": 0, "failed_outputs": failed, "deleted_outputs": 0, "aggregated_metrics": {},
  }


if __name__ == "__main__":
  slices, photos = ["slices/outdoor", "slices/small-objects"], ["photos/day.jpg", "photos/night.jpg"]
  batches = {
    "tune-int8": run_search("tune-int8", DETECTOR, detector, slices, fail_at=(13,)),
    # the same search, still running
    "tune-int8-running": run_search("tune-int8-running", DETECTOR, detector, slices, fail_at=(13,), stop_after=17),
    # trade-offs: AP on small objects against model size, with no weights to guess
    "tune-int8-tradeoffs": run_search("tune-int8-tradeoffs", {**DETECTOR, "evaluations": 30, "pareto": True, "early_stopping": None,
                                                             "objective": {"ap_small": "max", "model_mb": "min"}}, detector, slices),
    # a tone curve, and a limit
    "tune-tone": run_search("tune-tone", TONE, pipeline, photos),
    # started by a script, with qaboard.tune()
    "tune-script": run_search("tune-script", {**TONE, "evaluations": 12}, pipeline, photos, sdk=True),
  }
  # a line per run: readable diffs, and not one per number of a curve
  lines = []
  for label, b in batches.items():
    runs = ",\n".join(f"   {json.dumps(id_)}: {json.dumps(o, allow_nan=False)}" for id_, o in b.pop("outputs").items())
    rest = ",\n".join(f"  {json.dumps(k)}: {json.dumps(v, allow_nan=False)}" for k, v in b.items())
    lines.append(f' {json.dumps(label)}: {{\n{rest},\n  "outputs": {{\n{runs}\n  }}\n }}')
  (Path(__file__).parent / "tuning.json").write_text("{\n" + ",\n".join(lines) + "\n}\n")
