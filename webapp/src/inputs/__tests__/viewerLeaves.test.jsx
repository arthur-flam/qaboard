/**
 * An outline being drawn is kept when people leave the input with the mouse: the next one, or closing the viewer.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/viewerLeaves
 */
import { useImperativeHandle } from 'react';
import { fireEvent, screen } from '@testing-library/react';

import { renderWithProviders } from '../../test-utils';
import { InputViewer } from '../InputViewer';
import './viewerCode';

const calls = [];
vi.mock('../InputImage', () => ({
  default: function Fake({ editing }) {
    useImperativeHandle(editing?.drawingRef, () => ({ finish: () => { calls.push('finish'); return true; } }));
    return <div data-testid="picture"/>;
  },
}));

const alice = { is_logged: true, user_id: 1, user_name: 'alice', full_name: 'Alice A' };
const inputs = [1, 2].map(id => ({ id, database: '/data', path: `${id}.png`, name: `${id}.png`, runs: 0, file_url: `/s/${id}.png`, image_width: 100, image_height: 50 }));

afterEach(() => { vi.unstubAllGlobals(); calls.length = 0; });

test.each([
  ['Next', /^Next/, 'index 1'],
  ['Close', 'Close the viewer', 'close'],
])('%s: the outline is finished first, on the input it is on', async (_, name, then) => {
  vi.stubGlobal('fetch', vi.fn(async url => {
    const [path] = String(url).split('?');
    const answer = path === '/api/v1/annotation-sets' ? { sets: [], can_create: true, own_set_name: 'alice/annotations' }
      : path.endsWith('/annotations') ? { annotations: [], sets: [], total: 0 }
      : path.endsWith('/labels') ? { labels: [] } : { ...inputs[0], runs: [] };
    return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });
  }));
  renderWithProviders(<InputViewer
    project="p" count={2} item_at={i => inputs[i]} index={0} onIndexChange={index => calls.push(`index ${index}`)} onClose={() => calls.push('close')}
  />, { user: alice, siteConfig: {} });
  await screen.findByTestId('picture');
  fireEvent.click(screen.getByRole('button', { name }));
  expect(calls).toEqual(['finish', then]);
});
