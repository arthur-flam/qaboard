/**
 * The labels at hand when people mark regions: on the keys 1-9, and those they used last (labelKeys.js).
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/labelKeys
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { logged_out_user, userQuery } from '../../api/queries';
import { usePrefsStore } from '../../stores/prefs';
import { OWN_GROUP } from '../annotations';
import { suggest, useLabelKeys, with_main_label } from '../labelKeys';

const person = user_id => ({ ...logged_out_user, is_logged: true, user_id });
let client, answer;
const open = group => {
  client = new QueryClient();
  client.setQueryData(userQuery.queryKey, person(1));
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { answer = labels => resolve(new Response(JSON.stringify({ labels }), { headers: { 'Content-Type': 'application/json' } })); })));
  return renderHook(() => useLabelKeys('p', group), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> }).result;
};
afterEach(() => vi.unstubAllGlobals());

test("the last used are each person's: the next one to sign in doesn't see them", async () => {
  const keys = open({ id: 2 });
  act(() => keys.current.used(['secret']));
  expect(keys.current.recent).toEqual(['secret']);
  act(() => { client.setQueryData(userQuery.queryKey, person(2)); });
  await waitFor(() => expect(keys.current.recent).toEqual([]));
});

test("a label used before the set's are known isn't the only one on the keys", async () => {
  const keys = open({ id: 2 });
  act(() => keys.current.used(['bus']));
  expect(keys.current.isPending).toBe(true);
  answer([{ label: 'car', count: 5 }, { label: 'truck', count: 2 }]);
  await waitFor(() => expect(keys.current.keys).toEqual(['car', 'truck']));
});

test('the set that the first region makes has the labels used until it was saved', () => {
  const keys = open({ id: OWN_GROUP });
  const when_drawn = keys.current;
  act(() => keys.current.used(['car']));
  act(() => when_drawn.move({ id: 7 }));
  expect(usePrefsStore.getState().annotationLabels[7]).toEqual(['car']);
});

test('another main label: once, and the others stay', () => {
  expect(with_main_label(['car', 'night', 'truck'], 'truck')).toEqual(['truck', 'night']);
});

test('suggested: as it was written when both are labels; not those it has', () => {
  const both = { keys: ['car'], known: [{ label: 'Car', count: 1 }] };
  expect(suggest('Car', both).options[0]).toMatchObject({ label: 'Car' });
  expect(suggest('', { ...both, taken: ['car'] }).options.map(({ label }) => label)).toEqual(['Car']);
});
