// @vitest-environment jsdom
// OP1559 P2 — an action whose request is still open, so "Search again" could only be refused: the live block and the
// title page's row show "Ask staff" in the place they keep for the button, and never the button.
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { TRPCClientError, type TRPCLink } from '@trpc/client';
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
/** The next progress read fails with this code. */
let failsWith: string | null;
let reads: number;
let episodes: Array<{ arrChildId: number; seasonNumber: number; label: string; hasFile: boolean }> | null;
let fixes: Array<Record<string, unknown>>;
const link: TRPCLink<AppRouter> = () => ({ op }) =>
  observable((observer) => {
    const fail = (code: string) =>
      observer.error(TRPCClientError.from({ error: { message: code, code: -32004, data: { code, httpStatus: 404 } } } as never) as never);
    if (op.path === 'ledger.children') {
      if (episodes === null) return fail('BAD_GATEWAY');
      observer.next({ result: { type: 'data', data: episodes } });
    } else if (op.path === 'ledger.detail') {
      observer.next({ result: { type: 'data', data: { fixes } } });
    } else {
      reads += 1;
      if (failsWith !== null) return fail(failsWith);
      observer.next({ result: { type: 'data', data: progress } });
    }
    observer.complete();
  });
const EPISODE = { arrChildId: 5, seasonNumber: 1, label: 'S01E05 · The Test', hasFile: true };
const OPEN_FIX = { id: 'f1', status: 'search_triggered', reason: 'wrong_language', targetScope: 'episode', targetArrChildId: 5, targetSeason: null };
const SEASON_FIX = { ...OPEN_FIX, id: 'f2', targetScope: 'season', targetArrChildId: null, targetSeason: 1 };
const TITLE_FIX = { ...OPEN_FIX, id: 'f3', targetScope: 'item', targetArrChildId: null };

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
  failsWith = null;
  reads = 0;
  episodes = [EPISODE];
  fixes = [SEASON_FIX];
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

  it('moves while something works on it, and holds still while nothing does', async () => {
    const moving = () => [host.querySelector('.phase-chip--pulse'), host.querySelector('.phase-chip__track'), host.querySelector('.progress-meter__track--indeterminate')].map((e) => e !== null);
    await block({ phase: 'queued', label: 'On hold', message: 'This is on hold right now.' });
    expect(moving()).toEqual([true, true, true]);
    await block({ phase: 'queued', label: 'On hold', message: 'This is on hold right now.', still: true });
    expect(moving()).toEqual([false, false, false]);
    // How far it is, is not known, and an empty bar does not say 0.
    expect(host.querySelector('[role=progressbar]')!.hasAttribute('aria-valuenow')).toBe(false);
  });

  it('puts "Ask staff" where the button would be, and does not say to try again', async () => {
    await block(HELD);
    expect(buttons()).toEqual([]);
    expect(staffLink()!.textContent).toBe('Ask staff');
    expect(staffLink()!.closest('.action-progress__retry')).not.toBeNull();
    const href = decodeURIComponent(staffLink()!.getAttribute('href')!.replace(/\+/g, ' '));
    expect(href).toContain(ABOUT.label);
    expect(href).toContain('episode=5');
    expect(host.textContent).toContain('No new copy was found. Staff can take it from here.');
    expect(host.textContent).not.toMatch(/try again|current file/);
    // The size and shape of the button it stands in for.
    expect(staffLink()!.className).toBe('btn sm');
  });

  it.each([
    ['the episode has its file and its own fix holds it', () => {}, true],
    ['a season fix holds it too', () => void fixes.push(SEASON_FIX), false],
    ['a fix of the whole title holds it too', () => void fixes.push(TITLE_FIX), false],
    ['nothing here says what holds it', () => void (fixes = []), false],
    ['only a subtitle request is open on it', () => void (fixes = [{ ...OPEN_FIX, reason: 'missing_subtitles' }]), false],
    ['a fix of another season is open too', () => void fixes.push({ ...SEASON_FIX, targetSeason: 2 }), true],
    ['its file is gone', () => void (episodes = [{ ...EPISODE, hasFile: false }]), false],
    ['the episode is not listed', () => void (episodes = []), false],
    ['the episodes cannot be read', () => void (episodes = null), false],
  ])('says the current file is still there only when that is known: %s', async (_when, arrange, said) => {
    fixes = [OPEN_FIX];
    arrange();
    await block(HELD);
    expect(host.textContent).toContain(
      said
        ? 'No other copy was found. The current file is still there. Staff can take it from here.'
        : 'No new copy was found. Staff can take it from here.',
    );
  });

  it('follows the file while the text is shown', async () => {
    fixes = [OPEN_FIX];
    await block(HELD);
    expect(host.textContent).toContain('The current file is still there.');
    episodes = [{ ...EPISODE, hasFile: false }];
    await act(async () => {
      void client.invalidateQueries();
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(host.textContent).not.toContain('The current file is still there.');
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
  const onSearchTerminal = vi.fn<() => void>();
  const onFixTerminal = vi.fn<() => void>();
  const row = (searched = false) =>
    render(
      createElement(ActionSlot, {
        fix: searched ? null : fix,
        liveSearch: searched ? { input: { mediaItemId: ABOUT.mediaItemId, scope: 'episode', targetChildId: 5 } } : null,
        onSearchTerminal,
        onFixTerminal,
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
    expect(staffLink()!.className).toBe('btn sm');
  });

  it('a search that ends while a season fix holds the episode keeps its status', async () => {
    onSearchTerminal.mockClear();
    onFixTerminal.mockClear();
    progress = HELD;
    await row(true);
    expect(onSearchTerminal).not.toHaveBeenCalled();
    expect(onFixTerminal).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.phase-chip')!.textContent).toContain('Nothing found');
    expect(staffLink()!.textContent).toBe('Ask staff');
    expect(buttons()).toEqual([]);
    // The season fix ends and the title is read again: the search lets go, so the buttons can come back.
    progress = FREE;
    await act(async () => {
      void client.invalidateQueries();
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(onSearchTerminal).toHaveBeenCalledTimes(1);
  });

  it('a second search is not dropped for the first one’s end, which is still in memory', async () => {
    progress = FREE;
    await row(true);
    await act(async () => root.unmount());
    root = createRoot(host);
    onSearchTerminal.mockClear();
    progress = { phase: 'searching' };
    await row(true);
    expect(onSearchTerminal).not.toHaveBeenCalled();
    expect(host.querySelector('.phase-chip')!.textContent).toContain('Searching');
  });

  it('a search that ends with nothing holding the episode lets go at once', async () => {
    onSearchTerminal.mockClear();
    progress = FREE;
    await row(true);
    expect(onSearchTerminal).toHaveBeenCalledTimes(1);
  });

  it('keeps Force Search where a press works', async () => {
    progress = FREE;
    await row();
    expect(buttons()).toEqual(['Force Search']);
  });

  describe('a held row', () => {
    const MINUTE = 60_000;
    const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const chip = () => host.querySelector('.phase-chip')?.textContent ?? null;

    beforeEach(() => {
      onSearchTerminal.mockClear();
      onFixTerminal.mockClear();
    });

    it('is read again about once a minute, and lets go by itself when nothing holds it any more', async () => {
      progress = HELD;
      await row(true);
      const first = reads;
      await wait(MINUTE - 5_000);
      expect(reads).toBe(first);
      await wait(10_000);
      expect(reads).toBe(first + 1);
      expect(onSearchTerminal).not.toHaveBeenCalled();
      progress = FREE;
      await wait(MINUTE + 5_000);
      expect(onSearchTerminal).toHaveBeenCalledTimes(1);
    });

    it('keeps its last answer when a read fails, and keeps trying', async () => {
      progress = HELD;
      await row(true);
      failsWith = 'BAD_GATEWAY';
      const first = reads;
      await wait(2 * MINUTE + 5_000);
      expect(reads).toBe(first + 2);
      expect(chip()).toContain('Nothing found');
      expect(staffLink()!.textContent).toBe('Ask staff');
      failsWith = null;
      progress = FREE;
      await wait(MINUTE + 5_000);
      expect(onSearchTerminal).toHaveBeenCalledTimes(1);
    });

    it('lets go when its search is not known any more', async () => {
      progress = HELD;
      await row(true);
      failsWith = 'NOT_FOUND';
      await wait(MINUTE + 5_000);
      expect(onSearchTerminal).toHaveBeenCalledTimes(1);
    });

    it('lets go of a fix that is not known any more, and asks the page to read again', async () => {
      progress = HELD;
      await row();
      expect(staffLink()).not.toBeNull();
      onFixTerminal.mockClear();
      failsWith = 'NOT_FOUND';
      await wait(MINUTE + 5_000);
      expect(onFixTerminal).toHaveBeenCalledTimes(1);
      expect(staffLink()).toBeNull();
      expect(buttons()).toEqual(['Force Search']);
      const after = reads;
      await wait(5 * MINUTE);
      expect(reads).toBe(after);
    });

    it('is not read while the page is hidden', async () => {
      progress = HELD;
      await row(true);
      const first = reads;
      focusManager.setFocused(false);
      await wait(5 * MINUTE);
      focusManager.setFocused(undefined);
      expect(reads).toBe(first);
    });

    it('a row that ended and is not held is not read again', async () => {
      progress = FREE;
      await row();
      const first = reads;
      await wait(5 * MINUTE);
      expect(reads).toBe(first);
    });
  });
});
