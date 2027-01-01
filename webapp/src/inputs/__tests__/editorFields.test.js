// What the viewer's components read of the annotation editor is there: a field renamed or misspelled shows as nothing, that no other test sees.
// Components aren't checked by `npm run typecheck`, as most of their props have no type: here, only what has the editor's (useAnnotationEditor.js).
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const FILES = ['useAnnotationEditor.js', 'InputViewer.jsx', 'AnnotationsPanel.jsx', 'RegionLabel.jsx', 'AboutInput.jsx', 'annotationFields.jsx'];
// no such field in a group, or a component that isn't given a group it uses
const no_field = /error TS(2339|2551): .* on type '\{/, no_group = /error TS(2739|2741): .*'Pick</;

it('the components of the viewer read fields that the editor has', async () => {
  const config = path.join(import.meta.dirname, 'editorFields.tsconfig.json');
  // (it finds errors: others, that we leave)
  const said = await promisify(execFile)('npx', ['tsc', '-p', config, '--pretty', 'false'], { maxBuffer: 2 ** 26 }).catch(error => error);
  expect(said.code).toBeGreaterThan(0);
  const errors = said.stdout.split('\n').filter(line => FILES.some(name => line.startsWith(`src/inputs/${name}(`)));
  expect(errors.length).toBeGreaterThan(0);
  expect(errors.filter(error => no_field.test(error) || no_group.test(error))).toEqual([]);
}, 120_000);
