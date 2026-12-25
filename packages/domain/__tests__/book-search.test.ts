import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookSearchCache, rateLimit } from '@hnet/db';
import { OpenLibraryClient } from '@hnet/openlibrary';
import { searchBooks, type BookCandidate } from '../src/book-search';
import { bootMigratedDb, type TestDb } from './helpers';

let t: TestDb;
const now = new Date('2026-12-25T12:00:00Z');
const DAY = 86_400_000;
const query = { mode: 'any', text: 'the moon' } as const;
const candidate: BookCandidate = {
  workKey: 'OL1W',
  title: 'The Moon',
  authors: ['A Writer'],
  firstPublishYear: 1990,
  coverId: null,
  languages: ['eng'],
  edition: null,
};
beforeAll(async () => {
  t = await bootMigratedDb();
});
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  await t.db.delete(bookSearchCache);
  await t.db.delete(rateLimit);
});
const cache = async (age: number, key = JSON.stringify(query)) => {
  await t.db
    .insert(bookSearchCache)
    .values({ key, payload: [candidate], fetchedAt: new Date(now.getTime() - age) });
};

describe('searchBooks, embedded PostgreSQL cache and shared limiter', () => {
  it('answers a fresh normalized cache entry without any upstream call', async () => {
    await cache(DAY - 1_000);
    const search = vi.fn();
    expect(
      await searchBooks({
        db: t.db,
        client: { search },
        query: { mode: 'any', text: ' The   MOON ' },
        now,
      }),
    ).toEqual({ outcome: 'ok', stale: false, books: [candidate] });
    expect(search).not.toHaveBeenCalled();
    expect(await t.db.select().from(rateLimit)).toEqual([]);
  });
  it('returns stale cached data after a failure up to 30 days, without refreshing it', async () => {
    await cache(29 * DAY);
    const search = vi.fn(async () => {
      throw new Error('offline');
    });
    expect(await searchBooks({ db: t.db, client: { search }, query, now })).toEqual({
      outcome: 'ok',
      stale: true,
      books: [candidate],
    });
    const rows = await t.db.select().from(bookSearchCache);
    expect(rows[0]?.fetchedAt).toEqual(new Date(now.getTime() - 29 * DAY));
    expect(search).toHaveBeenCalledTimes(1);
  });
  it('does not use data older than 30 days after a failure', async () => {
    await cache(30 * DAY + 1);
    const search = vi.fn(async () => {
      throw new Error('offline');
    });
    expect(await searchBooks({ db: t.db, client: { search }, query, now })).toEqual({
      outcome: 'unavailable',
      retryAfterSeconds: 1,
    });
  });
  it.each(['429', 'timeout', 'malformed', 'allbad'] as const)(
    '%s is unavailable, never cached',
    async (mode) => {
      const fetchImpl = vi.fn<typeof fetch>(async (_url, options) => {
        if (mode === '429')
          return new Response('{}', { status: 429, headers: { 'retry-after': '10' } });
        if (mode === 'malformed') return new Response('{"docs":"wrong shape"}');
        if (mode === 'allbad') return new Response('{"docs":[null,{}]}');
        return new Promise<Response>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        });
      });
      const client = new OpenLibraryClient({ fetchImpl, timeoutMs: 10 });
      expect(await searchBooks({ db: t.db, client, query, now })).toEqual({
        outcome: 'unavailable',
        retryAfterSeconds: mode === '429' ? 10 : 1,
      });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(await t.db.select().from(bookSearchCache)).toEqual([]);
    },
  );
  it('caches a successful empty answer and returns ok with no books', async () => {
    const search = vi.fn(async () => []);
    expect(await searchBooks({ db: t.db, client: { search }, query, now })).toEqual({
      outcome: 'ok',
      stale: false,
      books: [],
    });
    expect(await searchBooks({ db: t.db, client: { search }, query, now })).toEqual({
      outcome: 'ok',
      stale: false,
      books: [],
    });
    expect(search).toHaveBeenCalledTimes(1);
  });
  it('refreshes at the 24-hour boundary and prunes only rows older than 30 days when writing', async () => {
    await cache(DAY);
    await cache(30 * DAY + 1, 'expired');
    await cache(29 * DAY, 'retained');
    const search = vi.fn(async () => []);
    expect(await searchBooks({ db: t.db, client: { search }, query, now })).toMatchObject({
      outcome: 'ok',
      stale: false,
    });
    const rows = await t.db.select().from(bookSearchCache);
    expect(rows.map((r) => r.key).sort()).toEqual([JSON.stringify(query), 'retained'].sort());
    expect(
      rows.find((r) => r.key === JSON.stringify(query))?.fetchedAt.getTime(),
    ).toBeGreaterThanOrEqual(now.getTime());
  });
  it('two independent concurrent searches wait for the app-wide one-per-second bucket', async () => {
    const calls: number[] = [];
    const client = {
      search: vi.fn(async () => {
        calls.push(Date.now());
        return [];
      }),
    };
    const results = await Promise.all([
      searchBooks({ db: t.db, client, query }),
      searchBooks({ db: t.db, client, query: { mode: 'title', title: 'another book' } }),
    ]);
    expect(results.every((r) => r.outcome === 'ok')).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]! - calls[0]!).toBeGreaterThanOrEqual(1_000);
  });
  it('concurrent same-query callers use the fresh cache filled while they waited', async () => {
    const search = vi.fn(async () => {
      // Give every caller time to read the initial empty cache before the first answer is written.
      await new Promise<void>((resolve) => setTimeout(resolve, 30));
      return [candidate];
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => searchBooks({ db: t.db, client: { search }, query })),
    );
    expect(results).toEqual(
      Array.from({ length: 5 }, () => ({ outcome: 'ok', stale: false, books: [candidate] })),
    );
    expect(search).toHaveBeenCalledTimes(1);
  });
  it('stops after three waits without calling upstream if other replicas consume every window', async () => {
    // An injected frozen clock models contended windows without a slow test.
    await t.db
      .insert(rateLimit)
      .values({ key: 'openlibrary:search', count: 1, lastRequest: now.getTime() + 1_000 });
    const sleep = vi.fn(async () => undefined);
    const search = vi.fn();
    expect(
      await searchBooks({ db: t.db, client: { search }, query, now: () => now, sleep }),
    ).toEqual({ outcome: 'unavailable', retryAfterSeconds: 1 });
    expect(sleep).toHaveBeenCalledTimes(3);
    expect(search).not.toHaveBeenCalled();
    expect(await t.db.select().from(bookSearchCache)).toEqual([]);
  });
  it('short free-text input and upstream title validation remain input errors, never cached', async () => {
    const search = vi.fn();
    await expect(
      searchBooks({ db: t.db, client: { search }, query: { mode: 'any', text: 'it' }, now }),
    ).rejects.toThrow('search by title');
    expect(search).not.toHaveBeenCalled();
    expect(await t.db.select().from(rateLimit)).toEqual([]);
    const client = new OpenLibraryClient({
      fetchImpl: async () => new Response('', { status: 422 }),
    });
    await expect(
      searchBooks({ db: t.db, client, query: { mode: 'title', title: 'It' }, now }),
    ).rejects.toThrow('longer title or add the author');
    expect(await t.db.select().from(bookSearchCache)).toEqual([]);
  });
  it('caches the usable works from a mixed upstream answer', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ docs: [null, {}, { key: 'OL1W', title: 'The Moon', language: null }] }),
        ),
    );
    const client = new OpenLibraryClient({ fetchImpl });
    const first = await searchBooks({ db: t.db, client, query, now });
    expect(first).toMatchObject({
      outcome: 'ok',
      stale: false,
      books: [{ workKey: 'OL1W', title: 'The Moon', languages: [] }],
    });
    expect(await searchBooks({ db: t.db, client, query, now })).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('rejects a bad ISBN before querying the cache or consuming a token', async () => {
    const search = vi.fn();
    await expect(
      searchBooks({
        db: t.db,
        client: { search },
        query: { mode: 'isbn', isbn: '0306406153' },
        now,
      }),
    ).rejects.toThrow('check digit');
    expect(search).not.toHaveBeenCalled();
    expect(await t.db.select().from(rateLimit)).toEqual([]);
  });
});
