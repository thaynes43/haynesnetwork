// ADR-127 / DESIGN-056 D-01, D-02 — submitted searches only, with shared cache and rate limit.
import { bookSearchCache, type Database } from '@hnet/db';
import {
  bookCandidateSchema,
  normalizeBookSearchQuery,
  OpenLibraryHttpError,
  OpenLibraryInputError,
  type BookCandidate,
  type BookSearchQuery,
  type OpenLibraryClient,
} from '@hnet/openlibrary';
import { eq, lt } from 'drizzle-orm';
import { consumeRateLimit } from './rate-limit';

export type { BookCandidate, BookSearchQuery } from '@hnet/openlibrary';
export { openLibraryCoverUrl } from '@hnet/openlibrary';
export type BookSearchResult =
  | { outcome: 'ok'; stale: boolean; books: BookCandidate[] }
  | { outcome: 'unavailable'; retryAfterSeconds: number };

const DAY = 86_400_000;
export async function searchBooks(input: {
  db: Database;
  client: Pick<OpenLibraryClient, 'search'>;
  query: BookSearchQuery;
  now?: Date | (() => Date);
  sleep?: (ms: number) => Promise<void>;
}): Promise<BookSearchResult> {
  // Canonical field order gives equivalent searches one shared key, including ISBN-10/13.
  const query = normalizeBookSearchQuery(input.query);
  const key = JSON.stringify(query);
  const started = Date.now();
  const clock = () => (typeof input.now === 'function' ? input.now() : (input.now ?? new Date()));
  // A fixed timestamp controls cache age; rate-limit retries must still observe elapsed waiting.
  const limitClock = () =>
    input.now instanceof Date ? new Date(input.now.getTime() + Date.now() - started) : clock();
  const now = clock();
  const readCache = async () => {
    const [cached] = await input.db
      .select()
      .from(bookSearchCache)
      .where(eq(bookSearchCache.key, key));
    const payload = bookCandidateSchema.array().safeParse(cached?.payload);
    return {
      books: payload.success ? payload.data : null,
      fetchedAt: cached?.fetchedAt,
    };
  };
  const cached = await readCache();
  const age = cached.fetchedAt ? now.getTime() - cached.fetchedAt.getTime() : Infinity;
  if (cached.books && age >= 0 && age < DAY)
    return { outcome: 'ok', stale: false, books: cached.books };
  const failure = (retryAfterSeconds = 1): BookSearchResult => {
    const age = cached.fetchedAt ? clock().getTime() - cached.fetchedAt.getTime() : Infinity;
    return cached.books && age >= 0 && age <= 30 * DAY
      ? { outcome: 'ok', stale: true, books: cached.books }
      : { outcome: 'unavailable', retryAfterSeconds };
  };
  // A different replica may have filled the shared cache while this caller waited for its slot.
  const freshAnswer = async (): Promise<BookSearchResult | null> => {
    const cached = await readCache();
    const age = cached.fetchedAt ? clock().getTime() - cached.fetchedAt.getTime() : Infinity;
    return cached.books && age >= 0 && age < DAY
      ? { outcome: 'ok', stale: false, books: cached.books }
      : null;
  };
  const sleep = input.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt <= 3; attempt++) {
    const limit = await consumeRateLimit({
      db: input.db,
      key: 'openlibrary:search',
      windowSeconds: 1,
      max: 1,
      now: limitClock(),
    });
    if (!limit.allowed) {
      if (attempt === 3) return (await freshAnswer()) ?? failure(limit.retryAfterSeconds);
      await sleep(limit.retryAfterSeconds * 1000);
      const fresh = await freshAnswer();
      if (fresh) return fresh;
      continue;
    }
    let found: BookCandidate[];
    try {
      found = await input.client.search(query);
    } catch (error) {
      if (error instanceof OpenLibraryInputError) throw error;
      return failure(error instanceof OpenLibraryHttpError ? error.retryAfterSeconds : 1);
    }
    const fetchedAt = clock();
    await input.db.transaction(async (tx) => {
      await tx
        .insert(bookSearchCache)
        .values({ key, payload: found, fetchedAt })
        .onConflictDoUpdate({
          target: bookSearchCache.key,
          set: { payload: found, fetchedAt },
        });
      await tx
        .delete(bookSearchCache)
        .where(lt(bookSearchCache.fetchedAt, new Date(fetchedAt.getTime() - 30 * DAY)));
    });
    return { outcome: 'ok', stale: false, books: found };
  }
  return failure();
}
