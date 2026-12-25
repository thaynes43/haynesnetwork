// ADR-055 / DESIGN-028 (PLAN-044) — the Integrations router: the section VISIBILITY gate (unauth ⇒
// UNAUTHORIZED; a non-admin whose `integrations` section is the default `disabled` ⇒ FORBIDDEN; admin ⇒
// implied edit), the link flow (vanity/URL resolve + public-shelf probe via the injected Goodreads client),
// and the manual re-search ownership check.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GoodreadsRssClient, type GbVolume, type GoodreadsShelfItem, type GoogleBooksClient } from '@hnet/goodreads';
import { linkIntegration, markIntegrationSynced, syncBooks, type LazyLibrarianClientBundle } from '@hnet/domain';
import { bootMigratedDb, caller, createUser, makeCtx, sessionUser, type TestDb } from './helpers';
import type { TRPCContext } from '../src/trpc';

let t: TestDb;
beforeAll(async () => {
  t = await bootMigratedDb();
});
afterAll(async () => {
  await t?.stop();
});

/** A stub Goodreads RSS client (resolve + probe) injected into the context. */
function stubGoodreads(opts?: {
  resolveUserId?: (ref: string) => Promise<string>;
  fetchShelf?: (userId: string, shelf: string) => Promise<unknown[]>;
}): GoodreadsRssClient {
  return {
    resolveUserId: opts?.resolveUserId ?? (async () => '202652880'),
    fetchShelf: opts?.fetchShelf ?? (async () => []),
  } as unknown as GoodreadsRssClient;
}

/** A stub Google Books client (resolve → a fixed volume) injected into the context. */
function stubGoogleBooks(volume: GbVolume | null): GoogleBooksClient {
  return { resolveVolume: async () => volume } as unknown as GoogleBooksClient;
}

/** A no-op LazyLibrarian bundle so the fresh-link first sync pushes instantly (no network). */
function stubLazyLibrarian(): LazyLibrarianClientBundle {
  return {
    read: { getAllBookStatuses: async () => new Map() },
    write: { addBook: async () => {}, queueBook: async () => {}, searchBook: async () => {} },
  } as unknown as LazyLibrarianClientBundle;
}

async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
    return 'NO_ERROR';
  } catch (err) {
    return (err as { code?: string }).code ?? 'UNKNOWN';
  }
}

describe('integrations router — section gate', () => {
  it('rejects an anonymous caller with UNAUTHORIZED', async () => {
    const ctx = makeCtx(t.db, null);
    expect(await codeOf(() => caller(ctx).integrations.status())).toBe('UNAUTHORIZED');
  });

  it('rejects a non-admin (integrations defaults to disabled) with FORBIDDEN', async () => {
    const member = await createUser(t.db);
    const ctx = makeCtx(t.db, sessionUser(member));
    expect(await codeOf(() => caller(ctx).integrations.status())).toBe('FORBIDDEN');
    expect(await codeOf(() => caller(ctx).integrations.requests())).toBe('FORBIDDEN');
  });

  it('allows a member whose role opted into read_only', async () => {
    const member = await createUser(t.db);
    const ctx = makeCtx(t.db, sessionUser(member, { integrations: 'read_only' }));
    const res = await caller(ctx).integrations.status();
    expect(res.integration.linked).toBe(false);
  });
});

describe('integrations router — link + shelf', () => {
  it('resolves a vanity profile, links valid empty RSS, and reports coverage', async () => {
    const admin = await createUser(t.db, { admin: true });
    const ctx: TRPCContext = {
      ...makeCtx(t.db, sessionUser(admin)),
      goodreads: new GoodreadsRssClient({
        baseUrl: 'https://example.test',
        fetchImpl: async (url) => String(url) === 'https://example.test/fixture'
          ? new Response(null, { status: 302, headers: { location: '/user/show/42-fixture' } })
          : new Response('<rss version="2.0"><channel/></rss>'),
      }),
      googleBooks: stubGoogleBooks(null),
      lazylibrarian: stubLazyLibrarian(),
    };

    const linked = await caller(ctx).integrations.link({
      profileRef: 'https://www.goodreads.com/fixture',
    });
    expect(linked.integration.linked).toBe(true);
    expect(linked.integration.externalUserId).toBe('42');

    const status = await caller(ctx).integrations.status();
    expect(status.integration.linked).toBe(true);

    const shelf = await caller(ctx).integrations.shelf();
    expect(shelf.coverage).toEqual({ total: 0, covered: 0, pct: 0 });

    // Unlink flips it back.
    const un = await caller(ctx).integrations.unlink();
    expect(un.changed).toBe(true);
    expect((await caller(ctx).integrations.status()).integration.linked).toBe(false);
  });

  it('runs the FIRST shelf sync on link so the wall is not a "0 of 0" dead-end (fix 3a)', async () => {
    const admin = await createUser(t.db, { admin: true });
    await syncBooks({ db: t.db, syncedSources: [], rows: [{ source: 'kavita', mediaKind: 'book', externalId: 'held-good-omens',
      libraryId: '1', libraryName: 'Books', title: 'Good Omens', sortTitle: 'good omens', author: 'Neil Gaiman', deepLinkUrl: 'http://x',
      narrator: null, seriesName: null, year: null, releasedAt: null, genres: [], coverRef: null,
      pageCount: null, wordCount: null, durationSeconds: null, sizeBytes: null, sourceAddedAt: null, sourceUpdatedAt: null,
      attrs: { heldBooks: [{ title: 'Good Omens', author: 'Neil Gaiman', authors: ['Neil Gaiman', 'Terry Pratchett'], isbn: null }] },
    }] });
    const shelfItem: GoodreadsShelfItem = {
      externalBookId: 'gr-good-omens',
      title: 'Good Omens',
      author: 'Neil Gaiman',
      isbn: null,
      coverUrl: null,
      shelvedAt: new Date(),
    };
    const llCalls: string[] = [];
    const ctx: TRPCContext = {
      ...makeCtx(t.db, sessionUser(admin)),
      // ADR-057 — the link now defaults to ALL FOUR shelves; the book lives on to-read only (the
      // realistic shape — Goodreads exclusive shelves), the rest come back empty.
      goodreads: stubGoodreads({
        fetchShelf: async (_userId, shelf) => (shelf === 'to-read' ? [shelfItem] : []),
      }),
      googleBooks: stubGoogleBooks({
        volumeId: 'gb-other-edition',
        title: 'Good Omens',
        authors: ['Neil Gaiman', 'Terry Pratchett'],
        isbn13: null,
        categories: ['Fiction'],
        isComic: false,
      }),
      lazylibrarian: { ...stubLazyLibrarian(), write: {
        addBook: async () => { llCalls.push('addBook'); },
        queueBook: async () => { llCalls.push('queueBook'); },
        searchBook: async () => { llCalls.push('searchBook'); },
      } } as unknown as LazyLibrarianClientBundle,
    };

    // Before the sync stamps last_synced_at, the wire signals PENDING (the UI shows "first sync in progress",
    // never a 0% dead-end — fix 3b). The background sync then mints the request.
    const linked = await caller(ctx).integrations.link({ profileRef: '202652880' });
    expect(linked.integration.linked).toBe(true);

    // The first sync fires in the background — poll until it mirrors + mints the request.
    let requests: Awaited<ReturnType<ReturnType<typeof caller>['integrations']['requests']>>['requests'] = [];
    for (let i = 0; i < 50 && requests.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      requests = (await caller(ctx).integrations.requests()).requests;
    }
    expect(requests).toHaveLength(1);
    expect(requests[0]?.title).toBe('Good Omens');
    expect(requests[0]?.ebookStatus).toBe('landed');
    expect(requests[0]?.audioStatus).toBe('landed');

    // And once synced, last_synced_at is stamped → the card leaves the pending state. POLL for it: the
    // request mint (step 3 of syncGoodreadsIntegration) lands well before markIntegrationSynced (step 6),
    // so the poll above proves the mint, not the stamp. Asserting the stamp immediately made this test
    // flake under a loaded full-suite run (seen 2026-09-22; it always passed in isolation).
    let lastSyncedAt: string | null = null;
    for (let i = 0; i < 50 && lastSyncedAt === null; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      lastSyncedAt = (await caller(ctx).integrations.shelf()).integration.lastSyncedAt;
    }
    expect(lastSyncedAt).not.toBeNull();
    expect(llCalls).toEqual([]);

    await caller(ctx).integrations.unlink();
  });

  it.each([
    [404, '<html>fixture page</html>', /retired.*RSS.*October 2026/i],
    [410, '', /retired.*RSS/i],
    [403, '<html>fixture page</html>', /denied access/i],
    [503, '', /unavailable/i],
    [200, '<html>fixture page</html>', /retired.*RSS/i],
    [200, '<rss><channel>', /retired.*RSS/i],
    [200, '', /retired.*RSS/i],
  ] as const)('rejects an unavailable shelf (HTTP %i, case %#) before linking', async (status, body, expected) => {
    const admin = await createUser(t.db, { admin: true });
    const probes: string[] = [];
    const api = caller({
      ...makeCtx(t.db, sessionUser(admin)),
      goodreads: new GoodreadsRssClient({
        baseUrl: 'https://example.test',
        retries: 0,
        fetchImpl: async (url) => {
          probes.push(String(url));
          return new Response(body, { status });
        },
      }),
    }).integrations;
    const result = api.link({ profileRef: 'https://www.goodreads.com/user/show/42-fixture' });
    await expect(result).rejects.toMatchObject({
      code: 'UNPROCESSABLE_CONTENT',
      message: expect.stringMatching(expected),
    });
    await expect(result).rejects.not.toThrow(/public|private|privacy|found your profile|fixture|example\.test/i);
    expect(probes).toEqual(['https://example.test/review/list_rss/42?shelf=to-read']);
    expect((await api.status()).integration).toMatchObject({ status: 'unlinked', externalUserId: null });
  });

  it('leaves a saved link intact when a replacement profile returns HTML', async () => {
    const admin = await createUser(t.db, { admin: true });
    await linkIntegration({
      db: t.db, userId: admin.id, actorId: admin.id, provider: 'goodreads',
      externalUserId: '41', profileRef: '41', shelves: ['read'],
    });
    const api = caller({
      ...makeCtx(t.db, sessionUser(admin)),
      goodreads: new GoodreadsRssClient({
        baseUrl: 'https://example.test',
        fetchImpl: async () => new Response('<html>Sign in</html>'),
      }),
    }).integrations;
    const before = await api.status();
    await expect(api.link({ profileRef: '42' })).rejects.toMatchObject({ code: 'UNPROCESSABLE_CONTENT' });
    expect(await api.status()).toEqual(before);
  });

  it('keeps the saved profile when a later replacement shelf fails after a valid probe', async () => {
    const admin = await createUser(t.db, { admin: true });
    const saved = {
      db: t.db, userId: admin.id, actorId: admin.id, provider: 'goodreads' as const,
      externalUserId: '41', profileRef: '41',
    };
    const { integration } = await linkIntegration(saved);
    const stamp = { db: t.db, integrationId: integration.id };
    await markIntegrationSynced(stamp);
    await markIntegrationSynced({ ...stamp, error: 'fixture' });
    const probes: string[] = [];
    const api = caller({
      ...makeCtx(t.db, sessionUser(admin)),
      goodreads: new GoodreadsRssClient({
        baseUrl: 'https://example.test',
        fetchImpl: async (url) => {
          const shelf = new URL(String(url)).searchParams.get('shelf') ?? '';
          probes.push(shelf);
          return new Response(shelf === 'currently-reading' ? '<html/>' : '<rss><channel/></rss>');
        },
      }),
      googleBooks: stubGoogleBooks(null),
      lazylibrarian: stubLazyLibrarian(),
    }).integrations;
    const before = await api.status();
    expect(before.integration.lastSyncedAt).not.toBeNull();
    await expect(api.link({ profileRef: '42' })).rejects.toMatchObject({ code: 'UNPROCESSABLE_CONTENT' });
    expect(probes).toEqual(['to-read', 'currently-reading']);
    expect(await api.status()).toEqual(before);

    // Recovery of the same profile retains its snapshot. A different profile starts pending.
    expect((await linkIntegration(saved)).integration.lastSyncedAt?.toISOString())
      .toBe(before.integration.lastSyncedAt);
    const switched = await linkIntegration({ ...saved, externalUserId: '42', profileRef: '42' });
    expect(switched.integration.lastSyncedAt).toBeNull();
    expect((await api.overview()).integration).toMatchObject({ externalUserId: '42', lastSyncedAt: null });
  });

  it('rejects an unresolvable profile with UNPROCESSABLE_CONTENT', async () => {
    const admin = await createUser(t.db, { admin: true });
    const ctx: TRPCContext = {
      ...makeCtx(t.db, sessionUser(admin)),
      goodreads: stubGoodreads({
        resolveUserId: async () => {
          throw new Error('no id');
        },
      }),
    };
    await expect(caller(ctx).integrations.link({ profileRef: 'https://x/nope' })).rejects.toMatchObject({
      code: 'UNPROCESSABLE_CONTENT',
      message: expect.stringContaining('Could not find a Goodreads user'),
    });
  });
});
