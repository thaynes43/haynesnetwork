// DESIGN-049 D-01 — the books clients use the shared rule too, beside their own value-based one (OP1539): a fetch error
// that quotes the URL was passed on as it came when the caller gave no value to look for. The key is made up.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { BooksAuthError, BooksHttpError, BooksParseError, redactUrl } from '../src/errors';
import { rawFetch } from '../src/http';
import { KavitaClient } from '../src/read';

const KEY = 'FAKEKEY0123456789FAKEKEY';
const caught = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);
const all = (error: unknown) => inspect(error, { depth: 6, showHidden: true });

describe('books errors hold no key', () => {
  it('an address fetch cannot read, with no value to look for', async () => {
    const error = await caught(rawFetch(`http://kavita.test:99999/api?apiKey=${KEY}`, { retries: 0 }));
    expect(error).toBeInstanceOf(TypeError);
    expect(error!.message).toContain('Failed to parse URL');
    expect(all(error)).not.toContain(KEY);
  });

  it('a connection that failed comes back as it is', async () => {
    const down = new TypeError('fetch failed');
    const fetchImpl: typeof fetch = async () => Promise.reject(down);
    expect(await caught(rawFetch('http://kavita.test/x', { retries: 0, fetchImpl }))).toBe(down);
  });

  it('an answer that quotes the request, with no value to look for', async () => {
    const body = JSON.stringify({ message: `bad request ?apikey=${KEY}&x=1`, headers: { Authorization: `Bearer ${KEY}` } });
    const fetchImpl: typeof fetch = async () => new Response(body, { status: 400 });
    const error = await caught(rawFetch('http://kavita.test/x', { retries: 0, fetchImpl }));
    expect(error).toBeInstanceOf(BooksHttpError);
    expect(error!.message).toContain('bad request');
    expect(all(error)).not.toContain(KEY);
  });

  it('a cover read with the key of the login in its URL', async () => {
    const fetchImpl: typeof fetch = async (input) =>
      String(input).includes('/api/Account/login')
        ? new Response(JSON.stringify({ username: 'x', token: 'fake-session', apiKey: KEY }))
        : fetch(String(input).replace('kavita.test', 'kavita.test:99999'));
    const client = new KavitaClient({ baseUrl: 'http://kavita.test', auth: { kind: 'password', username: 'x', password: 'FAKE' }, fetchImpl });
    const error = await caught(client.fetchSeriesCover('4'));
    expect(error!.message).toContain('Failed to parse URL');
    expect(all(error)).not.toContain(KEY);
  });

  it('the parts given to the errors themselves', () => {
    const inner = `http://kavita.test/x?link=http%3A%2F%2Fp%3Fapikey%3D${KEY}`;
    expect(redactUrl(inner)).not.toContain(KEY);
    expect(all(new BooksParseError('GET', inner, [`items: got token=${KEY}`]))).not.toContain(KEY);
    expect(all(new BooksAuthError('Kavita', `answered {"apikey":"${KEY}"}`))).not.toContain(KEY);
  });

  it('a validation message keeps its words', () => {
    const issue = 'apiKey: Invalid input: expected string, received undefined';
    expect(new BooksParseError('POST', 'http://kavita.test/api/Account/login', [issue]).message).toContain(issue);
  });
});
