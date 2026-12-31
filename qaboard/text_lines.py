"""
The lines of a text file, as the web app shows and numbers them (webapp/src/utils/decodeText.js, webapp/src/inputs/textLines.js): what annotations
of lines quote. The same cases test both: tests/fixtures/text-lines.json.
"""
import codecs
import re
from pathlib import Path
from typing import List, Optional, Tuple

# what the web app reads of a file at first
FIRST_BYTES = 5 * 1024 ** 2
# characters of UTF-16, as browsers count them
MAX_QUOTE = 1000

# windows-1252 as browsers read it: the bytes it leaves out are control characters
WINDOWS_1252 = ''.join(bytes([byte]).decode('cp1252', 'ignore') or chr(byte) for byte in range(256))
# the colors of terminals
ANSI = re.compile(r'[\u001B\u009B][\[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))', re.ASCII)


def decode_text(data: bytes, is_partial: bool = False) -> Tuple[str, str]:
  """(text, encoding). `is_partial`: the file goes on, a character cut at the end is left out"""
  for mark, encoding in ((codecs.BOM_UTF16_LE, 'utf-16le'), (codecs.BOM_UTF16_BE, 'utf-16be')):
    if data.startswith(mark):
      return codecs.getincrementaldecoder(encoding)(errors='replace').decode(data[2:], final=not is_partial), encoding
  try:
    return codecs.getincrementaldecoder('utf-8')().decode(data.removeprefix(codecs.BOM_UTF8), final=not is_partial), 'utf-8'
  except UnicodeDecodeError:
    return codecs.charmap_decode(data, 'strict', WINDOWS_1252)[0], 'windows-1252'


def lines_of(text: str) -> List[str]:
  return re.split(r'\r\n|\r|\n', ANSI.sub('', text))


def quote_of(lines: List[str], first_line: int, last_line: int) -> str:
  """What's kept of the lines, from 1, both included"""
  quote = '\n'.join(line[:MAX_QUOTE] for line in lines[first_line - 1:min(last_line, first_line - 1 + MAX_QUOTE)])
  return quote.encode('utf-16-le', 'surrogatepass')[:2 * MAX_QUOTE].decode('utf-16-le', 'ignore')


def read_lines(path: Path) -> Optional[List[str]]:
  """The lines at the start of a file, None when it isn't text. Raises OSError"""
  with open(path, 'rb') as file:
    data = file.read(FIRST_BYTES + 1)
  is_partial = len(data) > FIRST_BYTES
  text, _ = decode_text(data[:FIRST_BYTES], is_partial)
  if '\0' in text:
    return None
  if is_partial and (end := text.rfind('\n')) > 0:
    text = text[:end]
  # the end of the last line isn't another line
  text = re.sub(r'(\r\n|\r|\n)\Z', '', text)
  return lines_of(text) if text else []
