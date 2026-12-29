// ADR-127 / DESIGN-056 D-07, D-09 (PLAN-092 S3) — the bookLists router. Fixtures only: the Open Library client is a
// stub, and nothing here reaches Google Books or LazyLibrarian.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bookRequests, booksItems, bookSearchCache, rateLimit } from '@hnet/db/schema';
import { insertBookRequest, syncBooks } from '@hnet/domain';
import {
  OpenLibraryHttpError,
  OpenLibraryTimeoutError,
  type BookCandidate,
  type BookSearchQuery,
} from '@hnet/openlibrary';
import { eq } from 'drizzle-orm';
import {
  bootMigratedDb,
  caller,
  createUser,
  makeCtx,
  sessionUser,
  type Caller,
  type TestDb,
} from './helpers';

const book: BookCandidate = {
  workKey: 'OL100W',
  title: 'The Paper Moon',
  authors: ['Alex Example', 'Blair Example'],
  firstPublishYear: 2001,
  coverId: 100,
  languages: ['eng'],
  edition: { key: 'OL101M', title: 'The Paper Moon', isbn13: '9780306406157', language: 'eng' },
};
const held: BookCandidate = {
  ...book,
  workKey: 'OL400W',
  title: 'The Held Lantern',
  authors: ['Casey Example'],
  edition: null,
};
const french: BookCandidate = {
  ...book,
  workKey: 'OL300W',
  title: 'La lune',
  languages: ['fre'],
  coverId: null,
  edition: null,
};

let t: TestDb;
let one: Caller, two: Caller, admin: Caller, reader: Caller, outsider: Caller, anonymous: Caller;
let oneId: string, readerId: string;
let answer: () => Promise<BookCandidate[]>;
let calls: BookSearchQuery[];

const refusal = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    const { code, message } = error as { code: string; message: string };
    return { code, message };
  }
  return { code: 'NO_ERROR', message: '' };
};
const codeOf = async (run: () => Promise<unknown>) => (await refusal(run)).code;

const as = (user: Parameters<typeof makeCtx>[1]) =>
  caller({
    ...makeCtx(t.db, user),
    openLibrary: {
      search: (query) => {
        calls.push(query);
        return answer();
      },
    },
  });
const rowsOf = (userId: string) =>
  t.db.select().from(bookRequests).where(eq(bookRequests.listUserId, userId));

beforeAll(async () => {
  t = await bootMigratedDb();
});
afterAll(() => t.stop());
beforeEach(async () => {
  calls = [];
  answer = () => Promise.resolve([book, french]);
  await t.db.delete(bookSearchCache);
  await t.db.delete(rateLimit);
  // Fresh people each time, so no test needs to clear another's rows.
  const first = await createUser(t.db);
  oneId = first.id;
  one = as(sessionUser(first, { integrations: 'read_only', books: 'read_only' }));
  two = as(sessionUser(await createUser(t.db), { integrations: 'edit', books: 'read_only' }));
  const readerUser = await createUser(t.db);
  readerId = readerUser.id;
  reader = as(sessionUser(readerUser, { integrations: 'read_only', books: 'disabled' }));
  outsider = as(sessionUser(await createUser(t.db), { integrations: 'disabled', books: 'edit' }));
  admin = as(sessionUser(await createUser(t.db, { admin: true })));
  anonymous = as(null);
});

describe('bookLists access', () => {
  it('refuses every procedure without a session or the integrations section, before any outside call', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const every = (c: Caller) => [
      () => c.bookLists.search({ mode: 'title', title: 'paper moon' }),
      () => c.bookLists.lists(),
      () => c.bookLists.list({ listId: id }),
      () => c.bookLists.createList({ name: 'Mine' }),
      () => c.bookLists.renameList({ listId: id, name: 'Mine' }),
      () => c.bookLists.deleteList({ listId: id }),
      () => c.bookLists.addItem({ book }),
      () => c.bookLists.removeItem({ itemId: id }),
      () => c.bookLists.request({ workKey: book.workKey }),
      () => c.bookLists.requests(),
    ];
    for (const run of every(anonymous)) expect(await codeOf(run)).toBe('UNAUTHORIZED');
    for (const run of every(outsider)) expect(await codeOf(run)).toBe('FORBIDDEN');
    expect(calls).toEqual([]);
  });

  it('keeps lists, items and requests private between people, an admin included', async () => {
    const saved = await one.bookLists.addItem({ book });
    await one.bookLists.request({ workKey: book.workKey });
    for (const other of [two, admin]) {
      expect(await other.bookLists.lists()).toEqual([]);
      expect(await other.bookLists.requests()).toEqual([]);
      for (const run of [
        () => other.bookLists.list({ listId: saved.listId }),
        () => other.bookLists.renameList({ listId: saved.listId, name: 'Taken' }),
        () => other.bookLists.deleteList({ listId: saved.listId }),
        () => other.bookLists.addItem({ listId: saved.listId, book: french }),
        () => other.bookLists.removeItem({ itemId: saved.itemId }),
        () => other.bookLists.request({ workKey: book.workKey }),
      ])
        expect(await codeOf(run)).toBe('NOT_FOUND');
      const found = await other.bookLists.search({ mode: 'title', title: 'paper moon' });
      expect(found.outcome === 'ok' && found.books[0]!.states).toEqual({
        ebook: { label: null, libraryItemId: null },
        audiobook: { label: null, libraryItemId: null },
      });
    }
    const list = await one.bookLists.list({ listId: saved.listId });
    expect(list).toMatchObject({ name: 'Want to read', items: [{ itemId: saved.itemId }] });
  });
});

describe('bookLists.search', () => {
  it('passes title and author through and returns covers, states and whether English is known', async () => {
    const found = await one.bookLists.search({
      mode: 'title',
      title: ' Paper  Moon ',
      author: 'Example',
    });
    expect(calls).toEqual([{ mode: 'title', title: 'paper moon', author: 'example' }]);
    expect(found).toMatchObject({
      outcome: 'ok',
      stale: false,
      books: [
        {
          book,
          coverUrl: 'https://covers.openlibrary.org/b/id/100-M.jpg',
          requestable: true,
          states: { ebook: { label: null }, audiobook: { label: null } },
        },
        { coverUrl: null, requestable: false },
      ],
    });
    expect(await rowsOf(oneId)).toEqual([]);
  });

  it.each([
    ['429', () => new OpenLibraryHttpError(429, 2)],
    ['a timeout', () => new OpenLibraryTimeoutError()],
  ])('answers unavailable on %s while lists and requests keep working', async (_, failure) => {
    answer = () => Promise.reject(failure());
    expect(await one.bookLists.search({ mode: 'any', text: 'paper moon' })).toMatchObject({
      outcome: 'unavailable',
    });
    const { listId } = await one.bookLists.addItem({ book });
    await one.bookLists.request({ workKey: book.workKey });
    expect((await one.bookLists.list({ listId })).items).toHaveLength(1);
    expect(await one.bookLists.requests()).toHaveLength(1);
  });

  it('tells nothing found apart from unavailable, and explains a mistyped ISBN without a call', async () => {
    answer = () => Promise.resolve([]);
    expect(await one.bookLists.search({ mode: 'any', text: 'no such book' })).toEqual({
      outcome: 'ok',
      stale: false,
      books: [],
    });
    calls = [];
    expect(
      await refusal(() => one.bookLists.search({ mode: 'isbn', isbn: '9780306406158' })),
    ).toEqual({ code: 'BAD_REQUEST', message: 'Invalid ISBN' });
    expect(calls).toEqual([]);
  });
});

describe('bookLists lists and items', () => {
  it('creates, renames and deletes, and says so when a name is taken', async () => {
    const list = await one.bookLists.createList({ name: ' Beach ' });
    expect(list.name).toBe('Beach');
    const taken = {
      code: 'UNPROCESSABLE_CONTENT',
      message: 'You already have a list with that name.',
    };
    expect(await refusal(() => one.bookLists.createList({ name: 'beach' }))).toEqual(taken);
    const other = await one.bookLists.createList({ name: 'Winter' });
    expect(
      await refusal(() => one.bookLists.renameList({ listId: other.id, name: 'BEACH' })),
    ).toEqual(taken);
    expect(await codeOf(() => one.bookLists.createList({ name: '  ' }))).toBe(
      'UNPROCESSABLE_CONTENT',
    );
    expect(await two.bookLists.createList({ name: 'Beach' })).toMatchObject({ name: 'Beach' });
    await one.bookLists.renameList({ listId: other.id, name: 'Snow days' });
    await one.bookLists.deleteList({ listId: list.id });
    expect(await one.bookLists.lists()).toEqual([
      { id: other.id, name: 'Snow days', workKeys: [] },
    ]);
  });

  it('saves once, saves nothing but the book, and never starts a request', async () => {
    const first = await one.bookLists.addItem({ book: { ...book, extra: 'dropped' } as never });
    expect(await one.bookLists.addItem({ book })).toEqual(first);
    expect(await one.bookLists.lists()).toEqual([
      { id: first.listId, name: 'Want to read', workKeys: [book.workKey] },
    ]);
    expect((await one.bookLists.list({ listId: first.listId })).items[0]!.book).toEqual(book);
    expect(await rowsOf(oneId)).toEqual([]);
  });

  it('refuses a snapshot the database could not hold', async () => {
    for (const title of ['x'.repeat(1_001), 'nul \0 byte'])
      expect(await codeOf(() => one.bookLists.addItem({ book: { ...book, title } }))).toBe(
        'BAD_REQUEST',
      );
  });
});

describe('bookLists.request', () => {
  const both = { label: 'Looking for it', libraryItemId: null };
  it('needs a saved book, asks for both formats, and keeps two rows through repeats', async () => {
    const press = () => one.bookLists.request({ workKey: book.workKey });
    expect(await codeOf(press)).toBe('NOT_FOUND');
    const { listId } = await one.bookLists.addItem({ book });
    const [a, b] = await Promise.all([press(), press()]);
    expect([b, await press()]).toEqual([a, a]);
    const rows = await rowsOf(oneId);
    expect(rows.map((row) => row.listFormat).sort()).toEqual(['audiobook', 'ebook']);
    expect(rows.map((row) => row.id).sort()).toEqual(
      [a.requestIds.ebook, a.requestIds.audiobook].sort(),
    );
    const [item] = (await one.bookLists.list({ listId })).items;
    expect(item!.states).toEqual({ ebook: both, audiobook: both });
  });

  it('a page from before both formats were always asked for still works, and asks for both', async () => {
    await one.bookLists.addItem({ book });
    const old = await one.bookLists.request({ workKey: book.workKey, format: 'audiobook' });
    expect(await one.bookLists.request({ workKey: book.workKey, format: 'ebook' })).toEqual(old);
    expect((await rowsOf(oneId)).map((row) => row.listFormat).sort()).toEqual([
      'audiobook',
      'ebook',
    ]);
    expect(
      await codeOf(() =>
        one.bookLists.request({ workKey: book.workKey, format: 'comic' as never }),
      ),
    ).toBe('BAD_REQUEST');
  });

  it('refuses a work with no known English edition, in words', async () => {
    await one.bookLists.addItem({ book: french });
    const { code, message } = await refusal(() =>
      one.bookLists.request({ workKey: french.workKey }),
    );
    expect(code).toBe('UNPROCESSABLE_CONTENT');
    expect(message).toContain('Only English books');
    expect(await rowsOf(oneId)).toEqual([]);
  });

  it('my requests: one entry per book with both formats, kept after the book leaves the list', async () => {
    const { itemId, listId } = await one.bookLists.addItem({ book });
    await one.bookLists.request({ workKey: book.workKey });
    await one.bookLists.request({ workKey: book.workKey });
    await one.bookLists.removeItem({ itemId });
    await one.bookLists.deleteList({ listId });
    expect(await one.bookLists.requests()).toEqual([
      {
        workKey: book.workKey,
        title: book.title,
        authors: book.authors,
        coverUrl: 'https://covers.openlibrary.org/b/id/100-M.jpg',
        requestedAt: expect.any(String),
        formats: {
          ebook: { requested: true, ...both },
          audiobook: { requested: true, ...both },
        },
      },
    ]);
  });

  it('two people asking for the same work each see only their own', async () => {
    await one.bookLists.addItem({ book });
    await one.bookLists.request({ workKey: book.workKey });
    await two.bookLists.addItem({ book });
    await two.bookLists.request({ workKey: book.workKey });
    expect(await rowsOf(oneId)).toHaveLength(2);
    const mine = await one.bookLists.requests();
    const theirs = await two.bookLists.requests();
    expect([mine.length, theirs.length]).toEqual([1, 1]);
    expect(await admin.bookLists.requests()).toEqual([]);
  });

  it('links a held format only for a person who can open the library page', async () => {
    await syncBooks({
      db: t.db,
      syncedSources: ['kavita'],
      rows: [
        {
          source: 'kavita',
          mediaKind: 'book',
          externalId: 'k-mist',
          libraryId: '1',
          libraryName: 'Books',
          title: held.title,
          sortTitle: 'held lantern',
          author: held.authors.join(', '),
          narrator: null,
          seriesName: null,
          year: null,
          releasedAt: null,
          genres: [],
          coverRef: null,
          deepLinkUrl: 'https://kavita/held',
          pageCount: null,
          wordCount: null,
          durationSeconds: null,
          sizeBytes: null,
          attrs: { heldBooks: [{ title: held.title, author: held.authors[0], isbn: null }] },
          sourceAddedAt: null,
          sourceUpdatedAt: null,
        },
      ],
    });
    const [item] = await t.db.select().from(booksItems).where(eq(booksItems.externalId, 'k-mist'));
    answer = () => Promise.resolve([held]);
    for (const [who, link] of [
      [one, item!.id],
      [reader, null],
    ] as const) {
      const found = await who.bookLists.search({ mode: 'title', title: 'held lantern' });
      expect(found.outcome === 'ok' && found.books[0]!.states).toEqual({
        ebook: { label: 'In your library', libraryItemId: link },
        audiobook: { label: null, libraryItemId: null },
      });
    }
  });

  it.each(['ebook', 'audiobook'] as const)(
    'an older %s-only request leaves its other format open to request, then a press fills it',
    async (format) => {
      const other = format === 'ebook' ? 'audiobook' : 'ebook';
      const { listId } = await one.bookLists.addItem({ book });
      await t.db.transaction((tx) =>
        insertBookRequest(
          tx,
          { writer: 'fixture', reason: 'list_want_minted', actor: 'user', actorUserId: oneId },
          {
            origin: 'list',
            listUserId: oneId,
            listWorkKey: book.workKey,
            listFormat: format,
            title: book.title,
            author: book.authors.join(', '),
            ebookStatus: format === 'ebook' ? 'requested' : 'landed',
            audioStatus: format === 'audiobook' ? 'requested' : 'landed',
          },
        ),
      );
      const open = { label: null, libraryItemId: null };
      // The landed placeholder is not availability: the other slot carries no state, so the page offers the button.
      expect((await one.bookLists.requests())[0]!.formats).toEqual({
        [format]: { requested: true, ...both },
        [other]: { requested: false, ...open },
      });
      expect((await one.bookLists.list({ listId })).items[0]!.states).toEqual({
        [format]: both,
        [other]: open,
      });
      const found = await one.bookLists.search({ mode: 'title', title: 'paper moon' });
      expect(found.outcome === 'ok' && found.books[0]!.states).toEqual({
        [format]: both,
        [other]: open,
      });
      await one.bookLists.request({ workKey: book.workKey });
      expect((await one.bookLists.requests())[0]!.formats).toEqual({
        [format]: { requested: true, ...both },
        [other]: { requested: true, ...both },
      });
      expect(await rowsOf(oneId)).toHaveLength(2);
    },
  );

  it('a one-format request from before ADR-128 shows its other format from the library, linked only for Books', async () => {
    await syncBooks({
      db: t.db,
      syncedSources: ['kavita'],
      rows: [
        {
          source: 'kavita',
          mediaKind: 'book',
          externalId: 'k-held',
          libraryId: '1',
          libraryName: 'Books',
          title: held.title,
          sortTitle: 'held lantern',
          author: held.authors.join(', '),
          narrator: null,
          seriesName: null,
          year: null,
          releasedAt: null,
          genres: [],
          coverRef: null,
          deepLinkUrl: 'https://kavita/held',
          pageCount: null,
          wordCount: null,
          durationSeconds: null,
          sizeBytes: null,
          attrs: { heldBooks: [{ title: held.title, author: held.authors[0], isbn: null }] },
          sourceAddedAt: null,
          sourceUpdatedAt: null,
        },
      ],
    });
    const [item] = await t.db.select().from(booksItems).where(eq(booksItems.externalId, 'k-held'));
    for (const [who, id, link] of [
      [one, oneId, item!.id],
      [reader, readerId, null],
    ] as const) {
      await t.db.transaction((tx) =>
        insertBookRequest(
          tx,
          { writer: 'fixture', reason: 'list_want_minted', actor: 'user', actorUserId: id },
          {
            origin: 'list',
            listUserId: id,
            listWorkKey: held.workKey,
            listFormat: 'audiobook',
            title: held.title,
            author: held.authors.join(', '),
            ebookStatus: 'landed',
            audioStatus: 'requested',
          },
        ),
      );
      expect((await who.bookLists.requests())[0]!.formats).toEqual({
        ebook: { requested: false, label: 'In your library', libraryItemId: link },
        audiobook: { requested: true, label: 'Looking for it', libraryItemId: null },
      });
    }
  });
});
