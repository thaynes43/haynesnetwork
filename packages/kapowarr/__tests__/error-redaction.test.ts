// DESIGN-049 D-01 — no part of an error this client throws holds a key: the message, the stack, the fields and the
// cause. `fetch` quotes the whole URL of an address it cannot read (the real one runs here: it refuses port 99999
// before any network), and a server may quote the request in its answer. The key is made up.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { KapowarrHttp } from '../src/http';

const KEY = 'FAKEKEY0123456789FAKEKEY';
const BODY = JSON.stringify({ message: `bad request /api?apikey=${KEY}&x=1`, headers: { 'X-Api-Key': KEY, Authorization: `Bearer ${KEY}` } });
const thrown = async (fetchImpl: typeof fetch): Promise<Error> => {
  const error: unknown = await (new KapowarrHttp({ baseUrl: 'http://host.test', apiKey: KEY, retries: 0, sleepImpl: async () => {}, fetchImpl }).json('GET', '/volumes', z.unknown())).then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  return error as Error;
};
const all = (error: Error) => inspect(error, { depth: 6, showHidden: true }) + String(error.stack);

describe('errors hold no key', () => {
  it('an address fetch cannot read, quoted in the cause', async () => {
    const error = await thrown(() => fetch(`http://host.test:99999/api?cmd=x&api_key=${KEY}`));
    expect(all(error)).not.toContain(KEY);
    expect(all(error)).toContain('Failed to parse URL'); // the reason is still there
  });

  it('a connection that failed keeps its own cause', async () => {
    const down = new TypeError('fetch failed');
    expect((await thrown(async () => Promise.reject(down))).cause).toBe(down);
  });

  it('an answer that quotes the request', async () => {
    const error = await thrown(async () => new Response(BODY, { status: 400 }));
    expect(all(error)).not.toContain(KEY);
    expect(error.message).toContain('bad request');
  });

  it('a key at the 300-character limit of the quoted answer leaves no first part', async () => {
    const error = await thrown(async () => new Response(`${'x'.repeat(280)} apikey=${KEY}`, { status: 400 }));
    expect(all(error)).not.toContain('FAKEK');
  });

  it('the error Kapowarr puts in a good answer', async () => {
    const error = await thrown(async () => new Response(JSON.stringify({ error: `no download at http://p/dl?apikey=${KEY}`, result: null })));
    expect(all(error)).not.toContain(KEY);
    expect(error.message).toContain('no download at http://p/dl?apikey=REDACTED');
  });
});
