"""
Where exports go: one class per destination, and the only code that knows what a destination is. Every row of
`exports` (models/Export.py) names its `destination`: the code that lists, serializes, deletes, expires, emails or
measures exports asks its class (destination_class), never `if export.destination == ...`.

- folder (folder.py): a folder on the shared storage, made in the request (api/export_files.py), or found by a scan.
- archive (archive.py): a zip the server prepares, downloaded from a link (api/exports.py).
- bucket (bucket.py): a new folder in the project's bucket for exports (backend/buckets.py, purpose "exports").
- agent (agent.py): a new folder on a team's machine, written by its agent (backend/export_agents.py).
The last three are made later (backend/export_jobs.py: one record, one job, the same list and emails).

Adding one: a module here with a subclass of Destination, its kind in DESTINATIONS, in openapi.yaml's
`{destination}` (api/exports.py routes the kinds made later), and its entries in the web app's
webapp/src/export/destinations.jsx (WHERE: the dialog's option; KINDS: what its records show). Its
writer, if the server writes it, is a export_files.Writer (api/): write_files and write_with_report do the rest.
This module and the destinations' classes import nothing of Flask until they write: tests use the real ones.
"""
from __future__ import annotations

import datetime
from importlib import import_module
from typing import TYPE_CHECKING, ClassVar, Optional

if TYPE_CHECKING:
  from ..models import Export


# kind: (module in this package, class)
DESTINATIONS = {
  'folder': ('folder', 'FolderExport'),
  'archive': ('archive', 'Archive'),
  'bucket': ('bucket', 'ProjectBucket'),
  'agent': ('agent', 'AgentFolder'),
}


def destination_class(kind: Optional[str]) -> type['Destination']:
  """The class of a destination. Rows from before destinations are folders. KeyError for a kind this server doesn't know"""
  module, name = DESTINATIONS[kind or 'folder']
  return getattr(import_module(f"{__name__}.{module}"), name)


def made_later() -> list:
  """The destinations of exports made later (POST /api/v1/exports/<kind>), not in the request"""
  return [kind for kind in DESTINATIONS if destination_class(kind).made_by != 'request']


class Destination:
  """
  A destination. Per request (of exports made later: api/exports.py, export_jobs.start), an instance with its options:
  of_request, refusal, describe, size (also what export_files.describe calls on the destinations of the preview),
  path, row_data, and `write` when the server writes it. Per row, static: what the list, the email, deleting,
  retention ask of an export. The defaults here suit a destination with nothing to say.
  """
  kind: ClassVar[str]
  # "request": made in the request (folders). "server": the export job writes it (write). Else who claims and makes it ("agent")
  made_by: ClassVar[str]
  # its rows are deleted `storage.export_link_days` after they're ready (retention, export_jobs.expire)
  expires: ClassVar[bool] = False
  # several exports go into it: deleting it checks that nobody exported into it since people asked (delete_exports)
  reused: ClassVar[bool] = False
  # people download it from QA-Board (GET /api/v1/exports/<id>/download), once done
  downloaded: ClassVar[bool] = False
  # what people call it, e.g. in the list: "A zip to download"
  label: ClassVar[str] = 'An export'

  # --- per request ---

  @classmethod
  def of_request(cls, req, body) -> 'Destination':
    """Its options, from the request (export_files.ExportRequest) and its JSON. Raises export_files.ExportError"""
    raise NotImplementedError

  def refusal(self) -> Optional[tuple]:
    """(message, Reason) when it can't be made now, for people, else None. The preview says it too"""
    return None

  def describe(self, plan) -> dict:
    """What the preview says of it"""
    return {}

  def size(self, plan) -> tuple:
    """(bytes, why it's too much or None)"""
    from ..api.export_files import plan_bytes
    return plan_bytes(plan), None

  def path(self, key: str) -> str:
    """Export.path, chosen when the row is created. Unique. `key`: random, hexadecimal"""
    raise NotImplementedError

  def row_data(self) -> dict:
    """What the row keeps of it in Export.data, e.g. the archive's file name"""
    return {}

  def write(self, export: 'Export', req, plan, tick):
    """
    Destinations the server writes (made_by "server"): in the export job, as who asked, writes the plan and returns
    export_jobs.Written. Calls tick(nb files written) between files, and tick() often (it raises export_jobs.Stopped)
    """
    raise NotImplementedError

  # --- per row ---

  @staticmethod
  def what(export: 'Export') -> str:
    """What it is, in a sentence, e.g. "a zip to download": the job's description, logs"""
    return 'files'

  @staticmethod
  def details(export: 'Export') -> dict:
    """What the record says of it, while it's made too (merged into exports.serialize), e.g. where it goes"""
    return {}

  @staticmethod
  def links(export: 'Export') -> dict:
    """How people get it once done, for the API, the list and the email, e.g. {"download_url"}"""
    return {}

  @staticmethod
  def email(export: 'Export', serialized: dict) -> tuple:
    """(how the subject ends once it's ready, e.g. "is ready to download", the summary's sentence)"""
    return "is ready", ""

  @staticmethod
  def discard(export: 'Export') -> None:
    """Removes what it wrote of an export that failed, or was stopped. Never fails on what isn't there"""

  @classmethod
  def delete(cls, export: 'Export') -> Optional[str]:
    """
    What the delete_exports job does (jobs/storage_actions.py delete_files): deletes its files. Returns why files
    stay, if some do: the export is forgotten anyway. Raises if it can't delete them now: the export is kept
    """
    cls.discard(export)
    return None

  @staticmethod
  def measure(export: 'Export') -> None:
    """Measures what it weighs again (Storage usage's Measure): exports made later were measured when made"""

  @staticmethod
  def expire_stale(now: datetime.datetime) -> int:
    """Fails its exports that nobody will make, e.g. no agent takes them (export_jobs.expire_stale). Returns how many"""
    return 0
