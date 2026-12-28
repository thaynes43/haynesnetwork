// DESIGN-028 D-03 — render the real linking guidance against synthetic query results.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AboutContent } from '../../app/(app)/about/about-content';
import { GoodreadsClient } from '../../app/(app)/integrations/goodreads/goodreads-client';
import { IntegrationsClient } from '../../app/(app)/integrations/integrations-client';

const { query, link, overviewQuery, params } = vi.hoisted(() => ({
  query: vi.fn(), link: vi.fn(), overviewQuery: vi.fn(), params: new URLSearchParams(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({}),
  useSearchParams: () => params,
  usePathname: () => '/integrations/goodreads',
}));
vi.mock('@/lib/trpc-client', () => ({
  trpc: {
    useUtils: () => ({}),
    activity: { wallStages: { useQuery: () => ({}) } },
    bookLists: { lists: { useQuery: () => ({}) }, requests: { useQuery: () => ({}) } },
    integrations: {
      status: { useQuery: query },
      overview: { useQuery: overviewQuery },
      items: { useQuery: () => ({ data: { items: [] } }) },
      link: { useMutation: link },
      unlink: { useMutation: () => ({}) },
    },
  },
}));

describe('Goodreads shelf availability', () => {
  beforeEach(() => {
    query.mockReturnValue({ data: { integration: { linked: false, status: 'unlinked' }, shelves: [] } });
    link.mockReturnValue({ isError: false });
    params.delete('tab');
    overviewQuery.mockImplementation(() => query());
  });

  it('explains retirement across the hub, profile form and help without suggesting public shelves', () => {
    const hub = renderToStaticMarkup(createElement(IntegrationsClient));
    const form = renderToStaticMarkup(createElement(GoodreadsClient));
    const help = renderToStaticMarkup(createElement(AboutContent, { trashWindowDays: 7 }));
    for (const markup of [hub, form, help]) {
      expect(markup).toMatch(/retired.*RSS feeds/);
      expect(markup).not.toMatch(/public (shelves|Goodreads)|shelves must be|Settings → Privacy/i);
    }
    // The page that replaced shelf requests is one step away from both places people look.
    expect(hub).toContain('hub-card-book-lists');
    expect(help).toContain('href="/integrations/book-lists"');
    expect(form).toContain('profile URL or numeric ID');
    expect(form).not.toContain('integrations-unlink-btn');
  });

  it('shows just the probe error in place of the initial hint', () => {
    link.mockReturnValue({ isError: true, error: { message: 'Feed unavailable.' } });
    const form = renderToStaticMarkup(createElement(GoodreadsClient));
    expect(form).toContain('role="alert"');
    expect(form).toContain('Feed unavailable.');
    expect(form).not.toMatch(/field-hint|public|privacy/i);
  });

  it('keeps saved Items available when Overview fails', () => {
    query.mockReturnValue({ data: { integration: {
      status: 'error', linked: false, shelves: ['to-read'], lastSyncedAt: '2026-09-01T00:00:00Z',
    } } });
    overviewQuery.mockReturnValue({ isError: true });
    expect(renderToStaticMarkup(createElement(GoodreadsClient))).toContain('Overview unavailable.');
    params.set('tab', 'items');
    expect(renderToStaticMarkup(createElement(GoodreadsClient))).toContain('gr-items-empty');
  });

  it('shows saved coverage after a failed sync without displaying the raw sync error', () => {
    query.mockReturnValue({
      data: {
        integration: {
          linked: false,
          status: 'error',
          shelves: ['to-read'],
          profileRef: '42',
          lastSyncError: 'upstream fixture text',
          lastSyncedAt: '2026-09-01T00:00:00Z',
        },
        shelves: [],
        headline: { total: 2, covered: 1, pct: 50 },
      },
    });
    const overview = renderToStaticMarkup(createElement(GoodreadsClient));
    expect(overview).toContain('50%');
    expect(overview).toContain('Your link is still saved');
    expect(overview).toContain('integrations-profile-input');
    expect(overview).toContain('integrations-unlink-btn');
    expect(overview).toContain('Unlink your Goodreads account — click twice to confirm');
    expect(overview.indexOf('integrations-unlink-btn')).toBeLessThan(overview.indexOf('<form'));
    for (const markup of [overview, renderToStaticMarkup(createElement(IntegrationsClient))]) {
      expect(markup).toContain('Sync unavailable');
      expect(markup).not.toMatch(/Not linked|First sync in progress|upstream fixture text/);
    }
  });
});
