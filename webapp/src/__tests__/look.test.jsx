/**
 * The server's look (web.look): on <html>, and saved for index.html to apply it before the first paint.
 * Run with: cd webapp && npm test -- look
 */
import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { LookSync, applyLook } from '../look';
import { siteConfigQuery } from '../api/queries';

const look = () => document.documentElement.dataset.look;
const saved = () => localStorage.getItem('qaboard-look');

describe('the look', () => {
  afterEach(() => applyLook('classic'))

  const show = config => {
    const client = new QueryClient();
    if (config) client.setQueryData(siteConfigQuery.queryKey, config);
    // never answers
    client.setQueryDefaults(siteConfigQuery.queryKey, { queryFn: () => new Promise(() => {}) });
    render(<QueryClientProvider client={client}><LookSync/></QueryClientProvider>);
    return client;
  }

  it("follows the server's setting", async () => {
    const client = show({ look: 'ink' })
    expect([look(), saved()]).toEqual(['ink', 'ink'])
    client.setQueryData(siteConfigQuery.queryKey, { look: 'classic' })
    await waitFor(() => expect([look(), saved()]).toEqual([undefined, null]))
  })

  it('is the classic one on servers that do not say', () => {
    applyLook('ink')
    show({})
    expect([look(), saved()]).toEqual([undefined, null])
  })

  it('stays the saved one until the server answers', () => {
    applyLook('ink')
    show()
    expect([look(), saved()]).toEqual(['ink', 'ink'])
  })
})
