// What people type in the viewer of inputs before it can be used: they go to the next file and rate it at once, while the server is still asked
// what's said of it. The keys wait, in their order, then do what they'd have done. Nothing typed is lost, nor does something else:
// - T, N, the digits (with Shift too), and the tools to draw (R, B, L, X)
// - after a T, a label's letters, up to Enter: never the shortcuts they are. Without Enter yet, they're in the field, that has the focus
// - those to go to another input, once some wait, or while going to one. The next keys are for that one
// Esc forgets the label typed, else all that waits.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Classes } from "@blueprintjs/core";

import { is_typing } from "../components/HelpSheet";

// Whether a key is for what's over the viewer: a popover, a menu, a dialog
export const is_over = (event, viewer) => {
  const over = event.target?.closest?.(`.${Classes.POPOVER}, .${Classes.DIALOG}, .${Classes.PORTAL}, [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]`);
  return !!over && !!viewer && !over.contains(viewer);
};

// {digit, add} for 1-9. With Shift (`add`), most keyboards write something else: the key says which. Where digits need Shift (AZERTY), they're digits
export const digit_of = event => {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  if (/^[1-9]$/.test(event.key)) return { digit: Number(event.key), add: false };
  const [, digit] = (event.shiftKey && /^Digit([1-9])$/.exec(event.code ?? '')) || [];
  return digit ? { digit: Number(digit), add: true } : null;
};

const pages = ['PageDown', 'PageUp'];
// The letters that start drawing, in which viewers, and with what: R with the last tool. On sounds and videos, L is another thing (it loops)
const tools = { r: { media: ['image', 'audio', 'video'] }, b: { media: ['image'], tool: 'box' }, l: { media: ['image'], tool: 'outline' }, x: { media: ['image'], tool: 'point' } };
// {tool}, or undefined when this letter doesn't draw there. `letter`: any case
export const tool_of_letter = (letter, media) => {
  const found = tools[letter.toLowerCase()];
  return found?.media.includes(media) ? { tool: found.tool } : undefined;
};

// a label is being typed: where its T is, else -1
const typing_from = kept => {
  const from = kept.findLastIndex(({ kind }) => kind === 'label');
  return from >= 0 && !kept[from].done ? from : -1;
};

// What waits, in words: "2 → T needs-work"
const key_words = { ArrowRight: '→', ArrowLeft: '←', PageDown: 'Page Down', PageUp: 'Page Up' };
export const kept_words = kept => kept.map(({ kind, key, text }) => kind === 'label' ? `T ${text}`.trim() : key_words[key] ?? key).join(' ');

// `waits(kind)`: whether keys of this kind must wait now: 'go', 'digit', 'tool', 'label', 'nothing'. `moves`: {key: go()}, those that change the input.
// `play(key)`: does it. `media`: of the input shown. => {kept: what waits, [{kind, key, digit?, add?, text?, done?}], press(key): for the buttons that do what a key of `moves` does}
export const useWaitingKeys = ({ shell, enabled, waits, moves, media, play }) => {
  const [kept, setKept] = useState([]);
  // as they are between two renders
  const latest = useRef(kept);
  const keep = next => {
    latest.current = next;
    setKept(next);
  };
  // What waits with this key. undefined: it isn't for us. null: it does nothing
  const read = event => {
    const { key } = event, now = latest.current;
    const from = typing_from(now);
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (key === 'Escape' && now.length > 0) return from >= 0 ? now.slice(0, from) : [];
    if (from >= 0) {
      const label = now[from], with_label = fields => [...now.slice(0, from), { ...label, ...fields }];
      if (pages.includes(key)) return [...with_label({ done: true }), { kind: 'go', key }];
      if (key === 'Enter') return with_label({ done: true });
      if (key === 'Backspace') return with_label({ text: label.text.slice(0, -1) });
      // (AltGr writes too)
      if (key.length === 1 && (plain || event.getModifierState?.('AltGraph'))) return with_label({ text: label.text + key });
      return ['Shift', 'Control', 'Alt', 'Meta', 'AltGraph'].includes(key) || !plain ? undefined : null;
    }
    const pressed = digit_of(event);
    const letter = key.length === 1 && plain && !event.shiftKey ? key.toLowerCase() : '';
    const one = pressed ? { kind: 'digit', key: `${pressed.add ? 'Shift+' : ''}${pressed.digit}`, ...pressed }
      : letter === 't' ? { kind: 'label', key: 'T', text: '', done: false }
      : letter === 'n' ? { kind: 'nothing', key: 'N' }
      : tool_of_letter(letter, media) ? { kind: 'tool', key: letter.toUpperCase() }
      : plain && !event.shiftKey && moves[key] && (now.length > 0 || waits('go')) ? { kind: 'go', key }
      : null;
    if (!one || (now.length === 0 && !waits(one.kind))) return undefined;
    // held: once
    return event.repeat && one.kind !== 'go' ? null : [...now, one];
  };
  const hear = useRef(null);
  useLayoutEffect(() => {
    hear.current = event => {
      if (!enabled || event.defaultPrevented || is_typing(event.target) || is_over(event, shell.current)) return;
      const next = read(event);
      if (next === undefined) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (next) keep(next);
    };
  });
  // before all the others: the viewers' too (their effects come after)
  useLayoutEffect(() => {
    const listener = event => hear.current(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);
  // One at a time: each can change what the next one does
  useEffect(() => {
    const [first, ...others] = latest.current;
    // (going further doesn't wait to be there)
    if (!first || (first.kind !== 'go' && waits(first.kind))) return;
    keep(others);
    // its field has the focus before the next key
    if (first.kind === 'label' && !first.done) queueMicrotask(() => flushSync(() => play(first)));
    else play(first);
  });
  // after what waits, that's for the input before
  const press = key => {
    const next = read({ key });
    if (next) keep(next);
    else moves[key]?.();
  };
  return { kept, press };
};
