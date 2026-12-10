"""
Exports to the project's bucket: the same export as into a folder or a zip (api/export_files.py: the request, the
plan, write_files, report_files), written by the `export` job (backend/export_jobs.py) into the bucket the project's
owners connected for exports (backend/buckets.py, purpose "exports"), under a new folder:
<the bucket's URL>exports/<user>/<date>-<name>-<id>/. That's the export's path (Export.path, an s3:// URL). People get
the files with their own tools (`aws s3 sync`, the cloud's console): QA-Board never downloads them again.

- POST /api/v1/exports/bucket/preview, POST /api/v1/exports/bucket (api/exports.py): like archives, with the
  destination ProjectBucket below. Refused when the project has no bucket for exports (no_exports_bucket).
- What the job writes (BucketWriter): files of buckets are copied inside the storage when the exports' bucket is
  reached with the same credentials as the run's (CopyObject, in parts for big files), else downloaded from a URL the
  server signs and sent as they come (in parts for big files); the server's files and the crops are sent from the
  server; then the report (0.export.csv...). Interrupted, it starts again: objects are written again, not appended.
- Kept until people delete them (Storage usage → Exports: the delete_exports job deletes the folder in the bucket,
  when its owners let QA-Board delete there), or the bucket's lifecycle rules do: QA-Board doesn't expire them.
"""
import io
import logging
import os
import shlex
import stat
import time
from dataclasses import dataclass
from typing import ClassVar, Optional
from urllib.parse import quote

from backend import buckets
from backend.export_problems import DownloadError, RefusedFile
from .export_files import Writer, gone_from_bucket, primed, report_files, signed_url, stream_download, write_files
from .export_zip import check_entry, check_sendable, pump, zip_bytes

logger = logging.getLogger(__name__)


# the folder of exports in the bucket, under its prefix: then <user>/<date>-<name>-<id>/
EXPORTS = 'exports'
# what's read at a time from a bucket, when a file is downloaded and sent again
CHUNK = 1024 * 1024


def transfer_config(size: int, streamed: bool = False):
  """Files from buckets.MULTIPART_MIN go in parts, of the size the bucket's runs' files use. Streams keep fewer parts in memory"""
  from boto3.s3.transfer import TransferConfig
  return TransferConfig(multipart_threshold=buckets.MULTIPART_MIN, multipart_chunksize=buckets.part_size_for(size or 0),
                        max_concurrency=2 if streamed else 4)


def same_storage(a: buckets.Bucket, b: buckets.Bucket) -> bool:
  """Whether the credentials of `b` likely read `a`'s files: the same row, or the same storage and identity. Copies are tried then"""
  if a.id is not None and a.id == b.id:
    return True
  return (buckets.endpoint_of(a.options) == buckets.endpoint_of(b.options)
          and all(a.options.get(key) == b.options.get(key) for key in ('credentials', 'access_key_id', 'role_arn')))


def upload_error(error: Exception) -> DownloadError:
  """What the bucket for exports answered, with the storage's code (export_problems.explain_upload)"""
  if isinstance(error, DownloadError):
    return error
  from botocore.exceptions import ConnectionError as BotoConnectionError, HTTPClientError
  code = buckets.error_code(error) or ('Unreachable' if isinstance(error, (BotoConnectionError, HTTPClientError)) else 'BucketRefused')
  message = str(error) if isinstance(error, buckets.BucketError) else buckets.describe(error)
  return DownloadError(f"The project's bucket for exports didn't take the file: {message}", code)


class ChunksReader(io.RawIOBase):
  """A file object that reads a generator of bytes (stream_download), for boto3. Remembers what the generator raised"""
  def __init__(self, chunks):
    self.chunks, self.left, self.error = chunks, b'', None

  def readable(self):
    return True

  def readinto(self, buffer):
    while not self.left:
      try:
        self.left = next(self.chunks)
      except StopIteration:
        return 0
      except Exception as e:
        self.error = e
        raise
    size = min(len(buffer), len(self.left))
    buffer[:size] = self.left[:size]
    self.left = self.left[size:]
    return size

  def close(self):
    if close := getattr(self.chunks, 'close', None):
      close()
    super().close()


class BucketWriter(Writer):
  """
  Writes an export in a folder of the project's bucket for exports (`prefix`, a key ending with "/"), from the
  server: only files people could open from QA-Board (check_sendable). Nothing to replace: the folder is new, names
  are unique (check_names). Its methods that write yield one empty chunk when done: what pump() ticks on.
  """
  first_step = 'upload'
  file_step = 'upload'
  writer = 'server'

  def __init__(self, bucket: buckets.Bucket, prefix: str):
    self.bucket, self.prefix = bucket, prefix
    self.started = time.monotonic()
    # the plan's files written, for the export's progress; what's in the folder
    self.nb_written = self.objects = self.bytes = 0
    self.doing = None

  def readable(self, path):
    check_sendable(path)

  def place(self, f, doing):
    check_entry(f['to'])
    # what fails after this is the bucket's for exports (upload), unless it's the source's
    self.doing = doing
    return None

  def key(self, name: str) -> str:
    return f"{self.prefix}{name}"

  def _sent(self, size: int, planned: bool = True):
    self.nb_written += planned
    self.objects += 1
    self.bytes += size

  def _refused(self, error: Exception) -> DownloadError:
    """What the bucket for exports didn't take: the file failed at the step 'upload'"""
    if self.doing is not None:
      self.doing.step, self.doing.actor = 'upload', 'server'
    return upload_error(error)

  def _send(self, call):
    """Sends something to the bucket: what fails is the bucket's for exports"""
    try:
      call()
    except Exception as e:
      raise self._refused(e) from e

  def _put(self, name: str, data: bytes):
    self._send(lambda: buckets.client(self.bucket).put_object(Bucket=self.bucket.name, Key=self.key(name), Body=data, ContentType='application/octet-stream'))

  def write_file(self, f):
    source = f['source']
    self.readable(source)
    # not a pipe, a device...: reading them could wait forever
    with open(os.open(source, os.O_RDONLY | getattr(os, 'O_NONBLOCK', 0)), 'rb') as handle:
      info = os.fstat(handle.fileno())
      if not stat.S_ISREG(info.st_mode):
        raise RefusedFile("QA-Board only sends files, not pipes or devices")
      self._send(lambda: buckets.client(self.bucket).upload_fileobj(handle, self.bucket.name, self.key(f['to']), ExtraArgs={"ContentType": 'application/octet-stream'},
                                                                   Config=transfer_config(info.st_size)))
    self._sent(info.st_size)
    yield b''

  def download(self, f, remote):
    if same_storage(remote.bucket, self.bucket):
      try:
        buckets.client(self.bucket).copy({"Bucket": remote.bucket.name, "Key": remote.key}, self.bucket.name, self.key(f['to']),
                                         Config=transfer_config(remote.size))
        self._sent(remote.size)
        yield b''
        return
      except Exception as e:
        # e.g. the credentials for exports don't read the runs' folder: downloaded and sent again
        logger.info("Could not copy %s inside the storage, it's downloaded and sent: %s", remote.key, buckets.describe(e))
    try:
      # what the bucket refuses fails before anything is sent
      chunks = primed(stream_download(signed_url(remote), remote.size, chunk_size=CHUNK))
    except DownloadError as e:
      if gone := gone_from_bucket(remote, e):
        raise gone from None
      raise
    reader = ChunksReader(chunks)
    try:
      try:
        buckets.client(self.bucket).upload_fileobj(io.BufferedReader(reader, CHUNK), self.bucket.name, self.key(f['to']),
                                                   ExtraArgs={"ContentType": 'application/octet-stream'}, Config=transfer_config(remote.size, streamed=True))
      except Exception as e:
        # the download failed (step: download), else the upload
        if reader.error is not None:
          raise reader.error from None
        raise self._refused(e) from e
    finally:
      reader.close()
    self._sent(remote.size)
    yield b''

  def write_crop(self, f, data):
    self._put(f['to'], data)
    self._sent(len(data))
    yield b''

  def write_report(self, files):
    for name, text in files.items():
      data = text.encode()
      self._put(name, data)
      self._sent(len(data), planned=False)
      yield b''


def bucket_chunks(req, plan, writer: BucketWriter):
  """Writes the files (write_files), then the report (report_files): yields when a file is written, returns (exported, problems)"""
  from flask import g
  exported, _, problems = yield from write_files(plan, writer, items=req.items)
  reference = problems.report({"destination": 'bucket', "user": g.user.get('user_name'), "project_id": req.project_id, "template": req.template,
                               "nb_files": len(plan['files']), "nb_exported": len(exported), "not_attempted": problems.not_attempted}) if problems.count else None
  try:
    yield from writer.write_report(report_files(plan, exported, problems, req, reference=reference, where="the bucket's folder"))
  except DownloadError as e:
    from backend.export_jobs import ExportFailed
    # none of the files either: export_jobs.write says why
    if exported or not plan['files']:
      raise ExportFailed(f"The export's report isn't in the bucket. {e}") from e
  return exported, problems


def console_url(options: dict, key: str) -> Optional[str]:
  """The folder in the cloud's web console, when we know it: Amazon S3's"""
  if options.get('provider') != 'aws' or not options.get('bucket'):
    return None
  region = options.get('region') or 'us-east-1'
  return f"https://s3.console.aws.amazon.com/s3/buckets/{options['bucket']}?region={region}&prefix={quote(key)}&showversions=false"


def sync_command(options: dict, url: str) -> str:
  """What downloads the folder, with the AWS CLI (which other S3 storages take too, with their endpoint)"""
  folder = url.rstrip('/').rsplit('/', 1)[-1] or 'export'
  endpoint = f" --endpoint-url {shlex.quote(options['endpoint'])}" if options.get('endpoint') else ''
  return f"aws s3 sync {shlex.quote(url)} {shlex.quote(folder)}{endpoint}"


@dataclass
class ProjectBucket:
  """
  An export made later into the project's bucket for exports (backend/export_jobs.py: a destination), the one its
  owners connected when it was asked (Export.path says which: buckets.of_url). `bucket`: the project's bucket for
  exports now, None if it has none.
  """
  bucket: Optional[buckets.Bucket]
  user: str
  name: str
  kind: ClassVar[str] = 'bucket'
  made_by: ClassVar[str] = 'server'
  # the bucket's lifecycle rules decide: QA-Board keeps them until people delete them
  expires: ClassVar[bool] = False

  @classmethod
  def of_request(cls, req, body):
    return cls(buckets.for_project(req.project_id, 'exports'), str(req.details.get('by') or ''), str(req.details.get('name') or ''))

  def refusal(self):
    from qaboard.conventions import Reason
    if self.bucket is None:
      return ("The project has no bucket for exports: its owners connect one in the project's Admin → Storage. Meanwhile, download a zip.",
              Reason.NO_EXPORTS_BUCKET)
    return None

  def folder(self) -> Optional[str]:
    """Where people's exports go in the bucket: <the bucket's URL>exports/<user>/"""
    from backend.exports import safe
    return f"{self.bucket.url}{EXPORTS}/{safe(self.user)}/" if self.bucket is not None else None

  def describe(self, plan) -> dict:
    return {"bucket_folder": self.folder(), "delivery": "bucket"}

  def size(self, plan):
    """(what its files weigh, crops not counted, None): no limit, the job has no deadline and the files go to the project's own storage"""
    return zip_bytes(plan), None

  def path(self, key):
    from backend.exports import folder_name
    return f"{self.folder()}{folder_name(self.name, key)}/"

  def row_data(self):
    return {"bucket": self.bucket.url if self.bucket is not None else None}

  def write(self, export, req, plan, tick):
    from backend.export_jobs import ExportFailed, Written
    bucket = buckets.of_url(export.path, export.project_id or '')
    if bucket is None:
      raise ExportFailed(f"The bucket of {export.path} isn't connected to the project anymore: export again.")
    writer = BucketWriter(bucket, buckets.key_of(export.path))
    exported, problems = pump(bucket_chunks(req, plan, writer), lambda chunk: None, lambda: tick(writer.nb_written))
    return Written(exported=exported, problems=problems, bytes=writer.bytes, files=writer.objects)

  @staticmethod
  def links(export):
    bucket = buckets.of_url(export.path, export.project_id or '')
    options = bucket.options if bucket is not None else {}
    return {"bucket_url": export.path, "console_url": console_url(options, buckets.key_of(export.path)), "sync_command": sync_command(options, export.path)}

  @staticmethod
  def delete(export) -> Optional[str]:
    """
    Deletes the export's folder in its bucket (the delete_exports job). Returns why files stay, if they do: QA-Board
    forgets the export anyway. Raises BucketError when the bucket refuses
    """
    bucket = buckets.of_url(export.path, export.project_id or '')
    if bucket is None:
      return f"{export.path} is in a bucket the project doesn't connect anymore: its files stay there."
    if not bucket.deletes:
      return f"QA-Board doesn't delete files in {bucket.url} (its owners' choice): the files of {export.path} stay there."
    buckets.delete_prefix(bucket, buckets.key_of(export.path))
    return None

  @staticmethod
  def discard(export):
    """What a failed export wrote"""
    ProjectBucket.delete(export)
