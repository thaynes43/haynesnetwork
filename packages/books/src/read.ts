// ADR-046 / DESIGN-024 (PLAN-023) — the READ-ONLY Kavita + Audiobookshelf clients (@hnet/books/read).
// There is deliberately NO write client and NO ./write export: Kavita/ABS are the source of truth for
// book media (hard rule 4 extension); the app only reads (sync IN + authed cover proxy). ABS and Kavita's
// password path manage a session token (Kavita JWT + apiKey, ABS bearer) with lazy, shared login + one
// 401 re-auth; Kavita's key path (OP1539) sends its auth key in the `x-api-key` header on every call.
import {
  absAuthorsResponseSchema,
  absCollectionsResponseSchema,
  absItemSchema,
  absItemsPageSchema,
  absLibrariesSchema,
  absLoginSchema,
  absUserSchema,
  kavitaCollectionListSchema,
  kavitaLibrarySchema,
  kavitaLoginSchema,
  kavitaReadingListItemListSchema,
  kavitaReadingListListSchema,
  kavitaSeriesListSchema,
  kavitaSeriesMetadataSchema,
  kavitaVolumeListSchema,
  type AbsAuthor,
  type AbsCollection,
  type AbsItem,
  type AbsLibrary,
  type AbsLogin,
  type AbsMediaProgress,
  type KavitaCollection,
  type KavitaLibrary,
  type KavitaReadingList,
  type KavitaReadingListItem,
  type KavitaSeries,
  type KavitaSeriesMetadata,
  type KavitaVolume,
} from './schemas';
import { z } from 'zod';
import type { KavitaAuth } from './config';
import { BooksAuthError, BooksHttpError } from './errors';
import { parseJson, rawFetch, scrubError } from './http';

export interface BooksClientOptions {
  baseUrl: string;
  username: string;
  password: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** OP1539 — Kavita signs in by auth key (preferred) or password; see KavitaAuth in ./config. */
export interface KavitaClientOptions {
  baseUrl: string;
  auth: KavitaAuth;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * The header Kavita 0.9.2 reads an auth key from (Kavita.Common/Constants/Headers.cs `ApiKey`;
 * AuthKeyAuthenticationHandler.ExtractAuthKey takes it on any `[Authorize]` endpoint, after the
 * `apiKey` query, which the app never uses on this path).
 */
export const KAVITA_API_KEY_HEADER = 'x-api-key';

/** Kavita LibraryType → the app media_kind. 2=Book (EBooks) → 'book'; 1=Comic → 'comic'. */
export function kavitaLibraryKind(type: number): 'book' | 'comic' | null {
  if (type === 2) return 'book';
  if (type === 1) return 'comic';
  return null; // Manga (0) / LightNovel (4) / Images (3) — not surfaced in v1
}

// ---------------------------------------------------------------------------
// Kavita
// ---------------------------------------------------------------------------

const paginationHeaderSchema = z.object({ totalItems: z.number().int().nullable().optional() });

/**
 * Read the list total from Kavita's `Pagination` response header. Returns NULL when the header is
 * absent or malformed — the caller decides what a missing total means (adversarial-review fix: a
 * silent page-length fallback PROVES completion on a full first page, which would let a paged
 * reconcile delete the unseen tail).
 */
function totalFromPaginationHeader(response: Response): number | null {
  const header = response.headers.get('Pagination');
  if (header) {
    try {
      const parsed = paginationHeaderSchema.safeParse(JSON.parse(header));
      if (parsed.success && typeof parsed.data.totalItems === 'number') return parsed.data.totalItems;
    } catch {
      // malformed header — not authoritative
    }
  }
  return null;
}

export interface KavitaSeriesPage {
  items: KavitaSeries[];
  /** The header total when authoritative, else the PAGE length (the legacy fallback value). */
  total: number;
  /**
   * True when `total` came from the `Pagination` response header. False = the page-length
   * fallback — a FULL page with this false cannot prove the read is complete, so
   * completion-sensitive callers (the books-collections-sync reconcile scoping) must treat it as
   * TRUNCATED unless the page came back SHORT (a short page is an honest end-of-list).
   */
  hasAuthoritativeTotal: boolean;
}

export interface KavitaReadingListPage {
  items: KavitaReadingList[];
  total: number;
  /** Same contract as KavitaSeriesPage.hasAuthoritativeTotal. */
  hasAuthoritativeTotal: boolean;
}

/** Password path: one signed-in Kavita session. */
interface KavitaSession {
  token: string;
  /** The user's API key from the login answer — the pre-0.9.2 cover endpoint's `?apiKey=`. */
  apiKey: string;
}

export class KavitaClient {
  private readonly baseUrl: string;
  private readonly opts: KavitaClientOptions;
  /** Password path only: the signed-in session (JWT + the user's cover apiKey). */
  private session: KavitaSession | null = null;
  /**
   * Password path only: the login in progress, shared by every request that needs a session meanwhile
   * (the ABS pattern since #1132) — a burst of requests meeting an expired JWT signs in once, not once each.
   */
  private pendingLogin: Promise<KavitaSession> | null = null;

  constructor(options: KavitaClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.opts = options;
  }

  /** Which sign-in this client uses (OP1539); never the credential itself. */
  get authKind(): KavitaAuth['kind'] {
    return this.opts.auth.kind;
  }

  private login(auth: Extract<KavitaAuth, { kind: 'password' }>): Promise<KavitaSession> {
    this.pendingLogin ??= this.requestLogin(auth).finally(() => {
      this.pendingLogin = null;
    });
    return this.pendingLogin;
  }

  private async currentSession(auth: Extract<KavitaAuth, { kind: 'password' }>): Promise<KavitaSession> {
    return this.session ?? this.login(auth);
  }

  /**
   * After a 401: forget the refused session and sign in again, once. If another request already replaced
   * it, use that newer session instead of signing in a second time.
   */
  private async renewSession(
    auth: Extract<KavitaAuth, { kind: 'password' }>,
    refused: KavitaSession,
  ): Promise<KavitaSession> {
    if (this.session === refused) this.session = null;
    return this.currentSession(auth);
  }

  private async requestLogin(auth: Extract<KavitaAuth, { kind: 'password' }>): Promise<KavitaSession> {
    const url = `${this.baseUrl}/api/Account/login`;
    let response: Response;
    try {
      response = await rawFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: auth.username, password: auth.password }),
        retries: 0,
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
        redact: [auth.password],
      });
    } catch (error) {
      throw new BooksAuthError('Kavita', error instanceof Error ? error.message : undefined);
    }
    const login = await parseJson(response, kavitaLoginSchema, 'POST', url);
    const session: KavitaSession = { token: login.token, apiKey: login.apiKey };
    this.session = session;
    return session;
  }

  /** A key-path 401: the key itself was refused. Never retried (there is no token to renew). */
  private keyRefused(method: string, path: string): BooksAuthError {
    return new BooksAuthError(
      'Kavita',
      `the auth key was refused (HTTP 401 on ${method} ${path.split('?')[0]}) — check KAVITA_API_KEY`,
    );
  }

  /**
   * Run an authed GET/POST. Key path: the key in the `x-api-key` header, a 401 is a refused key. Password
   * path: a Bearer JWT, signing in first (shared) and re-signing in once on a 401.
   */
  private async authed(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    const doFetch = (
      authHeader: Record<string, string>,
      redact: readonly string[],
      redirect?: RequestRedirect,
    ): Promise<Response> =>
      rawFetch(url, {
        method,
        headers: {
          ...authHeader,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        retries: method === 'GET' ? 2 : 0,
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
        redact,
        ...(redirect ? { redirect } : {}),
      });

    const auth = this.opts.auth;
    if (auth.kind === 'apiKey') {
      try {
        // `manual`: the custom key header must never follow a redirect to another origin.
        return await doFetch({ [KAVITA_API_KEY_HEADER]: auth.apiKey }, [auth.apiKey], 'manual');
      } catch (error) {
        if (error instanceof BooksHttpError && error.status === 401) throw this.keyRefused(method, path);
        throw error;
      }
    }

    const session = await this.currentSession(auth);
    const bearer = (s: KavitaSession) => ({ Authorization: `Bearer ${s.token}` });
    try {
      return await doFetch(bearer(session), [session.token, session.apiKey]);
    } catch (error) {
      if (error instanceof BooksHttpError && error.status === 401) {
        const renewed = await this.renewSession(auth, session);
        return doFetch(bearer(renewed), [renewed.token, renewed.apiKey]);
      }
      throw error;
    }
  }

  async listLibraries(): Promise<KavitaLibrary[]> {
    const response = await this.authed('GET', '/api/Library/libraries');
    return parseJson(response, z.array(kavitaLibrarySchema), 'GET', '/api/Library/libraries');
  }

  /**
   * One page of series in a library, filtered server-side (all-v2 FilterV2Dto: field 19 = Library,
   * comparison 0 = Equal, combination 1 = AND). The total is read from the `Pagination` response header.
   */
  async listSeriesPage(
    libraryId: number,
    pageNumber: number,
    pageSize: number,
  ): Promise<KavitaSeriesPage> {
    const path = `/api/Series/all-v2?PageNumber=${pageNumber}&PageSize=${pageSize}`;
    const filter = {
      statements: [{ comparison: 0, field: 19, value: String(libraryId) }],
      combination: 1,
      limitTo: 0,
    };
    const response = await this.authed('POST', path, filter);
    const items = await parseJson(response, kavitaSeriesListSchema, 'POST', path);
    const headerTotal = totalFromPaginationHeader(response);
    return {
      items,
      total: headerTotal ?? items.length,
      hasAuthoritativeTotal: headerTotal !== null,
    };
  }

  /**
   * ADR-066 / DESIGN-038 D-02 (PLAN-051) — all collections visible to the service user
   * (`GET /api/Collection` — AppUserCollectionDto[], verified v0.9.0.2). Unpaged upstream.
   */
  async listCollections(): Promise<KavitaCollection[]> {
    const response = await this.authed('GET', '/api/Collection');
    return parseJson(response, kavitaCollectionListSchema, 'GET', '/api/Collection');
  }

  /**
   * DESIGN-038 D-02 — one page of a COLLECTION's series, filtered server-side (the shipped
   * `listSeriesPage` idiom on the same all-v2 endpoint: field 7 = CollectionTags, comparison 0 =
   * Equal — `HasCollectionTags` treats Equal/Contains identically, verified v0.9.0.2 source).
   */
  async listCollectionSeriesPage(
    collectionId: number,
    pageNumber: number,
    pageSize: number,
  ): Promise<KavitaSeriesPage> {
    const path = `/api/Series/all-v2?PageNumber=${pageNumber}&PageSize=${pageSize}`;
    const filter = {
      statements: [{ comparison: 0, field: 7, value: String(collectionId) }],
      combination: 1,
      limitTo: 0,
    };
    const response = await this.authed('POST', path, filter);
    const items = await parseJson(response, kavitaSeriesListSchema, 'POST', path);
    const headerTotal = totalFromPaginationHeader(response);
    return {
      items,
      total: headerTotal ?? items.length,
      hasAuthoritativeTotal: headerTotal !== null,
    };
  }

  /**
   * DESIGN-038 D-02 — one page of the user's reading lists
   * (`POST /api/ReadingList/lists?PageNumber=&PageSize=&includePromoted=true` — the route is
   * POST-with-query-pagination, verified v0.9.0.2 + live-probed; total from the Pagination header).
   */
  async listReadingListsPage(pageNumber: number, pageSize: number): Promise<KavitaReadingListPage> {
    const path = `/api/ReadingList/lists?PageNumber=${pageNumber}&PageSize=${pageSize}&includePromoted=true`;
    const response = await this.authed('POST', path);
    const items = await parseJson(response, kavitaReadingListListSchema, 'POST', path);
    const headerTotal = totalFromPaginationHeader(response);
    return {
      items,
      total: headerTotal ?? items.length,
      hasAuthoritativeTotal: headerTotal !== null,
    };
  }

  /**
   * DESIGN-024 D-01 amendment (detail-page parity) — one series' rich metadata
   * (`GET /api/Series/metadata?seriesId=` — SeriesMetadataDto: summary/genres/publishers/language/
   * releaseYear, verified live 2026-07-17). The series LIST carries none of this, so the books-sync
   * calls this per CHANGED series (the change-gate). Read-only, like every @hnet/books surface.
   */
  async getSeriesMetadata(seriesId: string): Promise<KavitaSeriesMetadata> {
    const path = `/api/Series/metadata?seriesId=${encodeURIComponent(seriesId)}`;
    const response = await this.authed('GET', path);
    return parseJson(response, kavitaSeriesMetadataSchema, 'GET', path);
  }

  /**
   * Issue #661 (DESIGN-024 D-01 amendment 2026-10-04) — the volumes and chapters a series holds
   * (`GET /api/Series/volumes?seriesId=` — VolumeDto[] with ChapterDto[]). In an EBooks library each
   * chapter is one book file with its own title/ISBN/writers, which the series list never carries.
   * The books-sync calls this per new or changed BOOK series (the change-gate) and keeps the result
   * as the mirror row's held books. Read-only.
   */
  async listSeriesVolumes(seriesId: string): Promise<KavitaVolume[]> {
    const path = `/api/Series/volumes?seriesId=${encodeURIComponent(seriesId)}`;
    const response = await this.authed('GET', path);
    return parseJson(response, kavitaVolumeListSchema, 'GET', path);
  }

  /**
   * DESIGN-038 D-02/D-09 — a reading list's items WITH their explicit positions
   * (`GET /api/ReadingList/items?readingListId=` — ReadingListItemDto[], CHAPTER-grain; the
   * mirror dedupes to series grain at the earliest `order`). Unpaged upstream.
   */
  async listReadingListItems(readingListId: number): Promise<KavitaReadingListItem[]> {
    const path = `/api/ReadingList/items?readingListId=${readingListId}`;
    const response = await this.authed('GET', path);
    return parseJson(response, kavitaReadingListItemListSchema, 'GET', path);
  }

  /**
   * Fetch a series cover image server-side; the app cover PROXY streams the bytes, so no credential ever
   * reaches the browser. Returns the RAW Response so the caller decides on status (a 404 upstream → the
   * fallback tile, not a thrown 500).
   *
   * OP1539 — where the credential comes from: on the KEY path it is the configured `KAVITA_API_KEY`, in
   * the `x-api-key` header (0.9.2's series-cover is a normal `[Authorize]` + `[SeriesAccess]` endpoint),
   * never in the URL, never sent on through a redirect, and a 401 is not retried (the key was refused). On the PASSWORD path it is
   * the `apiKey` the login answer carries, in the `?apiKey=` query as before (pre-0.9.2 Kavita reads it
   * there), and a 401 renews the shared session once.
   */
  async fetchSeriesCover(seriesId: string): Promise<Response> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const coverUrl = `${this.baseUrl}/api/Image/series-cover?seriesId=${encodeURIComponent(seriesId)}`;
    const auth = this.opts.auth;
    if (auth.kind === 'apiKey') {
      // `manual`: a 3xx comes back as is (→ the fallback tile) and the key header never follows it.
      try {
        return await fetchImpl(coverUrl, {
          headers: { [KAVITA_API_KEY_HEADER]: auth.apiKey, Accept: 'image/*' },
          signal: AbortSignal.timeout(10_000),
          redirect: 'manual',
        });
      } catch (error) {
        throw scrubError(error, [auth.apiKey]);
      }
    }
    const attempt = async (session: KavitaSession): Promise<Response> => {
      try {
        return await fetchImpl(`${coverUrl}&apiKey=${encodeURIComponent(session.apiKey)}`, {
          headers: { Accept: 'image/*' },
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        throw scrubError(error, [session.apiKey]); // the key is in this URL, and fetch may quote it
      }
    };
    const session = await this.currentSession(auth);
    const response = await attempt(session);
    if (response.status === 401) return attempt(await this.renewSession(auth, session));
    return response;
  }
}

// ---------------------------------------------------------------------------
// Audiobookshelf
// ---------------------------------------------------------------------------

export interface AbsItemsPageResult {
  items: AbsItem[];
  total: number;
}

/**
 * The bearer from an ABS login answer (OP1552): `accessToken` first (2.26+, the only one ABS 3 returns),
 * else the old `token` (2.x). Neither → BooksAuthError, never a request with an empty bearer.
 */
export function absBearerFromLogin(login: AbsLogin): string {
  const bearer = login.user.accessToken || login.user.token;
  if (!bearer) {
    throw new BooksAuthError(
      'Audiobookshelf',
      'the login answer has neither user.accessToken nor user.token',
    );
  }
  return bearer;
}

export class AudiobookshelfClient {
  private readonly baseUrl: string;
  private readonly opts: BooksClientOptions;
  private token: string | null = null;
  /**
   * The login in progress, shared by every request that needs a token meanwhile. An ABS 2.26+ access
   * token expires after an hour, so a long-lived client (the web cover proxy, a long sync) signs in
   * again on the first 401 after that; concurrent requests then share one login (one ABS session)
   * instead of opening one each.
   */
  private pendingLogin: Promise<string> | null = null;

  constructor(options: BooksClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.opts = options;
  }

  private login(): Promise<string> {
    this.pendingLogin ??= this.requestLogin().finally(() => {
      this.pendingLogin = null;
    });
    return this.pendingLogin;
  }

  /** The current bearer, signing in first when there is none. */
  private async currentToken(): Promise<string> {
    return this.token ?? this.login();
  }

  /**
   * After a 401: forget the refused bearer and sign in again, once. If another request already
   * replaced it, use that newer token instead of signing in a second time.
   */
  private async renewToken(refused: string): Promise<string> {
    if (this.token === refused) this.token = null;
    return this.currentToken();
  }

  private async requestLogin(): Promise<string> {
    const url = `${this.baseUrl}/login`;
    let response: Response;
    try {
      response = await rawFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: this.opts.username, password: this.opts.password }),
        retries: 0,
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      });
    } catch (error) {
      throw new BooksAuthError('Audiobookshelf', error instanceof Error ? error.message : undefined);
    }
    const login = await parseJson(response, absLoginSchema, 'POST', url);
    const token = absBearerFromLogin(login);
    this.token = token;
    return token;
  }

  private async authed(path: string): Promise<Response> {
    const url = `${this.baseUrl}${path}`;
    const doFetch = (token: string): Promise<Response> =>
      rawFetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        timeoutMs: this.opts.timeoutMs,
        fetchImpl: this.opts.fetchImpl,
      });
    const token = await this.currentToken();
    try {
      return await doFetch(token);
    } catch (error) {
      if (error instanceof BooksHttpError && error.status === 401) {
        return doFetch(await this.renewToken(token));
      }
      throw error;
    }
  }

  /** The bearer token (used server-side by the cover proxy's Authorization header). */
  async bearerToken(): Promise<string> {
    return this.currentToken();
  }

  async listLibraries(): Promise<AbsLibrary[]> {
    const response = await this.authed('/api/libraries');
    const parsed = await parseJson(response, absLibrariesSchema, 'GET', '/api/libraries');
    return parsed.libraries;
  }

  /**
   * ADR-066 / DESIGN-038 D-02 (PLAN-051) — all collections visible to the service user
   * (`GET /api/collections`). The per-collection `books` array is returned
   * `collectionBook.order ASC` (verified v2.35.1 source) — the array order IS the curated order,
   * so ABS collections mirror as ORDERED.
   */
  async listCollections(): Promise<AbsCollection[]> {
    const response = await this.authed('/api/collections');
    const parsed = await parseJson(response, absCollectionsResponseSchema, 'GET', '/api/collections');
    return parsed.collections;
  }

  async listItemsPage(libraryId: string, page: number, limit: number): Promise<AbsItemsPageResult> {
    const path = `/api/libraries/${encodeURIComponent(libraryId)}/items?limit=${limit}&page=${page}`;
    const response = await this.authed(path);
    const parsed = await parseJson(response, absItemsPageSchema, 'GET', path);
    return { items: parsed.results, total: parsed.total ?? parsed.results.length };
  }

  /** Complete declared author records. Native library pages omit these on ABS 2.35.x. */
  async getItem(itemId: string): Promise<AbsItem> {
    const path = `/api/items/${encodeURIComponent(itemId)}?expanded=1`;
    const response = await this.authed(path);
    const item = await parseJson(response, absItemSchema, 'GET', path);
    if (item.id !== itemId) throw new Error('Audiobookshelf item identity mismatch');
    return item;
  }

  /**
   * ADR-053 / DESIGN-026 D-07 (PLAN-029 — per-user read-state) — read ANY user's per-item listening
   * progress via the ADMIN/service token (`GET /api/users/{id}` → `mediaProgress[]`). The join key back
   * to books_items is each entry's `libraryItemId` (= books_items.external_id for ABS rows). Returns the
   * (possibly empty) progress array; the per-user book-read seam maps it to user_book_progress.
   */
  async getUserProgress(userId: string): Promise<AbsMediaProgress[]> {
    const path = `/api/users/${encodeURIComponent(userId)}`;
    const response = await this.authed(path);
    const parsed = await parseJson(response, absUserSchema, 'GET', path);
    return parsed.mediaProgress ?? [];
  }

  /**
   * DESIGN-026 D-04 amendment (group-card art) — a library's authors (`GET /api/libraries/{id}/authors`).
   * Feeds the in-process author DIRECTORY the grouped-by-Author walls use to attach portrait art:
   * `imagePath` presence is the populated-value gate (a card never points at a photo ABS doesn't hold).
   * Read-only, like every @hnet/books surface.
   */
  async listAuthors(libraryId: string): Promise<AbsAuthor[]> {
    const path = `/api/libraries/${encodeURIComponent(libraryId)}/authors`;
    const response = await this.authed(path);
    const parsed = await parseJson(response, absAuthorsResponseSchema, 'GET', path);
    return parsed.authors;
  }

  /**
   * Fetch an AUTHOR photo server-side (`GET /api/authors/{id}/image` — bearer in a SERVER-SIDE
   * header). Mirrors fetchItemCover exactly: pass `variant` for the upstream-resized tile (verified
   * live 2026-07-13: a 400×267 WebP original becomes a ~2.7 KB 300-wide WebP), omit it for the
   * original (the proxy's fallback tier). Returns the RAW Response (an authorless 404 → the caller's
   * fallback, never a thrown 500); re-auths once on a 401.
   */
  async fetchAuthorImage(
    authorId: string,
    variant?: { width: number; format: 'webp' | 'jpeg' },
  ): Promise<Response> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const query = variant ? `?width=${variant.width}&format=${variant.format}` : '';
    const url = `${this.baseUrl}/api/authors/${encodeURIComponent(authorId)}/image${query}`;
    const attempt = (token: string): Promise<Response> =>
      fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'image/*' },
        signal: AbortSignal.timeout(10_000),
      });
    const token = await this.currentToken();
    const response = await attempt(token);
    if (response.status === 401) return attempt(await this.renewToken(token));
    return response;
  }

  /**
   * Fetch a library-item cover image server-side (bearer in a SERVER-SIDE header — never the browser). The
   * app cover PROXY streams the bytes. Returns the RAW Response so the caller decides on status (a 404 →
   * the fallback tile). Re-auths once on a 401.
   *
   * F-06 / ADR-041 idiom: ABS resizes + re-encodes covers UPSTREAM via `?width=&format=` (verified live
   * 2026-07-12: a ~20 KB JPEG original becomes a ~10–14 KB 300-wide WebP) — pass `variant` to request the
   * sized tile; omit it for the original (the proxy's per-image fallback tier).
   */
  async fetchItemCover(
    itemId: string,
    variant?: { width: number; format: 'webp' | 'jpeg' },
  ): Promise<Response> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const query = variant ? `?width=${variant.width}&format=${variant.format}` : '';
    const url = `${this.baseUrl}/api/items/${encodeURIComponent(itemId)}/cover${query}`;
    const attempt = (token: string): Promise<Response> =>
      fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'image/*' },
        signal: AbortSignal.timeout(10_000),
      });
    const token = await this.currentToken();
    const response = await attempt(token);
    if (response.status === 401) return attempt(await this.renewToken(token));
    return response;
  }
}

// ---------------------------------------------------------------------------
// Env factory
// ---------------------------------------------------------------------------

export interface BooksReadClients {
  kavita: KavitaClient;
  audiobookshelf: AudiobookshelfClient;
}

/** Build both read clients from a resolved BooksEnvConfig (see assertBooksEnv). */
export function booksReadClients(
  config: {
    kavita: { baseUrl: string; auth: KavitaAuth };
    audiobookshelf: { baseUrl: string; username: string; password: string };
  },
  fetchImpl?: typeof fetch,
): BooksReadClients {
  return {
    kavita: new KavitaClient({
      baseUrl: config.kavita.baseUrl,
      auth: config.kavita.auth,
      ...(fetchImpl ? { fetchImpl } : {}),
    }),
    audiobookshelf: new AudiobookshelfClient({
      ...config.audiobookshelf,
      ...(fetchImpl ? { fetchImpl } : {}),
    }),
  };
}
