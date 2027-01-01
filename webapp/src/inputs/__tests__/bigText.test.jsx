/**
 * Texts too large to show whole, and the curves over a CSV's lines (TextInput.jsx, TableCurves.jsx). Monaco isn't there: a stand-in keeps the cursor.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/bigText
 */
import { useEffect } from 'react';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';

import { renderWithProviders } from '../../test-utils';
import { usePrefsStore } from '../../stores/prefs';
import { TextInput } from '../TextInput';

const monaco = vi.hoisted(() => ({ props: null, find: null, position: 1, decorations: [] }));
// `decorations`: those of all the collections
const collection = vi.hoisted(() => monaco => {
  let own = [];
  const set = list => { monaco.decorations = [...monaco.decorations.filter(one => !own.includes(one)), ...list]; own = list; };
  return { set, clear: () => set([]) };
});
vi.mock('../../components/MonacoEditor', () => ({
  preloadMonaco: () => {},
  default: function Monaco(props) {
    monaco.props = props;
    const { editorDidMount } = props;
    useEffect(() => {
      const nothing = () => ({ dispose: () => {} });
      let tell = () => {};
      const state = { onFindReplaceStateChange: listener => { tell = listener; return nothing(); } };
      monaco.find = (searchString, matchesCount) => { Object.assign(state, { isRevealed: true, searchString, matchesCount }); tell(); };
      editorDidMount({
        createDecorationsCollection: () => collection(monaco), getContribution: () => ({ getState: () => state }),
        getScrollTop: () => 0, setScrollTop: () => {}, getContentHeight: () => 400, getTopForLineNumber: () => 20, getLayoutInfo: () => ({ height: 400, contentLeft: 60 }),
        onDidScrollChange: nothing, onDidLayoutChange: nothing, onDidContentSizeChange: nothing, onMouseDown: nothing, onMouseUp: nothing, onMouseMove: nothing, onMouseLeave: nothing,
        onDidChangeCursorSelection: nothing, getPosition: () => ({ lineNumber: monaco.position, column: 1 }), setPosition: ({ lineNumber }) => { monaco.position = lineNumber; },
        setSelection: s => { monaco.position = s.positionLineNumber; }, revealLine: () => {}, revealLinesInCenter: () => {}, revealLinesInCenterIfOutsideViewport: () => {}, focus: () => {}, getAction: () => null,
      }, { languages: {} });
      // oxlint-disable-next-line react/exhaustive-deps
    }, []);
    return null;
  },
}));

const count = 120000;
const lines = Array.from({ length: count }, (_, i) => `${String(i + 1).padStart(6, '0')} ${i + 1 === 119991 ? 'ERROR' : 'INFO'} ${'x'.repeat(80)}`);
const big = new TextEncoder().encode(`${lines.join('\n')}\n`);
const serve = bytes => vi.stubGlobal('fetch', vi.fn(async (url, { headers }) => {
  const [, from, to] = /bytes=(\d+)-(\d+)/.exec(new Headers(headers).get('range')).map(Number);
  if (from >= bytes.length) return new Response('', { status: 416 });
  const part = bytes.slice(from, to + 1);
  return new Response(part, { status: 206, headers: { 'Content-Range': `bytes ${from}-${from + part.length - 1}/${bytes.length}` } });
}));
const press = (key, more) => fireEvent.keyDown(document.body, { key, ...more });
const number = n => n.toLocaleString('en');
// what the editor numbers its line `line`
const numbered = line => { const { lineNumbers } = monaco.props.options; return typeof lineNumbers === 'function' ? lineNumbers(line) : String(line); };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  usePrefsStore.setState({ textCurves: null });
});

describe('a log that is too large to show', () => {
  const open = async editing => {
    serve(big);
    const view = renderWithProviders(<TextInput url="/s/big.log" name="big.log" editing={{ onRegionSelect: () => {}, onRegionCreate: () => {}, ...editing }}/>, {});
    await screen.findByText(/^The first [\d,]+ lines$/);
    return view;
  };

  test('its end: the lines have their numbers, and are annotated with them', async () => {
    const onRegionCreate = vi.fn(), onMedia = vi.fn();
    await open({ onRegionCreate, onMedia });
    expect(onMedia).toHaveBeenLastCalledWith(expect.objectContaining({ truncated: true, offset: 0 }));
    press('End');
    expect(await screen.findByText(new RegExp(`^Lines [\\d,]+ to ${number(count)} of ${number(count)}$`))).toBeInTheDocument();
    await waitFor(() => expect(numbered(monaco.position)).toBe(String(count)));
    // the last one, then up to the one before
    press('ArrowDown', { shiftKey: true });
    press('ArrowUp', { shiftKey: true });
    expect(screen.getByRole('button', { name: /^Annotate lines 119999–120000/ })).toBeInTheDocument();
    press('r');
    expect(onRegionCreate).toHaveBeenCalledWith({ type: 'lines', first_line: 119999, last_line: 120000, quote: lines.slice(-2).join('\n') }, undefined);
    expect(onMedia).toHaveBeenLastCalledWith(expect.objectContaining({ truncated: false, total: count }));
    press('Home');
    expect(await screen.findByText(`The first ${number(Number(/first ([\d,]+)/.exec(screen.getByText(/^The first/).textContent)[1].replace(',', '')))} lines of ${number(count)}`)).toBeInTheDocument();
  });

  test('Find says what it searched, and searches the rest', async () => {
    await open();
    act(() => monaco.find('error', 0));
    const status = screen.getByText(/^Not in the first [\d,]+ lines/);
    fireEvent.click(screen.getByRole('button', { name: 'Search the rest' }));
    await waitFor(() => expect(numbered(monaco.position)).toBe('119991'));
    expect(status).not.toHaveTextContent('Not in the first');
    act(() => monaco.find('fatal', 0));
    fireEvent.click(screen.getByRole('button', { name: 'Search the rest' }));
    expect(await screen.findByText('Nowhere in the file')).toBeInTheDocument();
    // something else: not searched yet
    act(() => monaco.find('INFO', 12));
    expect(screen.getByText(/^Only searched in lines/)).toBeInTheDocument();
  });

  test('an annotation further down, selected in the panel: its part shows', async () => {
    const region = { id: 7, type: 'lines', first_line: 119991, last_line: 119992, label: 'broken', color: '#f00', quote: lines.slice(119990, 119992).join('\n') };
    const { rerender } = await open({ editableRegions: [region] });
    expect(screen.getByText('1 annotation further down')).toBeInTheDocument();
    expect(monaco.decorations).toEqual([]);
    rerender(<TextInput url="/s/big.log" name="big.log" editing={{ editableRegions: [region], selectedRegion: 7, onRegionSelect: () => {} }}/>);
    await waitFor(() => expect(numbered(monaco.decorations[0].range.startLineNumber)).toBe('119991'));
    // the same lines as those marked
    expect(JSON.stringify(monaco.decorations)).not.toContain('the file changed since');
  });

  test('pointing at a region marks it, and leaves the marks of the others as they are', async () => {
    const regions = [7, 8].map(id => ({ id, type: 'lines', first_line: id, last_line: id + 1, label: 'x', color: '#f00', quote: lines.slice(id - 1, id + 1).join('\n') }));
    const { rerender } = await open({ editableRegions: regions });
    await waitFor(() => expect(monaco.decorations).toHaveLength(4));
    const before = monaco.decorations;
    const point_at = hoveredRegion => rerender(<TextInput url="/s/big.log" name="big.log" editing={{ editableRegions: regions, hoveredRegion }}/>);
    point_at(8);
    expect(monaco.decorations).toHaveLength(5);
    before.forEach((mark, i) => expect(monaco.decorations[i]).toBe(mark));
    expect(monaco.decorations[4]).toMatchObject({ range: { startLineNumber: 8, endLineNumber: 9 }, options: { className: expect.stringContaining('hovered') } });
    point_at(null);
    expect(monaco.decorations).toEqual(before);
  });
});

describe('lines moved with the keys, and the text changes before they are saved', () => {
  const region = { id: 7, type: 'lines', first_line: 10, last_line: 11, label: 'x', color: '#f00', quote: lines.slice(9, 11).join('\n') };
  const moved = { first_line: 11, last_line: 12, quote: lines.slice(10, 12).join('\n') };
  const open = async () => {
    serve(big);
    const onRegionChange = vi.fn();
    const view = renderWithProviders(<TextInput url="/s/big.log" name="big.log" editing={{ editableRegions: [region], selectedRegion: 7, onRegionSelect: () => {}, onRegionCreate: () => {}, onRegionChange }}/>, {});
    await screen.findByText(/^The first [\d,]+ lines$/);
    press('ArrowDown', { altKey: true });
    return { ...view, onRegionChange };
  };

  test.each(['Next lines', 'Go to the end'])('%s', async name => {
    const { onRegionChange } = await open();
    fireEvent.click(screen.getByRole('button', { name }));
    await screen.findByText(/^Lines /);
    expect(onRegionChange.mock.calls).toEqual([[7, expect.objectContaining(moved)]]);
  });

  test('another version of the file: with the lines they saw', async () => {
    const { onRegionChange, queryClient } = await open();
    serve(new TextEncoder().encode(`new\n${lines.join('\n')}\n`));
    await act(() => queryClient.refetchQueries());
    await waitFor(() => expect(monaco.props.value).toMatch(/^new/));
    expect(onRegionChange.mock.calls).toEqual([[7, expect.objectContaining(moved)]]);
  });

  test('the viewer closes', async () => {
    const { onRegionChange, unmount } = await open();
    unmount();
    expect(onRegionChange.mock.calls).toEqual([[7, expect.objectContaining(moved)]]);
  });
});

test('an empty file: no line to mark', async () => {
  serve(new Uint8Array());
  const onMedia = vi.fn();
  renderWithProviders(<TextInput url="/s/empty.log" name="empty.log" editing={{ onMedia }}/>, {});
  expect(await screen.findByText('An empty file')).toBeInTheDocument();
  expect(screen.getByText('It has no lines to mark. You can still label the file.')).toBeInTheDocument();
  expect(onMedia).toHaveBeenCalledWith(expect.objectContaining({ lines: [] }));
});

describe('curves over a CSV', () => {
  // 101 lines, 1 to 101, of 10 pixels
  const imu = ['t,ax', ...Array.from({ length: 100 }, (_, i) => `${i / 100},${i > 40 && i < 50 ? 9 : 0}`)].join('\n');
  const editing = { onRegionSelect: vi.fn(), onRegionCreate: vi.fn(), editableRegions: [{ id: 7, first_line: 42, last_line: 51, label: 'burst', color: '#f00' }] };
  const open = async (text = imu) => {
    serve(new TextEncoder().encode(text));
    renderWithProviders(<TextInput url="/s/imu.csv" name="imu.csv" editing={editing}/>, {});
    const area = await screen.findByRole('img', { name: /^The columns as curves/ });
    area.getBoundingClientRect = () => ({ left: 0, width: 1010 });
    return area;
  };
  const at = (area, type, x) => fireEvent[type](area, { clientX: x, button: 0, pointerId: 1 });

  test('a drag selects its lines; a click on an annotation selects it; elsewhere goes to the line', async () => {
    const area = await open();
    at(area, 'pointerDown', 105);
    at(area, 'pointerMove', 195);
    expect(screen.getByText('line 20 · t 0.18')).toBeInTheDocument();
    at(area, 'pointerUp', 195);
    expect(screen.getByRole('button', { name: /^Annotate lines 11–20/ })).toBeInTheDocument();
    at(area, 'pointerDown', 455);
    at(area, 'pointerUp', 455);
    expect(editing.onRegionSelect).toHaveBeenLastCalledWith(7);
    at(area, 'pointerDown', 905);
    at(area, 'pointerUp', 905);
    expect(monaco.position).toBe(91);
  });

  test('hidden with a button, and it stays so', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Curves', pressed: true }));
    expect(screen.queryByRole('img', { name: /^The columns as curves/ })).not.toBeInTheDocument();
    expect(usePrefsStore.getState().textCurves).toBe(false);
  });
});
