import { describe, expect, it } from 'vitest';
import { BooksAuthError } from '../src/errors';
import {
  AudiobookshelfClient,
  KavitaClient,
  booksReadClients,
  kavitaLibraryKind,
} from '../src/read';

interface RecordedCall {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

interface Route {
  method?: string;
  match: (url: URL) => boolean;
  /** A number, or a function of the recorded call (e.g. a 401 for a stale bearer). */
  status?: number | ((call: RecordedCall) => number);
  headers?: Record<string, string>;
  /** A JSON body, or a function of the recorded call (e.g. a fresh token per login). */
  body: unknown;
}

/** A route-table fetch stub that records every call (mirrors @hnet/arr's stubFetch). */
function stubFetch(routes: Route[]): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    let body: unknown;
    if (typeof init.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: RecordedCall = { method, url, headers: new Headers(init.headers), body };
    calls.push(call);
    const route = routes.find(
      (r) => (r.method ?? 'GET') === method && r.match(url),
    );
    if (!route) {
      return new Response(JSON.stringify({ message: `no route for ${method} ${url.pathname}` }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    const reply = typeof route.body === 'function' ? (route.body as (c: RecordedCall) => unknown)(call) : route.body;
    const statusSpec = route.status; // read once: a test may count reads through a getter
    const status = typeof statusSpec === 'function' ? statusSpec(call) : statusSpec;
    return new Response(reply === null ? null : JSON.stringify(reply), {
      status: status ?? 200,
      headers: { 'content-type': 'application/json', ...(route.headers ?? {}) },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** The password path (pre-0.9.2 Kavita). The key path's options live in the OP1539 block below. */
const KAVITA_OPTS = {
  baseUrl: 'http://kavita.test:5000',
  auth: { kind: 'password' as const, username: 'hnetadmin', password: 'secret' },
};
const ABS_OPTS = {
  baseUrl: 'http://abs.test:13378',
  username: 'root',
  password: 'secret',
};

describe('kavitaLibraryKind', () => {
  it('maps Kavita LibraryType 2→book, 1→comic, others→null', () => {
    expect(kavitaLibraryKind(2)).toBe('book');
    expect(kavitaLibraryKind(1)).toBe('comic');
    expect(kavitaLibraryKind(0)).toBeNull();
    expect(kavitaLibraryKind(4)).toBeNull();
  });
});

describe('KavitaClient', () => {
  it('logs in with username/password then lists libraries with a Bearer token', async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/Account/login',
        body: { token: 'jwt-123', apiKey: 'key-abc' },
      },
      {
        match: (u) => u.pathname === '/api/Library/libraries',
        body: [
          { id: 1, name: 'Books', type: 2 },
          { id: 2, name: 'Comics', type: 1 },
        ],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const libs = await client.listLibraries();
    expect(libs).toHaveLength(2);
    expect(libs[0]).toEqual({ id: 1, name: 'Books', type: 2 });

    const loginCall = calls.find((c) => c.url.pathname === '/api/Account/login');
    expect(loginCall?.body).toEqual({ username: 'hnetadmin', password: 'secret' });
    const libCall = calls.find((c) => c.url.pathname === '/api/Library/libraries');
    expect(libCall?.headers.get('authorization')).toBe('Bearer jwt-123');
    // The password never rides in a URL.
    expect(calls.every((c) => !c.url.search.includes('secret'))).toBe(true);
  });

  it('reads the total from the Pagination response header', async () => {
    const { fetchImpl } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/Account/login',
        body: { token: 'jwt', apiKey: 'key' },
      },
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/Series/all-v2',
        headers: { Pagination: JSON.stringify({ currentPage: 1, totalItems: 1283 }) },
        body: [{ id: 1169, name: "Shakespeare's Landlord", libraryId: 1, format: 3, pages: 27 }],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const page = await client.listSeriesPage(1, 1, 100);
    expect(page.total).toBe(1283);
    expect(page.hasAuthoritativeTotal).toBe(true);
    expect(page.items[0]?.id).toBe(1169);
  });

  it('flags a MISSING or MALFORMED Pagination header as non-authoritative (adversarial fix — a page-length total must never prove completion)', async () => {
    const { fetchImpl } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/Account/login',
        body: { token: 'jwt', apiKey: 'key' },
      },
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/Series/all-v2',
        // NO Pagination header at all.
        body: [{ id: 1169, name: "Shakespeare's Landlord", libraryId: 1 }],
      },
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/ReadingList/lists',
        // MALFORMED Pagination header (not JSON).
        headers: { Pagination: 'not-json' },
        body: [{ id: 11, title: 'HP Reading Order', promoted: false, itemCount: 3 }],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const seriesPage = await client.listSeriesPage(1, 1, 100);
    expect(seriesPage.total).toBe(1); // the legacy fallback value (the page length)…
    expect(seriesPage.hasAuthoritativeTotal).toBe(false); // …but honestly non-authoritative
    const collectionPage = await client.listCollectionSeriesPage(4, 1, 100);
    expect(collectionPage.hasAuthoritativeTotal).toBe(false);
    const listsPage = await client.listReadingListsPage(1, 100);
    expect(listsPage.total).toBe(1);
    expect(listsPage.hasAuthoritativeTotal).toBe(false);
  });

  it('re-authenticates once on a 401 and retries the request', async () => {
    let libHits = 0;
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/Account/login',
        body: { token: 'jwt', apiKey: 'key' },
      },
      {
        match: (u) => u.pathname === '/api/Library/libraries',
        get status() {
          libHits += 1;
          return libHits === 1 ? 401 : 200;
        },
        body: [{ id: 1, name: 'Books', type: 2 }],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const libs = await client.listLibraries();
    expect(libs).toHaveLength(1);
    // Two logins (initial + re-auth) and two library hits (401 then 200).
    expect(calls.filter((c) => c.url.pathname === '/api/Account/login')).toHaveLength(2);
    expect(calls.filter((c) => c.url.pathname === '/api/Library/libraries')).toHaveLength(2);
  });

  it('password path: the cover carries the login answer\'s apiKey in the query (pre-0.9.2 Kavita)', async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/Account/login',
        body: { token: 'jwt', apiKey: 'key-abc' },
      },
      { match: (u) => u.pathname === '/api/Image/series-cover', body: {} },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const response = await client.fetchSeriesCover('42');
    expect(response.status).toBe(200);
    const cover = calls.find((c) => c.url.pathname === '/api/Image/series-cover');
    expect(cover?.url.searchParams.get('seriesId')).toBe('42');
    expect(cover?.url.searchParams.get('apiKey')).toBe('key-abc');
    expect(client.authKind).toBe('password');
  });
});

describe('AudiobookshelfClient', () => {
  it.each([{ authors: [{ id: 'terry', name: 'Terry Pratchett' }, { id: 'stephen', name: 'Stephen Baxter' }] },
    { authors: [] }, { authors: null }, {}])('reads expanded complete item author records without inventing omitted credits: %j', async (metadata) => {
    const { fetchImpl, calls } = stubFetch([
      { method: 'POST', match: (u) => u.pathname === '/login', body: { user: { accessToken: 'abs-tok', refreshToken: null } } },
      { match: (u) => u.pathname === '/api/items/long-earth' && u.searchParams.get('expanded') === '1',
        body: { id: 'long-earth', libraryId: 'lib-1', media: { metadata: { title: 'The Long Earth', ...metadata } } } },
    ]);
    const item = await new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl }).getItem('long-earth');
    expect(item.media?.metadata?.authors).toEqual('authors' in metadata ? metadata.authors : undefined);
    expect(calls.filter((c) => c.url.pathname.startsWith('/api/')).every((c) => c.method === 'GET')).toBe(true);
  });

  it('refuses a malformed complete credit record or a different item identity', async () => {
    for (const body of [
      { id: 'item-1', libraryId: 'lib-1', media: { metadata: { authors: [{ name: 7 }] } } },
      { id: 'other', libraryId: 'lib-1', media: { metadata: { authors: [{ name: 'A' }] } } },
    ]) {
      const { fetchImpl } = stubFetch([
        { method: 'POST', match: (u) => u.pathname === '/login', body: { user: { accessToken: 'abs-tok', refreshToken: null } } },
        { match: (u) => u.pathname === '/api/items/item-1', body },
      ]);
      await expect(new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl }).getItem('item-1')).rejects.toThrow();
    }
  });

  it('logs in then lists libraries and items with a bearer token + total', async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/login',
        body: { user: { accessToken: 'abs-tok', refreshToken: null, username: 'root' } },
      },
      {
        match: (u) => u.pathname === '/api/libraries',
        body: { libraries: [{ id: 'lib-1', name: 'Audio Books', mediaType: 'book' }] },
      },
      {
        match: (u) => u.pathname === '/api/libraries/lib-1/items',
        body: {
          total: 823,
          page: 0,
          results: [
            {
              id: 'item-1',
              libraryId: 'lib-1',
              addedAt: 1783702399325,
              updatedAt: 1783702399325,
              media: {
                metadata: { title: 'Restaurant at the End of the Universe', authorName: 'Douglas Adams', authors: [{ id: 'adams', name: 'Douglas Adams' }] },
                numTracks: 5,
                duration: 19822,
                size: 369070,
              },
            },
          ],
        },
      },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    const libs = await client.listLibraries();
    expect(libs[0]?.id).toBe('lib-1');
    const page = await client.listItemsPage('lib-1', 0, 50);
    expect(page.total).toBe(823);
    expect(page.items[0]?.media?.metadata?.authorName).toBe('Douglas Adams');
    expect(page.items[0]?.media?.metadata?.authors).toEqual([{ id: 'adams', name: 'Douglas Adams' }]);

    const itemsCall = calls.find((c) => c.url.pathname === '/api/libraries/lib-1/items');
    expect(itemsCall?.headers.get('authorization')).toBe('Bearer abs-tok');
    expect(await client.bearerToken()).toBe('abs-tok');
  });

  it('fetchItemCover requests the sized upstream variant via ?width=&format= (F-06 / ADR-041 idiom)', async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/login',
        body: { user: { accessToken: 'abs-tok', refreshToken: null, username: 'root' } },
      },
      {
        match: (u) => u.pathname === '/api/items/item-1/cover',
        headers: { 'content-type': 'image/webp' },
        body: null,
      },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    const sized = await client.fetchItemCover('item-1', { width: 300, format: 'webp' });
    expect(sized.status).toBe(200);
    const sizedCall = calls.find((c) => c.url.pathname === '/api/items/item-1/cover');
    expect(sizedCall?.url.search).toBe('?width=300&format=webp');
    expect(sizedCall?.headers.get('authorization')).toBe('Bearer abs-tok');
    // The token rides in a header, never the URL.
    expect(calls.every((c) => !c.url.search.includes('abs-tok'))).toBe(true);
  });

  it('fetchItemCover without a variant requests the ORIGINAL cover (the fallback tier)', async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/login',
        body: { user: { accessToken: 'abs-tok', refreshToken: null, username: 'root' } },
      },
      {
        match: (u) => u.pathname === '/api/items/item-1/cover',
        headers: { 'content-type': 'image/jpeg' },
        body: null,
      },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    await client.fetchItemCover('item-1');
    const call = calls.find((c) => c.url.pathname === '/api/items/item-1/cover');
    expect(call?.url.search).toBe('');
  });

  it('listAuthors reads a library’s authors incl. imagePath/updatedAt (group-card art directory)', async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/login',
        body: { user: { accessToken: 'abs-tok', refreshToken: null, username: 'root' } },
      },
      {
        match: (u) => u.pathname === '/api/libraries/lib-1/authors',
        body: {
          authors: [
            { id: 'auth-1', name: 'John Grisham', imagePath: '/metadata/authors/a.jpg', updatedAt: 100, numBooks: 44 },
            { id: 'auth-2', name: 'Douglas Adams', imagePath: null, updatedAt: 101 },
          ],
        },
      },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    const authors = await client.listAuthors('lib-1');
    expect(authors.map((a) => `${a.name}:${a.imagePath !== null}`)).toEqual([
      'John Grisham:true',
      'Douglas Adams:false',
    ]);
    const authorsCall = calls.find((c) => c.url.pathname === '/api/libraries/lib-1/authors');
    expect(authorsCall?.headers.get('authorization')).toBe('Bearer abs-tok');
  });

  it('fetchAuthorImage requests the sized variant like fetchItemCover (token header-only)', async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/login',
        body: { user: { accessToken: 'abs-tok', refreshToken: null, username: 'root' } },
      },
      {
        match: (u) => u.pathname === '/api/authors/auth-1/image',
        headers: { 'content-type': 'image/webp' },
        body: null,
      },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    const sized = await client.fetchAuthorImage('auth-1', { width: 300, format: 'webp' });
    expect(sized.status).toBe(200);
    const imageCall = calls.find((c) => c.url.pathname === '/api/authors/auth-1/image');
    expect(imageCall?.url.search).toBe('?width=300&format=webp');
    expect(imageCall?.headers.get('authorization')).toBe('Bearer abs-tok');
    expect(calls.every((c) => !c.url.search.includes('abs-tok'))).toBe(true);
  });
});

// OP1552 — ABS 3 answers the login with `user.accessToken` only (the old `user.token` is gone and
// no longer accepted as a bearer); 2.26..2.39 answer with both. The access token expires after an
// hour by default, so a long-lived client signs in again once on the first 401 after that.
describe('AudiobookshelfClient login token (OP1552)', () => {
  const login = (user: Record<string, unknown>): Route => ({
    method: 'POST',
    match: (u) => u.pathname === '/login',
    body: { user, userDefaultLibraryId: 'lib-1' },
  });
  const libraries: Route = {
    match: (u) => u.pathname === '/api/libraries',
    body: { libraries: [{ id: 'lib-1', name: 'Audio Books', mediaType: 'book' }] },
  };
  const bearerOf = (calls: RecordedCall[], path: string): (string | null)[] =>
    calls.filter((c) => c.url.pathname === path).map((c) => c.headers.get('authorization'));

  it('ABS 3: a login answer with only accessToken is the bearer', async () => {
    const { fetchImpl, calls } = stubFetch([
      login({ accessToken: 'v3-access', refreshToken: null, username: 'root' }),
      libraries,
      { match: (u) => u.pathname === '/api/items/item-1/cover', headers: { 'content-type': 'image/webp' }, body: null },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    expect(await client.listLibraries()).toHaveLength(1);
    await client.fetchItemCover('item-1');
    expect(bearerOf(calls, '/api/libraries')).toEqual(['Bearer v3-access']);
    expect(bearerOf(calls, '/api/items/item-1/cover')).toEqual(['Bearer v3-access']);
    expect(calls.filter((c) => c.url.pathname === '/login')).toHaveLength(1);
  });

  it('ABS 2.39.0: a login answer with both tokens uses accessToken, never the old token', async () => {
    const { fetchImpl, calls } = stubFetch([
      login({ token: 'v2-old-token', accessToken: 'v2-access', refreshToken: null, username: 'root' }),
      libraries,
      { match: (u) => u.pathname === '/api/authors/auth-1/image', headers: { 'content-type': 'image/webp' }, body: null },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    await client.listLibraries();
    await client.fetchAuthorImage('auth-1');
    expect(await client.bearerToken()).toBe('v2-access');
    expect(bearerOf(calls, '/api/libraries')).toEqual(['Bearer v2-access']);
    expect(bearerOf(calls, '/api/authors/auth-1/image')).toEqual(['Bearer v2-access']);
    expect(calls.some((c) => c.headers.get('authorization')?.includes('v2-old-token'))).toBe(false);
  });

  it('an older ABS that answers with only the old token still signs in with it', async () => {
    const { fetchImpl, calls } = stubFetch([login({ token: 'old-only', username: 'root' }), libraries]);
    await new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl }).listLibraries();
    expect(bearerOf(calls, '/api/libraries')).toEqual(['Bearer old-only']);
  });

  it.each([
    { username: 'root' },
    { accessToken: null, token: null, username: 'root' },
    { accessToken: '', token: '', username: 'root' },
  ])('a login answer with neither token fails clearly and sends no API request: %j', async (user) => {
    const { fetchImpl, calls } = stubFetch([login(user), libraries]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    const failure = client.listLibraries();
    await expect(failure).rejects.toBeInstanceOf(BooksAuthError);
    await expect(failure).rejects.toThrow(
      'Audiobookshelf authentication failed — the login answer has neither user.accessToken nor user.token',
    );
    await expect(client.bearerToken()).rejects.toBeInstanceOf(BooksAuthError);
    expect(calls.filter((c) => c.url.pathname.startsWith('/api/'))).toHaveLength(0);
  });

  it('an expired accessToken is renewed once: one new login, the request retried with the new token', async () => {
    let logins = 0;
    let expired = new Set<string>();
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/login',
        body: () => {
          logins += 1;
          return { user: { accessToken: `access-${logins}`, refreshToken: null, username: 'root' } };
        },
      },
      {
        ...libraries,
        status: (call) => (expired.has(call.headers.get('authorization') ?? '') ? 401 : 200),
      },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    await client.listLibraries();
    expect(bearerOf(calls, '/api/libraries')).toEqual(['Bearer access-1']);

    // An hour later the first token has expired: ABS answers 401, the client signs in again once.
    expired = new Set(['Bearer access-1']);
    expect(await client.listLibraries()).toHaveLength(1);
    expect(logins).toBe(2);
    expect(bearerOf(calls, '/api/libraries')).toEqual(['Bearer access-1', 'Bearer access-1', 'Bearer access-2']);

    // The renewed token is kept: the next request signs in no further.
    await client.listLibraries();
    expect(logins).toBe(2);

    // Only once: a 401 on the retry too is an error, not a loop of logins.
    expired = new Set(['Bearer access-2', 'Bearer access-3']);
    await expect(client.listLibraries()).rejects.toMatchObject({ status: 401 });
    expect(logins).toBe(3);
  });

  it('requests that meet the expired token together share one new login (one ABS session)', async () => {
    let logins = 0;
    let expired = new Set<string>();
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/login',
        body: () => {
          logins += 1;
          return { user: { accessToken: `access-${logins}`, refreshToken: null } };
        },
      },
      { ...libraries, status: (call) => (expired.has(call.headers.get('authorization') ?? '') ? 401 : 200) },
      {
        match: (u) => /^\/api\/items\/item-\d\/cover$/.test(u.pathname),
        status: (call) => (expired.has(call.headers.get('authorization') ?? '') ? 401 : 200),
        headers: { 'content-type': 'image/webp' },
        body: null,
      },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    await client.listLibraries();
    expired = new Set(['Bearer access-1']);

    const covers = await Promise.all([
      client.fetchItemCover('item-1'),
      client.fetchItemCover('item-2'),
      client.fetchItemCover('item-3'),
      client.listLibraries(),
    ]);
    expect(covers.slice(0, 3).map((r) => (r as Response).status)).toEqual([200, 200, 200]);
    expect(logins).toBe(2);
    const retried = calls.filter((c) => c.url.pathname !== '/login' && c.headers.get('authorization') === 'Bearer access-2');
    expect(retried).toHaveLength(4);
  });
});

// ADR-066 / DESIGN-038 D-02 (PLAN-051) — the collection READ extensions, fixture-shaped from the
// verified v0.9.0.2 / v2.35.1 DTOs (strip-mode zod: extra upstream fields drop, never break).
describe('collection reads (PLAN-051)', () => {
  const kavitaLogin: Route = {
    method: 'POST',
    match: (u) => u.pathname === '/api/Account/login',
    body: { token: 'jwt', apiKey: 'key' },
  };

  it('Kavita listCollections parses the AppUserCollectionDto subset and drops extras', async () => {
    const { fetchImpl, calls } = stubFetch([
      kavitaLogin,
      {
        match: (u) => u.pathname === '/api/Collection',
        body: [
          {
            id: 4,
            title: 'Harry Potter Collection',
            summary: null,
            promoted: false,
            itemCount: 7,
            coverImage: 'c4.png',
            ageRating: 0,
            source: 1,
            totalSourceCount: 0,
          },
        ],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const collections = await client.listCollections();
    // `summary` is KEPT (the Libretto provenance marker lives there); coverImage/ageRating/etc. drop.
    expect(collections).toEqual([
      { id: 4, title: 'Harry Potter Collection', summary: null, promoted: false, itemCount: 7 },
    ]);
    const call = calls.find((c) => c.url.pathname === '/api/Collection');
    expect(call?.headers.get('authorization')).toBe('Bearer jwt');
  });

  it('Kavita listCollectionSeriesPage filters all-v2 by CollectionTags (field 7, Equal) + reads the Pagination total', async () => {
    const { fetchImpl, calls } = stubFetch([
      kavitaLogin,
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/Series/all-v2',
        headers: { Pagination: JSON.stringify({ currentPage: 1, totalItems: 7 }) },
        body: [{ id: 501, name: 'HP Book 1', libraryId: 1 }],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const page = await client.listCollectionSeriesPage(4, 1, 500);
    expect(page.total).toBe(7);
    expect(page.hasAuthoritativeTotal).toBe(true);
    expect(page.items[0]?.id).toBe(501);
    const call = calls.find((c) => c.url.pathname === '/api/Series/all-v2');
    // The shipped library-filter idiom, collection-flavored: field 7 = CollectionTags, Equal.
    expect(call?.body).toEqual({
      statements: [{ comparison: 0, field: 7, value: '4' }],
      combination: 1,
      limitTo: 0,
    });
  });

  it('Kavita listReadingListsPage POSTs with query pagination (the verified route shape)', async () => {
    const { fetchImpl, calls } = stubFetch([
      kavitaLogin,
      {
        method: 'POST',
        match: (u) => u.pathname === '/api/ReadingList/lists',
        headers: { Pagination: JSON.stringify({ currentPage: 1, totalItems: 2 }) },
        body: [
          { id: 11, title: 'HP Reading Order', promoted: false, itemCount: 7, startingYear: 0 },
          { id: 12, title: 'Cosmere Order', promoted: true, itemCount: 12 },
        ],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const page = await client.listReadingListsPage(1, 100);
    expect(page.total).toBe(2);
    expect(page.hasAuthoritativeTotal).toBe(true);
    expect(page.items.map((l) => l.title)).toEqual(['HP Reading Order', 'Cosmere Order']);
    const call = calls.find((c) => c.url.pathname === '/api/ReadingList/lists');
    expect(call?.method).toBe('POST');
    expect(call?.url.searchParams.get('PageNumber')).toBe('1');
    expect(call?.url.searchParams.get('PageSize')).toBe('100');
    expect(call?.url.searchParams.get('includePromoted')).toBe('true');
  });

  it('Kavita listReadingListItems parses order + seriesId (chapter grain — the mirror dedupes)', async () => {
    const { fetchImpl } = stubFetch([
      kavitaLogin,
      {
        match: (u) => u.pathname === '/api/ReadingList/items',
        body: [
          { id: 900, order: 0, chapterId: 70, seriesId: 501, title: 'Ch 1', pagesRead: 0 },
          { id: 901, order: 1, chapterId: 71, seriesId: 501, title: 'Ch 2' },
          { id: 902, order: 2, chapterId: 80, seriesId: 502 },
        ],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const items = await client.listReadingListItems(11);
    expect(items).toEqual([
      { id: 900, order: 0, seriesId: 501 },
      { id: 901, order: 1, seriesId: 501 },
      { id: 902, order: 2, seriesId: 502 },
    ]);
  });

  it('Kavita listSeriesVolumes parses the volume/chapter subset a series holds (issue #661 — the held books)', async () => {
    const { fetchImpl, calls } = stubFetch([
      kavitaLogin,
      {
        match: (u) => u.pathname === '/api/Series/volumes',
        // The live shape probed 2026-10-04 (series 659 "A Song of Ice and Fire"), trimmed; extras drop.
        body: [
          {
            id: 1,
            name: '0.5',
            minNumber: 0.5,
            pages: 900,
            chapters: [
              {
                id: 11,
                title: '-100000',
                titleName: 'Fire & Blood',
                isSpecial: false,
                isbn: '9781524796280',
                writers: [{ id: 3, name: 'George R. R. Martin' }],
                files: [{ id: 5, filePath: '/data/EBooks/George R.R. Martin/Fire & Blood/Fire & Blood.epub', pages: 900 }],
                summary: 'dropped',
              },
            ],
          },
        ],
      },
    ]);
    const client = new KavitaClient({ ...KAVITA_OPTS, fetchImpl });
    const volumes = await client.listSeriesVolumes('659');
    expect(calls.at(-1)!.url.searchParams.get('seriesId')).toBe('659');
    expect(volumes).toEqual([
      {
        id: 1,
        name: '0.5',
        chapters: [
          {
            id: 11,
            title: '-100000',
            titleName: 'Fire & Blood',
            isSpecial: false,
            isbn: '9781524796280',
            writers: [{ id: 3, name: 'George R. R. Martin' }],
            files: [{ filePath: '/data/EBooks/George R.R. Martin/Fire & Blood/Fire & Blood.epub' }],
          },
        ],
      },
    ]);
  });

  it('ABS listCollections parses the ordered books array (collectionBook.order ASC — verified)', async () => {
    const { fetchImpl, calls } = stubFetch([
      {
        method: 'POST',
        match: (u) => u.pathname === '/login',
        body: { user: { accessToken: 'abs-tok', refreshToken: null, username: 'root' } },
      },
      {
        match: (u) => u.pathname === '/api/collections',
        body: {
          collections: [
            {
              id: 'col-abs-1',
              libraryId: 'lib-1',
              name: 'Discworld in Order',
              description: null,
              books: [
                { id: 'item-2', libraryId: 'lib-1', media: { metadata: { title: 'Book Two' } } },
                { id: 'item-1', libraryId: 'lib-1', media: { metadata: { title: 'Book One' } } },
              ],
              lastUpdate: 1783702399325,
              createdAt: 1783702399325,
            },
          ],
        },
      },
    ]);
    const client = new AudiobookshelfClient({ ...ABS_OPTS, fetchImpl });
    const collections = await client.listCollections();
    expect(collections).toEqual([
      {
        id: 'col-abs-1',
        libraryId: 'lib-1',
        name: 'Discworld in Order',
        // `description` is KEPT (the Libretto provenance marker lives there).
        description: null,
        // The array order is the curated order — position derives from the index.
        books: [{ id: 'item-2' }, { id: 'item-1' }],
      },
    ]);
    const call = calls.find((c) => c.url.pathname === '/api/collections');
    expect(call?.headers.get('authorization')).toBe('Bearer abs-tok');
  });
});

describe('booksReadClients factory', () => {
  it('constructs both clients from a config', () => {
    const clients = booksReadClients({ kavita: KAVITA_OPTS, audiobookshelf: ABS_OPTS });
    expect(clients.kavita).toBeInstanceOf(KavitaClient);
    expect(clients.audiobookshelf).toBeInstanceOf(AudiobookshelfClient);
  });
});
