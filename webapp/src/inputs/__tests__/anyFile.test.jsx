/**
 * What people say of whole inputs, whatever their format, and of the lines of texts (AboutInput.jsx, TextInput.jsx), with the keyboard only.
 * Monaco isn't there: a stand-in keeps the cursor and the selection.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/anyFile
 */
import { useEffect, useState } from 'react';
import { screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';

import { renderWithProviders } from '../../test-utils';
import { toaster } from '../../toaster';
import { InputViewer } from '../InputViewer';
import { annotations_badge } from '../InputsPage';

const monaco = vi.hoisted(() => ({ editor: null, decorations: [] }));
vi.mock('../../components/MonacoEditor', () => ({
  preloadMonaco: () => {},
  default: function Monaco({ value, editorDidMount }) {
    useEffect(() => {
      let at = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };
      let heard = () => {};
      const nothing = () => ({ dispose: () => {} });
      const select = (selection, source) => {
        at = selection;
        heard({ source, selection: { ...selection, selectionStartLineNumber: selection.startLineNumber, isEmpty: () => selection.startLineNumber === selection.endLineNumber && selection.startColumn === selection.endColumn } });
      };
      monaco.editor = {
        createDecorationsCollection: () => ({ set: list => { monaco.decorations = list; }, clear: () => {} }),
        getScrollTop: () => 0, setScrollTop: () => {}, getContentHeight: () => 400, getTopForLineNumber: line => line * 20, getLayoutInfo: () => ({ height: 400, contentLeft: 60 }),
        onDidScrollChange: nothing, onDidLayoutChange: nothing, onDidContentSizeChange: nothing, onMouseDown: nothing, onMouseUp: nothing, onMouseMove: nothing, onMouseLeave: nothing,
        onDidChangeCursorSelection: listener => { heard = listener; return nothing(); },
        getPosition: () => ({ lineNumber: at.endLineNumber, column: at.endColumn }),
        setPosition: ({ lineNumber: line }) => select({ startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 }, 'api'),
        setSelection: s => { at = { ...at, endLineNumber: s.positionLineNumber }; },
        revealLine: () => {}, revealLinesInCenter: () => {}, revealLinesInCenterIfOutsideViewport: () => {}, focus: () => {}, getAction: () => null,
        // what the mouse does
        drag: (from, to) => select({ startLineNumber: from, startColumn: 3, endLineNumber: to, endColumn: 2 }, 'mouse'),
        find: line => select({ startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 3 }, 'api'),
      };
      editorDidMount(monaco.editor, { languages: {} });
      // oxlint-disable-next-line react/exhaustive-deps
    }, []);
    return <pre>{value}</pre>;
  },
}));

const alice = { is_logged: true, user_id: 1, user_name: 'alice', full_name: 'Alice A' };
const mine = { id: 2, name: 'review', description: '', visibility: 'everyone', project: null, editors: 'creator', mine: true, can_edit: true, can_share: true, created_by: { id: 1, full_name: 'Alice A' }, archived: false, inherited: false };
const bobs = { ...mine, id: 3, name: 'triage', mine: false, can_edit: false, can_share: false, created_by: { id: 2, full_name: 'Bob B' } };
const text = 'boot\nframe 1\noverheating\nframe 2\nstopped\n';
const file = (id, path, fields) => ({ id, database: '/data', path, name: path.split('/').at(-1), runs: 1, ...fields });
const folder = id => file(id, `night/${id}`, { is_folder: true, files: [] });
const log = file(5, 'logs/device.log', { file_url: '/s/data/logs/device.log', size: text.length });

// Keeps what it's sent
const serve = (inputs, annotations = {}, labels = ['good', 'bad']) => {
  const calls = [];
  let next = 100;
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const method = init.method ?? 'GET', body = init.body ? JSON.parse(init.body) : undefined;
    const [path] = url.split('?'), id = Number(path.split('/')[4]);
    if (method !== 'GET') calls.push({ method, path, body });
    const all = Object.values(annotations).flat();
    const answer = () => {
      if (path.startsWith('/s/')) return text;
      if (path === '/api/v1/annotation-sets') return { sets: [mine], can_create: true, own_set_name: 'alice/annotations' };
      if (path.endsWith('/labels')) return { labels: labels.map((label, i) => ({ label, count: 9 - i })) };
      if (path.startsWith('/api/v1/inputs/') && path.endsWith('/annotations')) {
        annotations[id] ??= [];
        if (method === 'GET') return { annotations: annotations[id], sets: [mine, bobs], image_width: null, image_height: null };
        annotations[id].push({ id: next++, input_id: id, set_id: 2, labels: [], description: '', version: 1, can_edit: true, created_by: { id: 1, full_name: 'Alice A' }, ...body });
        return annotations[id].at(-1);
      }
      if (path.startsWith('/api/v1/annotations/')) {
        const current = all.find(a => a.id === id), list = annotations[current.input_id];
        const { version: _version, project: _project, region, ...said } = body ?? {};
        const changed = { ...current, ...said, region: region ? { ...current.region, ...region } : current.region, version: current.version + 1 };
        if (method === 'DELETE') list.splice(list.indexOf(current), 1);
        else list[list.indexOf(current)] = changed;
        return changed;
      }
      return { ...inputs.find(input => input.id === id), runs: [] };
    };
    const data = answer();
    return new Response(typeof data === 'string' ? data : JSON.stringify(data), { status: 200, headers: { 'Content-Type': typeof data === 'string' ? 'text/plain' : 'application/json' } });
  }));
  return { calls, annotations };
};

const Viewer = ({ inputs }) => {
  const [index, setIndex] = useState(0);
  return <InputViewer project="p" count={inputs.length} item_at={i => inputs[i]} index={index} onIndexChange={setIndex} onClose={() => {}}/>;
};
const open = async (inputs, annotations, labels) => {
  const server = serve(inputs, annotations, labels);
  renderWithProviders(<Viewer inputs={inputs}/>, { user: alice, siteConfig: {} });
  await screen.findByRole('button', { name: /^Nothing to mark/ });
  return server;
};
const dialog = () => screen.getByRole('dialog');
const press = (key, more) => fireEvent.keyDown(document.activeElement === document.body ? dialog() : document.activeElement, { key, ...more });
const said = annotations => (annotations ?? []).map(a => [a.region, a.labels.join()]);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(toaster.show).mockClear();
});

describe('what people say of a whole input', () => {
  test('a folder: the keys are its labels, then the next one; twice takes it back', async () => {
    const { annotations } = await open([folder(1), folder(2)]);
    await screen.findByText('Label the folder');
    press('1');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'good']]));
    press('2');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'good,bad']]));
    press('ArrowRight');
    await screen.findByText('2 of 2');
    await waitFor(() => expect(annotations[2]).toBeDefined());
    await screen.findByText('Not annotated');
    press('1');
    await waitFor(() => expect(said(annotations[2])).toEqual([[null, 'good']]));
    // the last label goes with the annotation: nothing is said anymore
    press('1');
    await waitFor(() => expect(annotations[2]).toEqual([]));
    press('z', { ctrlKey: false });
    expect(said(annotations[1])).toEqual([[null, 'good,bad']]);
  });

  test('two keys before the server answers: one annotation', async () => {
    const { calls, annotations } = await open([folder(1)]);
    await screen.findByText('Label the folder');
    act(() => { press('1'); press('2'); });
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'good,bad']]));
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });

  test('T, a label, Enter: the keys are the viewer\'s again, and 1-9 stay for the file until Esc', async () => {
    const { annotations } = await open([log]);
    await screen.findByText('6 lines');
    press('t');
    const field = screen.getByRole('combobox', { name: 'Label the file' });
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: 'night, noisy' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(dialog()).toHaveFocus();
    await waitFor(() => expect(said(annotations[5])).toEqual([[null, 'night,noisy']]));
    const about = screen.getByRole('region', { name: 'About this file' });
    expect(within(about).getByRole('button', { name: 'Label the file with the keys' })).toHaveAttribute('aria-pressed', 'true');
    press('Escape');
    expect(within(about).getByRole('button', { name: 'Label the file with the keys' })).toHaveAttribute('aria-pressed', 'false');
    // a description alone is said too
    fireEvent.click(within(about).getByRole('button', { name: 'Describe' }));
    const why = within(about).getByRole('textbox', { name: 'Description' });
    expect(why).toHaveFocus();
    fireEvent.change(why, { target: { value: 'Rain on the lens' } });
    fireEvent.blur(why);
    await waitFor(() => expect(annotations[5][0]).toMatchObject({ description: 'Rain on the lens', labels: ['night', 'noisy'] }));
  });

  test('N: someone looked, and found nothing. Seen in the header; not on a key', async () => {
    const { annotations } = await open([folder(1)], {}, ['nothing to mark', 'good']);
    expect(await screen.findByText('Not annotated')).toBeInTheDocument();
    press('n');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'nothing to mark']]));
    expect(within(dialog()).getByTitle('Alice A looked, and found nothing to mark')).toBeInTheDocument();
    // the most used label isn't the key 1
    press('1');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'nothing to mark,good']]));
    expect(within(dialog()).queryByTitle(/found nothing to mark$/)).not.toBeInTheDocument();
    expect(within(dialog()).getByText('1 annotation')).toBeInTheDocument();
    press('n');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'good']]));
  });

  test("the others' : who said what, read-only", async () => {
    await open([folder(1)], { 1: [{ id: 9, set_id: 3, input_id: 1, region: null, labels: ['sharp'], description: 'By the sea', version: 1, can_edit: false, created_by: { id: 2, full_name: 'Bob B' } }] });
    const others = await screen.findByRole('list', { name: 'What others say of the folder' });
    expect(others).toHaveTextContent('sharp');
    expect(others).toHaveTextContent('Bob B · triage');
    fireEvent.click(within(others).getByRole('button'));
    expect(screen.getByRole('region', { name: 'Selected annotation' })).toHaveTextContent('Only Bob B edits triage.');
  });

  test('its tile: a tick for nothing to mark, else how many', () => {
    const { rerender } = renderWithProviders(annotations_badge({ annotations: 1, whole_labels: ['nothing to mark'] }));
    expect(screen.getByTitle('Someone looked at it, and found nothing to mark')).toBeInTheDocument();
    rerender(annotations_badge({ annotations: 2, whole_labels: ['nothing to mark'] }));
    expect(screen.getByTitle('2 annotations in the sets shown')).toBeInTheDocument();
    // bug: a tick next to "bad"
    rerender(annotations_badge({ annotations: 1, whole_labels: ['bad', 'nothing to mark'] }));
    expect(screen.getByTitle('1 annotation in the sets shown')).toBeInTheDocument();
  });
});

describe('lines of a text', () => {
  const ready = async (annotations, labels) => {
    const server = await open([log], annotations, labels);
    await screen.findByText('6 lines');
    return server;
  };
  const lines = (first_line, last_line, quote) => ({ type: 'lines', first_line, last_line, quote });

  test('dragged over: a button next to them, or R, then the label', async () => {
    const { annotations } = await ready();
    act(() => monaco.editor.drag(2, 3));
    expect(screen.getByRole('button', { name: /^Annotate lines 2–3/ })).toBeInTheDocument();
    press('r');
    const field = await screen.findByRole('combobox', { name: 'Label' });
    fireEvent.change(field, { target: { value: 'heat' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(said(annotations[5])).toEqual([[lines(2, 3, 'frame 1\noverheating'), 'heat']]));
    expect(screen.getByRole('region', { name: 'Annotations 1' })).toHaveTextContent('lines 2–3');
  });

  test('Shift and the arrows pick lines, a label\'s key marks them; Alt and the arrows move them, with their quote', async () => {
    const { annotations } = await ready();
    press('ArrowDown', { shiftKey: true });
    press('ArrowDown', { shiftKey: true });
    press('2');
    await waitFor(() => expect(said(annotations[5])).toEqual([[lines(1, 2, 'boot\nframe 1'), 'bad']]));
    // the arrows alone only read
    press('ArrowDown');
    press('ArrowDown', { altKey: true });
    press('ArrowDown', { altKey: true, shiftKey: true });
    await waitFor(() => expect(annotations[5][0].region).toEqual(lines(2, 4, 'frame 1\noverheating\nframe 2')));
  });

  test('R without lines says how; what Find found isn\'t picked; the keys are the file\'s meanwhile', async () => {
    const { annotations } = await ready();
    act(() => monaco.editor.find(3));
    expect(screen.queryByRole('button', { name: /^Annotate/ })).not.toBeInTheDocument();
    press('r');
    expect(await screen.findByText(/^Select lines first/)).toBeInTheDocument();
    press('1');
    await waitFor(() => expect(said(annotations[5])).toEqual([[null, 'good']]));
  });

  test('the file changed since: said, and moved to where the lines are now', async () => {
    const { annotations } = await ready({ 5: [{ id: 9, set_id: 2, input_id: 5, region: lines(1, 1, 'overheating'), labels: ['heat'], description: '', version: 1, can_edit: true, created_by: { id: 1 } }] });
    await waitFor(() => expect(JSON.stringify(monaco.decorations)).toContain('heat · the file changed since'));
    press(']');
    fireEvent.click(await screen.findByRole('button', { name: 'Move it to line 3' }));
    await waitFor(() => expect(annotations[5][0].region).toEqual(lines(3, 3, 'overheating')));
    // typed
    const last = screen.getByRole('textbox', { name: 'last line' });
    fireEvent.change(last, { target: { value: '60' } });
    fireEvent.keyDown(last, { key: 'Enter' });
    expect(await screen.findByText('The file has 6 lines')).toBeInTheDocument();
  });

  // bug: a small size, read before the log grew, had all of it downloaded
  test('its start only is asked for, whatever its size was; an empty file says it is', async () => {
    await ready();
    const asked = fetch.mock.calls.find(([url]) => url.startsWith('/s/'))[1].headers;
    expect(new Headers(asked).get('range')).toBe('bytes=0-5242879');
    cleanup();
    serve([log]);
    const answers = fetch.getMockImplementation();
    fetch.mockImplementation((url, init) => url.startsWith('/s/') ? Promise.resolve(new Response('', { status: 416 })) : answers(url, init));
    renderWithProviders(<Viewer inputs={[log]}/>, { user: alice, siteConfig: {} });
    expect(await screen.findByText('An empty file')).toBeInTheDocument();
  });
});
