"""
The Inputs page's "By look" sort (GET /inputs?sort=look): a project's inputs in an order where neighbours look alike
(look_order.py), from the embeddings smart search keeps (embeddings.py). Design: docs/design/smart-search.md, "By look".

- One order per project (with its subprojects) and model, of every indexed input: the filters only leave inputs out of
  it, so that what's left stays in the order people know.
- It's kept in Redis, KEPT_S after its last use at least: computed again (~2 s for 5,000 inputs) when Redis lost it, when
  more than MAX_ADDED of the inputs came since, or when most of its inputs are gone. Meanwhile new inputs go next to
  the one they look the most like, and nothing else moves.
- Up to COMPUTED_AT_ONCE inputs, the first request waits for it. Above, it's computed in the background (background.py)
  and `order` is None: the web app shows the latest used first, and asks again.
"""
import hashlib
import logging
import threading
import time
from typing import Optional, Sequence

import numpy as np

from . import background, cache_values, embeddings, look_order
from .hybrid_cache import redis_available, redis_client, redis_failed


logger = logging.getLogger(__name__)

COMPUTED_AT_ONCE = 5_000
# ~20 s of one core for 30,000, growing like n²: past this, the sort isn't offered an order
MAX_INPUTS = 60_000
MAX_ADDED = 0.2
KEPT_S = 30 * 24 * 3600
# changes of look_order.py that change its orders: computes them again
VERSION = 1


class TooMany(Exception):
  """More than MAX_INPUTS inputs to order"""


# this process's copy: key => (read at, ids in order, how many were ordered together). Read again after LOCAL_S
LOCAL_S = 60.0
_local: dict = {}
_lock = threading.Lock()


def key_of(model: str, projects: Sequence[str]) -> str:
  digest = hashlib.sha256('\0'.join([model, *projects]).encode()).hexdigest()
  return f"qaboard:inputs:by-look:{VERSION}:{digest}"


def kept(key: str) -> Optional[tuple]:
  """(the input ids in order, how many were ordered together), None when there's no order"""
  at, value = _local.get(key, (0.0, None))
  if value is not None and time.monotonic() - at < LOCAL_S:
    return value
  if redis_available():
    try:
      found, saved = cache_values.loads(key, redis_client.get(key))
      if found:
        value = saved
    except Exception:
      redis_failed()
  if value is not None:
    _local[key] = (time.monotonic(), value)
  return value


def keep(key: str, ids: np.ndarray, ordered: int) -> tuple:
  value = (ids, ordered)
  while len(_local) > 16:
    _local.pop(next(iter(_local)), None)
  _local[key] = (time.monotonic(), value)
  if redis_available():
    try:
      redis_client.set(key, cache_values.dumps(key, value), ex=KEPT_S)
    except Exception:
      redis_failed()
  return value


def compute(key: str, index: embeddings.Index, ids: np.ndarray) -> np.ndarray:
  started = time.monotonic()
  ordered = ids[look_order.order_of(index.vectors(ids))]
  keep(key, ordered, len(ordered))
  logger.info("ordered %d inputs by look in %.1f s", len(ids), time.monotonic() - started, extra={"inputs": len(ids)})
  return ordered


def order(model: str, projects: Sequence[str], input_ids: Sequence[int]) -> Optional[np.ndarray]:
  """
  The indexed ones of `input_ids` (every input of the projects) in order, None while it's computed. Raises TooMany.
  """
  index = embeddings.index_of(model)
  # sorted: the order only depends on the inputs, not on how they were listed
  ids = np.unique(np.asarray(input_ids, dtype=np.int64))
  ids = ids[index.rows_of(ids) >= 0]
  key = key_of(model, projects)
  found = kept(key)
  if found is not None:
    known, ordered = found
    present = known[np.isin(known, ids)]
    new = np.setdiff1d(ids, known)
    if not len(new) and len(present) >= 0.5 * ordered:
      return present
    if len(present) and len(present) + len(new) <= (1 + MAX_ADDED) * ordered and len(present) >= 0.5 * ordered:
      rows = look_order.insert(np.arange(len(present)), index.vectors(present), index.vectors(new))
      return keep(key, np.concatenate([present, new])[rows], ordered)[0]
  if len(ids) > MAX_INPUTS:
    raise TooMany(f"More than {MAX_INPUTS:,} inputs to sort by look")
  if len(ids) <= COMPUTED_AT_ONCE:
    with _lock:
      # another request of this process may have computed it while we waited
      again = kept(key)
      if again is not None and again is not found:
        return again[0][np.isin(again[0], ids)]
      return compute(key, index, ids)
  background.submit(('by-look', key), lambda: compute(key, index, ids))
  # inline in tests: it's there
  done = kept(key)
  return done[0] if done is not None and done is not found else None
