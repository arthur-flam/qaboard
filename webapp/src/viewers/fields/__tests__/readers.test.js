// The files the viewer reads, compared with what the usual libraries read in them: tests/fixtures/fields/ (make.py writes
// the files, and expected.json)
import fs from 'node:fs';
import path from 'node:path';

import { NOT_A_FIELD, open_field } from '../readers';

const folder = path.join(import.meta.dirname, '../../../../../tests/fixtures/fields');
const read = name => new Uint8Array(fs.readFileSync(path.join(folder, name))).slice().buffer;
const expected = JSON.parse(fs.readFileSync(path.join(folder, 'expected.json'), 'utf8'));
const numbers = data => Array.from(data, v => (v !== v ? null : Number.isFinite(v) ? v : v > 0 ? 'inf' : '-inf'));

const close = value => (typeof value === 'number' ? expect.closeTo(value, 4) : value);

describe('open_field', () => {
  it.each(Object.keys(expected))('reads %s', async name => {
    const want = expected[name];
    const file = await open_field(read(name));
    expect(want.datatype ?? file.variables[0].datatype).toBe(file.variables[0].datatype);
    for (const { variable: wanted, at, shape, values } of want.planes) {
      const variable = file.variables.find(({ name: found }) => found === wanted);
      expect(variable, `the variable ${wanted}`).toBeDefined();
      expect([variable.height, variable.width]).toEqual(shape);
      const { data } = await variable.read(at);
      expect(numbers(data)).toEqual(values.map(close));
    }
  });

  it.each([
    ['refused.objects.npy', /Python objects \(pickle\)/],
    ['refused.records.npy', /named fields/],
    ['refused.one_dimension.npy', /1 dimension, \(4,\)/],
    ['refused.text.npy', /text/],
  ])('says why it refuses %s', async (name, message) => {
    await expect(open_field(read(name))).rejects.toThrow(message);
  });

  it('shows the other arrays of a .npz, and says which it leaves', async () => {
    const { variables, refused } = await open_field(read('numpy.compressed.npz'));
    expect(variables.map(({ name }) => name)).toEqual(['pressure', 'speed']);
    expect(refused).toEqual([expect.stringMatching(/^name: /)]);
  });

  it('says when a file is cut, or is something else', async () => {
    await expect(open_field(read('numpy.float32.little.npy').slice(0, 150))).rejects.toThrow(/The file is cut/);
    await expect(open_field(new TextEncoder().encode('<html>').buffer)).rejects.toThrow(NOT_A_FIELD);
  });
});
