// DESIGN-049 D-01 — an error of `fetch` itself, passed on by the client. Node quotes the whole URL of an address it
// cannot read, in the message, the stack, the cause and `cause.input`. The real `fetch` runs here: it refuses the
// address (port 99999) before any network. The key is made up.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ArrHttpError } from '../src/errors';
import { ArrHttp } from '../src/http';
import { REDACTED } from '../src/redact';

const KEY = 'FAKEKEY0123456789FAKEKEY';
const http = (fetchImpl: typeof fetch) =>
  new ArrHttp({ baseUrl: 'http://tautulli.test:8181', apiKey: KEY, apiBasePath: '/api', retryDelayMs: 0, fetchImpl });
const caught = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e as Error);

describe('an error of fetch itself', () => {
  it('a malformed address: no part of the error quotes the key', async () => {
    const error = await caught(http(() => fetch(`http://tautulli.test:99999/api/v2?apikey=${KEY}`)).request('GET', '/v2'));
    expect(error).toBeInstanceOf(TypeError);
    expect(error!.message).toContain(`apikey=${REDACTED}`);
    expect(inspect(error, { depth: 5, showHidden: true })).not.toContain(KEY);
  });

  it('a connection that failed keeps its type and its message (the caller reads both)', async () => {
    const down = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const error = await caught(http(async () => Promise.reject(down)).request('GET', '/v2'));
    expect(error).toBe(down);
  });

  it('an answer that quotes the request header: neither the message nor the snippet has the key', async () => {
    const body = JSON.stringify({ headers: { 'X-Api-Key': KEY, Authorization: `Bearer ${KEY}` } });
    const error = await caught(http(async () => new Response(body, { status: 400 })).request('GET', '/v2'));
    expect(error).toBeInstanceOf(ArrHttpError);
    expect(inspect(error, { depth: 5, showHidden: true })).not.toContain(KEY);
  });
});
