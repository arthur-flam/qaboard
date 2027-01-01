/**
 * What people say of whole inputs, whatever their format, and of the lines of texts (AboutInput.jsx, TextInput.jsx), with the keyboard only.
 * Monaco isn't there: a stand-in keeps the cursor and the selection.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/anyFile
 */
import { useEffect, useState } from 'react';
import { screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';

import { renderWithProviders } from '../../test-utils';
import { toaster } from '../../toaster';
import { usePrefsStore } from '../../stores/prefs';
import { InputViewer } from '../InputViewer';
import { annotations_badge } from '../page';
import { AskedSet } from '../pageSets';
import { draw_into_own } from '../annotationsPage/useSetActions';
import './viewerCode';

const monaco = vi.hoisted(() => ({ editor: null, decorations: [] }));
// `decorations`: those of all the collections
const collection = vi.hoisted(() => monaco => {
  let own = [];
  const set = list => { monaco.decorations = [...monaco.decorations.filter(one => !own.includes(one)), ...list]; own = list; };
  return { set, clear: () => set([]) };
});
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
        createDecorationsCollection: () => collection(monaco),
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

// Keeps what it's sent. `labels`: of all sets, or {id: [...]}. `sets_here`: those the inputs' annotations are in. `last`: the annotations they made last. `slow`: {input id: a promise its annotations wait for}
const serve = (inputs, annotations = {}, labels = ['good', 'bad'], { sets = [mine], sets_here, last = [], slow = {} } = {}) => {
  const calls = [];
  let next = 100;
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const method = init.method ?? 'GET', body = init.body ? JSON.parse(init.body) : undefined;
    const [path] = url.split('?'), id = Number(path.split('/')[4]);
    if (method !== 'GET') calls.push({ method, path, body });
    const all = Object.values(annotations).flat();
    if (method === 'GET' && path.endsWith('/annotations')) await slow[id];
    const answer = () => {
      if (path.startsWith('/s/')) return text;
      if (path === '/api/v1/annotation-sets') return { sets, can_create: true, own_set_name: 'alice/annotations' };
      if (path === '/api/v1/annotations') return { annotations: last, sets, total: last.length };
      if (path.startsWith('/api/v1/annotation-sets/') && method === 'PATCH') return Object.assign(sets.find(set => set.id === id), { labels: body.labels });
      if (path.endsWith('/labels')) return { labels: (Array.isArray(labels) ? labels : labels[id] ?? []).map((label, i) => ({ label, count: 9 - i })) };
      if (path.startsWith('/api/v1/inputs/') && path.endsWith('/annotations')) {
        annotations[id] ??= [];
        if (method === 'GET') return { annotations: annotations[id], sets: sets_here ?? [sets[0], bobs], image_width: null, image_height: null };
        // without a set, it makes theirs
        if (!body.set && sets_here && ![...sets, ...sets_here].some(set => set.id === 2)) sets_here.push({ ...mine, name: 'alice/annotations' });
        annotations[id].push({ id: next++, input_id: id, labels: [], description: '', version: 1, can_edit: true, created_by: { id: 1, full_name: 'Alice A' }, ...body, set_id: body.set ?? 2 });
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

// `of_set`: the set of the page's address
const Viewer = ({ inputs, annotation, of_set }) => {
  const [index, setIndex] = useState(0);
  return <AskedSet value={of_set}><InputViewer project="p" count={inputs.length} item_at={i => inputs[i]} index={index} onIndexChange={setIndex} onClose={() => {}} linked={annotation}/></AskedSet>;
};
const open = async (inputs, annotations, labels, more) => {
  const server = serve(inputs, annotations, labels, more);
  renderWithProviders(<Viewer inputs={inputs} of_set={more?.of_set}/>, { user: alice, siteConfig: {} });
  await screen.findByRole('button', { name: /^Nothing to mark/ });
  return server;
};
const dialog = () => screen.getByRole('dialog');
const press = (key, more) => fireEvent.keyDown(document.activeElement === document.body ? dialog() : document.activeElement, { key, ...more });
const said = annotations => (annotations ?? []).map(a => [a.region, a.labels.join()]);

// the prefs are kept from a test to the next: these start without a choice
const forget = () => usePrefsStore.setState({ annotationDrawInto: {}, annotationLabels: {} });

afterEach(() => {
  cleanup();
  forget();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(toaster.show).mockClear();
});

describe('what people say of a whole input', () => {
  test('a folder: the keys are its labels, one in place of the other, two with Shift; twice takes it back', async () => {
    const { annotations } = await open([folder(1), folder(2)]);
    await screen.findByText('Label the folder');
    press('1');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'good']]));
    press('2');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'bad']]));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'good']]));
    press('@', { code: 'Digit2', shiftKey: true });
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
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'bad']]));
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(1);
  });

  test('T, a label, Enter: the keys are the viewer\'s again, and 1-9 stay for the file until Esc', async () => {
    const { annotations } = await open([log]);
    await screen.findByText('5 lines');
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
  });

  test('a description is said too, once people leave it', async () => {
    const { annotations } = await open([log], { 5: [{ id: 9, set_id: 2, input_id: 5, region: null, type: 'whole', labels: ['night', 'noisy'], version: 1, can_edit: true, created_by: { id: 1, full_name: 'Alice A' } }] }, undefined, { sets_here: [mine] });
    const about = await screen.findByRole('region', { name: 'About this file' });
    fireEvent.click(await within(about).findByRole('button', { name: 'Describe' }));
    const why = within(about).getByRole('textbox', { name: 'Description' });
    expect(why).toHaveFocus();
    fireEvent.change(why, { target: { value: 'Rain on the lens' } });
    fireEvent.blur(why);
    await waitFor(() => expect(annotations[5][0]).toMatchObject({ description: 'Rain on the lens', labels: ['night', 'noisy'] }));
  });

  // (jsdom says the page has no focus while it moves from an element to another: a browser doesn't)
  test.each([
    ['Esc: nothing', 'zzz', ['Escape'], []],
    ['Enter: once', 'zzz', ['Enter'], ['zzz']],
    ['a suggestion: not what was typed to find it', 'ne', ['Enter'], ['needs-work']],
    ['left for something else: what was typed', 'zzz', [], ['zzz']],
  ])('leaving the field. %s', async (_, typed, keys, expected) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { calls } = await open([log], {}, ['needs-work', 'nearly-good']);
    await screen.findByText('5 lines');
    press('t');
    const field = screen.getByRole('combobox', { name: 'Label the file' });
    fireEvent.change(field, { target: { value: typed } });
    await screen.findByRole('option', { name: /^New label/ });
    if (typed === 'ne') {
      await screen.findByRole('option', { name: /^needs-work/ });
      const marked = () => document.getElementById(field.getAttribute('aria-activedescendant')).textContent;
      for (let i = 0; i < 3 && !marked().startsWith('needs-work'); i++) press('ArrowDown');
    }
    keys.forEach(key => press(key));
    if (keys.length === 0) act(() => dialog().focus());
    expect(dialog()).toHaveFocus();
    expect(field).toHaveValue('');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(calls.map(call => [call.method, call.body.labels])).toEqual(expected.length ? [['POST', expected]] : []);
  });

  test('a description, then Esc: saved once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { calls } = await open([log]);
    await screen.findByText('5 lines');
    fireEvent.click(screen.getByRole('button', { name: 'Describe' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: 'Rain on the lens' } });
    press('Escape');
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(calls.map(call => [call.method, call.body.description])).toEqual([['POST', 'Rain on the lens']]);
  });

  test('N: someone looked, and found nothing. Seen in the header; not on a key', async () => {
    const { annotations } = await open([folder(1)], {}, ['nothing to mark', 'good']);
    expect(await screen.findByText('Not annotated')).toBeInTheDocument();
    press('n');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'nothing to mark']]));
    expect(within(dialog()).getByTitle('Alice A looked, and found nothing to mark')).toBeInTheDocument();
    // the most used label isn't the key 1
    press('1');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'good']]));
    expect(within(dialog()).queryByTitle(/found nothing to mark$/)).not.toBeInTheDocument();
    expect(within(dialog()).getByText('1 annotation')).toBeInTheDocument();
    press('n');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'nothing to mark']]));
    press('n');
    await waitFor(() => expect(annotations[1]).toEqual([]));
  });

  test("the others' : who said what, read-only", async () => {
    await open([folder(1)], { 1: [{ id: 9, set_id: 3, input_id: 1, region: null, labels: ['sharp'], description: 'By the sea', version: 1, can_edit: false, created_by: { id: 2, full_name: 'Bob B' } }] });
    const others = await screen.findByRole('list', { name: 'What others say of the folder' });
    expect(others).toHaveTextContent('sharp');
    expect(others).toHaveTextContent('Bob B · triage');
    fireEvent.click(within(others).getByRole('button'));
    expect(screen.getByRole('region', { name: 'Selected annotation' })).toHaveTextContent('Only Bob B edits triage.');
  });

  test("an archived set of someone else isn't listed; its annotation, opened, brings it", async () => {
    const old = { ...bobs, id: 4, name: 'old', archived: true };
    const inputs = [log], annotation = { id: 9, set_id: 4, input_id: 5, region: { type: 'lines', first_line: 1, last_line: 1 }, labels: ['x'], version: 1, can_edit: false, created_by: { id: 2 } };
    serve(inputs, { 5: [annotation] });
    const answers = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => url.startsWith('/api/v1/inputs/5/annotations') ? new Response(JSON.stringify({ annotations: [annotation], sets: [old] }), { status: 200 }) : answers(url, init));
    const { rerender } = renderWithProviders(<Viewer inputs={inputs}/>, { user: alice, siteConfig: {} });
    await screen.findByRole('button', { name: /^Nothing to mark/ });
    expect(screen.queryByRole('list', { name: "Others' sets" })).not.toBeInTheDocument();
    rerender(<Viewer inputs={inputs} annotation={9}/>);
    expect(await screen.findByRole('list', { name: "Others' sets" })).toHaveTextContent('old');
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
    await screen.findByText('5 lines');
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
    expect(await screen.findByText('The file has 5 lines')).toBeInTheDocument();
  });

  test('not in UTF-8: read as Windows wrote it, which is said, and so is the quote', async () => {
    const { annotations } = serve([log]);
    const answers = fetch.getMockImplementation();
    // "café", "gêne"
    const bytes = new Uint8Array([0x63, 0x61, 0x66, 0xE9, 0x0D, 0x0A, 0x67, 0xEA, 0x6E, 0x65]);
    fetch.mockImplementation((url, init) => url.startsWith('/s/') ? Promise.resolve(new Response(bytes, { status: 200 })) : answers(url, init));
    renderWithProviders(<Viewer inputs={[log]}/>, { user: alice, siteConfig: {} });
    expect(await screen.findByText('Windows-1252')).toBeInTheDocument();
    await screen.findByText('Label the file');
    act(() => monaco.editor.drag(1, 2));
    press('1');
    await waitFor(() => expect(said(annotations[5])).toEqual([[lines(1, 2, 'café\ngêne'), 'good']]));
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
    // known to be empty: not asked for, browsers log the error
    cleanup();
    serve([{ ...log, size: 0 }]);
    renderWithProviders(<Viewer inputs={[log]}/>, { user: alice, siteConfig: {} });
    expect(await screen.findByText('An empty file')).toBeInTheDocument();
    expect(fetch.mock.calls.filter(([url]) => url.startsWith('/s/'))).toEqual([]);
  });
});

describe('keys pressed before the answers', () => {
  // [folders, a function that lets the second one's annotations come]
  const slowly = async () => {
    let come;
    const slow = { 2: new Promise(resolve => { come = resolve; }) };
    const server = await open([folder(1), folder(2), folder(3)], {}, undefined, { slow });
    await screen.findByText('Label the folder');
    return { ...server, come: () => act(async () => { come(); }) };
  };

  test('to the next one, then a digit: it waits for it, then rates it', async () => {
    const { annotations, come } = await slowly();
    press('ArrowRight');
    await screen.findByText('2 of 3');
    press('2');
    expect(await screen.findByText(/^Loading. You typed/)).toHaveTextContent('Loading. You typed 2, done once it’s there');
    expect(annotations[2] ?? []).toEqual([]);
    await come();
    await waitFor(() => expect(said(annotations[2])).toEqual([[null, 'bad']]));
    expect(annotations[1] ?? []).toEqual([]);
  });

  test("a label after T isn't shortcuts; what comes next is for the next one", async () => {
    const { annotations, come } = await slowly();
    press('ArrowRight');
    await screen.findByText('2 of 3');
    for (const key of ['t', ...'nk-work', 'Enter', 'ArrowRight', '1']) press(key);
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
    await come();
    await screen.findByText('3 of 3');
    await waitFor(() => expect(said(annotations[3])).toEqual([[null, 'good']]));
    expect(said(annotations[2])).toEqual([[null, 'nk-work']]);
    expect(annotations[1] ?? []).toEqual([]);
  });

  test('a label not entered yet goes on in the field; Esc forgets what waits', async () => {
    const { annotations, come } = await slowly();
    press('ArrowRight');
    await screen.findByText('2 of 3');
    press('n');
    press('Escape');
    for (const key of ['t', ...'nig', 'Backspace']) press(key);
    await come();
    const field = await screen.findByRole('combobox', { name: 'Label the folder' });
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue('ni');
    expect(annotations[2]).toEqual([]);
  });
});

describe('skimming: several keys before the page shows the next input', () => {
  const inputs = [1, 2, 3, 4, 5, 6, 7, 8].map(folder);
  // `asked`: what the page was. It follows when `follow` is called, or `late` ms after. `loaded`: how many are, 2 more around the one shown
  const Page = ({ asked, late = 20, first = 0, loaded = inputs.length, follows = true }) => {
    const [index, setIndex] = useState(first);
    const [known, setKnown] = useState(loaded);
    if (known < index + 3) setTimeout(() => setKnown(index + 3), late);
    const item_at = i => i < known ? inputs[i] : undefined;
    return <InputViewer project="p" count={inputs.length} item_at={item_at} index={index} onClose={() => {}} onIndexChange={to => {
      asked.push(to);
      if (follows && item_at(to)) setTimeout(() => setIndex(to), late);
    }}/>;
  };
  const skim = async ({ user = alice, annotations, ...page } = {}) => {
    const server = serve(inputs, annotations), asked = [];
    renderWithProviders(<Page asked={asked} {...page}/>, { user, siteConfig: {} });
    await screen.findByText(`${(page.first ?? 0) + 1} of 8`);
    if (user.is_logged) await screen.findByRole('button', { name: /^Nothing to mark/ });
    return { ...server, asked };
  };
  // in one go: nothing renders between them
  const at_once = (...keys) => act(() => { for (const key of keys) press(key); });
  const settled = async () => {
    // (what's set during an `act` shows after it)
    // oxlint-disable-next-line no-await-in-loop
    for (let n = 0; n < 8; n++) await act(() => new Promise(resolve => { setTimeout(resolve, 25); }));
  };
  const signed_out = { is_logged: false };

  test.each([
    ['PageDown', 0, '4 of 8'], ['PageUp', 6, '4 of 8'], ['j', 0, '4 of 8'], ['k', 6, '4 of 8'], ['ArrowRight', 0, '4 of 8'], ['ArrowLeft', 6, '4 of 8'],
  ])('%s three times: each counts, signed in or not', async (key, first, then) => {
    for (const user of [alice, signed_out]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await skim({ user, first });
      at_once(key, key, key);
      // oxlint-disable-next-line no-await-in-loop
      await screen.findByText(then);
      // oxlint-disable-next-line no-await-in-loop
      await settled();
      expect(screen.getByText(then)).toBeInTheDocument();
      cleanup();
    }
  });

  test('the buttons too; back and forth; not past the last one', async () => {
    await skim();
    act(() => { for (let n = 0; n < 3; n++) screen.getByRole('button', { name: 'Next input' }).click(); });
    await screen.findByText('4 of 8');
    at_once('PageDown', 'PageDown', 'PageUp');
    await screen.findByText('5 of 8');
    await settled();
    at_once('PageDown', 'PageUp');
    await settled();
    expect(screen.getByText('5 of 8')).toBeInTheDocument();
    at_once(...Array(9).fill('PageDown'), 'PageUp');
    await screen.findByText('7 of 8');
  });

  test('held, the page is asked for one at a time', async () => {
    const { asked } = await skim({ follows: false });
    for (let n = 0; n < 5; n++) at_once('PageDown');
    expect(asked).toEqual([1]);
  });

  test("further than what's loaded: once it is", async () => {
    const { asked } = await skim({ loaded: 3 });
    at_once(...Array(6).fill('PageDown'));
    await screen.findByText('7 of 8');
    expect(asked.at(-1)).toBe(6);
  });

  test('what comes next is for the one they stop at, never for those on the way', async () => {
    const { annotations } = await skim();
    at_once('1', 'PageDown', 'PageDown', 'PageDown', '2');
    await screen.findByText('4 of 8');
    await waitFor(() => expect(said(annotations[4])).toEqual([[null, 'bad']]));
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'good']]));
    expect([2, 3, 5].flatMap(id => annotations[id] ?? [])).toEqual([]);
  });

  test('a label being typed is saved where it was, and the next keys are for the next one', async () => {
    const { annotations } = await skim();
    press('t');
    const field = await screen.findByRole('combobox', { name: 'Label the folder' });
    fireEvent.change(field, { target: { value: 'blurry' } });
    act(() => { for (const key of ['PageDown', 'PageDown', '2']) press(key); });
    await screen.findByText('3 of 8');
    await waitFor(() => expect(said(annotations[3])).toEqual([[null, 'bad']]));
    expect(said(annotations[1])).toEqual([[null, 'blurry']]);
    expect(annotations[2] ?? []).toEqual([]);
  });

  test('Next, clicked while keys wait: after them', async () => {
    let come;
    const slow = { 2: new Promise(resolve => { come = resolve; }) };
    const { annotations } = await open(inputs, {}, undefined, { slow });
    press('PageDown');
    await screen.findByText('2 of 8');
    press('2');
    fireEvent.click(screen.getByRole('button', { name: 'Next input' }));
    await act(async () => { come(); });
    await screen.findByText('3 of 8');
    await waitFor(() => expect(said(annotations[2])).toEqual([[null, 'bad']]));
    await settled();
    expect(annotations[3] ?? []).toEqual([]);
  });
});

describe('whose labels the keys have', () => {
  const other = { ...mine, id: 4, name: 'severity' };
  const whole = { id: 9, set_id: 4, input_id: 5, region: null, type: 'whole', labels: ['minor'], version: 1, can_edit: true, created_by: { id: 1, full_name: 'Alice A' } };

  // bug: 300 ms after the popover closed, its button took the focus: the end of the label was shortcuts
  test('chosen, then Esc and T: the field keeps the focus', async () => {
    await open([folder(1)]);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose the labels on the keys 1 to 9' }));
    const form = await waitFor(() => {
      const field = document.getElementById('qa-label-keys-input');
      expect(field).toHaveFocus();
      return field;
    });
    fireEvent.keyDown(form, { key: 'Escape' });
    act(() => dialog().focus());
    press('t');
    const field = await screen.findByRole('combobox', { name: 'Label the folder' });
    expect(field).toHaveFocus();
    await waitFor(() => expect(form).not.toBeInTheDocument());
    await act(() => new Promise(resolve => { setTimeout(resolve, 400); }));
    expect(field).toHaveFocus();
  });

  test('those the set declares, for everyone; edited for everyone', async () => {
    const declared = { ...mine, labels: ['ok', 'broken'] };
    const { annotations, calls } = await open([folder(1)], {}, ['good', 'bad'], { sets: [declared] });
    const keys = screen.getByRole('group', { name: 'Labels on the keys 1 to 9' });
    await within(keys).findByRole('button', { name: /ok$/ });
    press('2');
    await waitFor(() => expect(said(annotations[1])).toEqual([[null, 'broken']]));
    fireEvent.click(within(keys).getByRole('button', { name: 'Choose the labels on the keys 1 to 9' }));
    const field = await screen.findByLabelText('Labels of review');
    await waitFor(() => expect(field).toHaveFocus());
    // for the popover, not the viewer
    fireEvent.keyDown(field.closest('.bp6-popover'), { key: 'n' });
    fireEvent.keyDown(field.closest('.bp6-popover'), { key: '1' });
    fireEvent.change(field, { target: { value: 'blurry' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(calls.find(call => call.path === '/api/v1/annotation-sets/2')?.body).toEqual({ labels: ['ok', 'broken', 'blurry'], project: 'p' }));
    expect(said(annotations[1])).toEqual([[null, 'broken']]);
    expect(usePrefsStore.getState().annotationLabels).toEqual({});
  });

  test("something said of the file in another set, selected: its keys, and it's the one that changes", async () => {
    usePrefsStore.setState({ annotationDrawInto: { p: '2' } });
    const { annotations } = await open([log], { 5: [{ ...whole }] }, { 2: ['good', 'bad'], 4: ['minor', 'major'] }, { sets: [mine, other], sets_here: [other] });
    fireEvent.click(within(await screen.findByRole('list', { name: 'What others say of the file' })).getByRole('button'));
    await screen.findByText('Label the one selected');
    expect(await screen.findByText(/label the one selected$/)).toBeInTheDocument();
    press('2');
    await waitFor(() => expect(said(annotations[5])).toEqual([[null, 'major']]));
    // on its set's keys, not on those of the one they write in
    expect(usePrefsStore.getState().annotationLabels['2']).toBeUndefined();
  });

  test('without a choice yet: theirs used on this kind of file, else their own by default. Never the first of their sets', async () => {
    const sounds = { ...mine, id: 6, name: 'audio/events' }, tickets = { ...mine, id: 7, name: 'tickets' };
    const made = (set_id, path) => ({ id: set_id, set_id, input_id: 1, input: { id: 1, path }, region: null, labels: ['x'], version: 1 });
    await open([log], {}, undefined, { sets: [sounds, tickets], sets_here: [], last: [made(6, 'a.wav'), made(7, 'b.log')] });
    expect(await screen.findByRole('combobox', { name: 'Save in' })).toHaveDisplayValue('tickets');
    cleanup();
    await open([log], {}, undefined, { sets: [sounds, tickets], sets_here: [], last: [made(6, 'a.wav')] });
    expect(await screen.findByRole('combobox', { name: 'Save in' })).toHaveDisplayValue('alice/annotations');
  });

  test('the one they wrote in last is for other files: said, with the one that fits, until they choose', async () => {
    const sounds = { ...mine, id: 6, name: 'audio/events' }, tickets = { ...mine, id: 7, name: 'tickets' };
    const made = (set_id, path) => ({ id: set_id, set_id, input_id: 1, input: { id: 1, path }, region: null, labels: ['x'], version: 1 });
    usePrefsStore.setState({ annotationDrawInto: { p: '6' } });
    await open([log], {}, undefined, { sets: [sounds, tickets], sets_here: [], last: [made(6, 'a.wav'), made(7, 'b.log')] });
    const save_in = await screen.findByRole('combobox', { name: 'Save in' });
    expect(save_in).toHaveDisplayValue('audio/events');
    expect(screen.getByText(/only you edit it/)).toBeInTheDocument();
    const said = await screen.findByText(/nothing of yours is in it on this kind of file/);
    expect(said).toHaveTextContent('You wrote in audio/events last, on sounds');
    fireEvent.click(within(said).getByRole('button', { name: 'Save in tickets' }));
    expect(save_in).toHaveDisplayValue('tickets');
    expect(screen.queryByText(/nothing of yours/)).toBe(null);
    // chosen: it's theirs for this too
    fireEvent.change(save_in, { target: { value: '6' } });
    expect(save_in).toHaveDisplayValue('audio/events');
    expect(screen.queryByText(/nothing of yours/)).toBe(null);
  });

  test.each([
    ['it has annotations of this file', '6', ['audio/events'], [[6, 'a.wav']], []],
    ["they didn't choose it", undefined, [], [[8, 'a.wav']], []],
    ['none fits better', '8', [], [[8, 'a.wav'], [6, 'b.wav']], ['Keep it']],
  ])('the one they write in is for other files: %s', async (_, chosen, here, last, buttons) => {
    const sets = [{ ...mine, id: 6, name: 'audio/events' }, { ...mine, id: 8, name: 'alice/annotations' }];
    usePrefsStore.setState({ annotationDrawInto: chosen ? { p: chosen } : {} });
    await open([log], {}, undefined, {
      sets, sets_here: sets.filter(({ name }) => here.includes(name)), last: last.map(([set_id, path], i) => ({ id: i, set_id, input_id: 1, input: { id: 1, path }, region: null, labels: ['x'], version: 1 })),
    });
    expect(await screen.findByRole('combobox', { name: 'Save in' })).toHaveDisplayValue(chosen === '6' ? 'audio/events' : 'alice/annotations');
    const offered = () => screen.queryAllByText(/nothing of yours is in it/).flatMap(said => within(said).getAllByRole('button').map(button => button.textContent));
    await waitFor(() => expect(offered()).toEqual(buttons));
  });

  describe('a page about one set', () => {
    const sounds = { ...mine, id: 6, name: 'audio/events' }, tickets = { ...mine, id: 7, public_id: 'tttttttttttttttt', name: 'tickets' };
    const last = [6, 7].map(set_id => ({ id: set_id, set_id, input_id: 1, input: { id: 1, path: 'b.log' }, region: null, labels: ['x'], version: 1 }));
    const save_in = () => screen.findByRole('combobox', { name: 'Save in' });

    test('what people mark goes in it, not in the one they used last, until they pick another', async () => {
      usePrefsStore.setState({ annotationDrawInto: { p: '6' } });
      const { calls } = await open([log], {}, undefined, { sets: [sounds, tickets], sets_here: [], last, of_set: tickets.public_id });
      expect(await save_in()).toHaveDisplayValue('tickets');
      // looking isn't choosing
      expect(usePrefsStore.getState().annotationDrawInto.p).toBe('6');
      fireEvent.click(screen.getByRole('button', { name: /^Nothing to mark/ }));
      await waitFor(() => expect(calls.find(call => call.method === 'POST')?.body.set).toBe(7));
      fireEvent.change(await save_in(), { target: { value: '6' } });
      expect(await save_in()).toHaveDisplayValue('audio/events');
    });

    test("someone else's: they're told where it goes", async () => {
      usePrefsStore.setState({ annotationDrawInto: { p: '7' } });
      await open([log], {}, undefined, { sets: [tickets], sets_here: [bobs], of_set: '3' });
      expect(await screen.findByText('Only Bob B edits triage: what you mark goes in tickets')).toBeInTheDocument();
      expect(await save_in()).toHaveDisplayValue('tickets');
    });

    // bug: it went in a set of theirs for something else, that they used last on this kind of file
    test('they asked for their own: it is made with the first one', async () => {
      draw_into_own('p');
      const { calls } = await open([log], {}, undefined, { sets: [sounds, tickets], sets_here: [], last, of_set: '3' });
      expect(await save_in()).toHaveDisplayValue('alice/annotations');
      fireEvent.click(screen.getByRole('button', { name: /^Nothing to mark/ }));
      await waitFor(() => expect(calls.find(call => call.method === 'POST')).toBeTruthy());
      expect(calls.find(call => call.method === 'POST').body.set).toBe(undefined);
      cleanup();
      // they have it: the same
      draw_into_own('p');
      await open([log], {}, undefined, { sets: [sounds, { ...mine, id: 8, name: 'alice/annotations' }], sets_here: [], last, of_set: '3' });
      expect(await save_in()).toHaveValue('8');
    });
  });
});
