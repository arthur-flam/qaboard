"""
QA-Board's API called from inside the server, as whoever sent the request: qaboard/evidence.py reads through it, for the
commit page's point of view (backend/points_of_view.py).

Each call is a request of its own to this app, in this process, with the caller's own credentials (their cookie or
their token): the same routes check the same rights as when their browser asks. Nothing is minted, nothing is read
beyond what they can read, and rights they lose are lost at the next call. The credentials stay in memory, for the
minutes a deeper analysis takes.

Files (/s/...) and images (/iiif/...) aren't served by this app but by nginx and the image server, after they ask us:
they are read here, after the same check. Images: those Pillow opens; the others are for the web app's viewer.

A request's end closes its thread's database session: call this from another thread than a request's (`in_thread`), once
that request ended its transaction, else both wait for a connection of the same pool.
"""
import io
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, Dict, List, Optional, TypeVar
from urllib.parse import quote, unquote, urlencode, urlsplit

from flask import request

from qaboard import evidence
from qaboard.http_client import ResultsError

# larger images are for the image server
MAX_IMAGE_BYTES = 60_000_000
CREDENTIALS = ('Cookie', 'Authorization')
T = TypeVar('T')


def in_thread(work: Callable[[], T]) -> T:
  """The work's result, from a thread of its own: its database session isn't ours"""
  with ThreadPoolExecutor(1) as pool:
    return pool.submit(work).result()


class CallerApi(evidence.Api):
  """The API as the user who sent the current request. Made in a request, used out of it"""
  in_checkout = False
  keep_cookies = False

  def __init__(self):
    self.base_url = request.host_url
    super().__init__(self.base_url, token='unused')
    self.headers = {name: request.headers[name] for name in CREDENTIALS if name in request.headers}
    # the files read, for who may see what is said of them
    self.files: List[str] = []

  def for_url(self, url: Optional[str]) -> evidence.Api:
    if url and not self.is_our_page(url):
      raise evidence.EvidenceError(f"{url} isn't a page of this server.")
    return self

  def _headers(self, extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    # our own request: not another website's (actor.is_cross_site)
    return {**self.headers, 'Sec-Fetch-Site': 'same-origin', **(extra or {})}

  def _call(self, method: str, path: str, params: Optional[Dict[str, Any]] = None, body: Any = None) -> Any:
    from backend import app
    query = {k: v for k, v in (params or {}).items() if v is not None}
    url = f"/api/v1/{path.lstrip('/')}" + (f"?{urlencode(query)}" if query else '')
    response = app.test_client(use_cookies=False).open(url, method=method, json=body, headers=self._headers(), base_url=self.base_url)
    try:
      data = json.loads(response.data) if response.data else None
    except ValueError:
      data = None
    if response.status_code >= 400:
      error = data.get('error') if isinstance(data, dict) else None
      raise ResultsError(str(error or f"{path} answered {response.status_code}"), status=response.status_code)
    return data

  def get(self, path: str, params: Optional[Dict[str, Any]] = None) -> Any:
    return self._call('GET', path, params)

  def post(self, path: str, body: Dict[str, Any]) -> Any:
    return self._call('POST', path, body=body)

  # ---- files
  def _readable(self, url_paths: List[str], open_files: bool = True) -> List[Optional[Any]]:
    """Where each file under /s/ is, None for those the caller can't read"""
    from backend import app
    with app.test_request_context('/api/v1/files/authorize', headers=self._headers(), base_url=self.base_url):
      # sets who asks (backend/actor.py), like for any request
      if app.preprocess_request() is not None:
        return [None] * len(url_paths)
      from .api.files import check_read_access, readable_file
      from .files import path_from_url
      if not open_files:
        return [url if (path := path_from_url(url)) is not None and check_read_access(path) is None else None for url in url_paths]
      return [readable_file(url)[0] for url in url_paths]

  def may_read(self, url_paths: List[str]) -> bool:
    """Whether the caller can read all these files, that exist or not"""
    return None not in self._readable(url_paths, open_files=False)

  def fetch(self, url_path: str, tail: Optional[int] = None, max_bytes: Optional[int] = None, truncate: bool = True) -> bytes:
    if url_path.startswith(self.server + '/'):
      url_path = url_path[len(self.server):]
    if url_path.startswith('/iiif/'):
      return self._image(url_path)
    if not url_path.startswith('/s/'):
      raise ResultsError(f"{urlsplit(url_path).path} isn't a file of a run", status=404)
    path = self._open(url_path)
    size = os.path.getsize(path)
    if max_bytes and size > max_bytes and not truncate:
      raise evidence.TooLarge(f"{url_path} is larger than {evidence.format_bytes(max_bytes)}")
    with open(path, 'rb') as f:
      if tail:
        f.seek(max(0, size - tail))
      return f.read(tail or max_bytes or -1)

  def _open(self, url_path: str) -> str:
    [path] = self._readable([url_path])
    if path is None or not os.path.isfile(path):
      raise ResultsError(f"{url_path} can't be read", status=404)
    if url_path not in self.files:
      self.files.append(url_path)
    return str(path)

  def _image(self, url_path: str) -> bytes:
    """What the image server answers to the two requests of evidence.Image: info.json, and a region as PNG"""
    from PIL import Image
    match = re.fullmatch(r'/iiif/[^/]+/([^/]+)/(?:info\.json|(full|\d+,\d+,\d+,\d+)/!(\d+),\d+/0/default\.png)', url_path)
    if not match:
      raise ResultsError("not an image request", status=400)
    path = self._open('/s/' + quote(unquote(match.group(1)).lstrip('/')))
    if os.path.getsize(path) > MAX_IMAGE_BYTES:
      raise ResultsError("this image is too large to open here", status=413)
    try:
      with Image.open(path) as image:
        if match.group(2) is None:
          return json.dumps({'width': image.width, 'height': image.height}).encode()
        if match.group(2) != 'full':
          x, y, w, h = map(int, match.group(2).split(','))
          image = image.crop((x, y, min(x + w, image.width), min(y + h, image.height)))
        image = image if image.mode in ('RGB', 'RGBA', 'L') else image.convert('RGB')
        side = int(match.group(3))
        if max(image.size) > side:
          image.thumbnail((side, side))
        out = io.BytesIO()
        image.save(out, 'PNG')
        return out.getvalue()
    except (OSError, ValueError, Image.DecompressionBombError) as e:
      raise ResultsError(f"this image can't be opened here ({type(e).__name__})", status=415) from e
