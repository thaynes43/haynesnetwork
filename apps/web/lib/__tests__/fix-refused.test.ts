// @vitest-environment jsdom
// DESIGN-005 D-15 (OP1559) — what the Fix dialogs show when a Fix is refused because a copy is already in the queue: the
// outcome with "Done" in place of the form, as information (on its way) or a warning (stopped), never as a red error.
// The real dialogs over the real tRPC client and React Query, with a stubbed link in place of the network.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError, type TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@hnet/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FixDialog } from '@/app/(app)/library/[id]/fix-dialog';
import { trpc } from '../trpc-client';

const ID = '00000000-0000-4000-8000-000000000001';
const TARGET = { scope: 'episode' as const, childId: 5, label: 'S01E05 · The Test', hasFile: true };
const MOVING = 'A new copy of this episode is already on its way, so nothing was changed.';
const STOPPED =
  'A new copy of this episode was found, but its download has stopped, so nothing was changed.';
const NO_REMEDIES = {
  language_check: false,
  language_search: false,
  audio_preference: false,
  guarded_replace: false,
};

const refused = (message: string, data: Record<string, unknown>) =>
  TRPCClientError.from({
    error: { message, code: -32600, data: { code: 'CONFLICT', httpStatus: 409, ...data } },
  } as never);

let root: Root;
let host: HTMLElement;
let client: QueryClient;
let guideOn: boolean;
let answers: Record<string, unknown>;
const onSubmitted = vi.fn<() => void>();
const onSearched = vi.fn<(search: unknown) => void>();
const onClose = vi.fn<() => void>();

const link: TRPCLink<AppRouter> =
  () =>
  ({ op }) =>
    observable((observer) => {
      const data =
        op.path === 'fix.guideConfig'
          ? {
              guideOn,
              remedies: NO_REMEDIES,
              knownIssueServers: [],
              remapOn: false,
              releasePickOn: false,
              importCheckOn: false,
            }
          : op.path === 'fix.titleFlags'
            ? { flags: [], remapOn: false }
            : answers[op.path];
      if (data instanceof Error) {
        observer.error(data as never);
        return;
      }
      observer.next({ result: { type: 'data', data } });
      observer.complete();
    });

async function show() {
  const api = trpc.createClient({ links: [link] });
  await act(async () => {
    root.render(
      createElement(
        trpc.Provider,
        { client: api, queryClient: client } as never,
        createElement(
          QueryClientProvider,
          { client },
          createElement(FixDialog, {
            open: true,
            onClose,
            item: { id: ID, arrKind: 'sonarr', title: 'The Show' },
            target: TARGET,
            onSubmitted,
            onSearched,
          }),
        ),
      ),
    );
    await vi.advanceTimersByTimeAsync(20);
  });
  await settle();
}
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(20)));
const buttons = () =>
  [...host.querySelectorAll('button')].map((b) => b.textContent).filter((t) => t !== '');
async function press(name: string) {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === name);
  if (!button) throw new Error(`no "${name}" among ${buttons().join(', ')}`);
  await act(async () => {
    button.click();
    await vi.advanceTimersByTimeAsync(20);
  });
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  guideOn = false;
  answers = {};
  onSubmitted.mockClear();
  onSearched.mockClear();
  onClose.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each([
  ['the classic dialog', false],
  ['the Repair Guide', true],
])('%s, refused for a copy in the queue', (_name, on) => {
  async function submitFix(error: Error) {
    guideOn = on;
    answers['fix.create'] = error;
    await show();
    // The guide asks one question at a time.
    for (let i = 0; i < 4 && !buttons().includes('Submit fix'); i += 1) await press('Next');
    await press('Submit fix');
  }

  it('a copy on its way is information, with Done and no form', async () => {
    await submitFix(refused(MOVING, { appCode: 'FIX_REFUSED', refusal: 'on_its_way' }));
    const note = host.querySelector('.status-note')!;
    expect(note.textContent).toBe(MOVING);
    expect(note.classList.contains('status-note--warn')).toBe(false);
    expect(host.querySelector('.alert')).toBeNull();
    expect(host.querySelector('form')).toBeNull();
    expect(buttons()).toEqual(['Done']);
  });

  it('a stopped download is a warning, and the way on is staff', async () => {
    await submitFix(refused(STOPPED, { appCode: 'FIX_REFUSED', refusal: 'download_stopped' }));
    const note = host.querySelector('.status-note--warn')!;
    expect(note.textContent).toBe(`${STOPPED} Ask staff.`);
    const href = decodeURIComponent(
      note.querySelector('a')!.getAttribute('href')!.replace(/\+/g, ' '),
    );
    expect(href).toContain(TARGET.label);
    expect(host.querySelector('.alert')).toBeNull();
    expect(buttons()).toEqual(['Done']);
  });

  it('is told to a screen reader: the live region is there before the answer, and focus stays in the dialog', async () => {
    guideOn = on;
    answers['fix.create'] = refused(MOVING, { appCode: 'FIX_REFUSED', refusal: 'on_its_way' });
    await show();
    const region = host.querySelector('[data-testid="fix-outcome"]')!;
    expect(region.getAttribute('role')).toBe('status');
    expect(region.textContent).toBe('');
    for (let i = 0; i < 4 && !buttons().includes('Submit fix'); i += 1) await press('Next');
    await press('Submit fix');
    expect(host.querySelector('[data-testid="fix-outcome"]')).toBe(region);
    expect(region.textContent).toContain(MOVING);
    expect(document.activeElement?.textContent).toBe('Done');
  });

  it('a real failure stays red and keeps the form', async () => {
    await submitFix(
      refused('GET http://sonarr.test → HTTP 500', { appCode: 'ARR_UPSTREAM_UNAVAILABLE' }),
    );
    expect(host.querySelector('.alert')!.textContent).toBe(
      'The media manager did not respond. Try again in a little while.',
    );
    expect(host.querySelector('.status-note')).toBeNull();
    expect(buttons()).toContain('Submit fix');
  });

  it('Done closes it, and the classic dialog, which stays mounted, starts from the form again', async () => {
    await submitFix(refused(MOVING, { appCode: 'FIX_REFUSED', refusal: 'on_its_way' }));
    await press('Done');
    expect(onClose).toHaveBeenCalledTimes(1);
    if (!on) expect(buttons()).toContain('Submit fix');
  });

  it('"Search again" is followed on the title page too, not only in the dialog', async () => {
    guideOn = on;
    answers['fix.create'] = {
      id: ID,
      pathTaken: 'blocklist_search',
      targetLabel: TARGET.label,
      grabBlocked: true,
      fileRemoved: false,
    };
    answers['fix.progress'] = { phase: 'nothing_found' };
    answers['fix.forceSearch'] = { outcome: 'searched', download: null };
    answers['fix.searchProgress'] = { phase: 'nothing_found', retryAllowed: false, askStaff: true };
    await show();
    for (let i = 0; i < 4 && !buttons().includes('Submit fix'); i += 1) await press('Next');
    await press('Submit fix');
    await press('Search again');
    expect(onSearched).toHaveBeenCalledWith({
      input: expect.objectContaining({ mediaItemId: ID, scope: 'episode', targetChildId: 5 }),
      label: TARGET.label,
    });
    // This Fix removed nothing and the episode has a file, so that is known.
    expect(host.textContent).toContain(
      'No other copy was found. The current file is still there. Staff can take it from here.',
    );
  });
});
