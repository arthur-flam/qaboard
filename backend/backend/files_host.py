"""
Users' files on a host of their own, QABOARD_FILES_URL (docs/design/user-content-host.md, phase 2): another domain than
the web app's serves the files under /s/, so that an HTML page anyone uploads never has the app's address.

The files host sees no session cookie of the app (another site), and must not: a file's script there would read every
file of whoever opens it. Private files take a capability in their URL instead, `/t/<token>/s/<path>`:
- read only, for one folder (a run's output folder, else the file's folder): its relative links keep the token
- stateless and short-lived (TOKEN_LIFETIME): signed with QABOARD_FILES_SECRET, else a key derived from the app's
- for a user: each request still checks that they can read the file (api/files.py authorize_files), so removing
  someone's access works at once
Public files need no token. nginx (services/nginx/snippets/qaboard-files-host.conf) tells the backend a request is on
the files host (QABOARD_FILES_HOST, QABOARD_FILES_TOKEN: clients can't set them): there, only the token says who reads,
never cookies or Authorization. On the app's host the token means nothing, and nginx refuses /t/.
"""
import base64
import hashlib
import hmac
import os
import time
from typing import Optional, Tuple
from urllib.parse import quote, urlsplit

TOKEN_LIFETIME = 3600  # seconds
VERSION = '1'
# What nginx sets on the files host's requests to the backend: uwsgi params, which clients can't set
NGINX_FLAG = 'QABOARD_FILES_HOST'
NGINX_TOKEN = 'QABOARD_FILES_TOKEN'
# The endpoints the files host reaches: nginx's checks of a file, and of a file in a project's bucket
ENDPOINTS = {'authorize_files', 'object_location'}


def files_url() -> Optional[str]:
  """
  QABOARD_FILES_URL without its trailing slash, or None when unset or not an http(s) URL of a host without a path
  (as services/nginx/files-host.sh reads it)
  """
  url = os.environ.get('QABOARD_FILES_URL', '').strip().rstrip('/')
  parts = urlsplit(url)
  if parts.scheme not in ('http', 'https') or not parts.hostname or parts.path or parts.query or parts.fragment:
    return None
  return url


def registrable_domain(host: str) -> str:
  """
  The domain blocklists and cookies treat as one site: 'files.example.com' => 'example.com', 'a.example.co.uk' =>
  'example.co.uk'. An approximation of the Public Suffix List: two labels, three under a short second-level one.
  """
  labels = host.lower().rstrip('.').split('.')
  size = 3 if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in ('ac', 'co', 'com', 'edu', 'gov', 'net', 'org', 'ne', 'or') else 2
  return '.'.join(labels[-size:])


def same_site(url: str, other: str) -> bool:
  """Whether two URLs' hosts share their registrable domain"""
  a, b = urlsplit(url).hostname or '', urlsplit(other).hostname or ''
  return bool(a) and bool(b) and registrable_domain(a) == registrable_domain(b)


def _secret() -> bytes:
  secret = os.environ.get('QABOARD_FILES_SECRET', '').strip()
  if secret:
    return secret.encode()
  from backend import app
  key = app.secret_key if isinstance(app.secret_key, bytes) else str(app.secret_key).encode()
  # its own key: these tokens can't be anything else signed with the app's
  return hmac.new(key, b'qaboard files host tokens', hashlib.sha256).digest()


def _b64(data: bytes) -> str:
  return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def _folder_hash(folder: str) -> str:
  return _b64(hashlib.sha256(folder.encode('utf-8', 'surrogateescape')).digest()[:16])


def _signature(payload: str) -> str:
  return _b64(hmac.new(_secret(), payload.encode(), hashlib.sha256).digest())


def mint(user_id: int, folder: str, now: Optional[float] = None) -> Tuple[str, int]:
  """A token for `user_id` to read the files in `folder` (normalized), and when it expires (Unix time)"""
  expires = int(now if now is not None else time.time()) + TOKEN_LIFETIME
  payload = f"{VERSION}.{expires}.{int(user_id)}.{_folder_hash(folder)}"
  return f"{payload}.{_signature(payload)}", expires


def verify(token: str, path: str, now: Optional[float] = None) -> Optional[int]:
  """The user id of a token that is valid for reading `path` (normalized), else None"""
  from .files import folder_and_parents
  parts = (token or '').split('.')
  if len(parts) != 5 or parts[0] != VERSION or not parts[1].isdigit() or not parts[2].isdigit():
    return None
  payload, signature = '.'.join(parts[:4]), parts[4]
  if not hmac.compare_digest(signature, _signature(payload)):
    return None
  if int(parts[1]) < (now if now is not None else time.time()):
    return None
  if parts[3] not in {_folder_hash(folder) for folder in folder_and_parents(path)}:
    return None
  return int(parts[2])


def link(path: str, user_id: Optional[int], folder: str, query: str = '') -> str:
  """The URL of the file at `path` on the files host: with a token for `user_id` in `folder`, without for anyone"""
  url = f"{files_url()}/s{quote(path.encode('utf-8', 'surrogateescape'))}"
  if user_id is not None:
    token, _ = mint(user_id, folder)
    url = f"{files_url()}/t/{token}/s{quote(path.encode('utf-8', 'surrogateescape'))}"
  return f"{url}?{query}" if query else url


def on_files_host(request) -> bool:
  return request.environ.get(NGINX_FLAG) == '1'


def resolve_actor():
  """
  Who reads on the files host (actor.resolve_actor): the user of a valid token, else nobody. Never the cookies or the
  Authorization header the browser sends there. g.files_token says how the token was: None, 'valid' or 'invalid'.
  """
  from flask import g, request, jsonify
  from .actor import Actor
  from .files import path_from_nginx
  g.actor, g.files_token = Actor(), None
  if request.endpoint not in ENDPOINTS:
    return jsonify({"error": "Not found", "reason": "not-found"}), 404
  token = request.environ.get(NGINX_TOKEN)
  if not token:
    return None
  g.files_token = 'invalid'
  original = request.environ.get('QABOARD_ORIGINAL_PATH')
  path = path_from_nginx(original.encode('latin-1').decode('utf-8', 'surrogateescape')) if original else None
  user_id = verify(token, path) if path else None
  if user_id is None:
    return None
  from backend import db_session
  from .models import User
  user = db_session.get(User, user_id)
  if user is not None and user.is_active and user.status != 'pending':
    g.actor, g.files_token = Actor(user), 'valid'
  return None
