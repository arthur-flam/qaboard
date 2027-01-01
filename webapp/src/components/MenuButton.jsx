// A button that opens a menu, whose items may open a dialog or a field. Blueprint's popovers give the focus back to their button once they have faded out, 300 ms later:
// in the middle of what people started to type there
import { useRef } from "react";
import { Button, PopoverNext } from "@blueprintjs/core";

// When a menu has closed (PopoverNext's onClosed, with shouldReturnFocusOnClose={false}): its button takes the focus back only if the menu still has it,
// else a field opened meanwhile would lose it
export const focus_after_menu = (node, button) => {
  const focused = document.activeElement;
  if (!focused || focused === document.body || node?.contains(focused)) button?.focus();
};

// `menu`: the <Menu>. `placement`, `popoverClassName`: the popover's. The rest is the Button's
export const MenuButton = ({ menu, placement, popoverClassName, ...props }) => {
  const button = useRef(null);
  return <PopoverNext placement={placement} popoverClassName={popoverClassName} content={menu} shouldReturnFocusOnClose={false} onClosed={node => focus_after_menu(node, button.current)}>
    <Button ref={button} {...props}/>
  </PopoverNext>;
};
