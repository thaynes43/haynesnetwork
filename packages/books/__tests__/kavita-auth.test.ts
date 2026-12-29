// OP1539 (DESIGN-024 D-03 amendment 2026-12-29) — Kavita 0.9.2 refuses password sign-in once OIDC is
// on, so the app signs in with a Kavita auth key: KAVITA_API_KEY in the `x-api-key` header on every
// call, the password never used while a key is set. These tests pin the env contract (key only,
// password only, both, neither), every Kavita call the site makes on the key path, the shared
// password-path re-login after a 401, and that a refused key never surfaces the key in an error.
import { describe, expect, it } from 'vitest';
import { assertBooksEnv, KAVITA_DEFAULT_USERNAME } from '../src/config';
import {
  BooksAuthError,
  BooksConfigError,
  BooksError,
  BooksHttpError,
  BooksParseError,
  BooksTimeoutError,
  redactSecrets,
  redactUrl,
} from '../src/errors';
import { rawFetch } from '../src/http';
import { KAVITA_API_KEY_HEADER, KavitaClient, booksReadClients } from '../src/read';

const KEY = 'K4vitaTestKey0123456789abcdefXYZ'; // a 32-char Kavita-shaped auth key (test value only)
const PASSWORD = 'pw-never-sent-9f3c';
const BASE = 'http://kavita.test:5000';

interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: string | undefined;
  redirect: RequestRedirect | undefined;
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

/** A fetch stub that records each call and answers through `reply` (default: 200 []). */
function stub(reply: (call: Call) => Reply | Promise<Reply> = () => ({ body: [] })) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? init.body : undefined,
      redirect: init.redirect,
    };
    calls.push(call);
    const r = await reply(call);
    return new Response(r.body === undefined ? '[]' : JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...(r.headers ?? {}) },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function keyClient(fetchImpl: typeof fetch): KavitaClient {
  return new KavitaClient({ baseUrl: BASE, auth: { kind: 'apiKey', apiKey: KEY }, fetchImpl });
}

function passwordClient(fetchImpl: typeof fetch): KavitaClient {
  return new KavitaClient({
    baseUrl: BASE,
    auth: { kind: 'password', username: 'hnetadmin', password: PASSWORD },
    fetchImpl,
  });
}

/** Every string an error exposes: message, stack, own enumerable fields. */
function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return [error.message, error.stack ?? '', JSON.stringify(error), String(error)].join('\n');
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('assertBooksEnv — the Kavita credential (OP1539)', () => {
  const ABS = { AUDIOBOOKSHELF_PASSWORD: 'abs-pass' };

  it('key only → the key path; no username or password is carried', () => {
    const cfg = assertBooksEnv({ ...ABS, KAVITA_API_KEY: ` ${KEY} ` });
    expect(cfg.kavita.auth).toEqual({ kind: 'apiKey', apiKey: KEY });
  });

  it('password only → today\'s password sign-in, username defaulted', () => {
    const cfg = assertBooksEnv({ ...ABS, KAVITA_PASSWORD: PASSWORD });
    expect(cfg.kavita.auth).toEqual({
      kind: 'password',
      username: KAVITA_DEFAULT_USERNAME,
      password: PASSWORD,
    });
  });

  it('both → the key wins and the password is not carried at all', () => {
    const cfg = assertBooksEnv({
      ...ABS,
      KAVITA_API_KEY: KEY,
      KAVITA_PASSWORD: PASSWORD,
      KAVITA_USERNAME: 'someone',
    });
    expect(cfg.kavita.auth).toEqual({ kind: 'apiKey', apiKey: KEY });
    expect(JSON.stringify(cfg.kavita)).not.toContain(PASSWORD);
  });

  it('neither (or blanks) → one BooksConfigError naming the variables, never a value', () => {
    for (const env of [{ ...ABS }, { ...ABS, KAVITA_API_KEY: '  ', KAVITA_PASSWORD: '' }]) {
      const error = (() => {
        try {
          assertBooksEnv(env);
        } catch (e) {
          return e;
        }
        throw new Error('expected BooksConfigError');
      })();
      expect(error).toBeInstanceOf(BooksConfigError);
      expect((error as BooksConfigError).missing).toEqual(['KAVITA_API_KEY (or KAVITA_PASSWORD)']);
      expect((error as Error).message).toContain('KAVITA_API_KEY');
      expect(errorText(error)).not.toContain('abs-pass');
    }
  });

  it('a malformed key (stray line break, space, wrong length) fails as config, naming the variable, never the value', () => {
    for (const bad of ['abcd\nefgh1234', 'abcd efgh1234', 'short1', 'x'.repeat(33), 'key-with-dash1']) {
      const error = (() => {
        try {
          assertBooksEnv({ AUDIOBOOKSHELF_PASSWORD: 'abs-pass', KAVITA_API_KEY: bad });
        } catch (e) {
          return e;
        }
        throw new Error(`expected BooksConfigError for ${JSON.stringify(bad)}`);
      })();
      expect(error).toBeInstanceOf(BooksConfigError);
      expect((error as BooksConfigError).missing).toEqual([]);
      expect((error as BooksConfigError).invalid[0]).toContain('KAVITA_API_KEY');
      expect(errorText(error)).not.toContain(bad);
    }
    // Kavita's own shapes pass: 8 to 32 letters and digits, or a pre-0.8.9 GUID.
    for (const good of ['abcd1234', KEY, '3f2504e0-4f89-41d3-9a0c-0305e82c3301']) {
      expect(assertBooksEnv({ AUDIOBOOKSHELF_PASSWORD: 'p', KAVITA_API_KEY: good }).kavita.auth).toEqual({
        kind: 'apiKey',
        apiKey: good,
      });
    }
  });

  it('neither Kavita credential nor the ABS password → both named in the one error', () => {
    expect(() => assertBooksEnv({})).toThrow(
      'missing required books environment variables: KAVITA_API_KEY (or KAVITA_PASSWORD), AUDIOBOOKSHELF_PASSWORD',
    );
  });
});

describe('KavitaClient — key path (OP1539)', () => {
  it('sends the key in the x-api-key header on EVERY Kavita call the site makes, never a URL, never a sign-in', async () => {
    const { fetchImpl, calls } = stub((call) => {
      const p = call.url.pathname;
      if (p === '/api/Library/libraries') return { body: [{ id: 1, name: 'Books', type: 2 }] };
      if (p === '/api/Series/all-v2' || p === '/api/ReadingList/lists') {
        return { body: [], headers: { Pagination: JSON.stringify({ totalItems: 0 }) } };
      }
      if (p === '/api/Series/metadata') return { body: { summary: '', genres: [], publishers: [] } };
      return { body: [] };
    });
    const client = keyClient(fetchImpl);
    expect(client.authKind).toBe('apiKey');

    await client.listLibraries();
    await client.listSeriesPage(1, 1, 500);
    await client.listCollections();
    await client.listCollectionSeriesPage(4, 1, 500);
    await client.listReadingListsPage(1, 100);
    await client.getSeriesMetadata('659');
    await client.listSeriesVolumes('659');
    await client.listReadingListItems(11);
    const cover = await client.fetchSeriesCover('659');
    expect(cover.status).toBe(200);

    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      'GET /api/Library/libraries',
      'POST /api/Series/all-v2',
      'GET /api/Collection',
      'POST /api/Series/all-v2',
      'POST /api/ReadingList/lists',
      'GET /api/Series/metadata',
      'GET /api/Series/volumes',
      'GET /api/ReadingList/items',
      'GET /api/Image/series-cover',
    ]);
    for (const call of calls) {
      expect(call.headers.get(KAVITA_API_KEY_HEADER)).toBe(KEY);
      expect(call.headers.get('authorization')).toBeNull();
      expect(call.url.href).not.toContain(KEY);
      expect(call.url.searchParams.has('apiKey')).toBe(false);
      expect(call.body ?? '').not.toContain(KEY);
      // A custom header survives a cross-origin redirect in fetch, so the key path never follows one.
      expect(call.redirect).toBe('manual');
    }
    // No password sign-in and no Plugin/authenticate exchange: the header IS the sign-in.
    expect(calls.some((c) => c.url.pathname.startsWith('/api/Account'))).toBe(false);
    expect(calls.some((c) => c.url.pathname.startsWith('/api/Plugin'))).toBe(false);
  });

  it('a client built from an env with BOTH credentials never uses the password', async () => {
    const cfg = assertBooksEnv({
      AUDIOBOOKSHELF_PASSWORD: 'abs-pass',
      KAVITA_URL: BASE,
      KAVITA_API_KEY: KEY,
      KAVITA_PASSWORD: PASSWORD,
    });
    const { fetchImpl, calls } = stub();
    const { kavita } = booksReadClients(cfg, fetchImpl);
    await kavita.listLibraries();
    await kavita.fetchSeriesCover('1');
    expect(calls.every((c) => c.headers.get(KAVITA_API_KEY_HEADER) === KEY)).toBe(true);
    const everything = calls.map((c) => `${c.url.href} ${c.body ?? ''} ${[...c.headers].join(' ')}`).join('\n');
    expect(everything).not.toContain(PASSWORD);
    expect(calls.some((c) => c.url.pathname === '/api/Account/login')).toBe(false);
  });

  it('a refused key → BooksAuthError naming KAVITA_API_KEY, not retried, and the key in no error text', async () => {
    // A hostile 401 body that echoes the key back (Kavita does not, but nothing may depend on that).
    const { fetchImpl, calls } = stub((call) => ({
      status: 401,
      body: { message: `bad key ${KEY} on ${call.url.href}?apiKey=${KEY}` },
    }));
    const client = keyClient(fetchImpl);
    const error = await caught(client.listLibraries());
    expect(error).toBeInstanceOf(BooksAuthError);
    expect((error as Error).message).toContain('KAVITA_API_KEY');
    expect((error as Error).message).toContain('GET /api/Library/libraries');
    expect(errorText(error)).not.toContain(KEY);
    expect(calls).toHaveLength(1); // a refused key is not a stale token: no second try

    // A POST read (series page) the same way, and a 403/500 keeps its HTTP error with the body scrubbed.
    const postError = await caught(client.listSeriesPage(1, 1, 500));
    expect(postError).toBeInstanceOf(BooksAuthError);
    expect(errorText(postError)).not.toContain(KEY);

    const { fetchImpl: f500 } = stub(() => ({ status: 500, body: { message: `boom ${KEY}` } }));
    const httpError = await caught(keyClient(f500).listCollections());
    expect(httpError).toBeInstanceOf(BooksHttpError);
    expect((httpError as BooksHttpError).bodySnippet).toContain('[redacted]');
    expect(errorText(httpError)).not.toContain(KEY);
  });

  it('a fetch failure that quotes the key (undici quotes a bad header value) is scrubbed, API call and cover alike', async () => {
    const fetchImpl = (async () => {
      throw new TypeError(`Headers.append: "${KEY}" is an invalid header value.`);
    }) as typeof fetch;
    const client = keyClient(fetchImpl);
    const apiError = await caught(client.listLibraries());
    expect((apiError as Error).message).toContain('invalid header value');
    expect(errorText(apiError)).not.toContain(KEY);
    const coverError = await caught(client.fetchSeriesCover('1'));
    expect(errorText(coverError)).not.toContain(KEY);
  });

  it('a refused key on the cover → the raw 401 back (the proxy shows the fallback tile), one call, key only in the header', async () => {
    const { fetchImpl, calls } = stub(() => ({ status: 401, body: { message: 'unauthorized' } }));
    const response = await keyClient(fetchImpl).fetchSeriesCover('7');
    expect(response.status).toBe(401);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.href).toBe(`${BASE}/api/Image/series-cover?seriesId=7`);
  });
});

describe('KavitaClient — password path: shared sign-in and one renewal on a 401', () => {
  it('concurrent first requests share ONE login', async () => {
    let logins = 0;
    const { fetchImpl, calls } = stub(async (call) => {
      if (call.url.pathname === '/api/Account/login') {
        logins += 1;
        await new Promise((r) => setTimeout(r, 5));
        return { body: { token: `jwt-${logins}`, apiKey: 'user-key' } };
      }
      return { body: [] };
    });
    const client = passwordClient(fetchImpl);
    await Promise.all([client.listLibraries(), client.listCollections(), client.listReadingListItems(1)]);
    expect(logins).toBe(1);
    const reads = calls.filter((c) => c.url.pathname !== '/api/Account/login');
    expect(reads.every((c) => c.headers.get('authorization') === 'Bearer jwt-1')).toBe(true);
    expect(reads.every((c) => c.headers.get(KAVITA_API_KEY_HEADER) === null)).toBe(true);
  });

  it('an expired token met by several requests together → one renewal, each retried once with the new token', async () => {
    let logins = 0;
    const { fetchImpl, calls } = stub(async (call) => {
      if (call.url.pathname === '/api/Account/login') {
        logins += 1;
        await new Promise((r) => setTimeout(r, 5));
        return { body: { token: `jwt-${logins}`, apiKey: 'user-key' } };
      }
      // jwt-1 has expired; anything else is good.
      if (call.headers.get('authorization') === 'Bearer jwt-1') return { status: 401, body: {} };
      return { body: [] };
    });
    const client = passwordClient(fetchImpl);
    await Promise.all([
      client.listLibraries(),
      client.listCollections(),
      client.listSeriesVolumes('5'),
      client.fetchSeriesCover('5'),
    ]);
    expect(logins).toBe(2); // the first sign-in + ONE shared renewal
    const reads = calls.filter((c) => c.url.pathname !== '/api/Account/login');
    // Three API reads were refused with jwt-1 and retried once with jwt-2. The cover authenticates by
    // the user's apiKey query (still valid), so it never met the expiry.
    expect(reads.filter((c) => c.headers.get('authorization') === 'Bearer jwt-1')).toHaveLength(3);
    expect(reads.filter((c) => c.headers.get('authorization') === 'Bearer jwt-2')).toHaveLength(3);
  });

  it('a second 401 after the renewal is not retried again', async () => {
    let logins = 0;
    const { fetchImpl } = stub((call) => {
      if (call.url.pathname === '/api/Account/login') {
        logins += 1;
        return { body: { token: `jwt-${logins}`, apiKey: 'user-key' } };
      }
      return { status: 401, body: {} };
    });
    const error = await caught(passwordClient(fetchImpl).listLibraries());
    expect(error).toBeInstanceOf(BooksHttpError);
    expect((error as BooksHttpError).status).toBe(401);
    expect(logins).toBe(2);
  });

  it('a refused password (0.9.2: password sign-in disabled) → BooksAuthError without the password', async () => {
    const { fetchImpl } = stub((call) =>
      call.url.pathname === '/api/Account/login'
        ? {
            status: 401,
            body: `Password authentication has been disabled, login via OpenID Connect (${PASSWORD})`,
          }
        : { body: [] },
    );
    const error = await caught(passwordClient(fetchImpl).listLibraries());
    expect(error).toBeInstanceOf(BooksAuthError);
    expect((error as Error).message).toContain('Password authentication has been disabled');
    expect(errorText(error)).not.toContain(PASSWORD);
  });
});

describe('error redaction (OP1539)', () => {
  it('redactUrl blanks every credential-named query value and keeps the rest', () => {
    expect(redactUrl(`${BASE}/api/Image/series-cover?seriesId=4&apiKey=${KEY}`)).toBe(
      `${BASE}/api/Image/series-cover?seriesId=4&apiKey=[redacted]`,
    );
    expect(redactUrl(`${BASE}/api/Plugin/authenticate?apiKey=${KEY}&pluginName=hnet`)).toBe(
      `${BASE}/api/Plugin/authenticate?apiKey=[redacted]&pluginName=hnet`,
    );
    expect(redactUrl('http://x/a?api_key=1&token=2&access_token=3&password=4&key=5&page=6')).toBe(
      'http://x/a?api_key=[redacted]&token=[redacted]&access_token=[redacted]&password=[redacted]&key=[redacted]&page=6',
    );
    // Ordinary parameters (including look-alikes) stay readable for debugging.
    expect(redactUrl('http://x/a?PageNumber=1&PageSize=500&includePromoted=true&author=x')).toBe(
      'http://x/a?PageNumber=1&PageSize=500&includePromoted=true&author=x',
    );
  });

  it('every URL-printing error class redacts at construction', () => {
    const url = `${BASE}/api/Image/series-cover?seriesId=4&apiKey=${KEY}`;
    const errors: BooksError[] = [
      new BooksHttpError(500, 'GET', url),
      new BooksTimeoutError('GET', url, 10),
      new BooksParseError('GET', url, ['x: bad']),
    ];
    for (const error of errors) {
      expect(errorText(error)).not.toContain(KEY);
      expect((error as BooksHttpError).url).toContain('apiKey=[redacted]');
    }
  });

  it('rawFetch scrubs the redact values (raw and URL-encoded) from the body snippet', async () => {
    const secret = 'a/b+c=d secret';
    const { fetchImpl } = stub(() => ({
      status: 400,
      body: { a: secret, b: encodeURIComponent(secret) },
    }));
    const error = await caught(rawFetch(`${BASE}/x`, { fetchImpl, retries: 0, redact: [secret] }));
    expect(error).toBeInstanceOf(BooksHttpError);
    expect(errorText(error)).not.toContain(secret);
    expect(errorText(error)).not.toContain(encodeURIComponent(secret));
    expect(redactSecrets('abc', ['ab'])).toBe('[redacted]c'); // a short secret is scrubbed too
    expect(redactSecrets('abc', [''])).toBe('abc'); // an empty one is a no-op
  });
});
