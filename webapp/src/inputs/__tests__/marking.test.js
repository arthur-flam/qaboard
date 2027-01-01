// What people are doing in the viewer (marking.js): what each thing they do changes, and what it leaves
import { marking, not_marking } from '../marking';

const after = (...actions) => actions.reduce(marking, not_marking);
const draw = { type: 'draw', on: true };
const car = { type: 'next_label', label: 'car' };
const drawn = (id, opens = true) => ({ type: 'drawn', id, opens });

it('drawing goes on over the inputs, with its label: nothing else does', () => {
  const state = after(draw, car, drawn(1), { type: 'start', waits: true }, { type: 'input' });
  expect(state).toMatchObject({ drawing: true, active_label: 'car', selected: null, labeling: null, brought: null, just_picked: false, starts: false });
});

it('a label picked with its key draws; not drawing anymore, it is forgotten', () => {
  expect(after(car)).toMatchObject({ drawing: true, active_label: 'car', just_picked: true });
  expect(after(car, { type: 'drawing_said' })).toMatchObject({ drawing: true, just_picked: false });
  expect(after(car, drawn(1, false), { type: 'draw', on: false })).toMatchObject({ drawing: false, active_label: null, drawn_labeled: null, selected: 1 });
  // the same again: no label, and they go on drawing
  expect(after(car, { type: 'next_label', label: null })).toMatchObject({ drawing: true, active_label: null });
});

it('the keys are for the next regions after one is drawn with a label, until people select it', () => {
  const state = after(car, drawn(1, false));
  expect(state).toMatchObject({ selected: 1, drawn_labeled: 1, labeling: null });
  expect(marking(state, { type: 'select', id: 1 }).drawn_labeled).toBe(null);
  expect(after(draw, drawn(1)).drawn_labeled).toBe(null);
});

it('a label field is another one each time it opens', () => {
  const state = after(drawn(1));
  expect(state.labeling).toEqual({ id: 1, key: 1, drawn: true });
  const again = [{ type: 'stop_labeling' }, { type: 'edit_label', id: 1 }].reduce(marking, state);
  expect(again.labeling).toEqual({ id: 1, key: 2 });
  // also after another input
  expect([{ type: 'input' }, drawn(9)].reduce(marking, again).labeling.key).toBe(3);
});

it.each([
  ['the region whose field is open is clicked', { type: 'select', id: 1, keeps_field: true }, { selected: 1, labeling: { id: 1 } }],
  ['another one is', { type: 'select', id: 2 }, { selected: 2, labeling: null }],
  ['it is deleted, or hidden', { type: 'unselect' }, { selected: null, labeling: null }],
  ['a region is drawn with a label', drawn(3, false), { selected: 3, labeling: null }],
])('a label field, when %s', (_, action, expected) => {
  expect(marking(after(drawn(1)), action)).toMatchObject(expected);
});

it('brought to a region: until they select one themselves', () => {
  const state = after({ type: 'show', id: 1 });
  expect(state).toMatchObject({ selected: 1, brought: 1, focus: { id: 1 } });
  // asked again: shown again
  expect(marking(state, { type: 'show', id: 1 }).focus).not.toBe(state.focus);
  expect(marking(state, { type: 'select', id: 1 })).toMatchObject({ selected: 1, brought: null, focus: { id: 1 } });
});
