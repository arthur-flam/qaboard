# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy", "optuna>=5", "torch"]
# ///
"""
How good is `qa optimize`'s search (qaboard/tuning/bayesian.py)? Against Optuna's samplers, on problems like people's:
few evaluations, a known current value, choices and whole numbers, knobs that don't matter, noise, crashes, limits.

  uv run tests/scripts/bench_tuning.py run --out results.json          # a few hours of CPU; --seeds 3 --budget 30 to iterate
  uv run tests/scripts/bench_tuning.py run --out results.json --held-out   # problems we didn't look at to design the search
  uv run tests/scripts/bench_tuning.py run --out results.json --about wide --methods qa-gp,qa-gp-nofocus,pibo   # `focus`
  uv run tests/scripts/bench_tuning.py run --out results.json --about noisy --methods ours,noisy,noisy-confirm3  # `noisy: true`
  uv run tests/scripts/bench_tuning.py show results.json

It gives the regret: how much of the gap between the current values and the best possible is left (1: nothing won, 0: the optimum), for
the parameters people would take: the best evaluation as measured, scored without its noise. With several losses: the
share of the hypervolume that is missing. Design the search on the first problems only: the held-out ones say if it generalizes.
"""
import argparse
import heapq
import json
import math
import os
import sys
import time
import zlib
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from typing import Any, Callable

for name in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS'):
  os.environ.setdefault(name, '1')  # a process per core
sys.path.insert(0, str(Path(os.environ.get('QA_CHECKOUT', Path(__file__).resolve().parents[2]))))

import numpy as np

from qaboard.tuning import bayesian
from qaboard.tuning.bayesian import Evaluation, believed, confirmation, suggest
from qaboard.tuning.knobs import Knob

CHECKPOINTS = (10, 15, 20, 30, 50, 75, 100)


@dataclass
class Problem:
  knobs: list[Knob]
  f: Callable[[dict], Any]       # a loss, or (losses, violations), or None when it crashes
  noise: float = 0.0             # relative to how much the loss changes
  losses: int = 1
  held_out: bool = False
  about: str = ''                # wide: ranges much wider than the current value (`focus`). noisy: `noisy: true`
  name: str = ''

  def measure(self, values) -> tuple[list[float], list[float]] | None:
    result = self.f(values)
    if result is None:
      return None
    losses, violations = result if isinstance(result, tuple) else (result, [])
    return [float(v) for v in (losses if isinstance(losses, (list, tuple)) else [losses])], [float(v) for v in violations]


PROBLEMS: dict[str, Problem] = {}


def problem(knobs, **options):
  def add(f):
    PROBLEMS[f.__name__] = Problem(knobs, f, name=f.__name__, **options)
    return f
  return add


real = lambda name, low, high, **o: Knob(name, 'real', low, high, **o)
integer = lambda name, low, high, **o: Knob(name, 'integer', low, high, **o)
choice = lambda name, *categories: Knob(name, 'categorical', categories=categories)
sigmoid = lambda x: 1 / (1 + math.exp(-max(-60, min(60, x))))


# ---- to design the search

@lru_cache(1)
def _signals():
  rng = np.random.default_rng(3)
  clean = np.repeat(rng.random((6, 12)), 20, axis=1) + 0.1 * np.sin(np.linspace(0, 40, 240))
  return clean, clean + rng.normal(size=clean.shape) * np.linspace(0.03, 0.12, 6)[:, None]


@problem([real('sigma_space', 0.3, 12, log=True), real('sigma_range', 0.01, 2, log=True), integer('radius', 1, 12), integer('passes', 1, 4), real('sharpen', 0, 2)])
def bilateral(p):
  """A real bilateral filter, then unsharp masking"""
  clean, x = _signals()
  offsets = np.arange(-p['radius'], p['radius'] + 1)
  for _ in range(p['passes']):
    shifted = np.stack([np.roll(x, o, 1) for o in offsets])
    w = np.exp(-(offsets[:, None, None] / p['sigma_space'])**2 / 2 - ((shifted - x) / p['sigma_range'])**2 / 2)
    x = (w * shifted).sum(0) / w.sum(0)
  x = x + p['sharpen'] * (x - (np.roll(x, 1, 1) + x + np.roll(x, -1, 1)) / 3)
  return 20 * math.log10(float(np.sqrt(np.mean((x - clean)**2))))


@problem([real('low', 0, 1), real('high', 0, 1), real('blur', 0.2, 5, log=True), integer('min_area', 1, 2000, log=True)], noise=0.01)
def blobs(p):
  """Detection: an F1 that is 0 on most of the space"""
  if p['low'] >= p['high']:
    return 0.0
  recall = sigmoid(18 * (0.55 - p['high'])) * sigmoid(10 * (0.5 - p['low'])) * math.exp(-max(0, math.log(p['blur'] / 1.5))**2) * sigmoid(3 * (4.5 - math.log(p['min_area'])))
  precision = sigmoid(20 * (p['high'] - 0.35)) * sigmoid(14 * (p['low'] - 0.15)) * sigmoid(4 * math.log(p['blur'] / 0.5)) * sigmoid(2 * (math.log(p['min_area']) - 2))
  return -2 * recall * precision / (recall + precision + 1e-6)


@problem([integer('features', 200, 8000, log=True), real('ratio', 0.5, 0.95), real('ransac_px', 0.3, 20, log=True), integer('window', 2, 30), real('huber', 0.05, 20, log=True),
          real('unused_a', 0, 1), integer('unused_b', 0, 50), real('unused_c', 1e-4, 1, log=True)], noise=0.04)
def slam(p):
  """A trajectory error, three knobs don't matter"""
  tracks = math.log(p['features'] / 200) / math.log(40) * (1 - 2.5 * (p['ratio'] - 0.8)**2)
  outliers = sigmoid(20 * (p['ratio'] - 0.86)) * (0.4 + 0.6 * sigmoid(1.5 * math.log(p['ransac_px'] / 4)))
  drift = 0.8 * math.exp(-2.5 * tracks) + 0.5 * math.exp(-p['window'] / 5) + 0.25 * math.log(p['ransac_px'] / 1.8)**2 / 3
  return 0.05 + drift + outliers * (0.3 + 0.1 * math.log(p['huber'] / 0.8)**2) + 0.004 * max(0, p['window'] - 14)


_ISP = np.random.default_rng(20)
_ISP_BEST, _ISP_WEIGHTS = _ISP.uniform(0.15, 0.85, 20), np.array([8, 5, 4, 3, 2, 1, 0.6, 0.4, *[0.05] * 12])[_ISP.permutation(20)]


@problem([real(f'k{i}', 0, 1) for i in range(20)], noise=0.01)
def isp20(p):
  """20 registers: a few matter, two pairs work against each other"""
  x = np.array([p[f'k{i}'] for i in range(20)]) - _ISP_BEST
  top = np.argsort(-_ISP_WEIGHTS)
  return float(np.sum(_ISP_WEIGHTS * np.minimum(x * x, 0.16)) + 4 * (x[top[0]] + x[top[2]])**2 + 2 * (x[top[1]] - x[top[3]])**2)


@problem([real('p1', 1, 200, log=True), real('p2', 1, 2000, log=True), integer('disparities', 16, 256, step=16), integer('block', 1, 15, step=2), real('unique', 0, 30), integer('speckle', 0, 400),
          choice('cost', 'census', 'sad', 'mi'), choice('paths', 4, 8), real('sigma', 0, 3), integer('median', 1, 9, step=2), real('fill', 0, 1), real('lr_check', 0, 5)], noise=0.02)
def stereo12(p):
  """12 mixed knobs of a stereo matcher"""
  smooth = math.log(p['p1'] / 12)**2 * 0.05 + (math.log(p['p2'] / p['p1']) - 2.1)**2 * 0.06
  missed = 0.5 * sigmoid((130 - p['disparities']) / 20) + 0.0006 * max(0, p['disparities'] - 160)
  detail = 0.02 * abs(p['block'] - {'census': 7, 'sad': 3, 'mi': 5}[p['cost']]) + {'census': 0, 'sad': 0.18, 'mi': 0.07}[p['cost']]
  return 0.1 + smooth + missed + detail + 0.04 * (p['paths'] == 4) + 0.001 * (p['unique'] - 11)**2 * 0.5 + 0.03 * (p['sigma'] - 0.7)**2 + 0.01 * abs(p['median'] - 5) + 0.05 * (p['fill'] - 0.8)**2 + 0.01 * (p['lr_check'] - 1)**2 + 0.05 * math.exp(-p['speckle'] / 60)


@problem([real(f'curve[{i}]', -1, 1, value=0.0, parameter='curve') for i in range(6)], noise=0.01)
def curve6(p):
  """A gain table tuned through 6 points: neighbors work together"""
  k = np.array([p[f'curve[{i}]'] for i in range(6)])
  gain = np.interp(np.linspace(0, 5, 40), np.arange(6), k)
  t = np.linspace(0, 1, 40)
  return float(np.mean((gain - 0.5 * np.sin(3 * t) + 0.3 * t)**2) + 0.3 * np.mean(np.diff(k)**2) * 0.2 + 0.3 * abs(gain[:12].mean() - 0.2))


@problem([choice('method', 'minmax', 'entropy', 'percentile', 'mse'), choice('keep', 'none', 'first', 'head', 'both'), choice('scheme', 'tensor', 'channel'),
          real('percentile', 99, 100), real('score', 0.05, 0.6), real('nms', 0.3, 0.8)], noise=0.02)
def quantization(p):
  ap = 0.3 + {'minmax': 0, 'entropy': 0.02, 'percentile': 0.045, 'mse': 0.035}[p['method']] + {'none': 0, 'first': 0.02, 'head': 0.012, 'both': 0.03}[p['keep']]
  ap += 0.02 * (p['scheme'] == 'channel') * (1.5 if p['method'] == 'minmax' else 1)
  if p['method'] == 'percentile':
    ap -= 0.06 * (100 - p['percentile'] - 0.15)**2 / 0.7 if p['percentile'] < 99.85 else 0.5 * (p['percentile'] - 99.85)
  return -(ap - 0.25 * (p['score'] - 0.22)**2 - 0.3 * (p['nms'] - 0.55)**2)


@problem([real('exposure', 0.1, 30, log=True), real('gain', 1, 64, log=True), real('gamma', 1, 3.5)], noise=0.005)
def valley(p):
  """Exposure and gain compensate each other: a long narrow valley"""
  ev = math.log2(p['exposure'] * p['gain'])
  return (ev - 4.2)**2 + 0.15 * (math.log2(p['gain']) / 6)**2 * 4 + 0.1 * (math.log2(p['exposure']) - 1)**2 / 4 + 0.5 * (p['gamma'] - 2.2 - 0.1 * (ev - 4))**2


@problem([real('step', 1e-5, 1, log=True), integer('batch', 1, 256, log=True), real('damping', 0, 1), real('clip', 0.1, 10, log=True), integer('iterations', 5, 100)], noise=0.02)
def crashes(p):
  """A solver that diverges, and runs out of memory, next to where it's the best"""
  if math.log10(p['step']) > -1.6 + 1.2 * p['damping'] or p['batch'] * p['iterations'] > 9000:
    return None
  return (math.log10(p['step']) + 1.4)**2 / 4 + 0.6 * (p['damping'] - 0.35)**2 + 0.5 * math.exp(-p['iterations'] / 25) + 0.15 / math.sqrt(p['batch']) + 0.02 * math.log(p['clip'])**2


@problem([real('scale', 0.25, 1), integer('layers', 2, 16), choice('filter', 'box', 'gauss', 'nlm'), real('strength', 0, 1), integer('tiles', 1, 8)], noise=0.01)
def limits(p):
  """The best quality under 20 ms and a memory limit: both bind"""
  cost = {'box': 0.5, 'gauss': 1, 'nlm': 3}[p['filter']]
  runtime = 2 + p['scale']**2 * (2.2 * p['layers'] + 6 * cost) / (0.5 + 0.5 * p['tiles']**0.5)
  memory = 80 * p['scale']**2 * p['layers'] / 4 + 25 * p['tiles']
  quality = 1 - 0.6 * math.exp(-3 * p['scale']) - 0.5 * math.exp(-p['layers'] / 5) + {'box': 0, 'gauss': 0.03, 'nlm': 0.06}[p['filter']] - 0.15 * (p['strength'] - 0.6)**2
  return [-quality], [runtime - 12, memory - 230]


@problem([real('crf', 10, 45), integer('preset', 0, 8), choice('tune', 'psnr', 'ssim', 'none'), real('aq', 0, 2), integer('refs', 1, 8)], losses=2, noise=0.01)
def tradeoff2(p):
  """A codec: rate against quality"""
  efficiency = 1 - 0.045 * p['preset'] + 0.02 * p['refs']**0.5 - 0.05 * (p['aq'] - 0.9)**2
  rate = math.exp(-(p['crf'] - 10) / 12) / efficiency
  return [rate, 0.1 + 0.9 * ((p['crf'] - 8) / 37)**1.5 - {'psnr': 0.04, 'ssim': 0.02, 'none': 0}[p['tune']] + 0.03 * abs(p['aq'] - 0.5)], []


@problem([real('a', 0, 1), real('b', 0, 1), real('c', 0, 1), real('d', 0, 1)], losses=3)
def tradeoff3(p):
  """Noise, detail and speed"""
  noise = (1 - p['a'])**1.5 + 0.2 * p['c'] + 0.1 * (p['d'] - 0.4)**2
  detail = p['a']**2 * (1 - 0.5 * p['b']) + 0.3 * (p['c'] - 0.7)**2 + 0.1 * (p['d'] - 0.4)**2
  return [noise, detail, 0.3 * p['b'] + 0.4 * p['c'] * p['a'] + 0.2 * (p['d'] - 0.4)**2], []


@problem([real('x', 0, 1), real('y', 0, 1), integer('n', 1, 20), real('unused', 0, 1), choice('mode', 'a', 'b')], noise=0.15)
def noisy(p):
  """Few tests in the batch: a third of what we see is noise"""
  return noisy_f(p)


noisy_f = lambda p: (p['x'] - 0.3)**2 * 2 + (p['y'] - 0.3 - 0.5 * p['x'])**2 * 3 + 0.3 * abs(math.log(p['n'] / 6)) + 0.15 * (p['mode'] == 'b')


# ---- wide ranges: what the project allows, hundreds of times the current value. `_near`: the best is near the current values, `_far`: it isn't

def _register(x, best):
  """How far from the best, in factors: what registers, gains and thresholds do"""
  return math.log((x + 20) / (best + 20))**2


WIDE = [integer('exposure', 0, 65535, value=220), integer('threshold', 0, 4095, value=40), real('gain', 0, 1000, value=3.0), real('blend', 0, 1, value=0.4)]


def _wide(name, exposure, threshold, gain):
  @problem(WIDE, about='wide')
  def f(p):
    return _register(p['exposure'], exposure) + _register(p['threshold'], threshold) + abs(math.log((p['gain'] + 0.5) / (gain + 0.5))) + 0.5 * (p['blend'] - 0.55)**2
  PROBLEMS[name] = PROBLEMS.pop('f')
  PROBLEMS[name].name = name


_wide('wide_near', 310, 30, 4.0)
_wide('wide_far', 9000, 30, 60.0)
_wide('wide_very_far', 50000, 3000, 700.0)


@problem([real('a', 0, 100, value=8.0), real('b', 0, 100, value=5.0), integer('c', 0, 200, value=10)], about='wide')
def wide_linear_far(p):
  """Ranges 12 to 20 times the current values, whose scale is the range's: the prior is wrong"""
  return ((p['a'] - 70) / 100)**2 + ((p['b'] - 45) / 100)**2 + ((p['c'] - 130) / 200)**2


@problem([real('a', 0, 100, value=8.0), real('b', 0, 100, value=5.0), integer('c', 0, 200, value=10)], about='wide')
def wide_linear_near(p):
  return ((p['a'] - 11) / 10)**2 + ((p['b'] - 4) / 10)**2 + ((p['c'] - 14) / 10)**2


@problem([real('a', 0, 10, value=3.0), real('b', 0, 1, value=0.3), integer('c', 1, 15, value=5)], about='wide')
def well_chosen(p):
  """Ranges people chose, 3 times the current values"""
  return ((p['a'] - 6.5) / 10)**2 + ((p['b'] - 0.45) / 1)**2 + ((p['c'] - 9) / 15)**2


def _range(times, where, best):
  """From how much wider than the current value is a range too wide? The best at `best` times the current values"""
  @problem([real('a', 0, 2 * times, value=2.0), real('b', 0, 5 * times, value=5.0), real('c', 0, times, value=1.0)], about='wide')
  def f(p):
    # a quarter of the values' scale and of the range's: what people's parameters have
    return sum(min(1.0, abs(p[k] / value - b) / (0.5 + b))**2 for (k, value), b in zip((('a', 2.0), ('b', 5.0), ('c', 1.0)), best))
  name = f'range{times}_{where}'
  PROBLEMS[name] = PROBLEMS.pop('f')
  PROBLEMS[name].name = name


for times in (4, 8, 16, 32, 100):
  _range(times, 'near', (1.4, 0.7, 1.7))
  _range(times, 'far', (0.7 * times, 0.45 * times, 0.8 * times))


# ---- noisy metrics

@problem([choice('a', *'pqrst'), choice('b', *'uvwx'), choice('c', 'y', 'z')], noise=0.3, about='noisy')
def noisy_choices(p):
  """Only choices: nothing is near anything"""
  a, b, c = 'pqrst'.index(p['a']), 'uvwx'.index(p['b']), p['c'] == 'z'
  return [0.5, 0.1, 0.3, 0.0, 0.8][a] + [0.3, 0.05, 0.4, 0.0][b] + 0.1 * c + 0.25 * (a == 1 and b == 3) - 0.15 * (a == 1 and b == 1)


@problem([real('x', 0, 1), real('y', 0, 1), integer('n', 1, 20), real('unused', 0, 1), choice('mode', 'a', 'b')], noise=0.4, about='noisy')
def very_noisy(p):
  return noisy_f(p)


@problem([integer('k', 1, 6), integer('m', 1, 5), choice('mode', 'a', 'b', 'c')], noise=0.3, about='noisy')
def noisy_steps(p):
  """Coarse steps: 90 combinations"""
  return 0.1 * (p['k'] - 4)**2 + 0.15 * abs(p['m'] - 2) + {'a': 0.2, 'b': 0.0, 'c': 0.35}[p['mode']]


# ---- held out: only to check

@problem([real('kp', 0.1, 100, log=True), real('ki', 0.01, 100, log=True), real('kd', 0.001, 10, log=True), real('filter', 1, 200, log=True)], held_out=True)
def pid(p):
  """Simulates a controller: it can be unstable, with a huge loss"""
  dt, x, v, integral, previous, derivative, cost, top = 0.01, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0
  for i in range(500):
    error = 1 - x
    integral += error * dt
    derivative += dt * p['filter'] / (1 + dt * p['filter']) * ((error - previous) / dt - derivative)
    previous = error
    u = max(-20, min(20, p['kp'] * error + p['ki'] * integral + p['kd'] * derivative))
    v += dt * (u - 1.2 * v - 2 * x)
    x += dt * v
    cost += i * dt * abs(error) * dt + 1e-5 * u * u
    top = max(top, x)
  return cost + 3 * max(0, top - 1.05)


@lru_cache(1)
def _tracks():
  rng = np.random.default_rng(8)
  velocity = np.cumsum(rng.normal(size=(20, 80)) * 0.15, 1)
  truth = np.cumsum(velocity, 1)
  measured = truth + rng.normal(size=truth.shape) * 0.8
  outlier = rng.random(truth.shape) < 0.07
  return truth, measured + outlier * rng.normal(size=truth.shape) * 15


@problem([real('q', 1e-5, 10, log=True), real('r', 1e-3, 100, log=True), real('gate', 1, 30, log=True), real('p0', 0.01, 1000, log=True), integer('delay', 0, 10)], held_out=True)
def kalman(p):
  """A tracker with a gate against outliers, on simulated tracks"""
  truth, measured = _tracks()
  x, v = measured[:, 0].copy(), np.zeros(len(truth))
  a, b, c = np.full(len(x), p['p0']), np.zeros(len(x)), np.full(len(x), p['p0'])
  errors = []
  for t in range(1, truth.shape[1]):
    x = x + v
    a, b, c = a + 2 * b + c + p['q'] / 4, b + c + p['q'] / 2, c + p['q']
    s = a + p['r']
    innovation = measured[:, t] - x
    use = (innovation**2 < p['gate']**2 * s) | (t <= p['delay'])
    k1, k2 = np.where(use, a / s, 0), np.where(use, b / s, 0)
    x, v = x + k1 * innovation, v + k2 * innovation
    a, b, c = (1 - k1) * a, (1 - k1) * b, c - k2 * b
    errors.append(np.minimum((x - truth[:, t])**2, 400))
  return math.log(float(np.mean(errors)))


@lru_cache(1)
def _regression():
  rng = np.random.default_rng(5)
  x = rng.normal(size=(160, 4))
  y = np.sin(2 * x[:, 0]) + x[:, 1] * x[:, 2] * 0.5 + 0.2 * rng.normal(size=160)
  return x[:100], y[:100], x[100:], y[100:]


@problem([choice('kernel', 'rbf', 'laplace', 'poly'), real('gamma', 1e-3, 10, log=True), real('alpha', 1e-6, 10, log=True), integer('degree', 1, 6), real('coef', 0, 3)], held_out=True)
def ridge(p):
  """A real kernel ridge regression: which knobs matter depends on a choice"""
  x, y, tx, ty = _regression()
  def k(a, b):
    if p['kernel'] == 'poly':
      return (p['gamma'] * a @ b.T + p['coef'])**p['degree']
    d = a[:, None] - b[None]
    return np.exp(-p['gamma'] * (np.abs(d).sum(-1) if p['kernel'] == 'laplace' else (d * d).sum(-1)))
  w = np.linalg.lstsq(k(x, x) + p['alpha'] * np.eye(len(x)), y, rcond=None)[0]
  return min(5.0, float(np.sqrt(np.mean((k(tx, x) @ w - ty)**2))))


@problem([real(f'tone[{i}]', -1, 1, value=0.0, parameter='tone') for i in range(8)], noise=0.01, held_out=True)
def tonecurve8(p):
  """A tone curve, scored by contrast where the histogram is and by a mean brightness"""
  y = np.linspace(0, 1, 8) + 0.25 * np.array([p[f'tone[{i}]'] for i in range(8)])
  t = np.linspace(0, 1, 101)
  out = np.interp(t, np.linspace(0, 1, 8), np.clip(y, 0, 1))
  histogram = np.exp(-((t - 0.25) / 0.12)**2) + 0.3 * np.exp(-((t - 0.8) / 0.08)**2)
  histogram /= histogram.sum()
  slope = np.diff(out, append=out[-1]) * 100
  return float(-np.sum(histogram * np.log(np.maximum(slope, 0.05))) + 8 * (np.sum(histogram * out) - 0.45)**2 + 0.5 * np.mean(np.minimum(slope, 0)**2))


@problem([real(f'x{i}', 0, 1) for i in range(6)], held_out=True)
def hartmann6(p):
  x = np.array([p[f'x{i}'] for i in range(6)])
  a = np.array([[10, 3, 17, 3.5, 1.7, 8], [0.05, 10, 17, 0.1, 8, 14], [3, 3.5, 1.7, 10, 17, 8], [17, 8, 0.05, 10, 0.1, 14]])
  c = 1e-4 * np.array([[1312, 1696, 5569, 124, 8283, 5886], [2329, 4135, 8307, 3736, 1004, 9991], [2348, 1451, 3522, 2883, 3047, 6650], [4047, 8828, 8732, 5743, 1091, 381]])
  return float(-np.array([1, 1.2, 3, 3.2]) @ np.exp(-(a * (x - c)**2).sum(1)))


_Q, _ = np.linalg.qr(np.random.default_rng(12).normal(size=(12, 12)))


@problem([real(f'j{i}', -1, 1) for i in range(12)], noise=0.01, held_out=True)
def rotated12(p):
  """12 joints whose best directions aren't any knob's"""
  x = _Q @ (np.array([p[f'j{i}'] for i in range(12)]) - 0.25)
  return float(np.sum(np.array([10, 6, 4, 2, 1, 0.5, *[0.1] * 6]) * np.abs(x)**1.5))


@problem([integer('anchors', 1, 9), real('score', 0.01, 0.9), choice('backbone', 'n', 's', 'm', 'l'), integer('size', 256, 1024, step=32), choice('half', True, False)], noise=0.02, held_out=True)
def detector_limit(p):
  """The best detector under 30 ms and a false alarm rate"""
  weight = {'n': 1, 's': 2.2, 'm': 5, 'l': 9}[p['backbone']]
  ms = 3 + (p['size'] / 640)**2 * weight * 6 * (0.6 if p['half'] else 1) + 0.4 * p['anchors']
  ap = 0.25 + 0.07 * math.log(weight) + 0.25 * (1 - math.exp(-p['size'] / 400)) - 0.02 * p['half'] - 0.15 * max(0, p['score'] - 0.15)**2 * 4 - 0.01 * abs(p['anchors'] - 5) / 2
  return [-ap], [ms - 30, 0.2 * math.exp(-4 * p['score']) * (1 + 0.1 * p['anchors']) - 0.1]


@problem([real('lr', 1e-5, 1, log=True), integer('width', 8, 512, log=True), integer('depth', 1, 8), choice('act', 'relu', 'gelu', 'tanh'), real('dropout', 0, 0.6), choice('norm', True, False), real('decay', 1e-7, 1e-1, log=True), integer('epochs', 5, 60)], noise=0.03, held_out=True)
def training8(p):
  """Hyperparameters, with runs out of memory and divergences"""
  if p['width'] * p['depth'] > 1500 or (math.log10(p['lr']) > -0.9 and not p['norm']):
    return None
  capacity = math.log2(p['width'] * p['depth']**0.7) / 10
  best_lr = -2.6 + 0.6 * p['norm'] - 0.15 * (p['depth'] - 3) * (p['act'] == 'tanh')
  fit = 0.35 * (math.log10(p['lr']) - best_lr)**2 / 2 + 0.6 * math.exp(-4 * capacity) + 0.4 * math.exp(-p['epochs'] / 15)
  return min(2.3, 0.2 + fit + 0.35 * max(0, capacity - 0.55 - 0.5 * p['dropout']) + 0.15 * p['dropout'] + 0.05 * (p['act'] == 'tanh') + 0.01 * (math.log10(p['decay']) + 3.5)**2)


@problem([real('angle', 5, 85), real('speed', 1, 20), real('mass', 0.2, 5, log=True), choice('gripper', 'soft', 'hard', 'vacuum'), integer('waypoints', 2, 20)], losses=2, held_out=True)
def robot_tradeoff(p):
  """Cycle time against damage"""
  time_ = 30 / p['speed'] + 0.2 * p['waypoints'] + {'soft': 0.8, 'hard': 0.2, 'vacuum': 0.5}[p['gripper']] + 0.0008 * (p['angle'] - 40)**2
  damage = (p['speed'] / 20)**2 * p['mass']**0.3 * {'soft': 0.5, 'hard': 1.4, 'vacuum': 0.8}[p['gripper']] + 1.5 / p['waypoints'] + 0.3 / p['mass']**0.5 + 0.0002 * (p['angle'] - 60)**2
  return [math.log(time_), math.log(damage)], []


# ---- the methods: ask() for values, tell() how it went

class Ours:
  def __init__(self, problem, seed, parallel, current, startup=None, width=None, mostly=None, noisy=False, prior=False, confirm=0, budget=0):
    self.confirm, self.budget = confirm, budget
    self.knobs, self.seed, self.startup, self.noisy = problem.knobs, seed, startup, noisy
    self.done, self.pending = [], {}
    if width:
      from qaboard.tuning import knobs
      knobs.MOSTLY = knobs.MOSTLY if mostly is None else mostly
      self.knobs = [replace(k, focus=(current[k.name], width * abs(current[k.name]))) if k.kind != 'categorical' and not k.log and current[k.name] else k for k in problem.knobs]
    self.prior = self.knobs if prior else None
    if prior:
      self.knobs = problem.knobs

  def ask(self, number):
    if self.prior:
      return self.ask_prior(number)
    if self.confirm and number >= self.budget - self.confirm:
      self.pending[number] = confirmation(self.knobs, self.done, [*self.pending.values()])
      return self.pending[number]
    s = suggest(self.knobs, self.done, [*self.pending.values()], seed=self.seed, n_startup=self.startup, noisy=self.noisy)
    if s is None:
      return None
    self.gain = s.expected_gain
    self.pending[number] = s.knobs
    return s.knobs

  def ask_prior(self, number, beta=5.0):
    """piBO (Hvarfner et al., 2022): the same prior as `focus`, on the score instead of on the space. Fades as evaluations come"""
    place = lambda x: np.array([[p.to_unit(k.low + u * (k.high - k.low)) if p.focus else u for p, k, u in zip(self.prior, self.knobs, row)] for row in x])
    density = lambda x: np.log(np.maximum(np.abs(place(np.minimum(1, x + 1e-5)) - place(np.maximum(0, x - 1e-5))) / 2e-5, 1e-6)).sum(1)
    class Model(bayesian._Model):
      def at(self, x):
        return super().at(x) + beta / number * density(x)
      def minus_score(self, x):
        value, gradient = super().minus_score(x)
        rows = np.concatenate([x[None], x + np.eye(len(x)) * 1e-4])
        d = density(np.clip(rows, 0, 1)) * beta / number
        return value - float(d[0]), gradient - (d[1:] - d[0]) / 1e-4
    before, bayesian._Model = bayesian._Model, Model
    try:
      exploring = number < bayesian.recommended_startup(self.knobs)
      s = suggest(self.prior if exploring else self.knobs, self.done, [*self.pending.values()], seed=self.seed)
    finally:
      bayesian._Model = before
    self.pending[number] = s.knobs
    return s.knobs

  def tell(self, number, values, result):
    self.pending.pop(number, None)
    self.done.append(Evaluation(values, result and result[0], result[1] if result else []))


class QA:
  """What people get: `solver.sampler`, and `focus` where the range is much wider than the current value"""
  def __init__(self, problem, seed, parallel, current, sampler='gp', focus=True):
    from qaboard.tuning.config import parse_solver
    from qaboard.tuning.space import _focus
    self.solver, self.done, self.pending = parse_solver({'sampler': sampler, 'seed': seed}), [], {}
    self.knobs = []
    for k in problem.knobs:
      spec = {'value': current[k.name], 'step': k.step}
      width = _focus('', spec, k.low, k.high, k.kind == 'integer', k.log) if focus and k.kind != 'categorical' and not k.name.endswith(']') else None
      self.knobs.append(replace(k, value=current[k.name], focus=(current[k.name], width * abs(current[k.name])) if width else None))

  def ask(self, number):
    from qaboard.tuning.samplers import suggest
    s = suggest(self.solver, self.knobs, self.done, [*self.pending.values()])
    if s is not None:
      self.pending[number] = s.knobs
      return s.knobs

  def tell(self, number, values, result):
    self.pending.pop(number, None)
    self.done.append(Evaluation(values, result and result[0], result[1] if result else []))


class Optuna:
  def __init__(self, problem, seed, parallel, current, sampler='tpe', shipped=False):
    import warnings
    import optuna
    warnings.filterwarnings('ignore')
    optuna.logging.set_verbosity(optuna.logging.ERROR)
    self.optuna, self.shipped, self.knobs = optuna, shipped, problem.knobs
    options = dict(seed=seed, n_startup_trials=10)
    self.sampler = {
      'tpe': lambda: optuna.samplers.TPESampler(**options, multivariate=True, constant_liar=parallel > 1),
      'gp': lambda: optuna.samplers.GPSampler(**options),
      'cmaes': lambda: optuna.samplers.CmaEsSampler(seed=seed, x0={k.name: current[k.name] for k in problem.knobs if k.kind != 'categorical'}, sigma0=None),
      'random': lambda: optuna.samplers.RandomSampler(seed=seed),
    }[sampler]()
    self.study = optuna.create_study(directions=['minimize'] * problem.losses, sampler=self.sampler)
    d = optuna.distributions
    self.space = {k.name: d.CategoricalDistribution(k.categories) if k.kind == 'categorical'
                  else d.IntDistribution(int(k.low), int(k.high), log=k.log, step=int(k.step or 1)) if k.kind == 'integer'
                  else d.FloatDistribution(k.low, k.high, log=k.log) for k in problem.knobs}
    if not shipped:
      self.study.enqueue_trial(current)
      self.trials = {0: self.study.ask(self.space)}
    else:
      self.trials = {}

  def ask(self, number):
    self.trials[number] = self.study.ask(self.space)
    return dict(self.trials[number].params)

  def tell(self, number, values, result):
    trial = self.trials.pop(number)
    if result is None:
      return self.study.tell(trial, state=self.optuna.trial.TrialState.FAIL)
    losses, violations = result
    if self.shipped:  # `relu_shift` with a large weight, what the docs said to write
      losses = [v + 10 * sum(max(0, x) for x in violations) for v in losses]
    else:
      for i, v in enumerate(violations):
        trial.set_constraint(str(i), v)
    self.study.tell(trial, losses)


BUDGET = [50]
METHODS: dict[str, Callable] = {
  'ours': Ours,
  **{f'qa-{s}': (lambda *a, s=s: QA(*a, sampler=s)) for s in ('gp', 'optuna', 'optuna-gp', 'optuna-cmaes')},
  **{f'qa-{s}-nofocus': (lambda *a, s=s: QA(*a, sampler=s, focus=False)) for s in ('gp', 'optuna', 'optuna-gp', 'optuna-cmaes')},
  **{f'focus-{w}-{m}': (lambda *a, w=w, m=m: Ours(*a, width=w, mostly=m)) for w in (0.25, 0.5, 1.0, 2.0) for m in (0.0, 0.3, 0.6, 0.8, 1.0)},
  'pibo': lambda *a: Ours(*a, width=0.5, prior=True),
  'noisy': lambda *a: Ours(*a, noisy=True),
  **{f'noisy-confirm{n}': (lambda *a, n=n: Ours(*a, noisy=True, confirm=n, budget=BUDGET[0])) for n in (1, 2, 3, 5, 8)},
  'optuna-gp': lambda *a: Optuna(*a, sampler='gp'),
  'tpe': lambda *a: Optuna(*a, sampler='tpe'),
  'tpe-before': lambda *a: Optuna(*a, sampler='tpe', shipped=True),   # what qa optimize did: without the current values
  'gp-before': lambda *a: Optuna(*a, sampler='gp', shipped=True),
  'cmaes': lambda *a: Optuna(*a, sampler='cmaes'),
  'random': lambda *a: Optuna(*a, sampler='random'),
}


# ---- running them

def _random_values(problem, rng, n):
  return [{k.name: k.categories[rng.integers(len(k.categories))] if k.kind == 'categorical' else k.from_unit(rng.random()) for k in problem.knobs} for _ in range(n)]


@lru_cache(None)
def reference(name: str):
  """What is possible: the best loss (or hypervolume), how much losses change, by brute force then an evolution"""
  problem = PROBLEMS[name]
  rng = np.random.default_rng(0)
  n = 1500 if name in ('pid', 'kalman', 'bilateral') else 6000
  population = [(v, r) for v in _random_values(problem, rng, n) if (r := problem.measure(v))]
  spread = [float(np.subtract(*np.percentile([r[0][i] for _, r in population], [75, 10]))) for i in range(problem.losses)]
  feasible = lambda pop: [(v, r) for v, r in pop if all(x <= 0 for x in r[1])]
  worst = np.array([np.percentile([r[0][i] for _, r in population], 90) for i in range(problem.losses)])
  def mutate(v, scale):
    return {k.name: (k.categories[rng.integers(len(k.categories))] if k.kind == 'categorical' else k.from_unit(k.to_unit(v[k.name]) + rng.normal() * scale)) if rng.random() < max(0.3, 2 / len(problem.knobs)) else v[k.name]
            for k in problem.knobs}
  if problem.losses == 1:
    elite = sorted(feasible(population), key=lambda e: e[1][0][0])[:20]
    for generation in range(60):
      scale = 0.2 * 0.9**generation
      children = [mutate(elite[rng.integers(len(elite))][0], scale) for _ in range(60)]
      elite = sorted(elite + feasible([(c, r) for c in children if (r := problem.measure(c))]), key=lambda e: e[1][0][0])[:20]
    return elite[0][1][0][0], spread, worst
  front = [r[0] for _, r in population]
  members = [(v, r) for v, r in population]
  for generation in range(40):
    points = np.array([r[0] for _, r in members])
    members = [members[i] for i in range(len(members)) if not np.any(np.all(points <= points[i], 1) & np.any(points < points[i], 1))][:400]
    members += [(c, r) for _ in range(300) if (r := problem.measure(c := mutate(members[rng.integers(len(members))][0], 0.1)))]
  front = np.array([r[0] for _, r in members])
  return hypervolume(front, worst), spread, worst


def hypervolume(points, reference):
  points = points[np.all(points < reference, 1)]
  if len(points) == 0:
    return 0.0
  if points.shape[1] == 1:
    return float(reference[0] - points.min())
  order = points[np.argsort(points[:, -1])]
  total = 0.0
  for i in range(len(order)):
    top = order[i + 1, -1] if i + 1 < len(order) else reference[-1]
    if top > order[i, -1]:
      total += (top - order[i, -1]) * hypervolume(order[:i + 1, :-1], reference[:-1])
  return total


def run(name: str, method: str, seed: int, budget: int, parallel: int) -> dict:
  problem = PROBLEMS[name]
  best, spread, worst = reference(name)
  rng = np.random.default_rng([seed, zlib.crc32(name.encode())])
  # A decent current value: the best of 5 at random, and for a curve, its flat deviation
  if all(k.value is not None for k in problem.knobs):
    current = {k.name: k.value for k in problem.knobs}
  else:
    tries = [(v, r) for v in _random_values(problem, rng, 300) if (r := problem.measure(v)) and all(x <= 0 for x in r[1])][:5]
    current = min(tries, key=lambda e: sum(x / s for x, s in zip(e[1][0], spread)))[0]
  start = problem.measure(current)
  BUDGET[0] = budget
  optimizer = METHODS[method](problem, seed, parallel, current)
  def noisy(result):
    if result is None:
      return None
    return [v + problem.noise * s * rng.normal() for v, s in zip(result[0], spread)], result[1]
  history, clock, running, number, asked, gains = [], 0.0, [], 0, 0.0, []
  if not method.endswith('-before'):
    result = noisy(start)
    optimizer.tell(0, current, result)
    history.append((current, result, start))
    number = 1
  while len(history) < budget:
    while len(running) < parallel and number < budget:
      t = time.perf_counter()
      values = optimizer.ask(number)
      asked += time.perf_counter() - t
      if values is None:
        break
      gains.append(getattr(optimizer, 'gain', None))
      heapq.heappush(running, (clock + rng.lognormal(0, 0.3), number, values))
      number += 1
    if not running:
      break
    clock, ended, values = heapq.heappop(running)
    truth = problem.measure(values)
    result = noisy(truth)
    optimizer.tell(ended, values, result)
    history.append((values, result, truth))
  # regret after each evaluation
  curve, chosen, picked, claims = [], None, {}, {}
  for i in range(len(history)):
    ok = [(r, t) for _, r, t in history[:i + 1] if r and all(x <= 0 for x in r[1])]
    if problem.losses > 1:
      curve.append(1 - hypervolume(np.array([t[0] for _, t in ok] or [worst]), worst) / best)
    elif not ok:
      curve.append(3.0)
    else:
      chosen = min(ok, key=lambda e: e[0][0][0])[1][0][0]
      curve.append(min(3.0, max(0.0, (chosen - best) / max(start[0][0] - best, 1e-9))))
      if problem.noise >= 0.1 and i + 1 in CHECKPOINTS:
        # `noisy: true`: the best to the model, not the best measured
        found = believed(problem.knobs, [Evaluation(v, r and r[0], r[1] if r else []) for v, r, _ in history[:i + 1]])
        expected, loss = min(((b[0][0], t[0][0]) for b, (_, _, t) in zip(found, history) if b and all(x <= 0 for x in b[1])), default=(0, chosen))
        lucky, lucky_loss = min((r[0][0], t[0][0]) for r, t in ok)
        # what people are told they win, and what they win
        claims[i + 1] = {k: v / spread[0] for k, v in (('measured', history[0][1][0][0] - lucky), ('measured_true', start[0][0] - lucky_loss), ('expected', found[0][0][0] - expected), ('expected_true', start[0][0] - loss))}
        picked[i + 1] = min(3.0, max(0.0, (loss - best) / max(start[0][0] - best, 1e-9)))
  curve += [curve[-1]] * (budget - len(curve))
  return {"problem": name, "method": method, "seed": seed, "parallel": parallel, "curve": curve, "ask_s": asked / max(1, number), "gains": gains, "believed": picked, "claims": claims,
          "gap": None if problem.losses > 1 else start[0][0] - best, "failed": sum(r is None for _, r, _ in history)}


def show(results: list[dict], checkpoints=CHECKPOINTS):
  if any(r.get('believed') for r in results):
    # the same searches, where the best is the model's
    results = [*results, *({**r, 'method': f"{r['method']}, believed", 'curve': [(r['believed'].get(i + 1) or r['believed'].get(str(i + 1), v)) for i, v in enumerate(r['curve'])]} for r in results if r.get('believed'))]
  methods = list(dict.fromkeys(r['method'] for r in results))
  for parallel in sorted({r['parallel'] for r in results}):
    rows = [r for r in results if r['parallel'] == parallel]
    budget = len(rows[0]['curve'])
    for at in [c for c in checkpoints if c <= budget]:
      print(f"\n## Regret after {at} evaluations, {parallel} at a time: median [quartiles]\n\n| problem | {' | '.join(methods)} |\n|---|{'---|' * len(methods)}")
      table = {}
      for name in dict.fromkeys(r['problem'] for r in rows):
        cells = []
        for method in methods:
          values = [r['curve'][at - 1] for r in rows if r['problem'] == name and r['method'] == method]
          table[name, method] = values
          cells.append(f"{np.median(values):.3f} [{np.percentile(values, 25):.2f}–{np.percentile(values, 75):.2f}]" if values else '')
        print(f"| {name} | {' | '.join(cells)} |")
      names = list(dict.fromkeys(r['problem'] for r in rows))
      print(f"| **mean of medians** | {' | '.join(f'{np.mean([np.median(table[n, m]) for n in names if table[n, m]]):.3f}' for m in methods)} |")
      print(f"| **mean of all** | {' | '.join(f'{np.mean([np.mean(table[n, m]) for n in names if table[n, m]]):.3f}' for m in methods)} |")
      reference_method = methods[0]
      wins = []
      for m in methods:
        pairs = [(a, b) for n in names for a, b in zip(table[n, reference_method], table[n, m])]
        wins.append('' if m == reference_method else f"{np.mean([(a < b - 1e-3) + 0.5 * (abs(a - b) <= 1e-3) for a, b in pairs]):.0%}")
      print(f"| {reference_method} is better in | {' | '.join(wins)} |")
    for m in dict.fromkeys(r['method'] for r in rows if r.get('claims') and 'believed' not in r['method']):
      at = list(next(r for r in rows if r.get('claims'))['claims'])[-1]
      said = [r['claims'][at] for r in rows if r['method'] == m and r.get('claims')]
      mean = {k: np.mean([c[k] for c in said]) for k in said[0]}
      print(f"\n{m}, noisy metrics, after {at}: the best measured says it wins {mean['measured']:.2f} and wins {mean['measured_true']:.2f}; the model says {mean['expected']:.2f} and wins {mean['expected_true']:.2f}")
    print('\nseconds per suggestion: ' + ', '.join(f"{m} {np.mean([r['ask_s'] for r in rows if r['method'] == m]):.2f}" for m in methods))


def main():
  parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  commands = parser.add_subparsers(dest='command', required=True)
  r = commands.add_parser('run')
  r.add_argument('--out', type=Path, required=True)
  r.add_argument('--methods', default='ours,optuna-gp,tpe,tpe-before,random')
  r.add_argument('--problems', default='', help='default: those to design the search')
  r.add_argument('--held-out', action='store_true')
  r.add_argument('--about', default='', choices=['', 'wide', 'noisy'], help='other problems: ranges much wider than the current values, or noisy metrics')
  r.add_argument('--seeds', type=int, default=8)
  r.add_argument('--budget', type=int, default=50)
  r.add_argument('--parallel', default='1')
  r.add_argument('--jobs', type=int, default=os.cpu_count())
  s = commands.add_parser('show')
  s.add_argument('results', type=Path, nargs='+')
  s.add_argument('--at', default='')
  args = parser.parse_args()
  if args.command == 'show':
    results = [x for path in args.results for x in json.loads(path.read_text())]
    return show(results, [int(a) for a in args.at.split(',')] if args.at else CHECKPOINTS)
  names = args.problems.split(',') if args.problems else [n for n, p in PROBLEMS.items() if p.held_out == args.held_out and p.about == args.about]
  jobs = [(n, m, seed, args.budget, q) for q in map(int, args.parallel.split(',')) for m in args.methods.split(',') for n in names for seed in range(args.seeds)]
  results = []
  with ProcessPoolExecutor(args.jobs) as pool:
    for i, result in enumerate(pool.map(run, *zip(*jobs))):
      results.append(result)
      if i % 20 == 0:
        print(f"{i + 1}/{len(jobs)}", file=sys.stderr, flush=True)
        args.out.write_text(json.dumps(results))
  args.out.write_text(json.dumps(results))
  show(results)


if __name__ == '__main__':
  main()
