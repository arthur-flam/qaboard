/**
 * "Run on it" (RunOnIt.jsx): its commands work as they are, pasted in a shell.
 * Run with: cd webapp && npm test -- runOnIt
 */
import { screen } from '@testing-library/react';

import { renderWithProviders } from '../../../test-utils';
import { RunOnIt } from '../RunOnIt';

test.each([['night runs', /^qa collections show 'night runs@2'$/], ['night/hard-cases', /^qa collections show night\/hard-cases@2$/]])('the command for %s', (name, command) => {
  renderWithProviders(<RunOnIt project="p" collection={{ id: 7, name, latest_version: 3 }} version={2} types={[]} whole tab="shell" onTab={() => {}} onClose={() => {}}/>, { siteConfig: {} });
  expect(screen.getByLabelText('Shell', { selector: 'pre' }).textContent).toMatch(command);
});
