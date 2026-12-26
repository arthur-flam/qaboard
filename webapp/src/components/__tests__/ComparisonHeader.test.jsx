// The comparison header: a row for the new results, one for each reference, which say why the reference is there
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { unstable_HistoryRouter as HistoryRouter, useLocation } from 'react-router';

import { ComparisonProvider, useComparison } from '../../hooks';
import { history, matchRoutes, RouteMatch } from '../../router';
import { routes } from '../../routes';
import { makeQueryClient } from '../../test-utils';
import { milestonesQuery, index_milestones } from '../../milestones/api';
import { ComparisonHeader } from '../ComparisonHeader';
import { commit_header_height } from '../layout';
import { toaster } from '../../toaster';

const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40), d = 'd'.repeat(40), e = 'e'.repeat(40), f = 'f'.repeat(40);
const branches = { [a]: 'feature/denoise', [b]: 'master', [c]: 'release/1.0', [d]: 'feature/denoise', [e]: 'other', [f]: 'other' };
// a, b, c... were committed one day after the other
const commit = id => ({
  id, branch: branches[id], message: `Commit ${id.slice(0, 3)}`, committer_name: 'Ada', authored_datetime: `2026-09-0${'abcdef'.indexOf(id[0]) + 1}T10:00:00Z`, data: {},
  batches: { default: { id: 1, label: 'default', valid_outputs: 3, failed_outputs: 0, outputs: {} }, nightly: { id: 2, label: 'nightly', valid_outputs: 9, outputs: {} } },
});

const Labels = () => {
  const { labels, references, selected, selected_views } = useComparison();
  return <>
    <span data-testid="labels">{labels.new} vs {labels.reference}</span>
    <span data-testid="names">{references.map(r => r.display_label).join(', ')}</span>
    <span data-testid="height">{commit_header_height({ selected_views, references })}</span>
    <span data-testid="ref_index">{selected.ref_index}</span>
  </>;
};
const Page = () => {
  const { pathname } = useLocation();
  const { match } = matchRoutes(routes, pathname);
  return <RouteMatch match={match}><ComparisonProvider><ComparisonHeader/><Labels/></ComparisonProvider></RouteMatch>;
};
const show = url => {
  act(() => history.replace(url));
  const queryClient = makeQueryClient();
  queryClient.setQueryData(milestonesQuery('p').queryKey, index_milestones([
    { id: 1, project: 'p', commit: c, batch: 'default', label: 'release 1.0', is_mine: true },
  ]));
  render(<QueryClientProvider client={queryClient}><HistoryRouter history={history}><Page/></HistoryRouter></QueryClientProvider>);
};
const query = () => new URLSearchParams(window.location.search);
// the commits of the references not shown, in order, whatever how the link writes them
const compared_commits = () => {
  const params = [...query().entries()];
  const simple = params.filter(([key]) => key === 'compare').map(([, value]) => value);
  const indexed = params.filter(([key]) => /^compare\[\d+\]\[commit\]$/.test(key)).map(([, value]) => value);
  return simple.length ? simple : indexed;
};
const header = () => within(screen.getByRole('region', { name: 'What we compare' }));

beforeEach(() => {
  vi.spyOn(toaster, 'show').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async url => {
    const { pathname } = new URL(url, 'http://localhost');
    if (pathname.startsWith('/api/v1/project')) return new Response(JSON.stringify({ git: {}, qatools_config: { project: { reference_branch: 'master' } } }));
    const id = pathname.match(/^\/api\/v1\/commit\/(\w+)$/)?.[1];
    if (id) return new Response(JSON.stringify(commit(id)));
    // without an id: the latest commit of the reference branch
    if (pathname === '/api/v1/commit/') return new Response(JSON.stringify(commit(b)));
    return new Response('{}');
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('says why the reference is there, and calls it so: the latest commit of the reference branch', async () => {
  show(`/p/commit/${a}`);
  await waitFor(() => expect(screen.getByTestId('labels')).toHaveTextContent('new vs master'));
  expect(header().getByText('Latest on master')).toBeInTheDocument();
  // two rows
  expect(screen.getByTestId('height')).toHaveTextContent(String(8 + 2 * 36));
});

test('milestones, and commits from the same branch', async () => {
  show(`/p/commit/${d}?reference=${c}&compare=${a}`);
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('release 1.0, aaaaaaa'));
  // a milestone says its notes, else its commit's message
  expect(await header().findByText('Commit ccc')).toBeInTheDocument();
  expect(await header().findByText('Earlier on this branch')).toBeInTheDocument();
  // every row has its commit's short id
  expect(header().getByRole('button', { name: 'Copy the commit id aaaaaaa' })).toBeInTheDocument();
});

test('without a reference, the row says to pick one', async () => {
  show(`/p/commit/${d}?reference=`);
  expect(await header().findByRole('button', { name: /^No reference: pick one/ })).toBeInTheDocument();
});

test('one link and one refresh for the page: it reloads all the results compared', async () => {
  show(`/p/commit/${d}?reference=${c}&compare=${a}`);
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('release 1.0, aaaaaaa'));
  expect(header().getAllByRole('button', { name: 'Copy a link to this page' })).toHaveLength(1);
  const reload = header().getByRole('button', { name: 'Reload the results compared' });
  expect(header().getAllByRole('button', { name: 'Reload the results compared' })).toHaveLength(1);
  // on the first row
  expect(reload.closest('.qa-row')).toHaveTextContent('new');
  await waitFor(() => expect(reload).toBeEnabled());
  fetch.mockClear();
  fireEvent.click(reload);
  await waitFor(() => {
    const asked = fetch.mock.calls.map(([url]) => new URL(url, 'http://localhost').pathname);
    for (const id of [d, c, a]) expect(asked).toContain(`/api/v1/commit/${id}`);
  });
});

test('another project: its name shows in full in a tooltip', async () => {
  show(`/p/commit/${a}?reference=${b}&ref_project=team/research/image-pipeline-v2`);
  const tag = await header().findByTitle('Results from the project team/research/image-pipeline-v2');
  expect(tag).toHaveTextContent('team/research/image-pipeline-v2');
});

test('a newer commit of the same branch is later, not earlier', async () => {
  show(`/p/commit/${a}?reference=${d}`);
  await waitFor(() => expect(header().getByText('Later on this branch')).toBeInTheDocument());
});

test('names given by default ("ref 2") are not names: rows say why the reference is there', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${d}&label_ref=ref`);
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('master, ddddddd'));
  expect(header().queryByText('ref 2')).not.toBeInTheDocument();
});

test('the same commit with another batch is called by its batch', async () => {
  show(`/p/commit/${a}?reference=${a}&batch_ref=nightly`);
  await waitFor(() => expect(screen.getByTestId('labels')).toHaveTextContent('new vs nightly'));
  expect(header().getByText(/Same commit as new/)).toBeInTheDocument();
});

const baseline_row = () => header().getByText('baseline').closest('.qa-row');

test('one baseline, highlighted: the reference compared by default, r moves it, new can be it', async () => {
  show(`/p/commit/${a}?reference=${c}&compare=${d}`);
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('release 1.0, ddddddd'));
  // the reference compared is the baseline at first; every row has its button, pressed on the baseline
  await waitFor(() => expect(baseline_row()).toHaveTextContent('release 1.0'));
  expect(header().getByRole('button', { name: 'release 1.0 is the baseline' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(header().getByRole('button', { name: 'Make ddddddd the baseline' }));
  await waitFor(() => expect(query().get('reference')).toBe(d));
  expect(query().get('base')).toBe(null);
  expect(screen.getByTestId('ref_index')).toHaveTextContent('1');
  await waitFor(() => expect(baseline_row()).toHaveTextContent('ddddddd'));
  expect(screen.getByTestId('names')).toHaveTextContent('release 1.0, ddddddd');

  // r: the baseline follows the reference compared
  fireEvent.keyDown(document.body, { key: 'r' });
  await waitFor(() => expect(query().get('reference')).toBe(c));
  expect(screen.getByTestId('ref_index')).toHaveTextContent('0');
  await waitFor(() => expect(baseline_row()).toHaveTextContent('release 1.0'));
  // new: it stays the baseline when r compares with the next reference
  fireEvent.click(header().getByRole('button', { name: 'Make new the baseline' }));
  await waitFor(() => expect(query().get('base')).toBe('new'));
  await waitFor(() => expect(baseline_row()).toHaveTextContent('new'));
  fireEvent.keyDown(document.body, { key: 'r' });
  await waitFor(() => expect(query().get('reference')).toBe(d));
  expect(query().get('base')).toBe('new');
  // ...and a reference again
  fireEvent.click(header().getByRole('button', { name: 'Make release 1.0 the baseline' }));
  await waitFor(() => expect(query().get('base')).toBe(null));
  expect(query().get('reference')).toBe(c);
});

// Chrome sends a keydown without a key when people pick a suggestion of an <input list>
test('a keydown without a key is no shortcut', async () => {
  show(`/p/commit/${a}?reference=${c}&compare=${d}`);
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('release 1.0, ddddddd'));
  const onError = vi.fn(event => event.preventDefault());
  window.addEventListener('error', onError);
  fireEvent(document.body, new Event('keydown', { bubbles: true }));
  window.removeEventListener('error', onError);
  expect(onError).not.toHaveBeenCalled();
  expect(query().get('reference')).toBe(c);
});

test('links from before: ?anchor=reference and no base both mean the reference compared', async () => {
  show(`/p/commit/${a}?reference=${c}&compare=${d}&anchor=reference`);
  await waitFor(() => expect(baseline_row()).toHaveTextContent('release 1.0'));
});

test('the swap button swaps the new results and the reference compared', async () => {
  show(`/p/commit/${a}?reference=${e}`);
  await waitFor(() => expect(header().getByRole('button', { name: /^Swap new and / })).toBeInTheDocument());
  fireEvent.click(header().getByRole('button', { name: /^Swap new and / }));
  await waitFor(() => expect(window.location.pathname).toBe(`/p/commit/${e}`));
  expect(query().get('reference')).toBe(a);
});

test('the swap button stays at the start of the first row with several references', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${e}`);
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('master, eeeeeee'));
  const swap = header().getByRole('button', { name: 'Swap new and master' });
  expect(swap.closest('.qa-row-slot')).toBe(swap.closest('.qa-row').firstElementChild);
});

test('the author is read once: the avatar next to the name is decorative', async () => {
  show(`/p/commit/${a}?reference=${b}`);
  await waitFor(() => expect(header().getAllByText('Ada,')).toHaveLength(2));
  // text, not a button: a row's commit field is what changes it
  expect(header().queryByRole('button', { name: /Ada/ })).toBeNull();
  expect(header().queryByRole('img', { name: /Ada/ })).toBeNull();
});

test('past 6 references, they scroll, the footer says how many are out of sight, and all can show', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${c}&compare=${d}&compare=${e}&compare=${f}&compare=${'1'.repeat(40)}&compare=${'2'.repeat(40)}`);
  await waitFor(() => expect(header().getByText('7 references')).toBeInTheDocument());
  // 5 rows and a half, and the footer
  expect(screen.getByTestId('height')).toHaveTextContent(String(8 + 36 + 5.5 * 36 + 26));
  fireEvent.click(header().getByRole('button', { name: 'Show all' }));
  expect(await header().findByRole('button', { name: 'Show fewer' })).toBeInTheDocument();
  fireEvent.click(header().getByRole('button', { name: 'Show fewer' }));
});

test('with one reference shown there is no baseline to choose, as with one reference', async () => {
  // one at a time, or every other reference unchecked: the page compares new with the reference
  show(`/p/commit/${a}?reference=${b}&compare[0][commit]=${e}&compare[0][together]=0`);
  await waitFor(() => expect(header().getByRole('checkbox', { name: 'Show eeeeeee' })).not.toBeChecked());
  expect(header().queryByText('baseline')).not.toBeInTheDocument();
  expect(header().queryByRole('button', { name: /the baseline$/ })).not.toBeInTheDocument();
  // checking it brings the baseline back, on the reference compared
  fireEvent.click(header().getByRole('checkbox', { name: 'Show eeeeeee' }));
  await waitFor(() => expect(baseline_row()).toHaveTextContent('master'));
  expect(header().getAllByRole('button', { name: /^Make .* the baseline$/ })).toHaveLength(2);
});

test('checkboxes hide references everywhere, new and the reference compared are always shown; references can be removed', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${e}`);
  const shown = name => header().getByRole('checkbox', { name: `Show ${name}` });
  await waitFor(() => expect(shown('eeeeeee')).toBeChecked());
  fireEvent.click(shown('eeeeeee'));
  await waitFor(() => expect(shown('eeeeeee')).not.toBeChecked());
  // the reference compared is always shown: checked, and it says why. New has no checkbox: it can't be hidden
  const locked = header().getByRole('checkbox', { name: 'master is always shown' });
  expect(locked).toBeChecked();
  expect(locked).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(locked);
  expect(locked).toBeChecked();
  expect(header().queryByRole('checkbox', { name: 'Show new' })).not.toBeInTheDocument();
  expect(header().getAllByRole('checkbox')).toHaveLength(2);
  // the row unchecked is still on the page, and says it's hidden
  expect(header().getByText('hidden').closest('.qa-row')).toHaveTextContent('eeeeeee');
  fireEvent.click(header().getByRole('button', { name: 'Actions on eeeeeee' }));
  fireEvent.click(await screen.findByText('Remove from comparison'));
  await waitFor(() => expect(query().getAll('compare')).toEqual([]));
  // it can be undone
  await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Removed eeeeeee from the comparison' }), 'remove-reference'));
  act(() => toaster.show.mock.calls.find(([, key]) => key === 'remove-reference')[0].action.onClick());
  await waitFor(() => expect(compared_commits()).toEqual([e]));
});

test('with new as the baseline, the reference compared can be hidden too, but not the last one shown', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${e}&base=new`);
  const shown = name => header().getByRole('checkbox', { name: `Show ${name}` });
  await waitFor(() => expect(shown('master')).toBeChecked());
  expect(shown('master')).not.toHaveAttribute('aria-disabled');
  fireEvent.click(shown('master'));
  // eeeeeee is compared now, new stays the baseline
  await waitFor(() => expect(query().get('reference')).toBe(e));
  expect(query().get('base')).toBe('new');
  await waitFor(() => expect(shown('master')).not.toBeChecked());
  // the only reference shown: locked
  expect(header().getByRole('checkbox', { name: 'eeeeeee is always shown' })).toHaveAttribute('aria-disabled', 'true');
});

test('on a row, Delete removes the reference, Alt+arrows move it', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${e}&compare=${f}`);
  await waitFor(() => expect(header().getByRole('button', { name: 'Actions on fffffff' })).toBeInTheDocument());
  const row = header().getByRole('button', { name: 'Actions on fffffff' }).closest('.qa-row');
  fireEvent.keyDown(row, { key: 'ArrowUp', altKey: true });
  await waitFor(() => expect(compared_commits()).toEqual([f, e]));
  fireEvent.keyDown(header().getByRole('button', { name: 'Actions on eeeeeee' }).closest('.qa-row'), { key: 'Delete' });
  await waitFor(() => expect(compared_commits()).toEqual([f]));
});

test('with a filter, the row says how many runs match', async () => {
  show(`/p/commit/${a}?reference=${b}&filter=nothing-matches`);
  await waitFor(() => expect(header().getByTitle('0 of the 0 runs match the filter')).toBeInTheDocument());
});

test('runs outside git: whose runs they are, without placeholders for their commit, and nothing to compare yet', async () => {
  const local = '<local:alice>';
  // the server's placeholder commit: no message, the placeholder as its branch. It is the default reference of a
  // project with no other commit
  const placeholder = { ...commit(a), id: local, message: '<NA>', branch: local, committer_name: 'alice',
    batches: { '@alice| default': { id: 3, label: '@alice| default', valid_outputs: 1, failed_outputs: 0, outputs: {} } } };
  fetch.mockImplementation(async url => {
    const { pathname } = new URL(url, 'http://localhost');
    if (pathname.startsWith('/api/v1/project')) return new Response(JSON.stringify({ git: {}, qatools_config: {} }));
    if (decodeURIComponent(pathname).startsWith('/api/v1/commit/')) return new Response(JSON.stringify(placeholder));
    return new Response('{}');
  });
  show(`/p/commit/${encodeURIComponent(local)}?batch=${encodeURIComponent('@alice| default')}`);
  expect(await header().findByText("Runs from alice's machine")).toBeInTheDocument();
  expect(await header().findByText(/The same runs as/)).toBeInTheDocument();
  expect(header().queryByText(/<local/)).toBeNull();
  expect(header().queryByText('<NA>')).toBeNull();
  expect(header().queryByText('Same runs')).toBeNull();
});

const undo = () => act(() => toaster.show.mock.calls.findLast(([, key]) => key === 'selection-undo')[0].action.onClick());

test('swaps can be undone, and the baseline stays when another reference is swapped', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${c}`);
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('master, release 1.0'));
  const before = window.location.href;
  fireEvent.click(header().getByRole('button', { name: 'Actions on release 1.0' }));
  fireEvent.click(await screen.findByText(/^Swap with new/));
  await waitFor(() => expect(window.location.pathname).toBe(`/p/commit/${c}`));
  expect(query().get('reference')).toBe(b);
  expect(compared_commits()).toEqual([a]);
  await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Swapped new and release 1.0' }), 'selection-undo'));
  undo();
  await waitFor(() => expect(window.location.href).toBe(before));
  // ⇅ too
  fireEvent.click(header().getByRole('button', { name: 'Swap new and master' }));
  await waitFor(() => expect(window.location.pathname).toBe(`/p/commit/${b}`));
  undo();
  await waitFor(() => expect(window.location.href).toBe(before));
});

test('removing the baseline says what the page compares with now', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${c}`);
  const name = await header().findByRole('button', { name: 'master: rename' });
  await header().findByRole('button', { name: 'release 1.0: rename' });
  fireEvent.keyDown(name, { key: 'Delete' });
  await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Removed master from the comparison: compared with release 1.0 now' }), 'remove-reference'));
  // the keys still work: the focus is on the row that took its place
  await waitFor(() => expect(header().getByRole('button', { name: 'release 1.0: rename' })).toHaveFocus());
});

test('the focus follows a row moved, and the name edited', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${e}&compare=${f}`);
  const name = await header().findByRole('button', { name: 'fffffff: rename' });
  name.focus();
  fireEvent.keyDown(name, { key: 'ArrowUp', altKey: true });
  await waitFor(() => expect(compared_commits()).toEqual([f, e]));
  await waitFor(() => expect(header().getByRole('button', { name: 'fffffff: rename' })).toHaveFocus());
  fireEvent.keyDown(document.activeElement, { key: 'F2' });
  const input = await header().findByRole('textbox', { name: /Name instead of/ });
  fireEvent.change(input, { target: { value: 'try 2' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(header().getByRole('button', { name: 'try 2: rename' })).toHaveFocus());
});

test('a milestone called something else on this page shows that name, compared or not', async () => {
  show(`/p/commit/${a}?reference=${b}&compare[0][commit]=${c}&compare[0][label]=ours`);
  expect(await header().findByRole('button', { name: 'ours: rename' })).toBeInTheDocument();
});

test('rows are groups that say what they are, and what is compared is said', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${c}`);
  expect(await header().findByRole('group', { name: 'Reference master, the baseline' })).toBeInTheDocument();
  expect(header().getByRole('group', { name: 'Reference release 1.0' })).toBeInTheDocument();
  expect(header().getByRole('status')).toHaveTextContent('Comparing new with master (the baseline), release 1.0');
});

test('with new as the baseline, the row new is compared with says so', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${c}&base=new`);
  expect(await header().findByRole('group', { name: 'Reference master, compared with new' })).toBeInTheDocument();
  expect(header().getByText('new vs this').closest('.qa-row')).toHaveTextContent('master');
  fireEvent.keyDown(document.body, { key: 'r' });
  await waitFor(() => expect(header().getByText('new vs this').closest('.qa-row')).toHaveTextContent('release 1.0'));
  // with a reference as the baseline, it's the one compared: one badge says it
  fireEvent.click(header().getByRole('button', { name: 'Make master the baseline' }));
  await waitFor(() => expect(header().queryByText('new vs this')).toBeNull());
});

describe('people act faster than the page renders', () => {
  // both in the same tick: the page still shows the first state
  test('an addition, then a swap: both count', async () => {
    show(`/p/commit/${a}?reference=${b}`);
    await waitFor(() => expect(header().getAllByRole('button', { name: /^Batch: / })).toHaveLength(2));
    fireEvent.click(header().getAllByRole('button', { name: /^Batch: / })[0]);
    const nightly = await waitFor(() => document.querySelector('.qa-batch-add') ?? Promise.reject(new Error('no batches yet')));
    act(() => {
      nightly.click();
      // again: it's there already
      nightly.click();
      header().getByRole('button', { name: 'Swap new and master' }).click();
    });
    // the swap keeps the reference added
    await waitFor(() => expect(window.location.pathname).toBe(`/p/commit/${b}`));
    expect(query().get('reference')).toBe(a);
    expect(query().get('compare[0][batch]')).toBe('nightly');
    expect(query().has('compare[1][commit]')).toBe(false);
  });

  test('two removals never remove a row people did not choose', async () => {
    show(`/p/commit/${a}?reference=${b}&compare=${e}&compare=${f}`);
    const row = await header().findByRole('group', { name: 'Reference eeeeeee' });
    act(() => {
      for (let i = 0; i < 2; i++) row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    });
    await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent(/^master, fffffff$/));
  });

  test('r twice goes two references further', async () => {
    show(`/p/commit/${a}?reference=${b}&compare=${e}&compare=${f}`);
    await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('master, eeeeeee, fffffff'));
    act(() => {
      for (let i = 0; i < 2; i++) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', cancelable: true }));
    });
    await waitFor(() => expect(screen.getByTestId('ref_index')).toHaveTextContent('2'));
  });
});

test('after a swap, both rows still say their branch', async () => {
  show(`/p/commit/${a}?reference=${b}`);
  fireEvent.click(await header().findByRole('button', { name: 'Swap new and master' }));
  await waitFor(() => expect(window.location.pathname).toBe(`/p/commit/${b}`));
  await waitFor(() => expect(header().getByRole('group', { name: 'New results' })).toHaveTextContent('master'));
  expect(header().getByRole('group', { name: /^Reference/ })).toHaveTextContent('feature/denoise');
});

test('r keeps the focus on the row people are on', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${e}`);
  const button = await header().findByRole('button', { name: 'Make eeeeeee the baseline' });
  button.focus();
  fireEvent.keyDown(button, { key: 'r' });
  await waitFor(() => expect(screen.getByTestId('ref_index')).toHaveTextContent('1'));
  expect(document.activeElement).toBe(header().getByRole('button', { name: 'eeeeeee is the baseline' }));
});

test('Ctrl+Z undoes the last change while its message shows, and the focus goes back to the row', async () => {
  show(`/p/commit/${a}?reference=${b}&compare=${e}`);
  const row = await header().findByRole('group', { name: 'Reference eeeeeee' });
  fireEvent.keyDown(row, { key: 'Delete' });
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent(/^master$/));
  await waitFor(() => expect(toaster.show).toHaveBeenCalled());
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
  await waitFor(() => expect(screen.getByTestId('names')).toHaveTextContent('master, eeeeeee'));
  await waitFor(() => expect(header().getByRole('group', { name: 'Reference eeeeeee' })).toContainElement(document.activeElement));
  // once: nothing else to undo
  const before = window.location.href;
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
  expect(window.location.href).toBe(before);
});
