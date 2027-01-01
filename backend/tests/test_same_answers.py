"""What the server, `qa` and the web app each compute, and must answer the same: tests/fixtures/ (and tests/test_same_answers.py)"""
import json
from pathlib import Path

import pytest

from backend.inputs.file_kinds import KINDS
from backend.reference_branch import reference_branch_of

FIXTURES = Path(__file__).resolve().parents[2] / 'tests' / 'fixtures'


@pytest.mark.parametrize('case', json.loads((FIXTURES / 'reference-branch.json').read_text())['cases'])
def test_reference_branch(case):
  assert reference_branch_of({'qatools_config': {'project': case['project']}, 'git': {'default_branch': case['default_branch']}}) == case['is']


def test_kinds_of_files():
  for kind, names in json.loads((FIXTURES / 'input-kinds.json').read_text())['kinds'].items():
    assert [name for name in names if Path(name).suffix.lower() not in KINDS[kind]] == [], kind
