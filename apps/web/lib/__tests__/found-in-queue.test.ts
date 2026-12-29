// @vitest-environment jsdom
// DESIGN-055 D-07 (OP1559 N2, N5) — the download a "Search again" press found, read again until it is settled. The real
// component over the real tRPC client and React Query, with a stubbed link in place of the network and fake timers.
// The answers are what `fix.searchPlan` gives while the person's own Fix is still open (the API side is
// episode-fix-dead-ends.test.ts).
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError, type TRPCLink } from '@trpc/client';
import { getQueryKey } from '@trpc/react-query';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@hnet/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FoundInQueue } from '@/app/(app)/library/[id]/queued-download';
import { ReleasePick } from '@/app/(app)/library/[id]/release-pick';
import { SLOW_POLL_MS } from '@/components/action-progress';
import type { SearchPlan } from '../force-search-guide';
import type { ReleaseList } from '../release-pick-guide';
import { trpc } from '../trpc-client';

const LABEL = 'S01E05 · The Test';
const INPUT = { mediaItemId: '00000000-0000-4000-8000-000000000001', scope: 'episode' as const, targetChildId: 5 };
const download = (o: Partial<NonNullable<SearchPlan['download']>> = {}) => ({
  downloadId: 'dl-1',
  title: 'Show.S01E05.1080p.WEB-DL-NEW',
  status: 'downloading',
  trackedState: 'downloading',
  progress: 0.4,
  timeLeft: null,
  messages: [],
  ...o,
});
const answer = (o: Partial<SearchPlan>): SearchPlan => ({
  queueAware: true,
  activeRequest: true,
  state: 'on_its_way',
  targetLabel: LABEL,
  download: download(),
  check: null,
  ontoChoices: [],
  replaces: [],
  removeWhy: null,
  digest: 'd',
  ...o,
});
const MOVING = answer({});
const ADDING = answer({ download: download({ status: 'completed', trackedState: 'importPending', progress: 1 }) });
const STALLED = answer({ state: 'stopped', download: download({ status: 'warning', messages: ['The download is stalled with no connections'] }) });
/** The Fix is still open, and its download is no longer in the queue. */
const GONE = answer({ state: 'staff', download: null });

let root: Root;
let host: HTMLElement;
let client: QueryClient;
let next: SearchPlan | ReleaseList | 'fails';
let reads: number;
let onLeft: ReturnType<typeof vi.fn<() => void>>;

const link: TRPCLink<AppRouter> = () => () =>
  observable((observer) => {
    reads += 1;
    if (next === 'fails') {
      observer.error(new TRPCClientError('Bad gateway'));
      return;
    }
    observer.next({ result: { type: 'data', data: next } });
    observer.complete();
  });

const show = (state: 'on_its_way' | 'stopped' = 'on_its_way') =>
  render(createElement(FoundInQueue, { found: { state, download: download(), at: Date.now() }, label: LABEL, input: INPUT, onLeft }));

async function render(element: ReactElement) {
  const api = trpc.createClient({ links: [link] });
  await act(async () => {
    root.render(
      createElement(
        trpc.Provider,
        { client: api, queryClient: client } as never,
        createElement(QueryClientProvider, { client }, element),
      ),
    );
    await vi.advanceTimersByTimeAsync(10);
  });
}
/** One reading later, with React Query's own deferred notification let through. */
const nextRead = () => act(async () => void (await vi.advanceTimersByTimeAsync(SLOW_POLL_MS + 10)));
const text = () => host.textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient();
  host = document.createElement('div');
  root = createRoot(host);
  next = MOVING;
  reads = 0;
  onLeft = vi.fn<() => void>();
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the found download, read again with the Fix still open (OP1559 N5)', () => {
  it('moving, then being added, then in the library: a normal success never asks for a closer look', async () => {
    await show();
    expect(text()).toContain('Already on its way');
    next = ADDING;
    await nextRead();
    expect(text()).toContain('Already on its way');
    expect(onLeft).not.toHaveBeenCalled();
    next = GONE;
    await nextRead();
    expect(text()).toContain('The download has left the queue.');
    expect(text()).not.toMatch(/closer look|stuck|staff/i);
    expect(onLeft).toHaveBeenCalledTimes(1);
    // Settled: nothing is read again.
    const settled = reads;
    await nextRead();
    expect(reads).toBe(settled);
  });

  it('moving, then in the library while Sonarr still lists the download: says the file is there (OP1559 P3)', async () => {
    await show();
    next = answer({ state: 'has_file', download: download({ status: 'completed', trackedState: 'imported', progress: 1 }) });
    await nextRead();
    expect(text()).toContain(`${LABEL} has its file now.`);
    expect(text()).not.toMatch(/closer look|left the queue/i);
    expect(onLeft).toHaveBeenCalledTimes(1);
  });

  it('moving, then stalled: says it has stopped, offers staff, and keeps reading in case it moves again', async () => {
    await show();
    next = STALLED;
    await nextRead();
    expect(text()).toContain('A copy was found, but its download has stopped');
    const href = host.querySelector('a')!.getAttribute('href')!;
    expect(decodeURIComponent(href.replace(/\+/g, ' '))).toContain('The download is stalled with no connections');
    next = MOVING;
    await nextRead();
    expect(text()).toContain('Already on its way');
    expect(onLeft).not.toHaveBeenCalled();
  });

  it('a failed read keeps what was known and is tried again', async () => {
    next = 'fails';
    await show('stopped');
    expect(text()).toContain('its download has stopped');
    next = MOVING;
    await nextRead();
    expect(text()).toContain('Already on its way');
    next = 'fails';
    await nextRead();
    expect(text()).toContain('Already on its way');
    next = GONE;
    await nextRead();
    expect(text()).toContain('The download has left the queue.');
  });

  it('closing the dialog stops the reading', async () => {
    await show();
    await nextRead();
    const before = reads;
    expect(before).toBeGreaterThan(1);
    await act(async () => root.unmount());
    await vi.advanceTimersByTimeAsync(SLOW_POLL_MS * 4);
    expect(reads).toBe(before);
    expect(onLeft).not.toHaveBeenCalled();
    root = createRoot(host);
  });
});

describe('an answer older than the press (OP1559 N2)', () => {
  const key = getQueryKey(trpc.fix.searchPlan, INPUT, 'query');
  it.each([
    { what: 'an empty queue', old: answer({ state: 'search', activeRequest: false, download: null }) },
    { what: 'a stuck download', old: answer({ state: 'staff' }) },
  ])('$what read before the press is not shown, even when the next read fails', async ({ old }) => {
    client.setQueryData(key, old as never);
    await vi.advanceTimersByTimeAsync(1);
    next = 'fails';
    await show();
    expect(text()).toContain('Already on its way');
    await nextRead();
    expect(text()).toContain('Already on its way');
    expect(onLeft).not.toHaveBeenCalled();
    next = STALLED;
    await nextRead();
    expect(text()).toContain('its download has stopped');
  });

  it('a read sent before the press and answered after it is not shown either', async () => {
    let finish!: (p: SearchPlan) => void;
    void client.fetchQuery({ queryKey: key, queryFn: () => new Promise<SearchPlan>((r) => (finish = r)) });
    await show();
    await act(async () => {
      finish(answer({ state: 'search', activeRequest: false, download: null }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(text()).toContain('Already on its way');
    expect(onLeft).not.toHaveBeenCalled();
  });
});

describe('the Release Pick when a download is already there (OP1559 N4)', () => {
  const list = (status: 'queue_stopped' | 'queue_stuck'): ReleaseList => ({
    status,
    kind: 'sonarr',
    targetLabel: LABEL,
    listId: null,
    searchedAt: null,
    rows: [],
    recommendedKey: null,
    counts: null,
    budget: { limit: 10, used: 0, left: 10 },
    canPick: true,
    download: { title: 'Show.S01E05.1080p.WEB-DL-NEW', progress: 0.4, status: 'paused' },
    reasonsVersion: 1,
  });
  const open = () =>
    render(
      createElement(ReleasePick, {
        item: { id: INPUT.mediaItemId, title: 'Show' },
        kind: 'sonarr',
        episodeId: 5,
        targetLabel: LABEL,
        onClose: () => {},
        onForceSearch: () => {},
        setError: () => {},
      }),
    );
  const buttons = () => [...host.querySelectorAll('button')].map((b) => b.textContent ?? '');

  it('a stopped one is for staff: Force Search is not offered, the ticket names the download', async () => {
    next = list('queue_stopped');
    await open();
    expect(text()).toContain('A copy was found, but its download has stopped');
    expect(text()).not.toContain('Force Search');
    expect(buttons().join()).not.toMatch(/force search/i);
    const link = host.querySelector('a')!;
    expect(link.textContent).toBe('Ask staff');
    expect(decodeURIComponent(link.getAttribute('href')!.replace(/\+/g, ' '))).toContain('Show.S01E05.1080p.WEB-DL-NEW');
  });

  it('a stuck one still leads to Force Search', async () => {
    next = list('queue_stuck');
    await open();
    expect(buttons().join()).toMatch(/force search/i);
    expect(host.querySelector('a')).toBeNull();
  });
});
