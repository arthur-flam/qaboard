// What the tests of the Inputs page, collections and the viewer share: a fake server, its rows, and the page at an address
import { screen, fireEvent, within } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router';
import { afterEach, vi } from 'vitest';

import { RouteMatch, history } from '../../routing/router';
import { route_paths } from '../../routing/route_paths';
import { renderWithProviders } from '../../test-utils';
import { toaster } from '../../toaster';
import { collection_part } from '../collections/__tests__/answers';

export const alice = { is_logged: true, user_id: 1, user_name: 'alice', full_name: 'Alice A' };

export const input = (id, fields = {}) => ({
  id, database: '/data/captures', path: `night/street/IMG_${String(id).padStart(4, '0')}.raw`, name: `IMG_${String(id).padStart(4, '0')}.raw`,
  folder: 'night/street', runs: 3, first_run_at: '2026-10-01T10:00:00Z', last_run_at: '2026-11-01T10:00:00Z',
  thumbnail_url: `/api/v1/inputs/${id}/thumbnail?project=p`, ...fields,
});
export const inputs = Array.from({ length: 6 }, (_, i) => input(i + 1));

export const collection = (fields = {}) => ({
  ref: fields.name ?? 'night/hard-cases',
  id: 7, project: 'p', name: 'night/hard-cases', description: 'Hard night scenes', created_by: { id: 1, user_name: 'alice', full_name: 'Alice A' },
  created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-02T10:00:00Z', archived: false, latest_version: 2, size: 3,
  favorite: false, pinned_for: [], pinned: false, can_edit: true, inherited: false, ...fields,
});

// Answers the API calls the components make, and records them
export const stubApi = (answers = {}) => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, body: init.body ? JSON.parse(init.body) : undefined });
    const key = Object.keys(answers).find(k => `${method} ${url}`.startsWith(k));
    const answer = (/\/(summary|batches)\b/.test(key ?? '') ? null : collection_part(url)) ?? (key ? answers[key] : {});
    const [status, body] = typeof answer === 'function' ? await answer(url, init) : [200, answer];
    return new Response(JSON.stringify(body), { status });
  }));
  return calls;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(toaster.show).mockClear();
});

// `url`: null for where people went already
export const renderAt = (route, url, ui, options = {}) => {
  if (url !== null) history.replace(url);
  const { pathname } = history.location;
  const params = route === 'collection'
    ? { project_id: 'p', collection_id: /\/collections\/(\d+)/.exec(pathname)[1] }
    : { project_id: 'p' };
  return renderWithProviders(
    <HistoryRouter history={history}><RouteMatch match={{ path: route_paths[route], url: pathname, params }}>{ui}</RouteMatch></HistoryRouter>,
    { user: alice, ...options },
  );
};
export const query_of = () => Object.fromEntries(new URLSearchParams(window.location.search));

// A click opens a tile: its checkbox selects it
export const tick = async (name, options) => fireEvent.click(within(await screen.findByRole('gridcell', { name })).getByRole('checkbox'), options);

export const from_collection_menu = async (bar, item) => {
  fireEvent.click(within(bar).getByRole('button', { name: 'Collection' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
};

export const inputs_answer = (list = inputs, fields = {}) => ({
  inputs: list, total: list.length, databases: [{ database: '/data/captures', count: 6 }, { database: '/data/lab', count: 2 }],
  root: '/data', location: '/data/captures/night', here: 0,
  folders: [{ folder: '/data/captures/night/street', name: 'street', count: 6 }],
  metadata: [{ key: 'weather', count: 6, distinct: 2, values: [{ value: 'rain', count: 4 }, { value: 'snow', count: 2 }] }], ...fields,
});

// Pages of `total` matching inputs, the ids of all of them with fields=id
export const matching_api = (total, { too_many = false } = {}) => (url) => {
  const params = new URL(url, 'http://x').searchParams;
  if (params.get('fields') === 'id') return [200, too_many ? { ids: [], total: null, too_many: true, max: 50000 } : { ids: Array.from({ length: total }, (_, i) => i + 1), total, too_many: false, max: 50000 }];
  const from = Number(params.get('offset')), to = Math.min(total, from + Number(params.get('limit')));
  const list = Array.from({ length: Math.max(0, to - from) }, (_, i) => input(from + i + 1));
  return [200, inputs_answer(list, { total: params.get('facets') === '0' ? null : total })];
};
