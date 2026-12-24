import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { http } from "../../api/http";
import { PointOfView } from "../PointOfView";

const comparison = {
  new_commit: { id: 'new' }, ref_commit: { id: 'ref' }, new_batch: { outputs: { 1: { id: 1 } } }, selected_batch_new: 'default', selected_batch_ref: 'default',
  selected: { new_project: 'a/b', ref_project: 'a/b' },
};
const rules = {
  tone: 'mixed', text: 'Overshoot got worse. <img src=x onerror=alert(1)>', source: 'rules', model: null, asking: false, can_ask: false, status: 'complete', closer: null,
  start: [{ run_id: 'abc', name: 'edge.png', what: 'Overshoot +6.8 pts' }], findings: [{ text: 'PSNR improved', runs: [] }],
};
const show = (props = {}) => render(<QueryClientProvider client={new QueryClient()}><PointOfView comparison={{ ...comparison, ...props }}/></QueryClientProvider>);

afterEach(() => vi.restoreAllMocks());

test('shows the text as text, the runs to start with, and the details', async () => {
  vi.spyOn(http, 'get').mockResolvedValue({ data: rules });
  const post = vi.spyOn(http, 'post');
  show();
  expect(await screen.findByText(/Overshoot got worse\. <img/)).toBeInTheDocument();
  expect(document.querySelector('img')).toBeNull();
  expect(screen.getByRole('button', { name: 'edge.png' })).toBeInTheDocument();
  expect(screen.getByText('Automatic')).toBeInTheDocument();
  expect(screen.queryByText('Look closer')).toBeNull();
  fireEvent.click(screen.getByText('Details'));
  expect(screen.getByText('PSNR improved')).toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
});

test('asks for the sentence once, and for a deeper analysis only on click', async () => {
  vi.spyOn(http, 'get').mockResolvedValue({ data: { ...rules, can_ask: true, closer: { status: null, can_ask: true } } });
  const post = vi.spyOn(http, 'post').mockResolvedValue({ data: { ...rules, text: 'It draws halos.', source: 'model', model: 'small', closer: { status: null, can_ask: true } } });
  show();
  expect(await screen.findByText('It draws halos.')).toBeInTheDocument();
  expect(post.mock.calls.map(call => call[1])).toEqual([{ kind: 'glance' }]);
  fireEvent.click(screen.getByText('Look closer'));
  await waitFor(() => expect(post.mock.calls.map(call => call[1])).toEqual([{ kind: 'glance' }, { kind: 'closer' }]));
});

test('the page is complete without it', async () => {
  const get = vi.spyOn(http, 'get').mockRejectedValue(new Error('no'));
  const { container } = show();
  await waitFor(() => expect(get).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
  // results of two projects: the server doesn't compare them
  get.mockClear();
  show({ selected: { new_project: 'a/b', ref_project: 'a/c' } });
  expect(get).not.toHaveBeenCalled();
});
