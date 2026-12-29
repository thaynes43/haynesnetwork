// @vitest-environment jsdom
// DESIGN-043 D-02 (OP1571): what "Search Missing" on a collection says when titles were left out, or nothing was searched.
// The real dialog over the real tRPC client and React Query, with a stubbed link in place of the network.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@hnet/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CollectionForceSearch } from '@/components/collection-search';
import { trpc } from '../trpc-client';

let root: Root;
let host: HTMLElement;
let client: QueryClient;
let report: Record<string, unknown>;
const REPORT = { ok: true, candidates: 4, searched: 2, failed: 0, rateLimited: false, cap: 25, queueUnread: false, notLookedAt: 0, searchAgain: false, notSearched: [] };
const row = (title: string, o: Record<string, unknown>) => ({ mediaItemId: `id-${title}`, title, onItsWay: 0, stopped: 0, unplaced: null, failedSeasons: 0, ...o });

const link: TRPCLink<AppRouter> = () => () =>
  observable((observer) => {
    observer.next({ result: { type: 'data', data: report } });
    observer.complete();
  });
const click = async (find: () => HTMLElement | null | undefined) =>
  act(async () => {
    find()!.click();
    await vi.advanceTimersByTimeAsync(40);
  });

/** Opens the dialog, presses "Search now" and returns what it then says. */
async function search(answer: Record<string, unknown>, noun = 'show') {
  report = { ...REPORT, ...answer };
  const api = trpc.createClient({ links: [link] });
  const page = createElement(CollectionForceSearch, {
    target: { provider: 'arr', ratingKey: '1', arrKind: noun === 'show' ? 'sonarr' : 'radarr' }, missingCount: 4, noun, presentation: 'pill', testId: 'open',
  });
  await act(async () => {
    root.render(createElement(trpc.Provider, { client: api, queryClient: client } as never, createElement(QueryClientProvider, { client }, page)));
  });
  await click(() => host.querySelector<HTMLElement>('[data-testid="open"]'));
  await click(() => document.querySelector<HTMLElement>('[data-testid="collection-search-confirm"]'));
  const modal = document.querySelector('[data-testid="collection-search-modal"]')!;
  const list = modal.querySelector('ul');
  return {
    lead: modal.querySelector('.fix-done__lead')!.textContent,
    rows: [...modal.querySelectorAll('li')].map((li) => li.textContent),
    /** The list's heading, as a screen reader names the list. */
    heading: list ? document.getElementById(list.getAttribute('aria-labelledby') ?? '')?.textContent : undefined,
    notes: [...modal.querySelectorAll('p.muted')].map((p) => p.textContent),
    modal,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Search Missing on a collection', () => {
  it('counts what was left out, show by show, with a way to the show', async () => {
    const { lead, rows, modal } = await search({
      notSearched: [
        row('One', { onItsWay: 1 }),
        row('Two', { onItsWay: 12, stopped: 2 }),
        row('Three', { unplaced: 'on_its_way' }),
        row('Four', { onItsWay: 1, unplaced: 'stopped', failedSeasons: 1 }),
      ],
    });
    expect(lead).toBe('Searching for 2 missing shows now.');
    expect(rows).toEqual([
      'One: 1 episode already has a new copy on its way.',
      'Two: 12 episodes already have new copies on their way. 2 episodes have copies whose downloads have stopped.',
      'Three: a download does not say which episodes it holds, so what it may hold was not searched.',
      'Four: 1 episode already has a new copy on its way. A download that has stopped does not say which episodes it holds, so what it may hold was not searched. The search for 1 season may not have started.',
    ]);
    expect(modal.querySelector('li a')!.getAttribute('href')).toBe('/library/id-One');
  });

  it('names the movies', async () => {
    const { rows } = await search({ notSearched: [row('One', { onItsWay: 1 }), row('Two', { stopped: 1 })] }, 'movie');
    expect(rows).toEqual(['One: a new copy is already on its way.', 'Two: a new copy was found, but its download has stopped.']);
  });

  it('says above the list that those titles were not searched', async () => {
    expect((await search({ notSearched: [row('One', { onItsWay: 1 })] }, 'movie')).heading).toBe('Not searched:');
  });

  it('says of shows that some were searched in part', async () => {
    expect((await search({ notSearched: [row('One', { onItsWay: 1 })] })).heading).toBe('Not searched, or only in part:');
  });

  it('says when the queue could not be read', async () => {
    const { lead, notes } = await search({ searched: 0, queueUnread: true, notLookedAt: 4 });
    expect(lead).toBe('The download queue could not be read, so nothing was searched. Try again in a bit.');
    expect(notes).toEqual([]);
  });

  it('says so of the rest when it could be read for some titles', async () => {
    const { lead, notes } = await search({ searched: 1, queueUnread: true, notLookedAt: 2 });
    expect(lead).toBe('Searching for 1 missing show now.');
    expect(notes).toEqual(['The download queue could not be read for 2 more missing shows, so they were not searched. Try again in a bit.']);
  });

  it('says how many titles it did not get to, and that searching again goes on with them only when it does', async () => {
    expect((await search({ notLookedAt: 5, searchAgain: true })).notes).toEqual(['5 more missing shows were not looked at this time. Search again to go on with them.']);
  });

  it('promises nothing when another press may not get further', async () => {
    expect((await search({ searched: 0, failed: 25, notLookedAt: 1 })).notes).toEqual(['1 more missing show was not looked at this time.', '25 could not be searched and were skipped.']);
  });

  it('gives the hourly limit as the reason when that is what stops it', async () => {
    expect((await search({ rateLimited: true, notLookedAt: 5 })).notes).toEqual(['You hit the hourly search limit, so 5 more missing shows were left for later.']);
  });

  it('never says everything is on the shelf when titles were left out', async () => {
    expect((await search({ searched: 0, notSearched: [row('One', { onItsWay: 1 })] })).lead).toBe('Nothing was searched.');
  });

  it('still says so when nothing is missing', async () => {
    const { lead, rows } = await search({ candidates: 0, searched: 0 });
    expect(lead).toBe('Nothing to search — everything in this collection is already on the shelf.');
    expect(rows).toEqual([]);
  });
});
