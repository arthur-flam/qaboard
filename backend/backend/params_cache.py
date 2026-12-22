"""
The answers `qa batch --params` gives for a commit's batches: what the project's `params(context)` describes.

Asking runs the project's own code, which on a real project spends minutes in its builds for an answer that can't
change, and the tuning form asks again for each batch people pick, in each worker of the server, after each restart.
So answers are kept on disk, keyed by everything they depend on: the commit, the batches, the batch files' contents,
the structural values given to the hook, the entrypoint that defines it, the project's qaboard.yaml, the collections
the batches resolve to and the commit's artifacts (api/tuning.py get_params), and the version of that answer's
contract. Changing any of them is another question: nothing has to be invalidated here.

It lives on the server's own disk, next to its other caches, never in the storage that runs write to: that one is
served by the proxy and counts in storage quotas (backend/storage.py), this one is the server's business only.

Nothing here may fail a request: an unreadable entry, a full disk or a read-only folder is a miss.
"""
import contextlib
import errno
import gzip
import hashlib
import io
import json
import logging
import os
import re
import stat
import threading
import time
import uuid
from pathlib import Path
from typing import NamedTuple, Optional, Tuple

try:
  import fcntl
except ImportError: # not on Linux
  fcntl = None

logger = logging.getLogger(__name__)

# Changes what an entry holds: entries written by another format are misses (and removed as they're read).
FORMAT = 1
# Above this, an answer isn't kept: it's a menu for a form, and a real project's takes about 130 KB compressed.
MAX_ENTRY_BYTES = 8 * 1024 * 1024
# What a gzipped entry may decompress to: a corrupt (or hostile) file must not make us read gigabytes. A menu for a
# form is not 16 MiB (a real project's answer is 2.98 MB): parsing one costs several times its size in memory, and a
# server keeps several of them in each worker, for many people at once.
MAX_ANSWER_BYTES = 16 * 1024 * 1024
# How much of an entry prune reads to learn when it says it was described: the timestamps come before the answer.
TIMESTAMP_READ_BYTES = 64 * 1024
# How old an answer may be. Past this, the project's code is asked again: what an answer depends on is part of its key
# (api/tuning.py get_params), so this only bounds how long an answer nobody came back for stays.
MAX_AGE = 7 * 24 * 3600
# An entry that says it was described this far in the future isn't trustworthy: the clock that wrote it disagrees
# with ours. Left alone it would never expire (`now - created` stays negative), and prune couldn't see it either.
CLOCK_SKEW_SECONDS = 60
# How long a request may spend in all, waiting and computing: uWSGI SIGKILLs a request after harakiri = 300 s
# (backend/uwsgi.ini) and nginx gives up after uwsgi_read_timeout 300 s (services/nginx/conf.d/qaboard.conf). 260
# leaves room for the rest of the request (the database, the artifacts' manifests, the answer's body), and for the
# `qa` we start (start_new_session: it would outlive a killed request) to be stopped by our own timeout.
BUDGET_SECONDS = 260
# How long someone waits for another worker to answer the same question before asking the project too (a compute may
# take minutes: waiting for all of it would make the waiters as slow as the first one). Never past BUDGET_SECONDS.
WAIT_SECONDS = 200
# Below this much of the budget left, asking the project's code is pointless: its answer would be killed with the
# request. Callers answer without describing anything (503) instead.
MIN_COMPUTE_SECONDS = 30
POLL_SECONDS = 0.25
# Pruning lists the folder: a few times an hour per process is enough, and workers do it in turn.
PRUNE_SECONDS = 5 * 60
# What interrupted writes and the locks of answers nobody waits for anymore are left for.
LEFTOVER_SECONDS = 3600
# storage.params_cache_mb's default, used when the setting can't be read (outside the app, or before it's set).
DEFAULT_MAX_BYTES = 256 * 1024 * 1024


def _base() -> Path:
  """
  The folder the versions live in: QABOARD_PARAMS_CACHE_ROOT, else under the server's data folder. Symlinks in it are
  resolved (the admin's own layout: the data folder on another disk, say) so that what's below it can be checked to
  be real (see _make_private): that's where a project's code may plant links, not above.
  """
  # The environment variable first: importing backend.config creates the server's data folder (backend/config.py),
  # which fails wherever the server's folders aren't (a developer's machine, a container without them). A cache we
  # can't place is a miss, never an error.
  base = os.environ.get('QABOARD_PARAMS_CACHE_ROOT')
  if not base:
    from .config import qaboard_data_dir
    base = qaboard_data_dir / 'cache' / 'params'
  return Path(os.path.realpath(base))


def root() -> Path:
  """
  Where the entries are: QABOARD_PARAMS_CACHE_ROOT, else under the server's data folder. `v{FORMAT}`: entries another
  version of this code wrote are never read, and never deleted either (they're that version's, not ours).
  """
  return _base() / f'v{FORMAT}'


def _entry(key: str) -> Path:
  # Sharded by the key's first characters: a folder with a hundred thousand entries is slow to list (prune lists it).
  return root() / key[:2] / f'{key}.json.gz'


def _lock_path(key: str) -> Path:
  return root() / key[:2] / f'{key}.lock'


def key_of(payload) -> Optional[str]:
  """
  The entry a payload names: its content only, so nothing about when or by whom it was asked matters. None when we
  can't describe it (a batch file that refers to itself, a value JSON has no idea of): the answer is then computed
  and answered, just not kept. Values JSON doesn't know are keyed by their type and text, so that a date and the
  string that looks like it aren't the same question.
  """
  try:
    text = json.dumps(payload, sort_keys=True, default=lambda o: [type(o).__name__, str(o)])
  except (TypeError, ValueError, RecursionError) as e: # circular, or a type no repr can describe
    _log_once("Not keeping an answer of the parameters: can't key it (%s: %s)", type(e).__name__, e)
    return None
  return hashlib.sha256(text.encode()).hexdigest()


def _storage_roots():
  """
  The folders the proxy serves to people (backend/storage.py): answers kept there would be everyone's. Read on each
  call, never cached: the configured roots are cheap, and a list read before the database was up would be missing the
  locations forever (a security check that fails open).
  """
  from .config import storage_roots
  roots = [Path(root) for root in storage_roots]
  try:
    from . import locations
    roots.extend(Path(path) for path in locations.paths())
  except Exception: # no app, no database (a worker before its first request): the configured roots are enough
    pass
  return roots


def _served_by_storage(directory: Path) -> bool:
  """
  Whether `directory` is inside a folder the proxy serves. An admin pointing QABOARD_PARAMS_CACHE_ROOT at the storage
  would serve projects' menus to everyone: the cache is then off (it says so once).
  """
  try:
    real = Path(os.path.realpath(directory))
    roots = [Path(os.path.realpath(root)) for root in _storage_roots()]
  except Exception as e: # no server folders here (a developer's machine): nothing to compare with
    logger.debug("Can't tell whether %s is in a storage folder (%s: %s)", directory, type(e).__name__, e)
    return False
  if any(real == root or real.is_relative_to(root) for root in roots):
    _log_once("QABOARD_PARAMS_CACHE_ROOT is inside a folder the proxy serves (%s): not keeping answers there", directory)
    return True
  return False


def max_bytes() -> int:
  """The disk space the entries may use: storage.params_cache_mb (QABOARD_PARAMS_CACHE_MB)."""
  try:
    from .settings import setting
    return max(0, int(float(setting('storage.params_cache_mb')) * 1024 * 1024))
  except Exception: # no app, no database: the default keeps the cache bounded
    return DEFAULT_MAX_BYTES


def enabled() -> bool:
  """
  Whether this server can keep answers on disk. Admin: a read-only folder makes every answer a miss, and so does a
  root inside a folder the proxy serves (where everyone would read projects' menus).
  """
  try:
    directory = root()
    _make_private(directory)
    return os.access(directory, os.W_OK | os.X_OK)
  except OSError: # a link where a folder should be, a folder that isn't ours, a folder the proxy serves
    return False


def lookup(key: Optional[str]) -> Optional[Tuple[dict, str]]:
  """(the answer, when it was described) or None. What we can't read, or that's too old, is a miss."""
  if key is None: # see key_of
    return None
  try:
    path = _entry(key)
  except Exception as e: # no folder we can even name (root()): a miss like any other, never the request's problem
    _log_once("Can't name a parameters cache entry (%s: %s): answering without it", type(e).__name__, e)
    return None
  # The folders between the cache's root and the entry must be real ones: a link planted as a shard would make us
  # read (and trust) entries from wherever it points. Miss when they aren't, like any other folder we can't read.
  if not _is_private_dir(path.parent):
    return None
  try:
    raw = _read_entry(path)
  except FileNotFoundError:
    return None
  except OSError as e: # ELOOP: a symlink (O_NOFOLLOW), EACCES, EISDIR...
    logger.debug("Ignoring the parameters cache entry %s: %s", path, e)
    _remove(path)
    return None
  except ValueError as e: # too big to be one of ours
    logger.debug("Ignoring the parameters cache entry %s: %s", path, e)
    _remove(path)
    return None
  try:
    body = _parse(raw)
    created = body.get('created_at_ts')
    if isinstance(created, bool) or not isinstance(created, (int, float)):
      raise ValueError("no timestamp")
    computed_at = body.get('created_at')
    if not isinstance(computed_at, str) or not computed_at:
      raise ValueError("no computed_at")
  except Exception as e: # gzip's EOFError/BadGzipFile/zlib.error, json's ValueErrors, a body without a timestamp
    logger.debug("Dropping the parameters cache entry %s: %s", path, e)
    _remove(path)
    return None
  # Whether an answer is still valid comes from what it says, never from the file's mtime: network folders cache
  # attributes, and the clocks of the machines that write them may disagree. An old answer must not come back, and
  # neither should one whose clock is ahead of ours (it would never expire).
  now = time.time()
  if created - now > CLOCK_SKEW_SECONDS:
    logger.debug("Dropping the parameters cache entry %s: it says it was described in the future", path)
    _remove(path)
    return None
  if now - created > MAX_AGE:
    logger.debug("Dropping the expired parameters cache entry %s", path)
    _remove(path)
    return None
  return body['answer'], computed_at


def store(key: Optional[str], payload, answer: dict, computed_at: str) -> bool:
  """
  Keep the answer the key names. False when it wasn't kept (too big, or no folder we can write to). The payload is
  only what key_of named the question by: what it says is already the entry's name, so the entry doesn't hold it.
  """
  if key is None: # see key_of
    return False
  tmp = None
  try:
    body = json.dumps({
      "format": FORMAT,
      "created_at": computed_at,
      "created_at_ts": time.time(),
      "answer": answer,
    }, default=str).encode()
    if len(body) > MAX_ANSWER_BYTES:
      logger.debug("Not keeping the parameters of %s: %s bytes is over %s", key[:8], len(body), MAX_ANSWER_BYTES)
      return False
    data = gzip.compress(body)
    if len(data) > MAX_ENTRY_BYTES:
      logger.debug("Not keeping the parameters of %s: %s compressed bytes is over %s", key[:8], len(data), MAX_ENTRY_BYTES)
      return False
    path = _entry(key)
    _make_private(path.parent)
    # A name nobody can have guessed, created exclusively and never through a link: a link planted at a temporary
    # path (pids are predictable, /proc lists them) can't redirect the write onto another file of the server's.
    tmp = _temporary(path)
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as file:
      os.fchmod(file.fileno(), 0o600) # whatever the umask says
      file.write(data)
      file.flush()
      os.fsync(file.fileno())
    # Readers see the entry that was there, or this one: never half of one. A symlink planted at the entry's path is
    # replaced, not followed.
    os.replace(tmp, path)
    tmp = None
    return True
  except Exception as e: # a full disk, a read-only folder, a name we can't create...
    _log_once("Could not keep an answer of the parameters on disk (%s: %s)", type(e).__name__, e)
    return False
  finally:
    if tmp is not None:
      _remove(tmp)


_thread_locks = {} # key -> [the lock, how many threads hold or wait for it]
_thread_locks_guard = threading.Lock()


@contextlib.contextmanager
def _thread_lock(key: str, deadline: float):
  """
  This process's lock for a key, until `deadline` (time.monotonic). A server asks about many commits and batches over
  time: forget keys nobody waits for. Waiting past the deadline isn't an error: we compute too (see claim).
  """
  with _thread_locks_guard:
    entry = _thread_locks.setdefault(key, [threading.Lock(), 0])
    entry[1] += 1
  acquired = entry[0].acquire(timeout=max(0.0, deadline - time.monotonic()))
  try:
    yield acquired
  finally:
    if acquired:
      entry[0].release()
    with _thread_locks_guard:
      entry[1] -= 1
      if entry[1] == 0:
        _thread_locks.pop(key, None)


class Claim(NamedTuple):
  """
  What claim() cost: how much of the request's time went by before it was granted, the wait included (0 when there
  was nothing to wait for). The caller sizes what it does next to what is left of BUDGET_SECONDS.
  """
  waited: float


@contextlib.contextmanager
def claim(key: Optional[str], started: Optional[float] = None):
  """
  One computation of a key at a time: threads of this worker wait on a lock, other processes on a file lock.
  Waits at most WAIT_SECONDS, and never past BUDGET_SECONDS from `started` (when the request began, a time.monotonic()
  value; now by default), so that no request dies of uWSGI's harakiri after paying for a wait it can't use.
  Yields a Claim saying how long that took: `with claim(key) as claimed:` then `BUDGET_SECONDS - claimed.waited`.
  Whoever gets it must look the entry up again first: another worker may have answered while it waited.
  Waiting too long, or a disk without file locks, isn't an error: we compute too, and `os.replace` makes that safe.
  """
  if key is None: # see key_of: nothing to keep, so nothing to wait for
    yield Claim(0.0)
    return
  if started is None:
    started = time.monotonic()
  deadline = min(started + BUDGET_SECONDS, time.monotonic() + WAIT_SECONDS)
  with _thread_lock(key, deadline):
    handle = _lock_file(key, deadline)
    try:
      yield Claim(time.monotonic() - started)
    finally:
      _unlock_file(handle)


def _lock_file(key: str, deadline: float):
  """This `key`'s file lock, waiting until `deadline` at most. None when there is no lock to have (we compute too)."""
  if fcntl is None:
    _log_once("This platform has no file locks: workers may ask the project's params() at the same time")
    return None
  try:
    path = _lock_path(key)  # no folder we can name (root()): compute without waiting
    _make_private(path.parent)
    # O_NOFOLLOW: a link planted at the lock's path isn't a lock of ours, and never a file we write (we don't)
    handle = os.fdopen(os.open(path, os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600), 'a', encoding='utf-8')
  except OSError as e:
    _log_once("Could not lock the parameters cache (%s: %s): answering without waiting", type(e).__name__, e)
    return None
  while True:
    try:
      fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
      return handle
    except OSError as e:
      if e.errno not in (errno.EACCES, errno.EAGAIN):
        # ENOLCK, EOPNOTSUPP: a disk without locks (some network folders)
        _log_once("This disk can't lock files (%s: %s): answering without waiting", type(e).__name__, e)
        handle.close()
        return None
      if time.monotonic() >= deadline:
        _log_once("Waited as long as a request may for another worker's answer: asking the project's params() too")
        handle.close()
        return None
      time.sleep(POLL_SECONDS)


def _unlock_file(handle) -> None:
  if handle is None:
    return
  try:
    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
  except OSError:
    pass
  finally:
    handle.close()


_last_prune = 0.0
_prune_guard = threading.Lock()


def prune(keep: Optional[str] = None) -> None:
  """Delete what's too old, then the oldest entries until the cache fits: at most once per process every 5 minutes."""
  global _last_prune
  with _prune_guard:
    now = time.monotonic()
    if now - _last_prune < PRUNE_SECONDS:
      return
    _last_prune = now
  try:
    if not enabled():
      return
    _prune(keep)
  except Exception as e: # never a request's problem
    _log_once("Could not prune the parameters cache (%s: %s)", type(e).__name__, e)


def _shards(base: Path):
  """The entry folders, never through a link: pruning a linked folder would delete another folder's files."""
  try:
    children = list(base.iterdir())
  except OSError: # no cache folder yet
    return []
  return [child for child in children if child.is_dir() and not child.is_symlink()]


def _prune(keep: Optional[str]) -> None:
  base = root()
  now = time.time()
  entries = []
  shards = _shards(base)
  for shard in shards:
    for path in shard.glob('*.json.gz'):
      try:
        info = os.lstat(path)
      except OSError: # another worker pruned it first
        continue
      # The body says when the answer was described, and lookup trusts only that: prune has to agree with it, or an
      # entry whose file says it's new (a network folder's attributes, another machine's clock) outlives its answer,
      # and one from the future outlives everything. Unreadable: the file's own time is all we have.
      created = _entry_created(path)
      if created is None:
        created = info.st_mtime
      if now - created > MAX_AGE or created - now > CLOCK_SKEW_SECONDS:
        _remove(path)
        continue
      entries.append((created, info.st_size, path))
  limit = max_bytes()
  total = sum(size for _, size, _ in entries)
  for _, size, path in sorted(entries): # oldest first
    if total <= limit:
      break
    if keep is not None and path == _entry(keep):
      continue
    logger.debug("Removing %s from the parameters cache: it uses %s of %s bytes", path, total, limit)
    _remove(path)
    total -= size
  # What interrupted writes left, and the locks of answers nobody waits for anymore. A lock's file is as old as when
  # it was created (we never write it), so its age says nothing about whether someone holds it: only the lock does.
  for shard in shards:
    for path in shard.glob('*.tmp'):
      try:
        if now - os.lstat(path).st_mtime > LEFTOVER_SECONDS:
          _remove(path)
      except OSError:
        pass
    for path in shard.glob('*.lock'):
      _prune_lock(path, now)


def _prune_lock(path: Path, now: float) -> None:
  """Delete an abandoned lock, and only one nobody holds: deleting a held one lets a second worker compute too."""
  if fcntl is None: # no way to tell: keep them (the folder is the server's, a handful of files at most)
    return
  try:
    handle = os.open(path, os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0))
  except OSError: # a link (never ours), a folder, already gone
    return
  try:
    try:
      fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError: # held by a worker that is answering this key: not ours to delete. No locks on this disk: neither
      return
    try:
      if now - os.fstat(handle).st_mtime > LEFTOVER_SECONDS:
        os.unlink(path) # still holding it: nobody else can have claimed it in between
    except OSError:
      pass
    finally:
      try:
        fcntl.flock(handle, fcntl.LOCK_UN)
      except OSError:
        pass
  finally:
    os.close(handle)


def _entry_created(path: Path) -> Optional[float]:
  """When the entry says it was described, or None when it doesn't say (another format, corrupt, unreadable)"""
  try:
    raw = _read_entry(path)
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as archive:
      head = archive.read(TIMESTAMP_READ_BYTES)
  except Exception: # not one of our entries (a FIFO, a corrupt file): the caller falls back to the file's own time
    return None
  found = re.search(rb'"created_at_ts"\s*:\s*(-?[0-9][0-9.eE+-]*)', head)
  if not found:
    return None
  try:
    return float(found.group(1))
  except ValueError:
    return None


def _read_entry(path: Path) -> bytes:
  # An entry is a regular file we wrote, never a link to something else or a pipe: reading a FIFO here would block
  # the request until uWSGI kills it. O_NONBLOCK for the race between the check and the open.
  info = os.lstat(path)
  if not stat.S_ISREG(info.st_mode):
    raise ValueError(f"{path} is not a regular file")
  with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | getattr(os, 'O_NOFOLLOW', 0)), 'rb') as file:
    if os.fstat(file.fileno()).st_size > MAX_ENTRY_BYTES:
      raise ValueError(f"{path} is over {MAX_ENTRY_BYTES} bytes")
    raw = file.read(MAX_ENTRY_BYTES + 1)
  if len(raw) > MAX_ENTRY_BYTES:
    raise ValueError(f"{path} is over {MAX_ENTRY_BYTES} bytes")
  return raw


def _parse(raw: bytes) -> dict:
  with gzip.GzipFile(fileobj=io.BytesIO(raw)) as archive:
    decompressed = archive.read(MAX_ANSWER_BYTES + 1)
  if len(decompressed) > MAX_ANSWER_BYTES:
    raise ValueError(f"it decompresses to over {MAX_ANSWER_BYTES} bytes")
  body = json.loads(decompressed)
  if not isinstance(body, dict) or body.get('format') != FORMAT:
    raise ValueError("not an entry of this cache")
  if not isinstance(body.get('answer'), dict):
    raise ValueError("no answer")
  return body


class _UnsafeDirectory(OSError):
  """A folder of the cache isn't a real one (a link, a file): a project's code, running as us, could have planted it."""


def _chain(directory: Path):
  """The folders from the cache's base to `directory`, in order: what we create and check, never trusting a link."""
  base = _base()
  try:
    relative = directory.relative_to(base)
  except ValueError:
    raise _UnsafeDirectory(f"{directory} is not under the parameters cache") from None
  chain, current = [base], base
  for part in relative.parts:
    current = current / part
    chain.append(current)
  return chain


def _check_real_dir(directory: Path) -> os.stat_result:
  """
  The lstat of `directory`, when it's a real folder. A link is not one: writing, reading or chmod-ing through it
  would do that wherever it points (a shared folder, the file that signs sessions...).
  """
  info = os.lstat(directory)
  if not stat.S_ISDIR(info.st_mode):
    # one line per process, whatever planted it (the path is in the exception, for the debug log of the caller)
    _log_once("The parameters cache has a folder that is a link or not a folder: not using the cache")
    raise _UnsafeDirectory(f"{directory} is not a real directory")
  return info


def _chmod_private(directory: Path) -> None:
  """chmod through a handle opened on the folder itself (O_NOFOLLOW), never through a link to another one."""
  flags = os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0) | getattr(os, 'O_NOFOLLOW', 0)
  handle = os.open(directory, flags)
  try:
    if not stat.S_ISDIR(os.fstat(handle).st_mode):
      raise _UnsafeDirectory(f"{directory} is not a real directory")
    os.fchmod(handle, 0o700)
  finally:
    os.close(handle)


def _make_private(directory: Path) -> None:
  """
  Only the server's user reads this cache: it holds what projects' code said, nobody else's business. Every folder
  from the cache's base down is created if missing, then checked to be a real one, and only a real one is chmod-ed.
  Raises OSError when one isn't, or when the cache is where the proxy serves files: callers treat it as disabled.
  """
  chain = _chain(directory)
  if _served_by_storage(chain[0]):
    raise _UnsafeDirectory(f"{chain[0]} is inside a folder the proxy serves")
  # The base is the admin's folder: we may create its parents. Below it, every folder is ours, one at a time.
  chain[0].mkdir(parents=True, exist_ok=True, mode=0o700)
  for current in chain:
    try:
      os.mkdir(current, 0o700)
    except FileExistsError:
      pass
    info = _check_real_dir(current)
    if info.st_mode & 0o077:
      _chmod_private(current)


def _is_private_dir(directory: Path) -> bool:
  """Whether every folder from the cache's base to `directory` is a real one (see _make_private), creating nothing."""
  try:
    chain = _chain(directory)
  except OSError:
    return False
  for current in chain:
    try:
      _check_real_dir(current)
    except OSError:
      return False
  return True


def _temporary(path: Path) -> Path:
  """A name nobody can have guessed: the write is O_EXCL, so a link planted there is never followed or overwritten."""
  return path.with_name(f'{path.name}.{uuid.uuid4().hex}.tmp')


def _remove(path: Path) -> None:
  try:
    path.unlink(missing_ok=True)
  except OSError: # a folder where an entry should be, or no permission: prune will try again
    pass


_logged = set()
_logged_guard = threading.Lock()


def _log_once(message: str, *args) -> None:
  """The same problem once per process: a broken cache must not flood the logs with one line per request."""
  text = message % args if args else message
  with _logged_guard:
    if text in _logged:
      return
    _logged.add(text)
  logger.warning(text)
