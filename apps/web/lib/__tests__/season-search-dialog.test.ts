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

const FIXED = { id: ID, pathTaken: 'blocklist_search', targetLabel: 'Season 2', grabBlocked: true, fileRemoved: false };
const links = () => [...host.querySelectorAll('[data-testid$="left-out"] a')].map((a) => a.textContent);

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
    answers['fix.forceSearch'] = { outcome: 'on_its_way', missingOnly: ['Season 2'], leftOut: [ep(1, 'on_its_way')] };
    await show(ForceSearchDialog);
    await press('Force search');
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Nothing was searched.');
    expect(host.textContent).toContain('While a copy is in the queue, only missing episodes are searched for in Season 2.');
    expect(host.textContent).toContain('S02E01 already has a new copy on its way');
    expect(host.textContent).not.toContain('Force Search asked for');
    expect(asked).not.toContain('fix.searchProgress');
    expect(onSubmitted).not.toHaveBeenCalled();
  });
});

describe('"Search again" on a finished season Fix', () => {
  beforeEach(() => {
    answers['fix.create'] = FIXED;
    answers['fix.progress'] = { phase: 'nothing_found' };
  });

  it('says when nothing was searched, instead of following one download', async () => {
    // The Fix blocked E1's download and left out E3. E1 has its new copy on the way by now, so nothing is left to search.
    answers['fix.create'] = { ...FIXED, leftOut: [ep(3, 'stopped')] };
    answers['fix.forceSearch'] = { outcome: 'stopped', missingOnly: ['Season 2'], fixing: true, leftOut: [ep(1, 'on_its_way'), ep(3, 'stopped')] };
    await show(FixDialog);
    await press('Submit fix');
    await press('Search again');
    expect(host.textContent).toContain('Nothing was searched');
    expect(host.textContent).toContain('S02E01 already has a new copy on its way');
    expect(links()).toEqual(['Ask staff']);
    expect(asked).not.toContain('fix.searchPlan');
    expect(onSearched).not.toHaveBeenCalled();
  });

  it.each([['the classic dialog', false], ['the Repair Guide', true]])('%s says which other episode of the download was searched for too (OP1572)', async (_name, guideOn) => {
    answers['fix.guideConfig'] = { ...(answers['fix.guideConfig'] as object), guideOn };
    answers['fix.create'] = { ...FIXED, alsoSearched: ['S03E01'], packNotSearched: ['S03E02'] };
    await show(FixDialog);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    for (let i = 0; i < 4 && !host.textContent!.includes('Submit fix'); i += 1) await press('Next');
    await press('Submit fix');
    expect(host.textContent).toContain('S03E01 is in the same download and has no file yet, so it was searched for too.');
    expect(host.textContent).toContain('S03E02 is in the same download and has no file yet, but it was not searched for');
  });

  it.each(['same_release', 'no_replacement'] as const)('the Repair Guide gives the queued download as the reason for %s (OP1572)', async (verdict) => {
    answers['fix.guideConfig'] = { ...(answers['fix.guideConfig'] as object), guideOn: true, remedies: { replacement_preview: true } };
    answers['fix.preview'] = {
      plan: {
        kind: 'delete', scope: 'episode', targetLabel: 'S02E01', file: { fileId: 1, name: 'a.mkv', releaseGroup: null, qualityName: null, size: 1 },
        replacement: { verdict, candidate: null, basis: null }, insteadOfPack: false, packCost: [], packQueued: ['S02E02'], digest: 'd',
      },
    };
    await show(FixDialog);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    for (let i = 0; i < 4 && !host.textContent!.includes('S02E02'); i += 1) await press('Next');
    expect(host.textContent).toContain('still has S02E02 in the download queue');
    expect(host.textContent).not.toMatch(/same one you have|same release|No release/);
    expect([...host.querySelectorAll('a')].filter((a) => a.textContent === 'Ask staff')).toHaveLength(1);
  });

  it.each([['the classic dialog', false], ['the Repair Guide', true]])('%s names what the new search left out in place of what the Fix did', async (_name, guideOn) => {
    answers['fix.guideConfig'] = { ...(answers['fix.guideConfig'] as object), guideOn };
    answers['fix.create'] = { ...FIXED, leftOut: [ep(3, 'stopped')] };
    answers['fix.forceSearch'] = { outcome: 'searched', missingOnly: ['Season 2'], fixing: true, leftOut: [ep(3, 'stopped')] };
    await show(FixDialog);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    for (let i = 0; i < 4 && !host.textContent!.includes('Submit fix'); i += 1) await press('Next');
    await press('Submit fix');
    expect(host.querySelectorAll('[data-testid="fix-left-out"]')).toHaveLength(1);
    await press('Search again');
    expect(host.querySelectorAll('[data-testid="fix-left-out"]')).toHaveLength(0);
    expect(links()).toEqual(['Ask staff']);
    expect(host.textContent).toContain('its download has stopped, so it was not searched again.');
    expect(host.textContent).toContain('only missing episodes and the ones being fixed are searched for in Season 2.');
    expect(onSearched).toHaveBeenCalled();
  });
});
