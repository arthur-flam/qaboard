import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { http } from "../../api/http";
import { PointOfView, PointOfViewText, usePointOfView } from "../PointOfView";

const view = {
  tone: 'mixed', failures: '', text: 'Overshoot got worse. <img src=x onerror=alert(1)>', details: ['PSNR improved'],
  start: { run_id: 'abc', name: 'edge.png', what: 'Overshoot +6.8 pts' },
};
const comparison = {
  new_commit: { id: 'new' }, ref_commit: { id: 'ref' }, new_batch: { outputs: { 1: { id: 1 } } }, selected_batch_new: 'default', selected_batch_ref: 'default',
  selected: { new_project: 'a/b', ref_project: 'a/b' },
};
const ask = (selected, sides) => {
  const client = new QueryClient();
  return renderHook(() => usePointOfView({ ...comparison, ...sides, selected: { ...comparison.selected, ...selected } }),
    { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};

afterEach(() => vi.restoreAllMocks());

test('its own box: the text as text, one run to start with, the details folded', () => {
  render(<PointOfView view={view}/>);
  expect(screen.getByText(/Overshoot got worse\. <img/)).toBeInTheDocument();
  expect(document.querySelector('img')).toBeNull();
  expect(screen.getByRole('button', { name: 'edge.png' })).toBeInTheDocument();
  expect(screen.queryByText('PSNR improved')).toBeNull();
  fireEvent.click(screen.getByText('Details'));
  expect(screen.getByText('PSNR improved')).toBeInTheDocument();
});

test('in the box of the failed runs: which are new, no run to start with', () => {
  render(<PointOfViewText view={{ ...view, failures: 'They worked in main.', text: 'Halo got worse.' }}/>);
  expect(screen.getByText('They worked in main. Halo got worse.')).toBeInTheDocument();
  expect(screen.queryByText('edge.png')).toBeNull();
});

test('asks about all the runs of one project only, and the page does without an answer', async () => {
  const get = vi.spyOn(http, 'get').mockResolvedValue({ data: view });
  expect(ask({ ref_project: 'a/c' }).result.current).toBeNull();
  expect(ask({ filter_batch_new: 'night' }).result.current).toBeNull();
  expect(ask({}, { ref_commit: { id: 'new' } }).result.current).toBeNull();
  expect(get).not.toHaveBeenCalled();
  const { result } = ask();
  await waitFor(() => expect(result.current).toEqual(view));
  get.mockRejectedValue(new Error('no'));
  const failing = ask();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(failing.result.current).toBeNull();
});
