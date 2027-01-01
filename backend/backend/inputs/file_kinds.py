"""
The kinds of files that inputs are, from their names: what the Inputs page, collections and the Annotations page filter by and count.
"""
from typing import List, Sequence

from qaboard.input_folders import PICTURES, RAW, VIDEO_FILES
from .asked import asked_list
from .collections import CollectionError

# The web app's file_kind (webapp/src/inputs/api.js) says the same of those it opens (tests/fixtures/input-kinds.json). Here with the images only the server shows.
# No extension: a folder (a scene with its frames), as databases hold very few files without one
KINDS = {
  'image': sorted(PICTURES | RAW | {'.svg', '.ico', '.apng', '.npy', '.hex', '.bayer'}),
  'video': sorted((VIDEO_FILES | {'.m4v'}) - {'.ts'}),
  'audio': ['.aac', '.aif', '.aiff', '.flac', '.m4a', '.mp3', '.oga', '.ogg', '.opus', '.wav', '.weba'],
  'text': ['.c', '.cc', '.cfg', '.conf', '.cpp', '.csv', '.diff', '.h', '.hpp', '.htm', '.html', '.ini', '.js', '.json', '.jsonl', '.log', '.md',
           '.ndjson', '.patch', '.py', '.sh', '.srt', '.toml', '.ts', '.tsv', '.txt', '.vtt', '.xml', '.yaml', '.yml'],
}
KIND_NAMES = (*KINDS, 'folder', 'other')


def extension_sql(path: str) -> str:
  return f"lower(substring({path} from '\\.[^./]+$'))"


def quoted(extensions: Sequence[str]) -> str:
  return ', '.join(f"'{e}'" for e in extensions)


def kind_sql(path: str) -> str:
  cases = " ".join(f"WHEN e.extension IN ({quoted(extensions)}) THEN '{kind}'" for kind, extensions in KINDS.items())
  return f"(SELECT CASE WHEN e.extension IS NULL THEN 'folder' {cases} ELSE 'other' END FROM (SELECT {extension_sql(path)} AS extension OFFSET 0) e)"


def is_kind_sql(path: str, kind: str) -> str:
  extension = extension_sql(path)
  if kind == 'folder':
    return f"{extension} IS NULL"
  if kind == 'other':
    return f"{extension} NOT IN ({quoted([e for extensions in KINDS.values() for e in extensions])})"
  return f"{extension} IN ({quoted(KINDS[kind])})"


def clean_kinds(values: Sequence[str]) -> List[str]:
  """?kind=text,audio or ?kind=text&kind=audio"""
  kinds = asked_list(values, 'kind', 100)
  if any(kind not in KIND_NAMES for kind in kinds):
    raise CollectionError(f"`kind` is one or more of: {', '.join(KIND_NAMES)}")
  return kinds
