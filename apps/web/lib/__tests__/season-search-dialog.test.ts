// @vitest-environment jsdom
// DESIGN-005 D-17 (OP1563): what Force Search on a season says when episodes were left out, and when nothing was searched.
// The real dialogs over the real tRPC client and React Query, with a stubbed link in place of the network.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@hnet/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FixDialog } from '@/app/(app)/library/[id]/fix-dialog';
import { ForceSearchDialog } from '@/app/(app)/library/[id]/force-search-dialog';
import { trpc } from '../trpc-client';

const ID = '00000000-0000-4000-8000-000000000001';
const TARGET = { scope: 'season' as const, seasonNumber: 2, label: 'Season 2', hasFile: true };
const ep = (n: number, state: 'on_its_way' | 'stopped') => ({ episodeId: n, label: `S02E0${n}`, state, seasonNumber: 2 });

let root: Root;
let host: HTMLElement;
let client: QueryClient;
let answers: Record<string, unknown>;
let asked: string[];
const onSubmitted = vi.fn<(search?: unknown) => void>();
const onSearched = vi.fn<(search: unknown) => void>();

const link: TRPCLink<AppRouter> = () => ({ op }) =>
  observable((observer) => {
    asked.push(op.path);
    observer.next({ result: { type: 'data', data: answers[op.path] } });
    observer.complete();
  });

async function show(dialog: typeof ForceSearchDialog | typeof FixDialog) {
  const api = trpc.createClient({ links: [link] });
  const page = createElement(dialog as typeof FixDialog, {
    open: true, onClose: () => {}, item: { id: ID, arrKind: 'sonarr', title: 'The Show' }, target: TARGET, onSubmitted, onSearched,
  });
  await act(async () => {
    root.render(createElement(trpc.Provider, { client: api, queryClient: client } as never, createElement(QueryClientProvider, { client }, page)));
    await vi.advanceTimersByTimeAsync(20);
  });
}
async function press(name: string) {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === name);
  if (!button) throw new Error(`no "${name}" in: ${host.textContent}`);
  await act(async () => {
    button.click();
    await vi.advanceTimersByTimeAsync(40);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  asked = [];
  answers = {
    'fix.guideConfig': { guideOn: false, remedies: {}, knownIssueServers: [], remapOn: false, releasePickOn: false, importCheckOn: true },
    'fix.titleFlags': { flags: [], remapOn: false },
    'fix.searchProgress': { phase: 'searching' },
  };
  onSubmitted.mockClear();
  onSearched.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Force Search on a season', () => {
  it('names what it left out, and still follows the search', async () => {
    answers['fix.forceSearch'] = { outcome: 'searched', leftOut: [ep(1, 'on_its_way'), ep(3, 'stopped')] };
    await show(ForceSearchDialog);
    await press('Force search');
    expect(host.textContent).toContain('S02E01 already has a new copy on its way, so it was not searched again.');
    expect(host.textContent).toContain('A new copy of S02E03 was found, but its download has stopped');
    expect(host.querySelector('a')!.textContent).toBe('Ask staff');
    expect(asked).toContain('fix.searchProgress');
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });

  it('says when nothing was searched, and follows nothing', async () => {
    answers['fix.forceSearch'] = { outcome: 'on_its_way', leftOut: [ep(1, 'on_its_way')] };
    await show(ForceSearchDialog);
    await press('Force search');
    expect(host.querySelector('[role="status"]')!.textContent).toContain('Nothing was searched');
    expect(host.textContent).toContain('S02E01 already has a new copy on its way');
    expect(host.textContent).not.toContain('Force Search asked for');
    expect(asked).not.toContain('fix.searchProgress');
    expect(onSubmitted).not.toHaveBeenCalled();
  });
});

describe('"Search again" on a finished season Fix', () => {
  beforeEach(() => {
    answers['fix.create'] = { id: ID, pathTaken: 'blocklist_search', targetLabel: 'Season 2', grabBlocked: true, fileRemoved: false };
    answers['fix.progress'] = { phase: 'nothing_found' };
  });

  it('says when nothing was searched, instead of following one download', async () => {
    answers['fix.forceSearch'] = { outcome: 'on_its_way', leftOut: [ep(1, 'on_its_way')] };
    await show(FixDialog);
    await press('Submit fix');
    await press('Search again');
    expect(host.textContent).toContain('Nothing was searched');
    expect(host.textContent).toContain('S02E01 already has a new copy on its way');
    expect(asked).not.toContain('fix.searchPlan');
    expect(onSearched).not.toHaveBeenCalled();
  });

  it('names what the new search left out', async () => {
    answers['fix.forceSearch'] = { outcome: 'searched', leftOut: [ep(1, 'on_its_way')] };
    await show(FixDialog);
    await press('Submit fix');
    await press('Search again');
    expect(host.textContent).toContain('S02E01 already has a new copy on its way, so it was not searched again.');
    expect(onSearched).toHaveBeenCalled();
  });
});
