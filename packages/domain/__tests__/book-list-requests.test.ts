import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  bookLists,
  bookRequestEvents,
  bookRequests,
  booksItems,
  type BookListCandidate,
} from '@hnet/db';
import { GoogleBooksClient, type GbVolume } from '@hnet/goodreads';
import type { LlBookStatus } from '@hnet/lazylibrarian/read';
import {
  addBookListItem,
  createBookList,
  deleteBookList,
  getBookList,
  getBookLists,
  removeBookListItem,
  renameBookList,
} from '../src/book-lists';
import {
  getListBookStates,
  getListRequests,
  listBookIdentityMatches,
  listLibraryMatch,
  requestListBook,
  runListBookRequests,
} from '../src/book-list-requests';
import { listRequestEvents } from '../src/book-request-events';
import { llAcquiredFormats } from '../src/ll-release-record';
import { liveLlFormatOwners } from '../src/ll-release';
import { getBookRequestDetail } from '../src/book-requests';
import { buildLazyLibrarianBundle } from '../src/lazylibrarian-clients';
import { bootMigratedDb, createUser, type TestDb } from './helpers';

let t: TestDb;
let userId: string, otherId: string;
const now = new Date('2026-12-25T14:00:00Z');
const book: BookListCandidate = {
  workKey: 'OL123W',
  title: 'A Court of Mist and Fury',
  authors: ['Sarah J. Maas'],
  firstPublishYear: 2016,
  coverId: null,
  languages: ['eng'],
  edition: {
    key: 'OL123M',
    title: 'A Court of Mist and Fury',
    isbn13: '9781619634466',
    language: 'eng',
  },
};
const volume: GbVolume = {
  volumeId: 'court-two',
  title: book.title,
  authors: book.authors,
  isbn13: book.edition!.isbn13,
  language: 'en',
  categories: [],
  isComic: false,
};
function llBook(overrides: Partial<LlBookStatus> = {}): LlBookStatus {
  return {
    bookId: volume.volumeId,
    title: book.title,
    author: book.authors[0],
    language: 'en',
    ebookStatus: 'Skipped',
    audioStatus: 'Skipped',
    ebookLibrary: null,
    audioLibrary: null,
    ebookFile: null,
    audioFile: null,
    ...overrides,
  };
}
function fixture(initial: LlBookStatus[] = [llBook()]) {
  const snapshot = new Map(
    [
      llBook({ bookId: 'filler', title: 'Unrelated fixture', author: 'Fixture Author' }),
      ...initial,
    ].map((b) => [b.bookId, b]),
  );
  // All calls are fixture stubs; accidental HTTP fails immediately.
  const ll = buildLazyLibrarianBundle({
    baseUrl: 'http://fixture.invalid',
    apiKey: 'fixture',
    fetchImpl: async () => {
      throw new Error('Unexpected HTTP');
    },
  });
  const get = vi
    .spyOn(ll.read, 'getAllBookStatuses')
    .mockImplementation(async () => new Map(snapshot));
  const add = vi.spyOn(ll.write, 'addBook').mockImplementation(async (id) => {
    snapshot.set(id, llBook({ bookId: id }));
    return 'ok';
  });
  const queue = vi.spyOn(ll.write, 'queueBook').mockImplementation(async (id, format) => {
    const row = snapshot.get(id)!;
    snapshot.set(id, {
      ...row,
      ...(format === 'ebook' ? { ebookStatus: 'Wanted' } : { audioStatus: 'Wanted' }),
    });
    return 'ok';
  });
  const search = vi.spyOn(ll.write, 'searchBook').mockResolvedValue('ok');
  const gb = {
    resolveVolume: vi.fn(
      async (_query: Parameters<GoogleBooksClient['resolveVolume']>[0]) =>
        volume as GbVolume | null,
    ),
  };
  const pacer = vi.fn(async (_index: number) => {});
  return { ll, gb, snapshot, get, add, queue, search, pacer };
}
async function save(format: 'ebook' | 'audiobook' = 'audiobook') {
  await addBookListItem({ db: t.db, userId, book });
  return requestListBook({ db: t.db, userId, workKey: book.workKey, format });
}
async function request() {
  return (await getListRequests({ db: t.db, userId }))[0]!;
}
async function library(overrides: Partial<typeof booksItems.$inferInsert> = {}) {
  const [item] = await t.db
    .insert(booksItems)
    .values({
      source: 'audiobookshelf',
      mediaKind: 'audiobook',
      externalId: crypto.randomUUID(),
      libraryId: 'fixture',
      libraryName: 'Fixture',
      title: book.title,
      sortTitle: book.title,
      author: book.authors[0],
      deepLinkUrl: 'https://fixture.invalid/book',
      ...overrides,
    })
    .returning();
  return item!;
}
beforeAll(async () => {
  t = await bootMigratedDb();
  userId = (await createUser(t.db)).id;
  otherId = (await createUser(t.db)).id;
});
afterAll(async () => {
  await t?.stop();
});
beforeEach(async () => {
  await t.db.delete(bookRequestEvents);
  await t.db.delete(bookRequests);
  await t.db.delete(bookLists);
  await t.db.delete(booksItems);
  await t.pool.query('DELETE FROM gb_quota_state');
});

describe('native lists and request boundary (D-03/D-04)', () => {
  it('keeps lists readable/editable without any client; trims names and enforces case uniqueness', async () => {
    const list = await createBookList({ db: t.db, userId, name: '  Summer  ' });
    expect(list.name).toBe('Summer');
    await expect(createBookList({ db: t.db, userId, name: 'summer' })).rejects.toThrow();
    await renameBookList({ db: t.db, userId, listId: list.id, name: 'Winter' });
    expect((await getBookLists({ db: t.db, userId }))[0]!.name).toBe('Winter');
    await expect(createBookList({ db: t.db, userId, name: ' ' })).rejects.toThrow();
    await expect(
      renameBookList({ db: t.db, userId, listId: list.id, name: 'x'.repeat(81) }),
    ).rejects.toThrow();
  });
  it('creates the default list once under concurrent saves; returns the same item', async () => {
    const [a, b] = await Promise.all([
      addBookListItem({ db: t.db, userId, book }),
      addBookListItem({ db: t.db, userId, book }),
    ]);
    expect(a.id).toBe(b.id);
    expect(await getBookLists({ db: t.db, userId })).toHaveLength(1);
  });
  it('refuses another user at every list boundary', async () => {
    const item = await addBookListItem({ db: t.db, userId, book });
    for (const action of [
      () => getBookList({ db: t.db, userId: otherId, listId: item.listId }),
      () => renameBookList({ db: t.db, userId: otherId, listId: item.listId, name: 'No' }),
      () => deleteBookList({ db: t.db, userId: otherId, listId: item.listId }),
      () => addBookListItem({ db: t.db, userId: otherId, listId: item.listId, book }),
      () => removeBookListItem({ db: t.db, userId: otherId, itemId: item.id }),
      () => requestListBook({ db: t.db, userId: otherId, workKey: book.workKey, format: 'ebook' }),
    ])
      await expect(action()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await getBookLists({ db: t.db, userId: otherId })).toEqual([]);
  });
  it('two concurrent presses and a retry mint exactly one audited request', async () => {
    await addBookListItem({ db: t.db, userId, book });
    const input = { db: t.db, userId, workKey: book.workKey, format: 'audiobook' as const };
    const [a, b] = await Promise.all([requestListBook(input), requestListBook(input)]);
    expect(a.id).toBe(b.id);
    expect((await requestListBook(input)).id).toBe(a.id);
    expect(await getListRequests({ db: t.db, userId })).toHaveLength(1);
    const events = await t.db.select().from(bookRequestEvents);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'mint',
      actor: 'user',
      actorUserId: userId,
      after: { list_format: 'audiobook', list_work_key: book.workKey },
    });
    expect(a.ebookStatus).toBe('landed');
    expect(a.audioStatus).toBe('requested');
  });
  it('requires membership and refuses known non-English works without a request', async () => {
    await expect(
      requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'ebook' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await addBookListItem({ db: t.db, userId, book: { ...book, languages: ['fre'] } });
    await expect(
      requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'ebook' }),
    ).rejects.toThrow('Only English');
    expect(await getListRequests({ db: t.db, userId })).toEqual([]);
  });
  it('removing the item and list keeps both format requests and permits idempotent retry', async () => {
    const a = await save();
    const b = await requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'ebook' });
    const [list] = await getBookLists({ db: t.db, userId });
    const item = (await getBookList({ db: t.db, userId, listId: list!.id })).items[0]!;
    await removeBookListItem({ db: t.db, userId, itemId: item.id });
    await deleteBookList({ db: t.db, userId, listId: list!.id });
    expect(
      (await requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'audiobook' })).id,
    ).toBe(a.id);
    expect((await getListRequests({ db: t.db, userId })).map((r) => r.id).sort()).toEqual(
      [a.id, b.id].sort(),
    );
  });
  it('requests and states are private and the unasked sentinel is never held', async () => {
    const row = await save();
    expect(await getListRequests({ db: t.db, userId: otherId })).toEqual([]);
    expect(
      (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey],
    ).toMatchObject({
      ebook: { label: null },
      audiobook: { label: 'Looking for it', requestId: row.id },
    });
    expect(
      (await getListBookStates({ db: t.db, userId: otherId, works: [book] }))[book.workKey]!
        .audiobook.label,
    ).toBeNull();
    expect(await getBookRequestDetail({ db: t.db, requestId: row.id })).toBeNull();
  });
  it('release ownership asks only for the chosen format and history retains it', async () => {
    const row = await save();
    expect(llAcquiredFormats(row)).toEqual(['audiobook']);
    await t.db.transaction(async (tx) => {
      const { updateBookRequests } = await import('../src/book-request-events');
      await updateBookRequests(
        tx,
        { writer: 'fixture', reason: 'll_pushed' },
        eq(bookRequests.id, row.id),
        { llBookId: volume.volumeId },
      );
    });
    expect([...(await liveLlFormatOwners(t.db)).get(volume.volumeId)!]).toEqual(['audiobook']);
    expect(
      (await listRequestEvents({ db: t.db, requestId: row.id, limit: 10 })).want,
    ).toMatchObject({ origin: 'list', listFormat: 'audiobook' });
  });
});

describe('library and resolve identity (#693)', () => {
  it.each([
    { title: 'A Court of Thorns and Roses' },
    { mediaKind: 'book' as const, source: 'kavita' as const },
    { title: 'A Court of Mist and Fury Boxed Set' },
    { author: 'Another Writer' },
    { deletedAt: now },
  ])('does not land from the wrong physical book: %j', async (overrides) => {
    const item = await library(overrides);
    expect(listLibraryMatch(book, 'audiobook', [item])).toBeNull();
    await save();
    const f = fixture();
    f.gb.resolveVolume.mockResolvedValue(null);
    await runListBookRequests({ db: t.db, ...f, now });
    expect((await request()).audioStatus).toBe('requested');
  });
  it('lands the exact format and links its library id without resolving or queueing', async () => {
    const item = await library();
    await save();
    const f = fixture();
    await runListBookRequests({ db: t.db, ...f, now });
    expect((await request()).matchedBooksItemId).toBe(item.id);
    expect(f.gb.resolveVolume).not.toHaveBeenCalled();
    expect(f.queue).not.toHaveBeenCalled();
    expect(
      (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey]!.audiobook,
    ).toMatchObject({ label: 'In your library', libraryItemId: item.id });
  });
  it.each([
    { title: 'A Court of Thorns and Roses' },
    { title: 'A Court of Mist and Fury Box Set' },
    { title: book.title, subtitle: 'Omnibus books 1-3' },
    { authors: ['Another Writer'] },
    { isComic: true },
    { language: 'fr' },
    { language: null },
  ])('rejects an unsafe Google Books resolve: %j', async (overrides) => {
    await save();
    const f = fixture();
    f.gb.resolveVolume.mockResolvedValue({ ...volume, ...overrides });
    await runListBookRequests({ db: t.db, ...f, now });
    expect((await request()).llBookId).toBeNull();
    expect((await request()).mintBackoffCount).toBe(1);
    expect(f.queue).not.toHaveBeenCalled();
  });
  it('uses ISBN then title/author via the guarded resolver and applies 1/3/7/30-day Mint Backoff', async () => {
    await save();
    const f = fixture();
    f.gb.resolveVolume.mockResolvedValue(null);
    let at = now;
    for (const days of [1, 3, 7, 30]) {
      await runListBookRequests({ db: t.db, ...f, now: at });
      expect((await request()).mintBackoffUntil!.getTime() - at.getTime()).toBe(days * 86400000);
      const calls = f.gb.resolveVolume.mock.calls.length;
      await runListBookRequests({ db: t.db, ...f, now: at });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(calls);
      at = (await request()).mintBackoffUntil!;
    }
    expect(f.gb.resolveVolume).toHaveBeenCalledWith({
      isbn: book.edition!.isbn13,
      title: book.title,
      author: book.authors[0],
    });
  });
});

describe('hand-off, push and reconcile (D-05)', () => {
  it.each(['ebook', 'audiobook'] as const)(
    'queues only %s; a retry searches once and mints no second request',
    async (format) => {
      await save(format);
      const f = fixture([]);
      await runListBookRequests({ db: t.db, ...f, now });
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(f.queue).toHaveBeenCalledExactlyOnceWith(volume.volumeId, format);
      expect(f.search).toHaveBeenCalledTimes(1);
      expect(await getListRequests({ db: t.db, userId })).toHaveLength(1);
    },
  );
  it('a crash after queueBook retries from Wanted with one search and one request', async () => {
    await save();
    const f = fixture();
    f.queue.mockImplementationOnce(async (id) => {
      f.snapshot.set(id, llBook({ audioStatus: 'Wanted' }));
      throw new Error('simulated crash');
    });
    expect((await runListBookRequests({ db: t.db, ...f, now })).failed).toBe(1);
    await runListBookRequests({ db: t.db, ...f, now });
    await runListBookRequests({ db: t.db, ...f, now });
    expect(f.queue).toHaveBeenCalledTimes(1);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(await getListRequests({ db: t.db, userId })).toHaveLength(1);
  });
  it('a search that throws after dispatch is never replayed', async () => {
    await save();
    const f = fixture();
    f.search.mockRejectedValueOnce(new Error('lost receipt'));
    await runListBookRequests({ db: t.db, ...f, now });
    await runListBookRequests({ db: t.db, ...f, now });
    expect(f.search).toHaveBeenCalledTimes(1);
    expect((await request()).audioStatus).toBe('wanted');
  });
  it.each(['network', 'quota', 'budget'] as const)(
    '%s failure leaves the request open and unchanged',
    async (failure) => {
      const prior = await save();
      const f = fixture();
      f.gb.resolveVolume.mockRejectedValue(
        Object.assign(new Error('fixture failure'), failure === 'quota' ? { status: 429 } : {}),
      );
      const budget =
        failure === 'budget'
          ? {
              consumer: 'goodreads' as const,
              canSpend: () => false,
              spend: vi.fn(),
              used: () => 999,
            }
          : undefined;
      await runListBookRequests({ db: t.db, ...f, now, ...(budget ? { budget } : {}) });
      expect(await request()).toEqual(prior);
      expect(f.queue).not.toHaveBeenCalled();
    },
  );
  it.each([
    { title: 'A Court of Thorns and Roses', audioStatus: 'Open' },
    { title: book.title, ebookStatus: 'Open', audioStatus: 'Skipped' },
    { title: book.title + ' Box Set', audioStatus: 'Open' },
    { author: 'Another Writer', audioStatus: 'Open' },
    { title: 'A Court of Thorns and Roses', audioStatus: 'Skipped' },
  ])('push and reconcile never accept another volume/author/format: %j', async (overrides) => {
    await save();
    const f = fixture([llBook(overrides)]);
    await runListBookRequests({ db: t.db, ...f, now });
    expect((await request()).audioStatus).not.toBe('landed');
    if (overrides.title !== book.title || overrides.author) expect(f.queue).not.toHaveBeenCalled();
    expect(f.queue.mock.calls.every(([, format]) => format === 'audiobook')).toBe(true);
  });
  it('rechecks identity after addBook before queueing', async () => {
    await save();
    const f = fixture([]);
    f.add.mockImplementationOnce(async (id) => {
      f.snapshot.set(id, llBook({ title: 'A Court of Thorns and Roses', audioStatus: 'Open' }));
      return 'ok';
    });
    await runListBookRequests({ db: t.db, ...f, now });
    expect(f.queue).not.toHaveBeenCalled();
    expect((await request()).audioStatus).toBe('missing');
  });
  it.each(['Open', 'Snatched'] as const)(
    'held/downloading %s never queues or searches',
    async (status) => {
      await save();
      const f = fixture([llBook({ audioStatus: status })]);
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.queue).not.toHaveBeenCalled();
      expect(f.search).not.toHaveBeenCalled();
      expect((await request()).audioStatus).toBe(status === 'Open' ? 'landed' : 'grabbed');
    },
  );
  it('shares run search coverage and never repeats a recent Wanted search', async () => {
    await save();
    const f = fixture([llBook({ audioStatus: 'Wanted' })]);
    await runListBookRequests({
      db: t.db,
      ...f,
      now,
      searchCoverage: new Map([[volume.volumeId, new Set(['audiobook'])]]),
    });
    expect(f.search).not.toHaveBeenCalled();
    expect((await request()).lastSearchedAt).toEqual(now);
  });
  it('a disappeared mirror-only match resolves and pushes a new LL id', async () => {
    const item = await library();
    await save();
    const f = fixture([]);
    await runListBookRequests({ db: t.db, ...f, now });
    await t.db.update(booksItems).set({ deletedAt: now }).where(eq(booksItems.id, item.id));
    await runListBookRequests({ db: t.db, ...f, now });
    expect(f.add).toHaveBeenCalledExactlyOnceWith(volume.volumeId);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect((await request()).audioStatus).toBe('wanted');
  });
  it('rejects a numeric-range box set even though the legacy volume guard is lenient', async () => {
    const wanted = { title: 'Harry Potter and the Philosopher’s Stone', author: 'J. K. Rowling' };
    expect(
      listBookIdentityMatches(wanted, { title: 'Harry Potter #1-3', author: wanted.author }),
    ).toBe(false);
  });
  it('keeps authoritative coauthors after item deletion and lands from their physical identity', async () => {
    const coauthored = { ...book, authors: ['Sarah J. Maas', 'Another Writer'] };
    const item = await addBookListItem({ db: t.db, userId, book: coauthored });
    await requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'audiobook' });
    await removeBookListItem({ db: t.db, userId, itemId: item.id });
    const held = await library({
      author: coauthored.authors.join(', '),
      attrs: { authors: coauthored.authors },
    });
    const f = fixture();
    await runListBookRequests({ db: t.db, ...f, now });
    expect((await request()).matchedBooksItemId).toBe(held.id);
    expect(f.gb.resolveVolume).not.toHaveBeenCalled();
  });
  it('a recent ebook search cannot cover newly queued audio', async () => {
    await save('ebook');
    const f = fixture();
    await runListBookRequests({ db: t.db, ...f, now });
    await requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'audiobook' });
    const coverage = new Map<string, Set<'ebook' | 'audiobook'>>();
    await runListBookRequests({ db: t.db, ...f, now, searchCoverage: coverage });
    expect(f.search).toHaveBeenCalledTimes(2);
    expect(f.search).toHaveBeenLastCalledWith(volume.volumeId, 'audiobook');
  });
  it('one failing request leaves the next one runnable', async () => {
    await save();
    await addBookListItem({ db: t.db, userId, book: { ...book, workKey: 'OL456W' } });
    await requestListBook({ db: t.db, userId, workKey: 'OL456W', format: 'ebook' });
    const f = fixture();
    f.gb.resolveVolume.mockRejectedValueOnce(new Error('network'));
    const report = await runListBookRequests({ db: t.db, ...f, now });
    expect(report.failed).toBe(1);
    expect(report.pushed).toBe(1);
    expect(f.search).toHaveBeenCalledTimes(1);
  });
  it('refuses a missing or ambiguous identity rather than treating no mismatch as proof', () => {
    expect(listBookIdentityMatches({ title: book.title, author: book.authors[0]! }, {})).toBe(
      false,
    );
  });
});

// Apply the actual migration to legacy-shaped tables and seeded rows, independent of the fully migrated fixture DB.
it('0117 leaves seeded Goodreads, pairing and collection rows byte-for-byte unchanged', async () => {
  const migration = await readFile(
    new URL('../../db/migrations/0117_native_book_lists.sql', import.meta.url),
    'utf8',
  );
  await t.db.transaction(async (tx) => {
    await tx.execute(
      sql.raw(`CREATE SCHEMA migration_fixture; SET LOCAL search_path TO migration_fixture;
      CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE book_requests(id uuid PRIMARY KEY, origin text NOT NULL,
        integration_id uuid, shelf_item_id uuid, pairing_books_item_id uuid, collection_id uuid, collection_member_ref text,
        title text, ebook_status text, audio_status text, comic_status text,
        CONSTRAINT book_requests_origin_enum CHECK(origin IN ('goodreads','pairing','collection')),
        CONSTRAINT book_requests_origin_keys CHECK(origin <> 'list'));
      INSERT INTO book_requests VALUES
        (gen_random_uuid(),'goodreads',gen_random_uuid(),gen_random_uuid(),NULL,NULL,NULL,'Goodreads','wanted','grabbed',NULL),
        (gen_random_uuid(),'pairing',NULL,NULL,gen_random_uuid(),NULL,NULL,'Pairing','landed','requested',NULL),
        (gen_random_uuid(),'collection',NULL,NULL,NULL,gen_random_uuid(),'member','Collection','requested','landed',NULL);`),
    );
    const before = await tx.execute(sql.raw('SELECT * FROM book_requests ORDER BY origin'));
    for (const statement of migration.split('--> statement-breakpoint'))
      await tx.execute(sql.raw(statement));
    const after = await tx.execute(sql.raw('SELECT * FROM book_requests ORDER BY origin'));
    expect(
      after.rows.map((row) => {
        const { list_user_id, list_work_key, list_format, list_isbn13, ...legacy } = row;
        expect([list_user_id, list_work_key, list_format, list_isbn13]).toEqual([
          null,
          null,
          null,
          null,
        ]);
        return legacy;
      }),
    ).toEqual(before.rows);
    await tx.execute(sql.raw('DROP SCHEMA migration_fixture CASCADE'));
  });
});

it('empty or failed LL snapshots permit library/resolve work but no writes or gone settling', async () => {
  const row = await save();
  const f = fixture();
  f.get.mockResolvedValue(new Map());
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await request()).llBookId).toBe(volume.volumeId);
  expect((await request()).audioStatus).toBe('requested');
  expect(f.add).not.toHaveBeenCalled();
  expect(f.queue).not.toHaveBeenCalled();
  expect(f.search).not.toHaveBeenCalled();
  await library();
  f.get.mockRejectedValue(new Error('offline'));
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await request()).audioStatus).toBe('landed');
  expect((await request()).id).toBe(row.id);
});

it('an unusable post-add snapshot stops queueing and backs off further addBook calls', async () => {
  await save();
  const f = fixture([]);
  f.get.mockResolvedValueOnce(new Map(f.snapshot)).mockResolvedValue(new Map());
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await request()).mintBackoffCount).toBe(1);
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.add).toHaveBeenCalledTimes(1);
  expect(f.queue).not.toHaveBeenCalled();
});

it('an addBook that never lists the book uses Mint Backoff', async () => {
  await save();
  const f = fixture([]);
  f.add.mockResolvedValue('ok');
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await request()).mintBackoffUntil).toEqual(new Date(now.getTime() + 86400000));
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.add).toHaveBeenCalledTimes(1);
});

it('an open GB breaker blocks addBook for an already-resolved request', async () => {
  const row = await save();
  const f = fixture([]);
  const { updateBookRequests } = await import('../src/book-request-events');
  const { tripGbQuotaBreaker } = await import('../src/gb-quota-breaker');
  await t.db.transaction((tx) =>
    updateBookRequests(
      tx,
      { writer: 'fixture', reason: 'list_want_resolved' },
      eq(bookRequests.id, row.id),
      { llBookId: volume.volumeId },
    ),
  );
  await tripGbQuotaBreaker({ db: t.db, kind: 'daily', now });
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.add).not.toHaveBeenCalled();
  expect((await request()).audioStatus).toBe('requested');
});

it('an omnibus ISBN falls through to a guarded English title lookup', async () => {
  const candidate = { ...book, title: 'Mistborn', authors: ['Brandon Sanderson'] };
  await addBookListItem({ db: t.db, userId, book: candidate });
  await requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'ebook' });
  const f = fixture([llBook({ title: 'Mistborn', author: 'Brandon Sanderson' })]);
  f.gb.resolveVolume
    .mockResolvedValueOnce({ ...volume, title: 'Mistborn Trilogy', authors: candidate.authors })
    .mockResolvedValue({ ...volume, title: 'Mistborn', authors: candidate.authors });
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.gb.resolveVolume.mock.calls.map(([query]) => query)).toEqual([
    { isbn: book.edition!.isbn13, title: 'Mistborn', author: 'Brandon Sanderson' },
    { title: 'Mistborn', author: 'Brandon Sanderson', language: 'en' },
  ]);
  expect(f.queue).toHaveBeenCalledExactlyOnceWith(volume.volumeId, 'ebook');
});

it('checks the budget again before English fallback without counting budget exhaustion as a miss', async () => {
  const prior = await save();
  const f = fixture();
  f.gb.resolveVolume.mockResolvedValue(null);
  const budget = {
    consumer: 'goodreads' as const,
    canSpend: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
    spend: vi.fn(async () => {}),
    used: () => 999,
  };
  await runListBookRequests({ db: t.db, ...f, now, budget });
  expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
  expect(await request()).toEqual(prior);
});

it('the real GB client uses ISBN and full comic confirmation and never falls through from a comic', async () => {
  await save();
  const f = fixture();
  const paths: string[] = [];
  const client = new GoogleBooksClient({
    baseUrl: 'http://fixture.invalid',
    apiKey: 'fixture',
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      paths.push(url.pathname + url.search);
      const hit = {
        id: volume.volumeId,
        volumeInfo: {
          title: book.title,
          authors: book.authors,
          language: 'en',
          categories: url.pathname.endsWith(volume.volumeId)
            ? ['Comics & Graphic Novels']
            : ['Fiction'],
        },
      };
      return new Response(
        JSON.stringify(url.pathname.endsWith(volume.volumeId) ? hit : { items: [hit] }),
        { status: 200 },
      );
    },
  });
  await runListBookRequests({ db: t.db, ...f, gb: client, now });
  expect(paths).toHaveLength(2);
  expect(decodeURIComponent(paths[0]!)).toContain('isbn:');
  expect(paths[1]).toContain('/volumes/' + volume.volumeId);
  expect((await request()).mintBackoffCount).toBe(1);
  expect(f.queue).not.toHaveBeenCalled();
});

it('paces each LL write and logs only counts or request id and a reason', async () => {
  await save();
  const f = fixture([]);
  const info = vi.fn();
  await runListBookRequests({ db: t.db, ...f, now, logger: { info } });
  expect(f.pacer.mock.calls.map(([index]) => index)).toEqual([0, 1, 2]);
  expect(info).toHaveBeenLastCalledWith('goodreads-sync: list hand-off complete', {
    examined: 1,
    landed: 0,
    resolved: 1,
    pushed: 1,
    failed: 0,
  });
  await runListBookRequests({ db: t.db, ...f, now, logger: { info } });
  expect(info).toHaveBeenCalledWith('goodreads-sync: list request held back', {
    requestId: (await request()).id,
    reason: 'search_already_claimed',
  });
  expect(JSON.stringify(info.mock.calls)).not.toContain(book.title);
  expect(JSON.stringify(info.mock.calls)).not.toContain(userId);
});

it('format, language and invalid-list-input refusals carry a typed domain code', async () => {
  await expect(
    requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'comic' as 'ebook' }),
  ).rejects.toMatchObject({ code: 'BOOK_LIST_REFUSED' });
  await addBookListItem({ db: t.db, userId, book: { ...book, languages: ['fre'] } });
  await expect(
    requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'ebook' }),
  ).rejects.toMatchObject({ code: 'BOOK_LIST_REFUSED' });
  await expect(createBookList({ db: t.db, userId, name: '' })).rejects.toMatchObject({
    code: 'BOOK_LIST_REFUSED',
  });
});

it('empty batched states return without resolving a database or reading the library', async () => {
  expect(await getListBookStates({ userId, works: [] })).toEqual({});
});

it('failure logs retain safe cause codes without provider messages, titles or user ids', async () => {
  await save();
  const f = fixture();
  const error = vi.fn();
  f.gb.resolveVolume.mockRejectedValue(
    Object.assign(new Error(book.title + userId), { status: 503 }),
  );
  await runListBookRequests({ db: t.db, ...f, now, logger: { error } });
  expect(error).toHaveBeenCalledWith(expect.any(String), {
    requestId: (await request()).id,
    reason: 'upstream_or_write_failure',
    failure: 'http_503',
  });
  expect(JSON.stringify(error.mock.calls)).not.toContain(book.title);
  expect(JSON.stringify(error.mock.calls)).not.toContain(userId);
});
