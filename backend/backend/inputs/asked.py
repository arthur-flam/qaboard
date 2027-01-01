"""
What requests about inputs, collections and annotations ask, read the same way by all their endpoints: lists, pages, and parameters that don't exist.
Lists of names or ids are written `a,b` or repeated (?sets=a&sets=b). Labels are free text, with commas: they're only repeated.
"""
import difflib
from typing import Iterable, List, Optional, Sequence, Tuple

from .collections import CollectionError, MAX_OFFSET


def refuse_unknown(sent: Iterable[str], known: Sequence[str]):
  """
  400 for a parameter that we'd ignore: a filter with a typo would answer everything. Where nobody sends junk yet, and on POST /annotations/find, older, whose filters
  decide what runs are compared with. On other older endpoints, scripts' extra parameters stay ignored
  """
  for name in sent:
    if name not in known:
      closest = difflib.get_close_matches(str(name), known, n=1)
      raise CollectionError(f"Unknown parameter `{str(name)[:50]}`{f', do you mean `{closest[0]}`?' if closest else '.'} There are: {', '.join(known)}", reason='unknown_parameter')


def asked_list(values: Iterable[str], name: str, most: int) -> List[str]:
  """request.args.getlist(name), each maybe several separated by commas, without duplicates"""
  asked = list(dict.fromkeys(item.strip() for value in values for item in value.split(',') if item.strip()))
  if len(asked) > most:
    raise CollectionError(f"`{name}` has at most {most:,} of them: {len(asked):,} were sent", status=413, reason='too_many')
  return asked


def asked_page(args, default: int, most: int) -> Tuple[int, int]:
  """(limit, offset) of the query string. What can't be answered is refused: a client that asks for 500 and gets 200 takes it for the last page"""
  def number(name: str, otherwise: int, lowest: int, highest: int) -> int:
    value: Optional[str] = args.get(name)
    if value is None or value == '':
      return otherwise
    try:
      found = int(value)
    except ValueError:
      found = lowest - 1
    if not lowest <= found <= highest:
      raise CollectionError(f"`{name}` is a number from {lowest} to {highest:,}, not {value[:50]}")
    return found
  return number('limit', default, 1, most), number('offset', 0, 0, MAX_OFFSET)
