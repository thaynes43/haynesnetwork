// @vitest-environment jsdom
// OP1559 P2 — an action whose request is still open, so "Search again" could only be refused: the live block and the
// title page's row show "Ask staff" in the place they keep for the button, and never the button.
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@hnet/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionSlot } from '@/app/(app)/library/[id]/item-detail';
import { ActionProgressBlock, type ActionProgressData } from '@/components/action-progress';
import { trpc } from '../trpc-client';

const HELD: ActionProgressData = { phase: 'nothing_found', retryAllowed: false, askStaff: true };
const FREE: ActionProgressData = { phase: 'nothing_found' };
const ABOUT = { mediaItemId: '00000000-0000-4000-8000-000000000001', episodeId: 5, label: 'S01E05 · The Test' };

let root: Root;
let host: HTMLElement;
let client: QueryClient;
let progress: ActionProgressData;
const link: TRPCLink<AppRouter> = () => () =>
  observable((observer) => {
    observer.next({ result: { type: 'data', data: progress } });
    observer.complete();
  });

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
  // The answer to the read that mounting sent.
  await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
}
const buttons = () => [...host.querySelectorAll('button')].map((b) => b.textContent);
const staffLink = () => host.querySelector('a');

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the live block', () => {
  const block = (p: ActionProgressData) =>
    render(
      createElement(ActionProgressBlock, {
        progress: p,
        pending: false,
        checkFailed: false,
        kind: 'sonarr',
        onRetry: () => {},
        staffAbout: ABOUT,
      }),
    );

  it('puts "Ask staff" where the button would be, and does not say to try again', async () => {
    await block(HELD);
    expect(buttons()).toEqual([]);
    expect(staffLink()!.textContent).toBe('Ask staff');
    expect(staffLink()!.closest('.action-progress__retry')).not.toBeNull();
    const href = decodeURIComponent(staffLink()!.getAttribute('href')!.replace(/\+/g, ' '));
    expect(href).toContain(ABOUT.label);
    expect(href).toContain('episode=5');
    expect(host.textContent).toContain('No release found yet. A repair of this is still open, so it cannot search again.');
    expect(host.textContent).not.toContain('try again');
  });

  it('keeps the button where a press works', async () => {
    await block(FREE);
    expect(buttons()).toEqual(['Search again']);
    expect(staffLink()).toBeNull();
  });

  it('keeps the reason an ended search gave', async () => {
    await block({ ...HELD, phase: 'stalled', label: 'Not confirmed', message: 'Check back later.' });
    expect(host.textContent).toContain('Check back later.');
    expect(staffLink()!.textContent).toBe('Ask staff');
  });
});

describe("the title page's row", () => {
  const fix = {
    id: '00000000-0000-4000-8000-000000000002',
    status: 'search_triggered',
    reason: 'wrong_language',
    pathTaken: 'delete_search',
    targetScope: 'episode',
    targetArrChildId: 5,
    targetSeason: null,
    watchable: true,
  };
  const row = () =>
    render(
      createElement(ActionSlot, {
        fix,
        liveSearch: null,
        onSearchTerminal: () => {},
        onFixTerminal: () => {},
        fixButton: createElement('button', null, 'Fix'),
        searchButton: createElement('button', null, 'Force Search'),
        staffAbout: ABOUT,
      }),
    );

  it.each(['nothing_found', 'stalled', 'failed'])('%s with the request still open: the chip and "Ask staff"', async (phase) => {
    progress = { ...HELD, phase };
    await row();
    expect(buttons()).toEqual([]);
    expect(host.querySelector('.phase-chip')).not.toBeNull();
    expect(staffLink()!.textContent).toBe('Ask staff');
    expect(staffLink()!.closest('.action-slot')).not.toBeNull();
  });

  it('keeps Force Search where a press works', async () => {
    progress = FREE;
    await row();
    expect(buttons()).toEqual(['Force Search']);
  });
});
