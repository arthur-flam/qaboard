"""
The answers `qa batch --params` gave, kept on disk (backend/params_cache.py): keyed by what they depend on, valid by
what they say (never by a file's mtime), removed when old or when the cache is over its size. Nothing here runs a
project's code, and nothing here may raise: a cache that fails is a miss.
"""
import datetime
import gzip
import json
import os
import signal
import threading
import time
import uuid
from pathlib import Path

import pytest

from backend import params_cache


ANSWER = {
  "version": 1, "available": True, "warnings": [],
  "configurations": [{"configs": ["base.yaml"], "tests": 2, "params": [
    {"key": "denoise.strength", "type": "Real", "value": 0.5, "min": 0, "max": 1},
  ]}],
}


def payload(**overrides):
  """What /api/v1/tests/params keys an answer by (backend/api/tuning.py get_params)"""
  return {
    "format": params_cache.FORMAT, "contract": 1, "commit": "a" * 40, "project": "group/repo",
    "names": ["ci"], "changes": {}, "files": [["sub/batches.yaml", {"ci": {"inputs": ["a"]}}]],
    "entrypoint": "e" * 64, "config": "c" * 64, "collections": "o" * 64, "artifacts": "a" * 64,
    **overrides,
  }


def entry_path(key):
  return params_cache.root() / key[:2] / f"{key}.json.gz"


def write_body(key, body):
  """An entry as another code would have left it (or a broken one): its content is all we read"""
  path = entry_path(key)
  path.parent.mkdir(parents=True, exist_ok=True)
  path.write_bytes(gzip.compress(json.dumps(body).encode()))
  return path


@pytest.fixture(autouse=True)
def cache_root(tmp_path, monkeypatch):
  monkeypatch.setenv("QABOARD_PARAMS_CACHE_ROOT", str(tmp_path / "params"))
  # both are per process: start each test from a clean one
  monkeypatch.setattr(params_cache, "_logged", set())
  monkeypatch.setattr(params_cache, "_last_prune", 0.0)
  return tmp_path / "params"


# --- what we keep ------------------------------------------------------------------------------------------------
def test_an_answer_comes_back_with_when_it_was_described():
  key = params_cache.key_of(payload())
  assert params_cache.lookup(key) is None
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z")
  assert params_cache.lookup(key) == (ANSWER, "2026-12-15T09:30:00Z")
  # gzipped, and only the server's user reads it
  path = entry_path(key)
  assert json.loads(gzip.decompress(path.read_bytes()))["answer"] == ANSWER
  assert path.stat().st_mode & 0o777 == 0o600
  assert path.parent.stat().st_mode & 0o777 == 0o700


def test_the_key_is_what_the_answer_depends_on():
  assert params_cache.key_of(payload()) == params_cache.key_of(payload())
  # the order of the fields of a payload, or of a batch file's mapping, is not a different question
  assert params_cache.key_of({"b": 2, "a": 1}) == params_cache.key_of({"a": 1, "b": 2})
  for field, value in [
    ("format", 2), ("contract", 2), ("commit", "b" * 40), ("project", "group/other"), ("names", ["day"]),
    ("changes", {"A.__Version__": "1.2.0"}), ("files", [["sub/batches.yaml", {"ci": {"inputs": ["b"]}}]]),
    ("entrypoint", "E" * 64), ("config", "C" * 64), ("collections", "O" * 64), ("artifacts", "A" * 64),
  ]:
    assert params_cache.key_of(payload()) != params_cache.key_of(payload(**{field: value})), field


def test_what_we_cant_key_is_answered_without_being_kept():
  """A batch file that refers to itself (a YAML anchor) makes a payload we can't describe: the answer isn't kept"""
  circular = {"names": ["ci"]}
  circular["self"] = circular
  key = params_cache.key_of(circular)
  assert key is None
  assert params_cache.lookup(key) is None
  assert params_cache.store(key, circular, ANSWER, "2026-12-15T09:30:00Z") is False
  with params_cache.claim(key): # nothing to wait for
    pass
  assert not list(params_cache.root().rglob("*")), "nothing was written"


def test_what_we_cant_read_is_a_miss_and_is_removed():
  key = params_cache.key_of(payload())
  path = entry_path(key)
  for broken in (b"not gzip at all", b"\x1f\x8b\x08\x00", gzip.compress(b"not json"),
                 gzip.compress(b'{"format": 2, "answer": {}}'), gzip.compress(b'{"format": 1, "answer": "text"}'),
                 gzip.compress(b'{"format": 1, "created_at_ts": "yesterday", "answer": {}}')):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(broken)
    assert params_cache.lookup(key) is None
    assert not path.exists(), broken
  # recomputed, it's kept again
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T10:00:00Z")
  assert params_cache.lookup(key) == (ANSWER, "2026-12-15T10:00:00Z")


def test_an_answer_too_big_to_keep_is_not_stored(monkeypatch):
  # the compressed entry's own cap (what the disk may hold), with an answer no compressor can shrink
  monkeypatch.setattr(params_cache, "MAX_ENTRY_BYTES", 200)
  key = params_cache.key_of(payload())
  assert params_cache.store(key, payload(), {"configurations": [{"params": [{"key": os.urandom(4000).hex()}]}]}, "2026-12-15T09:30:00Z") is False
  assert params_cache.lookup(key) is None
  assert not list(params_cache.root().rglob("*.tmp"))


def test_an_answer_over_sixteen_mebibytes_is_not_stored():
  """A menu for a form isn't 16 MiB: parsing one costs a worker several times that in memory (a real one is 2.98 MB)"""
  key = params_cache.key_of(payload())
  answer = {"configurations": [{"params": [{"key": "x" * (16 * 1024 * 1024)}]}]}
  assert params_cache.store(key, payload(), answer, "2026-12-15T09:30:00Z") is False
  assert params_cache.lookup(key) is None
  assert not list(params_cache.root().rglob("*"))
  assert params_cache.MAX_ANSWER_BYTES == 16 * 1024 * 1024


# --- how long we keep it -----------------------------------------------------------------------------------------
def test_prune_deletes_answers_older_than_a_week():
  """Prune ages entries by what they say, like lookup: a file's time (a network folder's, another machine's) isn't it"""
  old, new = params_cache.key_of(payload(names=["ci"])), params_cache.key_of(payload(names=["day"]))
  eight_days_ago = time.time() - 8 * 24 * 3600
  write_body(old, {
    "format": params_cache.FORMAT, "created_at": "2026-12-07T09:30:00Z",
    "created_at_ts": eight_days_ago, "answer": ANSWER,
  })
  assert params_cache.store(new, payload(names=["day"]), ANSWER, "2026-12-15T09:30:00Z")
  # the old one's file looks new, and the new one's old: only what the bodies say counts
  os.utime(entry_path(old), None)
  os.utime(entry_path(new), (eight_days_ago, eight_days_ago))
  params_cache.prune()
  assert not entry_path(old).exists() and entry_path(new).exists()


def test_prune_still_collects_a_file_it_cannot_read():
  """An interrupted write, another version's entry: what says nothing is aged by its file, and goes"""
  key = params_cache.key_of(payload())
  path = entry_path(key)
  path.parent.mkdir(parents=True)
  path.write_bytes(b"not gzip at all")
  nine_days_ago = time.time() - 9 * 24 * 3600
  os.utime(path, (nine_days_ago, nine_days_ago))
  params_cache.prune()
  assert not path.exists()


def test_an_old_answer_is_a_miss_whatever_its_file_says():
  """A network folder caches attributes, and the clocks of the machines that write may disagree: the answer says"""
  key = params_cache.key_of(payload())
  path = write_body(key, {
    "format": params_cache.FORMAT, "key_payload": payload(), "created_at": "2026-12-07T09:30:00Z",
    "created_at_ts": time.time() - 8 * 24 * 3600, "answer": ANSWER,
  })
  # its file is new: the body is what counts
  os.utime(path, None)
  assert params_cache.lookup(key) is None
  assert not path.exists()


def test_an_answer_from_the_future_is_a_miss_and_is_removed():
  """A clock ahead of ours (`now - created` stays negative) would make an answer live forever"""
  key = params_cache.key_of(payload())
  path = write_body(key, {
    "format": params_cache.FORMAT, "created_at": "2027-01-01T09:30:00Z",
    "created_at_ts": time.time() + 3 * 3600, "answer": ANSWER,
  })
  assert params_cache.lookup(key) is None
  assert not path.exists()


def test_prune_deletes_an_answer_from_the_future():
  """Prune sorts by the same timestamps lookup trusts: a future one is collected like an expired one"""
  key = params_cache.key_of(payload())
  path = write_body(key, {
    "format": params_cache.FORMAT, "created_at": "2027-01-01T09:30:00Z",
    "created_at_ts": time.time() + 3 * 3600, "answer": ANSWER,
  })
  params_cache.prune()
  assert not path.exists()


def test_the_size_cap_is_the_setting(monkeypatch):
  from backend import settings
  monkeypatch.delenv("QABOARD_PARAMS_CACHE_MB", raising=False)
  # storage.params_cache_mb's default: the 256 MB the tuning parameters may use
  assert params_cache.max_bytes() == 256 * 1024 * 1024
  monkeypatch.setattr(settings, "setting", lambda key: 40)
  assert params_cache.max_bytes() == 40 * 1024 * 1024

  def unreadable(key):
    raise RuntimeError("no database here")

  monkeypatch.setattr(settings, "setting", unreadable)
  assert params_cache.max_bytes() == params_cache.DEFAULT_MAX_BYTES


def test_the_size_cap_evicts_the_oldest_answers_first(monkeypatch):
  names = ["ci", "day", "night"]
  keys = [params_cache.key_of(payload(names=[name])) for name in names]
  for name, key in zip(names, keys):
    assert params_cache.store(key, payload(names=[name]), ANSWER, "2026-12-15T09:30:00Z")
  # each one an hour older than the next
  for hours, key in zip((3, 2, 1), keys):
    age = time.time() - hours * 3600
    os.utime(entry_path(key), (age, age))
  size = lambda key: entry_path(key).stat().st_size
  # room for the two newest ones: the oldest goes
  monkeypatch.setattr(params_cache, "max_bytes", lambda: size(keys[1]) + size(keys[2]))
  params_cache.prune(keep=keys[2])
  assert not entry_path(keys[0]).exists() and entry_path(keys[1]).exists() and entry_path(keys[2]).exists()
  # and we never delete the answer we just wrote, even when it alone is over the cap
  params_cache._last_prune = 0.0 # prunes are at most one per 5 minutes per process
  monkeypatch.setattr(params_cache, "max_bytes", lambda: 1)
  params_cache.prune(keep=keys[2])
  assert not entry_path(keys[1]).exists() and entry_path(keys[2]).exists()


def test_prune_removes_what_interrupted_writes_left():
  shard = params_cache.root() / "ab"
  shard.mkdir(parents=True)
  old_tmp, old_lock, recent = shard / "ab.123.tmp", shard / "ab.lock", shard / "cd.456.tmp"
  for path in (old_tmp, old_lock, recent):
    path.write_text("")
  two_hours_ago = time.time() - 2 * 3600
  for path in (old_tmp, old_lock):
    os.utime(path, (two_hours_ago, two_hours_ago))
  params_cache.prune()
  assert not old_tmp.exists() and not old_lock.exists() and recent.exists()


def test_a_lock_someone_holds_survives_prune_and_still_excludes(monkeypatch):
  """A lock's file is as old as its creation (we never write it): its age doesn't say whether a worker holds it"""
  key = params_cache.key_of(payload())
  lock = params_cache._lock_path(key)
  holding, release = threading.Event(), threading.Event()

  def holder():
    with params_cache.claim(key):
      holding.set()
      release.wait(timeout=30)

  worker = threading.Thread(target=holder)
  worker.start()
  assert holding.wait(timeout=30)
  try:
    two_hours_ago = time.time() - 2 * 3600
    os.utime(lock, (two_hours_ago, two_hours_ago))
    params_cache.prune()
    assert lock.exists(), "a held lock is never deleted"
    # and it still excludes a second worker: prune didn't hand someone else a new inode to lock
    monkeypatch.setattr(params_cache, "WAIT_SECONDS", 0.2)
    began = time.monotonic()
    with params_cache.claim(key) as claimed:
      pass
    assert time.monotonic() - began >= 0.2, claimed
    assert lock.exists()
  finally:
    release.set()
    worker.join(timeout=30)
  assert not worker.is_alive()


# --- what the folder may contain ----------------------------------------------------------------------------------
def test_the_folder_is_the_environment_variable_first():
  """Reading the cache must not need the server's data folder: backend/config.py creates it when imported"""
  assert params_cache.root() == Path(os.environ["QABOARD_PARAMS_CACHE_ROOT"]) / f"v{params_cache.FORMAT}"


def test_without_the_environment_variable_it_is_under_the_servers_data_folder(monkeypatch, tmp_path):
  # backend/config.py makes its folder when imported: give it one of the test's (a server's has its data folder)
  monkeypatch.setenv("QABOARD_DATA_DIR", str(tmp_path))
  monkeypatch.delenv("QABOARD_PARAMS_CACHE_ROOT", raising=False)
  from backend import config
  # set on the module too: the rest of the suite may have imported it with the environment of the session
  monkeypatch.setattr(config, "qaboard_data_dir", tmp_path)
  assert params_cache.root() == tmp_path / "cache" / "params" / f"v{params_cache.FORMAT}"


def test_a_cache_we_cannot_place_is_a_miss_not_an_error(monkeypatch):
  """A machine that isn't the server has no data folder, and backend/config.py can't create one: a miss"""
  def nowhere():
    raise PermissionError("/var/qaboard isn't ours")
  monkeypatch.setattr(params_cache, "root", nowhere)
  key = params_cache.key_of(payload())
  assert params_cache.lookup(key) is None
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z") is False
  assert params_cache.enabled() is False
  # and waiting for another worker doesn't either: there is no lock to have, so we ask the project too
  with params_cache.claim(key) as claimed:
    assert claimed.waited >= 0
  params_cache.prune()


def test_a_cache_root_the_admin_put_on_another_disk_works(tmp_path, monkeypatch):
  """
  Symlinking the cache's own root is a deployment choice (the data disk), not something a project's code does: it's
  resolved, so that an admin's root works and what's below it is still checked to be real.
  """
  disk = tmp_path / "bigdisk" / "params"
  disk.mkdir(parents=True)
  monkeypatch.setenv("QABOARD_PARAMS_CACHE_ROOT", str(tmp_path / "params"))
  (tmp_path / "params").symlink_to(disk, target_is_directory=True)
  key = params_cache.key_of(payload())
  assert params_cache.enabled()
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z")
  assert params_cache.lookup(key) == (ANSWER, "2026-12-15T09:30:00Z")
  assert (disk / f"v{params_cache.FORMAT}" / key[:2] / f"{key}.json.gz").exists()
  # and it's still private (the folders we made there, under the link)
  assert (disk / f"v{params_cache.FORMAT}" / key[:2]).stat().st_mode & 0o077 == 0


def test_a_symlink_in_the_cache_is_not_followed(tmp_path):
  # a valid-looking entry: if we followed the link, we would answer with it
  elsewhere = tmp_path / "elsewhere.json.gz"
  elsewhere.write_bytes(gzip.compress(json.dumps({
    "format": 1, "created_at_ts": time.time(), "computed_at": "2026-12-15T09:30:00Z", "answer": ANSWER,
  }).encode()))
  key = params_cache.key_of(payload())
  path = entry_path(key)
  path.parent.mkdir(parents=True)
  path.symlink_to(elsewhere)
  # never read through it
  assert params_cache.lookup(key) is None
  assert elsewhere.exists()
  # and writing replaces the link instead of writing where it points
  path.symlink_to(elsewhere)
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z")
  assert not path.is_symlink()
  assert params_cache.lookup(key) == (ANSWER, "2026-12-15T09:30:00Z")
  assert json.loads(gzip.decompress(elsewhere.read_bytes()))["answer"] == ANSWER


def test_a_symlinked_entry_folder_is_not_used(tmp_path):
  """A link planted where a shard goes made store() write into a victim folder and chmod 0700 it: never use one"""
  key = params_cache.key_of(payload())
  victim = tmp_path / "victim"
  victim.mkdir()
  os.chmod(victim, 0o755)
  shard = params_cache.root() / key[:2]
  shard.parent.mkdir(parents=True)
  shard.symlink_to(victim, target_is_directory=True)
  # an entry that looks valid, where the link points: reading it would serve another folder's file
  (victim / f"{key}.json.gz").write_bytes(gzip.compress(json.dumps({
    "format": 1, "created_at_ts": time.time(), "created_at": "2026-12-15T09:30:00Z", "answer": {"forged": True},
  }).encode()))
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z") is False
  assert params_cache.lookup(key) is None
  assert (victim / f"{key}.json.gz").exists(), "another folder's file: never read, never deleted"
  assert not list(victim.glob("*.tmp"))
  assert victim.stat().st_mode & 0o777 == 0o755, "a folder that isn't ours is never chmod-ed"
  # a real shard folder works like before
  shard.unlink()
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z")
  assert params_cache.lookup(key) == (ANSWER, "2026-12-15T09:30:00Z")


def test_a_symlink_at_the_temporary_path_is_never_written_through(tmp_path, monkeypatch):
  """Pids are predictable from /proc: a link where an interrupted write goes must not redirect it onto another file"""
  key = params_cache.key_of(payload())
  secret = tmp_path / "secret_key"
  secret.write_text("signs sessions", encoding="utf-8")
  shard = params_cache.root() / key[:2]
  shard.mkdir(parents=True)
  planted = shard / f"{key}.json.gz.{uuid.uuid4().hex}.tmp"
  planted.symlink_to(secret)
  monkeypatch.setattr(params_cache, "_temporary", lambda path: planted)
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z") is False
  assert secret.read_text(encoding="utf-8") == "signs sessions"
  assert not entry_path(key).exists()


def test_a_fifo_at_an_entrys_path_is_a_miss_and_does_not_block():
  """Opening a FIFO for reading waits for a writer: inside a request that is a hang until uWSGI kills us"""
  key = params_cache.key_of(payload())
  path = entry_path(key)
  path.parent.mkdir(parents=True)
  os.mkfifo(path)

  def timed_out(signum, frame):
    raise TimeoutError("lookup blocked on a FIFO")

  previous = signal.signal(signal.SIGALRM, timed_out)
  signal.setitimer(signal.ITIMER_REAL, 5)
  try:
    began = time.monotonic()
    assert params_cache.lookup(key) is None
    elapsed = time.monotonic() - began
  finally:
    signal.setitimer(signal.ITIMER_REAL, 0)
    signal.signal(signal.SIGALRM, previous)
  # reading it waits for a writer that never comes: the alarm only keeps the test from hanging on the old code
  assert elapsed < 2, f"lookup waited {elapsed:.1f}s opening a FIFO"
  assert not path.exists(), "not one of ours: dropped as unreadable"


def test_a_cache_inside_a_folder_the_proxy_serves_is_disabled(tmp_path, monkeypatch):
  """An admin pointing QABOARD_PARAMS_CACHE_ROOT at the storage would serve projects' menus to everyone"""
  storage = tmp_path / "storage"
  monkeypatch.setenv("QABOARD_PARAMS_CACHE_ROOT", str(storage / "params"))
  monkeypatch.setattr(params_cache, "_storage_roots", lambda: [storage])
  key = params_cache.key_of(payload())
  assert params_cache.enabled() is False
  assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z") is False
  assert params_cache.lookup(key) is None
  with params_cache.claim(key) as claimed: # no lock either: nothing was created there
    assert claimed.waited >= 0
  assert not list(storage.rglob("*"))


def test_a_date_and_the_text_that_looks_like_it_are_different_questions():
  """`default=str` merged them: the project's YAML value and a string tuning value would share an answer"""
  assert params_cache.key_of({"d": datetime.date(2024, 1, 1)}) != params_cache.key_of({"d": "2024-01-01"})
  assert params_cache.key_of({"d": datetime.datetime(2024, 1, 1, 12)}) != params_cache.key_of({"d": "2024-01-01 12:00:00"})


def test_the_process_cache_is_bounded_by_bytes_not_entries(monkeypatch, tmp_path):
  """A worker's own memory (api/tuning.py PARAMS_CACHE): a few large answers, not 64 of them whatever they cost"""
  # api/tuning.py imports backend/config.py, which creates the server's data folder when imported: give it one
  monkeypatch.setenv("QABOARD_DATA_DIR", str(tmp_path))
  tuning = pytest.importorskip("backend.api.tuning")
  assert tuning.PARAMS_CACHE_BYTES == 32 * 1024 * 1024
  monkeypatch.setattr(tuning, "PARAMS_CACHE", {})
  monkeypatch.setattr(tuning, "PARAMS_CACHE_BYTES", 1000)
  answer = lambda size: {"configurations": [{"params": [{"key": "x" * size}]}]}
  for name in ("a", "b"):
    tuning.remember_params(name, answer(400), "2026-12-15T09:30:00Z")
  assert list(tuning.PARAMS_CACHE) == ["a", "b"]
  # a third one doesn't fit: the one nobody asked for the longest goes, whatever the entry count would allow
  tuning.remember_params("c", answer(400), "2026-12-15T09:30:00Z")
  assert list(tuning.PARAMS_CACHE) == ["b", "c"]
  # and one answer bigger than the whole cache is never kept
  tuning.remember_params("d", answer(2000), "2026-12-15T09:30:00Z")
  assert "d" not in tuning.PARAMS_CACHE


@pytest.mark.skipif(os.geteuid() == 0, reason="root writes anywhere, whatever the mode says")
def test_a_read_only_cache_is_a_miss_and_storing_is_silent():
  base = params_cache.root()
  base.mkdir(parents=True)
  os.chmod(base, 0o500)
  try:
    assert params_cache.enabled() is False
    key = params_cache.key_of(payload())
    assert params_cache.lookup(key) is None
    assert params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z") is False
    params_cache.prune()
  finally:
    os.chmod(base, 0o700)
  assert not list(base.rglob("*.json.gz"))


# --- one computation at a time ------------------------------------------------------------------------------------
def test_two_threads_compute_an_answer_once():
  key = params_cache.key_of(payload())
  computations, answers = [], []
  ready = threading.Barrier(2)

  def one_worker():
    ready.wait()
    with params_cache.claim(key):
      found = params_cache.lookup(key)
      if found is not None:
        answers.append(found[0])
        return
      computations.append(threading.current_thread().name)
      time.sleep(0.2) # the project's code
      params_cache.store(key, payload(), ANSWER, "2026-12-15T09:30:00Z")
      answers.append(ANSWER)

  workers = [threading.Thread(target=one_worker, name=f"worker-{i}") for i in range(2)]
  for worker in workers:
    worker.start()
  for worker in workers:
    worker.join(timeout=30)
  assert len(computations) == 1, computations
  assert answers == [ANSWER, ANSWER]
  # and it forgot the key: a server asks about many commits over time
  assert params_cache._thread_locks == {}


@pytest.mark.parametrize("budget_spent", [False, True])
def test_a_wait_is_bounded_by_the_budget_and_reported(monkeypatch, budget_spent):
  """A request must not die of uWSGI's harakiri after waiting: claim() says what the wait took, and stops in time"""
  monkeypatch.setattr(params_cache, "WAIT_SECONDS", 0.2)
  key = params_cache.key_of(payload())
  holding, release = threading.Event(), threading.Event()

  def another_worker():
    with params_cache.claim(key):
      holding.set()
      release.wait(timeout=30)

  worker = threading.Thread(target=another_worker)
  worker.start()
  holding.wait(timeout=30)
  try:
    began = time.monotonic()
    with params_cache.claim(key, began - (params_cache.BUDGET_SECONDS if budget_spent else 0)) as claimed:
      pass
    elapsed = time.monotonic() - began
    if budget_spent:
      # the request has no budget left: it doesn't wait for the other worker at all
      assert elapsed < 0.2, elapsed
    else:
      # it waited for the other worker (WAIT_SECONDS), and said how much of the request that took
      assert claimed.waited >= 0.2 and elapsed >= 0.2, (claimed, elapsed)
  finally:
    release.set()
    worker.join(timeout=30)
  assert not worker.is_alive()
