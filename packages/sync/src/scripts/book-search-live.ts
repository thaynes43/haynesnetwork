// DESIGN-056 D-09, D-10 — the LIVE book search check. It runs the released search code, with the app's own database and
// one-call-a-second limit, against the real Open Library. CI cannot do this: its Open Library is a stub that answers
// at once, which is how a search too slow for real people was released (2026-12-28).
//
//   kubectl -n frontend exec <web pod> -c app -- tsx /sync/src/scripts/book-search-live.ts
//
// It searches past the shared cache and refreshes it with the real answers. It signs nobody in, reads no person's data,
// and saves and requests nothing. Exit 0: every search found its book. Exit 1: one did not.
//
// Env: DATABASE_URL. OPENLIBRARY_BASE_URL must be unset or the real site.
import { db, getPool } from '@hnet/db';
import { searchBooks, silentDomainLogger, type BookSearchQuery } from '@hnet/domain';
import { openLibraryClient } from '@hnet/openlibrary';

/** What the page sends for these boxes, and a work that must be in the answer. */
const CHECKS: Array<{ name: string; query: BookSearchQuery; work: string }> = [
  { name: 'Foundation', query: { mode: 'any', text: 'Foundation' }, work: 'OL46125W' },
  // Open Library cannot answer this one as words, only as a title.
  { name: 'Educated', query: { mode: 'any', text: 'Educated' }, work: 'OL18139176W' },
  { name: 'an author', query: { mode: 'any', text: 'Stephen King' }, work: 'OL81613W' },
  {
    name: 'title and author',
    query: { mode: 'title', title: 'Foundation', author: 'Isaac Asimov' },
    work: 'OL46125W',
  },
  { name: 'ISBN', query: { mode: 'isbn', isbn: '9780553293357' }, work: 'OL46125W' },
];

async function main(): Promise<number> {
  const base = process.env.OPENLIBRARY_BASE_URL;
  if (base && new URL(base).hostname !== 'openlibrary.org') {
    console.error(`book-search-live: OPENLIBRARY_BASE_URL is ${base}, not the real Open Library`);
    return 2;
  }
  let failed = 0;
  for (const { name, query, work } of CHECKS) {
    const started = Date.now();
    const result = await searchBooks({
      db,
      client: openLibraryClient(),
      query,
      skipCache: true,
      logger: silentDomainLogger,
    });
    const books = result.outcome === 'ok' && !result.stale ? result.books : [];
    const found = books.find((book) => book.workKey === work);
    if (!found) failed++;
    console.log(
      JSON.stringify({
        check: name,
        pass: Boolean(found),
        ms: Date.now() - started,
        outcome: result.outcome,
        stale: result.outcome === 'ok' && result.stale,
        books: books.length,
        found: found ? `${found.title} by ${found.authors[0] ?? 'unknown'}` : null,
        first: books[0]?.title ?? null,
      }),
    );
  }
  return failed ? 1 : 0;
}

main()
  .then((code) => (process.exitCode = code))
  .catch((error: unknown) => {
    console.error('book-search-live:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
