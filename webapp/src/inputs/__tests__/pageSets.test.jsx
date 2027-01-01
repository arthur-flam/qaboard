/**
 * What a page says of the sets of annotations, that the viewer over it says too (pageSets.jsx, useSets.js): a set has the same color in both.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/pageSets
 */
import { renderHook } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';

import { makeQueryClient } from '../../test-utils';
import { set_color } from '../../viewers/images/regionProviders';
import { SetColors, useSetColor } from '../pageSets';
import { useSets } from '../useSets';

const set = (id, fields) => ({ id, name: `s${id}`, mine: true, can_edit: true, archived: false, color_index: id, ...fields });
const none = [];
const useBoth = sets => ({ page: useSetColor(), viewer: useSets({ project: 'p', user: null, group_info: { groups: none, isPending: false }, store: { groups: sets, annotations: none }, onHidden: () => {} }).colors });

test('the colors of the page are those of the viewer', () => {
  const client = makeQueryClient();
  // the page shows two whose own color is the same, then the viewer has more, in another order
  const on_page = [set(2), set(12)], here = [set(22), set(12), set(2)];
  expect(set_color(on_page[0])).toBe(set_color(on_page[1]));
  const { result } = renderHook(() => useBoth(here), { wrapper: ({ children }) => <QueryClientProvider client={client}><SetColors sets={on_page}>{children}</SetColors></QueryClientProvider> });
  for (const one of on_page) expect(result.current.viewer[one.id]).toBe(result.current.page(one));
  expect(new Set(Object.values(result.current.viewer)).size).toBe(3);
  // without a page that gives them, they're told apart too, whatever their order
  const alone = renderHook(() => useBoth(here), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> }).result.current.viewer;
  expect(new Set(Object.values(alone)).size).toBe(3);
  expect(alone[2]).toBe(set_color(here[2]));
});
