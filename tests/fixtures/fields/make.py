# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy==2.2.6"]
# ///
"""
Writes the files of numbers in tests/fixtures/fields/, as the usual libraries write them, and expected.json: what these
libraries read in them, which the web app's viewer of fields must read too (webapp/src/viewers/fields/).
Run it again after changing it: uv run tests/fixtures/fields/make.py
"""
import json
from pathlib import Path

import numpy as np

here = Path(__file__).resolve().parent
expected = {}

# each value says where it is: row 2, column 3 is 23
rows, columns = 4, 5
ramp = np.arange(rows)[:, None] * 10 + np.arange(columns)[None, :]


def numbers(values):
  return [None if np.isnan(v) else float(v) if np.isfinite(v) else str(v) for v in np.asarray(values, dtype=np.float64).ravel()]


def expect(name, planes, **more):
  """planes: [{variable, at, values}], rows from the top of the screen"""
  expected[name] = {
    'planes': [{'variable': variable, 'at': at, 'shape': list(values.shape), 'values': numbers(values)} for variable, at, values in planes],
    **more,
  }


def save_npy(name, array, planes=None, **more):
  np.save(here / name, array)
  expect(name, planes or [('', [], array)], datatype=array.dtype.name, **more)


for dtype in ['<f4', '>f4', '<f8', '>f8', '<f2', '>f2', '|i1', '|u1', '<i2', '>i2', '<u2', '>i4', '<u4', '<i8', '>u8']:
  values = ramp.astype(dtype)
  if values.dtype.kind == 'f':
    values = values / values.dtype.type(4)
    values[1, 2], values[0, 0], values[3, 4] = np.nan, np.inf, -np.inf
    values = values.astype(dtype)
  save_npy(f'numpy.{values.dtype.name}.{"big" if dtype[0] == ">" else "little"}.npy', values)
save_npy('numpy.bool.npy', ramp % 2 == 0)
save_npy('numpy.fortran.npy', np.asfortranarray(ramp.astype('<f4')))
stack = (np.arange(3)[:, None, None] * 100 + ramp).astype('<f4')
save_npy('numpy.stack.npy', stack, [('', [i], stack[i]) for i in range(3)])
save_npy('numpy.stack.fortran.npy', np.asfortranarray(stack), [('', [i], stack[i]) for i in range(3)])
deep = (np.arange(2)[:, None, None, None] * 1000 + stack).astype('>i2')
save_npy('numpy.deep.npy', deep, [('', [1, 2], deep[1, 2]), ('', [0, 1], deep[0, 1])])
channels = np.arange(6 * 7 * 3).reshape(6, 7, 3).astype('u1')
save_npy('numpy.channels.npy', channels, [('', [c], channels[..., c]) for c in range(3)])
waves = (ramp + 1j * ramp[::-1]).astype('<c8')
save_npy('numpy.complex.npy', waves, [('magnitude', [], np.abs(waves)), ('real part', [], waves.real), ('imaginary part', [], waves.imag)])

with np.errstate(all='ignore'):
  np.savez(here / 'numpy.npz', pressure=ramp.astype('<f4'), speed=stack)
  np.savez_compressed(here / 'numpy.compressed.npz', pressure=ramp.astype('<f4'), speed=stack, name=np.array('run 3'))
for name in ['numpy.npz', 'numpy.compressed.npz']:
  expect(name, [('pressure', [], ramp), ('speed', [2], stack[2])], datatype='float32')

# what the viewer refuses
np.save(here / 'refused.objects.npy', np.array([[{}, 1]], dtype=object))
np.save(here / 'refused.records.npy', np.zeros((2, 2), dtype=[('u', '<f4'), ('v', '<f4')]))
np.save(here / 'refused.one_dimension.npy', np.arange(4.0))
np.save(here / 'refused.text.npy', np.array([['a', 'b']]))

(here / 'expected.json').write_text(json.dumps(expected, separators=(',', ':')).replace('"numpy', '\n"numpy') + '\n')
