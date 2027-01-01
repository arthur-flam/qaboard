import { useEffect } from "react";
import { Classes } from "@blueprintjs/core";

import { is_typing } from "../utils/keyboard";

// "/" searches what the page lists, before the command palette (it opens on "/" elsewhere, and finds inputs too). `search_box`: the input's ref
export const useSearchKey = search_box => useEffect(() => {
  const onKeyDown = event => {
    if (event.key !== '/' || is_typing(event.target) || event.metaKey || event.ctrlKey || document.body.classList.contains(Classes.OVERLAY_OPEN)) return;
    event.preventDefault();
    search_box.current?.focus();
  };
  window.addEventListener('keydown', onKeyDown, true);
  return () => window.removeEventListener('keydown', onKeyDown, true);
}, [search_box]);
