"""
The `next` of lists that go on from a row people may not see: its id, encrypted. Its integer id counts the server's rows (integer_ids.py), and its public id
would say that it exists. Where the row is one of the page's, its public id does.
"""
import base64
import hmac
from typing import Optional


def _fernet(of: str):
  from cryptography.fernet import Fernet
  from backend.flask_app import app
  secret = app.secret_key if isinstance(app.secret_key, bytes) else str(app.secret_key).encode()
  return Fernet(base64.urlsafe_b64encode(hmac.digest(secret, f'qaboard cursors: {of}'.encode(), 'sha256')))


def cursor_of(row_id: int, of: str) -> str:
  """`of`: what is listed. Another list's cursors aren't read"""
  return _fernet(of).encrypt(str(row_id).encode()).decode().rstrip('=')


def read_cursor(text: str, of: str) -> Optional[int]:
  """The row's id, None when it isn't a cursor that we gave"""
  from cryptography.fernet import InvalidToken
  try:
    return int(_fernet(of).decrypt(text.encode() + b'=' * (-len(text) % 4)))
  except (InvalidToken, ValueError):
    return None
