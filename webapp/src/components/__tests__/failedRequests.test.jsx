// What people are told when a request gets no answer, or a proxy's error: the banner when QA-Board is down (ServerStatusBanner.test.jsx), else a toast
import { act, screen, waitFor } from '@testing-library/react';

import { http, errorMessage } from '../../api/http';
import { checkNow, useServerStatus } from '../../serverStatus';

const { toaster } = await vi.importActual('../../toaster');
const healthy = () => Promise.resolve(new Response('{"status": "ok"}', { status: 200 }));
const bad_gateway = () => Promise.resolve(new Response('<html>502 Bad Gateway</html>', { status: 502 }));
const server = ({ health, api }) => vi.spyOn(globalThis, 'fetch').mockImplementation(url => String(url).startsWith('/api/v1/health') ? health() : api());
// a page's action, that toasts what went wrong
const save = () => http.post('/api/v1/collections/7/versions', {}).catch(error => toaster.show({ message: `Could not save: ${errorMessage(error)}`, timeout: 0 }));

const clear = async () => {
  await act(() => toaster.clear());
  await waitFor(() => expect(screen.queryByText(/Could not save/)).toBeNull());
};
afterEach(clear);

test.each([
  ['a proxy failed', bad_gateway, /^Could not save: .*502/],
  ['the connection dropped', () => Promise.reject(new TypeError('Failed to fetch')), /^Could not save: Failed to fetch/],
])('%s, once: a toast says so when QA-Board is up, once', async (_, api, words) => {
  let answer;
  server({ health: () => new Promise(resolve => { answer = () => healthy().then(resolve); }), api });
  await act(() => Promise.all([save(), save()]));
  // maybe an outage: the banner would say it
  expect(screen.queryByText(words)).toBeNull();
  await act(answer);
  await waitFor(() => expect(screen.getAllByText(words)).toHaveLength(1));
  // again: told again
  await clear();
  await act(save);
  await act(answer);
  await waitFor(() => expect(screen.getAllByText(words)).toHaveLength(1));
});

test("QA-Board is down: the banner says it, no toast, then or once it's back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let up = false;
  server({ health: () => up ? healthy() : bad_gateway(), api: bad_gateway });
  await act(save);
  await waitFor(() => expect(useServerStatus.getState().outage).not.toBeNull());
  await act(save);
  up = true;
  await act(checkNow);
  expect(useServerStatus.getState().outage).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.queryByText(/Could not save/)).toBeNull();
});
