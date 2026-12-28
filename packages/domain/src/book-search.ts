// ADR-127 / DESIGN-056 D-01, D-02 — submitted searches only, with shared cache and rate limit.
import { bookSearchCache, type Database } from '@hnet/db';
import {
  bookCandidateSchema,
  normalizeBookSearchQuery,
  OpenLibraryBodyError,
  OpenLibraryHttpError,
  OpenLibraryInputError,
  OpenLibraryNetworkError,
  OpenLibraryTimeoutError,
  type BookCandidate,
  type BookSearchQuery,
  type OpenLibraryClient,
} from '@hnet/openlibrary';
import { eq, lt } from 'drizzle-orm';
import { consoleDomainLogger, type DomainLogger } from './domain-logger';
import { consumeRateLimit } from './rate-limit';

export type { BookCandidate, BookSearchQuery } from '@hnet/openlibrary';
export { openLibraryCoverUrl } from '@hnet/openlibrary';
export type BookSearchResult =
  | { outcome: 'ok'; stale: boolean; books: BookCandidate[] }
  | { outcome: 'unavailable'; retryAfterSeconds: number };

const DAY = 86_400_000;
/** Most word searches answer in under 4 s; past that, Open Library often gives up on them (DESIGN-056 D-01). */
const SLOW_MS = 4_000;

/** A refused input stays refused, and a 429 asks for no more calls. Anything else is worth the title search. */
const worthTitleSearch = (error: unknown) =>
  !(error instanceof OpenLibraryInputError) &&
  !(error instanceof OpenLibraryHttpError && error.status === 429);

/** Spelled out: the production build shortens class names, so `error.name` would log nonsense. */
const reasonFor = (error: unknown): string => {
  if (error instanceof OpenLibraryHttpError) return `http_${error.status}`;
  if (error instanceof OpenLibraryTimeoutError) return 'timeout';
  if (error instanceof OpenLibraryNetworkError) return 'network';
  if (error instanceof OpenLibraryBodyError) return 'bad_answer';
  return 'unknown';
};

export async function searchBooks(input: {
  db: Database;
  client: Pick<OpenLibraryClient, 'search'>;
  query: BookSearchQuery;
  now?: Date | (() => Date);
  sleep?: (ms: number) => Promise<void>;
  slowMs?: number;
  /** Ask Open Library even when a cached answer is fresh: the live check only. */
  skipCache?: boolean;
  logger?: DomainLogger;
}): Promise<BookSearchResult> {
  // Canonical field order gives equivalent searches one shared key, including ISBN-10/13.
  const query = normalizeBookSearchQuery(input.query);
  const key = JSON.stringify(query);
  const started = Date.now();
  const logger = input.logger ?? consoleDomainLogger;
  const clock = () => (typeof input.now === 'function' ? input.now() : (input.now ?? new Date()));
  // A fixed timestamp controls cache age; rate-limit retries must still observe elapsed waiting.
  const limitClock = () =>
    input.now instanceof Date ? new Date(input.now.getTime() + Date.now() - started) : clock();
  const readCache = async (maxAge: number): Promise<BookCandidate[] | null> => {
    const [cached] = await input.db
      .select()
      .from(bookSearchCache)
      .where(eq(bookSearchCache.key, key));
    const age = cached ? clock().getTime() - cached.fetchedAt.getTime() : -1;
    if (age < 0 || age > maxAge) return null;
    const payload = bookCandidateSchema.array().safeParse(cached?.payload);
    return payload.success ? payload.data : null;
  };
  const readFresh = () => (input.skipCache ? Promise.resolve(null) : readCache(DAY - 1));
  const cached = await readFresh();
  if (cached) return { outcome: 'ok', stale: false, books: cached };

  const sleep = input.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** One call a second for the whole app. A replica may fill the shared cache while this caller waits. */
  const takeSlot = async (): Promise<
    { taken: true } | { taken: false; books: BookCandidate[] | null; retryAfterSeconds: number }
  > => {
    for (let attempt = 0; ; attempt++) {
      const { allowed, retryAfterSeconds } = await consumeRateLimit({
        db: input.db,
        key: 'openlibrary:search',
        windowSeconds: 1,
        max: 1,
        now: limitClock(),
      });
      if (allowed) return { taken: true };
      if (attempt < 3) await sleep(retryAfterSeconds * 1000);
      const books = await readFresh();
      if (books || attempt === 3) return { taken: false, books, retryAfterSeconds };
    }
  };

  let answeredBy = query.mode === 'any' ? 'words' : query.mode;
  /**
   * Open Library cannot answer some broad words at all ("educated", "war"), but finds them as titles. So a word search
   * that is slow or failed gets a title search beside it, and the first one to find something answers.
   */
  const ask = async (): Promise<BookCandidate[]> => {
    const first = input.client.search(query);
    if (query.mode !== 'any') return first;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), input.slowMs ?? SLOW_MS);
    });
    try {
      const books = await Promise.race([first, slow]);
      if (books) return books;
    } catch (error) {
      if (!worthTitleSearch(error)) throw error;
    } finally {
      clearTimeout(timer);
    }
    const byTitle = async () => {
      const slot = await takeSlot();
      const books = slot.taken
        ? await input.client.search({ mode: 'title', title: query.text })
        : slot.books;
      // No such title says nothing about the words, so that is still the word search's answer to give.
      if (!books?.length) return first;
      answeredBy = 'title';
      return books;
    };
    // When both fail, the word search's error is the one to report.
    return Promise.any([first, byTitle()]).catch(() => first);
  };

  // The log says how a search went, never what was searched for or by whom.
  const seen = () => ({ mode: query.mode, ms: Date.now() - started });
  const failure = async (reason: string, retryAfterSeconds = 1): Promise<BookSearchResult> => {
    const books = await readCache(30 * DAY);
    logger.warn('book search failed', { ...seen(), reason, stale: books !== null });
    return books
      ? { outcome: 'ok', stale: true, books }
      : { outcome: 'unavailable', retryAfterSeconds };
  };

  const slot = await takeSlot();
  if (!slot.taken)
    return slot.books
      ? { outcome: 'ok', stale: false, books: slot.books }
      : failure('rate_limited', slot.retryAfterSeconds);
  let found: BookCandidate[];
  try {
    found = await ask();
  } catch (error) {
    if (error instanceof OpenLibraryInputError) throw error;
    return failure(
      reasonFor(error),
      error instanceof OpenLibraryHttpError ? error.retryAfterSeconds : 1,
    );
  }
  logger.info('book search answered', { ...seen(), answeredBy, books: found.length });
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
