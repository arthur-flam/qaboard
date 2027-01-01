/**
 * The viewer of inputs: the annotation selected is in its page's address (annotationLink.js), and full screen stays from one input to the next.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/viewerLinks
 */
import { useEffect, useState } from 'react';
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';

import { renderWithProviders } from '../../test-utils';
import { copyLink } from '../../utils/clipboard';
import { InputViewer } from '../InputViewer';
import './viewerCode';

vi.mock('../../utils/clipboard', async original => ({ ...await original(), copyLink: vi.fn() }));

const alice = { is_logged: true, user_id: 1, user_name: 'alice', full_name: 'Alice A' };
const a_set = (id, name, fields) => ({ id, name, description: '', visibility: 'everyone', project: null, editors: 'creator', mine: true, can_edit: true, can_share: true, created_by: { id: 1, full_name: 'Alice A' }, archived: false, inherited: false, ...fields });
const sets = [a_set(2, 'alice/annotations'), a_set(3, 'drafts', { visibility: 'personal' }), a_set(4, 'labels/sounds')];
const inputs = [1, 2].map(id => ({ id, database: '/data', path: `logs/${id}.log`, name: `${id}.log`, runs: 1, file_url: `/s/${id}.log`, is_folder: true, files: [] }));
const said = (id, public_id, set_id, label) => ({ id, public_id, input_id: 1, set_id, region: null, labels: [label], description: '', version: 1, can_edit: true, created_by: { id: 1, full_name: 'Alice A' } });
const annotations = [said(11, 'aaaaaaaaaaaaaaaa', 4, 'loud'), said(12, 'bbbbbbbbbbbbbbbb', 3, 'quiet')];

const page = { address: '', go: null };
const written = vi.fn();
const Page = ({ linked: first = '' }) => {
  const [{ index, linked }, setAddress] = useState({ index: 0, linked: first });
  useEffect(() => {
    page.address = linked;
    page.go = linked => setAddress({ index, linked });
  });
  return <InputViewer
    project="p" count={2} item_at={i => inputs[i]} index={index} onIndexChange={index => setAddress({ index, linked: '' })} onClose={() => {}}
    linked={linked} onLink={linked => { written(linked); setAddress({ index, linked }); }}
  />;
};
const render = async linked => {
  vi.stubGlobal('fetch', vi.fn(async url => {
    const [path] = String(url).split('?'), id = Number(path.split('/')[4]);
    const answer = path === '/api/v1/annotation-sets' ? { sets, can_create: true, own_set_name: 'alice/annotations' }
      : path === '/api/v1/annotations' ? { annotations: [], sets, total: 0 }
      : path.endsWith('/labels') ? { labels: [{ label: 'loud', count: 1 }] }
      : path.endsWith('/annotations') ? { annotations: id === 1 ? annotations : [], sets, image_width: null, image_height: null }
      : { ...inputs.find(input => input.id === id), runs: [] };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  renderWithProviders(<Page linked={linked}/>, { user: alice, siteConfig: {} });
  await screen.findByRole('button', { name: /^Nothing to mark/ });
};
const selected = () => screen.queryByRole('region', { name: 'Selected annotation' });
const row = label => screen.findByRole('button', { name: new RegExp(`^${label}`) });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(copyLink).mockClear();
  written.mockClear();
});

describe('the annotation selected is in the address', () => {
  test('one people select, none when they unselect it, and nothing from another input', async () => {
    await render();
    expect(written).not.toHaveBeenCalled();
    fireEvent.click(await row('quiet'));
    await waitFor(() => expect(page.address).toBe('bbbbbbbbbbbbbbbb'));
    fireEvent.click(within(selected()).getByRole('button', { name: 'Unselect (Esc)' }));
    await waitFor(() => expect(page.address).toBe(''));
    fireEvent.click(await row('quiet'));
    await waitFor(() => expect(page.address).toBe('bbbbbbbbbbbbbbbb'));
    written.mockClear();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
    await screen.findByText('2 of 2');
    await screen.findByText('Not annotated');
    expect([page.address, written.mock.calls]).toEqual(['', []]);
  });

  test.each(['bbbbbbbbbbbbbbbb', '12'])('a link with %s selects it, and people select another', async linked => {
    await render(linked);
    await waitFor(() => expect(selected()).toHaveTextContent('drafts'));
    expect(written).not.toHaveBeenCalled();
    // another link, to the same input
    act(() => page.go('aaaaaaaaaaaaaaaa'));
    await waitFor(() => expect(selected()).toHaveTextContent('labels/sounds'));
    expect(written).not.toHaveBeenCalled();
    fireEvent.click(within(selected()).getByRole('button', { name: 'Unselect (Esc)' }));
    await waitFor(() => expect(page.address).toBe(''));
  });

  test('one that is gone: said, and the address stays', async () => {
    await render('cccccccccccccccc');
    expect(await screen.findByText("The annotation of this link isn't here: it was deleted, or you don't see its set")).toBeInTheDocument();
    expect([page.address, selected()]).toEqual(['cccccccccccccccc', null]);
  });
});

describe('Copy link', () => {
  test("the input's, else the one selected's, with who can't see it", async () => {
    await render();
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(copyLink).toHaveBeenLastCalledWith({ url: expect.not.stringContaining('annotation='), text: '1.log' });
    fireEvent.click(await row('loud'));
    fireEvent.click(within(selected()).getByRole('button', { name: 'Copy link' }));
    expect(copyLink).toHaveBeenLastCalledWith({ url: expect.stringContaining('annotation=aaaaaaaaaaaaaaaa'), text: 'loud, on 1.log' }, { what: 'the link to the annotation' });
    fireEvent.click(await row('quiet'));
    await waitFor(() => expect(selected()).toHaveTextContent('drafts'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy link' })[0]);
    expect(copyLink).toHaveBeenLastCalledWith(
      { url: expect.stringContaining('annotation=bbbbbbbbbbbbbbbb'), text: 'quiet, on 1.log' },
      expect.objectContaining({ message: 'Copied the link. Only you see this annotation: its set is personal.', intent: 'warning', action: expect.objectContaining({ text: 'Share the set with the project' }) }),
    );
  });
});

test('full screen stays from one input to the next, with where people are', async () => {
  await render();
  const holder = document.querySelector('[data-fullscreen-holder]');
  let shown = holder;
  const before = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => shown });
  document.exitFullscreen = vi.fn(() => { shown = null; document.dispatchEvent(new Event('fullscreenchange')); });
  try {
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
    const bar = within(within(holder).getByRole('contentinfo'));
    expect(bar.getByText('1 of 2')).toBeInTheDocument();
    expect(bar.getByRole('group', { name: 'Labels on the keys 1 to 9' })).toHaveTextContent('1loud');
    fireEvent.click(bar.getByRole('button', { name: 'Next input' }));
    expect(await bar.findByText('2 of 2')).toBeInTheDocument();
    expect(document.querySelector('[data-fullscreen-holder]')).toBe(holder);
    // no image there, whose viewer has this key
    fireEvent.keyDown(holder, { key: 'f' });
    expect(document.exitFullscreen).toHaveBeenCalled();
    expect(within(holder).queryByRole('button', { name: 'Exit full screen' })).not.toBeInTheDocument();
  } finally {
    delete document.exitFullscreen;
    if (before) Object.defineProperty(document, 'fullscreenElement', before);
    else delete document.fullscreenElement;
  }
});
