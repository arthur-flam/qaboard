"""
What `qa optimize` tries next, from what it tried: Bayesian optimization with Gaussian processes, in numpy and scipy.

Each evaluation is a whole batch, minutes to hours: there are 15 to 100 of them, not thousands. So the search models the
score over the knobs and picks where an improvement is the most likely, which pays off after about ten evaluations.

- **First evaluations** (`recommended_startup`): the caller's baseline, then points that cover the ranges, every other one closer to
  the best so far.
- **Model**: a Gaussian process for the loss (each loss in Pareto mode), one for each limit, one for whether evaluations
  fail. Matérn 5/2 kernel, a length per knob: knobs that don't matter get long ones. Their priors grow with the number of
  knobs, so 20 of them still work. The noise is inferred. Bad losses are compressed (`Warp`): how bad a bad evaluation
  was says little of where the best is.
- **Next point**: the largest expected improvement (its hypervolume in Pareto mode) times the chance to be within the limits
  and not to fail. Evaluations still running count as if they gave what the model expects: others go elsewhere.

Everything works on a "column" per knob: its place in [0, 1], or the index of its category. Nothing here knows QA-Board, and
the same arguments give the same answer. Measured against other methods by tests/scripts/bench_tuning.py.
"""
from __future__ import annotations

import functools
import itertools
import math
from dataclasses import dataclass, field
from typing import Any, Sequence

import numpy as np

from .knobs import Knob


@dataclass
class Evaluation:
  knobs: dict[str, Any] | None    # None: the baseline, when we don't know the current values
  losses: list[float] | None      # None: it failed. Minimized, several in Pareto mode
  violations: list[float] = field(default_factory=list)   # one per limit, 0 or less is within


@dataclass
class Suggestion:
  knobs: dict[str, Any]
  why: str                              # 'explore' (the first ones cover the ranges) or 'model'
  expected_gain: float | None = None    # how much better than the best so far, on average, in the loss' unit


# Spaces with fewer combinations are searched whole
ENUMERATE = 4096
# Hyperparameters are fitted on that many evaluations at most, predictions use up to MAX_POINTS
FIT_POINTS, MAX_POINTS = 250, 800
SQRT5 = math.sqrt(5)
# Two points are the same when every number is within 0.3% of its range
SAME = 0.003
# The first evaluations around the best one: in a box of that size, compared with the ranges
NEAR = 0.4


# ---- columns: knobs as numbers

def _encode(knob: Knob, value: Any) -> float:
  if knob.kind != 'categorical':
    # a range narrowed since: outside of [0, 1], but not so far that it stretches the model
    return float(min(2.0, max(-1.0, knob.to_unit(value))))
  for i, category in enumerate(knob.categories):
    if category == value and isinstance(category, bool) == isinstance(value, bool):
      return float(i)
  return -1.0  # a choice removed since: unlike all the others


def _encode_all(knobs: Sequence[Knob], values: dict[str, Any]) -> np.ndarray | None:
  """The columns of an evaluation. A knob added since had its current value; None when we don't know it."""
  row = []
  for knob in knobs:
    value = values.get(knob.name, knob.value)
    if value is None and not (knob.kind == 'categorical' and None in knob.categories):
      return None
    try:
      row.append(_encode(knob, value))
    except (TypeError, ValueError):  # it was a choice, it's a number now
      return None
  return np.array(row)


def _decode(knobs: Sequence[Knob], row: np.ndarray) -> dict[str, Any]:
  return {k.name: k.categories[int(row[i])] if k.kind == 'categorical' else k.from_unit(row[i]) for i, k in enumerate(knobs)}


def _levels(knob: Knob) -> np.ndarray | None:
  """The columns' values a discrete knob can have"""
  if knob.kind == 'categorical':
    return np.arange(len(knob.categories), dtype=float)
  count = knob.count
  if count is None or count > 1000:
    return None
  step = knob.step or 1
  return np.array([knob.to_unit(min(knob.high, knob.low + i * step)) for i in range(count)])


def _snap(columns: np.ndarray, levels: list[np.ndarray | None]) -> np.ndarray:
  """Discrete knobs at a value they can have: the model never sees a kernel size of 3.4"""
  out = columns.copy()
  for i, values in enumerate(levels):
    if values is None:
      out[:, i] = np.clip(out[:, i], 0, 1)
    else:
      out[:, i] = values[np.abs(out[:, i:i + 1] - values).argmin(1)]
  return out


def _sobol(knobs: Sequence[Knob], n: int, seed: int) -> np.ndarray:
  """n points that cover the space, as columns (not snapped)"""
  from scipy.stats import qmc
  points = qmc.Sobol(len(knobs), rng=np.random.default_rng(seed)).random_base2(max(1, math.ceil(math.log2(max(n, 2)))))[:n]
  for i, knob in enumerate(knobs):
    if knob.kind == 'categorical':
      points[:, i] = np.minimum(np.floor(points[:, i] * len(knob.categories)), len(knob.categories) - 1)
  return points


# ---- the model

class Warp:
  """
  Losses as the model sees them: linear up to the median, where the best ones are, then logarithmic. Mean 0, deviation 1.
  """
  def __init__(self, y: np.ndarray):
    self.center = float(np.median(y))
    below = self.center - y[y <= self.center]
    self.scale = float(np.sqrt(np.mean(below**2))) * 1.5
    if not self.scale > 1e-12 * max(1.0, abs(self.center)):
      self.scale = float(np.std(y)) or max(1e-9, abs(self.center) * 1e-9)
    z = self._bend((y - self.center) / self.scale)
    self.mean, self.std = float(z.mean()), float(z.std()) or 1.0

  @staticmethod
  def _bend(z):
    return np.where(z > 0, np.log1p(np.maximum(z, 0)), z)

  def __call__(self, y):
    return (self._bend((np.asarray(y, float) - self.center) / self.scale) - self.mean) / self.std

  def inverse(self, z):
    z = np.asarray(z, float) * self.std + self.mean
    return self.center + self.scale * np.where(z > 0, np.expm1(np.minimum(np.maximum(z, 0), 50)), z)

  @property
  def unit(self) -> float:
    """What 1 is worth, in the loss' unit, where the best ones are"""
    return self.std * self.scale


class LimitWarp:
  """By how much a limit is broken: only its sign and order matter far from 0"""
  def __init__(self, v: np.ndarray):
    self.scale = float(np.median(np.abs(v))) or float(np.abs(v).max()) or 1.0
    z = np.arcsinh(v / self.scale)
    self.mean, self.std = float(z.mean()), float(z.std()) or 1.0

  def __call__(self, v):
    return (np.arcsinh(np.asarray(v, float) / self.scale) - self.mean) / self.std

  def inverse(self, z):
    return np.sinh(np.asarray(z, float) * self.std + self.mean) * self.scale


def _distances(a: np.ndarray, b: np.ndarray, categorical: np.ndarray) -> np.ndarray:
  """Squared distances along each column: (columns, len(a), len(b)). Two choices are the same, or not."""
  delta = a.T[:, :, None] - b.T[:, None, :]
  squared = delta * delta
  if categorical.any():
    squared[categorical] = (delta[categorical] != 0).astype(float)
  return squared


@functools.lru_cache(maxsize=16)
def _fitted(x_bytes: bytes, y_bytes: bytes, categorical: tuple[bool, ...]) -> tuple[float, ...]:
  """
  The hyperparameters that explain these results best: log of a length per column, of the signal's variance and of the noise's.
  It's what takes time, and we're asked for the same ones: explain() then suggest(), or several suggestions at once.
  """
  from scipy.linalg import get_lapack_funcs
  from scipy.optimize import minimize
  potrf, potri = get_lapack_funcs(('potrf', 'potri'), dtype=np.float64)
  d = len(categorical)
  y = np.frombuffer(y_bytes)
  n = len(y)
  x = np.frombuffer(x_bytes).reshape(n, d)
  flat = _distances(x, x, np.array(categorical)).reshape(d, -1)
  # Lengths: log-normal priors that grow like the distances between points do with the number of knobs
  # (Hvarfner et al., "Vanilla Bayesian optimization performs great in high dimensions", 2024)
  prior = np.concatenate([np.full(d, 0.5 * math.log(d)), [0.0, math.log(3e-3)]])
  prior_sd = np.concatenate([np.full(d, 1.0), [0.7, 1.7]])

  def loss(theta):
    inv2 = np.exp(-2 * theta[:d])
    signal, noise = math.exp(theta[d]), math.exp(theta[d + 1])
    s = SQRT5 * np.sqrt(inv2 @ flat).reshape(n, n)
    e = signal * np.exp(-s)
    k = e * (1 + s + s * s / 3)
    a = k.copy()
    a[np.diag_indices(n)] += noise + 1e-8
    chol, info = potrf(a, lower=1)
    if info:
      return 1e10, np.zeros(d + 2)
    inverse, _ = potri(chol, lower=1)
    inverse = np.tril(inverse) + np.tril(inverse, -1).T
    alpha = inverse @ y
    gap = (theta - prior) / prior_sd
    value = 0.5 * y @ alpha + np.log(np.diag(chol)).sum() + 0.5 * gap @ gap
    w = np.outer(alpha, alpha) - inverse
    gradient = np.empty(d + 2)
    gradient[:d] = -0.5 * inv2 * (flat @ (w * e * (1 + s) * (5 / 3)).ravel())
    gradient[d] = -0.5 * np.sum(w * k)
    gradient[d + 1] = -0.5 * noise * np.trace(w)
    return value, gradient + gap / prior_sd

  bounds = [(math.log(0.03), math.log(60))] * d + [(-4.0, 3.0), (math.log(1e-6), math.log(2.0))]
  shorter, noisy = prior.copy(), prior.copy()
  shorter[:d] -= 1.0
  noisy[d + 1] = math.log(0.1)
  fits = [minimize(loss, start, jac=True, method='L-BFGS-B', bounds=bounds, options={'maxiter': 60}) for start in (prior, shorter, noisy)]
  return tuple(float(v) for v in min(fits, key=lambda r: r.fun).x)


class GP:
  """A Gaussian process over the columns, with the hyperparameters that explain `y` best"""
  def __init__(self, x: np.ndarray, y: np.ndarray, categorical: np.ndarray, fit: np.ndarray | None = None):
    self.x, self.y, self.categorical = x, y, categorical
    rows = np.arange(len(y)) if fit is None else fit
    self.theta = np.array(_fitted(x[rows].tobytes(), y[rows].tobytes(), tuple(categorical.tolist())))
    self._factor()

  def _factor(self):
    from scipy.linalg import cho_factor, cho_solve
    d = self.x.shape[1]
    self.inv2, self.signal, self.noise = np.exp(-2 * self.theta[:d]), math.exp(self.theta[d]), math.exp(self.theta[d + 1])
    k, _ = self._kernel(self.x)
    for jitter in (1e-8, 1e-6, 1e-4, 1e-2):
      a = k.copy()
      a[np.diag_indices(len(a))] += self.noise + jitter
      try:
        factor = cho_factor(a, lower=True)
        break
      except np.linalg.LinAlgError:
        continue
    self.inverse = cho_solve(factor, np.eye(len(a)))
    self.alpha = self.inverse @ self.y

  def _kernel(self, x: np.ndarray):
    s = SQRT5 * np.sqrt(np.tensordot(self.inv2, _distances(x, self.x, self.categorical), 1))
    e = self.signal * np.exp(-s)
    return e * (1 + s + s * s / 3), e * (1 + s) * (5 / 3)

  def predict(self, x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Mean and deviation of the function (without the noise) at these points"""
    k, _ = self._kernel(x)
    variance = self.signal - np.einsum('ij,jk,ik->i', k, self.inverse, k, optimize=True)
    return k @ self.alpha, np.sqrt(np.maximum(variance, 1e-10))

  def gradients(self, x: np.ndarray) -> tuple[float, float, np.ndarray, np.ndarray]:
    """predict() at one point, and how it changes along each column (0 along choices)"""
    k, slope = self._kernel(x[None])
    k, slope = k[0], slope[0]
    dk = -(slope[:, None] * (x[None] - self.x)) * self.inv2
    dk[:, self.categorical] = 0
    solved = self.inverse @ k
    sd = math.sqrt(max(self.signal - k @ solved, 1e-10))
    return float(k @ self.alpha), sd, dk.T @ self.alpha, -(dk.T @ solved) / sd

  def believe(self, x: np.ndarray):
    """Adds points as if they gave what we expect: where evaluations are running, there is less to learn"""
    self.y = np.concatenate([self.y, self.predict(x)[0]])
    self.x = np.concatenate([self.x, x])
    self._factor()


# ---- what is worth trying

def _log_ei(mean: np.ndarray, sd: np.ndarray, best: float) -> np.ndarray:
  """log of the expected improvement, precise where it's tiny too (Ament et al., 2023)"""
  from scipy.special import erfcx, ndtr
  z = (best - mean) / sd
  out = np.empty_like(z)
  high = z > -1
  zh = z[high]
  out[high] = np.log(np.exp(-zh * zh / 2) / math.sqrt(2 * math.pi) + zh * ndtr(zh))
  zl = -z[~high]
  far = zl > 1e4
  tail = np.where(far, 1 / np.maximum(zl, 1)**2, 1 - zl * math.sqrt(math.pi / 2) * erfcx(np.minimum(zl, 1e4) / math.sqrt(2)))
  out[~high] = -zl * zl / 2 - 0.5 * math.log(2 * math.pi) + np.log(np.maximum(tail, 1e-300))
  return out + np.log(sd)


def _front(y: np.ndarray) -> np.ndarray:
  """The rows nothing beats on every loss"""
  keep = [i for i in range(len(y)) if not np.any(np.all(y <= y[i], axis=1) & np.any(y < y[i], axis=1))]
  return np.unique(y[keep], axis=0)


def _cells(front: np.ndarray, reference: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
  """Boxes that fill what the front doesn't dominate, below the reference: (lower, upper) corners"""
  m = len(reference)
  front = front[np.all(front < reference, axis=1)]
  if m == 1:
    top = front[:, 0].min() if len(front) else reference[0]
    return np.array([[-np.inf]]), np.array([[top]])
  # slabs along the last loss, in each the front of those below it
  lower, upper = [], []
  cuts = np.concatenate([[-np.inf], np.sort(front[:, -1]), [reference[-1]]])
  for low, high in itertools.pairwise(cuts):
    if high <= low:
      continue
    inner = front[front[:, -1] <= low][:, :-1]
    inner_low, inner_high = _cells(_front(inner) if len(inner) else inner, reference[:-1])
    lower.append(np.column_stack([inner_low, np.full(len(inner_low), low)]))
    upper.append(np.column_stack([inner_high, np.full(len(inner_high), high)]))
  return np.concatenate(lower), np.concatenate(upper)


def _log_ehvi(mean: np.ndarray, sd: np.ndarray, cells: tuple[np.ndarray, np.ndarray]) -> np.ndarray:
  """log of the expected growth of the dominated volume, for independent losses"""
  from scipy.special import ndtr
  lower, upper = cells
  product = np.ones((len(mean), len(lower)))
  def below(limit, m, s):  # E[max(0, limit - Y)]
    z = (limit - m) / s
    return s * (np.exp(-np.minimum(z * z, 1400) / 2) / math.sqrt(2 * math.pi) + z * ndtr(z))
  for j in range(mean.shape[1]):
    m, s = mean[:, j:j + 1], sd[:, j:j + 1]
    low = np.where(np.isfinite(lower[:, j]), lower[:, j], 0.0)
    product *= np.maximum(0, below(upper[:, j], m, s) - np.where(np.isfinite(lower[:, j]), below(low, m, s), 0.0))
  # where it's 0 to the computer, closer to the front is still better
  return np.log(product.sum(1) + 1e-40 * np.exp(-np.minimum(np.abs(mean).sum(1), 100)))


@dataclass
class _Data:
  """Evaluations as columns, those the model can use"""
  x: np.ndarray               # (evaluations, knobs)
  losses: np.ndarray          # (evaluations, losses), NaN when it failed
  violations: np.ndarray      # (evaluations, limits), NaN when it failed
  elsewhere: np.ndarray       # losses of evaluations within the limits that the model can't place

  @property
  def ok(self):
    return np.isfinite(self.losses).all(1)

  @property
  def feasible(self):
    return self.ok & (self.violations <= 0).all(1)


def _read(knobs: Sequence[Knob], done: Sequence[Evaluation]) -> _Data:
  n_losses = max((len(e.losses) for e in done if e.losses), default=1)
  n_limits = max((len(e.violations) for e in done if e.losses), default=0)
  xs, losses, violations, elsewhere = [], [], [], []
  for e in done:
    values = np.array(e.losses, float) if e.losses else np.full(n_losses, np.nan)
    limits = np.array(e.violations, float) if e.losses and len(e.violations) == n_limits else np.full(n_limits, np.nan)
    if len(values) != n_losses or not np.isfinite(values).all():
      values = np.full(n_losses, np.nan)
    limits = np.where(np.isfinite(limits), limits, 1e9 if np.isfinite(values).all() else np.nan)
    row = _encode_all(knobs, e.knobs) if e.knobs is not None else None
    if row is None:
      if np.isfinite(values).all() and (limits <= 0).all():
        elsewhere.append(values)
      continue
    xs.append(row)
    losses.append(values)
    violations.append(limits)
  d = len(knobs)
  n = len(xs)
  return _Data(np.array(xs).reshape(n, d), np.array(losses).reshape(n, n_losses), np.array(violations).reshape(n, n_limits),
               np.array(elsewhere).reshape(len(elsewhere), n_losses))


def _chosen(data: _Data, size: int) -> np.ndarray:
  """The evaluations to keep when there are too many: the best ones, the latest, and others at random"""
  n = len(data.x)
  if n <= size:
    return np.arange(n)
  order = np.argsort(np.where(data.ok, np.nan_to_num(data.losses, nan=np.inf).sum(1), np.inf), kind='stable')
  kept = dict.fromkeys([*order[:size // 3], *range(n - size // 3, n)])
  others = [i for i in np.random.default_rng(n).permutation(n) if i not in kept]
  return np.array(sorted([*kept, *others[:size - len(kept)]]))


class _Model:
  """The Gaussian processes of a search, and how good a point looks to them"""
  def __init__(self, knobs: Sequence[Knob], data: _Data, pending: np.ndarray):
    categorical = np.array([k.kind == 'categorical' for k in knobs])
    rows = _chosen(data, MAX_POINTS)
    data = _Data(data.x[rows], data.losses[rows], data.violations[rows], data.elsewhere)
    ok, feasible = data.ok, data.feasible
    subset = _chosen(data, FIT_POINTS)
    fit = lambda mask: None if len(data.x) <= FIT_POINTS else np.flatnonzero(np.isin(np.flatnonzero(mask), subset))
    self.warps = [Warp(y) for y in data.losses[ok].T]
    self.objectives = [GP(data.x[ok], warp(y), categorical, fit(ok)) for warp, y in zip(self.warps, data.losses[ok].T)]
    self.models = [*self.objectives]
    self.thresholds: list[float] = []
    for v in data.violations[ok].T:
      if len(set(v)) > 1:  # the same everywhere: it says nothing of where to go
        limit = LimitWarp(v)
        self.models.append(GP(data.x[ok], limit(v), categorical, fit(ok)))
        self.thresholds.append(float(limit(0)))
    self.can_fail = not ok.all()
    if self.can_fail:
      failed = (~ok).astype(float)
      mean, std = failed.mean(), failed.std()
      self.models.append(GP(data.x, (failed - mean) / std, categorical, fit(np.ones_like(ok))))
      # (unsure is too risky: next to failures, half of the evaluations would fail too)
      self.thresholds.append((0.25 - mean) / std)

    # The best so far: what the model thinks of it, not a lucky measure
    self.any_feasible = bool(feasible.any() or len(data.elsewhere))
    m = len(self.objectives)
    known = np.column_stack([gp.predict(data.x[feasible])[0] for gp in self.objectives]) if feasible.any() else np.empty((0, m))
    elsewhere = np.column_stack([warp(y) for warp, y in zip(self.warps, data.elsewhere.T)]) if len(data.elsewhere) else np.empty((0, m))
    self.incumbents = np.concatenate([known, elsewhere])
    # where to look around: the best points, those that break limits the least when none is within them
    if feasible.any():
      score = known.sum(1) if m == 1 else np.where([any((row == f).all() for f in _front(known)) for row in known], 0, 1)
      self.around = data.x[feasible][np.argsort(score, kind='stable')[:1 if m == 1 else 10]]
    else:
      self.around = data.x[ok][np.argsort(np.maximum(data.violations[ok], 0).sum(1), kind='stable')[:1]]
    if len(pending):
      for gp in self.models:
        gp.believe(pending)
      if m > 1 and self.any_feasible:
        self.incumbents = np.concatenate([self.incumbents, np.column_stack([gp.predict(pending)[0] for gp in self.objectives])])
    if self.any_feasible and m > 1:
      front = _front(self.incumbents)
      # a bit beyond the worst of the front, for its ends to be worth extending
      self.cells = _cells(front, front.max(0) + np.maximum(0.1 * np.ptp(front, axis=0), 0.1))

  def moments(self, x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    predictions = [gp.predict(x) for gp in self.models]
    return np.column_stack([p[0] for p in predictions]), np.column_stack([p[1] for p in predictions])

  def score(self, mean: np.ndarray, sd: np.ndarray) -> np.ndarray:
    """log of the expected gain times the chances to be within the limits, for these predictions"""
    from scipy.special import log_ndtr
    m = len(self.objectives)
    out = np.zeros(len(mean))
    if self.any_feasible:
      out += _log_ei(mean[:, 0], sd[:, 0], float(self.incumbents.min())) if m == 1 else _log_ehvi(mean[:, :m], sd[:, :m], self.cells)
    for j, threshold in enumerate(self.thresholds):
      out += log_ndtr((threshold - mean[:, m + j]) / sd[:, m + j])
    if self.can_fail:
      # not where we're about sure it fails, even when there's nothing left to win elsewhere
      out += 50 * np.minimum(0, (threshold - mean[:, -1]) / sd[:, -1] + 1)
    return out

  def at(self, x: np.ndarray) -> np.ndarray:
    return self.score(*self.moments(x))

  def minus_score(self, x: np.ndarray) -> tuple[float, np.ndarray]:
    """-score at one point, and its gradient"""
    parts = [gp.gradients(x) for gp in self.models]
    mean, sd = np.array([p[0] for p in parts]), np.array([p[1] for p in parts])
    # by how much the score changes with each prediction: differences, they're cheap and the formulas are many
    n, eps = len(parts), 1e-6
    steps = np.concatenate([np.eye(n) * eps, np.zeros((n, n)), -np.eye(n) * eps, np.zeros((n, n))])
    steps_sd = np.concatenate([np.zeros((n, n)), np.eye(n), np.zeros((n, n)), -np.eye(n)]) * eps * sd
    scores = self.score(mean + steps, sd + steps_sd)
    by_mean, by_sd = (scores[:n] - scores[2 * n:3 * n]) / (2 * eps), (scores[n:2 * n] - scores[3 * n:]) / (2 * eps * sd)
    gradient = sum(a * p[2] + b * p[3] for a, b, p in zip(by_mean, by_sd, parts))
    return -float(self.score(mean[None], sd[None])[0]), -np.asarray(gradient)


def _key(values: dict[str, Any]) -> tuple:
  # (True == 1 for Python)
  return tuple((name, type(v).__name__ if isinstance(v, (bool, str)) or v is None else 'number', v) for name, v in sorted(values.items()))


def _maximize(model: _Model, knobs: Sequence[Knob], levels: list, taken: set, tried: np.ndarray, rng: np.random.Generator) -> np.ndarray | None:
  """The point with the best score, as columns, that isn't one of those `tried` (nor next to one: an evaluation would say nothing)"""
  from scipy.optimize import minimize
  d = len(knobs)
  free = lambda row: _key(_decode(knobs, row)) not in taken and not (np.abs(tried - row).max(1) < SAME).any()
  combinations = math.prod(len(v) if v is not None else ENUMERATE + 1 for v in levels)
  if combinations <= ENUMERATE:
    everything = np.array(list(itertools.product(*levels)))
    for i in np.argsort(-model.at(everything), kind='stable'):
      if free(everything[i]):
        return everything[i]
    return None

  # Everywhere, and around the best points, moving some of the knobs: with many, all at once is always far
  candidates = [_sobol(knobs, 512, int(rng.integers(2**31)))]
  for center in model.around:
    for spread in (0.25, 0.08, 0.02):
      n = max(16, 192 // len(model.around))
      moved = rng.random((n, d)) < min(1.0, max(0.25, 4 / d))
      moved[np.arange(n), rng.integers(d, size=n)] = True
      near = center + rng.normal(size=(n, d)) * spread
      for i, knob in enumerate(knobs):
        if knob.kind == 'categorical':
          near[:, i] = rng.integers(len(knob.categories), size=n)
      candidates.append(np.where(moved, near, center))
  x = _snap(np.concatenate(candidates), levels)
  scores = model.at(x)

  # Climb from a few of the best ones: the numbers by their gradient, the others one by one
  starts: list[int] = []
  for i in np.argsort(-scores, kind='stable'):
    if all(np.abs(x[i] - x[j]).max() > 0.05 for j in starts):
      starts.append(int(i))
    if len(starts) >= 5:
      break
  continuous = np.array([v is None for v in levels])
  climbed = []
  for i in starts:
    row, value = x[i].copy(), scores[i]
    for _ in range(3):
      before = value
      if continuous.any():
        def f(part, row=row):
          full = row.copy()
          full[continuous] = part
          v, g = model.minus_score(full)
          return v, g[continuous]
        result = minimize(f, row[continuous], jac=True, method='L-BFGS-B', bounds=[(0, 1)] * int(continuous.sum()), options={'maxiter': 40})
        if -result.fun > value:
          row[continuous], value = np.clip(result.x, 0, 1), -result.fun
      for j in rng.permutation(np.flatnonzero(~continuous)):
        options = levels[j] if len(levels[j]) <= 24 else levels[j][np.unique(np.r_[
          np.linspace(0, len(levels[j]) - 1, 12).astype(int), np.clip(np.abs(levels[j] - row[j]).argmin() + np.arange(-6, 7), 0, len(levels[j]) - 1)])]
        tries = np.repeat(row[None], len(options), 0)
        tries[:, j] = options
        found = model.at(tries)
        if found.max() > value + 1e-9:
          row, value = tries[int(np.argmax(found))], float(found.max())
      if value - before < 1e-3:
        break
    climbed.append((value, row))
  for _, row in sorted(climbed, key=lambda c: -c[0]):
    if free(row):
      return row
  for i in np.argsort(-scores, kind='stable'):
    if free(x[i]):
      return x[i]
  return None


# ---- what qa optimize calls

def _one_thread(f):
  """Small matrices: BLAS' threads cost more than they win, 10 times more when the machine is busy. (A variable would reach the batches.)"""
  @functools.wraps(f)
  def wrapped(*args, **kwargs):
    from threadpoolctl import threadpool_limits
    import scipy.linalg  # noqa: F401  (limits only apply to the libraries that are loaded)
    with threadpool_limits(1, user_api='blas'):
      return f(*args, **kwargs)
  return wrapped


def recommended_startup(knobs: Sequence[Knob]) -> int:
  """How many evaluations cover the ranges before the model picks, the baseline included"""
  return min(12, max(4, 3 + len(knobs)))


def recommended_evaluations(knobs: Sequence[Knob], noisy: bool = False) -> int:
  """How many evaluations to plan, the baseline included. Not more than there are combinations, unless trying them again says more"""
  n = len(knobs)
  choices = sum(max(0, len(k.categories) - 3) for k in knobs if k.kind == 'categorical')
  budget = min(100, 15 + 5 * n + 2 * choices)
  counts = [k.count for k in knobs]
  if all(c is not None for c in counts) and not noisy:
    budget = min(budget, math.prod(c for c in counts if c is not None))
  return max(1, budget)


def _taken(knobs: Sequence[Knob], done: Sequence[Evaluation], pending: Sequence[dict[str, Any]]) -> set[tuple]:
  return {_key({k.name: values.get(k.name, k.value) for k in knobs}) for values in [*(e.knobs for e in done if e.knobs is not None), *pending]}


def explore(knobs: Sequence[Knob], done: Sequence[Evaluation], pending: Sequence[dict[str, Any]], seed: int, around: bool = True) -> Suggestion | None:
  """
  A point that covers the ranges, every other one around the best so far unless `around` is False. None when every combination was tried
  """
  levels, data, taken = [_levels(k) for k in knobs], _read(knobs, done), _taken(knobs, done, pending)
  number = len(done) + len(pending)
  rng = np.random.default_rng([abs(seed), number])
  # the same sequence whatever happened before: resuming goes on with it
  points = _sobol(knobs, 256, abs(seed))[number % 128:]
  # (not when all the evaluations explore, `sampler: random`)
  if number % 2 and around and data.ok.any():
    # every other one around the best so far, often the current values: people didn't choose them at random
    score = np.where(data.ok, np.nan_to_num(data.losses).sum(1), np.inf)
    center = data.x[np.argmin(np.where(data.feasible, score, np.inf) if data.feasible.any() else score)]
    for i, knob in enumerate(knobs):
      if knob.kind == 'categorical':
        points[:, i] = np.where((rng.random(len(points)) < 0.5) & (center[i] >= 0), center[i], points[:, i])
      else:
        points[:, i] = np.clip(center[i], 0, 1) * (1 - NEAR) + points[:, i] * NEAR
  for row in _snap(points, levels):
    values = _decode(knobs, row)
    if _key(values) not in taken:
      return Suggestion(values, 'explore')
  finite = [v for v in levels if v is not None]
  if len(finite) == len(levels) and math.prod(len(v) for v in finite) <= 10 * ENUMERATE:
    left = [row for row in itertools.product(*finite) if _key(_decode(knobs, np.array(row))) not in taken]
    return Suggestion(_decode(knobs, np.array(left[rng.integers(len(left))])), 'explore') if left else None
  for row in _snap(_sobol(knobs, 4096, int(rng.integers(2**31))), levels):
    values = _decode(knobs, row)
    if _key(values) not in taken:
      return Suggestion(values, 'explore')
  return None


@_one_thread
def suggest(knobs: Sequence[Knob], done: Sequence[Evaluation], pending: Sequence[dict[str, Any]] = (), seed: int = 101,
            n_startup: int | None = None, noisy: bool = False) -> Suggestion | None:
  """
  What to evaluate next, given the evaluations that ended and those still running. None when every combination was tried.
  The baseline isn't suggested: it is the caller's first evaluation. `noisy`: the same values measured twice don't give the same. With
  continuous knobs, values next to each other average that out. Without any, it may suggest values that were tried.
  """
  if not knobs:
    return None
  levels = [_levels(k) for k in knobs]
  data = _read(knobs, done)
  running = [row for row in (_encode_all(knobs, p) for p in pending) if row is not None]
  number = len(done) + len(pending)
  rng = np.random.default_rng([abs(seed), number])
  taken = _taken(knobs, done, pending)
  if n_startup is None:
    n_startup = recommended_startup(knobs)

  # The model needs two results to compare. Failures don't count as exploration: they said where not to go, not where to
  if (number < n_startup or data.ok.sum() < 2) and (suggestion := explore(knobs, done, pending, seed)):
    return suggestion
  if data.ok.sum() < 2:
    return None
  pending_rows = np.array(running).reshape(len(running), len(knobs))
  model = _Model(knobs, data, pending_rows)
  repeats = noisy and all(v is not None for v in levels)
  row = _maximize(model, knobs, levels, set() if repeats else taken, pending_rows if repeats else np.concatenate([data.x, pending_rows]), rng)
  if row is None:
    return explore(knobs, done, pending, seed)
  gain = None
  if len(model.objectives) == 1 and model.any_feasible:
    gain = float(np.exp(min(50.0, model.at(row[None])[0])) * model.warps[0].unit)
  return Suggestion(_decode(knobs, row), 'model', gain)


@_one_thread
def believed(knobs: Sequence[Knob], done: Sequence[Evaluation]) -> list[tuple[list[float], list[float]] | None]:
  """
  When metrics are noisy: (losses, violations) of each evaluation without its luck, as the model sees them from all the others. None for those
  that failed or that it can't place. With too few of them to tell luck from the rest, what was measured.
  """
  found: list[tuple[list[float], list[float]] | None] = [None] * len(done)
  placed = [i for i, e in enumerate(done) if e.losses and e.knobs is not None and _encode_all(knobs, e.knobs) is not None]
  for i in placed:
    found[i] = [*(done[i].losses or [])], [*done[i].violations]
  if len(placed) < 4:
    return found
  data = _read(knobs, [done[i] for i in placed])
  categorical = np.array([k.kind == 'categorical' for k in knobs])
  fit = None if len(placed) <= FIT_POINTS else np.arange(len(placed))[-FIT_POINTS:]
  expected = lambda warp, y: warp.inverse(GP(data.x, warp(y), categorical, fit).predict(data.x)[0]) if len(set(y)) > 1 else y
  losses = [expected(Warp(y), y) for y in data.losses.T]
  violations = [expected(LimitWarp(v), v) for v in data.violations.T]
  for row, i in enumerate(placed):
    found[i] = [float(y[row]) for y in losses], [float(v[row]) for v in violations]
  return found


@_one_thread
def confirmation(knobs: Sequence[Knob], done: Sequence[Evaluation], pending: Sequence[dict[str, Any]] = ()) -> dict[str, Any] | None:
  """
  When metrics are noisy: the values to run again before we say they're the best. Among those within the limits, the ones that may be the
  best once we know more: a good mean, or a good one we aren't sure of. None when nothing worked.
  """
  data = _read(knobs, done)
  if not data.feasible.any():
    return None
  model = _Model(knobs, data, np.array([row for row in (_encode_all(knobs, p) for p in pending) if row is not None]).reshape(-1, len(knobs)))
  tried = np.unique(data.x[data.feasible], axis=0)
  mean, sd = model.moments(tried)
  m = len(model.objectives)
  hopeful = mean[:, :m].sum(1) - sd[:, :m].sum(1)
  row = tried[int(np.argmin(hopeful))]
  return next(dict(e.knobs or {}) for e in done if e.knobs is not None and (encoded := _encode_all(knobs, e.knobs)) is not None and np.allclose(encoded, row))


def expected_gain(knobs: Sequence[Knob], done: Sequence[Evaluation]) -> float | None:
  """What the next evaluation may win, whoever picks it. 0 when every combination was tried"""
  following = suggest(knobs, done, [], n_startup=0)
  return following.expected_gain if following else 0.0


@_one_thread
def explain(knobs: Sequence[Knob], done: Sequence[Evaluation]) -> dict[str, Any] | None:
  """
  What the model learned: `importances`, how much of the score's changes each parameter explains, interactions
  included, summing to 1; `effects`, the loss along each parameter with the others at their best, with what we don't know
  (2 deviations); `expected_gain`, what the next evaluation may win. None with too few evaluations to say.
  """
  data = _read(knobs, done)
  if data.ok.sum() < max(6, min(12, 2 + len(knobs))):
    return None
  levels = [_levels(k) for k in knobs]
  model = _Model(knobs, data, np.empty((0, len(knobs))))
  groups: dict[str, list[int]] = {}
  for i, k in enumerate(knobs):
    groups.setdefault(k.parameter or k.name, []).append(i)

  # Sobol' total indices of the model: change one parameter, keep the others
  a, b = _snap(_sobol(knobs, 512, 1), levels), _snap(_sobol(knobs, 512, 2), levels)
  totals = dict.fromkeys(groups, 0.0)
  for gp in model.objectives:
    at_a = gp.predict(a)[0]
    variance = float(at_a.var())
    if variance < 1e-9:
      continue
    for name, columns in groups.items():
      mixed = a.copy()
      mixed[:, columns] = b[:, columns]
      totals[name] += float(np.mean((gp.predict(mixed)[0] - at_a)**2) / 2 / variance)
  total = sum(totals.values())
  importances = {name: round(value / total, 4) for name, value in totals.items()} if total > 0 else {}

  effects: dict[str, Any] = {}
  if len(model.objectives) == 1 and len(model.around):
    gp, warp, best = model.objectives[0], model.warps[0], model.around[0]
    for name, columns in groups.items():
      if len(columns) != 1 or name != knobs[columns[0]].name:
        continue
      i = columns[0]
      steps = levels[i]
      grid = np.linspace(0, 1, 33) if steps is None else steps
      if len(grid) > 33:
        grid = grid[np.unique(np.linspace(0, len(grid) - 1, 33).astype(int))]
      line = np.repeat(best[None], len(grid), 0)
      line[:, i] = grid
      mean, sd = gp.predict(line)
      effects[name] = {
        "x": [_decode(knobs, row)[knobs[i].name] for row in line],
        **{key: [float(v) for v in warp.inverse(z)] for key, z in (("mean", mean), ("low", mean - 2 * sd), ("high", mean + 2 * sd))},
      }
  return {"importances": importances, "effects": effects, "expected_gain": expected_gain(knobs, done)}
