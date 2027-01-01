// What each key does in a text (TextInput.jsx), before Monaco and the page hear it. Only which command it is: TextInput does it.

const next_line = { ArrowUp: -1, ArrowDown: 1 };

// What matters of the text: `picked`: lines are. `is_selected`: an annotation is, `can_edit` or `can_move` it. `went`: people went to a line themselves.
// `selects`, `creates`: whether annotations can be. `has_before`, `has_after`: the file goes on, in other parts that can be shown. `is_finding`: "Find" is open
// => [name, ...what it needs], null when the key isn't for the text
export const command_of = (event, { picked, is_selected, can_edit, can_move, went, selects, creates, has_before, has_after, is_finding }) => {
  const { key } = event;
  const alt_gr = event.getModifierState?.('AltGraph');
  if ((event.ctrlKey || event.metaKey) && !alt_gr) {
    const letter = key.toLowerCase();
    if (event.altKey) return null;
    if (letter === 'f' && !event.shiftKey) return ['find'];
    if (letter === 'z') return [event.shiftKey ? 'redo' : 'undo'];
    return letter === 'y' && !event.metaKey ? ['redo'] : null;
  }
  const step = next_line[key];
  // with Shift, its last line
  if (step && event.altKey) return can_move ? ['move', step, event.shiftKey] : null;
  if (event.altKey && !alt_gr) return null;
  if (step && event.shiftKey) return ['pick_next', step];
  if (step) return ['go_by', step];
  if (!event.shiftKey && key === 'Home') return [has_before ? 'show_start' : 'go_first'];
  if (!event.shiftKey && key === 'End') return [has_after ? 'show_end' : 'go_last'];
  if (key === ' ') return ['scroll', event.shiftKey ? -1 : 1];
  if (key === 'Escape') return is_finding ? ['close_find'] : picked ? ['unpick'] : is_selected ? ['unselect'] : null;
  if (!selects) return null;
  if (key === '[' || key === ']') return ['select_next', key === '[' ? -1 : 1];
  if (event.shiftKey && key !== 'R') return null;
  if (/^[1-9]$/.test(key)) return event.repeat ? null : [picked && creates ? 'annotate_as' : 'label', Number(key)];
  // (held: once)
  if (key.toLowerCase() === 'r' && creates) return [event.repeat ? 'nothing' : picked ? 'annotate' : went && !is_selected ? 'annotate_line' : 'say_how'];
  if (key === 'Enter') return picked ? ['annotate'] : can_edit ? ['edit'] : null;
  if (key === 'Delete' || key === 'Backspace') return can_edit && !picked ? ['delete'] : null;
  return null;
};
