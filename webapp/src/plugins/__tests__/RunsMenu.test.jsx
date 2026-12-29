/**
 * The ⋯ next to Export: a menu, whose items open in its place.
 * Run with: cd webapp && npx vitest run RunsMenu
 */
import { screen, fireEvent, waitFor } from '@testing-library/react';

import { RunsMenu } from '../RunsMenu';
import { renderWithProviders } from '../../test-utils';

const button = () => screen.getByRole('button', { name: 'More actions on the runs' });
const script = { project: 'g/repo', commit_id: 'abc' };

it('opens the script in place of the menu, with the focus, and starts from the menu the next time', async () => {
  renderWithProviders(<RunsMenu script={script} legacy_export={{ project: 'g/repo', config: {} }}/>);
  fireEvent.click(button());
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Use the runs in a script…' }));
  const snippet = await screen.findByTestId('script-snippet');
  expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  expect(document.activeElement).toContainElement(snippet);
  fireEvent.click(button());
  await waitFor(() => expect(screen.queryByTestId('script-snippet')).not.toBeInTheDocument());
  fireEvent.click(button());
  expect(await screen.findByRole('menuitem', { name: 'Use the runs in a script…' })).toBeInTheDocument();
});

it("links to the view's page in the docs, if any", async () => {
  renderWithProviders(<RunsMenu script={script} legacy_export={{ project: 'g/repo', config: {} }} docs={{ text: 'Docs: metrics', href: '/docs/user-guide/metrics' }}/>);
  fireEvent.click(button());
  expect(await screen.findByRole('menuitem', { name: 'Docs: metrics' })).toHaveAttribute('href', '/docs/user-guide/metrics');
});
