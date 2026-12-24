// One way to name a file, for every option that takes one: a visualization's `target` and `compare` (images and videos),
// a run's `view.images`, the "vs" menu's picks kept in links, `path_groundtruth`, `path_labels`...
// Docs: /docs/visualizations#name-a-file. Design: docs/design/viewer-options.md.
//   input                               the run's input
//   gt/{name}                           a file of the run. {name}, {stem}, {dir}: of the file shown. {frame}: the part
//                                       called :frame in the visualization's path
//   {input.dir}/gt/{input.stem}.png     a file next to the input, wherever it is. {input.dir} is its full folder
//   s3://bucket/folder/{input.stem}.png a file in a bucket connected for the project's inputs
//   /data/gt/{input.stem}.png           a file in a folder the server reads
//   reference                           the reference's file, e.g. for a run that wants none of the above
//
// Who may read what isn't decided here: files outside of the run are asked at /s/ (and to the image server) as whoever
// looks, and the server answers for its folders and for buckets like for any other file (backend/backend/api/files.py).
// We only write their URLs, with `..` resolved like the server does: the image server's refuses paths that have some.
import { useQuery } from '@tanstack/react-query';

import { fileIsThereQuery } from '../api/queries';
import { useInputBuckets, useServerReadsFolders, useUser } from '../hooks';
import { BUCKET_INPUTS_ROOT, is_bucket_url, join_input, server_file_path, server_url } from '../utils/paths';

export const INPUT = 'input';
// the word for the reference itself
export const THE_REFERENCE = 'reference';

const split = path => {
  const slash = path.lastIndexOf('/');
  return { dir: slash === -1 ? '.' : path.slice(0, slash), name: path.slice(slash + 1) };
};
// Without its extension: 0001.png => 0001, scan.nii.gz => scan
const stem_of = name => name.replace(/(\.[^./]+)?\.(gz|bz2|xz|zst)$|\.[^.]*$/i, '');

// a/./b//../c => a/c. null when it goes above its root
const resolve_dots = path => {
  const parts = [];
  for (const part of path.split('/')) {
    if (part === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
};

// A run's input: { location, dir, name, stem, in_repository }, location: an absolute path or s3://bucket/key, but for
// those of the project's repository. null: the run has none
const input_of = output => {
  const database = String(output?.test_input_database ?? '');
  // an input can be a folder
  const path = String(output?.test_input_path ?? '').replace(/\/+$/, '');
  if (!path || path === 'PIPELINE') return null;
  const location = join_input(database, path);
  const { dir, name } = split(location);
  return { location, dir, name, stem: stem_of(name), in_repository: !database.startsWith('/') && !is_bucket_url(database) };
};

const KEEP_IN_BUCKET = 'keep it in a bucket and connect it in the project’s Admin → Storage, for “Inputs”';
const OF_THE_INPUT = /\{input\.(dir|name|stem)\}/;

// What a name is for a run. `output`: the run, `path`: its file shown, `parts`: the named parts of its path
// ({ frame: '12' }), `manifest`: the run's files, `buckets`: the project's buckets of inputs (useInputBuckets, undefined
// while we don't know), `reads_folders`: whether the server reads folders (useServerReadsFolders).
// => null when it names nothing, or the file shown, else { id, label } and one of
//   is_reference: true
//   run_path: a file of the run. It may not have it
//   file, dir_url, name: a file the server may read, its path there, its folder's URL and its name in it
//   problem: { detail, title }: why it can't be read, in a few words, and with the file we looked for
//   loading: we don't know yet
// `id`: what it's called whatever the run, as it's written, for links and picks that apply to every run.
export const resolve_file = (reference, { output, path = '', parts, manifest, buckets, reads_folders = true } = {}) => {
  if (typeof reference !== 'string' || !reference.trim()) return null;
  const id = reference.trim();
  if (id === THE_REFERENCE) return { id, label: id, is_reference: true };
  const problem = (looked_for, detail, advice = '') => ({
    id, label: label_of(id, looked_for), problem: { detail, title: `${looked_for}: ${detail}.${advice ? ` ${advice}` : ''}` },
  });

  const input = input_of(output);
  const uses_input = id === INPUT || OF_THE_INPUT.test(id);
  if (uses_input && !input) return problem(id, 'this run has no input');
  const shown = split(path);
  const values = {
    ...parts,
    name: shown.name, stem: stem_of(shown.name), dir: shown.dir,
    'input.dir': input?.dir, 'input.name': input?.name, 'input.stem': input?.stem,
  };
  const named = id === INPUT ? input.location
    : id.replace(/\{([\w.]+)\}/g, (written, key) => Object.hasOwn(values, key) && values[key] !== undefined ? values[key] : written);
  if (input?.in_repository && (id === INPUT || id.startsWith('{input.dir}')))
    return problem(named, 'QA-Board can’t read it: the input is in the project’s repository', 'To compare with it, keep the inputs in a folder the server reads or in a bucket.');

  // in a bucket
  if (is_bucket_url(named)) {
    const [, bucket, rest] = named.match(/^s3:\/\/([^/]*)\/?(.*)$/s);
    const key = resolve_dots(rest);
    if (key === null) return problem(named, 'its “..” leave the bucket');
    if (!bucket || !key) return null;
    const url = `s3://${bucket}/${key}`;
    if (buckets === undefined) return { id, label: id, loading: true };
    const file = server_file_path(url, buckets);
    return file ? server_file(id, file) : problem(url, 'QA-Board can’t read it: its bucket isn’t connected', 'A project owner connects it in the project’s Admin → Storage, for “Inputs”.');
  }
  // a file of the server. Names of the run's files could start with a / before those: they still can
  if (named.startsWith('/')) {
    const file = resolve_dots(named);
    if (file && manifest?.[file] !== undefined) return run_file(id, file, uses_input, path);
    if (file === null) return problem(named, 'its “..” go above the root');
    if (!file) return null;
    if (!reads_folders && !`/${file}`.startsWith(`${BUCKET_INPUTS_ROOT}/`))
      return problem(`/${file}`, 'QA-Board can’t read it: it’s on the machines that run', `To show it here, ${KEEP_IN_BUCKET}.`);
    return server_file(id, `/${file}`);
  }
  const run_path = resolve_dots(named);
  if (run_path === null) return problem(named, 'it’s outside of the run’s folder', 'Name files elsewhere by their full path, or from {input.dir}.');
  return run_path ? run_file(id, run_path, uses_input, path) : null;
};

// The run's files are called by their path, unless it depends on the input: then each run has its own
const run_file = (id, run_path, uses_input, path) => run_path === path ? null : { id: uses_input ? id : run_path, label: run_path, run_path };
// with its folder: the file shown often has the same name
const label_of = (id, location) => id === INPUT ? INPUT : location.split('/').slice(-2).filter(Boolean).join('/');
const server_file = (id, file) => {
  const { dir, name } = split(file);
  return { id, label: label_of(id, file), file, dir_url: server_url(dir), name };
};

// How people know a file of the server: s3://bucket/key, not the path that stands for it
export const shown_location = file => file.startsWith(`${BUCKET_INPUTS_ROOT}/`) ? `s3://${file.slice(BUCKET_INPUTS_ROOT.length + 1)}` : file;

// Whether a file outside of the run is there, asked to the server when it's used: the run's manifest says it for its own.
// => the same file, with its `problem` once we know it has one
// Servers can hide what people can't see: they answer 404 too (projects.hide_from_outsiders)
const REFUSED = {
  404: (file, signed_in) => ({ detail: signed_in ? 'it isn’t there' : 'it isn’t there, or people have to sign in to see it', advice: file.startsWith(`${BUCKET_INPUTS_ROOT}/`) ? '' : ' QA-Board reads its storage and the data folders admins add (Admin → Storage).' }),
  403: () => ({ detail: 'QA-Board can’t read it for you', advice: ' It reads its storage and the data folders admins add (Admin → Storage), and shows people the files of projects they can open.' }),
  401: () => ({ detail: 'sign in to see it', advice: '' }),
};
const refused = (file, status, signed_in = true) => {
  const { detail, advice } = REFUSED[status](file, signed_in);
  const short = `${shown_location(file)}: ${detail}.`;
  return { detail, short, title: `${short}${advice}` };
};
export const with_answer = (named, status, signed_in) => named?.file && REFUSED[status] ? { ...named, problem: refused(named.file, status, signed_in) } : named;
// Until the server answers, the file is there: nearly all are, and the viewers don't show the reference for a moment first
export const useNamedFile = named => {
  const signed_in = useUser().is_logged;
  const { data } = useQuery(fileIsThereQuery(named?.file && !named.problem ? `${named.dir_url}/${encodeURIComponent(named.name)}` : undefined));
  return with_answer(named, data, signed_in);
};

// The file named by an option of the viewers that download theirs (`path_groundtruth`, `path_labels`): what to download,
// or why there is nothing to (NamedFileNote.jsx says it). {} when nothing is named, or not known yet
// => { url, path: how people know it, file? } or { path, missing }
export const option_file = (named, output, manifest) => {
  if (!named || named.is_reference || named.loading) return {};
  const { problem, run_path, file, dir_url, name } = named;
  if (problem) return { path: named.label, missing: problem.title };
  if (file) return { url: `${dir_url}/${encodeURIComponent(name)}`, path: shown_location(file), file };
  if (manifest && manifest[run_path] === undefined) return { path: run_path, missing: `${run_path}: this run doesn’t have it.` };
  return { url: output?.output_dir_url ? `${output.output_dir_url}/${run_path.split('/').map(encodeURIComponent).join('/')}` : undefined, path: run_path };
};
// ...once it was asked for: { short, title }, title: with where files can be
export const refusal = ({ file }, status, signed_in) => file && REFUSED[status] ? refused(file, status, signed_in) : undefined;
export const useOptionFile = (reference, { project, output, path, parts, manifest }) => {
  const reads_folders = useServerReadsFolders();
  const buckets = useInputBuckets(project, [reference, output?.test_input_database].find(is_bucket_url));
  return option_file(resolve_file(reference, { output, path, parts, manifest, buckets, reads_folders }), output, manifest);
};
