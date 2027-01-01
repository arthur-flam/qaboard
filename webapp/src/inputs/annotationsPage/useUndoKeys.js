import { useEffect } from "react";

import { is_typing, modal_open } from "../../utils/keyboard";

// Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y: what was done to those selected. The viewer has its own, of the image it shows: not while it's open
export const useUndoKeys = ({ can_undo, can_redo, undoLast, redoLast }, enabled) => useEffect(() => {
  if (!enabled || !(can_undo || can_redo)) return undefined;
  const onKeyDown = event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || is_typing(event.target) || modal_open()) return;
    const key = event.key.toLowerCase();
    const redoes = key === 'y' || (key === 'z' && event.shiftKey);
    if (redoes ? !can_redo : key !== 'z' || !can_undo) return;
    event.preventDefault();
    (redoes ? redoLast : undoLast)();
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}, [enabled, can_undo, can_redo, undoLast, redoLast]);
