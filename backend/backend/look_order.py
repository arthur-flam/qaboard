"""
Vectors in an order where neighbours look alike: what sorts a grid "by look" (api/inputs.py, `sort=look`). It only
knows vectors: of inputs today, it could be of runs' outputs. Numpy and scipy. Design, and what it was compared with
(UMAP, grids by linear assignment...): docs/design/smart-search.md, "By look".

It's t-SNE in one dimension: each vector is attracted by its NEIGHBOURS most similar ones, all repel each other, and
their positions on the line are the order. A list, not a map in 2D: a list wraps in any number of columns, scrolls, and
stays right when filters hide some. The repulsion of all pairs is a convolution, computed on a grid by FFT (Linderman
et al., "FIt-SNE", Nature Methods 2019): nothing is sampled, the same vectors always give the same order.

5,000 vectors take ~2.5 s, 30,000 ~40 s (measured on a busy machine): callers keep the result.
"""
from typing import Tuple

import numpy as np
from scipy import fft, sparse


NEIGHBOURS = 15
# (attraction ×, iterations, momentum), t-SNE's usual ones: the groups form, then find their places
PHASES = ((12.0, 250, 0.5), (1.0, 500, 0.8))
# the grid's step: the repulsion's width is 1
CELL = 0.25
# rows of the similarity matrix computed at once
BLOCK = 1024


def nearest(queries: np.ndarray, vectors: np.ndarray, k: int, others: bool = False) -> np.ndarray:
  """The rows of the k vectors most similar to each query (dot product), in no order. `others`: queries are the vectors, not their own neighbours"""
  rows = np.empty((len(queries), k), dtype=np.int64)
  for start in range(0, len(queries), BLOCK):
    scores = queries[start:start + BLOCK] @ vectors.T
    if others:
      at = np.arange(len(scores))
      scores[at, at + start] = -np.inf
    rows[start:start + BLOCK] = np.argpartition(-scores, k - 1, axis=1)[:, :k]
  return rows


def attractions(vectors: np.ndarray) -> sparse.csr_matrix:
  """Who attracts whom, equally, both ways: the matrix sums to 1"""
  n = len(vectors)
  k = min(NEIGHBOURS, n - 1)
  neighbours = nearest(vectors, vectors, k, others=True)
  matrix = sparse.csr_matrix((np.ones(n * k), neighbours.ravel(), np.arange(0, n * k + 1, k)), shape=(n, n))
  matrix = (matrix + matrix.T).tocsr()
  return matrix / matrix.sum()


def first_component(vectors: np.ndarray) -> np.ndarray:
  """Where the line starts from: the vectors' first principal component, always in the same direction"""
  centered = vectors - vectors.mean(axis=0)
  _, axes = np.linalg.eigh((centered.T @ centered).astype(np.float64))
  axis = axes[:, -1]
  return (centered @ (axis if axis[np.abs(axis).argmax()] > 0 else -axis)).astype(np.float64)


def repulsion(points: np.ndarray) -> Tuple[np.ndarray, float]:
  """Σⱼ (yᵢ - yⱼ) / (1 + d²)², and Σᵢⱼ 1 / (1 + d²): the points on a grid, convolved with both kernels"""
  low = points.min()
  cells = int((points.max() - low) / CELL) + 6
  size = fft.next_fast_len(2 * cells, real=True)
  apart = np.arange(size)
  apart = np.where(apart < size - cells, apart, apart - size) * CELL
  near = 1 / (1 + apart ** 2)
  # each point is shared between the 3 nodes around it, with quadratic weights
  at = (points - low) / CELL + 1.5
  node = np.floor(at + 0.5).astype(np.int64)
  off = at - node
  shares = np.stack([0.5 * (0.5 - off) ** 2, 0.75 - off ** 2, 0.5 * (0.5 + off) ** 2], axis=1)
  nodes = node[:, None] + np.arange(-1, 2)
  density = fft.rfft(np.bincount(nodes.ravel(), shares.ravel(), minlength=cells), size)

  def convolved(kernel):
    return (shares * fft.irfft(density * fft.rfft(kernel), size)[nodes]).sum(axis=1)
  # without what each point gives itself, 1
  return convolved(apart * near ** 2), max(float(convolved(near).sum()) - len(points), 1e-12)


def order_of(vectors: np.ndarray) -> np.ndarray:
  """The rows of `vectors` (float32, of norm 1) in the order where neighbours are the most alike"""
  n = len(vectors)
  if n < 3:
    return np.arange(n)
  attraction = attractions(vectors)
  i, j = np.repeat(np.arange(n), np.diff(attraction.indptr)), attraction.indices
  points = first_component(vectors)
  # equal vectors start apart (by little): nothing would separate them
  points = points / max(points.std(), 1e-12) * 1e-2 + np.arange(n) / n * 1e-6
  velocity, gains = np.zeros(n), np.ones(n)
  for exaggeration, steps, momentum in PHASES:
    rate = max(n / exaggeration, 50.0)
    for _ in range(steps):
      apart = points[i] - points[j]
      pull = np.bincount(i, attraction.data * apart / (1 + apart ** 2), minlength=n)
      push, total = repulsion(points)
      gradient = 4 * (exaggeration * pull - push / total)
      gains = np.maximum(np.where(np.sign(gradient) != np.sign(velocity), gains + 0.2, gains * 0.8), 0.01)
      velocity = np.clip(momentum * velocity - rate * gains * gradient, -5, 5)
      points = points + velocity
      points -= points.mean()
  return np.argsort(points, kind='stable')


def insert(order: np.ndarray, known: np.ndarray, new: np.ndarray) -> np.ndarray:
  """
  The order with `new` vectors too, each right after the one it's most similar to, without moving the others: rows of
  `known` then `new`. For a few: past a fifth of them, compute the order again.
  """
  if not len(new):
    return order
  closest = nearest(new, known, 1)[:, 0]
  rank = np.empty(len(order), dtype=np.float64)
  rank[order] = np.arange(len(order))
  ranks = np.concatenate([rank, rank[closest] + 0.5])
  return np.argsort(ranks, kind='stable')
