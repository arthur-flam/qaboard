"""How text files are read and quoted, like the web app does: tests/fixtures/text-lines.json"""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from qaboard import text_lines

CASES = json.loads((Path(__file__).resolve().parent / 'fixtures/text-lines.json').read_text(encoding='utf-8'))


class TestTextLines(unittest.TestCase):
  def test_decode(self):
    for case in CASES['decode']:
      with self.subTest(case):
        self.assertEqual(text_lines.decode_text(bytes.fromhex(case['hex']), case.get('is_partial', False)), (case['text'], case['encoding']))

  def test_quotes(self):
    for case in CASES['quotes']:
      with self.subTest(case):
        text = '\n'.join([case['text']] * case['repeat']) if 'repeat' in case else case['text']
        quote = text_lines.quote_of(text_lines.lines_of(text), case['first_line'], case['last_line'])
        if 'length' in case:
          self.assertEqual(len(quote.encode('utf-16-le')) // 2, case['length'])
        else:
          self.assertEqual(quote, case['quote'])
    # not half of an emoji: nothing can write it
    self.assertEqual(text_lines.quote_of(['x' + '🎧' * 600], 1, 1), 'x' + '🎧' * 499)

  def test_the_start_of_a_file(self):
    with tempfile.TemporaryDirectory() as folder, mock.patch.object(text_lines, 'FIRST_BYTES', 8):
      file = Path(folder) / 'a.txt'
      for written, lines in ((b'', []), (b'a\n', ['a']), (b'a\r\n\r\n', ['a', '']), (b'one\ntwo\nthree', ['one', 'two']), (b'one\nlonger', ['one']), (b'a\0b', None)):
        with self.subTest(written):
          file.write_bytes(written)
          self.assertEqual(text_lines.read_lines(file), lines)
