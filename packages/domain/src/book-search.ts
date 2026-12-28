// ADR-127 / DESIGN-056 D-01, D-02 — submitted searches only, with shared cache and rate limit.
import { bookSearchCache, type Database } from '@hnet/db';
import {
  bookCandidateSchema,
  normalizeBookSearchQuery,
  OpenLibraryError,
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

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Most word searches answer in under 4 s; past that, Open Library often gives up on them (DESIGN-056 D-01). */
const SLOW_MS = 4_000;

/** A refused input stays refused, and a 429 asks for no more calls. */
const isFinal = (error: unknown) =>
  !(error instanceof OpenLibraryError) ||
  error instanceof OpenLibraryInputError ||
  (error instanceof OpenLibraryHttpError && error.status === 429);

/** Spelled out: the production build shortens class names, so `error.name` would log nonsense. */
const reasonFor = (error: OpenLibraryError): string => {
  if (error instanceof OpenLibraryHttpError) return `http_${error.status}`;
  if (error instanceof OpenLibraryTimeoutError) return 'timeout';
  return error instanceof OpenLibraryNetworkError ? 'network' : 'bad_answer';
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
  let freshFor = DAY;
  /**
   * Open Library cannot answer some broad words at all ("educated", "war"), but finds them as titles. So a word search
   * that is slow gets a title search started beside it, ready in case the words fail. The words decide whenever they
   * answer: as titles, an author's name finds only the books about them.
   */
  const ask = async (): Promise<BookCandidate[]> => {
    const words = input.client.search(query);
    if (query.mode !== 'any') return words;
    let settled = false; // nothing left for a title search to help with
    const failed = words.then(
      () => {
        settled = true;
        return false;
      },
      (error: unknown) => {
        settled = isFinal(error);
        return true;
      },
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), input.slowMs ?? SLOW_MS);
    });
    const wanted = await Promise.race([failed, slow]);
    clearTimeout(timer);
    if (!wanted || settled) return words;

    const byTitle = (async () => {
      const slot = await takeSlot();
      if (!slot.taken) return slot.books;
      return settled ? null : input.client.search({ mode: 'title', title: query.text });
    })();
    byTitle.catch(() => undefined); // read below, and only if the words fail
    try {
      return await words;
    } catch (error) {
      if (isFinal(error)) throw error;
      const books = await byTitle.catch((titleError: unknown) => {
        if (titleError instanceof OpenLibraryError) return null;
        throw titleError;
      });
      // No such title says nothing about the words, so the search still failed.
      if (!books?.length) throw error;
      answeredBy = 'title';
      freshFor = HOUR;
      return books;
    }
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
    // A fault of ours is not an outage of theirs.
    if (!(error instanceof OpenLibraryError) || error instanceof OpenLibraryInputError) throw error;
    return failure(
      reasonFor(error),
      error instanceof OpenLibraryHttpError ? error.retryAfterSeconds : 1,
    );
  }
  logger.info('book search answered', { ...seen(), answeredBy, books: found.length });
  // Dated back, a title's answer is asked for again after an hour: the words may be answered by then.
  const fetchedAt = new Date(clock().getTime() - (DAY - freshFor));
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
      .where(lt(bookSearchCache.fetchedAt, new Date(clock().getTime() - 30 * DAY)));
  });
  return { outcome: 'ok', stale: false, books: found };
}
