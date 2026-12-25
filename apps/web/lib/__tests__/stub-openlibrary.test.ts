import { afterEach, describe, expect, it } from 'vitest';
import {
  startStubOpenLibrary,
  type StubOpenLibraryServer,
} from '../../e2e/support/stub-openlibrary';

let stub: StubOpenLibraryServer | undefined;
afterEach(async () => {
  await stub?.stop();
  stub = undefined;
});

describe('Open Library fixture controls', () => {
  it('serves searches, records calls, accepts custom works and resets', async () => {
    stub = await startStubOpenLibrary();
    const url = stub.baseUrl;
    const answer = await fetch(`${url}/search.json?q=paper`);
    expect(await answer.json()).toMatchObject({
      docs: [{ key: '/works/OL100W', title: 'The Paper Moon' }],
    });
    expect(await (await fetch(`${url}/_stub/calls`)).json()).toMatchObject({
      calls: [{ path: '/search.json', query: { q: 'paper' } }],
    });
    await fetch(`${url}/_stub/state`, {
      method: 'POST',
      body: JSON.stringify({ docs: [{ key: 'OL300W', title: 'Custom' }] }),
    });
    expect(await (await fetch(`${url}/search.json?title=custom`)).json()).toEqual({
      numFound: 1,
      docs: [{ key: 'OL300W', title: 'Custom' }],
    });
    await fetch(`${url}/_stub/reset`, { method: 'POST' });
    expect(await (await fetch(`${url}/_stub/calls`)).json()).toEqual({ calls: [] });
    expect(await (await fetch(`${url}/search.json?q=isbn:9780306406157`)).json()).toMatchObject({
      numFound: 1,
    });
  });
  it('can answer 429, empty, malformed and time out without contacting an upstream', async () => {
    stub = await startStubOpenLibrary();
    for (const mode of ['429', 'empty', 'malformed', 'timeout']) {
      await fetch(`${stub.baseUrl}/_stub/state`, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      if (mode === 'timeout') {
        await expect(
          fetch(`${stub.baseUrl}/search.json?q=paper`, { signal: AbortSignal.timeout(20) }),
        ).rejects.toThrow();
      } else {
        const response = await fetch(`${stub.baseUrl}/search.json?q=paper`);
        if (mode === '429') {
          expect(response.status).toBe(429);
          expect(response.headers.get('retry-after')).toBe('2');
        } else if (mode === 'empty')
          expect(await response.json()).toEqual({ numFound: 0, docs: [] });
        else expect(await response.json()).toEqual({ docs: 'not an array' });
      }
    }
  });
});
