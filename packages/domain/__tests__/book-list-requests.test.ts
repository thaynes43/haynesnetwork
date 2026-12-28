import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import {
  bookLists,
  bookRequestEvents,
  bookRequests,
  llFormatReleases,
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
  getListRequestViews,
  listBookIdentityMatches,
  listLibraryMatch,
  requestListBook,
  runListBookRequests,
} from '../src/book-list-requests';
import { listRequestEvents, updateBookRequests } from '../src/book-request-events';
import { heldBookIdentities, pairingTitleKey } from '../src/format-pairing';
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
  comicChecked: true,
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
  await t.db.delete(llFormatReleases);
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
      confirmComic: true,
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
  it('rejects conflicting coauthor credits even if one author matches', () => {
    const want = {
      title: 'Fixture',
      author: 'Alice Writer, Bob Author',
      authors: ['Alice Writer', 'Bob Author'],
    };
    const found = { title: want.title, author: 'Alice Writer, Carol Author' };
    expect(
      listBookIdentityMatches(want, { ...found, authors: ['Alice Writer', 'Carol Author'] }),
    ).toBe(false);
    expect(listBookIdentityMatches(want, found)).toBe(false);
    expect(listBookIdentityMatches(want, { ...want, authors: [...want.authors].reverse() })).toBe(
      true,
    );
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
  f.get
    .mockResolvedValueOnce(new Map(f.snapshot))
    .mockResolvedValueOnce(new Map(f.snapshot))
    .mockResolvedValue(new Map());
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await request()).mintBackoffCount).toBe(1);
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.add).toHaveBeenCalledTimes(1);
  expect(f.queue).not.toHaveBeenCalled();
});

it.each(['before', 'after'])(
  'a rejected read %s add stops writes for later requests',
  async (when) => {
    await save();
    await save('ebook');
    const f = fixture([]);
    f.get.mockResolvedValueOnce(new Map(f.snapshot));
    if (when === 'after') f.get.mockResolvedValueOnce(new Map(f.snapshot));
    f.get.mockRejectedValueOnce(new Error('offline'));
    const report = await runListBookRequests({ db: t.db, ...f, now });
    expect(report).toMatchObject({ examined: 2, failed: 0 });
    expect(f.add).toHaveBeenCalledTimes(when === 'after' ? 1 : 0);
    expect(f.queue).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
    expect((await request()).mintBackoffCount).toBe(when === 'after' ? 1 : 0);
  },
);

it('does not repeat an unacknowledged add during backoff after a rejected read', async () => {
  await save();
  const f = fixture([]);
  f.add.mockResolvedValue('ok');
  f.get
    .mockResolvedValueOnce(new Map(f.snapshot))
    .mockResolvedValueOnce(new Map(f.snapshot))
    .mockRejectedValueOnce(new Error('offline'));
  await runListBookRequests({ db: t.db, ...f, now });
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.add).toHaveBeenCalledTimes(1);
  expect((await request()).mintBackoffUntil).toEqual(new Date(now.getTime() + 86400000));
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
    {
      isbn: book.edition!.isbn13,
      title: 'Mistborn',
      author: 'Brandon Sanderson',
      confirmComic: true,
    },
    { title: 'Mistborn', author: 'Brandon Sanderson', language: 'en', confirmComic: true },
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

async function mutateRequest(
  set: Parameters<typeof import('../src/book-request-events').updateBookRequests>[3],
) {
  const row = await request();
  const { updateBookRequests } = await import('../src/book-request-events');
  await t.db.transaction((tx) =>
    updateBookRequests(
      tx,
      { writer: 'fixture', reason: 'll_reconciled' },
      eq(bookRequests.id, row.id),
      set,
    ),
  );
}

it.each([
  ['Saga (Book 2)', 'Fixture Author', 'Saga', 'Fixture Author', undefined],
  ['Saga', 'Fixture Author', 'Saga (Saga #2)', 'Fixture Author', undefined],
  ['Saga: Book Two of Chronicles', 'Fixture Author', 'Saga', 'Fixture Author', undefined],
  ['Saga 2 - Journey', 'Fixture Author', 'Saga 1 - Journey', 'Fixture Author', undefined],
  ['Dune', 'Frank Herbert', 'Dune Messiah', 'Frank Herbert', undefined],
  [book.title, 'Sarah J. Maas', book.title, 'Susan Maas', undefined],
  ['Mistborn', 'Brandon Sanderson', 'Mistborn', 'Brandon Sanderson', 'The Well of Ascension'],
  [
    'Mistborn (Mistborn, Book 1)',
    'Brandon Sanderson',
    'Mistborn',
    'Brandon Sanderson',
    'Book 2 of Mistborn',
  ],
])(
  'strict list identity refuses %s / %s vs %s / %s',
  (title, author, foundTitle, foundAuthor, subtitle) => {
    expect(
      listBookIdentityMatches(
        { title, author },
        { title: foundTitle, author: foundAuthor, subtitle },
      ),
    ).toBe(false);
  },
);

it.each([
  ['The Hobbit', 'J.R.R. Tolkien', 'The Hobbit', 'J. R. R. Tolkien', 'A Novel'],
  ['The Hobbit', 'J. R. R. Tolkien', 'The Hobbit', 'J.R.R. Tolkien', undefined],
  ['Four: The Traitor', 'Veronica Roth', 'Four. The Traitor', 'Veronica Roth', undefined],
  [
    'The Way of Kings',
    'Brandon Sanderson',
    'The Way of Kings',
    'Brandon Sanderson',
    'Book One of the Stormlight Archive',
  ],
])(
  'keeps normal LL title and author spellings for %s',
  (title, author, foundTitle, foundAuthor, subtitle) => {
    expect(
      listBookIdentityMatches(
        { title, author },
        { title: foundTitle, author: foundAuthor, subtitle },
      ),
    ).toBe(true);
  },
);

describe('a Kavita series that holds several books', () => {
  const author = book.authors[0]!;
  const series = (...titles: string[]) =>
    library({
      source: 'kavita',
      mediaKind: 'book',
      title: 'A Court of Thorns and Roses',
      attrs: { heldBooks: titles.map((title) => ({ title, author, isbn: null })) },
    });
  it('answers for each book by its own title, in its own format', async () => {
    const item = await series(
      'A Court of Thorns and Roses',
      'A Court of Mist and Fury (A Court of Thorns and Roses, #2)',
    );
    expect(listLibraryMatch(book, 'ebook', [item])?.id).toBe(item.id);
    expect(listLibraryMatch(book, 'audiobook', [item])).toBeNull();
    expect(
      listLibraryMatch({ ...book, title: 'A Court of Wings and Ruin' }, 'ebook', [item]),
    ).toBeNull();
    expect(listLibraryMatch({ ...book, authors: ['Another Writer'] }, 'ebook', [item])).toBeNull();
  });
  it('never lets a later volume named after the series stand for the first book', async () => {
    const first = { ...book, title: 'A Court of Thorns and Roses' };
    const later = await series(
      'A Court of Thorns and Roses (A Court of Thorns and Roses #2)',
      'A Court of Mist and Fury',
    );
    expect(listLibraryMatch(first, 'ebook', [later])).toBeNull();
    const both = await series('A Court of Thorns and Roses (A Court of Thorns and Roses #1)', 'X');
    expect(listLibraryMatch(first, 'ebook', [both])?.id).toBe(both.id);
  });
  it.each(['The Grisha Trilogy', 'The Grisha Collection', 'Grisha Box Set'])(
    'finds a book in a series called %s, but never the set itself',
    async (title) => {
      const heldBooks = ['Shadow and Bone', 'Siege and Storm', title].map((held) => ({
        title: held,
        author: 'Leigh Bardugo',
        isbn: null,
      }));
      const item = await library({
        source: 'kavita',
        mediaKind: 'book',
        title,
        attrs: { heldBooks },
      });
      const wanted = (name: string) => ({ ...book, title: name, authors: ['Leigh Bardugo'] });
      expect(listLibraryMatch(wanted('Shadow and Bone'), 'ebook', [item])?.id).toBe(item.id);
      expect(listLibraryMatch(wanted('Ruin and Rising'), 'ebook', [item])).toBeNull();
      expect(listLibraryMatch(wanted(title), 'ebook', [item])).toBeNull();
    },
  );
  it.each([
    ['村上春樹', ['ノルウェイの森', '海辺のカフカ'], '騎士団長殺し'],
    ['Fahrenheit', ['Fahrenheit: A Novel', 'Another Book'], '騎士団長殺し'],
  ])('a title in %s with no comparable words matches nothing', async (title, titles, wanted) => {
    const item = await library({
      source: 'kavita',
      mediaKind: 'book',
      title,
      attrs: { heldBooks: titles.map((held) => ({ title: held, author, isbn: null })) },
    });
    expect(listLibraryMatch({ ...book, title: wanted }, 'ebook', [item])).toBeNull();
    expect(heldBookIdentities(item).every((held) => pairingTitleKey(held.title))).toBe(true);
  });
  it('lands an ebook request without a lookup or a push', async () => {
    const item = await series('A Court of Thorns and Roses', book.title);
    await save('ebook');
    const f = fixture();
    await runListBookRequests({ db: t.db, ...f, now });
    expect(await request()).toMatchObject({ matchedBooksItemId: item.id, ebookStatus: 'landed' });
    expect(f.gb.resolveVolume).not.toHaveBeenCalled();
    expect(f.queue).not.toHaveBeenCalled();
    expect(await getListRequestViews({ db: t.db, userId })).toMatchObject([
      { format: 'ebook', state: { label: 'In your library', libraryItemId: item.id } },
    ]);
  });
});

describe('getListRequestViews', () => {
  it.each([
    ['requested', 'Looking for it'],
    ['wanted', 'Looking for it'],
    ['grabbed', 'Downloading'],
    ['landed', 'Arriving'],
    ['missing', 'Not found yet'],
  ] as const)('reads %s as "%s" from the asked format only', async (audioStatus, label) => {
    const row = await save();
    await t.db.transaction((tx) =>
      updateBookRequests(
        tx,
        { writer: 'fixture', reason: 'll_reconciled' },
        eq(bookRequests.id, row.id),
        { audioStatus },
      ),
    );
    const view = { workKey: book.workKey, format: 'audiobook', authors: book.authors };
    expect(await getListRequestViews({ db: t.db, userId })).toMatchObject([
      { ...view, id: row.id, title: book.title, state: { label, libraryItemId: null } },
    ]);
    expect(await getListRequestViews({ db: t.db, userId: otherId })).toEqual([]);
  });
  it('a missed lookup reads "Not found yet", and the newest request comes first', async () => {
    const row = await save();
    await requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'ebook' });
    await t.db.transaction((tx) =>
      updateBookRequests(
        tx,
        { writer: 'fixture', reason: 'list_lookup_missed' },
        eq(bookRequests.id, row.id),
        { mintBackoffCount: 1 },
      ),
    );
    expect(await getListRequestViews({ db: t.db, userId })).toMatchObject([
      { format: 'ebook', state: { label: 'Looking for it' } },
      { format: 'audiobook', state: { label: 'Not found yet' } },
    ]);
  });
});

it('a boxed-set mirror cannot satisfy its single ebook even when its one exposed chapter has that title', async () => {
  const item = await library({
    source: 'kavita',
    mediaKind: 'book',
    title: book.title + ' Boxed Set',
    attrs: { heldBooks: [{ title: book.title, author: book.authors[0], isbn: null }] },
  });
  expect(listLibraryMatch(book, 'ebook', [item])).toBeNull();
});

it.each(['de', 'German'])(
  'a stated %s audiobook cannot satisfy an English request',
  async (language) => {
    const item = await library({ attrs: { language } });
    expect(listLibraryMatch(book, 'audiobook', [item])).toBeNull();
  },
);

it('a mirror with no stated language remains eligible', async () => {
  const item = await library({ attrs: {} });
  expect(listLibraryMatch(book, 'audiobook', [item])?.id).toBe(item.id);
});

it('a comic box-set ISBN still falls through to the requested prose work', async () => {
  await save();
  const f = fixture();
  f.gb.resolveVolume
    .mockResolvedValueOnce({ ...volume, title: book.title + ' Box Set', isComic: true })
    .mockResolvedValue(volume);
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
  expect(f.queue).toHaveBeenCalledTimes(1);
});

it('a request never accepts an unconfirmed non-comic claim', async () => {
  await save();
  const f = fixture();
  f.gb.resolveVolume.mockResolvedValue({ ...volume, comicChecked: false });
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await request()).llBookId).toBeNull();
  expect(f.queue).not.toHaveBeenCalled();
});

function englishComicClient(paths: string[], malformed?: string) {
  return new GoogleBooksClient({
    baseUrl: 'http://fixture.invalid',
    apiKey: 'fixture',
    retries: 0,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      paths.push(url.pathname + url.search);
      const isFull = /\/volumes\/[^/]+$/.test(url.pathname);
      if (isFull && malformed !== undefined) return new Response(malformed);
      const english =
        url.searchParams.get('langRestrict') === 'en' || url.pathname.endsWith('/english');
      const id = english ? 'english' : 'foreign';
      const hit = {
        id,
        volumeInfo: {
          title: book.title,
          authors: book.authors,
          language: english ? 'en' : 'fr',
          categories: isFull && english ? ['Comics & Graphic Novels'] : ['Fiction'],
        },
      };
      return new Response(JSON.stringify(isFull ? hit : { items: [hit] }), { status: 200 });
    },
  });
}

it.each(['{', '{}', '{"id":"foreign"}', '{"id":"wrong","volumeInfo":{"title":"Other"}}'])(
  'backs off invalid comic confirmation %s without a second lookup',
  async (body) => {
    await save();
    const f = fixture([]);
    const paths: string[] = [];
    const gb = englishComicClient(paths, body);
    const info = vi.fn();
    await runListBookRequests({ db: t.db, ...f, now, gb, logger: { info } });
    await runListBookRequests({ db: t.db, ...f, now, gb });
    expect(paths).toHaveLength(2);
    expect(info).toHaveBeenCalledWith('goodreads-sync: list request held back', {
      requestId: (await request()).id,
      reason: 'comic_check_unavailable',
    });
    expect(await request()).toMatchObject({
      mintBackoffCount: 1,
      mintBackoffUntil: new Date(now.getTime() + 86400000),
      llBookId: null,
    });
    expect(f.add).not.toHaveBeenCalled();
  },
);

it('stamps a malformed comic confirmation in the shared English pass once per quota-day', async () => {
  await save();
  await mutateRequest({ llBookId: 'foreign' });
  const paths: string[] = [];
  const { runEnglishEditionPass } = await import('../src/english-edition');
  const input = {
    db: t.db,
    now,
    snapshot: new Map([['foreign', llBook({ bookId: 'foreign', language: 'fr' })]]),
    resolver: { gb: englishComicClient(paths, '{'), consumer: 'goodreads' as const },
  };
  expect(await runEnglishEditionPass(input)).toMatchObject({ failed: 1, switched: 0 });
  expect(await runEnglishEditionPass(input)).toMatchObject({ looked: 0 });
  expect(await request()).toMatchObject({ englishEditionTriedAt: now, llBookId: 'foreign' });
  expect(paths).toHaveLength(2);
});

it('the English fallback performs a completed comic check and refuses truncated comic categories', async () => {
  await save();
  const f = fixture();
  const paths: string[] = [];
  await runListBookRequests({ db: t.db, ...f, gb: englishComicClient(paths), now });
  expect(paths.some((path) => path.includes('langRestrict=en'))).toBe(true);
  expect(paths.some((path) => path.includes('/volumes/english'))).toBe(true);
  expect((await request()).llBookId).toBeNull();
  expect(f.queue).not.toHaveBeenCalled();
});

it('the shared English-edition pass verifies native editions for comics before switching', async () => {
  await save();
  await mutateRequest({ llBookId: 'foreign' });
  const paths: string[] = [];
  const { runEnglishEditionPass } = await import('../src/english-edition');
  const report = await runEnglishEditionPass({
    db: t.db,
    now,
    snapshot: new Map([['foreign', llBook({ bookId: 'foreign', language: 'fr' })]]),
    resolver: { gb: englishComicClient(paths), consumer: 'goodreads' },
  });
  expect(report.switched).toBe(0);
  expect((await request()).llBookId).toBe('foreign');
  expect(paths.some((path) => path.includes('/volumes/english'))).toBe(true);
});

it('parked list rows cannot reach addBook', async () => {
  await save();
  await mutateRequest({ llBookId: volume.volumeId, unroutableReason: 'wrong_volume' });
  const f = fixture([]);
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.add).not.toHaveBeenCalled();
  expect(f.queue).not.toHaveBeenCalled();
  expect(f.search).not.toHaveBeenCalled();
});

it('queues both requested formats before a single book search and records both formats covered', async () => {
  await save();
  await requestListBook({ db: t.db, userId, workKey: book.workKey, format: 'ebook' });
  const f = fixture();
  const coverage = new Map<string, Set<'ebook' | 'audiobook'>>();
  await runListBookRequests({ db: t.db, ...f, now, searchCoverage: coverage });
  expect(f.queue).toHaveBeenCalledTimes(2);
  expect(f.search).toHaveBeenCalledTimes(1);
  expect(Math.max(...f.queue.mock.invocationCallOrder)).toBeLessThan(
    f.search.mock.invocationCallOrder[0]!,
  );
  expect([...(coverage.get(volume.volumeId) ?? [])].sort()).toEqual(['audiobook', 'ebook']);
});

it('records every already-Wanted format covered by the search, including another request origin', async () => {
  await save();
  const f = fixture([llBook({ ebookStatus: 'Wanted' })]);
  const coverage = new Map<string, Set<'ebook' | 'audiobook'>>();
  await runListBookRequests({ db: t.db, ...f, now, searchCoverage: coverage });
  expect(f.queue).toHaveBeenCalledExactlyOnceWith(volume.volumeId, 'audiobook');
  expect([...(coverage.get(volume.volumeId) ?? [])].sort()).toEqual(['audiobook', 'ebook']);
});

it('Mint Backoff does not block reconciliation when LL already has the book', async () => {
  await save();
  await mutateRequest({
    llBookId: volume.volumeId,
    mintBackoffCount: 1,
    mintBackoffUntil: new Date(now.getTime() + 86400000),
  });
  const f = fixture([llBook({ audioStatus: 'Open' })]);
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await request()).audioStatus).toBe('landed');
  expect((await request()).mintBackoffCount).toBe(0);
  expect(f.gb.resolveVolume).not.toHaveBeenCalled();
  expect(f.add).not.toHaveBeenCalled();
});

it('a book seated by another job before addBook is reread and never reset', async () => {
  await save();
  const f = fixture([]);
  const initial = new Map(f.snapshot);
  f.get.mockResolvedValueOnce(initial).mockImplementationOnce(async () => {
    f.snapshot.set(volume.volumeId, llBook({ audioStatus: 'Open' }));
    return new Map(f.snapshot);
  });
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.add).not.toHaveBeenCalled();
  expect(f.queue).not.toHaveBeenCalled();
  expect((await request()).audioStatus).toBe('landed');
});

it('relinquishes only its queued format atomically when its LL pointer names another work', async () => {
  await save();
  const f = fixture();
  await runListBookRequests({ db: t.db, ...f, now });
  f.snapshot.set(volume.volumeId, llBook({ title: 'Dune Messiah', audioStatus: 'Wanted' }));
  await runListBookRequests({ db: t.db, ...f, now });
  const releases = await t.db.select().from(llFormatReleases);
  expect(releases).toHaveLength(1);
  expect(releases[0]).toMatchObject({
    llBookId: volume.volumeId,
    format: 'audiobook',
    requestId: (await request()).id,
  });
  expect((await request()).llBookId).toBeNull();
});

it('a library-satisfied list request releases its queued format and is no longer a live LL owner', async () => {
  await save();
  const f = fixture();
  await runListBookRequests({ db: t.db, ...f, now });
  await library();
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await liveLlFormatOwners(t.db)).has(volume.volumeId)).toBe(false);
  expect((await t.db.select().from(llFormatReleases)).map((r) => r.format)).toEqual(['audiobook']);
});

it('a lost LL book gets one scoped re-request, with no second search and no endless add loop', async () => {
  await save();
  const f = fixture();
  await runListBookRequests({ db: t.db, ...f, now });
  f.snapshot.delete(volume.volumeId);
  const later = new Date(now.getTime() + 2 * 86400000);
  await runListBookRequests({ db: t.db, ...f, now: later });
  expect(f.add).toHaveBeenCalledTimes(1);
  expect(f.search).toHaveBeenCalledTimes(1);
  expect((await request()).llRerequestedAt).toEqual(later);
  expect((await request()).audioStatus).toBe('wanted');
  f.snapshot.delete(volume.volumeId);
  await runListBookRequests({ db: t.db, ...f, now: new Date(later.getTime() + 2 * 86400000) });
  expect(f.add).toHaveBeenCalledTimes(1);
  expect((await request()).audioStatus).toBe('missing');
});

it('recovers once when both the mirror and previously queued LL book disappear', async () => {
  await save();
  const f = fixture();
  await runListBookRequests({ db: t.db, ...f, now });
  const held = await library();
  await runListBookRequests({ db: t.db, ...f, now });
  await t.db.update(booksItems).set({ deletedAt: now }).where(eq(booksItems.id, held.id));
  f.snapshot.delete(volume.volumeId);
  await runListBookRequests({ db: t.db, ...f, now: new Date(now.getTime() + 2 * 86400000) });
  expect((await request()).matchedBooksItemId).toBeNull();
  expect((await request()).audioStatus).toBe('wanted');
  expect((await request()).llRerequestedAt).not.toBeNull();
  expect(f.add).toHaveBeenCalledTimes(1);
  expect(f.search).toHaveBeenCalledTimes(1);
});

it('activity does not reveal private request ids through LL links', async () => {
  await save();
  await mutateRequest({ llBookId: volume.volumeId });
  const { resolveActivityHrefs } = await import('../src/activity/aggregate');
  const items: import('../src/activity/contract').ActivityItem[] = [
    {
      id: 'books:ll:' + volume.volumeId + ':audiobook',
      kind: 'audiobook',
      section: 'books',
      wall: 'audiobooks',
      title: book.title,
      year: null,
      sourceApp: 'lazylibrarian',
      stage: 'searching',
      progress: null,
      failureReason: null,
      failureKind: null,
      updatedAt: now.toISOString(),
      posterUrl: null,
      href: null,
      downstreamUrl: null,
      actions: [],
    },
  ];
  await resolveActivityHrefs(t.db, items);
  expect(items[0]!.href).toBeNull();
});

it('a newer native request cannot hide a working legacy Force Search identity', async () => {
  const item = await library();
  const { insertBookRequest } = await import('../src/book-request-events');
  await t.db.transaction((tx) =>
    insertBookRequest(
      tx,
      { writer: 'fixture', reason: 'pairing_want_minted' },
      {
        origin: 'pairing',
        pairingBooksItemId: item.id,
        matchedBooksItemId: item.id,
        title: book.title,
        author: book.authors[0],
        llBookId: 'legacy-id',
        ebookStatus: 'landed',
        audioStatus: 'landed',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    ),
  );
  await save();
  await mutateRequest({ matchedBooksItemId: item.id });
  const f = fixture([llBook({ bookId: 'legacy-id' })]);
  const { runBookItemForceSearch } = await import('../src/book-force-search');
  expect(
    await runBookItemForceSearch({
      db: t.db,
      booksItemId: item.id,
      requesterId: userId,
      requesterIsAdmin: true,
      ll: f.ll,
      now,
    }),
  ).toMatchObject({ searched: true });
  expect(f.search).toHaveBeenCalledExactlyOnceWith('legacy-id', 'audiobook');
});

it('wrong LL identities escalate Mint Backoff even when GB resolves the same id each time', async () => {
  await save();
  const f = fixture([llBook({ title: 'Dune Messiah' })]);
  let at = now;
  for (const days of [1, 3, 7, 30]) {
    await runListBookRequests({ db: t.db, ...f, now: at });
    const row = await request();
    expect(row.mintBackoffUntil!.getTime() - at.getTime()).toBe(days * 86400000);
    at = row.mintBackoffUntil!;
  }
  expect(f.queue).not.toHaveBeenCalled();
});

it('a tombstoned library match no longer removes a native request from live LL ownership', async () => {
  await save();
  const f = fixture();
  await runListBookRequests({ db: t.db, ...f, now });
  const held = await library();
  await runListBookRequests({ db: t.db, ...f, now });
  expect((await liveLlFormatOwners(t.db)).has(volume.volumeId)).toBe(false);
  await t.db.update(booksItems).set({ deletedAt: now }).where(eq(booksItems.id, held.id));
  expect([...(await liveLlFormatOwners(t.db)).get(volume.volumeId)!]).toEqual(['audiobook']);
});

it('a format already downloading at the final read does not search another Wanted format', async () => {
  await save();
  const f = fixture([llBook({ ebookStatus: 'Wanted' })]);
  f.queue.mockImplementation(async (id) => {
    f.snapshot.set(id, llBook({ ebookStatus: 'Wanted', audioStatus: 'Snatched' }));
    return 'ok';
  });
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.search).not.toHaveBeenCalled();
  expect((await request()).audioStatus).toBe('grabbed');
});
