/**
 * Inputs selected on the Inputs page, then saved as a collection or added to one.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/inputsSelection
 */
import { act, screen, fireEvent, waitFor, within } from '@testing-library/react';

import { history } from '../../routing/router';
import { toaster } from '../../toaster';
import InputsPage from '../InputsPage';
import { SaveCollectionDialog, AddToCollectionDialog } from '../CollectionDialogs';
import { copyWithToast } from '../../utils/clipboard';
import { input, inputs, collection, stubApi, renderAt, query_of, tick, from_collection_menu, inputs_answer, matching_api } from './server';
import './viewerCode';

vi.mock('../../utils/clipboard', async original => ({ ...await original(), copyWithToast: vi.fn() }));

describe('selecting on the Inputs page', () => {
  test('select all matching, beyond those loaded, then save them with where they came from', async () => {
    const calls = stubApi({
      'GET /api/v1/inputs?': matching_api(450),
      'GET /api/v1/collections': { collections: [] },
      'POST /api/v1/collections': () => [201, collection({ id: 9, name: 'night/all', latest_version: 1 })],
    });
    renderAt('inputs', '/p/inputs?folder=night&q=street', <InputsPage/>);
    const tile = await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    // the thumbnails say the project they're seen from: the server checks it sees the input
    expect(tile.querySelector('img')).toHaveAttribute('src', '/api/v1/inputs/1/thumbnail?project=p');
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 450' }));
    expect(await screen.findByText('450 inputs selected')).toBeInTheDocument();
    const ids_call = calls.find(c => c.url.includes('fields=id'));
    expect(ids_call.url).toContain('folder=night');
    expect(ids_call.url).toContain('q=street');
    const bar = screen.getByRole('region', { name: 'Selection' });
    // their paths aren't all loaded
    expect(within(bar).getByRole('button', { name: 'Copy paths' })).toHaveAttribute('aria-disabled', 'true');

    await from_collection_menu(bar, 'Save as collection…');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('450 inputs')).toBeInTheDocument();
    const notes = 'search "street", folder night — 450 inputs';
    expect(within(dialog).getByLabelText(/Notes for version 1/)).toHaveValue(notes);
    fireEvent.change(within(dialog).getByLabelText('Collection name'), { target: { value: 'night/all' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save collection' }));
    await waitFor(() => expect(calls.some(c => c.method === 'POST')).toBe(true));
    const body = calls.find(c => c.method === 'POST').body;
    expect(body.inputs).toEqual(Array.from({ length: 450 }, (_, i) => i + 1));
    expect(body.notes).toBe(notes);
    await waitFor(() => expect(toaster.show).toHaveBeenCalled());
    const open = vi.mocked(toaster.show).mock.calls.at(-1)[0].action;
    expect(open.text).toBe('Open collection');
    // a link to it, and a plain click navigates in the app
    expect(open.href).toMatch(/^\/p\/collections\/\w+$/);
    const push = vi.spyOn(history, 'push').mockImplementation(() => {});
    const click = { button: 0, preventDefault: vi.fn() };
    open.onClick(click);
    expect(click.preventDefault).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith(open.href);
    push.mockRestore();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument());
  });

  test('Shift and a click on a checkbox select up to it', async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await tick('IMG_0001.raw');
    await tick('IMG_0003.raw', { shiftKey: true });
    expect(within(screen.getByRole('region', { name: 'Selection' })).getByText('3 inputs selected')).toBeInTheDocument();
  });

  // (the viewer's code comes after the page)
  const shown_place = async () => within(await screen.findByRole('dialog')).getAllByText(/ of \d+$/)[0].textContent;

  test('a click opens, whatever is selected', async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(), ...Object.fromEntries(inputs.map(i => [`GET /api/v1/inputs/${i.id}`, { ...i, runs: [], same_path: [] }])), 'GET /api/v1/collections': { collections: [] } });
    renderAt('project-inputs', '/p/inputs', <InputsPage/>);
    await tick(/IMG_0002/);
    expect(query_of().input).toBeUndefined();
    fireEvent.click(screen.getByRole('gridcell', { name: /IMG_0004/ }));
    await waitFor(() => expect(query_of().input).toBe(input(4).path));
    // among all of them
    expect(await shown_place()).toBe('IMG_0004.raw, 4 of 6');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(query_of().input).toBeUndefined());
    expect(within(screen.getByRole('region', { name: 'Selection' })).getByText('1 input selected')).toBeInTheDocument();
  });

  test('selected: Annotate goes through them', async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(), ...Object.fromEntries(inputs.map(i => [`GET /api/v1/inputs/${i.id}`, { ...i, runs: [], same_path: [] }])), 'GET /api/v1/collections': { collections: [] } });
    renderAt('project-inputs', '/p/inputs', <InputsPage/>);
    // in the order of the list, whatever was selected first
    for (const name of [/IMG_0005/, /IMG_0002/]) await tick(name);
    const bar = within(screen.getByRole('region', { name: 'Selection' }));
    // the same order on every page
    expect(bar.getAllByRole('button').map(button => button.textContent)).toEqual(['Clear', 'Select all 6', 'Annotate', 'Copy paths', 'Collection']);
    fireEvent.click(bar.getByRole('button', { name: 'Annotate' }));
    await waitFor(() => expect(query_of().input).toBe(input(2).path));
    expect(await shown_place()).toBe('IMG_0002.raw, 1 of 2');
    fireEvent.keyDown(window, { key: 'PageDown' });
    await waitFor(() => expect(query_of().input).toBe(input(5).path));
    await waitFor(async () => expect(await shown_place()).toBe('IMG_0005.raw, 2 of 2'));
  });

  // bug: it opened the 60 loaded, and said "1 of 60"
  test('selected, but not all loaded: Annotate says why it cannot', async () => {
    stubApi({ 'GET /api/v1/inputs?': matching_api(450), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 450' }));
    const bar = within(await screen.findByRole('region', { name: 'Selection' }));
    // all of them: it's the list, which loads as people go
    await waitFor(() => expect(bar.getByRole('button', { name: 'Annotate' })).toBeEnabled());
    await tick('IMG_0001.raw');
    expect(bar.getByText('449 inputs selected')).toBeInTheDocument();
    const annotate = bar.getByRole('button', { name: 'Annotate' });
    expect(annotate).toHaveAttribute('aria-disabled', 'true');
    fireEvent.mouseEnter(annotate.parentElement);
    expect(await screen.findByText(/^Only \d+ of them are loaded here: save them as a collection to annotate them all/)).toBeInTheDocument();
  });

  // (Ctrl+click on a tile's name opens a tab, and the link keeps the focus)
  test.each(['link', 'checkbox'])('the arrows also move from the %s of a tile', async role => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const first = await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    const name = within(first).getByRole(role);
    act(() => name.focus());
    fireEvent.keyDown(name, { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByRole('gridcell', { name: 'IMG_0002.raw' })).toHaveFocus());
    // Space is the checkbox's own: the browser ticks it, once
    expect(fireEvent.keyDown(name, { key: ' ' })).toBe(role === 'checkbox');
  });

  test('a ctrl+click after selecting all matching unselects one, Escape clears', async () => {
    stubApi({ 'GET /api/v1/inputs?': matching_api(450), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 450' }));
    const bar = await screen.findByRole('region', { name: 'Selection' });
    await waitFor(() => expect(within(bar).getByText('450 inputs selected')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('gridcell', { name: 'IMG_0002.raw' }), { ctrlKey: true });
    expect(within(bar).getByText('449 inputs selected')).toBeInTheDocument();
    // on a Mac
    fireEvent.click(screen.getByRole('gridcell', { name: 'IMG_0001.raw' }), { metaKey: true });
    expect(within(bar).getByText('448 inputs selected')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument());
  });

  test('filters that match more than a collection holds ask to narrow them', async () => {
    const calls = stubApi({ 'GET /api/v1/inputs?': matching_api(60000), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    const button = await screen.findByRole('button', { name: 'Select all 60,000' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.mouseEnter(button);
    expect(await screen.findByText(/A collection holds at most 50,000 inputs/)).toBeInTheDocument();
    expect(calls.some(c => c.url.includes('fields=id'))).toBe(false);
  });

  test('the server may say there are too many after all', async () => {
    stubApi({ 'GET /api/v1/inputs?': matching_api(450, { too_many: true }), 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    fireEvent.click(await screen.findByRole('button', { name: 'Select all 450' }));
    await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ intent: 'warning' })));
    expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument();
  });

  test('selecting everything when all are loaded says so in the notes', async () => {
    const calls = stubApi({
      'GET /api/v1/inputs?': inputs_answer(),
      'GET /api/v1/collections': { collections: [] },
      'POST /api/v1/collections': () => [201, collection({ id: 9, name: 'all', latest_version: 1 })],
    });
    renderAt('inputs', '/p/inputs?live=0', <InputsPage/>);
    await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'a', ctrlKey: true });
    await from_collection_menu(screen.getByRole('region', { name: 'Selection' }), 'Save as collection…');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/Notes for version 1/)).toHaveValue('all inputs — 6 inputs');
    expect(calls.some(c => c.url.includes('fields=id'))).toBe(false);
  });

  test('select inputs, then save them as a collection', async () => {
    const calls = stubApi({
      'GET /api/v1/inputs?': inputs_answer(),
      'GET /api/v1/collections': { collections: [] },
      'POST /api/v1/collections': () => [201, collection({ id: 9, name: 'night/hard', latest_version: 1 })],
    });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await tick('IMG_0001.raw');
    fireEvent.click(screen.getByRole('gridcell', { name: 'IMG_0003.raw' }), { shiftKey: true });
    const bar = screen.getByRole('region', { name: 'Selection' });
    expect(within(bar).getByText('3 inputs selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('gridcell', { name: 'IMG_0002.raw' }), { ctrlKey: true });
    expect(within(bar).getByText('2 inputs selected')).toBeInTheDocument();

    await from_collection_menu(bar, 'Save as collection…');
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('p:')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Collection name'), { target: { value: ' night / hard ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save collection' }));
    await waitFor(() => expect(calls.some(c => c.method === 'POST')).toBe(true));
    // personal by default, like milestones
    expect(calls.find(c => c.method === 'POST').body).toEqual({ project: 'p', name: 'night/hard', inputs: [1, 3], notes: 'picked by hand — 2 inputs', shared: false });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument());
  });

  test('developers share a collection with the project when they save it, others make personal ones', async () => {
    const calls = stubApi({
      'GET /api/v1/inputs?': inputs_answer(),
      'GET /api/v1/collections': { collections: [], can_create: true, can_share: true },
      'POST /api/v1/collections': () => [201, collection({ id: 9, name: 'night/hard', latest_version: 1, shared: true })],
    });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await tick('IMG_0001.raw');
    await from_collection_menu(screen.getByRole('region', { name: 'Selection' }), 'Save as collection…');
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Collection name'), { target: { value: 'night/hard' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Everyone on the project' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save collection' }));
    await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body?.shared).toBe(true));
  });

  test('users who can\'t create collections (signed out) see why', async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/collections': { collections: [], can_create: false } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    await tick('IMG_0001.raw');
    const bar = screen.getByRole('region', { name: 'Selection' });
    await waitFor(() => expect(within(bar).getByRole('button', { name: 'Collection' })).toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(within(bar).getByRole('button', { name: 'Collection' }));
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    fireEvent.mouseEnter(within(bar).getByRole('button', { name: 'Collection' }));
    expect(await screen.findByText(/Sign in to save collections/)).toBeInTheDocument();
    // copying paths needs nothing: their full path
    fireEvent.click(within(bar).getByRole('button', { name: 'Copy path' }));
    expect(copyWithToast).toHaveBeenCalledWith('/data/captures/night/street/IMG_0001.raw', { what: 'the path' });
  });

  test('the keyboard: arrows, shift, space, Enter opens the viewer, Escape closes it', async () => {
    stubApi({ 'GET /api/v1/inputs?': inputs_answer(), 'GET /api/v1/inputs/2': { ...input(2), runs: [] }, 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <InputsPage/>);
    const first = await screen.findByRole('gridcell', { name: 'IMG_0001.raw' });
    const grid = screen.getByRole('grid');
    // (a click would open it)
    act(() => first.focus());
    fireEvent.keyDown(grid, { key: 'ArrowRight', shiftKey: true });
    expect(screen.getByText('2 inputs selected')).toBeInTheDocument();
    fireEvent.keyDown(grid, { key: ' ' });
    expect(screen.getByText('1 input selected')).toBeInTheDocument();
    fireEvent.keyDown(grid, { key: 'Enter' });
    await waitFor(() => expect(query_of().input).toBe('night/street/IMG_0002.raw'));
    const viewer = await screen.findByRole('dialog', { name: 'IMG_0002.raw, 2 of 6' });
    expect(viewer).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(query_of().input).toBe('night/street/IMG_0003.raw'));
    fireEvent.click(screen.getByRole('button', { name: 'Close the viewer' }));
    await waitFor(() => expect(query_of().input).toBeUndefined());
  });
});

describe('the save dialog', () => {
  test('a name that exists: open it, or add the inputs to it', async () => {
    const existing = collection({ id: 4, name: 'night/hard', latest_version: 2 });
    const calls = stubApi({
      'POST /api/v1/collections/4/versions': () => [201, { ...existing, latest_version: 3 }],
      'POST /api/v1/collections': () => [409, { error: 'name_taken', id: 4 }],
      'GET /api/v1/collections/4/inputs': { inputs: [input(1)], total: 1 },
      'GET /api/v1/collections': { collections: [existing] },
    });
    const onClose = vi.fn();
    renderAt('inputs', '/p/inputs', <SaveCollectionDialog project="p" inputs={[input(1), input(2)]} isOpen onClose={onClose}/>);
    expect([...document.querySelectorAll('.qa-strip-thumb img')].map(img => img.getAttribute('src'))).toEqual(['/api/v1/inputs/1/thumbnail?project=p', '/api/v1/inputs/2/thumbnail?project=p']);
    fireEvent.change(screen.getByLabelText('Collection name'), { target: { value: 'night/hard' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    expect(await screen.findByText('night / hard already exists')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open it' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add the 2 inputs to it' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.find(c => c.url === '/api/v1/collections/4/versions').body).toEqual({ inputs: [1, 2], base_version: 2, notes: 'Added 1 input' });
  });

  test('adding says how many are already in the collection', async () => {
    const target = collection({ id: 4, name: 'night/hard', latest_version: 2, size: 2 });
    const calls = stubApi({
      'POST /api/v1/collections/4/versions': () => [201, { ...target, latest_version: 3 }],
      'GET /api/v1/collections/4/inputs': { inputs: [input(1), input(2)], total: 2 },
      'GET /api/v1/collections/4': target,
      'GET /api/v1/collections': { collections: [target] },
    });
    const onClose = vi.fn();
    // ids without every Input loaded: after "Select all matching"
    renderAt('inputs', '/p/inputs', <AddToCollectionDialog project="p" ids={[1, 2, 3, 4]} inputs={[input(1)]} notes='folder night — 4 inputs' isOpen onClose={onClose} initial={4}/>);
    expect(await screen.findByText(/2 already in it, 2 will be added/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save version 3' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // the notes say how many were added, then where they came from
    expect(calls.find(c => c.url === '/api/v1/collections/4/versions').body).toEqual({ inputs: [1, 2, 3, 4], base_version: 2, notes: 'Added 2 inputs. folder night — 4 inputs' });
    const open = vi.mocked(toaster.show).mock.calls.at(-1)[0].action;
    expect(open.text).toBe('Open collection');
    // a link to it, and a plain click navigates in the app
    expect(open.href).toMatch(/^\/p\/collections\/\w+$/);
    const push = vi.spyOn(history, 'push').mockImplementation(() => {});
    const click = { button: 0, preventDefault: vi.fn() };
    open.onClick(click);
    expect(click.preventDefault).toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith(open.href);
    push.mockRestore();
  });

  test('adding inputs that are all in it already: nothing to save', async () => {
    const target = collection({ id: 4, name: 'night/hard', latest_version: 2, size: 2 });
    stubApi({ 'GET /api/v1/collections/4/inputs': { inputs: [input(1), input(2)], total: 2 }, 'GET /api/v1/collections': { collections: [target] } });
    renderAt('inputs', '/p/inputs', <AddToCollectionDialog project="p" ids={[2, 1]} isOpen onClose={() => {}} initial={4}/>);
    expect(await screen.findByText(/All 2 are already in it/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save version 3' })).toBeDisabled();
  });

  test("names the server wouldn't take are explained before saving", async () => {
    const calls = stubApi({ 'GET /api/v1/collections': { collections: [] } });
    renderAt('inputs', '/p/inputs', <SaveCollectionDialog project="p" inputs={[input(1)]} isOpen onClose={() => {}}/>);
    fireEvent.change(screen.getByLabelText('Collection name'), { target: { value: 'what?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save collection' }));
    expect(await screen.findByText(/not “\?”/)).toBeInTheDocument();
    expect(calls.some(c => c.method === 'POST')).toBe(false);
  });
});
