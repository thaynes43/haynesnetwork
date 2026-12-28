import {
  OpenLibraryBodyError,
  OpenLibraryHttpError,
  OpenLibraryInputError,
  OpenLibraryNetworkError,
  OpenLibraryTimeoutError,
} from './errors';
import { normalizeIsbn } from './isbn';
import {
  searchEditionSchema,
  searchWorkSchema,
  searchResponseSchema,
  type BookCandidate,
  type BookSearchQuery,
} from './schemas';

const WORK_FIELDS = 'key,title,author_name,first_publish_year,cover_i,language';
const EDITION_FIELDS = 'editions,editions.key,editions.title,editions.isbn,editions.language';

/**
 * Editions more than double the time of a broad search (measured from the live pods 2026-12-28: median 6.2 s with
 * them, 2.7 s without), so they are asked for only when an author or an ISBN already narrows the search.
 */
const fieldsFor = (query: BookSearchQuery) =>
  query.mode === 'isbn' || (query.mode === 'title' && query.author)
    ? `${WORK_FIELDS},${EDITION_FIELDS}`
    : WORK_FIELDS;

/** Open Library gives up on a slow search itself, with a 503 after 10 to 12 s. Wait for that answer. */
export const OPENLIBRARY_TIMEOUT_MS = 15_000;

const clean = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
export function normalizeBookSearchQuery(query: BookSearchQuery): BookSearchQuery {
  if (query.mode === 'isbn') return { mode: 'isbn', isbn: normalizeIsbn(query.isbn) };
  if (query.mode === 'any') {
    const text = clean(query.text);
    if ([...text].length < 3)
      throw new OpenLibraryInputError('Enter at least 3 characters, or search by title.');
    return { mode: 'any', text };
  }
  const title = clean(query.title);
  if (!title) throw new OpenLibraryInputError('Enter a title');
  const author = query.author ? clean(query.author) : '';
  return { mode: 'title', title, ...(author ? { author } : {}) };
}

export function openLibraryCoverUrl(coverId: number, size: 'S' | 'M' | 'L' = 'M'): string {
  if (!Number.isSafeInteger(coverId) || coverId <= 0)
    throw new OpenLibraryInputError('Invalid cover id');
  return `https://covers.openlibrary.org/b/id/${coverId}-${size}.jpg`;
}

export interface OpenLibraryClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Read-only, one attempt, no key and no identifying headers (DESIGN-056 D-01). */
export class OpenLibraryClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  constructor(options: OpenLibraryClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? process.env.OPENLIBRARY_BASE_URL ?? 'https://openlibrary.org';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? OPENLIBRARY_TIMEOUT_MS;
  }

  async search(input: BookSearchQuery): Promise<BookCandidate[]> {
    const query = normalizeBookSearchQuery(input);
    const url = new URL('/search.json', this.baseUrl);
    if (query.mode === 'any') url.searchParams.set('q', query.text);
    if (query.mode === 'title') {
      url.searchParams.set('title', query.title);
      if (query.author) url.searchParams.set('author', query.author);
    }
    if (query.mode === 'isbn') url.searchParams.set('q', `isbn:${query.isbn}`);
    url.searchParams.set('fields', fieldsFor(query));
    url.searchParams.set('limit', '20');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url.toString(), {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': 'book-list-app/1.0' },
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) throw new OpenLibraryTimeoutError();
        throw new OpenLibraryNetworkError();
      }
      if (!response.ok) {
        if (response.status === 422 && query.mode !== 'isbn') {
          throw new OpenLibraryInputError(
            query.mode === 'title'
              ? 'Try a longer title or add the author.'
              : 'Try a longer search, or search by title.',
          );
        }
        const retry = Number(response.headers.get('retry-after'));
        throw new OpenLibraryHttpError(
          response.status,
          Number.isFinite(retry) && retry > 0 ? Math.ceil(retry) : 1,
        );
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        if (controller.signal.aborted) throw new OpenLibraryTimeoutError();
        throw new OpenLibraryBodyError();
      }
      const parsed = searchResponseSchema.safeParse(body);
      if (!parsed.success) throw new OpenLibraryBodyError();
      const works = new Map<string, BookCandidate>();
      for (const raw of parsed.data.docs) {
        const parsedDoc = searchWorkSchema.safeParse(raw);
        if (!parsedDoc.success) continue;
        const doc = parsedDoc.data;
        const rawEditions =
          doc.editions &&
          typeof doc.editions === 'object' &&
          'docs' in doc.editions &&
          Array.isArray(doc.editions.docs)
            ? doc.editions.docs
            : [];
        const editions = rawEditions.flatMap((raw: unknown) => {
          const parsedEdition = searchEditionSchema.safeParse(raw);
          if (!parsedEdition.success) return [];
          const edition = parsedEdition.data;
          const isbns = (edition.isbn ?? []).flatMap((isbn) => {
            try {
              return [normalizeIsbn(isbn)];
            } catch {
              return [];
            }
          });
          return [{ edition, isbns }];
        });
        const matched =
          query.mode === 'isbn'
            ? editions.find(({ isbns }) => isbns.includes(query.isbn))
            : editions[0];
        const workKey = doc.key.replace('/works/', '');
        const candidate: BookCandidate = {
          workKey,
          title: doc.title,
          authors: doc.author_name ?? [],
          firstPublishYear: doc.first_publish_year ?? null,
          coverId: doc.cover_i && doc.cover_i > 0 ? doc.cover_i : null,
          languages: doc.language ?? [],
          edition: matched
            ? {
                key: matched.edition.key.replace('/books/', ''),
                title: matched.edition.title,
                isbn13: query.mode === 'isbn' ? query.isbn : (matched.isbns[0] ?? null),
                language: matched.edition.language?.[0] ?? null,
              }
            : null,
        };
        const previous = works.get(workKey);
        if (!previous || (!previous.edition && candidate.edition)) works.set(workKey, candidate);
      }
      if (parsed.data.docs.length > 0 && works.size === 0) throw new OpenLibraryBodyError();
      return [...works.values()].slice(0, 20);
    } finally {
      clearTimeout(timer);
    }
  }
}

export function openLibraryClient(options: OpenLibraryClientOptions = {}): OpenLibraryClient {
  return new OpenLibraryClient(options);
}
