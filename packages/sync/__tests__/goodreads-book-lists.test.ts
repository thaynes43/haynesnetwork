import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  addBookListItem,
  buildLazyLibrarianBundle,
  getListRequests,
  requestListBook,
} from '@hnet/domain';
import type { GoogleBooksClient, GoodreadsRssClient } from '@hnet/goodreads';
import { runGoodreadsSync } from '../src/goodreads';
import { bootMigratedDb, createUser, type TestDb } from './helpers';

let t: TestDb;
beforeAll(async () => {
  t = await bootMigratedDb();
});
afterAll(async () => {
  await t?.stop();
});

it('hands off a list request with no integrations, never fetches a shelf, and looks for both formats with one search', async () => {
  const user = await createUser(t.db);
  const book = {
    workKey: 'OL123W',
    title: 'A Court of Mist and Fury',
    authors: ['Sarah J. Maas'],
    firstPublishYear: 2016,
    coverId: null,
    languages: ['eng'],
    edition: null,
  };
  await addBookListItem({ db: t.db, userId: user.id, book });
  await requestListBook({ db: t.db, userId: user.id, workKey: book.workKey });
  const ll = buildLazyLibrarianBundle({
    baseUrl: 'http://fixture.invalid',
    apiKey: 'fixture',
    fetchImpl: async () => {
      throw new Error('Unexpected HTTP');
    },
  });
  vi.spyOn(ll.read, 'getAllBookStatuses').mockResolvedValue(
    new Map([
      [
        'court-two',
        {
          bookId: 'court-two',
          title: book.title,
          author: book.authors[0],
          language: 'en',
          ebookStatus: 'Skipped',
          audioStatus: 'Skipped',
          ebookLibrary: null,
          audioLibrary: null,
          ebookFile: null,
          audioFile: null,
        },
      ],
    ]),
  );
  const queue = vi.spyOn(ll.write, 'queueBook').mockImplementation(async (id, format) => {
    const snapshot = await ll.read.getAllBookStatuses();
    const item = snapshot.get(id)!;
    if (format === 'ebook') item.ebookStatus = 'Wanted'; else item.audioStatus = 'Wanted';
    return 'ok';
  });
  const search = vi.spyOn(ll.write, 'searchBook').mockResolvedValue('ok');
  const fetchShelf = vi.fn(async () => {
    throw new Error('No Goodreads calls');
  });
  const resolveVolume = vi.fn(async () => ({
    volumeId: 'court-two',
    title: book.title,
    authors: book.authors,
    language: 'en',
    isbn13: null,
    categories: [],
    isComic: false,
    comicChecked: true,
  }));
  const report = await runGoodreadsSync({
    db: t.db,
    ll,
    goodreads: {
      rss: { fetchShelf } as unknown as GoodreadsRssClient,
      googleBooks: { resolveVolume } as unknown as GoogleBooksClient,
    },
  });
  expect(report.integrations).toBe(0);
  // ADR-128: one lookup, the second format reuses its book; one queue per format and one search for both.
  expect(report.listRequests).toMatchObject({ twins: 0, examined: 2, resolved: 2, pushed: 2, failed: 0 });
  expect(fetchShelf).not.toHaveBeenCalled();
  expect(resolveVolume).toHaveBeenCalledTimes(1);
  expect(queue.mock.calls.map(([, format]) => format).sort()).toEqual(['audiobook', 'ebook']);
  expect(search).toHaveBeenCalledOnce();
  const rows = await getListRequests({ db: t.db, userId: user.id });
  expect(rows.map((row) => [row.listFormat, row.ebookStatus, row.audioStatus]).sort()).toEqual([
    ['audiobook', 'landed', 'wanted'],
    ['ebook', 'wanted', 'landed'],
  ]);
});
