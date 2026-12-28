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
      'https://openlibrary.org/search.json?q=a+book&fields=key%2Ctitle%2Cauthor_name%2Cfirst_publish_year%2Ccover_i%2Clanguage&limit=20',
    );
    expect(fetchImpl.mock.calls[0]?.[1]).toEqual({
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'book-list-app/1.0' },
      signal: expect.any(AbortSignal),
    });
  });
  it('asks for editions, the slow part of a search, only when an author or an ISBN narrows it', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => response([]));
    const client = new OpenLibraryClient({ fetchImpl });
    await client.search({ mode: 'any', text: 'foundation' });
    await client.search({ mode: 'title', title: 'foundation' });
    await client.search({ mode: 'title', title: 'foundation', author: 'asimov' });
    await client.search({ mode: 'isbn', isbn: '9780306406157' });
    expect(
      fetchImpl.mock.calls.map(([url]) =>
        new URL(String(url)).searchParams.get('fields')!.includes('editions'),
      ),
    ).toEqual([false, false, true, true]);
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
    expect(await client.search({ mode: 'any', text: 'Alpha' })).toEqual([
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
  it.each(['it', '', '  x  '])(
    'refuses short free-text query %j before a call, with title guidance',
    async (text) => {
      const fetchImpl = vi.fn<typeof fetch>();
      await expect(
        new OpenLibraryClient({ fetchImpl }).search({ mode: 'any', text }),
      ).rejects.toThrow('at least 3 characters, or search by title');
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );
  it('allows a two-character title search', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => response([]));
    expect(
      await new OpenLibraryClient({ fetchImpl }).search({ mode: 'title', title: 'It' }),
    ).toEqual([]);
    expect(new URL(String(fetchImpl.mock.calls[0]?.[0])).searchParams.get('title')).toBe('it');
  });
  it.each([
    { mode: 'title', title: 'It' },
    { mode: 'any', text: 'valid words' },
  ] as const)('reports an upstream 422 as input guidance for %j', async (query) => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response('private upstream body', { status: 422 }),
    );
    await expect(new OpenLibraryClient({ fetchImpl }).search(query)).rejects.toBeInstanceOf(
      OpenLibraryInputError,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('keeps good works and editions beside bad records and treats optional nulls as absent', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      response([
        null,
        { key: '/authors/OL1A', title: 'Bad key' },
        { key: 'OL5W' },
        {
          ...work,
          author_name: null,
          first_publish_year: null,
          cover_i: null,
          language: null,
          editions: { docs: [null, { key: 'OL9M' }, { ...edition, isbn: null, language: null }] },
        },
        { key: 'OL6W', title: 'Another', editions: null },
      ]),
    );
    expect(
      await new OpenLibraryClient({ fetchImpl }).search({ mode: 'any', text: 'alpha' }),
    ).toEqual([
      {
        workKey: 'OL1W',
        title: 'A',
        authors: [],
        firstPublishYear: null,
        coverId: null,
        languages: [],
        edition: { key: 'OL11M', title: 'A', isbn13: null, language: null },
      },
      {
        workKey: 'OL6W',
        title: 'Another',
        authors: [],
        firstPublishYear: null,
        coverId: null,
        languages: [],
        edition: null,
      },
    ]);
  });
  it('an entirely unusable nonempty answer is malformed, while a valid work survives bad editions', async () => {
    await expect(
      new OpenLibraryClient({
        fetchImpl: async () => response([null, { key: 'OL1W', title: '' }]),
      }).search({ mode: 'any', text: 'alpha' }),
    ).rejects.toBeInstanceOf(OpenLibraryBodyError);
    expect(
      await new OpenLibraryClient({
        fetchImpl: async () => response([{ ...work, editions: { docs: [null] } }]),
      }).search({ mode: 'any', text: 'alpha' }),
    ).toMatchObject([{ workKey: 'OL1W', edition: null }]);
  });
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
      new OpenLibraryClient({ fetchImpl }).search({ mode: 'any', text: 'Alpha' }),
    ).rejects.toMatchObject({ status: 429, retryAfterSeconds: 12 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('reports HTTP failures with a typed error', async () => {
    await expect(
      new OpenLibraryClient({ fetchImpl: async () => new Response('', { status: 503 }) }).search({
        mode: 'any',
        text: 'Alpha',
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
    await expect(client.search({ mode: 'any', text: 'Alpha' })).rejects.toBeInstanceOf(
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
  it('waits 15 seconds, past Open Library’s own 10 to 12 second cutoff, then fails with a typed error, once', async () => {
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
      const pending = new OpenLibraryClient({ fetchImpl }).search({ mode: 'any', text: 'Alpha' });
      const assertion = expect(pending).rejects.toBeInstanceOf(OpenLibraryTimeoutError);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await assertion;
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
