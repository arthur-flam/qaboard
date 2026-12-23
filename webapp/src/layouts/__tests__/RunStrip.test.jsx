// The strip of runs next to the cards: when it shows, and what it goes to
import { act, fireEvent, screen, within } from '@testing-library/react';

import { useCurrentRunStore } from '../../currentRun';
import { usePrefsStore } from '../../stores/prefs';
import { renderWithProviders } from '../../test-utils';
import { min_cards_width, min_runs, WithRunStrip } from '../RunStrip';

const photo = { outputs: { visualizations: [{ name: 'Photo', path: 'photo.png' }] } };
const text = { outputs: { visualizations: [{ name: 'Report', path: 'report.txt' }] } };
const runs = count => Array.from({ length: count }, (_, index) => {
  const id = String(index + 1);
  return [id, { id: index + 1, public_id: `run-${id}`, output_type: 'image', test_input_path: `scenes/${id}.txt`, metrics: {}, configurations: [], extra_parameters: {} }];
});
let width;
beforeEach(() => {
  width = 1200;
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const show = ({ count = min_runs, config = photo, outputs = runs(count), groups = [{ section: null, folded: false, runs: outputs }], ...props } = {}) =>
  renderWithProviders(<WithRunStrip enabled project="p" top={80} attention={{}} metrics={{}} config={config} controls={{}} batch_id={1} outputs={outputs.map(([, output]) => output)} groups={groups} {...props}>
    {outputs.map(([id, output]) => <div key={id} className="output-card" data-run={output.public_id}>card</div>)}
  </WithRunStrip>);
const strip = () => screen.queryByRole('navigation', { name: 'Runs' });

test('one picture per run, and a click goes to it', () => {
  show();
  const items = within(strip()).getAllByRole('button');
  expect(items).toHaveLength(min_runs);
  fireEvent.click(items[3]);
  expect(useCurrentRunStore.getState().run).toBe('run-4');
});

test.each([
  ['a few runs', { count: min_runs - 1 }],
  ['runs without pictures', { config: text }],
  ['other views', { enabled: false }],
])('%s: no strip, the cards keep their room', (_, props) => {
  show(props);
  expect(strip()).not.toBeInTheDocument();
  expect(screen.getAllByText('card').length).toBeGreaterThan(0);
});

test('nor on narrow pages, or when people turned it off', () => {
  width = min_cards_width;
  const { unmount } = show();
  expect(strip()).not.toBeInTheDocument();
  unmount();
  width = 1200;
  act(() => usePrefsStore.getState().setRunStrip(false));
  show();
  expect(strip()).not.toBeInTheDocument();
});

test('folded sections are one line that goes to them; arrows move the focus', () => {
  const outputs = runs(8);
  const section = (key, ids) => ({ key, kind: key, label: key, ids });
  const onUnfold = vi.fn();
  const same = section('same', ['7', '8']);
  show({ outputs, onUnfold, groups: [{ section: section('worse', ['1', '2', '3', '4', '5', '6']), folded: false, runs: outputs.slice(0, 6) }, { section: same, folded: true, runs: [] }] });
  expect(within(strip()).getAllByRole('listitem')).toHaveLength(6);
  fireEvent.click(within(strip()).getByRole('button', { name: 'same, 2' }));
  expect(onUnfold).toHaveBeenCalledWith(same);
  const [first, second] = within(within(strip()).getByRole('list')).getAllByRole('button');
  first.focus();
  fireEvent.keyDown(first, { key: 'ArrowDown' });
  expect(second).toHaveFocus();
});
