// The keys of a text, and what matters of it: textKeys.js
import { command_of } from '../textKeys';

const text = { picked: false, is_selected: false, can_edit: false, can_move: false, went: false, selects: true, creates: true, has_before: false, has_after: false, is_finding: false };
const selected = { is_selected: true, can_edit: true, can_move: true };
const picked = { picked: true };
const ctrl = { ctrlKey: true }, shift = { shiftKey: true }, alt = { altKey: true }, held = { repeat: true };
const alt_gr = { ctrlKey: true, altKey: true, getModifierState: key => key === 'AltGraph' };

test.each([
  ['f', ctrl, {}, ['find']],
  ['F', { ...ctrl, ...shift }, {}, null],
  ['z', ctrl, {}, ['undo']],
  ['Z', { metaKey: true, ...shift }, {}, ['redo']],
  ['y', ctrl, {}, ['redo']],
  // the browser's history on a Mac
  ['y', { metaKey: true }, {}, null],
  // Monaco's, and the page's
  ['c', ctrl, picked, null],
  ['z', { ...ctrl, ...alt }, {}, null],
  ['ArrowDown', {}, selected, ['go_by', 1]],
  ['ArrowUp', shift, selected, ['pick_next', -1]],
  ['ArrowUp', alt, selected, ['move', -1, undefined]],
  ['ArrowDown', { ...alt, ...shift }, selected, ['move', 1, true]],
  ['ArrowDown', alt, { is_selected: true }, null],
  ['Home', {}, {}, ['go_first']],
  ['Home', {}, { has_before: true }, ['show_start']],
  ['End', {}, { has_before: true }, ['go_last']],
  ['End', {}, { has_after: true }, ['show_end']],
  ['End', shift, { has_after: true }, null],
  [' ', shift, {}, ['scroll', -1]],
  // the nearest thing to leave
  ['Escape', {}, { ...selected, ...picked, is_finding: true }, ['close_find']],
  ['Escape', {}, { ...selected, ...picked }, ['unpick']],
  ['Escape', {}, selected, ['unselect']],
  ['Escape', {}, {}, null],
  ['[', {}, {}, ['select_next', -1]],
  // AltGr writes [ on some keyboards
  ['[', alt_gr, {}, ['select_next', -1]],
  [']', {}, { selects: false }, null],
  ['2', {}, picked, ['annotate_as', 2]],
  ['2', {}, selected, ['label', 2]],
  ['2', {}, { ...picked, creates: false }, ['label', 2]],
  ['2', held, picked, null],
  // (with Shift, the viewer adds a label)
  ['2', shift, selected, null],
  ['r', {}, picked, ['annotate']],
  ['R', shift, picked, ['annotate']],
  ['r', held, picked, ['nothing']],
  ['r', {}, { went: true }, ['annotate_line']],
  // the line they're at is the one selected
  ['r', {}, { went: true, ...selected }, ['say_how']],
  ['r', {}, {}, ['say_how']],
  ['r', {}, { creates: false }, null],
  ['Enter', {}, { ...selected, ...picked }, ['annotate']],
  ['Enter', {}, selected, ['edit']],
  ['Enter', {}, { is_selected: true }, null],
  ['Delete', {}, selected, ['delete']],
  ['Backspace', {}, { ...selected, ...picked }, null],
  ['j', {}, selected, null],
])('%s %j, when %j: %j', (key, modifiers, state, expected) => {
  expect(command_of({ key, ...modifiers }, { ...text, ...state })).toEqual(expected);
});
