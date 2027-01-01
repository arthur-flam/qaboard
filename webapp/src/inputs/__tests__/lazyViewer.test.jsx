/**
 * The viewer's code takes a while to download, or can't be (LazyViewer.jsx).
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/lazyViewer
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';

import { renderWithProviders } from '../../test-utils';

const downloads = [];
vi.mock('../preload', () => ({ loadInputViewer: () => new Promise((resolve, reject) => downloads.push({ resolve, reject })) }));

const heard = [];
// T opens a field, like the viewer's
const Viewer = () => {
  const [typing, setTyping] = useState(false);
  // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it stands for the viewer, which hears its keys
  return <div role="dialog" aria-label="The viewer" tabIndex={-1} ref={node => { if (!typing) node?.focus(); }} onKeyDown={event => { heard.push(event.key); if (event.key === 't' && !typing) setTyping(true); }}>
    {typing && <input aria-label="Label" autoFocus/>}
  </div>;
};
// afresh: one that's downloaded stays
const open = async () => {
  vi.resetModules();
  const { InputViewer } = await import('../LazyViewer');
  const onClose = vi.fn(), behind = vi.fn();
  const view = renderWithProviders(<div role="grid" tabIndex={-1} onKeyDown={behind}><div role="gridcell" data-index={3} tabIndex={0} aria-label="tile"/><InputViewer index={3} onClose={onClose}/></div>);
  return { ...view, onClose, behind };
};
const press = key => fireEvent.keyDown(document.activeElement, { key });
beforeEach(() => { downloads.length = 0; heard.length = 0; });

test('keys pressed meanwhile are for the viewer, in their order, and not for the page', async () => {
  const { behind } = await open();
  await waitFor(() => expect(screen.getByRole('dialog', { name: 'Opening the viewer' })).toHaveFocus());
  for (const key of ['PageDown', 't', 'o', 'k', 'x', 'Backspace']) press(key);
  expect(behind).not.toHaveBeenCalled();
  await act(async () => downloads[0].resolve({ InputViewer: Viewer }));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Label' })).toHaveValue('ok'));
  expect(heard.slice(0, 2)).toEqual(['PageDown', 't']);
});

test('Esc closes, and the focus goes back to the tile', async () => {
  const { onClose, rerender } = await open();
  await waitFor(() => expect(screen.getByRole('dialog')).toHaveFocus());
  press('Escape');
  expect(onClose).toHaveBeenCalledTimes(1);
  rerender(<div role="gridcell" data-index={3} tabIndex={0} aria-label="tile"/>);
  await waitFor(() => expect(screen.getByRole('gridcell', { name: 'tile' })).toHaveFocus());
});

test('a download that fails says so, and can be tried again', async () => {
  await open();
  await act(async () => downloads[0].reject(new TypeError('Failed to fetch dynamically imported module')));
  expect(screen.getByRole('alert')).toHaveTextContent("The viewer couldn't be loaded");
  expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Close the viewer' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await act(async () => downloads[1].resolve({ InputViewer: Viewer }));
  expect(await screen.findByRole('dialog', { name: 'The viewer' })).toBeInTheDocument();
});
