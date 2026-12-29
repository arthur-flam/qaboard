// The ⋯ next to Export, at the right of a view's title: what is done less often with the runs shown. A script that reads
// them, the previous export. An item's content opens where the menu was: they are about the same button.
import { useEffect, useRef, useState } from "react";
import { Button, Menu, MenuDivider, MenuItem, PopoverNext } from "@blueprintjs/core";

import { useSharedPaths } from "../hooks/server";
import { ScriptPlugin } from "./ScriptPlugin";
import { useLegacyExport } from "./LegacyExportPlugin";

const legacy_help = "The previous export, unchanged: same names and folders as before. It stays until the new Export does what you need.";

// The item that had the focus is gone when its content shows: the focus goes there, so that Tab and Escape work.
// `field`: the ref of what people fill first, if any
const Opened = ({ field, children }) => {
  const box = useRef(null);
  useEffect(() => { (field?.current ?? box.current)?.focus({ preventScroll: true }); }, [field]);
  return <div ref={box} tabIndex={-1} style={{ outline: 'none' }}>{children}</div>;
};

// script, legacy_export: the props of what they open. docs: { text, href }, the view's page in the docs
export const RunsMenu = ({ script, legacy_export, docs }) => {
  // what shows: null (closed), "menu", "script" or "legacy"
  const [shown, setShown] = useState(null);
  const shared_paths = useSharedPaths();
  // here rather than in the popover: what people typed, and the last export, stay when it closes
  const { form, path_input } = useLegacyExport(legacy_export);
  const menu = <Menu>
    <MenuItem icon="code" text="Use the runs in a script…" shouldDismissPopover={false} onClick={() => setShown('script')}/>
    {shared_paths && <MenuItem icon="history" text="Export (legacy)…" title={legacy_help} shouldDismissPopover={false} onClick={() => setShown('legacy')}/>}
    {docs && <MenuDivider/>}
    {docs && <MenuItem icon="manual" text={docs.text} href={docs.href} target="_blank" rel="noopener noreferrer"/>}
  </Menu>;
  return <PopoverNext
    isOpen={shown !== null}
    onInteraction={open => setShown(open ? 'menu' : null)}
    content={shown === 'script' ? <Opened key="script"><ScriptPlugin {...script}/></Opened>
      : shown === 'legacy' ? <Opened key="legacy" field={path_input}>{form}</Opened>
      : menu}
    placement="bottom-end"
  >
    <Button variant="minimal" icon="more" aria-label="More actions on the runs" title="More actions on the runs"/>
  </PopoverNext>;
};
