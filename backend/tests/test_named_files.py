"""
Files named in qaboard.yaml, in a run's view and in links (webapp/src/viewers/namedFiles.js): the web app writes their
URLs, and the server decides who reads them, like for any other file. The cases are shared with the web app's tests.
"""
import json
from pathlib import Path
from urllib.parse import quote

import pytest

from backend import bucket_inputs
from backend.files import image_server_path, path_from_url

from .test_files import api_files, login  # noqa: F401 (a fixture)

FIXTURE = json.loads((Path(__file__).resolve().parents[2] / 'tests' / 'fixtures' / 'file-references.json').read_text())
READ = [case for case in FIXTURE['cases'] if 'server' in case]


@pytest.mark.parametrize('case', READ, ids=lambda case: case['server'])
def test_the_server_reads_the_file_the_web_app_names(case):
  """The file whose access is checked is the one named: under /s/, and for the image server"""
  path = case['server']
  assert path_from_url('/s' + quote(path)) == path
  assert image_server_path(f"/iiif/2/{quote(path[1:], safe='')}/info.json") == path
  if 'bucket' in case:
    assert bucket_inputs.virtual_path(case['bucket']) == path and bucket_inputs.url_of(path) == case['bucket']


def test_naming_a_file_gives_no_right_to_read_it(api_files, dummy_app, monkeypatch):  # noqa: F811
  """`..` or a full path in an option reach a restricted folder: who can't read it gets the same answer as anywhere"""
  def authorize(uri):
    with dummy_app.test_request_context("/api/v1/files/authorize", environ_base={"QABOARD_ORIGINAL_URI": uri}):
      return api_files.authorize_files()[1]
  # target: "{input.dir}/../secret/{input.name}", for the input /algo/public/0001.png
  named = '/algo/secret/0001.png'
  uris = [f"/s{named}", "/s/algo/public/../secret/0001.png", f"/iiif/2/{quote(named[1:], safe='')}/info.json"]
  assert [authorize(uri) for uri in uris] == [401, 401, 401]
  login(monkeypatch, api_files, "bob")
  assert [authorize(uri) for uri in uris] == [403, 403, 403]
  login(monkeypatch, api_files, "alice")
  assert [authorize(uri) for uri in uris] == [204, 204, 204]


def test_buckets_nobody_connected_are_not_read(api_files, dummy_app, monkeypatch):  # noqa: F811
  # target: s3://payroll/0001.png in a link or a qaboard.yaml changed by hand: the web app doesn't ask, the server refuses
  monkeypatch.setattr(api_files.bucket_inputs, "connected_for", lambda path: [])
  with dummy_app.test_request_context("/api/v1/files/authorize", environ_base={"QABOARD_ORIGINAL_URI": f"/s{bucket_inputs.VIRTUAL_ROOT}/payroll/0001.png"}):
    # refused, and nginx answers like for a file that doesn't exist
    _, status, headers = api_files.authorize_files()
    assert (status, headers) == (403, {api_files.HIDDEN_HEADER: '1'})
