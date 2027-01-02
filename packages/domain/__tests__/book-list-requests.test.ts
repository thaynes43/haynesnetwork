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
  fillListRequestTwins,
  getListBookStates,
  getListRequests,
  getListRequestViews,
  listAddRetryAt,
  listBookIdentityMatches,
  listLibraryMatch,
  requestListBook,
  runListBookRequests,
} from '../src/book-list-requests';
import { listRequestEvents, updateBookRequests } from '../src/book-request-events';
import { heldBookIdentities, mintBackoffKey, pairingTitleKey } from '../src/format-pairing';
import { llAcquiredFormats } from '../src/ll-release-record';
import { liveLlFormatOwners } from '../src/ll-release';
import { getBookRequestDetail } from '../src/book-requests';
import { buildLazyLibrarianBundle } from '../src/lazylibrarian-clients';
import { capturedWork, replayFetch } from '../../goodreads/__tests__/fixtures/google-books-replay';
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
type Format = 'ebook' | 'audiobook';
let focus: Format = 'audiobook';
/**
 * Request the book (ADR-128: both formats) with its OTHER format already in the library, so the pass has one format
 * of real work to do and `request()` is that format's row. Tests of both formats at once build their own fixture.
 */
async function save(format: Format = 'audiobook') {
  focus = format;
  await library(
    format === 'audiobook'
      ? {
          source: 'kavita',
          mediaKind: 'book',
          attrs: { heldBooks: [{ title: book.title, author: book.authors[0], isbn: null }] },
        }
      : {},
  );
  await addBookListItem({ db: t.db, userId, book });
  return (await requestListBook({ db: t.db, userId, workKey: book.workKey }))[format];
}
async function request(format: Format = focus) {
  return (await getListRequests({ db: t.db, userId })).find((r) => r.listFormat === format)!;
}
/** A one-format request as it was made before ADR-128, through the single writer. */
async function legacyRequest(
  format: Format,
  owner = userId,
  work: BookListCandidate = book,
  set: Partial<typeof bookRequests.$inferInsert> = {},
) {
  const { insertBookRequest } = await import('../src/book-request-events');
  return (await t.db.transaction((tx) =>
    insertBookRequest(
      tx,
      {
        writer: 'requestListBook',
        reason: 'list_want_minted',
        detail: { authors: work.authors, coverId: work.coverId },
        actor: 'user',
        actorUserId: owner,
      },
      {
        origin: 'list',
        listUserId: owner,
        listWorkKey: work.workKey,
        listFormat: format,
        listIsbn13: work.edition?.isbn13 ?? null,
        title: work.title,
        author: work.authors.join(', '),
        ebookStatus: format === 'ebook' ? 'requested' : 'landed',
        audioStatus: format === 'audiobook' ? 'requested' : 'landed',
        ...set,
      },
    ),
  ))!;
}
const otherOf = (format: Format): Format => (format === 'ebook' ? 'audiobook' : 'ebook');
const statusKey = (format: Format) => (format === 'ebook' ? 'ebookStatus' : 'audioStatus');
/** The mirror holding this one format of the book: an Audiobookshelf audiobook, or a Kavita series that holds it. */
async function holdInLibrary(format: Format) {
  return library(
    format === 'audiobook'
      ? {}
      : {
          source: 'kavita',
          mediaKind: 'book',
          attrs: { heldBooks: [{ title: book.title, author: book.authors[0], isbn: null }] },
        },
  );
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
  focus = 'audiobook';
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
      () => requestListBook({ db: t.db, userId: otherId, workKey: book.workKey }),
    ])
      await expect(action()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await getBookLists({ db: t.db, userId: otherId })).toEqual([]);
  });
  it('one press makes both rows; two concurrent presses and a retry still leave two, each minted once', async () => {
    await addBookListItem({ db: t.db, userId, book });
    const input = { db: t.db, userId, workKey: book.workKey };
    const [a, b] = await Promise.all([requestListBook(input), requestListBook(input)]);
    expect(b).toEqual(a);
    expect(await requestListBook(input)).toEqual(a);
    const rows = await getListRequests({ db: t.db, userId });
    expect(rows.map((r) => r.listFormat).sort()).toEqual(['audiobook', 'ebook']);
    expect(rows.map((r) => r.id).sort()).toEqual([a.ebook.id, a.audiobook.id].sort());
    const events = await t.db.select().from(bookRequestEvents);
    expect(events).toHaveLength(2);
    for (const format of ['ebook', 'audiobook'])
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: 'mint',
          reason: 'list_want_minted',
          actor: 'user',
          actorUserId: userId,
          after: expect.objectContaining({ list_format: format, list_work_key: book.workKey }),
        }),
      );
    // Each row asks for its own format only; the other column holds the sentinel no reader shows (D-04).
    expect(a.ebook).toMatchObject({ ebookStatus: 'requested', audioStatus: 'landed' });
    expect(a.audiobook).toMatchObject({ ebookStatus: 'landed', audioStatus: 'requested' });
  });
  it.each(['ebook', 'audiobook'] as const)(
    'a press on an older %s-only request adds only the missing format and leaves the old row alone',
    async (format) => {
      const other = otherOf(format);
      const old = await legacyRequest(format);
      await addBookListItem({ db: t.db, userId, book });
      const press = () => requestListBook({ db: t.db, userId, workKey: book.workKey });
      const rows = await press();
      expect(rows[format]).toEqual(old);
      expect(await request(format)).toEqual(old);
      expect(rows[other]).toMatchObject({
        listFormat: other,
        [statusKey(other)]: 'requested',
        [statusKey(format)]: 'landed',
      });
      const looking = { label: 'Looking for it', libraryItemId: null };
      expect((await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey]).toEqual({
        [format]: { ...looking, requestId: old.id },
        [other]: { ...looking, requestId: rows[other].id },
      });
      expect((await getListRequestViews({ db: t.db, userId }))[0]!.formats).toMatchObject({
        [format]: { requestId: old.id, state: looking },
        [other]: { requestId: rows[other].id, state: looking },
      });
      // A second press adds nothing: the same two rows, and one mint each.
      expect(await press()).toEqual(rows);
      expect(await getListRequests({ db: t.db, userId })).toHaveLength(2);
      expect(await t.db.select().from(bookRequestEvents)).toHaveLength(2);
    },
  );
  it('requires membership and refuses known non-English works without a request', async () => {
    await expect(
      requestListBook({ db: t.db, userId, workKey: book.workKey }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await addBookListItem({ db: t.db, userId, book: { ...book, languages: ['fre'] } });
    await expect(requestListBook({ db: t.db, userId, workKey: book.workKey })).rejects.toThrow(
      'Only English',
    );
    expect(await getListRequests({ db: t.db, userId })).toEqual([]);
  });
  it('removing the item and list keeps both format requests and permits idempotent retry', async () => {
    const item = await addBookListItem({ db: t.db, userId, book });
    const rows = await requestListBook({ db: t.db, userId, workKey: book.workKey });
    await removeBookListItem({ db: t.db, userId, itemId: item.id });
    await deleteBookList({ db: t.db, userId, listId: item.listId });
    expect(await requestListBook({ db: t.db, userId, workKey: book.workKey })).toEqual(rows);
    expect((await getListRequests({ db: t.db, userId })).map((r) => r.id).sort()).toEqual(
      [rows.ebook.id, rows.audiobook.id].sort(),
    );
  });
  it('requests and states are private and the unasked sentinel is never held', async () => {
    await addBookListItem({ db: t.db, userId, book });
    const rows = await requestListBook({ db: t.db, userId, workKey: book.workKey });
    expect(await getListRequests({ db: t.db, userId: otherId })).toEqual([]);
    expect(
      (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey],
    ).toMatchObject({
      ebook: { label: 'Looking for it', requestId: rows.ebook.id },
      audiobook: { label: 'Looking for it', requestId: rows.audiobook.id },
    });
    expect(
      (await getListBookStates({ db: t.db, userId: otherId, works: [book] }))[book.workKey],
    ).toMatchObject({ ebook: { label: null }, audiobook: { label: null } });
    for (const row of [rows.ebook, rows.audiobook])
      expect(await getBookRequestDetail({ db: t.db, requestId: row.id })).toBeNull();
  });
  it('each row owns only its own format in LazyLibrarian, and history keeps it', async () => {
    await addBookListItem({ db: t.db, userId, book });
    const rows = await requestListBook({ db: t.db, userId, workKey: book.workKey });
    expect(llAcquiredFormats(rows.ebook)).toEqual(['ebook']);
    expect(llAcquiredFormats(rows.audiobook)).toEqual(['audiobook']);
    await t.db.transaction(async (tx) => {
      await updateBookRequests(
        tx,
        { writer: 'fixture', reason: 'll_pushed' },
        eq(bookRequests.origin, 'list'),
        { llBookId: volume.volumeId },
      );
    });
    expect([...(await liveLlFormatOwners(t.db)).get(volume.volumeId)!].sort()).toEqual([
      'audiobook',
      'ebook',
    ]);
    expect(
      (await listRequestEvents({ db: t.db, requestId: rows.audiobook.id, limit: 10 })).want,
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
      // OP1648: a lookup miss is not a failed add.
      expect((await request()).listAddFailures).toBe(0);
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
    'with the other format in the library, queues only %s; a retry searches once and mints nothing more',
    async (format) => {
      await save(format);
      const f = fixture([]);
      await runListBookRequests({ db: t.db, ...f, now });
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(f.queue).toHaveBeenCalledExactlyOnceWith(volume.volumeId, format);
      expect(f.search).toHaveBeenCalledTimes(1);
      expect(await getListRequests({ db: t.db, userId })).toHaveLength(2);
      expect(await request(format === 'ebook' ? 'audiobook' : 'ebook')).toMatchObject({
        llBookId: null,
        [format === 'ebook' ? 'audioStatus' : 'ebookStatus']: 'landed',
      });
      // The held format reads the mirror; the one looked for reads its request.
      const [item] = await t.db.select().from(booksItems);
      const held = otherOf(format);
      const states = (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey]!;
      expect(states[held]).toMatchObject({ label: 'In your library', libraryItemId: item!.id });
      expect(states[format]).toMatchObject({ label: 'Looking for it', libraryItemId: null });
      expect((await getListRequestViews({ db: t.db, userId }))[0]!.formats).toMatchObject({
        [held]: { state: { label: 'In your library', libraryItemId: item!.id } },
        [format]: { state: { label: 'Looking for it' } },
      });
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
    expect(await getListRequests({ db: t.db, userId })).toHaveLength(2);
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
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    await removeBookListItem({ db: t.db, userId, itemId: item.id });
    const held = await library({
      author: coauthored.authors.join(', '),
      attrs: { authors: coauthored.authors },
    });
    const f = fixture();
    await runListBookRequests({ db: t.db, ...f, now });
    // The audiobook lands from the library with no lookup. The ebook is looked for, and the fixture's one-author
    // volume is refused against the full credits.
    expect(await request('audiobook')).toMatchObject({
      matchedBooksItemId: held.id,
      llBookId: null,
    });
    expect(f.queue).not.toHaveBeenCalled();
  });
  it('a recent ebook search cannot cover newly queued audio', async () => {
    await save('ebook');
    const f = fixture();
    await runListBookRequests({ db: t.db, ...f, now });
    // The audiobook leaves the library, so its row reopens and is queued after the ebook's search.
    await t.db
      .update(booksItems)
      .set({ deletedAt: now })
      .where(eq(booksItems.mediaKind, 'audiobook'));
    const coverage = new Map<string, Set<'ebook' | 'audiobook'>>();
    await runListBookRequests({ db: t.db, ...f, now, searchCoverage: coverage });
    expect(f.search).toHaveBeenCalledTimes(2);
    expect(f.search).toHaveBeenLastCalledWith(volume.volumeId, 'audiobook');
  });
  it('one failing request leaves the next one runnable', async () => {
    await save();
    await addBookListItem({ db: t.db, userId, book: { ...book, workKey: 'OL456W' } });
    await requestListBook({ db: t.db, userId, workKey: 'OL456W' });
    const f = fixture();
    f.gb.resolveVolume.mockRejectedValueOnce(new Error('network'));
    const report = await runListBookRequests({ db: t.db, ...f, now });
    // The second work has the same title, so its ebook is the library copy too: only its audiobook is pushed.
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

it('an unusable post-add snapshot stops queueing and counts a failed add (OP1648)', async () => {
  await save();
  const f = fixture([]);
  f.get
    .mockResolvedValueOnce(new Map(f.snapshot))
    .mockResolvedValueOnce(new Map(f.snapshot))
    .mockResolvedValue(new Map());
  await runListBookRequests({ db: t.db, ...f, now });
  // OP1648 (D-11): a failed add keeps the lookup count and waits for the next run.
  expect(await request()).toMatchObject({
    mintBackoffCount: 0,
    listAddFailures: 1,
    mintBackoffUntil: now,
  });
  await runListBookRequests({ db: t.db, ...f, now: new Date(now.getTime() + 3_600_000) });
  // Every later read is unusable, so the next run adds nothing either.
  expect(f.add).toHaveBeenCalledTimes(1);
  expect(f.queue).not.toHaveBeenCalled();
});

it.each(['before', 'after'])(
  'a rejected read %s add stops writes for later requests',
  async (when) => {
    await addBookListItem({ db: t.db, userId, book });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    const f = fixture([]);
    f.get.mockResolvedValueOnce(new Map(f.snapshot));
    if (when === 'after') f.get.mockResolvedValueOnce(new Map(f.snapshot));
    f.get.mockRejectedValueOnce(new Error('offline'));
    const report = await runListBookRequests({ db: t.db, ...f, now });
    expect(report).toMatchObject({ examined: 2, failed: 0 });
    expect(f.add).toHaveBeenCalledTimes(when === 'after' ? 1 : 0);
    expect(f.queue).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
    // One lookup for the work. An unacknowledged add is a failed add (OP1648: its own count, not a miss), and the other
    // format shares it; a read that fails before the add counts for neither.
    expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
    const counts = (await getListRequests({ db: t.db, userId })).map((r) => [
      r.mintBackoffCount,
      r.listAddFailures,
    ]);
    expect(counts).toEqual(
      when === 'after'
        ? [
            [0, 1],
            [0, 1],
          ]
        : [
            [0, 0],
            [0, 0],
          ],
    );
  },
);

it('an unacknowledged add after a rejected read is tried once more by the next run, then waits 6 hours (OP1648)', async () => {
  await save();
  const f = fixture([]);
  f.add.mockResolvedValue('ok');
  f.get
    .mockResolvedValueOnce(new Map(f.snapshot))
    .mockResolvedValueOnce(new Map(f.snapshot))
    .mockRejectedValueOnce(new Error('offline'));
  await runListBookRequests({ db: t.db, ...f, now });
  expect(f.add).toHaveBeenCalledTimes(1);
  expect(await request()).toMatchObject({ mintBackoffUntil: now, listAddFailures: 1 });
  const next = new Date(now.getTime() + 3_600_000);
  await runListBookRequests({ db: t.db, ...f, now: next });
  expect(f.add).toHaveBeenCalledTimes(2);
  expect(await request()).toMatchObject({
    mintBackoffUntil: new Date(next.getTime() + 6 * 3_600_000 - 600_000),
    listAddFailures: 2,
  });
  await runListBookRequests({ db: t.db, ...f, now: new Date(next.getTime() + 3_600_000) });
  expect(f.add).toHaveBeenCalledTimes(2);
});

it('an addBook that never lists the book waits for the next run (OP1648)', async () => {
  await save();
  const f = fixture([]);
  f.add.mockResolvedValue('ok');
  await runListBookRequests({ db: t.db, ...f, now });
  expect(await request()).toMatchObject({
    mintBackoffCount: 0,
    mintBackoffUntil: now,
    listAddFailures: 1,
  });
  await runListBookRequests({ db: t.db, ...f, now: new Date(now.getTime() + 3_600_000) });
  expect(f.add).toHaveBeenCalledTimes(2);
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
  await requestListBook({ db: t.db, userId, workKey: book.workKey });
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
    {
      title: 'Mistborn',
      author: 'Brandon Sanderson',
      language: 'en',
      confirmComic: true,
      accept: expect.any(Function),
    },
  ]);
  // The second format reuses the book the first one found: no third lookup, one queue each.
  expect(f.queue.mock.calls.map(([id, format]) => `${id} ${format}`).sort()).toEqual([
    `${volume.volumeId} audiobook`,
    `${volume.volumeId} ebook`,
  ]);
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
    twins: 0,
    examined: 2,
    landed: 1,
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

it('language and invalid-list-input refusals carry a typed domain code', async () => {
  await addBookListItem({ db: t.db, userId, book: { ...book, languages: ['fre'] } });
  await expect(requestListBook({ db: t.db, userId, workKey: book.workKey })).rejects.toMatchObject({
    code: 'BOOK_LIST_REFUSED',
  });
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
      { formats: { ebook: { state: { label: 'In your library', libraryItemId: item.id } } } },
    ]);
  });
});

describe('getListRequestViews', () => {
  const setStatus = (id: string, set: Parameters<typeof updateBookRequests>[3]) =>
    t.db.transaction((tx) =>
      updateBookRequests(
        tx,
        { writer: 'fixture', reason: 'll_reconciled' },
        eq(bookRequests.id, id),
        set,
      ),
    );
  const press = async (owner = userId, work: BookListCandidate = book) => {
    await addBookListItem({ db: t.db, userId: owner, book: work });
    return requestListBook({ db: t.db, userId: owner, workKey: work.workKey });
  };

  it.each([
    ['requested', 'Looking for it'],
    ['wanted', 'Looking for it'],
    ['grabbed', 'Downloading'],
    ['landed', 'Arriving'],
    ['missing', 'Not found yet'],
  ] as const)('reads %s as "%s" for its own format only', async (audioStatus, label) => {
    const rows = await press();
    await setStatus(rows.audiobook.id, { audioStatus });
    expect(await getListRequestViews({ db: t.db, userId })).toEqual([
      {
        workKey: book.workKey,
        title: book.title,
        authors: book.authors,
        coverId: null,
        requestedAt: rows.ebook.createdAt,
        formats: {
          ebook: {
            requestId: rows.ebook.id,
            requestedAt: rows.ebook.createdAt,
            state: { label: 'Looking for it', libraryItemId: null, requestId: rows.ebook.id },
          },
          audiobook: {
            requestId: rows.audiobook.id,
            requestedAt: rows.audiobook.createdAt,
            state: { label, libraryItemId: null, requestId: rows.audiobook.id },
          },
        },
      },
    ]);
  });
  it('a book asked for twice is one entry, and its formats change independently', async () => {
    const first = await press();
    const again = await press();
    expect(again).toEqual(first);
    await setStatus(first.ebook.id, { ebookStatus: 'grabbed' });
    await setStatus(first.audiobook.id, { mintBackoffCount: 1 });
    expect(await getListRequests({ db: t.db, userId })).toHaveLength(2);
    expect(await getListRequestViews({ db: t.db, userId })).toMatchObject([
      {
        workKey: book.workKey,
        formats: {
          ebook: { state: { label: 'Downloading' } },
          audiobook: { state: { label: 'Not found yet' } },
        },
      },
    ]);
  });
  it.each(['ebook', 'audiobook'] as const)(
    'an older %s-only request shows its one format; the landed placeholder never reads as the other',
    async (format) => {
      const other = otherOf(format);
      const old = await legacyRequest(format);
      expect(old[statusKey(other)]).toBe('landed');
      const view = async () => (await getListRequestViews({ db: t.db, userId }))[0]!;
      const states = async () =>
        (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey]!;
      const nothing = { label: null, libraryItemId: null, requestId: null };
      expect((await view()).formats).toEqual({
        [format]: {
          requestId: old.id,
          requestedAt: old.createdAt,
          state: { label: 'Looking for it', libraryItemId: null, requestId: old.id },
        },
        [other]: { requestId: null, requestedAt: null, state: nothing },
      });
      expect(await states()).toEqual({
        [format]: { label: 'Looking for it', libraryItemId: null, requestId: old.id },
        [other]: nothing,
      });
      // Its own format moving on, with a LazyLibrarian book, changes only its own slot: never "Arriving" for the other.
      await setStatus(old.id, { [statusKey(format)]: 'grabbed', llBookId: volume.volumeId });
      expect((await view()).formats[other]).toEqual({
        requestId: null,
        requestedAt: null,
        state: nothing,
      });
      expect((await states())[other]).toEqual(nothing);
      expect((await states())[format]).toMatchObject({ label: 'Downloading' });
      // Only the mirror can fill the other slot, and then it says so, still with no request.
      const held = await holdInLibrary(other);
      const inLibrary = { label: 'In your library', libraryItemId: held.id, requestId: null };
      expect((await view()).formats[other].state).toEqual(inLibrary);
      expect((await states())[other]).toEqual(inLibrary);
    },
  );
  it('two people asking for the same work never see each other', async () => {
    const mine = await press();
    const theirs = await legacyRequest('audiobook', otherId);
    const ids = async (owner: string) =>
      (await getListRequestViews({ db: t.db, userId: owner })).map((view) => [
        view.formats.ebook.requestId,
        view.formats.audiobook.requestId,
      ]);
    expect(await ids(userId)).toEqual([[mine.ebook.id, mine.audiobook.id]]);
    expect(await ids(otherId)).toEqual([[null, theirs.id]]);
    const stranger = (await createUser(t.db)).id;
    expect(await getListRequestViews({ db: t.db, userId: stranger })).toEqual([]);
  });
  it('a request whose book left every list still shows, with its credits and cover', async () => {
    const work = { ...book, authors: ['Sarah J. Maas', 'Another Writer'], coverId: 42 };
    const item = await addBookListItem({ db: t.db, userId, book: work });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    await removeBookListItem({ db: t.db, userId, itemId: item.id });
    await deleteBookList({ db: t.db, userId, listId: item.listId });
    expect(await getListRequestViews({ db: t.db, userId })).toMatchObject([
      {
        workKey: book.workKey,
        authors: work.authors,
        coverId: 42,
        formats: {
          ebook: { state: { label: 'Looking for it' } },
          audiobook: { state: { label: 'Looking for it' } },
        },
      },
    ]);
  });
  it('newest first request first; a format added later moves nothing and keeps the first copy', async () => {
    const older = await legacyRequest('ebook');
    await setStatus(older.id, { createdAt: new Date('2026-12-20T10:00:00Z') });
    const newer = { ...book, workKey: 'OL456W', title: 'Another Book' };
    await press(userId, newer);
    // The older book's audiobook arrives today, under a later title; the row keeps its first request's copy.
    await legacyRequest('audiobook', userId, {
      ...book,
      title: 'A Court of Mist and Fury: A Novel',
    });
    const views = await getListRequestViews({ db: t.db, userId });
    expect(views.map((view) => view.workKey)).toEqual(['OL456W', book.workKey]);
    expect(views[1]).toMatchObject({
      title: book.title,
      requestedAt: new Date('2026-12-20T10:00:00Z'),
      formats: {
        ebook: { requestedAt: new Date('2026-12-20T10:00:00Z') },
        audiobook: { requestId: expect.any(String) },
      },
    });
    expect(views[1]!.formats.audiobook.requestedAt!.getTime()).toBeGreaterThan(
      new Date('2026-12-20T10:00:00Z').getTime(),
    );
  });
});

describe('ADR-128: every list request looks for both formats', () => {
  it.each(['ebook', 'audiobook'] as const)(
    'the pass adds the other format to an older %s-only request once, copied from it, without changing it',
    async (format) => {
      const other = otherOf(format);
      const work = { ...book, authors: ['Sarah J. Maas', 'Another Writer'], coverId: 7 };
      const old = await legacyRequest(format, userId, work);
      const before = await request(format);
      expect(await fillListRequestTwins({ db: t.db, rows: [before] })).toBe(1);
      expect(await fillListRequestTwins({ db: t.db, rows: [before] })).toBe(0);
      expect(await request(format)).toEqual(before);
      const twin = await request(other);
      expect(twin).toMatchObject({
        origin: 'list',
        listUserId: userId,
        listWorkKey: work.workKey,
        listFormat: other,
        listIsbn13: old.listIsbn13,
        title: old.title,
        author: old.author,
        [statusKey(format)]: 'landed',
        [statusKey(other)]: 'requested',
        llBookId: null,
      });
      const [mint] = await t.db
        .select()
        .from(bookRequestEvents)
        .where(eq(bookRequestEvents.requestId, twin.id));
      expect(mint).toMatchObject({
        kind: 'mint',
        reason: 'list_twin_minted',
        actor: 'sync',
        actorUserId: null,
        detail: { authors: work.authors, coverId: 7, twinOf: old.id },
      });
      // Two runs, still two rows and one twin mint.
      const f = fixture();
      const first = await runListBookRequests({ db: t.db, ...f, now });
      const second = await runListBookRequests({ db: t.db, ...f, now });
      expect([first.twins, second.twins]).toEqual([0, 0]);
      expect(await getListRequests({ db: t.db, userId })).toHaveLength(2);
      expect(
        await t.db
          .select()
          .from(bookRequestEvents)
          .where(eq(bookRequestEvents.reason, 'list_twin_minted')),
      ).toHaveLength(1);
    },
  );
  it.each(['ebook', 'audiobook'] as const)(
    'a run fills an older %s-only request and then looks for both, with one search, once over two runs',
    async (format) => {
      const old = await legacyRequest(format);
      const f = fixture([]);
      const first = await runListBookRequests({ db: t.db, ...f, now });
      const second = await runListBookRequests({ db: t.db, ...f, now });
      expect(first).toMatchObject({ twins: 1, examined: 2, pushed: 2, failed: 0 });
      expect(second.twins).toBe(0);
      const rows = await getListRequests({ db: t.db, userId });
      expect(rows.map((r) => r.listFormat).sort()).toEqual(['audiobook', 'ebook']);
      expect(rows.find((r) => r.listFormat === format)!.id).toBe(old.id);
      const twins = await t.db
        .select()
        .from(bookRequestEvents)
        .where(eq(bookRequestEvents.reason, 'list_twin_minted'));
      expect(twins).toHaveLength(1);
      expect(twins[0]!.requestId).toBe(rows.find((r) => r.listFormat === otherOf(format))!.id);
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(f.queue.mock.calls.map(([, queued]) => queued).sort()).toEqual(['audiobook', 'ebook']);
      expect(f.search).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['ebook', 'audiobook'] as const)(
    'a press and the pass adding the twin at the same moment on an older %s-only request leave two rows',
    async (format) => {
      const other = otherOf(format);
      const old = await legacyRequest(format);
      await addBookListItem({ db: t.db, userId, book });
      const [pressed, added] = await Promise.all([
        requestListBook({ db: t.db, userId, workKey: book.workKey }),
        fillListRequestTwins({ db: t.db, rows: [old] }),
      ]);
      const rows = await getListRequests({ db: t.db, userId });
      expect(rows.map((r) => r.listFormat).sort()).toEqual(['audiobook', 'ebook']);
      expect(pressed[format]).toEqual(old);
      expect(pressed[other].id).toBe(rows.find((r) => r.listFormat === other)!.id);
      // Whichever won, the missing format was minted exactly once.
      expect([0, 1]).toContain(added);
      expect(
        await t.db
          .select()
          .from(bookRequestEvents)
          .where(eq(bookRequestEvents.requestId, pressed[other].id)),
      ).toHaveLength(1);
    },
  );
  it('a parked one-format request spawns no twin', async () => {
    await legacyRequest('ebook', userId, book, { unroutableReason: 'wrong_volume' });
    const f = fixture([]);
    expect(await runListBookRequests({ db: t.db, ...f, now })).toMatchObject({ twins: 0 });
    expect(await getListRequests({ db: t.db, userId })).toHaveLength(1);
  });
  it('one press: one lookup, one addBook, one queueBook per format and one searchBook for both', async () => {
    await addBookListItem({ db: t.db, userId, book });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    const f = fixture([]);
    await runListBookRequests({ db: t.db, ...f, now });
    await runListBookRequests({ db: t.db, ...f, now });
    expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
    expect(f.add).toHaveBeenCalledExactlyOnceWith(volume.volumeId);
    expect(f.queue.mock.calls.map(([id, format]) => `${id} ${format}`).sort()).toEqual([
      `${volume.volumeId} audiobook`,
      `${volume.volumeId} ebook`,
    ]);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(Math.max(...f.queue.mock.invocationCallOrder)).toBeLessThan(
      f.search.mock.invocationCallOrder[0]!,
    );
    const rows = await getListRequests({ db: t.db, userId });
    expect(
      rows.map((r) => [r.llBookId, r.listFormat === 'ebook' ? r.ebookStatus : r.audioStatus]),
    ).toEqual([
      [volume.volumeId, 'wanted'],
      [volume.volumeId, 'wanted'],
    ]);
  });
  it('a format already found reuses its book in a later run, with no second lookup', async () => {
    await legacyRequest('ebook', userId, book, { llBookId: volume.volumeId });
    const f = fixture([llBook({ ebookStatus: 'Wanted' })]);
    await runListBookRequests({ db: t.db, ...f, now });
    expect(f.gb.resolveVolume).not.toHaveBeenCalled();
    expect(f.add).not.toHaveBeenCalled();
    expect(await request('audiobook')).toMatchObject({
      llBookId: volume.volumeId,
      audioStatus: 'wanted',
    });
    expect(f.queue).toHaveBeenCalledExactlyOnceWith(volume.volumeId, 'audiobook');
  });
  it('never reuses a book that is not the same work', async () => {
    await legacyRequest('ebook', userId, book, { llBookId: 'dune' });
    const f = fixture([llBook({ bookId: 'dune', title: 'Dune Messiah', author: 'Frank Herbert' })]);
    await runListBookRequests({ db: t.db, ...f, now });
    // The wrong book is dropped and backs off; the other format shares that backoff rather than looking up at once.
    expect((await request('audiobook')).llBookId).toBeNull();
    expect((await request('ebook')).llBookId).toBeNull();
    expect(f.gb.resolveVolume).not.toHaveBeenCalled();
    // After it, one lookup finds the right work for both.
    await runListBookRequests({ db: t.db, ...f, now: new Date(now.getTime() + 86_460_000) });
    expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
    expect((await request('ebook')).llBookId).toBe(volume.volumeId);
    expect((await request('audiobook')).llBookId).toBe(volume.volumeId);
    expect(f.add).toHaveBeenCalledExactlyOnceWith(volume.volumeId);
  });
  it('looks up its own book when its other format, handled later, points at another work', async () => {
    await legacyRequest('ebook', userId, book, { createdAt: new Date('2026-12-20T10:00:00Z') });
    await legacyRequest('audiobook', userId, book, {
      llBookId: 'dune',
      createdAt: new Date('2026-12-21T10:00:00Z'),
    });
    const f = fixture([llBook({ bookId: 'dune', title: 'Dune Messiah', author: 'Frank Herbert' })]);
    await runListBookRequests({ db: t.db, ...f, now });
    // The ebook runs first, while the wrong id still stands on the audiobook and LazyLibrarian lists that book.
    expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
    expect(await request('ebook')).toMatchObject({
      llBookId: volume.volumeId,
      ebookStatus: 'wanted',
    });
    expect((await request('audiobook')).llBookId).toBeNull();
    expect(f.queue).toHaveBeenCalledExactlyOnceWith(volume.volumeId, 'ebook');
  });
  it('a failure on one format does not lose the other', async () => {
    await addBookListItem({ db: t.db, userId, book });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    const f = fixture([]);
    const queue = f.queue.getMockImplementation()!;
    f.queue.mockImplementation(async (id, format) => {
      if (format === 'ebook') throw new Error('fixture failure');
      return queue(id, format);
    });
    const report = await runListBookRequests({ db: t.db, ...f, now });
    expect(report).toMatchObject({ failed: 1, pushed: 1 });
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(await request('audiobook')).toMatchObject({ audioStatus: 'wanted' });
    // OP1648: only the add itself counts; a queue that throws is not a failed add.
    expect(await request('ebook')).toMatchObject({
      ebookStatus: 'requested',
      llBookId: volume.volumeId,
      listAddFailures: 0,
      mintBackoffUntil: null,
    });
    // The next run asks for the ebook it could not queue.
    f.queue.mockImplementation(queue);
    await runListBookRequests({ db: t.db, ...f, now });
    expect(await request('ebook')).toMatchObject({ ebookStatus: 'wanted' });
  });
  describe('one lookup and one add per person and work per run', () => {
    const day = 86_400_000;
    const later = (ms: number) => new Date(now.getTime() + ms);
    const pressBoth = async () => {
      await addBookListItem({ db: t.db, userId, book });
      await requestListBook({ db: t.db, userId, workKey: book.workKey });
    };
    const backoffs = async () =>
      (await getListRequests({ db: t.db, userId })).map((r) => [
        r.mintBackoffCount,
        r.mintBackoffUntil?.toISOString() ?? null,
        r.mintBackoffKey,
      ]);
    const labels = async () => {
      const states = (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey]!;
      return [states.ebook.label, states.audiobook.label];
    };
    /** OP1648: the Mint Backoff with the failed-add count. */
    const waits = async () =>
      (await getListRequests({ db: t.db, userId })).map((r) => [
        r.mintBackoffCount,
        r.mintBackoffUntil?.toISOString() ?? null,
        r.mintBackoffKey,
        r.listAddFailures,
      ]);

    it('no match: one ISBN and one English lookup for both formats, one shared backoff, one retry after it', async () => {
      await pressBoth();
      const f = fixture([]);
      f.gb.resolveVolume.mockResolvedValue(null);
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
      expect(f.gb.resolveVolume.mock.calls[0]![0]).toMatchObject({ isbn: book.edition!.isbn13 });
      expect(f.gb.resolveVolume.mock.calls[1]![0]).toMatchObject({ language: 'en' });
      expect(f.gb.resolveVolume.mock.calls[1]![0]).not.toHaveProperty('isbn');
      const [first, second] = await backoffs();
      expect(first).toEqual(second);
      expect(first![0]).toBe(1);
      expect(await labels()).toEqual(['Not found yet', 'Not found yet']);
      // Inside the backoff: nothing.
      await runListBookRequests({ db: t.db, ...f, now: later(day / 2) });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
      // After it: one attempt for both, and both back off again together.
      await runListBookRequests({ db: t.db, ...f, now: later(day + 60_000) });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(4);
      const [again, againTwin] = await backoffs();
      expect(again).toEqual(againTwin);
      expect(again![0]).toBe(2);
      expect(f.add).not.toHaveBeenCalled();
    });
    it('addBook throws: one lookup and one add per run, and the other format is not failed', async () => {
      await pressBoth();
      const f = fixture([]);
      f.add.mockRejectedValue(new Error('fixture add failure'));
      const report = await runListBookRequests({ db: t.db, ...f, now });
      expect(report).toMatchObject({ failed: 1, pushed: 0 });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      expect(f.add).toHaveBeenCalledTimes(1);
      // OP1648 (D-11): an add that throws is a failed add, shared by the other format, tried again at the next run.
      const [first, second] = await waits();
      expect(first).toEqual(second);
      expect(first).toMatchObject([0, now.toISOString(), expect.any(String), 1]);
      expect(await labels()).toEqual(['Found, trying again', 'Found, trying again']);
      await runListBookRequests({ db: t.db, ...f, now: later(3_600_000) });
      expect(f.add).toHaveBeenCalledTimes(2);
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      expect(f.queue).not.toHaveBeenCalled();
    });
    it('addBook never lists the book: one add, one shared wait, one add again after it', async () => {
      await pressBoth();
      const f = fixture([]);
      f.add.mockResolvedValue('ok');
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      expect(f.add).toHaveBeenCalledTimes(1);
      const [first, second] = await waits();
      expect(first).toEqual(second);
      // OP1648 (D-11): no lookup missed, so the miss count stays 0; the failed add waits for the next run.
      expect(first).toMatchObject([0, now.toISOString(), expect.any(String), 1]);
      // OP1593: the book was found; only its add failed, and both formats say so.
      expect(await labels()).toEqual(['Found, trying again', 'Found, trying again']);
      const next = later(3_600_000);
      await runListBookRequests({ db: t.db, ...f, now: next });
      expect(f.add).toHaveBeenCalledTimes(2);
      const [again, againTwin] = await waits();
      expect(again).toEqual(againTwin);
      expect(again).toMatchObject([
        0,
        new Date(next.getTime() + 6 * 3_600_000 - 600_000).toISOString(),
        expect.any(String),
        2,
      ]);
      // Inside that wait: nothing; after it: one add for both.
      await runListBookRequests({ db: t.db, ...f, now: later(2 * 3_600_000) });
      expect(f.add).toHaveBeenCalledTimes(2);
      await runListBookRequests({ db: t.db, ...f, now: later(7 * 3_600_000) });
      expect(f.add).toHaveBeenCalledTimes(3);
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      expect(f.queue).not.toHaveBeenCalled();
    });
    it('two different ids: one never listed does not hold the other back, over several cycles', async () => {
      await legacyRequest('ebook', userId, book, {
        llBookId: 'never-listed',
        createdAt: new Date('2026-12-20T10:00:00Z'),
      });
      await legacyRequest('audiobook', userId, book, { llBookId: volume.volumeId });
      const f = fixture([]);
      f.add.mockImplementation(async (id) => {
        if (id !== 'never-listed') f.snapshot.set(id, llBook({ bookId: id }));
        return 'ok';
      });
      for (const at of [now, later(day + 60_000), later(4 * day + 120_000)])
        await runListBookRequests({ db: t.db, ...f, now: at });
      const added = f.add.mock.calls.map(([id]) => id);
      expect(added.filter((id) => id === 'never-listed')).toHaveLength(3);
      expect(added.filter((id) => id === volume.volumeId)).toHaveLength(1);
      expect(await request('audiobook')).toMatchObject({
        llBookId: volume.volumeId,
        audioStatus: 'wanted',
        mintBackoffCount: 0,
      });
      expect(f.queue).toHaveBeenCalledExactlyOnceWith(volume.volumeId, 'audiobook');
    });
    it('a book LazyLibrarian names as another work: one lookup per cycle, one shared backoff', async () => {
      await pressBoth();
      const f = fixture([llBook({ title: 'Some Other Book', author: 'Another Writer' })]);
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      const [first, second] = await backoffs();
      expect(first).toEqual(second);
      expect(first![0]).toBe(1);
      expect(first![2]).not.toBeNull();
      expect(await labels()).toEqual(['Not found yet', 'Not found yet']);
      await runListBookRequests({ db: t.db, ...f, now: later(day / 2) });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      await runListBookRequests({ db: t.db, ...f, now: later(day + 60_000) });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
      const [again, againTwin] = await backoffs();
      expect(again).toEqual(againTwin);
      expect(again![0]).toBe(2);
      expect(f.add).not.toHaveBeenCalled();
      expect(f.queue).not.toHaveBeenCalled();
    });
    it('an unreadable snapshot after a resolve: the other format makes no lookup, gets no backoff, and loses nothing', async () => {
      await pressBoth();
      const f = fixture([]);
      f.get.mockResolvedValue(new Map());
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      expect(f.add).not.toHaveBeenCalled();
      const rows = await getListRequests({ db: t.db, userId });
      expect(rows.filter((r) => r.llBookId === volume.volumeId)).toHaveLength(1);
      expect(rows.map((r) => r.mintBackoffCount)).toEqual([0, 0]);
      expect(await labels()).toEqual(['Looking for it', 'Looking for it']);
      // Readable again: both formats go on, with one add and one search.
      f.get.mockImplementation(async () => new Map(f.snapshot));
      await runListBookRequests({ db: t.db, ...f, now: later(3_600_000) });
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(f.queue.mock.calls.map(([, queued]) => queued).sort()).toEqual(['audiobook', 'ebook']);
      expect(f.search).toHaveBeenCalledTimes(1);
    });
    it('a read that fails after the add: the other format makes no lookup and shares the first one’s backoff only', async () => {
      await pressBoth();
      const f = fixture([]);
      let reads = 0;
      f.get.mockImplementation(async () => {
        reads += 1;
        if (reads === 3) throw new Error('fixture read failure');
        return new Map(f.snapshot);
      });
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      expect(f.add).toHaveBeenCalledTimes(1);
      const [first, second] = await waits();
      expect(first).toEqual(second);
      // OP1648: a failed add, not a miss.
      expect(first).toMatchObject([0, now.toISOString(), expect.any(String), 1]);
    });
    it('a book that changes work before its search: the format with no book waits with it next run', async () => {
      await pressBoth();
      const f = fixture([]);
      // The first format's lookup hits a network failure (no book, no backoff); the second adds the book.
      f.gb.resolveVolume.mockRejectedValueOnce(new Error('fixture failure'));
      let readsSinceAdd = 0;
      f.get.mockImplementation(async () => {
        const read = new Map(f.snapshot);
        if (f.add.mock.calls.length > 0 && ++readsSinceAdd >= 2)
          read.set(
            volume.volumeId,
            llBook({ bookId: volume.volumeId, title: 'Some Other Book', author: 'Another Writer' }),
          );
        return read;
      });
      await runListBookRequests({ db: t.db, ...f, now });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
      expect(f.search).not.toHaveBeenCalled();
      expect((await getListRequests({ db: t.db, userId })).map((r) => r.llBookId)).toEqual([
        null,
        null,
      ]);
      await runListBookRequests({ db: t.db, ...f, now: later(day / 2) });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
      const [first, second] = await backoffs();
      expect(first).toEqual(second);
      expect(first![0]).toBe(1);
      expect(await labels()).toEqual(['Not found yet', 'Not found yet']);
    });
    it.each(['budget', 'network'] as const)(
      'a %s outcome is not a miss: no backoff for either format, and the other format still tries as before',
      async (failure) => {
        await pressBoth();
        const f = fixture([]);
        if (failure === 'network')
          f.gb.resolveVolume.mockRejectedValue(new Error('fixture failure'));
        const canSpend = vi.fn(() => false);
        const budget = {
          consumer: 'goodreads' as const,
          canSpend,
          spend: vi.fn(),
          used: () => 999,
        };
        await runListBookRequests({
          db: t.db,
          ...f,
          now,
          ...(failure === 'budget' ? { budget } : {}),
        });
        if (failure === 'budget') {
          expect(f.gb.resolveVolume).not.toHaveBeenCalled();
          expect(canSpend).toHaveBeenCalledTimes(2);
        } else expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
        expect(await backoffs()).toEqual([
          [0, null, null],
          [0, null, null],
        ]);
        expect(await labels()).toEqual(['Looking for it', 'Looking for it']);
        expect(f.add).not.toHaveBeenCalled();
      },
    );
  });
  it('two people with the same work keep their own rows and twins', async () => {
    await legacyRequest('ebook');
    await legacyRequest('audiobook', otherId);
    const f = fixture([]);
    const report = await runListBookRequests({ db: t.db, ...f, now });
    expect(report.twins).toBe(2);
    for (const owner of [userId, otherId]) {
      const rows = await getListRequests({ db: t.db, userId: owner });
      expect(rows.map((r) => r.listFormat).sort()).toEqual(['audiobook', 'ebook']);
      expect(rows.every((r) => r.listUserId === owner)).toBe(true);
    }
  });
});

// OP1593 (DESIGN-056 D-05, D-06): an add LazyLibrarian answers `false` is recorded as a refusal, and a book that was
// found but not added reads "Found, trying again" on both formats. OP1648 (D-11) then changed the waits: a failed add
// has its own count and is tried again at the next run, so these tests were updated to it.
describe('a failed LazyLibrarian add reads as what it is (OP1593)', () => {
  const day = 86_400_000;
  const later = (ms: number) => new Date(now.getTime() + ms);
  const found = 'Found, trying again';
  const pressBoth = async () => {
    await addBookListItem({ db: t.db, userId, book });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
  };
  const backoffs = async () =>
    (await getListRequests({ db: t.db, userId })).map((r) => [
      r.mintBackoffCount,
      r.mintBackoffUntil?.toISOString() ?? null,
    ]);
  /** [ebook, audiobook], read by both readers, which must agree. */
  const labels = async () => {
    const states = (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey]!;
    const [view] = await getListRequestViews({ db: t.db, userId });
    const read = [states.ebook.label, states.audiobook.label];
    expect([view!.formats.ebook.state.label, view!.formats.audiobook.state.label]).toEqual(read);
    return read;
  };
  const heldBack = (info: { mock: { calls: unknown[][] } }) =>
    info.mock.calls
      .filter(([message]) => message === 'goodreads-sync: list request held back')
      .map(([, fields]) => fields as Record<string, unknown>);
  /** The row that made the add (it holds the book id) and its twin, whichever the pass reached first. */
  const pair = async () => {
    const rows = await getListRequests({ db: t.db, userId });
    const added = rows.find((r) => r.llBookId === volume.volumeId)!;
    return { added, twin: rows.find((r) => r.id !== added.id)! };
  };
  const oneDay = [1, later(day).toISOString()];
  /** OP1648 (D-11): a first failed add keeps the miss count (none here) and waits for the next run. */
  const nextRun = [0, now.toISOString()];
  const failures = async () =>
    (await getListRequests({ db: t.db, userId })).map((r) => r.listAddFailures);
  const sixHours = (from: Date) => new Date(from.getTime() + 6 * 3_600_000 - 600_000).toISOString();

  it.each([
    ['false', 'refused', 'll_add_refused'],
    [' FALSE\n', 'refused', 'll_add_refused'],
    ['true', 'added', 'll_add_not_listed'],
    ['ok', 'unknown', 'll_add_not_listed'],
    ['', 'unknown', 'll_add_not_listed'],
  ])(
    'answer %j and not listed: %s, noted %s, both formats found, tried again at the next run',
    async (answer, llAnswer, reason) => {
      await pressBoth();
      const f = fixture([]);
      f.add.mockResolvedValue(answer);
      const info = vi.fn();
      const report = await runListBookRequests({ db: t.db, ...f, now, logger: { info } });
      expect(report).toMatchObject({ failed: 0, pushed: 0, resolved: 1 });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
      expect(f.add).toHaveBeenCalledExactlyOnceWith(volume.volumeId);
      expect(f.queue).not.toHaveBeenCalled();
      expect(await backoffs()).toEqual([nextRun, nextRun]);
      expect(await failures()).toEqual([1, 1]);
      const { added, twin } = await pair();
      expect(twin.llBookId).toBeNull();
      for (const row of [added, twin])
        expect(row[row.listFormat === 'ebook' ? 'ebookStatus' : 'audioStatus']).toBe('requested');
      expect(heldBack(info)).toContainEqual({
        requestId: added.id,
        reason,
        llBookId: volume.volumeId,
        llAnswer,
        listAddFailures: 1,
        nextTryAt: now.toISOString(),
      });
      expect(heldBack(info)).toContainEqual({
        requestId: twin.id,
        reason: 'other_format_attempt_failed',
      });
      const reasons = heldBack(info).map((fields) => fields.reason);
      expect(reasons).not.toContain(
        reason === 'll_add_refused' ? 'll_add_not_listed' : 'll_add_refused',
      );
      for (const words of [book.title, book.authors[0]!, userId])
        expect(JSON.stringify(info.mock.calls)).not.toContain(words);
      expect(await labels()).toEqual([found, found]);
    },
  );
  it('a refused add is tried again at the next run, then waits 6 hours, and both formats still read found', async () => {
    await pressBoth();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    // A failed add changes only the Mint Backoff and its own count, which are bookkeeping, so it records no Request
    // Event, and no event names the count.
    expect(
      await t.db
        .select()
        .from(bookRequestEvents)
        .where(eq(bookRequestEvents.reason, 'list_lookup_missed')),
    ).toEqual([]);
    const next = later(3_600_000);
    await runListBookRequests({ db: t.db, ...f, now: next });
    expect(f.add).toHaveBeenCalledTimes(2);
    expect(await backoffs()).toEqual([
      [0, sixHours(next)],
      [0, sixHours(next)],
    ]);
    expect(await failures()).toEqual([2, 2]);
    await runListBookRequests({ db: t.db, ...f, now: later(2 * 3_600_000) });
    expect(f.add).toHaveBeenCalledTimes(2);
    expect(await labels()).toEqual([found, found]);
    expect(f.queue).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
    for (const event of await t.db.select().from(bookRequestEvents))
      expect(Object.keys({ ...event.before, ...event.after })).not.toContain('list_add_failures');
  });
  it('answer false but listed: the snapshot wins and the book goes on as today', async () => {
    await pressBoth();
    const f = fixture([]);
    f.add.mockImplementation(async (id) => {
      f.snapshot.set(id, llBook({ bookId: id }));
      return 'false';
    });
    const info = vi.fn();
    await runListBookRequests({ db: t.db, ...f, now, logger: { info } });
    expect(f.add).toHaveBeenCalledExactlyOnceWith(volume.volumeId);
    expect(f.queue.mock.calls.map(([id, format]) => `${id} ${format}`).sort()).toEqual([
      `${volume.volumeId} audiobook`,
      `${volume.volumeId} ebook`,
    ]);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(heldBack(info).map((fields) => fields.reason)).not.toContain('ll_add_refused');
    expect(await backoffs()).toEqual([
      [0, null],
      [0, null],
    ]);
    expect(await labels()).toEqual(['Looking for it', 'Looking for it']);
  });
  it('addBook throws: a failed add like the others, still reported as a failed request, with no add reason noted', async () => {
    await pressBoth();
    const f = fixture([]);
    f.add.mockRejectedValue(Object.assign(new Error('fixture add failure'), { status: 503 }));
    const info = vi.fn();
    const error = vi.fn();
    const report = await runListBookRequests({ db: t.db, ...f, now, logger: { info, error } });
    expect(report).toMatchObject({ failed: 1, pushed: 0 });
    expect(f.add).toHaveBeenCalledTimes(1);
    const { added, twin } = await pair();
    expect(error).toHaveBeenCalledWith(
      'goodreads-sync: list request failed; retained for the next run',
      {
        requestId: added.id,
        reason: 'upstream_or_write_failure',
        failure: 'http_503',
      },
    );
    expect(
      heldBack(info)
        .map((fields) => String(fields.reason))
        .filter((reason) => reason.startsWith('ll_add')),
    ).toEqual([]);
    expect(heldBack(info)).toContainEqual({
      requestId: twin.id,
      reason: 'other_format_attempt_failed',
    });
    // OP1648 (D-11): before, an add that threw left no wait and was tried every hour without end.
    expect(await backoffs()).toEqual([nextRun, nextRun]);
    expect(await failures()).toEqual([1, 1]);
    expect(await labels()).toEqual([found, found]);
  });
  it('an unusable snapshot after the add keeps its reason, logs the answer, and counts a failed add', async () => {
    await pressBoth();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    let reads = 0;
    // 1: the run's snapshot, 2: the read before the add, 3: the read after it.
    f.get.mockImplementation(async () => (++reads === 3 ? new Map() : new Map(f.snapshot)));
    const info = vi.fn();
    await runListBookRequests({ db: t.db, ...f, now, logger: { info } });
    expect(f.add).toHaveBeenCalledTimes(1);
    expect(await backoffs()).toEqual([nextRun, nextRun]);
    expect(await failures()).toEqual([1, 1]);
    const { added } = await pair();
    expect(heldBack(info)).toContainEqual({
      requestId: added.id,
      reason: 'll_add_unacknowledged_snapshot',
      llBookId: volume.volumeId,
      llAnswer: 'refused',
      listAddFailures: 1,
      nextTryAt: now.toISOString(),
    });
    expect(await labels()).toEqual([found, found]);
  });
  it('a later success: both formats are queued, searched once, and read "Looking for it"', async () => {
    await pressBoth();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    const afterRefusal = await labels();
    f.add.mockImplementation(async (id) => {
      f.snapshot.set(id, llBook({ bookId: id }));
      return 'true';
    });
    await runListBookRequests({ db: t.db, ...f, now: later(day + 60_000) });
    expect(f.add).toHaveBeenCalledTimes(2);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(
      (await getListRequests({ db: t.db, userId })).map((r) => [
        r.llBookId,
        r.listFormat === 'ebook' ? r.ebookStatus : r.audioStatus,
      ]),
    ).toEqual([
      [volume.volumeId, 'wanted'],
      [volume.volumeId, 'wanted'],
    ]);
    expect(await backoffs()).toEqual([
      [0, null],
      [0, null],
    ]);
    expect(await failures()).toEqual([0, 0]);
    expect(await labels()).toEqual(['Looking for it', 'Looking for it']);
    expect(afterRefusal).toEqual([found, found]);
  });
  it('a later real miss (LazyLibrarian names the book as another work) reads "Not found yet" again', async () => {
    await pressBoth();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    f.add.mockImplementation(async (id) => {
      f.snapshot.set(
        id,
        llBook({ bookId: id, title: 'Some Other Book', author: 'Another Writer' }),
      );
      return 'true';
    });
    const at = later(day + 60_000);
    await runListBookRequests({ db: t.db, ...f, now: at });
    expect((await getListRequests({ db: t.db, userId })).map((r) => r.llBookId)).toEqual([
      null,
      null,
    ]);
    // OP1648: the failed add before it counted no miss, so this is the first miss (was the second), and the book id
    // cleared takes the failed-add count back to 0.
    const oneDayOn = [1, new Date(at.getTime() + day).toISOString()];
    expect(await backoffs()).toEqual([oneDayOn, oneDayOn]);
    expect(await failures()).toEqual([0, 0]);
    expect(await labels()).toEqual(['Not found yet', 'Not found yet']);
    expect(f.queue).not.toHaveBeenCalled();
  });
  it('a real lookup miss still reads "Not found yet" on both formats', async () => {
    await pressBoth();
    const f = fixture([]);
    f.gb.resolveVolume.mockResolvedValue(null);
    await runListBookRequests({ db: t.db, ...f, now });
    expect(f.add).not.toHaveBeenCalled();
    expect(await backoffs()).toEqual([oneDay, oneDay]);
    expect(await labels()).toEqual(['Not found yet', 'Not found yet']);
  });
  it('a book LazyLibrarian later lost keeps its present label when its add back is refused', async () => {
    await save();
    const f = fixture();
    await runListBookRequests({ db: t.db, ...f, now });
    expect(await request()).toMatchObject({ audioStatus: 'wanted', mintBackoffCount: 0 });
    f.snapshot.delete(volume.volumeId);
    f.add.mockResolvedValue('false');
    const at = later(2 * day);
    const info = vi.fn();
    await runListBookRequests({ db: t.db, ...f, now: at, logger: { info } });
    expect(f.add).toHaveBeenCalledTimes(1);
    const row = await request();
    // OP1648 (D-11): the re-request of a book LazyLibrarian once listed is unchanged: the Mint Backoff as before, its
    // own limit, and no failed-add count.
    expect(row).toMatchObject({
      llBookId: volume.volumeId,
      audioStatus: 'missing',
      mintBackoffCount: 1,
      mintBackoffUntil: new Date(at.getTime() + day),
      llRerequestFailures: 1,
      llRerequestFailedAt: at,
      listAddFailures: 0,
    });
    expect(heldBack(info)).toContainEqual({
      requestId: row.id,
      reason: 'll_add_refused',
      llBookId: volume.volumeId,
      llAnswer: 'refused',
    });
    const states = (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey]!;
    expect([states.ebook.label, states.audiobook.label]).toEqual([
      'In your library',
      'Not found yet',
    ]);
    // No fast retry: the next hour's run adds nothing.
    await runListBookRequests({ db: t.db, ...f, now: new Date(at.getTime() + 3_600_000) });
    expect(f.add).toHaveBeenCalledTimes(1);
    expect(await request()).toMatchObject({ mintBackoffCount: 1, listAddFailures: 0 });
  });

  /** Both formats as older one-format requests, so the pass reaches the ebook first. */
  const ordered = async () => {
    await legacyRequest('ebook', userId, book, { createdAt: new Date('2026-12-20T10:00:00Z') });
    await legacyRequest('audiobook', userId, book, { createdAt: new Date('2026-12-21T10:00:00Z') });
  };
  const rowsOf = async () => {
    const rows = await getListRequests({ db: t.db, userId });
    return {
      ebook: rows.find((r) => r.listFormat === 'ebook')!,
      audiobook: rows.find((r) => r.listFormat === 'audiobook')!,
    };
  };
  it('a book named as another work, then chosen again and refused: both formats read "Found, trying again"', async () => {
    await ordered();
    const f = fixture([llBook({ title: 'Some Other Book', author: 'Another Writer' })]);
    await runListBookRequests({ db: t.db, ...f, now });
    // The ebook's book is another work: no book id, `missing`, backing off; the audiobook waits with it.
    expect(await rowsOf()).toMatchObject({
      ebook: { llBookId: null, ebookStatus: 'missing', mintBackoffCount: 1 },
      audiobook: { llBookId: null, audioStatus: 'requested', mintBackoffCount: 1 },
    });
    expect(await labels()).toEqual(['Not found yet', 'Not found yet']);
    // After the backoff LazyLibrarian no longer lists that book; the lookup chooses it again and the add is refused.
    f.snapshot.delete(volume.volumeId);
    f.add.mockResolvedValue('false');
    const at = later(day + 60_000);
    await runListBookRequests({ db: t.db, ...f, now: at });
    expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
    expect(f.add).toHaveBeenCalledExactlyOnceWith(volume.volumeId);
    // OP1648: the failed add keeps the one miss before it and waits for the next run.
    const next = [1, at.toISOString()];
    expect(await backoffs()).toEqual([next, next]);
    expect(await failures()).toEqual([1, 1]);
    expect(await rowsOf()).toMatchObject({
      ebook: { llBookId: volume.volumeId, ebookStatus: 'missing', lastReconciledAt: null },
      audiobook: { llBookId: null, audioStatus: 'requested' },
    });
    expect(await labels()).toEqual([found, found]);
  });
  it('a retried add that throws counts as the second failed add and still reads "Found, trying again"', async () => {
    await ordered();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    f.add.mockRejectedValue(new Error('fixture add failure'));
    const at = later(day + 60_000);
    const report = await runListBookRequests({ db: t.db, ...f, now: at });
    expect(report).toMatchObject({ failed: 1 });
    expect(f.add).toHaveBeenCalledTimes(2);
    expect(await backoffs()).toEqual([
      [0, sixHours(at)],
      [0, sixHours(at)],
    ]);
    expect(await failures()).toEqual([2, 2]);
    expect(await labels()).toEqual([found, found]);
  });
  it('a format whose library copy went away waits on its twin’s failed add, and says so', async () => {
    const held = await library();
    await ordered();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    expect(await rowsOf()).toMatchObject({
      ebook: { llBookId: volume.volumeId, ebookStatus: 'requested' },
      audiobook: { audioStatus: 'landed', llBookId: null },
    });
    expect(await labels()).toEqual([found, 'In your library']);
    await t.db.update(booksItems).set({ deletedAt: now }).where(eq(booksItems.id, held.id));
    const next = later(3_600_000);
    await runListBookRequests({ db: t.db, ...f, now: next });
    const { audiobook } = await rowsOf();
    expect(audiobook).toMatchObject({ audioStatus: 'requested', llBookId: null });
    expect(audiobook.lastReconciledAt).not.toBeNull();
    // OP1648: the ebook's add is tried again at this next run and fails again; the reopened audiobook makes no lookup
    // and no add of its own and takes on that wait.
    expect(f.add).toHaveBeenCalledTimes(2);
    expect(f.gb.resolveVolume).toHaveBeenCalledTimes(1);
    expect(await backoffs()).toEqual([
      [0, sixHours(next)],
      [0, sixHours(next)],
    ]);
    expect(await failures()).toEqual([2, 2]);
    expect(await labels()).toEqual([found, found]);
  });
  it('the non-English edge: the add goes through, the formats read differently, and the pass adds nothing more', async () => {
    await ordered();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    f.add.mockImplementation(async (id) => {
      f.snapshot.set(id, llBook({ bookId: id, language: 'fr' }));
      return 'true';
    });
    await runListBookRequests({ db: t.db, ...f, now: later(day + 60_000) });
    expect(f.add).toHaveBeenCalledTimes(2);
    // The ebook made the failed add and keeps its count (OP1648: the failed-add count, with no miss); the audiobook
    // reused the listed book, which reset its own.
    expect(await rowsOf()).toMatchObject({
      ebook: {
        llBookId: volume.volumeId,
        ebookStatus: 'requested',
        mintBackoffCount: 0,
        listAddFailures: 1,
      },
      audiobook: {
        llBookId: volume.volumeId,
        audioStatus: 'requested',
        mintBackoffCount: 0,
        listAddFailures: 0,
      },
    });
    expect(await labels()).toEqual([found, 'Looking for it']);
    await runListBookRequests({ db: t.db, ...f, now: later(3 * day) });
    expect(f.add).toHaveBeenCalledTimes(2);
    expect(f.queue).not.toHaveBeenCalled();
    expect(await labels()).toEqual([found, 'Looking for it']);
  });
});

describe('the state rule for "Found, trying again" (OP1593, D-06)', () => {
  const setRow = (id: string, set: Parameters<typeof updateBookRequests>[3]) =>
    t.db.transaction((tx) =>
      updateBookRequests(
        tx,
        { writer: 'fixture', reason: 'll_reconciled' },
        eq(bookRequests.id, id),
        set,
      ),
    );
  const until = new Date(now.getTime() + 86_400_000);
  const waiting = { mintBackoffCount: 1, mintBackoffUntil: until, mintBackoffKey: 'key' };
  const failedAdd = { ...waiting, llBookId: volume.volumeId };
  const addOnlyWaiting = {
    mintBackoffCount: 0,
    mintBackoffUntil: now,
    mintBackoffKey: 'key',
    listAddFailures: 1,
  };
  const addOnly = { ...addOnlyWaiting, llBookId: volume.volumeId };
  const found = 'Found, trying again';
  type RowSet = Parameters<typeof updateBookRequests>[3];
  it.each<[string, RowSet, RowSet, [string, string]]>([
    [
      'a chosen book whose add failed, and its twin waiting on it',
      failedAdd,
      waiting,
      [found, found],
    ],
    ['the same, its twin on the same book', failedAdd, failedAdd, [found, found]],
    ['the same, its twin not waiting', failedAdd, {}, [found, 'Looking for it']],
    [
      'the same, its twin waiting under another lookup key',
      failedAdd,
      { ...waiting, mintBackoffKey: 'another key' },
      [found, 'Not found yet'],
    ],
    [
      'the same, its twin parked',
      failedAdd,
      { ...waiting, unroutableReason: 'wrong_volume' },
      [found, 'Not found yet'],
    ],
    ['a real miss on both', waiting, waiting, ['Not found yet', 'Not found yet']],
    [
      'a book LazyLibrarian listed once and lost',
      { ...failedAdd, lastReconciledAt: now },
      waiting,
      ['Not found yet', 'Not found yet'],
    ],
    [
      'a format already wanted',
      { ...failedAdd, ebookStatus: 'wanted' },
      waiting,
      ['Not found yet', 'Not found yet'],
    ],
    [
      'a format settled missing (a settle always stamps last_reconciled_at)',
      { ...failedAdd, ebookStatus: 'missing', lastReconciledAt: now },
      waiting,
      ['Not found yet', 'Not found yet'],
    ],
    [
      'a format missing since a book named as another work, its book chosen again and its add failed',
      { ...failedAdd, ebookStatus: 'missing' },
      waiting,
      [found, found],
    ],
    [
      'a parked request',
      { ...failedAdd, unroutableReason: 'wrong_volume' },
      waiting,
      ['Not found yet', 'Not found yet'],
    ],
    [
      'its twin missing since a book named as another work, waiting on the add',
      failedAdd,
      { ...waiting, audioStatus: 'missing' },
      [found, found],
    ],
    [
      'its twin asked for again after its library copy went away (it keeps last_reconciled_at)',
      failedAdd,
      { ...waiting, lastReconciledAt: now },
      [found, found],
    ],
    [
      'its twin with its own book, once listed',
      failedAdd,
      { ...waiting, llBookId: 'own-book', lastReconciledAt: now },
      [found, 'Not found yet'],
    ],
    [
      'its twin with its own book, never listed and backing off (its own add failed)',
      failedAdd,
      { ...waiting, llBookId: 'own-book' },
      [found, found],
    ],
    [
      'its twin with its own book and no backoff',
      failedAdd,
      { llBookId: 'own-book' },
      [found, 'Looking for it'],
    ],
    [
      'its twin already wanted',
      failedAdd,
      { ...waiting, audioStatus: 'wanted' },
      [found, 'Not found yet'],
    ],
    [
      'its twin downloading',
      failedAdd,
      { ...waiting, audioStatus: 'grabbed' },
      [found, 'Downloading'],
    ],
    // OP1648 (D-11): a failed add keeps the miss count (0 with no miss), so its own count alone is enough.
    [
      'a failed add with no miss (the count alone), its twin waiting on it',
      addOnly,
      addOnlyWaiting,
      [found, found],
    ],
    [
      'the same, its twin waiting under another lookup key',
      addOnly,
      { ...addOnlyWaiting, mintBackoffKey: 'another key' },
      [found, 'Not found yet'],
    ],
    [
      'the same, parked',
      { ...addOnly, unroutableReason: 'wrong_volume' },
      addOnlyWaiting,
      ['Not found yet', 'Not found yet'],
    ],
    [
      'the same, a book LazyLibrarian listed once and lost',
      { ...addOnly, lastReconciledAt: now },
      addOnlyWaiting,
      ['Not found yet', 'Not found yet'],
    ],
    ['the same, its twin not waiting', addOnly, {}, [found, 'Looking for it']],
  ])('%s', async (_case, ebook, audiobook, expected) => {
    await addBookListItem({ db: t.db, userId, book });
    const rows = await requestListBook({ db: t.db, userId, workKey: book.workKey });
    if (Object.keys(ebook).length) await setRow(rows.ebook.id, ebook);
    if (Object.keys(audiobook).length) await setRow(rows.audiobook.id, audiobook);
    const states = (await getListBookStates({ db: t.db, userId, works: [book] }))[book.workKey]!;
    expect([states.ebook.label, states.audiobook.label]).toEqual(expected);
    const [view] = await getListRequestViews({ db: t.db, userId });
    expect([view!.formats.ebook.state.label, view!.formats.audiobook.state.label]).toEqual(
      expected,
    );
  });
  it('another person’s failed add for the same work leaves my labels alone', async () => {
    await addBookListItem({ db: t.db, userId, book });
    const mine = await requestListBook({ db: t.db, userId, workKey: book.workKey });
    const theirs = {
      ebook: await legacyRequest('ebook', otherId),
      audiobook: await legacyRequest('audiobook', otherId),
    };
    await setRow(theirs.ebook.id, failedAdd);
    await setRow(theirs.audiobook.id, waiting);
    // My audiobook backs off under the same key, but my ebook's add has not failed: mine is a plain miss.
    await setRow(mine.audiobook.id, waiting);
    const labelsOf = async (owner: string) => {
      const states = (await getListBookStates({ db: t.db, userId: owner, works: [book] }))[
        book.workKey
      ]!;
      const [view] = await getListRequestViews({ db: t.db, userId: owner });
      const read = [states.ebook.label, states.audiobook.label];
      expect([view!.formats.ebook.state.label, view!.formats.audiobook.state.label]).toEqual(read);
      return read;
    };
    expect(await labelsOf(userId)).toEqual(['Looking for it', 'Not found yet']);
    expect(await labelsOf(otherId)).toEqual([found, found]);
  });
});

// OP1648 (DESIGN-056 D-11): a failed add has its own count and is tried again sooner: the next run, 6 hours, 24 hours,
// then the Mint Backoff steps. Both formats share one add and one wait, and nobody adds the same book twice in a run.
describe('a failed add is tried again sooner (OP1648, D-11)', () => {
  const hour = 3_600_000;
  const day = 24 * hour;
  const grace = 600_000;
  const at = (ms: number, from: Date = now) => new Date(from.getTime() + ms);
  const found = 'Found, trying again';
  /** Both formats as older one-format requests, so the pass reaches the ebook first (and, later, another person's). */
  const ordered = async (owner = userId, days = 0) => {
    const made = (date: string) => ({ createdAt: at(days * day, new Date(date)) });
    await legacyRequest('ebook', owner, book, made('2026-12-20T10:00:00Z'));
    await legacyRequest('audiobook', owner, book, made('2026-12-21T10:00:00Z'));
  };
  const rowsOf = async (owner = userId) => {
    const rows = await getListRequests({ db: t.db, userId: owner });
    return {
      ebook: rows.find((r) => r.listFormat === 'ebook')!,
      audiobook: rows.find((r) => r.listFormat === 'audiobook')!,
    };
  };
  /** [mint_backoff_count, mint_backoff_until, list_add_failures] for [ebook, audiobook]. */
  const waits = async (owner = userId) => {
    const { ebook, audiobook } = await rowsOf(owner);
    return [ebook, audiobook].map((r) => [
      r.mintBackoffCount,
      r.mintBackoffUntil?.toISOString() ?? null,
      r.listAddFailures,
    ]);
  };
  const both = (...wait: unknown[]) => [wait, wait];
  /** [ebook, audiobook], read by both readers, which must agree. */
  const labels = async (owner = userId) => {
    const states = (await getListBookStates({ db: t.db, userId: owner, works: [book] }))[
      book.workKey
    ]!;
    const [view] = await getListRequestViews({ db: t.db, userId: owner });
    const read = [states.ebook.label, states.audiobook.label];
    expect([view!.formats.ebook.state.label, view!.formats.audiobook.state.label]).toEqual(read);
    return read;
  };
  const heldBack = (info: { mock: { calls: unknown[][] } }) =>
    info.mock.calls
      .filter(([message]) => message === 'goodreads-sync: list request held back')
      .map(([, fields]) => fields as Record<string, unknown>);
  const addsTheBook = (f: ReturnType<typeof fixture>) =>
    f.add.mockImplementation(async (id) => {
      f.snapshot.set(id, llBook({ bookId: id }));
      return 'true';
    });

  it.each<[number, number, number]>([
    [1, 0, 0],
    [2, 0, 6 * hour - grace],
    [3, 0, 24 * hour - grace],
    [4, 0, day],
    [5, 0, 3 * day],
    [6, 0, 7 * day],
    [7, 0, 30 * day],
    [8, 0, 30 * day],
    [4, 2, 7 * day],
    [5, 2, 30 * day],
    [4, 1, 3 * day],
  ])('listAddRetryAt: failure %i after %i misses waits %i ms', (failures, misses, wait) => {
    expect(listAddRetryAt(failures, misses, now)).toEqual(at(wait));
  });

  it.each<[number, number[]]>([
    [0, [0, 6 * hour - grace, 24 * hour - grace, day, 3 * day, 7 * day, 30 * day, 30 * day]],
    [2, [0, 6 * hour - grace, 24 * hour - grace, 7 * day, 30 * day, 30 * day]],
  ])(
    'with %i earlier misses: the next run, 6 hours, 24 hours, then the Mint Backoff steps; the miss count never moves',
    async (misses, gaps) => {
      await ordered();
      const f = fixture([]);
      f.add.mockResolvedValue('false');
      // The earlier misses: lookups that found nothing, each run after the last one's wait.
      f.gb.resolveVolume.mockResolvedValue(null);
      let run = now;
      for (let i = 0; i < misses; i++) {
        await runListBookRequests({ db: t.db, ...f, now: run });
        run = (await rowsOf()).ebook.mintBackoffUntil!;
      }
      expect((await rowsOf()).ebook.mintBackoffCount).toBe(misses);
      f.gb.resolveVolume.mockResolvedValue(volume);
      for (const [i, gap] of gaps.entries()) {
        await runListBookRequests({ db: t.db, ...f, now: run });
        expect(f.add).toHaveBeenCalledTimes(i + 1);
        expect(await waits()).toEqual(both(misses, at(gap, run).toISOString(), i + 1));
        // A run inside the wait adds nothing.
        if (gap > hour) {
          await runListBookRequests({ db: t.db, ...f, now: at(hour, run) });
          expect(f.add).toHaveBeenCalledTimes(i + 1);
        }
        run = at(Math.max(gap, hour), run);
      }
      // One lookup chose the book; every retry reused it.
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2 * misses + 1);
      expect(await labels()).toEqual([found, found]);
      expect(f.queue).not.toHaveBeenCalled();
    },
  );

  it.each(['false', 'ok', 'unusable read', 'throws'] as const)(
    'a failed add (%s) keeps the earlier miss, counts 1 and is tried at the next run',
    async (kind) => {
      await ordered();
      const f = fixture([]);
      // One earlier miss under the same key, so the count it keeps is visible.
      f.gb.resolveVolume.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      await runListBookRequests({ db: t.db, ...f, now });
      expect(await waits()).toEqual(both(1, at(day).toISOString(), 0));
      if (kind === 'throws') f.add.mockRejectedValue(new Error('fixture add failure'));
      else f.add.mockResolvedValue(kind === 'unusable read' ? 'true' : kind);
      let reads = 0;
      if (kind === 'unusable read')
        // 1: the run's snapshot, 2: the read before the add, 3: the read after it.
        f.get.mockImplementation(async () => (++reads === 3 ? new Map() : new Map(f.snapshot)));
      const run = at(day);
      const report = await runListBookRequests({ db: t.db, ...f, now: run });
      expect(report.failed).toBe(kind === 'throws' ? 1 : 0);
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(await waits()).toEqual(both(1, run.toISOString(), 1));
      expect(await labels()).toEqual([found, found]);
      f.add.mockImplementation(async (id) => {
        f.snapshot.set(id, llBook({ bookId: id }));
        return 'true';
      });
      f.get.mockImplementation(async () => new Map(f.snapshot));
      await runListBookRequests({ db: t.db, ...f, now: at(hour, run) });
      expect(f.add).toHaveBeenCalledTimes(2);
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(3);
      expect(await waits()).toEqual(both(0, null, 0));
    },
  );

  it('a run that starts a second before the 6 or the 24 hour mark still tries', async () => {
    await ordered();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    let run = at(hour);
    await runListBookRequests({ db: t.db, ...f, now: run });
    expect(f.add).toHaveBeenCalledTimes(2);
    run = at(6 * hour - 1000, run);
    await runListBookRequests({ db: t.db, ...f, now: run });
    expect(f.add).toHaveBeenCalledTimes(3);
    expect(await waits()).toEqual(both(0, at(24 * hour - grace, run).toISOString(), 3));
    run = at(24 * hour - 1000, run);
    await runListBookRequests({ db: t.db, ...f, now: run });
    expect(f.add).toHaveBeenCalledTimes(4);
    expect(await waits()).toEqual(both(0, at(day, run).toISOString(), 4));
  });

  it.each(['ebook', 'audiobook'] as const)(
    'the %s makes the failed add: both formats share one add and one wait in the same run, and a retry makes no lookup',
    async (adder) => {
      await ordered();
      const f = fixture([]);
      f.add.mockResolvedValue('false');
      // For the audiobook to make the add, the ebook's lookup fails first (not a miss), so the pass reaches the ebook
      // before the add it then waits on.
      if (adder === 'audiobook')
        f.gb.resolveVolume.mockRejectedValueOnce(new Error('fixture failure'));
      await runListBookRequests({ db: t.db, ...f, now });
      const lookups = adder === 'audiobook' ? 2 : 1;
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(lookups);
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(await waits()).toEqual(both(0, now.toISOString(), 1));
      const { ebook, audiobook } = await rowsOf();
      expect([ebook.mintBackoffKey, audiobook.mintBackoffKey]).toEqual([
        audiobook.mintBackoffKey,
        ebook.mintBackoffKey,
      ]);
      expect(ebook.mintBackoffKey).not.toBeNull();
      expect(await labels()).toEqual([found, found]);
      // The retry: whichever format the pass reaches first makes the one add, with the book already chosen.
      const retry = at(hour);
      await runListBookRequests({ db: t.db, ...f, now: retry });
      expect(f.add).toHaveBeenCalledTimes(2);
      expect(f.add).toHaveBeenLastCalledWith(volume.volumeId);
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(lookups);
      expect(await waits()).toEqual(both(0, at(6 * hour - grace, retry).toISOString(), 2));
      expect(await labels()).toEqual([found, found]);
      // It goes through: one add, two queues, one search, and both counts back to 0.
      addsTheBook(f);
      await runListBookRequests({ db: t.db, ...f, now: at(7 * hour) });
      expect(f.add).toHaveBeenCalledTimes(3);
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(lookups);
      expect(f.queue.mock.calls.map(([id, format]) => `${id} ${format}`).sort()).toEqual([
        `${volume.volumeId} audiobook`,
        `${volume.volumeId} ebook`,
      ]);
      expect(f.search).toHaveBeenCalledTimes(1);
      expect(await waits()).toEqual(both(0, null, 0));
      expect(await labels()).toEqual(['Looking for it', 'Looking for it']);
      // No Request Event names the count.
      for (const event of await t.db.select().from(bookRequestEvents))
        expect(Object.keys({ ...event.before, ...event.after })).not.toContain('list_add_failures');
    },
  );

  it('two people with the same book make one add per run, and each counts the failure', async () => {
    await ordered();
    await ordered(otherId, 2);
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    const info = vi.fn();
    await runListBookRequests({ db: t.db, ...f, now, logger: { info } });
    expect(f.add).toHaveBeenCalledExactlyOnceWith(volume.volumeId);
    for (const owner of [userId, otherId]) {
      expect(await waits(owner)).toEqual(both(0, now.toISOString(), 1));
      expect(await labels(owner)).toEqual([found, found]);
    }
    const theirs = await rowsOf(otherId);
    expect(heldBack(info)).toContainEqual({
      requestId: theirs.ebook.id,
      reason: 'll_add_failed_this_run',
      llBookId: volume.volumeId,
      listAddFailures: 1,
      nextTryAt: now.toISOString(),
    });
    for (const words of [book.title, book.authors[0]!, userId, otherId])
      expect(JSON.stringify(info.mock.calls)).not.toContain(words);
    const retry = at(hour);
    await runListBookRequests({ db: t.db, ...f, now: retry });
    expect(f.add).toHaveBeenCalledTimes(2);
    for (const owner of [userId, otherId])
      expect(await waits(owner)).toEqual(both(0, at(6 * hour - grace, retry).toISOString(), 2));
  });

  it('a book LazyLibrarian lists after a failed add is never added again; both formats go on with one search', async () => {
    await ordered();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    // Another job seated the book before the next run.
    f.snapshot.set(volume.volumeId, llBook());
    await runListBookRequests({ db: t.db, ...f, now: at(hour) });
    await runListBookRequests({ db: t.db, ...f, now: at(2 * hour) });
    expect(f.add).toHaveBeenCalledTimes(1);
    expect(f.queue).toHaveBeenCalledTimes(2);
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(await waits()).toEqual(both(0, null, 0));
    expect(await labels()).toEqual(['Looking for it', 'Looking for it']);
  });

  it('the quota gate stops a retry without counting it', async () => {
    await ordered();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    const before = await waits();
    const { tripGbQuotaBreaker } = await import('../src/gb-quota-breaker');
    await tripGbQuotaBreaker({ db: t.db, kind: 'daily', now: at(hour) });
    const info = vi.fn();
    await runListBookRequests({ db: t.db, ...f, now: at(hour), logger: { info } });
    expect(f.add).toHaveBeenCalledTimes(1);
    expect(await waits()).toEqual(before);
    expect(heldBack(info).map((fields) => fields.reason)).toContain('quota_blocks_add');
    expect(await labels()).toEqual([found, found]);
  });

  it('the count goes back to 0 when the book id changes: the English-edition switch, or a book named as another work', async () => {
    await ordered();
    const f = fixture([]);
    f.add.mockResolvedValue('false');
    await runListBookRequests({ db: t.db, ...f, now });
    const { switchRequestToEnglishEdition } = await import('../src/book-requests');
    expect(
      await switchRequestToEnglishEdition({
        db: t.db,
        requestId: (await rowsOf()).ebook.id,
        fromLlBookId: volume.volumeId,
        toLlBookId: 'english-edition',
        now: at(hour),
      }),
    ).toBe(true);
    expect((await rowsOf()).ebook).toMatchObject({
      llBookId: 'english-edition',
      listAddFailures: 0,
    });
    // The pass: LazyLibrarian now lists that book as another work. The book id is cleared, the count goes to 0, and
    // the format counts its first miss.
    f.snapshot.set(
      'english-edition',
      llBook({ bookId: 'english-edition', title: 'Some Other Book', author: 'Another Writer' }),
    );
    const run = at(2 * hour);
    await runListBookRequests({ db: t.db, ...f, now: run });
    expect((await rowsOf()).ebook).toMatchObject({
      llBookId: null,
      mintBackoffCount: 1,
      mintBackoffUntil: at(day, run),
      listAddFailures: 0,
    });
  });

  it('an add that throws still reports its own error when recording the failure fails too', async () => {
    await ordered();
    const f = fixture([]);
    f.add.mockImplementation(async () => {
      // The database now refuses any failed-add count, so recording it fails.
      await t.pool.query(
        'ALTER TABLE book_requests ADD CONSTRAINT fixture_no_add_failures CHECK (list_add_failures = 0)',
      );
      throw Object.assign(new Error('fixture add failure'), { status: 503 });
    });
    const error = vi.fn();
    try {
      const report = await runListBookRequests({ db: t.db, ...f, now, logger: { error } });
      expect(report).toMatchObject({ failed: 1 });
    } finally {
      await t.pool.query(
        'ALTER TABLE book_requests DROP CONSTRAINT IF EXISTS fixture_no_add_failures',
      );
    }
    expect(error).toHaveBeenCalledExactlyOnceWith(
      'goodreads-sync: list request failed; retained for the next run',
      {
        requestId: (await rowsOf()).ebook.id,
        reason: 'upstream_or_write_failure',
        failure: 'http_503',
      },
    );
    expect(await waits()).toEqual(both(0, null, 0));
  });

  describe('a lost book’s add back that throws (OP1649)', () => {
    const lost = async () => {
      await save();
      const f = fixture();
      await runListBookRequests({ db: t.db, ...f, now });
      f.snapshot.delete(volume.volumeId);
      f.queue.mockClear();
      f.search.mockClear();
      return f;
    };
    const failure = () => Object.assign(new Error('fixture add failure'), { status: 503 });

    it.each([
      ['throws', 'throws', 'throws'],
      ['throws', 'false', 'ok'],
      ['false', 'throws', 'false'],
    ])(
      'three due tries (%s, %s, %s) end recovery; hourly runs between make no add',
      async (...answers) => {
        const f = await lost();
        let run = at(2 * day);
        const error = vi.fn();
        for (const [i, answer] of answers.entries()) {
          if (answer === 'throws') f.add.mockRejectedValue(failure());
          else f.add.mockResolvedValue(answer);
          const report = await runListBookRequests({ db: t.db, ...f, now: run, logger: { error } });
          expect(report.failed).toBe(answer === 'throws' ? 1 : 0);
          expect(f.add).toHaveBeenCalledTimes(i + 1);
          const gap = [day, 3 * day, 7 * day][i]!;
          expect(await request()).toMatchObject({
            audioStatus: 'missing',
            mintBackoffCount: i + 1,
            mintBackoffUntil: at(gap, run),
            listAddFailures: 0,
            llRerequestFailures: i + 1,
            llRerequestFailedAt: run,
            llRerequestedAt: i === 2 ? run : null,
          });
          if (i < 2) {
            for (let elapsed = hour; elapsed < gap; elapsed += hour) {
              const waiting = await runListBookRequests({ db: t.db, ...f, now: at(elapsed, run) });
              expect(waiting.failed).toBe(0);
              expect(f.add).toHaveBeenCalledTimes(i + 1);
            }
            run = at(gap, run);
          }
        }
        for (const elapsed of [hour, day, 7 * day, 30 * day])
          await runListBookRequests({ db: t.db, ...f, now: at(elapsed, run) });
        expect(f.add).toHaveBeenCalledTimes(3);
        expect(error).toHaveBeenCalledTimes(answers.filter((a) => a === 'throws').length);
        expect(f.queue).not.toHaveBeenCalled();
        expect(f.search).not.toHaveBeenCalled();
        expect(await labels()).toEqual(['In your library', 'Not found yet']);
      },
    );

    it.each([
      ['ebook', 'before'],
      ['ebook', 'after'],
      ['audiobook', 'before'],
      ['audiobook', 'after'],
    ] as const)(
      'the %s goes first, another person %s: a throw shares exactly a refusal’s counts, wait and labels',
      async (first, when) => {
        const outcomes = [];
        const run = at(2 * day);
        for (const answer of ['false', 'throws']) {
          await t.db.delete(bookRequestEvents);
          await t.db.delete(bookRequests);
          for (const [i, format] of [first, otherOf(first)].entries())
            await legacyRequest(format, userId, book, {
              createdAt: at((-5 + i) * day),
              llBookId: volume.volumeId,
              lastReconciledAt: now,
              [statusKey(format)]: 'wanted',
            });
          await ordered(otherId, when === 'before' ? -10 : 10);
          const f = fixture([]);
          if (answer === 'throws') f.add.mockRejectedValue(failure());
          else f.add.mockResolvedValue(answer);
          const info = vi.fn(),
            error = vi.fn();
          const report = await runListBookRequests({
            db: t.db,
            ...f,
            now: run,
            logger: { info, error },
          });
          expect(f.add.mock.calls).toEqual([[volume.volumeId], [volume.volumeId]]);
          expect(report.failed).toBe(answer === 'throws' ? 2 : 0);
          expect(error).toHaveBeenCalledTimes(report.failed);
          const rows = await rowsOf();
          expect(rows[first]).toMatchObject({
            [statusKey(first)]: 'missing',
            llRerequestFailures: 1,
            llRerequestFailedAt: run,
            listAddFailures: 0,
          });
          // The twin shares only the Mint Backoff, as after a refusal; it made no re-request of its own.
          expect(rows[otherOf(first)].llRerequestFailures).toBe(0);
          expect(await waits()).toEqual(both(1, at(day, run).toISOString(), 0));
          expect(await waits(otherId)).toEqual(both(0, run.toISOString(), 1));
          expect(f.queue).not.toHaveBeenCalled();
          if (answer === 'throws')
            expect(heldBack(info).filter((fields) => fields.requestId === rows[first].id)).toEqual(
              [],
            );
          outcomes.push({
            own: await waits(),
            other: await waits(otherId),
            keys: [rows.ebook.mintBackoffKey, rows.audiobook.mintBackoffKey],
            ownLabels: await labels(),
            otherLabels: await labels(otherId),
          });
        }
        expect(outcomes[1]).toEqual(outcomes[0]);
      },
    );

    it('an add that seats the book and throws continues from the next snapshot, inside the wait, with no second add', async () => {
      const f = await lost();
      f.add.mockImplementation(async (id) => {
        f.snapshot.set(id, llBook({ bookId: id }));
        throw failure();
      });
      const run = at(2 * day);
      expect((await runListBookRequests({ db: t.db, ...f, now: run })).failed).toBe(1);
      expect(await request()).toMatchObject({
        llRerequestFailures: 1,
        mintBackoffUntil: at(day, run),
      });
      expect(f.queue).not.toHaveBeenCalled();
      const next = at(hour, run);
      expect((await runListBookRequests({ db: t.db, ...f, now: next })).failed).toBe(0);
      expect(await request()).toMatchObject({
        audioStatus: 'wanted',
        lastReconciledAt: next,
        mintBackoffCount: 0,
        mintBackoffUntil: null,
        listAddFailures: 0,
      });
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(f.queue).toHaveBeenCalledExactlyOnceWith(volume.volumeId, 'audiobook');
      expect(f.search).not.toHaveBeenCalled();
    });

    it.each(['wait', 'count'] as const)(
      'recording the %s fails: the attempted record never replaces the original add error',
      async (stage) => {
        await ordered();
        const f = fixture();
        await runListBookRequests({ db: t.db, ...f, now });
        f.snapshot.delete(volume.volumeId);
        const writers = await import('../src/book-request-events');
        const writes = vi.spyOn(writers, 'updateBookRequests');
        f.add.mockImplementation(async () => {
          await t.pool.query(
            stage === 'wait'
              ? 'ALTER TABLE book_requests ADD CONSTRAINT fixture_no_recovery CHECK (mint_backoff_count = 0)'
              : 'ALTER TABLE book_requests ADD CONSTRAINT fixture_no_recovery CHECK (ll_rerequest_failures = 0)',
          );
          throw failure();
        });
        const error = vi.fn(),
          info = vi.fn();
        try {
          const report = await runListBookRequests({
            db: t.db,
            ...f,
            now: at(2 * day),
            logger: { error, info },
          });
          expect(report.failed).toBe(1);
          expect(writes).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
              reason: stage === 'wait' ? 'list_lookup_missed' : 'll_rerequest',
            }),
            expect.anything(),
            expect.objectContaining(
              stage === 'wait' ? { mintBackoffCount: 1 } : { llRerequestFailures: 1 },
            ),
          );
          const row = (await rowsOf()).ebook;
          expect(error).toHaveBeenCalledExactlyOnceWith(
            'goodreads-sync: list request failed; retained for the next run',
            { requestId: row.id, reason: 'upstream_or_write_failure', failure: 'http_503' },
          );
          expect(heldBack(info).filter((fields) => fields.requestId === row.id)).toEqual([]);
          expect(row).toMatchObject({
            llRerequestFailures: 0,
            llRerequestFailedAt: null,
            llRerequestedAt: null,
            listAddFailures: 0,
          });
          // If miss() committed before the counter write failed, the in-memory row must keep its wait so the twin
          // takes it on in this run, just as after an answered failure whose counter write fails.
          expect(await waits()).toEqual(
            stage === 'wait' ? both(0, null, 0) : both(1, at(3 * day).toISOString(), 0),
          );
        } finally {
          writes.mockRestore();
          await t.pool.query(
            'ALTER TABLE book_requests DROP CONSTRAINT IF EXISTS fixture_no_recovery',
          );
        }
      },
    );

    it.each(['read before', 'read after', 'queue', 'database', 'pace'] as const)(
      'a later %s error adds no re-request failure',
      async (stage) => {
        const f = await lost();
        const add = f.add.getMockImplementation()!;
        f.add.mockRejectedValue(failure());
        const run = at(2 * day);
        await runListBookRequests({ db: t.db, ...f, now: run });
        expect((await request()).llRerequestFailures).toBe(1);
        f.add.mockImplementation(add);
        let reads = 0;
        if (stage === 'read before' || stage === 'read after')
          f.get.mockImplementation(async () => {
            if (++reads === (stage === 'read before' ? 2 : 3))
              throw new Error('fixture read failure');
            return new Map(f.snapshot);
          });
        if (stage === 'queue') f.queue.mockRejectedValue(new Error('fixture queue failure'));
        if (stage === 'pace') f.pacer.mockRejectedValue(new Error('fixture pace failure'));
        if (stage === 'database') {
          f.add.mockResolvedValue('false');
          await t.pool.query(
            'ALTER TABLE book_requests ADD CONSTRAINT fixture_no_more_misses CHECK (mint_backoff_count <= 1)',
          );
        }
        try {
          await runListBookRequests({ db: t.db, ...f, now: at(day, run) });
          expect(await request()).toMatchObject({
            llRerequestFailures: 1,
            llRerequestFailedAt: run,
            llRerequestedAt: null,
            listAddFailures: 0,
            // An unusable post-add snapshot still takes miss(), without counting a re-request failure.
            mintBackoffCount: stage === 'read after' ? 2 : stage === 'queue' ? 0 : 1,
          });
        } finally {
          if (stage === 'database')
            await t.pool.query(
              'ALTER TABLE book_requests DROP CONSTRAINT IF EXISTS fixture_no_more_misses',
            );
        }
      },
    );
  });

  describe('what a failed add leaves alone', () => {
    type Insert = Partial<typeof bookRequests.$inferInsert>;
    const key = mintBackoffKey({
      title: book.title,
      author: book.authors.join(', '),
      isbn: book.edition!.isbn13,
    });
    const backoff = (r: typeof bookRequests.$inferSelect) => ({
      mintBackoffCount: r.mintBackoffCount,
      mintBackoffUntil: r.mintBackoffUntil,
      mintBackoffKey: r.mintBackoffKey,
      listAddFailures: r.listAddFailures,
    });
    /** Its own failed add of another book, waiting for its third try. */
    const ownWait = {
      llBookId: 'ebook-edition',
      mintBackoffCount: 0,
      mintBackoffUntil: at(5 * hour),
      mintBackoffKey: key,
      listAddFailures: 2,
    };
    // The ebook is the twin; the audiobook makes the failed add. `first` says which the pass reaches first.
    it.each<[string, 'first' | 'second', () => Promise<[Insert, Insert]>]>([
      ['with its own book id', 'first', async () => [ownWait, { llBookId: volume.volumeId }]],
      ['with its own book id', 'second', async () => [ownWait, { llBookId: volume.volumeId }]],
      [
        'parked',
        'first',
        async () => [{ llBookId: volume.volumeId, unroutableReason: 'wrong_volume' }, {}],
      ],
      [
        'parked',
        'second',
        async () => [{ llBookId: volume.volumeId, unroutableReason: 'wrong_volume' }, {}],
      ],
      [
        'landed in an earlier run',
        'first',
        async () => {
          const copy = await holdInLibrary('ebook');
          return [
            { ebookStatus: 'landed', matchedBooksItemId: copy.id, lastReconciledAt: at(-day) },
            {},
          ];
        },
      ],
      [
        'landed in an earlier run',
        'second',
        async () => {
          const copy = await holdInLibrary('ebook');
          return [
            { ebookStatus: 'landed', matchedBooksItemId: copy.id, lastReconciledAt: at(-day) },
            {},
          ];
        },
      ],
      [
        // LazyLibrarian lost its book an hour ago, inside the day's grace, so it is not yet settled.
        'wanted',
        'first',
        async () => [
          { ebookStatus: 'wanted', llBookId: volume.volumeId, lastReconciledAt: at(-hour) },
          {},
        ],
      ],
    ])(
      'a twin %s, reached %s, takes on nothing from the other format’s failed add',
      async (_state, order, rows) => {
        const [ebook, audiobook] = await rows();
        const made = (date: string) => ({ createdAt: new Date(date) });
        await legacyRequest('ebook', userId, book, {
          ...made(order === 'first' ? '2026-12-20T10:00:00Z' : '2026-12-22T10:00:00Z'),
          ...ebook,
        });
        await legacyRequest('audiobook', userId, book, {
          ...made('2026-12-21T10:00:00Z'),
          ...audiobook,
        });
        const before = (await rowsOf()).ebook;
        const f = fixture([]);
        f.add.mockResolvedValue('false');
        await runListBookRequests({ db: t.db, ...f, now });
        expect(f.add).toHaveBeenCalledExactlyOnceWith(volume.volumeId);
        const after = await rowsOf();
        expect(backoff(after.audiobook)).toEqual({
          mintBackoffCount: 0,
          mintBackoffUntil: now,
          mintBackoffKey: key,
          listAddFailures: 1,
        });
        expect(backoff(after.ebook)).toEqual(backoff(before));
        expect(after.ebook).toMatchObject({
          llBookId: before.llBookId,
          ebookStatus: before.ebookStatus,
          unroutableReason: before.unroutableReason,
        });
      },
    );

    it.each(['first', 'second'] as const)(
      'a twin that lands from the library in the same run, reached %s, takes on nothing',
      async (order) => {
        await holdInLibrary('ebook');
        const made = (date: string) => ({ createdAt: new Date(date) });
        await legacyRequest(
          'ebook',
          userId,
          book,
          made(order === 'first' ? '2026-12-20T10:00:00Z' : '2026-12-22T10:00:00Z'),
        );
        await legacyRequest('audiobook', userId, book, made('2026-12-21T10:00:00Z'));
        const f = fixture([]);
        f.add.mockResolvedValue('false');
        await runListBookRequests({ db: t.db, ...f, now });
        expect(f.add).toHaveBeenCalledTimes(1);
        const after = await rowsOf();
        expect(after.audiobook).toMatchObject({ mintBackoffUntil: now, listAddFailures: 1 });
        expect(after.ebook.ebookStatus).toBe('landed');
        expect(backoff(after.ebook)).toEqual({
          mintBackoffCount: 0,
          mintBackoffUntil: null,
          mintBackoffKey: null,
          listAddFailures: 0,
        });
      },
    );

    it('a format that took on its twin’s failed-add count starts at 0 when its own lookup chooses a book', async () => {
      await ordered();
      const f = fixture([]);
      f.add.mockResolvedValue('false');
      await runListBookRequests({ db: t.db, ...f, now });
      expect(await waits()).toEqual(both(0, now.toISOString(), 1));
      expect((await rowsOf()).audiobook.llBookId).toBeNull();
      // Staff park the ebook, so the audiobook has no twin's book to take and looks for its own.
      const { ebook } = await rowsOf();
      await t.db.transaction((tx) =>
        updateBookRequests(
          tx,
          { writer: 'fixture', reason: 'll_reconciled' },
          eq(bookRequests.id, ebook.id),
          { unroutableReason: 'wrong_volume' },
        ),
      );
      const run = at(hour);
      await runListBookRequests({ db: t.db, ...f, now: run });
      expect(f.gb.resolveVolume).toHaveBeenCalledTimes(2);
      expect(f.add).toHaveBeenCalledTimes(2);
      // Its own add of that book fails: the first failure, tried at the next run.
      expect((await rowsOf()).audiobook).toMatchObject({
        llBookId: volume.volumeId,
        mintBackoffCount: 0,
        mintBackoffUntil: run,
        listAddFailures: 1,
      });
    });

    it('a count kept through a library copy is 0 once the lost book is found under another id', async () => {
      await save();
      const f = fixture([]);
      f.add.mockResolvedValue('false');
      await runListBookRequests({ db: t.db, ...f, now });
      expect(await request()).toMatchObject({ llBookId: volume.volumeId, listAddFailures: 1 });
      // The library gets the audiobook: it lands, and keeps its count.
      const copy = await holdInLibrary('audiobook');
      await runListBookRequests({ db: t.db, ...f, now: at(hour) });
      expect(await request()).toMatchObject({
        audioStatus: 'landed',
        lastReconciledAt: at(hour),
        listAddFailures: 1,
      });
      // The copy goes away, and LazyLibrarian now lists the same book under another id.
      await t.db.update(booksItems).set({ deletedAt: now }).where(eq(booksItems.id, copy.id));
      f.snapshot.set('court-two-alt', llBook({ bookId: 'court-two-alt' }));
      const run = at(2 * hour);
      await runListBookRequests({ db: t.db, ...f, now: run });
      expect(await request()).toMatchObject({
        llBookId: 'court-two-alt',
        audioStatus: 'wanted',
        llRerequestedAt: run,
        mintBackoffCount: 0,
        listAddFailures: 0,
      });
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(f.queue).toHaveBeenCalledExactlyOnceWith('court-two-alt', 'audiobook');
    });

    it('a lost book whose add back throws counts a re-request and waits, with list_add_failures still 0 (OP1649)', async () => {
      await save();
      const f = fixture();
      await runListBookRequests({ db: t.db, ...f, now });
      expect(await request()).toMatchObject({ audioStatus: 'wanted' });
      f.snapshot.delete(volume.volumeId);
      f.add.mockRejectedValue(Object.assign(new Error('fixture add failure'), { status: 503 }));
      const run = at(2 * day);
      const report = await runListBookRequests({ db: t.db, ...f, now: run });
      expect(report.failed).toBe(1);
      expect(f.add).toHaveBeenCalledTimes(1);
      expect(await request()).toMatchObject({
        llBookId: volume.volumeId,
        audioStatus: 'missing',
        mintBackoffCount: 1,
        mintBackoffUntil: at(day, run),
        mintBackoffKey: mintBackoffKey({
          title: book.title,
          author: book.authors.join(', '),
          isbn: book.edition!.isbn13,
        }),
        listAddFailures: 0,
        llRerequestFailures: 1,
        llRerequestFailedAt: run,
        llRerequestedAt: null,
      });
      // OP1649: the next hour's run waits, just as it does after an answered failure.
      await runListBookRequests({ db: t.db, ...f, now: at(hour, run) });
      expect(f.add).toHaveBeenCalledTimes(1);
    });

    it.each(['before', 'after'] as const)(
      'another person’s failed first add %s a lost book: two adds, and each keeps its own rule',
      async (when) => {
        await ordered();
        const f = fixture();
        await runListBookRequests({ db: t.db, ...f, now });
        expect(await rowsOf()).toMatchObject({
          ebook: { ebookStatus: 'wanted' },
          audiobook: { audioStatus: 'wanted' },
        });
        // The other person asks for the same book; LazyLibrarian loses it, and every add is refused.
        await ordered(otherId, when === 'before' ? -5 : 5);
        f.snapshot.delete(volume.volumeId);
        f.add.mockResolvedValue('false');
        const run = at(2 * day);
        await runListBookRequests({ db: t.db, ...f, now: run });
        expect(f.add.mock.calls).toEqual([[volume.volumeId], [volume.volumeId]]);
        // The lost book: the Mint Backoff as before and its own limit, no failed-add count.
        expect((await rowsOf()).ebook).toMatchObject({
          ebookStatus: 'missing',
          llRerequestFailures: 1,
          llRerequestFailedAt: run,
        });
        expect(await waits()).toEqual(both(1, at(day, run).toISOString(), 0));
        // The other person's first add: one failed add, tried at the next run.
        expect(await waits(otherId)).toEqual(both(0, run.toISOString(), 1));
      },
    );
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

describe('OP1567: the English lookup walks real Google Books answers to the exact edition', () => {
  const dune = capturedWork('Dune');
  const duneBook: BookListCandidate = {
    ...book,
    title: dune.title,
    authors: dune.authors,
    edition: null,
  };
  const replayClient = (fetchImpl: typeof fetch) =>
    new GoogleBooksClient({
      baseUrl: 'http://fixture.invalid/books/v1',
      apiKey: 'fixture',
      retries: 0,
      fetchImpl,
    });

  it('a Dune request resolves to "Dune", ranked after "Dune (Movie Tie-In)" in the same answer', async () => {
    await addBookListItem({ db: t.db, userId, book: duneBook });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    const f = fixture([llBook({ bookId: '74t50gEACAAJ', title: 'Dune', author: 'Frank Herbert' })]);
    const { fetchImpl, calls } = replayFetch(dune);
    await runListBookRequests({ db: t.db, ...f, gb: replayClient(fetchImpl), now });
    const rows = await getListRequests({ db: t.db, userId });
    expect(rows.map((r) => r.llBookId)).toEqual(['74t50gEACAAJ', '74t50gEACAAJ']);
    expect(rows.every((r) => r.mintBackoffCount === 0)).toBe(true);
    // The plain top hit is the tie-in (confirmed, refused), then one English search and one confirm; the second
    // format reuses the book the first found.
    expect(calls).toEqual([
      'search intitle:Dune+inauthor:Frank Herbert',
      'volume q_5WzQEACAAJ',
      'search en intitle:Dune+inauthor:Frank Herbert',
      'volume 74t50gEACAAJ',
    ]);
    expect(f.queue.mock.calls.map(([id, format]) => `${id} ${format}`).sort()).toEqual([
      '74t50gEACAAJ audiobook',
      '74t50gEACAAJ ebook',
    ]);
  });

  it('the shared English-edition pass switches a list row on a foreign edition to "Dune"', async () => {
    await addBookListItem({ db: t.db, userId, book: duneBook });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    await t.db.transaction((tx) =>
      updateBookRequests(
        tx,
        { writer: 'fixture', reason: 'll_reconciled' },
        eq(bookRequests.listWorkKey, book.workKey),
        { llBookId: 'foreign' },
      ),
    );
    const { fetchImpl, calls } = replayFetch(dune);
    const { runEnglishEditionPass } = await import('../src/english-edition');
    const report = await runEnglishEditionPass({
      db: t.db,
      now,
      snapshot: new Map([
        ['foreign', llBook({ bookId: 'foreign', title: 'Dune', author: 'Frank Herbert', language: 'fr' })],
      ]),
      resolver: { gb: replayClient(fetchImpl), consumer: 'goodreads' },
    });
    // One lookup for the two formats of the one request: the identical list row reuses its answer.
    expect(report).toMatchObject({ looked: 1, reused: 1, switched: 2, parked: 0 });
    expect((await getListRequests({ db: t.db, userId })).map((r) => r.llBookId)).toEqual([
      '74t50gEACAAJ',
      '74t50gEACAAJ',
    ]);
    expect(calls).toEqual(['search en intitle:Dune+inauthor:Frank Herbert', 'volume 74t50gEACAAJ']);
  });

  it.each([
    ['the tie-in, then "Shogun (Part 1)"', ['shogun-tie-in', 'shogun-part-1', 'shogun']],
    ['"Shogun (Part 1)" as the top hit of the first lookup', ['shogun-part-1', 'shogun-tie-in', 'shogun']],
  ])('a Shogun request resolves past %s to the whole book', async (_name, order) => {
    // Constructed hits (the review's case); LazyLibrarian could hold either, so the wrong one would be queued at once.
    const shogunHit = (id: string, title: string) => ({
      id,
      title,
      authors: ['James Clavell'],
      language: 'en',
      categories: ['Fiction'],
    });
    const tieIn = shogunHit('shogun-tie-in', 'Shogun (Movie Tie-In)');
    const partOne = shogunHit('shogun-part-1', 'Shogun (Part 1)');
    const whole = shogunHit('shogun', 'Shogun');
    const hits = order.map((id) => [tieIn, partOne, whole].find((h) => h.id === id)!);
    await addBookListItem({
      db: t.db,
      userId,
      book: { ...duneBook, title: 'Shogun', authors: ['James Clavell'] },
    });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    const f = fixture([
      llBook({ bookId: 'shogun-part-1', title: 'Shogun (Part 1)', author: 'James Clavell' }),
      llBook({ bookId: 'shogun', title: 'Shogun', author: 'James Clavell' }),
    ]);
    const { fetchImpl, calls } = replayFetch({
      title: 'Shogun',
      author: 'James Clavell',
      authors: ['James Clavell'],
      plain: hits,
      english: hits,
    });
    await runListBookRequests({ db: t.db, ...f, gb: replayClient(fetchImpl), now });
    const rows = await getListRequests({ db: t.db, userId });
    expect(rows.map((r) => r.llBookId)).toEqual(['shogun', 'shogun']);
    expect(calls).toEqual([
      'search intitle:Shogun+inauthor:James Clavell',
      `volume ${order[0]}`,
      'search en intitle:Shogun+inauthor:James Clavell',
      'volume shogun',
    ]);
    expect(f.queue.mock.calls.map(([id, format]) => `${id} ${format}`).sort()).toEqual([
      'shogun audiobook',
      'shogun ebook',
    ]);
  });

  it('a Watchmen request stays refused when the only other hit after a comic edition is a sparse record', async () => {
    // Constructed hits (the review's case): the comic edition is skipped by the list check, the sparse one is not.
    const deluxe = {
      id: 'watchmen-deluxe',
      title: 'Watchmen (Deluxe Edition)',
      authors: ['Alan Moore'],
      language: 'en',
      categories: ['Comics & Graphic Novels'],
    };
    const sparse = { id: 'watchmen-sparse', title: 'Watchmen', authors: ['Alan Moore'], language: 'en' };
    await addBookListItem({
      db: t.db,
      userId,
      book: { ...duneBook, title: 'Watchmen', authors: ['Alan Moore'] },
    });
    await requestListBook({ db: t.db, userId, workKey: book.workKey });
    // LazyLibrarian could hold the sparse record, so taking it would queue it at once.
    const f = fixture([llBook({ bookId: 'watchmen-sparse', title: 'Watchmen', author: 'Alan Moore' })]);
    const { fetchImpl, calls } = replayFetch({
      title: 'Watchmen',
      author: 'Alan Moore',
      authors: ['Alan Moore'],
      plain: [deluxe, sparse],
      english: [deluxe, sparse],
    });
    await runListBookRequests({ db: t.db, ...f, gb: replayClient(fetchImpl), now });
    const rows = await getListRequests({ db: t.db, userId });
    expect(rows.map((r) => [r.llBookId, r.mintBackoffCount])).toEqual([
      [null, 1],
      [null, 1],
    ]);
    expect(calls).toEqual([
      'search intitle:Watchmen+inauthor:Alan Moore',
      'volume watchmen-deluxe',
      'search en intitle:Watchmen+inauthor:Alan Moore',
      'volume watchmen-sparse',
    ]);
    expect(f.add).not.toHaveBeenCalled();
    expect(f.queue).not.toHaveBeenCalled();
  });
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
  await addBookListItem({ db: t.db, userId, book });
  await requestListBook({ db: t.db, userId, workKey: book.workKey });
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
