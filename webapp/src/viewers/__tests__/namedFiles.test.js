import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

import { option_file, refusal, resolve_file, shown_location, with_answer } from '../namedFiles';

const { buckets, cases } = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../../../tests/fixtures/file-references.json'), 'utf8'));
const run = (test_input_database, test_input_path) => ({ test_input_database, test_input_path });

describe('the files that options name', () => {
  // the server reads the same cases: backend/tests/test_named_files.py
  it.each(cases)('$file, for $shown and the input $database $input', ({ file, shown, parts, database, input, run: run_path, server, problem }) => {
    const named = resolve_file(file, { output: run(database, input), path: shown, parts, buckets });
    const detail = named.problem?.detail;
    // a few of its words are enough
    expect({ run: named.run_path, server: named.file, problem: problem && detail?.includes(problem) ? problem : detail }).toEqual({ run: run_path, server, problem });
    // what is asked to /s/ says the same path, once decoded
    expect(named.file && decodeURIComponent(`${named.dir_url}/${encodeURIComponent(named.name)}`)).toBe(server && `/s${server}`);
  });

  it('names nothing without a name, or with the file shown', () => {
    for (const nothing of [undefined, null, '', '  ', 3, true, ['a.png'], { path: 'a.png' }, './', '/'])
      expect(resolve_file(nothing, { path: 'out/0001.png' })).toBeNull();
    for (const itself of ['{dir}/{name}', 'out/{name}', './out//0001.png'])
      expect(resolve_file(itself, { path: 'out/0001.png' })).toBeNull();
  });

  it('keeps a name that is good for every run: what links and picks have', () => {
    const context = { output: run('/data', '1.raw'), path: 'out/a.png' };
    // the same file name in each run
    expect(resolve_file('gt/{name}', context).id).toBe('gt/a.png');
    // each run has its own
    expect(resolve_file('gt/{input.stem}.png', context)).toMatchObject({ id: 'gt/{input.stem}.png', run_path: 'gt/1.png' });
    expect(resolve_file(' {input.dir}/gt/{input.stem}.png ', context)).toMatchObject({ id: '{input.dir}/gt/{input.stem}.png', file: '/data/gt/1.png', label: 'gt/1.png' });
    expect(resolve_file('input', context)).toMatchObject({ id: 'input', label: 'input' });
    expect(resolve_file('reference', context)).toMatchObject({ is_reference: true });
  });

  it('reads the braces it knows once: the others, and those of names, stay', () => {
    expect(resolve_file('gt/{camera}.png', { path: 'a.png' }).run_path).toBe('gt/{camera}.png');
    expect(resolve_file('gt/{name}', { path: '{stem}.png' }).run_path).toBe('gt/{stem}.png');
    expect(resolve_file('gt/{constructor}.png', { path: 'a.png' }).run_path).toBe('gt/{constructor}.png');
    // {name} is the file's, also when the path has a part called :name
    expect(resolve_file('gt/{name}', { path: 'x/out.png', parts: { name: 'x' } }).run_path).toBe('gt/out.png');
  });

  it("still reads a / before the name of a run's file", () => {
    expect(resolve_file('/gt/a.png', { path: 'a.png', manifest: { 'gt/a.png': {} } })).toMatchObject({ run_path: 'gt/a.png' });
    expect(resolve_file('/gt/a.png', { path: 'a.png', manifest: {} })).toMatchObject({ file: '/gt/a.png' });
  });

  it("waits to know the project's buckets, and says when the server reads no folder", () => {
    expect(resolve_file('s3://b/a.png', { buckets: undefined })).toMatchObject({ loading: true });
    const on_runners = resolve_file('{input.dir}/gt/{input.name}', { output: run('/data', 'a.png'), reads_folders: false });
    expect(on_runners.problem.detail).toContain('on the machines that run');
    expect(on_runners.problem.title).toMatch(/^\/data\/gt\/a\.png: /);
    // the page says which file it couldn't read, not how it's written
    expect(resolve_file('s3://other/gt/{input.stem}.png', { output: { test_input_database: '/data', test_input_path: '1.jpg' }, buckets: [] }).label).toBe('gt/1.png');
    // it's in a bucket already: no advice to put it in one
    expect(resolve_file('s3://other/a.png', { buckets: [] }).problem.title).not.toContain('keep it in a bucket');
    expect(resolve_file('s3://b/x/a.png', { buckets: ['s3://b/x/'], reads_folders: false }).file).toBe('/qaboard-bucket-inputs/b/x/a.png');
  });

  it('says which file it looked for, and why it has none', () => {
    const named = resolve_file('s3://b/x/a.png', { buckets: ['s3://b/x/'] });
    expect(shown_location(named.file)).toBe('s3://b/x/a.png');
    expect(with_answer(named, 404).problem).toMatchObject({ detail: 'it isn’t there', title: 's3://b/x/a.png: it isn’t there.' });
    // servers hide the files of projects people can't see
    expect(with_answer(named, 404, false).problem.detail).toContain('sign in');
    expect(with_answer(named, 403).problem.detail).toContain('can’t read it');
    expect(with_answer(named, 401).problem.detail).toContain('sign in');
    for (const status of [200, undefined]) expect(with_answer(named, status)).toBe(named);
    expect(with_answer(null, 404)).toBeNull();
  });
});

describe('the files that viewers download, like path_groundtruth', () => {
  const output = { ...run('/data/set', 'a b/0001.pcd'), output_dir_url: '/s/runs/1' };
  const file = (reference, manifest) => option_file(resolve_file(reference, { output, path: 'out/map.pcd', manifest }), output, manifest);

  it('have a URL, or say why not', () => {
    expect(file('out/map.truth.pcd')).toEqual({ url: '/s/runs/1/out/map.truth.pcd', path: 'out/map.truth.pcd' });
    expect(file('{dir}/{stem}.truth.pcd', { 'out/map.truth.pcd': {} })).toMatchObject({ url: '/s/runs/1/out/map.truth.pcd' });
    expect(file('truth #1.pcd').url).toBe('/s/runs/1/truth%20%231.pcd');
    expect(file('truth.pcd', { 'out/map.pcd': {} })).toEqual({ path: 'truth.pcd', missing: 'truth.pcd: this run doesn’t have it.' });
    expect(file('{input.dir}/{input.stem}.truth.pcd', {})).toEqual({ url: '/s/data/set/a%20b/0001.truth.pcd', path: '/data/set/a b/0001.truth.pcd', file: '/data/set/a b/0001.truth.pcd' });
    expect(file('s3://team/truth.pcd').missing).toBeUndefined();
    for (const nothing of [undefined, '', 'reference']) expect(file(nothing)).toEqual({});
  });

  it('say what the server answered, for those outside of the run', () => {
    // the advice is for the hover: most of the time, the run just has none
    const { short, title } = refusal(file('/data/truth.pcd'), 404);
    expect(short).toBe('/data/truth.pcd: it isn’t there.');
    expect(title).toMatch(/^\/data\/truth\.pcd: it isn’t there\. QA-Board reads/);
    expect(refusal(file('/data/truth.pcd'), 500)).toBeUndefined();
    expect(refusal(file('truth.pcd'), 404)).toBeUndefined();
  });
});
