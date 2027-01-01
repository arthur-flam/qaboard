// What to do with what's selected in a grid, at the bottom of the screen: how many, Clear, more of them, then what the page does with them, collections, and
// last what deletes. The same order on Inputs, a collection and Annotations
import { Button, Classes, Intent, Menu, MenuItem } from "@blueprintjs/core";

import { MenuButton } from "../components/MenuButton";
import { WriteButton, who_can_create } from "./page";
import styles from "./SelectionBar.module.css";

// `said`: "3 inputs selected". `more`: a button that selects more of them. `bar_ref`: when it takes the focus
export const SelectionBar = ({ label = 'Selection', said, onClear, more, bar_ref, children }) => <div role="region" aria-label={label} ref={bar_ref} tabIndex={bar_ref ? -1 : undefined} className={`${styles.bar} ${Classes.DARK}`}>
  <div className={styles.said}>
    <strong aria-live="polite">{said}</strong>
    {!!onClear && <Button variant="minimal" text="Clear" onClick={onClear} title="Select none (Esc)"/>}
    {more}
  </div>
  <div className={styles.actions}>{children}</div>
</div>;

// Saves them as a collection, or in one. `onOpen('save' or 'add')`
export const CollectionMenu = ({ onOpen, allowed = true, primary, disabled }) => {
  const props = { icon: 'projects', endIcon: 'caret-up', text: 'Collection', intent: primary ? Intent.PRIMARY : undefined };
  if (!allowed) return <WriteButton allowed={false} who={who_can_create} {...props}/>;
  return <MenuButton placement="top-end" disabled={disabled} {...props} menu={<Menu aria-label="Collection" className={Classes.DARK}>
    <MenuItem icon="folder-new" text="Save as collection…" onClick={() => onOpen('save')}/>
    <MenuItem icon="add-to-folder" text="Add to collection…" onClick={() => onOpen('add')}/>
  </Menu>}/>;
};
