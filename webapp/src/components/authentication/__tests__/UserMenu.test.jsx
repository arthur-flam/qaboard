/**
 * The user menu links to the settings, and for admins to the admin panel.
 * Run with: cd webapp && npm test -- UserMenu
 */
import { screen, fireEvent } from '@testing-library/react';

import AuthButton from '../Auth';
import { history } from '../../../routing/router';
import { renderWithProviders } from '../../../test-utils';
import { useUnsavedStore } from '../../../inputs/keepTrying';
import { toaster } from '../../../toaster';

const alice = { is_logged: true, user_id: 1, user_name: 'alice', full_name: 'Alice', email: 'alice@example.com', is_admin: false };

// On the top bar, the menu opens on click, under its button
const openMenu = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Alice: your account' }));
  return screen.findByRole('menuitem', { name: 'Settings' });
};

afterEach(() => vi.restoreAllMocks());

test('links to the settings, without reloading the app', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}')));
  renderWithProviders(<AuthButton/>, { user: alice, siteConfig: {} });
  const settings = await openMenu();
  expect(settings).toHaveAttribute('href', '/settings');
  expect(screen.queryByRole('menuitem', { name: 'Admin' })).not.toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  // under its button, not over it
  expect(document.querySelector('.user-menu-popover').className).toMatch(/placement-bottom/);
  fireEvent.click(settings);
  expect(history.location.pathname).toBe('/settings');
});

test('admins see the admin panel', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}')));
  renderWithProviders(<AuthButton/>, { user: { ...alice, is_admin: true }, siteConfig: {} });
  await openMenu();
  expect(screen.getByRole('menuitem', { name: 'Admin' })).toHaveAttribute('href', '/admin');
});

test.each([
  [{ requests: [{ id: 5 }], storage_requests: 2 }, '3 access and storage requests to review', '/admin/requests'],
  [{ requests: [], storage_requests: 1 }, '1 storage request to review', '/admin/storage/quotas'],
])('admins see how many requests wait for them, and where', async (answer, title, href) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(url => Promise.resolve(new Response(JSON.stringify(url.includes('/admin/access-requests') ? answer : {}))));
  renderWithProviders(<AuthButton/>, { user: { ...alice, is_admin: true }, siteConfig: {} });
  expect(await screen.findByTitle(title)).toBeInTheDocument();
  await openMenu();
  expect(screen.getByRole('menuitem', { name: /Admin/ })).toHaveAttribute('href', href);
});

test('in the sidebar, a click shows its links in a panel', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}')));
  renderWithProviders(<ul><AuthButton appSider/></ul>, { user: alice, siteConfig: {} });
  const button = screen.getByRole('button', { name: 'Alice: your account' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'true');
  const settings = await screen.findByRole('link', { name: 'Settings' });
  expect(settings).toHaveAttribute('href', '/settings');
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
});

test("signing out with changes that aren't saved says so first", async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}')));
  const show = vi.spyOn(toaster, 'show').mockImplementation(() => '');
  useUnsavedStore.setState({ waiting: 2, why: "QA-Board doesn't answer." });
  renderWithProviders(<AuthButton/>, { user: alice, siteConfig: {} });
  await openMenu();
  const signed_out = () => fetch.mock.calls.some(([url]) => url.includes('/user/logout/'));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
  const { message, action } = show.mock.calls.at(-1)[0];
  expect(message).toBe("2 changes to annotations not saved yet: QA-Board doesn't answer. If you sign out, they wait in this tab until you sign in again.");
  expect(signed_out()).toBe(false);
  action.onClick();
  expect(signed_out()).toBe(true);
});
