"""What tells which region of an input it is, by type: qaboard/regions.py"""
import unittest

from qaboard.regions import PLACE, REGION_TYPES, TYPES, place_of, read_region, region_of
from qaboard.run_annotations import DIGEST_VERSION, digest_of

BOX, SIZE = {'x': 1, 'y': 2, 'w': 30.5, 'h': 40}, {'image_width': 100, 'image_height': 90}
REGIONS = {
  'bbox': {'type': 'bbox', **BOX, **SIZE},
  'polygon': {'type': 'polygon', 'points': [[1, 2], [31.5, 2], [20, 42]], **BOX, **SIZE},
  'long outline': {'type': 'polygon', 'points': [[i, round(i * i / 100, 2)] for i in range(900)], 'x': 0, 'y': 0, 'w': 899, 'h': 8083},
  'point': {'type': 'point', 'x': 1, 'y': 2.5, **SIZE},
  'interval': {'type': 'interval', 'start': 12.4, 'end': 15.0},
  'interval with a box': {'type': 'interval', 'start': 12.4, 'end': 15.0, **BOX},
  'lines': {'type': 'lines', 'first_line': 41, 'last_line': 46, 'quote': 'ERROR'},
  'the whole input': None,
}
# of the annotation that the run is about, of those it got
DIGESTS = {
  'bbox': ('884b1da48646159a', '63b82e797449ccae'),
  'polygon': ('7eccf571dd4f0169', '0189eff4b076fd94'),
  'long outline': ('6c683d8a33b72510', 'd6566ef4c367172e'),
  'point': ('c68c36f502b9e4c0', '599f946352636a78'),
  'interval': ('124ef5f7d17bb36c', '6670121b03137452'),
  'interval with a box': ('400aa96eaed37a97', '0b5d0a7635f80a26'),
  'lines': ('c7ae6b660c5477b8', '4def02b376f76a61'),
  'the whole input': ('b8af2818eda79ce9', '7e5031ef2dd12797'),
}


class TestRegions(unittest.TestCase):
  def test_the_digests_that_runs_saved(self):
    """Runs are redone, and not compared with their reference, when the digest of their annotations changed: a new version of qaboard gives the same. Else: DIGEST_VERSION"""
    self.assertEqual(DIGEST_VERSION, 3)
    for name, region in REGIONS.items():
      annotation = {'id': 'a', 'set': 's', 'set_id': 'x', 'labels': ['van', 'car'], 'version': 3, 'region': region, 'attributes': {'score': 0.5}, 'color': '#fff'}
      self.assertEqual((digest_of(annotation, None), digest_of(None, [annotation])), DIGESTS[name], name)
    self.assertEqual(digest_of(None, [{'labels': ['a'], 'region': region} for region in REGIONS.values()]), 'e63b7c9ecb41501d')

  def test_every_type_is_read(self):
    self.assertEqual({(region or {}).get('type') for region in REGIONS.values()} - {None}, set(REGION_TYPES))
    for name, region in REGIONS.items():
      if region:
        known = TYPES[region['type']]
        written = read_region(region)
        self.assertEqual({key: value for key, value in written.items() if key not in known.computed}, {key: region[key] for key in written if key not in known.computed}, name)
        self.assertLessEqual(set(written), {'type', *known.place}, name)
        # as scripts write it, and as it's read again
        self.assertEqual(read_region({key: value for key, value in region.items() if key in known.place and key not in known.computed}), written, name)
        self.assertEqual(read_region(written), written, name)

  def test_what_tells_which_region_it_is(self):
    self.assertEqual(set(PLACE), {'x', 'y', 'w', 'h', 'start', 'end', 'points', 'first_line', 'last_line'})
    self.assertEqual(len({place_of(region) for region in REGIONS.values() if region}), len(REGIONS) - 1)
    for key, value in (('image_width', 5), ('quote', 'WARNING')):
      for region in filter(None, REGIONS.values()):
        self.assertEqual(place_of({**region, key: value}), place_of(region))
    # a box that doesn't say its type, and a type of a newer server
    self.assertEqual(place_of(BOX), place_of({'type': 'bbox', **BOX}))
    self.assertNotEqual(place_of({'type': 'rotated', **BOX}), place_of(BOX))
    self.assertNotEqual(*(place_of({'type': 'mask', **BOX, 'points': points}) for points in ([[1, 2], [3, 4]], [[1, 2], [3, 5]])))

  def test_the_longest_outline(self):
    points = [[i, i * i] for i in range(1001)]
    # its first point again isn't one more
    self.assertEqual(read_region({'points': [*points[:1000], points[0]]})['points'], points[:1000])
    with self.assertRaisesRegex(ValueError, '3 to 1,000 points: this one has 1,001'):
      read_region({'points': points})

  def test_says_what_is_wrong(self):
    points = [[0, 0], [5, 5]]
    for region, says in (({'x': 1, 'y': 2, 'w': 3}, '`h` is missing'), ({'x': 1, 'y': 2, 'w': None, 'h': None}, '`w` and `h` are missing'), ({'start': 3}, '`end` is missing'), ({'start': 3, 'end': 1}, '`end` must be after `start`'), ({'start': 3, 'end': 3}, '`end` must be after `start`'),
                         ({'start': 3, 'end': 10**400}, '`end` must be a number of seconds'), ({'start': 1, 'end': 2, 'x': 1}, '`y` and `w` and `h` are missing'), ({'points': points}, '3 to 1,000 points: this one has 2'),
                         ({'points': [[0, 0], [5, 0], [9, 0]]}, 'on a line'), ({'points': [*points, [-1, 9]]}, 'out of the picture'), ({'points': [*points, [1, 'a']]}, r'points\[2\]\[1\] must be a number'),
                         ({'points': 'a'}, 'a list of points'), ({'x': -5, 'y': 1, 'w': 1, 'h': 1}, '`x` must be 0 or more'), ({'x': 5, 'y': 1, 'w': 0, 'h': 1}, '`w` must be more than 0'),
                         ({'first_line': 1.001, 'last_line': 2}, 'whole number'), ({'first_line': 3, 'last_line': 2}, "can't be before"), ({'type': ['bbox']}, 'missing'), ({}, 'missing')):
      with self.subTest(region=region), self.assertRaisesRegex(ValueError, says):
        read_region(region)
      self.assertIsNone(region_of(region))
