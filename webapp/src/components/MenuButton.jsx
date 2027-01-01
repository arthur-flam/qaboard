// A button that opens a menu, whose items may open a dialog or a field. Blueprint's popovers give the focus back to their button once they have faded out, 300 ms later:
// in the middle of what people started to type there
import { useEffect, useRef } from "react";
import { Button, Classes, PopoverNext } from "@blueprintjs/core";

// When a menu has closed (PopoverNext's onClosed, with shouldReturnFocusOnClose={false}): its button takes the focus back only if the menu still has it,
// else a field opened meanwhile would lose it
export const focus_after_menu = (node, button) => {
  const focused = document.activeElement;
  if (!focused || focused === document.body || node?.contains(focused)) button?.focus();
};

// Closed with Esc, Blueprint's popovers give the focus back whatever they're told: this closes them like a click in them, before they hear it.
// (Not by their `isOpen`: a field clicked as they close would lose the focus.)
const EscCloses = () => {
  const dismiss = useRef(null);
  useEffect(() => {
    const onKeyDown = event => {
      // (the focus may be on what's around their content)
      if (event.key !== 'Escape' || event.defaultPrevented || !dismiss.current?.closest(`.${Classes.OVERLAY}`)?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss.current.click();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);
  return <span ref={dismiss} hidden className={Classes.POPOVER_DISMISS}/>;
};

// A popover that does both. `button`: the ref of its button. The rest is PopoverNext's
export const FocusPopover = ({ button, content, children, ...props }) => <PopoverNext
  {...props} content={<><EscCloses/>{content}</>} shouldReturnFocusOnClose={false} onClosed={node => focus_after_menu(node, button.current)}
>
  {children}
</PopoverNext>;

// `menu`: the <Menu>. `placement`, `popoverClassName`: the popover's. The rest is the Button's
export const MenuButton = ({ menu, placement, popoverClassName, ...props }) => {
  const button = useRef(null);
  return <FocusPopover button={button} placement={placement} popoverClassName={popoverClassName} content={menu}>
    <Button ref={button} {...props}/>
  </FocusPopover>;
};
