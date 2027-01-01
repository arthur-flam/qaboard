// The editable regions' overlay (regionEditor.jsx): drawing, moving, resizing, selecting, with a fake viewer.
import { describe, it, expect, vi } from 'vitest';
import { createRef, useState } from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';

import { RegionEditor, useHeld } from '../regionEditor';
import { Shortcuts } from '../panels';

// The image (1000x500) is drawn at half its size, from the pane's top-left corner: 1 CSS pixel is 2 image pixels
const makeSurface = () => ({
  subscribe: () => () => {},
  getTransform: () => ({ origin: { x: 0, y: 0 }, scale: 0.5 }),
  zoomAt: vi.fn(),
  panBy: vi.fn(),
});
const surface = makeSurface();
const size = { width: 1000, height: 500 };
const regions = [
  { id: 1, x: 100, y: 100, w: 100, h: 50, label: 'patch' },
  // drawn on the full-size input, twice as large as the image shown
  { id: 2, x: 1200, y: 400, w: 200, h: 100, label: 'halo', imageWidth: 2000, imageHeight: 1000 },
  { id: 3, x: 600, y: 300, w: 50, h: 50, label: 'theirs', readOnly: true },
];

// at: points of the page
const down = (element, [x, y], more) => fireEvent.pointerDown(element, { button: 0, clientX: x, clientY: y, pointerId: 1, ...more });
const move = (element, [x, y], more) => fireEvent.pointerMove(element, { clientX: x, clientY: y, pointerId: 1, ...more });
const up = (element, [x, y], more) => fireEvent.pointerUp(element, { button: 0, clientX: x, clientY: y, pointerId: 1, ...more });
const drag = (element, from, to, then = element, more = {}) => {
  down(element, from, more);
  move(then, to, { buttons: 1, ...more });
  up(then, to, more);
};
const click = (element, at, more = {}) => { down(element, at, more); up(element, at, more); };

const setup = (props = {}) => {
  const callbacks = { onSelect: vi.fn(), onCreate: vi.fn(), onChange: vi.fn() };
  const element = more => <RegionEditor
    surface={surface}
    regions={regions}
    selected={null}
    size={size}
    drawing={false}
    canEdit={region => !region.readOnly}
    {...callbacks}
    {...props}
    {...more}
  />;
  const view = render(element());
  return { ...callbacks, ...view, rerender: more => view.rerender(element(more)), editor: screen.getByTestId('qiv-region-editor') };
};

describe('editable regions', () => {
  it('draws a rectangle by dragging, in the pixels of the image shown', () => {
    const { editor, onCreate } = setup({ drawing: true });
    fireEvent.pointerDown(editor, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(editor, { clientX: 40, clientY: 25, pointerId: 1 });
    // the size shows while drawing
    expect(screen.getByText('60×30 at (20, 20)')).toBeTruthy();
    fireEvent.pointerMove(editor, { clientX: 60, clientY: 35, pointerId: 1 });
    fireEvent.pointerUp(editor, { clientX: 60, clientY: 35, pointerId: 1 });
    expect(onCreate).toHaveBeenCalledWith({ x: 20, y: 20, w: 100, h: 50, imageWidth: 1000, imageHeight: 500 });
  });

  it("stops at the image's edges, and a click while drawing selects the region there", () => {
    const { editor, onCreate, onSelect } = setup({ drawing: true });
    fireEvent.pointerDown(editor, { button: 0, clientX: 490, clientY: 240, pointerId: 1 });
    fireEvent.pointerMove(editor, { clientX: 900, clientY: 900, pointerId: 1 });
    fireEvent.pointerUp(editor, { clientX: 900, clientY: 900, pointerId: 1 });
    expect(onCreate).toHaveBeenLastCalledWith({ x: 980, y: 480, w: 20, h: 20, imageWidth: 1000, imageHeight: 500 });
    // less than 3 pixels: a click, on the region at (120, 110)
    fireEvent.pointerDown(editor, { button: 0, clientX: 60, clientY: 55, pointerId: 1 });
    fireEvent.pointerMove(editor, { clientX: 61, clientY: 55, pointerId: 1 });
    fireEvent.pointerUp(editor, { clientX: 61, clientY: 55, pointerId: 1 });
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it('while drawing, a drag draws wherever it starts: in the selected region, on a label (bug: it moved the last box)', () => {
    const { container, editor, onCreate, onChange, onSelect } = setup({ drawing: true, selected: 1 });
    // only the handles of the selected region take the pointer
    expect(container.querySelector('.qiv-edit-body')).toBeNull();
    expect(container.querySelector('.qiv-edit-side')).toBeNull();
    drag(screen.getByText('patch'), [60, 60], [110, 90], editor);
    expect(onCreate).toHaveBeenCalledWith({ x: 120, y: 120, w: 100, h: 60, imageWidth: 1000, imageHeight: 500 });
    expect(onChange).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    // the region just drawn is adjusted by its handles
    drag(container.querySelector('[data-handle="se"]'), [100, 75], [110, 80]);
    expect(onChange).toHaveBeenCalledWith(1, { x: 100, y: 100, w: 120, h: 60 }, { reason: 'resize' });
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('moves the selected region by dragging it, in whole pixels', () => {
    const { container, onChange } = setup({ selected: 1 });
    const body = container.querySelector('.qiv-edit-body');
    expect(body.style.left).toBe('50px');
    fireEvent.pointerDown(body, { button: 0, clientX: 60, clientY: 60, pointerId: 1 });
    fireEvent.pointerMove(body, { clientX: 70.3, clientY: 55, pointerId: 1 });
    fireEvent.pointerUp(body, { clientX: 70.3, clientY: 55, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(1, { x: 121, y: 90, w: 100, h: 50 }, { reason: 'move' });
  });

  it('resizes it by its handles, and leaves it when nothing changed', () => {
    const { container, onChange } = setup({ selected: 1 });
    // 50x25 pixels on screen: no room in the middle of its short sides, but they're dragged too, all along
    expect([...container.querySelectorAll('.qiv-edit-handle')].map(h => h.dataset.handle)).toEqual(['nw', 'n', 'ne', 'se', 's', 'sw']);
    expect(container.querySelectorAll('.qiv-edit-side')).toHaveLength(4);
    const handle = container.querySelector('[data-handle="se"]');
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, clientY: 75, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 110, clientY: 80, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 110, clientY: 80, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(1, { x: 100, y: 100, w: 120, h: 60 }, { reason: 'resize' });
    const west = container.querySelector('[data-side="w"]');
    fireEvent.pointerDown(west, { button: 0, clientX: 50, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(west, { clientX: 50, clientY: 60, pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('edits regions of an image of another size in their own pixels', () => {
    const { container, onChange } = setup({ selected: 2 });
    const body = container.querySelector('.qiv-edit-body');
    // 2000 px wide, shown at 1000, drawn at half: a quarter. 25 px high: a bit more to grab
    expect([body.style.left, body.style.top, body.style.width, body.style.height]).toEqual(['300px', '97.5px', '50px', '30px']);
    fireEvent.pointerDown(body, { button: 0, clientX: 310, clientY: 110, pointerId: 1 });
    fireEvent.pointerMove(body, { clientX: 320, clientY: 110, pointerId: 1 });
    fireEvent.pointerUp(body, { clientX: 320, clientY: 110, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(2, { x: 1240, y: 400, w: 200, h: 100 }, { reason: 'move' });
  });

  it('shows read-only regions without handles; their labels select them', () => {
    const { container, onSelect } = setup({ selected: 3 });
    expect(container.querySelector('.qiv-edit-body')).toBeNull();
    fireEvent.click(screen.getByText('patch'));
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it('shows a draft (e.g. moved with the arrows) instead of the region', () => {
    const { container } = setup({ selected: 1, draft: { id: 1, rect: { x: 110, y: 100, w: 100, h: 50 } } });
    expect(container.querySelector('.qiv-edit-body').style.left).toBe('55px');
  });

  it('puts a drag back with Esc', () => {
    const { container, onChange } = setup({ selected: 1 });
    const body = container.querySelector('.qiv-edit-body');
    fireEvent.pointerDown(body, { button: 0, clientX: 60, clientY: 60, pointerId: 1 });
    fireEvent.pointerMove(body, { clientX: 90, clientY: 60, pointerId: 1 });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(body, { clientX: 90, clientY: 60, pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector('.qiv-edit-body').style.left).toBe('50px');
  });

  it('a region gets its id from the server while it is dragged: the drag goes on', () => {
    const { container, editor, onChange, rerender } = setup({ selected: 1 });
    const { x, y, w, h } = regions.find(r => r.id === 1);
    const from = [(x + w / 2) / 2, (y + h / 2) / 2], to = [from[0] + 10, from[1]];
    down(container.querySelector('.qiv-edit-body'), from);
    move(editor, to, { buttons: 1 });
    rerender({ regions: regions.map(r => r.id === 1 ? { ...r, id: 'saved' } : r), selected: 'saved' });
    up(editor, to);
    expect(onChange).toHaveBeenCalledExactlyOnceWith('saved', expect.objectContaining({ x: x + 20, y, w, h }), { reason: 'move' });
  });

  it('undone at once: it shows where it is, not where it was put', () => {
    const { result, rerender } = renderHook(({ list }) => useHeld(list), { initialProps: { list: [{ id: 1, x: 0, y: 0, w: 5, h: 5 }] } });
    act(() => result.current[1]({ id: 1, x: 0, y: 0, w: 5, h: 5 }, { x: 9, y: 0, w: 5, h: 5 }));
    expect(result.current[0]).not.toBeNull();
    rerender({ list: [{ id: 1, x: 9, y: 0, w: 5, h: 5 }] });
    rerender({ list: [{ id: 1, x: 0, y: 0, w: 5, h: 5 }] });
    expect(result.current[0]).toBeNull();
  });

  it('says when a drag starts: a nudge waiting to be saved is saved first, never after the drag (and over it)', () => {
    const onDragStart = vi.fn();
    // nudged with the arrows to x 110, not saved yet: the drag starts there
    const { container, onChange } = setup({ selected: 1, draft: { id: 1, rect: { x: 110, y: 100, w: 100, h: 50 } }, onDragStart });
    const body = container.querySelector('.qiv-edit-body');
    fireEvent.pointerDown(body, { button: 0, clientX: 60, clientY: 60, pointerId: 1 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerMove(body, { clientX: 70, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(body, { clientX: 70, clientY: 60, pointerId: 1 });
    expect(onChange).toHaveBeenCalledWith(1, { x: 130, y: 100, w: 100, h: 50 }, { reason: 'move' });
  });

  it('says when drawing starts too', () => {
    const onDragStart = vi.fn();
    const { editor } = setup({ drawing: true, onDragStart });
    fireEvent.pointerDown(editor, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
  });
});

describe('drawing', () => {
  it('two clicks make a region too, Esc drops it', () => {
    const { editor, onCreate, onSelect } = setup({ drawing: true, selected: 1 });
    click(editor, [200, 20]);
    // nothing there: unselected
    expect(onSelect).toHaveBeenCalledWith(null);
    move(editor, [250, 60]);
    expect(screen.getByText('100×80 at (400, 40)')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    click(editor, [300, 20]);
    expect(onCreate).not.toHaveBeenCalled();
    // too near the first click to end it
    click(editor, [301, 21]);
    expect(onCreate).not.toHaveBeenCalled();
    move(editor, [340, 40]);
    click(editor, [340, 40]);
    expect(onCreate).toHaveBeenCalledExactlyOnceWith({ x: 600, y: 40, w: 80, h: 40, imageWidth: 1000, imageHeight: 500 });
  });

  it('after a stray click, a drag draws from where it starts', () => {
    const { editor, onCreate } = setup({ drawing: true });
    click(editor, [20, 20]);
    drag(editor, [200, 20], [240, 40]);
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ x: 400, y: 40, w: 80, h: 40 }));
  });

  it('Shift draws a square, Alt from its center, also when pressed without moving', () => {
    const { editor, onCreate } = setup({ drawing: true });
    drag(editor, [200, 20], [250, 40], editor, { shiftKey: true });
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ x: 400, y: 40, w: 100, h: 100 }));
    drag(editor, [200, 100], [220, 110], editor, { altKey: true });
    expect(onCreate).toHaveBeenLastCalledWith(expect.objectContaining({ x: 360, y: 180, w: 80, h: 40 }));
    down(editor, [200, 20]);
    move(editor, [250, 40]);
    fireEvent.keyDown(window, { key: 'Shift', shiftKey: true });
    expect(screen.getByText('100×100 at (400, 40)')).toBeTruthy();
    fireEvent.keyUp(window, { key: 'Shift' });
    expect(screen.getByText('100×40 at (400, 40)')).toBeTruthy();
  });

  it('Space moves what is being drawn', () => {
    const { editor, onCreate } = setup({ drawing: true });
    down(editor, [200, 20]);
    move(editor, [250, 40]);
    fireEvent.keyDown(window, { key: ' ' });
    move(editor, [260, 50]);
    fireEvent.keyUp(window, { key: ' ' });
    up(editor, [260, 50]);
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ x: 420, y: 60, w: 100, h: 40 }));
  });

  it("a drag that's a few pixels wide is an accident", () => {
    const { editor, onCreate, onSelect } = setup({ drawing: true });
    drag(editor, [200, 20], [260, 22]);
    expect(onCreate).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('Ctrl+drag draws one without drawing, wherever it starts; without Ctrl, a drag there moves the selected region', () => {
    const { container, onCreate, onChange } = setup({ selected: 1 });
    const body = container.querySelector('.qiv-edit-body');
    drag(body, [60, 60], [110, 90], body, { ctrlKey: true });
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ x: 120, y: 120, w: 100, h: 60 }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('what is drawn stays where it is in the picture when it zooms or pans meanwhile', () => {
    let transform = { origin: { x: 0, y: 0 }, scale: 0.5 };
    let moved;
    const zooming = { ...makeSurface(), subscribe: listener => { moved = listener; return () => {}; }, getTransform: () => transform };
    const { editor, onCreate } = setup({ drawing: true, surface: zooming });
    down(editor, [100, 100]);
    move(editor, [150, 150]);
    fireEvent.wheel(editor, { deltaY: -1, clientX: 150, clientY: 150 });
    expect(zooming.zoomAt).toHaveBeenCalledWith(150, 150, 1);
    // twice as large, around the pointer
    transform = { origin: { x: -150, y: -150 }, scale: 1 };
    act(() => moved());
    expect(screen.getByText('100×100 at (200, 200)')).toBeTruthy();
    up(editor, [150, 150]);
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ x: 200, y: 200, w: 100, h: 100 }));
  });
});

describe('selecting', () => {
  const stacked = [
    { id: 'big', x: 0, y: 0, w: 400, h: 400, label: 'big' },
    { id: 'small', x: 100, y: 100, w: 100, h: 100, label: 'small' },
    { id: 'middle', x: 50, y: 50, w: 200, h: 200, label: 'middle' },
  ];
  const Stack = props => {
    const [selected, setSelected] = useState(null);
    return <RegionEditor surface={surface} regions={stacked} selected={selected} size={size} canEdit={() => true} onSelect={setSelected} data-selected={selected} {...props} />;
  };
  const selected = () => document.querySelector('.qiv-outline-label.qiv-active')?.textContent;

  it('the smallest first, then the next one, also when a large one covers the others', () => {
    const editor = createRef();
    render(<Stack ref={editor} />);
    const at = { clientX: 75, clientY: 75, timeStamp: 0 };
    expect(act(() => editor.current.click(at))).toBeTruthy();
    expect(selected()).toBe('small');
    // it's the body of the selected region that's clicked now
    const body = () => document.querySelector('.qiv-edit-body');
    click(body(), [75, 75]);
    expect(selected()).toBe('middle');
    click(body(), [75, 75]);
    expect(selected()).toBe('big');
    // elsewhere: the smallest there
    click(body(), [60, 60]);
    expect(selected()).toBe('small');
  });

  it('Shift+click ticks, a double-click edits the one that was selected', () => {
    const onToggle = vi.fn(), onEdit = vi.fn();
    render(<Stack onToggle={onToggle} onEdit={onEdit} selected="big" onSelect={vi.fn()} />);
    const body = document.querySelector('.qiv-edit-body');
    click(body, [75, 75], { shiftKey: true });
    expect(onToggle).toHaveBeenCalledWith('small');
    click(body, [20, 20]);
    click(body, [20, 20]);
    expect(onEdit).toHaveBeenCalledWith('big');
  });

  it('says what is pointed at, and shows what the app points at', () => {
    const onHover = vi.fn();
    const { container, rerender } = render(<div><RegionEditor surface={surface} regions={stacked} size={size} canEdit={() => true} onHover={onHover} /></div>);
    move(container.firstChild, [75, 75]);
    expect(onHover).toHaveBeenLastCalledWith('small');
    expect(container.querySelectorAll('.qiv-outline-hovered')).toHaveLength(2);
    fireEvent.pointerLeave(container.firstChild);
    expect(onHover).toHaveBeenLastCalledWith(null);
    expect(container.querySelector('.qiv-outline-hovered')).toBeNull();
    rerender(<div><RegionEditor surface={surface} regions={stacked} size={size} canEdit={() => true} hovered="middle" /></div>);
    expect(container.querySelector('.qiv-outline-line.qiv-outline-hovered').getAttribute('width')).toBe('100');
  });

  it('the one people came for stands out, the others are dimmed', () => {
    const show = props => <div><RegionEditor surface={surface} regions={regions} size={size} canEdit={() => true} spotlight={regions[0].id} {...props} /></div>;
    const { container, rerender } = render(show());
    expect(container.querySelectorAll('.qiv-outline-line.qiv-outline-spotlit')).toHaveLength(1);
    expect(container.querySelector('.qiv-edit-outlines').classList).toContain('qiv-far');
    expect(container.querySelectorAll('.qiv-outline-label.qiv-spotlit')).toHaveLength(1);
    rerender(show({ spotlight: null }));
    expect(container.querySelector('.qiv-outline-spotlit, .qiv-far, .qiv-spotlit')).toBeNull();
  });

  // on screen, half as large: the corners at (200, 50), (300, 50), (300, 100), (200, 100)
  const leaf = { id: 7, type: 'polygon', points: [[400, 100], [600, 100], [600, 200], [400, 200]], x: 400, y: 100, w: 200, h: 100, label: 'leaf' };
  const eye = { id: 8, type: 'point', x: 300, y: 400, label: 'eye' };

  it('an outline: a click a corner, wherever they are, and the first one closes it', () => {
    const { container, editor, onCreate, onSelect } = setup({ drawing: true, tool: 'outline' });
    // the first one is in a region: it's drawn over it
    click(editor, [60, 60], { timeStamp: 0 });
    move(editor, [160, 60]);
    click(editor, [160, 60]);
    click(editor, [160, 160]);
    expect(onCreate).not.toHaveBeenCalled();
    move(editor, [62, 61]);
    expect(container.querySelector('.qiv-closing')).toBeTruthy();
    click(editor, [62, 61]);
    expect(onCreate).toHaveBeenCalledWith({ type: 'polygon', points: [[120, 120], [320, 120], [320, 320]], x: 120, y: 120, w: 200, h: 200, imageWidth: 1000, imageHeight: 500 });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('Backspace takes the last corner back, Enter closes, Esc drops it', () => {
    const { editor, onCreate } = setup({ drawing: true, tool: 'outline' });
    for (const at of [[10, 10], [110, 10], [110, 110], [60, 200]]) click(editor, at);
    fireEvent.keyDown(document.body, { key: 'Backspace' });
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onCreate.mock.calls[0][0].points).toEqual([[20, 20], [220, 20], [220, 220]]);
    for (const at of [[300, 10], [400, 10], [400, 110]]) click(editor, at);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Enter' });
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('the next image while drawing one: kept when it can be', () => {
    const { editor, onCreate } = setup({ drawing: true, tool: 'outline' });
    for (const at of [[10, 10], [110, 10]]) click(editor, at);
    fireEvent.keyDown(document.body, { key: 'PageDown' });
    expect(onCreate).not.toHaveBeenCalled();
    for (const at of [[10, 10], [110, 10], [110, 110]]) click(editor, at);
    fireEvent.keyDown(document.body, { key: 'PageDown' });
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('another tool drops what was being drawn', () => {
    const { container, editor, rerender } = setup({ drawing: true, tool: 'outline' });
    click(editor, [10, 10]);
    expect(container.querySelector('.qiv-edit-path')).toBeTruthy();
    rerender({ tool: 'point' });
    expect(container.querySelector('.qiv-edit-path')).toBeNull();
  });

  it('a point: one click, moved before it is released; on another point, it selects it', () => {
    const { editor, onCreate, onSelect } = setup({ drawing: true, tool: 'point', regions: [...regions, eye] });
    // in a box: a point all the same
    click(editor, [60, 60]);
    expect(onCreate).toHaveBeenLastCalledWith({ type: 'point', x: 120, y: 120, imageWidth: 1000, imageHeight: 500 });
    drag(editor, [60, 60], [70, 80]);
    expect(onCreate).toHaveBeenLastCalledWith({ type: 'point', x: 140, y: 160, imageWidth: 1000, imageHeight: 500 });
    click(editor, [151, 201]);
    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenCalledWith(8);
  });

  it('an outline selected: its corners move', () => {
    const { container, onChange } = setup({ regions: [...regions, leaf], selected: 7 });
    drag(container.querySelector('[data-corner-index="1"]'), [300, 50], [310, 40]);
    expect(onChange).toHaveBeenLastCalledWith(7, { type: 'polygon', points: [[400, 100], [620, 80], [600, 200], [400, 200]], x: 400, y: 80, w: 220, h: 120 }, { reason: 'resize' });
  });

  it('the middle of an edge adds a corner, Alt+click on one removes it', () => {
    const { container, editor, onChange } = setup({ regions: [...regions, leaf], selected: 7 });
    drag(container.querySelector('[data-middle="0"]'), [250, 50], [250, 30], editor);
    expect(onChange.mock.calls[0][1].points).toEqual([[400, 100], [500, 60], [600, 100], [600, 200], [400, 200]]);
    click(container.querySelector('[data-corner-index="0"]'), [200, 50], { altKey: true });
    expect(onChange.mock.calls[1][1].points).toEqual([[500, 60], [600, 100], [600, 200], [400, 200]]);
  });

  it('a drag inside moves the outline', () => {
    const { container, onChange } = setup({ regions: [...regions, leaf], selected: 7 });
    drag(container.querySelector('path.qiv-edit-body'), [250, 75], [255, 70]);
    expect(onChange).toHaveBeenLastCalledWith(7, expect.objectContaining({ x: 410, y: 90, w: 200, h: 100 }), { reason: 'move' });
  });

  it('the corner picked, for the keys', () => {
    const ref = createRef();
    const { container, onChange } = setup({ ref, regions: [...regions, leaf], selected: 7 });
    expect(ref.current.corner()).toBe(null);
    expect(ref.current.removeCorner()).toBe(false);
    click(container.querySelector('[data-corner-index="2"]'), [300, 100]);
    expect(ref.current.corner()).toBe(2);
    act(() => { ref.current.pickCorner(1); });
    act(() => { ref.current.pickCorner(1); });
    expect(ref.current.corner()).toBe(0);
    act(() => { ref.current.pickCorner(-1); });
    act(() => { ref.current.removeCorner(); });
    expect(onChange.mock.calls.at(-1)[1].points).toHaveLength(3);
    // the next one is picked (after the last, the first): Delete again isn't for all of the outline
    expect(ref.current.corner()).toBe(0);
  });

  it('Delete on a corner of three: said why not, and it stays picked until Esc', () => {
    const ref = createRef(), onNotice = vi.fn();
    const points = leaf.points.slice(0, 3);
    const { onChange } = setup({ ref, onNotice, regions: [{ ...leaf, points }], selected: 7 });
    act(() => { ref.current.pickCorner(1); });
    act(() => { expect(ref.current.removeCorner()).toBe(true); });
    expect(onNotice).toHaveBeenCalledWith('An outline needs 3 corners. Esc then Delete: all of it');
    expect([ref.current.corner(), onChange.mock.calls]).toEqual([0, []]);
    act(() => { expect(ref.current.unpickCorner()).toBe(true); });
    expect([ref.current.corner(), ref.current.unpickCorner(), ref.current.removeCorner()]).toEqual([null, false, false]);
  });

  it("a click on the page's buttons isn't a corner of the outline, nor the end of a box drawn with two clicks", () => {
    const ref = createRef();
    const { editor, onCreate, rerender } = setup({ ref, drawing: true, tool: 'outline', regions: [] });
    for (const at of [[50, 50], [150, 50], [150, 150]]) click(editor, at);
    click(document.body, [700, 400]);
    act(() => { ref.current.finish(); });
    expect(onCreate.mock.calls.map(([{ points }]) => points)).toEqual([[[100, 100], [300, 100], [300, 300]]]);
    rerender({ tool: 'box' });
    click(editor, [50, 50]);
    click(document.body, [400, 200]);
    act(() => { expect(ref.current.finish()).toBe(false); });
    click(editor, [200, 200]);
    expect(onCreate).toHaveBeenCalledOnce();
  });

  it('finish: the outline being drawn is made, once, or dropped when it has too few corners', () => {
    const ref = createRef();
    const { editor, onCreate } = setup({ ref, drawing: true, tool: 'outline', regions: [] });
    expect(ref.current.finish()).toBe(false);
    for (const at of [[50, 50], [150, 50]]) click(editor, at, { timeStamp: at[0] * 100 });
    act(() => { expect(ref.current.finish()).toBe(false); });
    expect(onCreate).not.toHaveBeenCalled();
    for (const at of [[50, 50], [150, 50], [150, 150]]) click(editor, at);
    act(() => { expect(ref.current.finish()).toBe(true); });
    act(() => { expect(ref.current.finish()).toBe(false); });
    expect(onCreate.mock.calls.map(([{ points }]) => points)).toEqual([[[100, 100], [300, 100], [300, 300]]]);
  });

  it("boxes' handles aren't in the way of outlines and points", () => {
    const { container, rerender } = setup({ drawing: true, tool: 'box', selected: 1 });
    expect(container.querySelector('[data-handle]')).toBeTruthy();
    rerender({ tool: 'outline' });
    expect(container.querySelector('[data-handle]')).toBeNull();
  });

  it('Alt+drag copies: the original stays', () => {
    const onDuplicate = vi.fn(), onChange = vi.fn();
    render(<Stack selected="small" onDuplicate={onDuplicate} onChange={onChange} />);
    drag(document.querySelector('.qiv-edit-body'), [75, 75], [95, 75], undefined, { altKey: true });
    expect(onDuplicate).toHaveBeenCalledWith('small', { x: 140, y: 100, w: 100, h: 100 });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("the app's panel next to the selected region", () => {
  const Field = ({ region }) => <input aria-label="Label" defaultValue={region.label} />;
  const renderSelected = region => <Field region={region} />;

  it('keeps its field, and the focus, when the region gets its real id (bug: what people were typing was lost)', () => {
    const props = { surface, size, canEdit: () => true, renderSelected };
    const { rerender } = render(<RegionEditor {...props} regions={[...regions, { id: 'new-1', x: 0, y: 0, w: 90, h: 90 }]} selected="new-1" />);
    const input = screen.getByLabelText('Label');
    input.focus();
    fireEvent.change(input, { target: { value: 'cycl' } });
    rerender(<RegionEditor {...props} regions={[...regions, { id: 12, x: 0, y: 0, w: 90, h: 90 }]} selected={12} />);
    expect(screen.getByLabelText('Label')).toBe(input);
    expect(input.value).toBe('cycl');
    expect(document.activeElement).toBe(input);
  });

  it("its events aren't the editor's: nothing is drawn, zoomed or unselected", () => {
    const { onCreate, onSelect } = setup({ drawing: true, selected: 1, renderSelected });
    const input = screen.getByLabelText('Label');
    drag(input, [200, 20], [250, 60]);
    fireEvent.wheel(input, { deltaY: 1 });
    expect(onCreate).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(surface.zoomAt).not.toHaveBeenCalled();
  });

  it('drawing the next one takes the focus from its field: the app saves what was typed', () => {
    const { editor } = setup({ drawing: true, selected: 1, renderSelected });
    screen.getByLabelText('Label').focus();
    down(editor, [200, 20]);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('the keyboard shortcuts listed', () => {
  it('lists the editing shortcuts only where regions can be edited', () => {
    const { unmount } = render(<Shortcuts/>);
    expect(screen.queryByText('r')).toBeNull();
    expect(screen.queryByText('← ↑ → ↓')).toBeNull();
    unmount();
    const editing = render(<Shortcuts editing/>);
    expect(screen.getByText('r')).toBeTruthy();
    expect(screen.getByText('← ↑ → ↓')).toBeTruthy();
    editing.unmount();
    // regions to edit, but nothing to draw
    render(<Shortcuts editing drawing={false}/>);
    expect(screen.queryByText('r')).toBeNull();
    expect(screen.getByText('← ↑ → ↓')).toBeTruthy();
  });
});
