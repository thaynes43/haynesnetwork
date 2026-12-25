import { describe, expect, it, vi } from 'vitest';
import {
  OpenLibraryClient,
  OpenLibraryBodyError,
  OpenLibraryHttpError,
  OpenLibraryInputError,
  OpenLibraryNetworkError,
  OpenLibraryTimeoutError,
  normalizeIsbn,
  openLibraryCoverUrl,
} from '../src/index';

const response = (docs: unknown[]) => new Response(JSON.stringify({ docs }));
const edition = { key: '/books/OL11M', title: 'A', isbn: ['0306406152'], language: ['eng'] };
const work = {
  key: '/works/OL1W',
  title: 'A',
  author_name: ['An Author'],
  first_publish_year: 1979,
  cover_i: 123,
  language: ['eng', 'fre'],
  editions: { docs: [edition] },
};

describe('anonymous Open Library search', () => {
  it('uses exactly the selected fields, limit and anonymous headers', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => response([work]));
    const client = new OpenLibraryClient({ fetchImpl });
    await client.search({ mode: 'any', text: '  A   Book  ' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(
      'https://openlibrary.org/search.json?q=a+book&fields=key%2Ctitle%2Cauthor_name%2Cfirst_publish_year%2Ccover_i%2Clanguage%2Ceditions%2Ceditions.key%2Ceditions.title%2Ceditions.isbn%2Ceditions.language&limit=20',
    );
    expect(fetchImpl.mock.calls[0]?.[1]).toEqual({
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'book-list-app/1.0' },
      signal: expect.any(AbortSignal),
    });
  });
  it('uses title and author params and an injected base URL', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => response([]));
    const client = new OpenLibraryClient({ baseUrl: 'http://127.0.0.1:1234', fetchImpl });
    await client.search({ mode: 'title', title: ' A & B ', author: 'An Author' });
    const url = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(url.origin).toBe('http://127.0.0.1:1234');
    expect(url.searchParams.get('title')).toBe('a & b');
    expect(url.searchParams.get('author')).toBe('an author');
    expect(url.searchParams.has('q')).toBe(false);
  });
  it('converts a valid ISBN-10, preserving the edition that matched instead of the first', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      response([
        {
          ...work,
          editions: { docs: [{ ...edition, key: 'OL12M', isbn: ['9780140328721'] }, edition] },
        },
        work,
        { ...work, key: 'OL2W', title: 'A / B / C' },
      ]),
    );
    const books = await new OpenLibraryClient({ fetchImpl }).search({
      mode: 'isbn',
      isbn: '0-306-40615-2',
    });
    expect(new URL(String(fetchImpl.mock.calls[0]?.[0])).searchParams.get('q')).toBe(
      'isbn:9780306406157',
    );
    expect(books).toHaveLength(2);
    expect(books[0]).toEqual({
      workKey: 'OL1W',
      title: 'A',
      authors: ['An Author'],
      firstPublishYear: 1979,
      coverId: 123,
      languages: ['eng', 'fre'],
      edition: { key: 'OL11M', title: 'A', isbn13: '9780306406157', language: 'eng' },
    });
    expect(books[1]?.title).toBe('A / B / C');
    expect(books[1]?.workKey).toBe('OL2W');
  });
  it('keeps an ISBN match from a later duplicate and never borrows an unrelated edition', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      response([
        { ...work, editions: { docs: [{ ...edition, isbn: ['9780140328721'] }] } },
        work,
        { ...work, key: 'OL3W', editions: { docs: [] } },
      ]),
    );
    const books = await new OpenLibraryClient({ fetchImpl }).search({
      mode: 'isbn',
      isbn: '9780306406157',
    });
    expect(books[0]?.edition?.key).toBe('OL11M');
    expect(books[1]?.edition).toBeNull();
  });
  it('accepts sparse work data without inventing edition, author, year or cover', async () => {
    const client = new OpenLibraryClient({
      fetchImpl: async () => response([{ key: 'OL1W', title: 'A / B / C' }]),
    });
    expect(await client.search({ mode: 'any', text: 'A' })).toEqual([
      {
        workKey: 'OL1W',
        title: 'A / B / C',
        authors: [],
        firstPublishYear: null,
        coverId: null,
        languages: [],
        edition: null,
      },
    ]);
  });
  it.each(['0306406153', '9780306406158', 'not an ISBN', '978030640615X'])(
    'rejects invalid ISBN %s before fetching',
    async (isbn) => {
      const fetchImpl = vi.fn<typeof fetch>();
      await expect(
        new OpenLibraryClient({ fetchImpl }).search({ mode: 'isbn', isbn }),
      ).rejects.toBeInstanceOf(OpenLibraryInputError);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );
  it('handles ISBN X and ISBN-13 check digits and cover ids', () => {
    expect(normalizeIsbn('0-8044-2957-X')).toBe('9780804429573');
    expect(normalizeIsbn('9780306406157')).toBe('9780306406157');
    expect(openLibraryCoverUrl(123)).toBe('https://covers.openlibrary.org/b/id/123-M.jpg');
    expect(openLibraryCoverUrl(123, 'L')).toBe('https://covers.openlibrary.org/b/id/123-L.jpg');
    expect(() => openLibraryCoverUrl(-1)).toThrow(OpenLibraryInputError);
  });
  it('reports 429 with Retry-After and never retries', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response('{}', { status: 429, headers: { 'retry-after': '12' } }),
    );
    await expect(
      new OpenLibraryClient({ fetchImpl }).search({ mode: 'any', text: 'A' }),
    ).rejects.toMatchObject({ status: 429, retryAfterSeconds: 12 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('reports HTTP failures with a typed error', async () => {
    await expect(
      new OpenLibraryClient({ fetchImpl: async () => new Response('', { status: 503 }) }).search({
        mode: 'any',
        text: 'A',
      }),
    ).rejects.toBeInstanceOf(OpenLibraryHttpError);
  });
  it.each([
    {},
    { docs: null },
    { docs: [{ key: '/works/OL1W' }] },
    { docs: [{ key: '/books/OL1M', title: 'A' }] },
  ])('rejects a malformed body %j', async (body) => {
    const client = new OpenLibraryClient({
      fetchImpl: async () => new Response(JSON.stringify(body)),
    });
    await expect(client.search({ mode: 'any', text: 'A' })).rejects.toBeInstanceOf(
      OpenLibraryBodyError,
    );
  });
  it('rejects invalid JSON and network failures without exposing query text', async () => {
    await expect(
      new OpenLibraryClient({ fetchImpl: async () => new Response('broken') }).search({
        mode: 'any',
        text: 'private query',
      }),
    ).rejects.toBeInstanceOf(OpenLibraryBodyError);
    const client = new OpenLibraryClient({
      fetchImpl: async () => {
        throw new Error('private query');
      },
    });
    await expect(client.search({ mode: 'any', text: 'private query' })).rejects.toBeInstanceOf(
      OpenLibraryNetworkError,
    );
    await expect(client.search({ mode: 'any', text: 'private query' })).rejects.not.toThrow(
      'private query',
    );
  });
  it('aborts after the default 8 second deadline with a typed error, once', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn<typeof fetch>(
        async (_url, options) =>
          new Promise<Response>((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
              once: true,
            });
          }),
      );
      const pending = new OpenLibraryClient({ fetchImpl }).search({ mode: 'any', text: 'A' });
      const assertion = expect(pending).rejects.toBeInstanceOf(OpenLibraryTimeoutError);
      await vi.advanceTimersByTimeAsync(7_999);
      expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await assertion;
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
