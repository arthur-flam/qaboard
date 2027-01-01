/**
 * Who has the focus once a menu closed (MenuButton.jsx): what its item opened, else its button.
 * Run with: cd webapp && npx vitest run src/components/__tests__/MenuButton
 */
import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Dialog, Menu, MenuItem } from '@blueprintjs/core';

import { useFocusBack } from '../../inputs/collections/useFocusBack';
import { MenuButton } from '../MenuButton';

const Naming = ({ onClose }) => {
  useFocusBack();
  return <Dialog isOpen onClose={onClose} title="Name it"><input aria-label="Name" autoFocus/></Dialog>;
};
const Page = () => {
  const [open, setOpen] = useState(false);
  return <>
    <MenuButton text="More" menu={<Menu><MenuItem text="Rename…" onClick={() => setOpen(true)}/><MenuItem text="Copy"/></Menu>}/>
    {open && <Naming onClose={() => setOpen(false)}/>}
  </>;
};
const choose = name => {
  const button = screen.getByRole('button', { name: 'More' });
  act(() => button.focus());
  fireEvent.click(button);
  act(() => vi.advanceTimersByTime(1000));
  const item = screen.getByRole('menuitem', { name });
  act(() => item.focus());
  fireEvent.click(item);
};

beforeEach(() => { vi.useFakeTimers(); });

// bug: once the menu had faded out, its button took the focus from the field: what people went on typing was lost
test('a field that an item opens keeps the focus, then the button has it back', () => {
  render(<Page/>);
  choose('Rename…');
  expect(screen.getByLabelText('Name')).toHaveFocus();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByLabelText('Name')).toHaveFocus();
  fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape' });
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
});

test('an item that opens nothing: back to the button', () => {
  render(<Page/>);
  choose('Copy');
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
});

// bug: Blueprint gives the focus back after Esc, whatever its popovers are told. From the second time: it learns how it closed too late for the first
test('Esc, then a field: it keeps the focus; without one, back to the button', () => {
  render(<><Page/><input aria-label="Elsewhere"/></>);
  const button = screen.getByRole('button', { name: 'More' });
  // (opened with the mouse, nothing in the menu has the focus)
  for (const [elsewhere, with_mouse] of [[false, false], [true, false], [true, true], [true, true]]) {
    act(() => button.focus());
    fireEvent.click(button);
    act(() => vi.advanceTimersByTime(1000));
    const item = screen.getByRole('menuitem', { name: 'Copy' });
    if (!with_mouse) act(() => item.focus());
    expect(item.closest('.bp6-overlay')).toContainElement(document.activeElement);
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    const field = screen.getByLabelText('Elsewhere');
    if (elsewhere) act(() => field.focus());
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    expect(elsewhere ? field : button).toHaveFocus();
  }
});
