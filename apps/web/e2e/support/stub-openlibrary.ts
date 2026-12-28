// DESIGN-056 D-01/D-02 — local/e2e Open Library fixture, never a proxy.
// POST /_stub/state { mode: 'ok'|'empty'|'429'|'timeout'|'slow-words'|'malformed', docs?: [...] }
// GET /_stub/calls records searches; POST /_stub/reset restores fixtures and clears calls.
import { createServer } from 'node:http';

export const STUB_OPENLIBRARY_DOCS = [
  {
    key: '/works/OL100W',
    title: 'The Paper Moon',
    author_name: ['Alex Example'],
    first_publish_year: 2001,
    cover_i: 100,
    language: ['eng'],
    editions: {
      docs: [
        {
          key: '/books/OL101M',
          title: 'The Paper Moon',
          isbn: ['9780306406157'],
          language: ['eng'],
        },
      ],
    },
  },
  {
    key: '/works/OL200W',
    title: 'A / B / C',
    author_name: ['Alex Example'],
    language: ['eng'],
    editions: { docs: [] },
  },
];
export interface StubOpenLibraryServer {
  baseUrl: string;
  port: number;
  stop: () => Promise<void>;
}
export async function startStubOpenLibrary(): Promise<StubOpenLibraryServer> {
  let mode = 'ok';
  let docs: unknown[] = structuredClone(STUB_OPENLIBRARY_DOCS);
  const calls: { path: string; query: Record<string, string> }[] = [];
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.method === 'POST' && url.pathname === '/_stub/reset') {
        mode = 'ok';
        docs = structuredClone(STUB_OPENLIBRARY_DOCS);
        calls.length = 0;
        res.writeHead(204).end();
        return;
      }
      if (req.method === 'POST' && url.pathname === '/_stub/state') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as {
          mode?: string;
          docs?: unknown[];
        };
        if (body.mode) mode = body.mode;
        if (body.docs) docs = body.docs;
        res.writeHead(204).end();
        return;
      }
      if (req.method === 'GET' && url.pathname === '/_stub/calls') return json(200, { calls });
      if (req.method !== 'GET' || url.pathname !== '/search.json') return json(404, {});
      calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
      // Leave the socket unanswered so the CLIENT deadline, rather than an HTTP error, fires.
      if (mode === 'timeout') return;
      // As the real one does for a broad word such as "educated": 503 to the words, an answer to the title.
      if (mode === 'slow-words' && url.searchParams.has('q')) {
        await new Promise((resolve) => setTimeout(resolve, 10_000));
        res.setHeader('retry-after', '30');
        return json(503, {});
      }
      if (mode === '429') {
        res.setHeader('retry-after', '2');
        return json(429, { error: 'Fixture rate limit' });
      }
      if (mode === 'malformed') return json(200, { docs: 'not an array' });
      const text = (url.searchParams.get('title') ?? url.searchParams.get('q') ?? '').toLowerCase();
      const selected =
        mode === 'empty'
          ? []
          : docs.filter((raw) => {
              const doc = raw as { title?: string; editions?: { docs?: { isbn?: string[] }[] } };
              if (text.startsWith('isbn:'))
                return doc.editions?.docs?.some((e) => e.isbn?.includes(text.slice(5)));
              return doc.title?.toLowerCase().includes(text);
            });
      return json(200, { numFound: selected.length, docs: selected });
    })().catch(() => {
      res.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('stub-openlibrary: no port');
  return {
    port: address.port,
    baseUrl: `http://127.0.0.1:${address.port}`,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
