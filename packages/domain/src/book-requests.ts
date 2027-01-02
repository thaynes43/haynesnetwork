// ADR-055 / DESIGN-028 (PLAN-044) — the SINGLE WRITER for book_requests (the request / Missing ledger).
// The goodreads-sync orchestrator hands it the live shelf items (each already matched against the library
// mirror + comic-classified) and it upserts one request per want: matched → landed; unroutable comic →
// parked Missing (Kapowarr's domain, never LL); routable-unmatched → minted 'requested' for the LL push.
// ADR-101 (issue #741): every mint, change and delete goes through book-request-events.ts, which records a Request
// Event (book_request_events) in the same transaction; the bookkeeping stamps record none. The USER-initiated manual
// "Search again" (recordManualSearch) also co-writes a permission_audit row (request_book_search). The guards forbid
// any other module from touching book_requests.
import {
  GOODREADS_SHELVES,
  bookRequests,
  booksCollections,
  booksItems,
  integrationShelfItems,
  permissionAudit,
  userIntegrations,
  users,
  type BookRequestFormat,
  type BookRequestOrigin,
  type BookRequestRow,
  type BookRequestStatus,
  type BooksMediaKind,
  type DbClient,
  type Transaction,
} from '@hnet/db';
import { and, ne, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { KapowarrSearchCandidate, KapowarrVolume } from '@hnet/kapowarr/read';
import { NotFoundError } from './errors';
import type { LazyLibrarianClientBundle } from './lazylibrarian-clients';
import { inTransaction, resolveDb } from './db-client';
import {
  deleteBookRequests,
  insertBookRequest,
  stampBookRequests,
  updateBookRequests,
} from './book-request-events';
import { FOREIGN_LANGUAGE_REASON, NO_ENGLISH_EDITION_REASON } from './book-language';
import { collectionFormatForSource, llQueuedFormats, recordLlReleases } from './ll-release-record';
import { declaredCredits, pairingCreditsAgree, pairingTitleKey, type PairingCredit } from './pairing-work-identity';
import { readHeldBooks, readSourceAuthors } from './books';

// ---------------------------------------------------------------------------
// LL status → per-format request status (the domain owns the mapping; the client returns raw strings).
// ---------------------------------------------------------------------------

/**
 * Map a raw LazyLibrarian per-format status to our request status. Open/Have ⇒ landed (we HAVE it);
 * Snatched ⇒ grabbed (downloading); Wanted ⇒ wanted (actively searching — the *arr "Missing/wanted");
 * Skipped/Ignored/Matched ⇒ missing (LL is not looking — the dead-end Missing that offers "Search again").
 * An unknown/absent status returns null (leave the current status unchanged).
 */
export function mapLlStatus(raw: string | null | undefined): BookRequestStatus | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (s === 'open' || s === 'have') return 'landed';
  if (s === 'snatched') return 'grabbed';
  if (s === 'wanted') return 'wanted';
  if (s === 'skipped' || s === 'ignored' || s === 'matched') return 'missing';
  return null;
}

// ---------------------------------------------------------------------------
// ADR-055 amendment (2026-09-22) — the LL PUSH GUARD predicate. `queueBook` is an unconditional
// `UPDATE books SET Status='Wanted' WHERE BookID=?` (LL `api.py::_queuebook`) with no held-file guard, so
// every push to a format LL already holds CLOBBERS an imported book back into the search backlog, where
// LL re-searches it forever and qBittorrent rejects the re-grab as a duplicate hash. On 2026-09-22 LL
// tracked 812 books (1624 per-format rows); 564 of those rows read `Wanted`, and 292 of THOSE (155 eBook
// + 137 AudioBook) carried a real file and a library date. This is the gate every push site consults.
// ---------------------------------------------------------------------------

/** The per-format held-signals the guard reads (a structural subset of the ACL's `LlBookStatus`). */
export interface LlHeldSignals {
  ebookStatus?: string | null;
  audioStatus?: string | null;
  ebookLibrary?: string | null;
  audioLibrary?: string | null;
  ebookFile?: string | null;
  audioFile?: string | null;
}

/** LL statuses that mean "this format is in LL's library" — the same pair `mapLlStatus` maps to `landed`. */
const LL_HELD_STATUSES = new Set(['open', 'have']);

const nonBlank = (v: string | null | undefined): boolean =>
  v != null && v.trim() !== '' && v.trim().toLowerCase() !== 'none';

/**
 * Does LazyLibrarian ALREADY HOLD this format? True when LL's per-format status is `Open`/`Have`, or when
 * LL carries an import date / on-disk path for it — the file signals matter independently, because LL's
 * table holds rows that are `Skipped` or `Snatched` yet fully imported (39 + 29 of them on 2026-09-22),
 * and a status-only guard would re-queue every one of those and clobber it.
 *
 * `false` for an absent/unknown book (the caller has nothing to skip on — the honest default is to push:
 * this guard only ever SUPPRESSES a write, it never invents one).
 */
export function llFormatAlreadyHeld(
  status: LlHeldSignals | null | undefined,
  format: Extract<BookRequestFormat, 'ebook' | 'audiobook'>,
): boolean {
  if (!status) return false;
  const raw = format === 'audiobook' ? status.audioStatus : status.ebookStatus;
  if (raw != null && LL_HELD_STATUSES.has(raw.trim().toLowerCase())) return true;
  return format === 'audiobook'
    ? nonBlank(status.audioLibrary) || nonBlank(status.audioFile)
    : nonBlank(status.ebookLibrary) || nonBlank(status.ebookFile);
}

/** An automatic queue must never overwrite an in-flight download with Wanted. */
export function llFormatDownloading(
  status: LlHeldSignals | null | undefined,
  format: Extract<BookRequestFormat, 'ebook' | 'audiobook'>,
): boolean {
  const raw = format === 'audiobook' ? status?.audioStatus : status?.ebookStatus;
  return raw?.trim().toLowerCase() === 'snatched';
}

// ---------------------------------------------------------------------------------------------------
// One LL searchBook per book (issue #644) — the cross-JOB leg.
//
// LazyLibrarian's `searchBook` IGNORES its `type` parameter and searches every format of the book that is
// `Wanted`. goodreads-sync, format-pairing and the collection force-search run as SEPARATE cron jobs, so
// they cannot share an in-memory coverage map; they share `book_requests.last_searched_at` instead. Every
// leg stamps the rows it searched, and each unattended leg skips ONLY the `searchBook` when the book was
// searched within `LL_RECENT_SEARCH_WINDOW_MS` AND LazyLibrarian already shows every format the leg would
// search as `Wanted` — i.e. the recent search covered it. A format the leg is about to FLIP to Wanted is
// never skipped (the earlier search could not have covered it), and `queueBook` is still issued.
// ---------------------------------------------------------------------------------------------------

/** How recent another job's search must be for it to count as covering this one (same-hour rule). */
export const LL_RECENT_SEARCH_WINDOW_MS = 60 * 60 * 1000;

/** The llBookIds any request row searched within the window ending at `now` (ONE query per run). */
export async function recentlySearchedLlBookIds(
  db: DbClient | undefined,
  now: Date,
  windowMs: number = LL_RECENT_SEARCH_WINDOW_MS,
): Promise<Set<string>> {
  const since = new Date(now.getTime() - windowMs);
  const rows = await resolveDb(db)
    .selectDistinct({ llBookId: bookRequests.llBookId })
    .from(bookRequests)
    .where(and(isNotNull(bookRequests.llBookId), gte(bookRequests.lastSearchedAt, since)));
  return new Set(rows.map((r) => r.llBookId!).filter(Boolean));
}

/** Stamp `last_searched_at` on every request row a searchBook call covered (a bookkeeping stamp: no Request Event). */
export async function stampRequestsSearched(
  db: DbClient | undefined,
  requestIds: ReadonlyArray<string>,
  now: Date,
): Promise<void> {
  if (requestIds.length === 0) return;
  await stampBookRequests(db, inArray(bookRequests.id, [...requestIds]), { lastSearchedAt: now, updatedAt: now });
}

/**
 * True when a search by ANOTHER job within the window already covers this book: it was searched recently
 * AND LazyLibrarian already shows every one of `formats` as raw `Wanted` (so that search included them).
 * An unknown book / failed LL read (`status` absent) is never covered — the guard only ever removes a call.
 */
export function llRecentSearchCovers(
  recent: ReadonlySet<string>,
  llBookId: string,
  status: LlHeldSignals | null | undefined,
  formats: ReadonlyArray<Extract<BookRequestFormat, 'ebook' | 'audiobook'>>,
): boolean {
  if (!status || formats.length === 0 || !recent.has(llBookId)) return false;
  return formats.every((f) => {
    const raw = f === 'audiobook' ? status.audioStatus : status.ebookStatus;
    return raw?.trim().toLowerCase() === 'wanted';
  });
}

/**
 * The guard's ONE-BOOK read, shared by every USER-CLICK search site (books Force Search, the Wanted
 * detail page's per-format Force Search). It is the same `getAllBooks` snapshot the unattended passes
 * take — the deployed LL build has no `getBook` (it answers `Unknown command`; see @hnet/lazylibrarian
 * schemas), so there is no cheaper per-book read and no second call pattern to maintain — narrowed to
 * one BookID. One read per click, already bounded by the ADR-080 media-action budget the click paths
 * enforce before it: no click, no call.
 *
 * An LL read failure is NOT fatal and NOT an error the caller sees: it returns `undefined`, which
 * `llFormatAlreadyHeld` reads as "not held", so the site proceeds exactly as it did before the guard.
 * That is invariant 1 of DESIGN-028's 2026-09-22 amendment — the guard may only ever SUPPRESS a write,
 * never invent one — and a genuine LL outage still surfaces on the write itself, as it always has.
 */
export async function readLlHeldSignals(
  ll: LazyLibrarianClientBundle,
  llBookId: string,
): Promise<LlHeldSignals | undefined> {
  try {
    const statuses = await ll.read.getAllBookStatuses();
    return statuses.get(llBookId);
  } catch {
    return undefined;
  }
}

const POSITIVE = new Set<BookRequestStatus>(['grabbed', 'landed']);

/** Advance a per-format status without regressing a positive (grabbed/landed) to a searching state. */
export function advanceStatus(
  current: BookRequestStatus,
  incoming: BookRequestStatus | null,
): BookRequestStatus {
  if (!incoming) return current;
  if (incoming === 'landed') return 'landed';
  if (POSITIVE.has(current) && !POSITIVE.has(incoming)) return current;
  return incoming;
}

/**
 * Issue #715 (DESIGN-028 amendment 2026-10-05) — what a format reads when the LazyLibrarian book a request points
 * at does NOT hold it. `null` = LazyLibrarian holds it (Open/Have, or a file/library date: `llFormatAlreadyHeld`),
 * or its status is one we cannot read, so a `landed` format stays `landed`. Otherwise the status LazyLibrarian shows
 * mapped through `mapLlStatus` (Snatched ⇒ grabbed, Wanted ⇒ wanted, Skipped/Ignored/Matched or none ⇒ missing),
 * never `landed`. Pure; an absent book is the caller's (the gone rule's) business, so it also answers `null`.
 */
export function unheldFormatStatus(
  row: LlHeldSignals | null | undefined,
  format: Extract<BookRequestFormat, 'ebook' | 'audiobook'>,
): BookRequestStatus | null {
  if (!row) return null;
  if (llFormatAlreadyHeld(row, format)) return null;
  const raw = format === 'audiobook' ? row.audioStatus : row.ebookStatus;
  if (raw == null || raw.trim() === '') return 'missing';
  const mapped = mapLlStatus(raw);
  return mapped === 'landed' ? null : mapped;
}

/**
 * Issue #752 (DESIGN-028 amendment 2026-10-06, glossary T-281) — the status a format reads from LazyLibrarian in a
 * reconcile: `landed` while LazyLibrarian holds it (`llFormatAlreadyHeld`: `Open`/`Have`, or an import date or file path
 * whatever the status says), otherwise its status mapped through `mapLlStatus`. The landing twin of `unheldFormatStatus`:
 * one predicate lands a format and keeps it landed, so a `Skipped` format LazyLibrarian imported a file for (its library
 * scan or post-processor filed a copy and left the status) lands, where `mapLlStatus` alone read it `missing` and the
 * want never left `missing`/`requested`/`grabbed`. Pure; `null` for no row (leave the status alone).
 */
export function llReconcileStatus(
  row: LlHeldSignals | null | undefined,
  format: Extract<BookRequestFormat, 'ebook' | 'audiobook'>,
): BookRequestStatus | null {
  if (!row) return null;
  if (llFormatAlreadyHeld(row, format)) return 'landed';
  return mapLlStatus(format === 'audiobook' ? row.audioStatus : row.ebookStatus);
}

export interface RevertLandedInput {
  db?: DbClient;
  requestId: string;
  /**
   * The LazyLibrarian id the decision was read for. The write is refused when the row points elsewhere now (a
   * concurrent repoint wins), the `settleRequestLlGone` guard. Null for a comic or a request with no id.
   */
  llBookId: string | null;
  /**
   * The status a `landed` ebook reverts to (null/absent = leave it). Never `landed`. Issue #734: the same answer also
   * takes a `grabbed` ebook back to a searching or dead-end status (`wanted`, `missing`, `requested`).
   */
  ebook?: BookRequestStatus | null;
  audio?: BookRequestStatus | null;
  /** A `landed` comic only (a comic's `grabbed` follows its Kapowarr volume through the reconcile). */
  comic?: BookRequestStatus | null;
  /** ADR-101 — the job leg and the caller's cause (`ll_not_held`, …), recorded on the Request Event. */
  site?: string;
  cause?: string;
  now?: Date;
}

export interface RevertLandedResult {
  ebook: boolean;
  audio: boolean;
  comic: boolean;
  /** Issue #734 — the formats of `ebook`/`audio` that changed and left `grabbed` (the others left `landed`). */
  fromGrabbed: Array<'ebook' | 'audiobook'>;
}

const UNPOSITIVE = new Set<BookRequestStatus>(['requested', 'wanted', 'missing']);

/**
 * Issue #715 — the ONE writer that takes a format OUT of a positive status. `advanceStatus` never regresses a positive,
 * so a request that read `landed` (a library match, a LazyLibrarian `Open`, a Kapowarr volume with every issue) kept
 * reading `landed` after the thing that landed it went away. Each caller decides from a fresh read (the LazyLibrarian
 * snapshot, the Kapowarr volume, the format pairs) and names the truthful status here; this writer only applies it,
 * and only to a format that IS `landed` now, or (issue #734, DESIGN-028 amendment 2026-10-06) an ebook or audiobook
 * that reads `grabbed` while the answer is not positive: LazyLibrarian puts a failed grab back to `Wanted`, and the
 * format kept reading `grabbed` (downloading) for months. `grabbed` → `grabbed`/`landed` is never this writer's move.
 *
 * Refused while the library holds the want (`matched_books_item_id` set: the match is what lands it) and when the
 * request no longer points at the id the caller read. Leaves `last_reconciled_at` alone, so the gone rule's grace
 * keeps running from when LazyLibrarian last showed the book. Records a `landed_reverted` Request Event (ADR-101); the
 * caller logs `request_landed_reverted` / `request_grab_reverted`. Returns which formats changed.
 */
export async function revertLandedFormats(input: RevertLandedInput): Promise<RevertLandedResult> {
  const none: RevertLandedResult = { ebook: false, audio: false, comic: false, fromGrabbed: [] };
  if (!input.ebook && !input.audio && !input.comic) return none;
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const [req] = await tx
      .select()
      .from(bookRequests)
      .where(eq(bookRequests.id, input.requestId))
      .for('update');
    if (!req || req.matchedBooksItemId || (req.llBookId ?? null) !== input.llBookId) return none;
    /** The status a format moves to, or null: off `landed` to anything else; off `grabbed` (#734) to a non-positive. */
    const target = (current: BookRequestStatus, next: BookRequestStatus | null | undefined, grabbedToo: boolean) => {
      if (!next || next === 'landed') return null;
      if (current === 'landed') return next;
      if (grabbedToo && current === 'grabbed' && UNPOSITIVE.has(next)) return next;
      return null;
    };
    const ebook = target(req.ebookStatus, input.ebook, true);
    const audio = target(req.audioStatus, input.audio, true);
    const comic = req.comicStatus ? target(req.comicStatus, input.comic, false) : null;
    if (!ebook && !audio && !comic) return none;
    await updateBookRequests(
      tx,
      {
        writer: 'revertLandedFormats',
        reason: 'landed_reverted',
        site: input.site,
        detail: { cause: input.cause ?? null, llBookId: input.llBookId },
      },
      eq(bookRequests.id, req.id),
      {
        ...(ebook ? { ebookStatus: ebook } : {}),
        ...(audio ? { audioStatus: audio } : {}),
        ...(comic ? { comicStatus: comic } : {}),
        updatedAt: now,
      },
    );
    const fromGrabbed: Array<'ebook' | 'audiobook'> = [];
    if (ebook && req.ebookStatus === 'grabbed') fromGrabbed.push('ebook');
    if (audio && req.audioStatus === 'grabbed') fromGrabbed.push('audiobook');
    return { ebook: ebook !== null, audio: audio !== null, comic: comic !== null, fromGrabbed };
  });
}

// ---------------------------------------------------------------------------
// ADR-056 (PLAN-046) — Kapowarr comic routing: the ComicVine-volume resolver + the Kapowarr-state reconcile.
// The domain owns BOTH (the ACL returns raw candidates/volume-counts; the domain decides the pick + status —
// the mapLlStatus / loadLibraryMatcher precedent). Pure + unit-tested; the orchestrator drives the client.
// ---------------------------------------------------------------------------

const COMIC_STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'vol', 'volume', 'part', 'book', 'no', 'tpb', 'edition',
]);

/**
 * Tokenize a comic title into meaningful, order-free words (lowercase; punctuation, pure-numeric issue markers
 * and volume/edition stop words dropped). The whole title is kept — a Goodreads title's parenthetical often
 * carries the DISAMBIGUATOR (e.g. "Zero Year: Part 1 (DC Comics - … Batman #1)"), so stripping it would lose
 * the "batman"/"dc" tokens that separate DC's "Batman: Zero Year" from an unrelated "Year Zero".
 */
function comicTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 0 && !COMIC_STOP_WORDS.has(w) && !/^\d+$/.test(w));
}

/**
 * Score + pick the best ComicVine volume for a shelf-item title from Kapowarr's own search candidates. The
 * shelf title is fuzzy (Goodreads editions, series/issue suffixes), so we rank by shared distinctive tokens:
 *   1. absolute token overlap (how many of the candidate's words the shelf title contains) — the primary key,
 *      so "Batman: Zero Year" (3 shared) beats a bare "Year Zero" (2 shared);
 *   2. overlap RATIO (share of the candidate's own words matched) — prefers the tight "Scott Pilgrim" over
 *      "Scott Pilgrim Color Collection";
 *   3. ORIGINAL edition — `translated === false` wins (Oni Press over a German Panini reprint);
 *   4. a known publish YEAR, then more issues, then the lower (older/canonical) ComicVine id — deterministic.
 * Returns null when even the best candidate shares no distinctive token (leave the comic parked, never a
 * fabricated add). Author is intentionally unused — Kapowarr search results don't carry it reliably.
 */
export function pickBestVolume(
  query: string,
  candidates: readonly KapowarrSearchCandidate[],
): KapowarrSearchCandidate | null {
  const queryTokens = new Set(comicTokens(query));
  if (queryTokens.size === 0) return null;

  let best: { c: KapowarrSearchCandidate; key: number[] } | null = null;
  for (const c of candidates) {
    const ct = comicTokens(c.title);
    if (ct.length === 0) continue;
    const overlap = ct.filter((t) => queryTokens.has(t)).length;
    if (overlap === 0) continue;
    // A multi-token shelf title must share ≥2 distinctive tokens — one stray word is not a match. Live
    // incident 2026-07-16: "The Serpent and the Wings of Night (…)" (6 tokens) matched CV "Wings" (a 1982
    // Japanese magazine, 319 issues) on the single token "wings" and Kapowarr auto-search hammered
    // getcomics into an IP rate-limit. Single-token titles ("Hobbit") keep the 1-token path.
    if (queryTokens.size >= 2 && overlap < 2) continue;
    const ratio = overlap / ct.length;
    // Descending sort key (higher wins): [overlap, ratio×1000, original, hasYear, issueCount, -cvId].
    const key = [
      overlap,
      Math.round(ratio * 1000),
      c.translated ? 0 : 1,
      c.year != null ? 1 : 0,
      c.issueCount ?? 0,
      -c.comicvineId,
    ];
    if (!best || compareDescKey(key, best.key) > 0) best = { c, key };
  }
  return best?.c ?? null;
}

/** Compare two descending sort keys element-wise (first non-equal element decides). */
function compareDescKey(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Map a Kapowarr volume's live counts to a comic request status. All issues on disk ⇒ landed; some issues in
 * ⇒ grabbed (downloading/partial); monitored-but-none ⇒ wanted (the *arr Missing analog, actively searching);
 * unmonitored-and-none ⇒ missing (Kapowarr is not looking — the dead-end that offers "Search again").
 */
export function mapKapowarrVolumeStatus(vol: Pick<KapowarrVolume, 'monitored' | 'issueCount' | 'issuesDownloaded'>): BookRequestStatus {
  if (vol.issueCount > 0 && vol.issuesDownloaded >= vol.issueCount) return 'landed';
  if (vol.issuesDownloaded > 0) return 'grabbed';
  if (vol.monitored) return 'wanted';
  return 'missing';
}

// ---------------------------------------------------------------------------
// Library matching (title/author against the books_items mirror). books_items has NO ISBN column, so the
// match is normalized-title (+ author) — an honest MVP limitation (an ISBN column on the mirror would let
// us do the exact ISBN match the plan named; a documented residual). Comics count for COVERAGE but the
// caller parks a comic OUT of the LazyLibrarian route.
// ---------------------------------------------------------------------------

export interface LibraryMatch {
  id: string;
  mediaKind: BooksMediaKind;
}

/** Legacy display/ref normalizer (lowercase, strip leading articles, cut at ':'/'(', collapse
 * non-alphanumerics). Held-work proof uses the complete pairing title key instead. */
export function normTitle(t: string): string {
  return t
    .toLowerCase()
    .replace(/^(the|a|an)\s+/, '')
    .split(/[:(]/)[0]!
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The normalized-author companion (exported for the same reason — ADR-065). */
export function normAuthor(a: string | null): string {
  return (a ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export interface LibraryMatcher {
  (title: string, author: string | null, authors?: readonly string[]): LibraryMatch | null;
  /** A held candidate can forbid automatic acquisition without proving complete work coverage. */
  deferAcquisition(title: string, author: string | null, authors?: readonly string[]): boolean;
}

/** These request/member display snapshots serialize contributors with commas, never substring aliases. */
const snapshotCredit = (author: string | null, authors?: readonly string[]): PairingCredit => ({
  author,
  authors: authors ?? (author ? author.split(/\s*,\s*/) : []),
});

/**
 * Load the live books_items into an in-memory normalized-title index and return a matcher. One bounded read
 * per sync (the whole book library, a few thousand rows) — far cheaper than a per-item query, and it lets
 * the normalizer live in JS. A full work title and complete, strictly agreeing credits are required; an unknown or
 * conflicting author cannot prove a held book. Among those matches a non-comic format is preferred, so "we have the
 * ebook" beats a same-work comic for the coverage signal.
 */
export async function loadLibraryMatcher(db?: DbClient): Promise<LibraryMatcher> {
  const rows = await resolveDb(db)
    .select({
      id: booksItems.id,
      title: booksItems.title,
      author: booksItems.author,
      attrs: booksItems.attrs,
      mediaKind: booksItems.mediaKind,
    })
    .from(booksItems)
    .where(isNull(booksItems.deletedAt));

  const index = new Map<string, Array<PairingCredit & { id: string; mediaKind: BooksMediaKind }>>();
  for (const r of rows) {
    const held = readHeldBooks(r.attrs);
    const works = held ?? [{ title: r.title, author: r.author, authors: readSourceAuthors(r.attrs) }];
    for (const work of works) {
      const key = pairingTitleKey(work.title ?? '');
      if (!key) continue;
      const bucket = index.get(key) ?? [];
      // Only request/member snapshots have a documented roster serialization. A source display comma is ambiguous.
      const authors = work.authors ?? (held !== undefined || work.author?.includes(',') ? [] : undefined);
      bucket.push({ id: r.id, author: work.author, authors, mediaKind: r.mediaKind });
      index.set(key, bucket);
    }
  }

  const match: LibraryMatcher = (title, author, authors) => {
    const bucket = index.get(pairingTitleKey(title));
    if (!bucket || bucket.length === 0) return null;
    const matches = bucket.filter((b) => pairingCreditsAgree(b, snapshotCredit(author, authors)));
    const pick = matches.find((b) => b.mediaKind !== 'comic') ?? matches[0];
    if (!pick) return null;
    return { id: pick.id, mediaKind: pick.mediaKind };
  };
  match.deferAcquisition = (title, author, authors) => {
    if (!author || match(title, author, authors)) return false;
    return (index.get(pairingTitleKey(title)) ?? []).some((candidate) => {
      const credits = declaredCredits(candidate);
      // A primary credit is negative permission only when complete source credits cannot prove the want.
      // An incomplete chapter can still name that primary author without borrowing it for a positive match.
      return (credits.length ? credits : [candidate.author]).some((credit) =>
        pairingCreditsAgree({ author: credit }, { author }),
      );
    });
  };
  return match;
}

// ---------------------------------------------------------------------------
// Request minting / reconcile.
// ---------------------------------------------------------------------------

/** One live shelf item + the orchestrator's per-item classification, handed to the request writer. */
export interface RequestSyncItem {
  shelfItemId: string;
  title: string;
  author: string | null;
  /** The GB volume id (the LL bookid) when enrichment resolved one. */
  gbVolumeId: string | null;
  /** The library match (books_items id), when the want is already in the library. */
  matchedBooksItemId: string | null;
  /** Current held-source ambiguity defers automatic acquisition only for this fresh shelf sync. */
  acquisitionDeferred?: boolean;
  /** True when GB (or the matched library kind) classifies this as a comic — do NOT route to LL. */
  isComic: boolean;
}

export interface SyncShelfRequestsInput {
  db?: DbClient;
  integrationId: string;
  items: RequestSyncItem[];
  now?: Date;
}

/** A request that should be pushed to / reconciled against LazyLibrarian (llBookId = the GB volume id). */
export interface RequestLlTarget {
  requestId: string;
  llBookId: string;
  /** The want's title and author (issue #693: the push and the reconcile check LazyLibrarian's book against them). */
  title: string;
  author: string | null;
}

/**
 * ADR-056 (PLAN-046) — a comic request the orchestrator should route to / reconcile against Kapowarr.
 * `kapowarrVolumeId` null ⇒ resolve+add (search ComicVine, pick, add monitored); set ⇒ reconcile its state.
 */
export interface ComicRouteTarget {
  requestId: string;
  title: string;
  author: string | null;
  kapowarrVolumeId: string | null;
}

export interface SyncShelfRequestsResult {
  minted: number;
  /** Routable, unmatched, freshly-`requested` requests with a GB id — push both formats to LL, paced. */
  toPush: RequestLlTarget[];
  /** Already-pushed requests (llBookId set, not both landed) — reconcile against LL this run. */
  toReconcile: RequestLlTarget[];
  /** Comic requests not (yet) landed — resolve+add or reconcile against Kapowarr (ADR-056). */
  toRouteComics: ComicRouteTarget[];
}

/**
 * Upsert one book_requests row per live shelf item and classify each: matched ⇒ landed (we have it);
 * unroutable comic ⇒ parked Missing (never LL); routable-unmatched ⇒ 'requested' with the GB id as
 * ll_book_id. Never regresses a positive status. Returns the LL push + reconcile worklists for the
 * orchestrator to drive AFTER commit (external calls stay out of the transaction — the fix-flow discipline).
 */
export async function syncShelfRequests(
  input: SyncShelfRequestsInput,
): Promise<SyncShelfRequestsResult> {
  const now = input.now ?? new Date();
  const toPush: RequestLlTarget[] = [];
  const toReconcile: RequestLlTarget[] = [];
  const toRouteComics: ComicRouteTarget[] = [];
  let minted = 0;

  await inTransaction(input.db, async (tx) => {
    for (const item of input.items) {
      const [existing] = await tx
        .select()
        .from(bookRequests)
        .where(eq(bookRequests.shelfItemId, item.shelfItemId))
        .for('update');

      let ebookStatus: BookRequestStatus;
      let audioStatus: BookRequestStatus;
      let comicStatus: BookRequestStatus | null;
      let unroutableReason: string | null;
      let llBookId: string | null;
      // The Kapowarr volume id is preserved across syncs (set by markComicRouted); comic_status routing owns
      // comicvine_id, so it is not (re)written here on the mint/upsert.
      const kapowarrVolumeId = existing?.kapowarrVolumeId ?? null;
      // ADR-056 — `comic_status IS NOT NULL` is the DURABLE is-comic discriminator: once classified,
      // a later run whose GB enrichment failed (a 429/503 burst ⇒ `item.isComic` false) must NOT
      // declassify the request back into the LL book route. Found live 2026-07-15: the GB daily-quota
      // 429 clobbered The Hobbit's comic_status and its Kapowarr routing was silently skipped.
      const isComic = item.isComic || existing?.comicStatus != null;

      if (item.matchedBooksItemId) {
        // In the library — we HAVE it (a book or a comic we already hold).
        ebookStatus = 'landed';
        audioStatus = 'landed';
        comicStatus = isComic ? 'landed' : (existing?.comicStatus ?? null);
        unroutableReason = null;
        llBookId = existing?.llBookId ?? item.gbVolumeId ?? null;
      } else if (isComic) {
        // ADR-056 — a comic want (Kapowarr's domain, never LL). comic_status is the actionable state; ebook/
        // audio are N/A (kept 'missing'). Parked (unroutable) until Kapowarr routes it (kapowarr_volume_id set).
        ebookStatus = 'missing';
        audioStatus = 'missing';
        comicStatus = existing?.comicStatus ?? 'requested';
        unroutableReason = kapowarrVolumeId ? null : 'comic';
        llBookId = null;
      } else {
        // A routable book/audiobook want.
        ebookStatus = existing?.ebookStatus ?? 'requested';
        audioStatus = existing?.audioStatus ?? 'requested';
        comicStatus = null;
        // Issue #719 — a want parked because its LazyLibrarian book is not English and no English edition exists stays
        // parked (the English-edition pass owns the park: it lifts it, or retries the lookup, once a quota-day).
        unroutableReason =
          existing?.unroutableReason === NO_ENGLISH_EDITION_REASON ? NO_ENGLISH_EDITION_REASON : null;
        llBookId = existing?.llBookId ?? item.gbVolumeId ?? null;
        // Issue #715 — nothing lands a request with no library match except the LazyLibrarian book it points at. With
        // no book to point at, a `landed` format (the library match that landed it is gone) goes back to `requested`,
        // so the push mints it once a Google Books id resolves. A request WITH an id is judged against LazyLibrarian's
        // book by the reconcile (`collectTargets` now hands it over even when both formats read `landed`).
        if (!llBookId) {
          if (ebookStatus === 'landed') ebookStatus = 'requested';
          if (audioStatus === 'landed') audioStatus = 'requested';
        }
      }

      let requestId: string;
      if (existing) {
        await updateBookRequests(
          tx,
          { writer: 'syncShelfRequests', reason: 'shelf_want_refreshed' },
          eq(bookRequests.id, existing.id),
          {
            title: item.title,
            author: item.author,
            matchedBooksItemId: item.matchedBooksItemId,
            unroutableReason,
            llBookId,
            ebookStatus,
            audioStatus,
            comicStatus,
            updatedAt: now,
          },
        );
        requestId = existing.id;
        collectTargets(existing.id, llBookId, ebookStatus, audioStatus, unroutableReason, existing.ebookStatus, existing.audioStatus, toPush, toReconcile, item);
      } else {
        const row = await insertBookRequest(
          tx,
          { writer: 'syncShelfRequests', reason: 'shelf_want_minted' },
          {
            integrationId: input.integrationId,
            shelfItemId: item.shelfItemId,
            matchedBooksItemId: item.matchedBooksItemId,
            unroutableReason,
            llBookId,
            title: item.title,
            author: item.author,
            ebookStatus,
            audioStatus,
            comicStatus,
          },
        );
        minted += 1;
        requestId = row?.id ?? '';
        if (row) {
          collectTargets(row.id, llBookId, ebookStatus, audioStatus, unroutableReason, 'requested', 'requested', toPush, toReconcile, item);
        }
      }

      // A comic that is not (yet) landed needs Kapowarr work: resolve+add (no volume id) or reconcile.
      // Issue #715: a landed comic with no library match is reconciled too, so it can leave `landed` when Kapowarr
      // no longer holds every issue.
      if (requestId && isComic && !item.matchedBooksItemId && !item.acquisitionDeferred) {
        toRouteComics.push({ requestId, title: item.title, author: item.author, kapowarrVolumeId });
      }
    }
  });

  return { minted, toPush, toReconcile, toRouteComics };
}

function collectTargets(
  requestId: string,
  llBookId: string | null,
  ebookStatus: BookRequestStatus,
  audioStatus: BookRequestStatus,
  unroutableReason: string | null,
  prevEbook: BookRequestStatus,
  prevAudio: BookRequestStatus,
  toPush: RequestLlTarget[],
  toReconcile: RequestLlTarget[],
  want: { title: string; author: string | null; matchedBooksItemId: string | null; acquisitionDeferred?: boolean },
): void {
  if (want.acquisitionDeferred) return;
  if (unroutableReason) return; // comics never touch LL
  if (!llBookId) return; // no GB id resolved — can't push yet (honest gap)
  // A library match lands both formats and nothing about LazyLibrarian can change that. Without one, `landed` is
  // only true while LazyLibrarian holds the format, so even a both-landed request is reconciled (issue #715).
  const bothLanded = ebookStatus === 'landed' && audioStatus === 'landed';
  if (bothLanded && want.matchedBooksItemId) return;
  const neverPushed = prevEbook === 'requested' && prevAudio === 'requested';
  if (neverPushed && (ebookStatus === 'requested' || audioStatus === 'requested')) {
    toPush.push({ requestId, llBookId, title: want.title, author: want.author });
  } else {
    toReconcile.push({ requestId, llBookId, title: want.title, author: want.author });
  }
}

/** Mark a request pushed to LL: both formats → wanted (from requested), llBookId set, reconcile stamp. */
export async function markRequestPushed(input: {
  db?: DbClient;
  requestId: string;
  llBookId: string;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, (tx) =>
    updateBookRequests(tx, { writer: 'markRequestPushed', reason: 'll_pushed' }, eq(bookRequests.id, input.requestId), {
      llBookId: input.llBookId,
      ebookStatus: sql`CASE WHEN ${bookRequests.ebookStatus} = 'requested' THEN 'wanted' ELSE ${bookRequests.ebookStatus} END`,
      audioStatus: sql`CASE WHEN ${bookRequests.audioStatus} = 'requested' THEN 'wanted' ELSE ${bookRequests.audioStatus} END`,
      lastReconciledAt: now,
      updatedAt: now,
    }),
  );
}

/** Apply an LL reconcile: advance each format's status (never regressing a positive). */
export async function applyRequestReconcile(input: {
  db?: DbClient;
  requestId: string;
  ebookStatus: BookRequestStatus | null;
  audioStatus: BookRequestStatus | null;
  /** ADR-101 — the job leg, recorded on the Request Event. */
  site?: string;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const [req] = await tx
      .select({ id: bookRequests.id, ebookStatus: bookRequests.ebookStatus, audioStatus: bookRequests.audioStatus })
      .from(bookRequests)
      .where(eq(bookRequests.id, input.requestId))
      .for('update');
    if (!req) return;
    await updateBookRequests(
      tx,
      { writer: 'applyRequestReconcile', reason: 'll_reconciled', site: input.site },
      eq(bookRequests.id, req.id),
      {
        ebookStatus: advanceStatus(req.ebookStatus, input.ebookStatus),
        audioStatus: advanceStatus(req.audioStatus, input.audioStatus),
        lastReconciledAt: now,
        updatedAt: now,
      },
    );
  });
}

/**
 * Mark formats RE-QUEUED into LL (the Skipped-want sweep, DESIGN-028 amendment 2026-07-15): each named
 * format advances to 'wanted' — LL is now looking again — without regressing a positive (grabbed/landed).
 * Records an `ll_requeued` Request Event (ADR-101).
 */
export async function markRequestFormatsRequeued(input: {
  db?: DbClient;
  requestId: string;
  formats: ReadonlyArray<'ebook' | 'audiobook'>;
  now?: Date;
}): Promise<void> {
  if (input.formats.length === 0) return;
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const [req] = await tx
      .select({ id: bookRequests.id, ebookStatus: bookRequests.ebookStatus, audioStatus: bookRequests.audioStatus })
      .from(bookRequests)
      .where(eq(bookRequests.id, input.requestId))
      .for('update');
    if (!req) return;
    await updateBookRequests(
      tx,
      { writer: 'markRequestFormatsRequeued', reason: 'll_requeued', detail: { formats: [...input.formats] } },
      eq(bookRequests.id, req.id),
      {
        ebookStatus: input.formats.includes('ebook') ? advanceStatus(req.ebookStatus, 'wanted') : req.ebookStatus,
        audioStatus: input.formats.includes('audiobook') ? advanceStatus(req.audioStatus, 'wanted') : req.audioStatus,
        lastSearchedAt: now,
        lastReconciledAt: now,
        updatedAt: now,
      },
    );
  });
}

// ---------------------------------------------------------------------------
// ADR-056 (PLAN-046) — comic request writers (the LL markRequestPushed / applyRequestReconcile analogs).
// ---------------------------------------------------------------------------

/**
 * Mark a comic request ROUTED to Kapowarr: record the added volume id + ComicVine id, set comic_status
 * (default 'wanted' — monitored+searching), and CLEAR unroutable_reason (it is no longer parked). ebook/audio
 * stay whatever they were ('missing' for a comic). Records a `comic_routed` Request Event (ADR-101).
 */
export async function markComicRouted(input: {
  db?: DbClient;
  requestId: string;
  kapowarrVolumeId: string;
  comicvineId: string | null;
  comicStatus?: BookRequestStatus;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, (tx) =>
    updateBookRequests(tx, { writer: 'markComicRouted', reason: 'comic_routed' }, eq(bookRequests.id, input.requestId), {
      kapowarrVolumeId: input.kapowarrVolumeId,
      comicvineId: input.comicvineId,
      comicStatus: input.comicStatus ?? 'wanted',
      unroutableReason: null,
      lastReconciledAt: now,
      updatedAt: now,
    }),
  );
}

/** Apply a Kapowarr reconcile: advance comic_status (never regressing a positive). */
export async function applyComicReconcile(input: {
  db?: DbClient;
  requestId: string;
  comicStatus: BookRequestStatus | null;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const [req] = await tx
      .select({ id: bookRequests.id, comicStatus: bookRequests.comicStatus })
      .from(bookRequests)
      .where(eq(bookRequests.id, input.requestId))
      .for('update');
    if (!req) return;
    await updateBookRequests(
      tx,
      { writer: 'applyComicReconcile', reason: 'comic_reconciled' },
      eq(bookRequests.id, req.id),
      {
        comicStatus: advanceStatus(req.comicStatus ?? 'requested', input.comicStatus),
        lastReconciledAt: now,
        updatedAt: now,
      },
    );
  });
}

// ---------------------------------------------------------------------------
// Manual "Search again" — the USER-initiated, AUDITED write (R3 / AC-04).
// ---------------------------------------------------------------------------

export interface RecordManualSearchInput {
  db?: DbClient;
  requestId: string;
  /** The acting user (the request's owner; the API re-checks ownership before calling). */
  userId: string;
  actorId: string | null;
}

export interface RecordManualSearchResult {
  request: BookRequestRow;
}

/**
 * Record a manual re-search: stamp last_searched_at and co-write a `request_book_search` permission_audit
 * row in ONE transaction (CLAUDE.md hard rule 6). The actual LL searchBook fires AFTER this commits (the
 * confined write stays in the orchestrator — search-requests.ts precedent). Returns the request so the
 * orchestrator knows the ll_book_id + whether it is routable.
 */
export async function recordManualSearch(
  input: RecordManualSearchInput,
): Promise<RecordManualSearchResult> {
  return inTransaction(input.db, async (tx) => {
    const [req] = await tx
      .select()
      .from(bookRequests)
      .where(eq(bookRequests.id, input.requestId))
      .for('update');
    if (!req) throw new NotFoundError(`Book request ${input.requestId} not found`);

    const now = new Date();
    await stampBookRequests(tx, eq(bookRequests.id, req.id), { lastSearchedAt: now, updatedAt: now });

    await tx.insert(permissionAudit).values({
      actorId: input.actorId,
      action: 'request_book_search',
      subjectUserId: input.userId,
      detail: {
        request_id: req.id,
        ll_book_id: req.llBookId,
        kapowarr_volume_id: req.kapowarrVolumeId,
        comic: req.comicStatus != null,
        title: req.title,
        unroutable_reason: req.unroutableReason,
      },
    });

    return { request: { ...req, lastSearchedAt: now } };
  });
}

// ---------------------------------------------------------------------------
// Reads — the wall + coverage.
// ---------------------------------------------------------------------------

/** A request row joined with its live shelf item, for the requests/Missing wall. */
export interface BookRequestView {
  id: string;
  /** Nullable at the column since ADR-065, but this per-integration read only yields goodreads rows. */
  shelfItemId: string | null;
  shelf: string;
  externalBookId: string;
  title: string;
  author: string | null;
  coverUrl: string | null;
  matchedBooksItemId: string | null;
  llBookId: string | null;
  ebookStatus: BookRequestStatus;
  audioStatus: BookRequestStatus;
  /** ADR-056 — the comic lifecycle status; null ⇒ this request is a book/audiobook (not a comic). */
  comicStatus: BookRequestStatus | null;
  /** ADR-056 — the added Kapowarr volume id (the comic force-search + reconcile key); null until routed. */
  kapowarrVolumeId: string | null;
  unroutableReason: string | null;
  lastSearchedAt: Date | null;
  createdAt: Date;
}

/** Read the requests for an integration (live shelf items only), newest-shelved first. */
export async function getBookRequestsForIntegration(input: {
  db?: DbClient;
  integrationId: string;
}): Promise<BookRequestView[]> {
  const rows = await resolveDb(input.db)
    .select({
      id: bookRequests.id,
      shelfItemId: bookRequests.shelfItemId,
      shelf: integrationShelfItems.shelf,
      externalBookId: integrationShelfItems.externalBookId,
      title: bookRequests.title,
      author: bookRequests.author,
      coverUrl: integrationShelfItems.coverUrl,
      matchedBooksItemId: bookRequests.matchedBooksItemId,
      llBookId: bookRequests.llBookId,
      ebookStatus: bookRequests.ebookStatus,
      audioStatus: bookRequests.audioStatus,
      comicStatus: bookRequests.comicStatus,
      kapowarrVolumeId: bookRequests.kapowarrVolumeId,
      unroutableReason: bookRequests.unroutableReason,
      lastSearchedAt: bookRequests.lastSearchedAt,
      createdAt: bookRequests.createdAt,
      shelvedAt: integrationShelfItems.shelvedAt,
    })
    .from(bookRequests)
    .innerJoin(integrationShelfItems, eq(bookRequests.shelfItemId, integrationShelfItems.id))
    .where(
      and(
        eq(bookRequests.integrationId, input.integrationId),
        isNull(integrationShelfItems.deletedAt),
      ),
    );
  rows.sort((a, b) => (b.shelvedAt?.getTime() ?? 0) - (a.shelvedAt?.getTime() ?? 0));
  return rows.map(({ shelvedAt: _shelvedAt, ...rest }) => rest);
}

export interface Coverage {
  total: number;
  covered: number;
  pct: number;
}

/**
 * Coverage = "we have N% of your shelf". A live shelf want is COVERED when it matches a library book
 * (matched_books_item_id set) OR either format has landed. Comics count toward coverage (they can be in the
 * library) even though they never route to LL. pct is rounded; 0 wants ⇒ 0%.
 */
export async function computeCoverage(input: {
  db?: DbClient;
  integrationId: string;
}): Promise<Coverage> {
  const [row] = await resolveDb(input.db)
    .select({
      total: sql<number>`count(*)::int`,
      covered: sql<number>`count(*) FILTER (WHERE ${bookRequests.matchedBooksItemId} IS NOT NULL OR ${bookRequests.ebookStatus} = 'landed' OR ${bookRequests.audioStatus} = 'landed' OR ${bookRequests.comicStatus} = 'landed')::int`,
    })
    .from(bookRequests)
    .innerJoin(integrationShelfItems, eq(bookRequests.shelfItemId, integrationShelfItems.id))
    .where(
      and(
        eq(bookRequests.integrationId, input.integrationId),
        isNull(integrationShelfItems.deletedAt),
      ),
    );
  const total = row?.total ?? 0;
  const covered = row?.covered ?? 0;
  const pct = total > 0 ? Math.round((covered / total) * 100) : 0;
  return { total, covered, pct };
}

/** Read a request by id (the API authorizes a manual search against its integration's owner). */
export async function getBookRequestById(input: {
  db?: DbClient;
  id: string;
}): Promise<BookRequestRow | null> {
  const [row] = await resolveDb(input.db)
    .select()
    .from(bookRequests)
    .where(eq(bookRequests.id, input.id));
  return row ?? null;
}

/**
 * ADR-057 amendment (PLAN-047 — the Wanted DETAIL page) — one request resolved for the
 * `/library/books/wanted/[requestId]` parity page: joined with its live shelf item (source shelf,
 * externalBookId), its integration OWNER (the `canSearch` ownership key), its library match's cover keys
 * (the cover-proxy art when the want is in the library), plus the HOUSEHOLD requester roll-up — everyone
 * whose LINKED shelf wants the same Goodreads book (the attribution that was pulled off the card face,
 * DESIGN-029 amendment-2). Null when the id is unknown or its shelf item is gone (⇒ NOT_FOUND).
 */
export interface BookRequestDetailView {
  requestId: string;
  /** ADR-065 — who minted the request: a user's shelf ('goodreads') or the estate ('pairing'). */
  origin: BookRequestOrigin;
  /** The app user whose integration minted the request (the ownership key for canSearch).
   *  NULL for a pairing want — a system want has no owner (ADR-065 C-05). */
  integrationUserId: string | null;
  /** Display names of everyone whose shelves want this book (deduped, the request's own owner first).
   *  A pairing want carries the attribution label 'Format pairing'. */
  requestedBy: string[];
  title: string;
  author: string | null;
  /** The source shelf this request was minted from ('pairing' for a system want). */
  shelf: string;
  shelvedAt: Date | null;
  externalBookId: string | null;
  matchedBooksItemId: string | null;
  /** The matched library row's cover keys (the cover-proxy art), when the want is in the library. */
  matched: { source: string; externalId: string; coverRef: string | null } | null;
  ebookStatus: BookRequestStatus;
  audioStatus: BookRequestStatus;
  comicStatus: BookRequestStatus | null;
  isComic: boolean;
  unroutableReason: string | null;
  llBookId: string | null;
  kapowarrVolumeId: string | null;
  lastSearchedAt: Date | null;
  /**
   * Issue #759 — a collection want's OWN format (its collection's source: kavita ⇒ ebook, audiobookshelf ⇒ audiobook).
   * Its other format sits `landed` by construction and holds nothing, so the detail shows only this one. Null for a
   * goodreads or pairing want.
   */
  collectionFormat: 'ebook' | 'audiobook' | null;
}

export async function getBookRequestDetail(input: {
  db?: DbClient;
  requestId: string;
}): Promise<BookRequestDetailView | null> {
  const db = resolveDb(input.db);
  // ADR-065 C-04 — LEFT joins (not inner): a pairing want has no shelf item / integration / owner. A
  // goodreads want still requires its live shelf item (a tombstoned want stays NOT_FOUND, as before).
  const [row] = await db
    .select({
      requestId: bookRequests.id,
      origin: bookRequests.origin,
      integrationUserId: userIntegrations.userId,
      requesterName: users.displayName,
      title: bookRequests.title,
      author: bookRequests.author,
      shelf: integrationShelfItems.shelf,
      shelvedAt: integrationShelfItems.shelvedAt,
      externalBookId: integrationShelfItems.externalBookId,
      matchedBooksItemId: bookRequests.matchedBooksItemId,
      ebookStatus: bookRequests.ebookStatus,
      audioStatus: bookRequests.audioStatus,
      comicStatus: bookRequests.comicStatus,
      unroutableReason: bookRequests.unroutableReason,
      llBookId: bookRequests.llBookId,
      kapowarrVolumeId: bookRequests.kapowarrVolumeId,
      lastSearchedAt: bookRequests.lastSearchedAt,
      matchedSource: booksItems.source,
      matchedExternalId: booksItems.externalId,
      matchedCoverRef: booksItems.coverRef,
      // DESIGN-038 D-13 — the collection this want belongs to (origin='collection'), for its attribution.
      collectionTitle: booksCollections.title,
      collectionSource: booksCollections.source,
    })
    .from(bookRequests)
    .leftJoin(integrationShelfItems, eq(bookRequests.shelfItemId, integrationShelfItems.id))
    .leftJoin(userIntegrations, eq(bookRequests.integrationId, userIntegrations.id))
    .leftJoin(users, eq(userIntegrations.userId, users.id))
    .leftJoin(booksItems, eq(booksItems.id, bookRequests.matchedBooksItemId))
    .leftJoin(booksCollections, eq(booksCollections.id, bookRequests.collectionId))
    .where(
      and(
        eq(bookRequests.id, input.requestId),
        ne(bookRequests.origin, 'list'),
        // List requests are private and read through getListRequests/getListBookStates.
        // A system want (pairing / collection) has no shelf item; a goodreads want still requires its
        // LIVE shelf item (a tombstoned goodreads want stays NOT_FOUND).
        or(
          eq(bookRequests.origin, 'pairing'),
          eq(bookRequests.origin, 'collection'),
          isNull(integrationShelfItems.deletedAt),
        ),
      ),
    );
  if (!row) return null;

  // Household roll-up: everyone whose LINKED integration wants the same Goodreads book (deduped names).
  // A pairing want has no shelf/household — its attribution is the system label (ADR-065 C-04).
  const requestedBy: string[] = [];
  if (row.externalBookId !== null) {
    const requesterRows = await db
      .select({ name: users.displayName })
      .from(bookRequests)
      .innerJoin(integrationShelfItems, eq(bookRequests.shelfItemId, integrationShelfItems.id))
      .innerJoin(userIntegrations, eq(bookRequests.integrationId, userIntegrations.id))
      .innerJoin(users, eq(userIntegrations.userId, users.id))
      .where(
        and(
          eq(integrationShelfItems.externalBookId, row.externalBookId),
          eq(userIntegrations.status, 'linked'),
          isNull(integrationShelfItems.deletedAt),
        ),
      );
    for (const name of [row.requesterName, ...requesterRows.map((r) => r.name)]) {
      if (name !== null && !requestedBy.includes(name)) requestedBy.push(name);
    }
  }
  // Attribution fallback (no household roll-up): a collection want names its COLLECTION; a pairing want
  // wears the system label (ADR-065 C-04 / DESIGN-038 D-13).
  if (requestedBy.length === 0) {
    requestedBy.push(
      row.origin === 'collection'
        ? (row.collectionTitle ?? COLLECTION_REQUESTER_LABEL)
        : PAIRING_REQUESTER_LABEL,
    );
  }

  return {
    requestId: row.requestId,
    origin: row.origin,
    integrationUserId: row.integrationUserId,
    requestedBy,
    title: row.title,
    author: row.author,
    shelf: row.shelf ?? (row.origin === 'collection' ? COLLECTION_SHELF : PAIRING_SHELF),
    shelvedAt: row.shelvedAt,
    externalBookId: row.externalBookId,
    matchedBooksItemId: row.matchedBooksItemId,
    matched:
      row.matchedSource && row.matchedExternalId
        ? { source: row.matchedSource, externalId: row.matchedExternalId, coverRef: row.matchedCoverRef }
        : null,
    ebookStatus: row.ebookStatus,
    audioStatus: row.audioStatus,
    comicStatus: row.comicStatus,
    isComic: row.comicStatus != null,
    unroutableReason: row.unroutableReason,
    llBookId: row.llBookId,
    kapowarrVolumeId: row.kapowarrVolumeId,
    lastSearchedAt: row.lastSearchedAt,
    collectionFormat:
      row.origin === 'collection' && row.collectionSource
        ? collectionFormatForSource(row.collectionSource)
        : null,
  };
}

/**
 * The LazyLibrarian formats a BOOK request should search on demand (both, unless one has already landed).
 * Narrowed to the two LL formats — 'comic' (ADR-056) is a Kapowarr format, never an LL searchBook target.
 */
export function searchableFormats(request: {
  ebookStatus: BookRequestStatus;
  audioStatus: BookRequestStatus;
}): Array<Extract<BookRequestFormat, 'ebook' | 'audiobook'>> {
  const formats: Array<Extract<BookRequestFormat, 'ebook' | 'audiobook'>> = [];
  if (request.ebookStatus !== 'landed') formats.push('ebook');
  if (request.audioStatus !== 'landed') formats.push('audiobook');
  return formats;
}

/**
 * ADR-056/ADR-057 — is a request FORCE-SEARCHABLE (the `integrations.search` dispatch has a real target)?
 * A COMIC is searchable once routed to Kapowarr (has a volume id) and not yet fully landed; a BOOK is
 * searchable once pushed to LL (has a GB/LL id) and not both-format-landed. A PARKED comic (no volume id
 * yet — Kapowarr unreachable / no ComicVine match) is not force-searchable. One definition shared by the
 * Integrations sub-section wall AND the Library composed-Wanted tiles (PLAN-045).
 */
export function isRequestSearchable(request: {
  ebookStatus: BookRequestStatus;
  audioStatus: BookRequestStatus;
  comicStatus: BookRequestStatus | null;
  kapowarrVolumeId: string | null;
  llBookId: string | null;
  unroutableReason: string | null;
}): boolean {
  if (request.comicStatus != null) {
    return request.kapowarrVolumeId != null && request.comicStatus !== 'landed';
  }
  if (request.unroutableReason) return false;
  if (!request.llBookId) return false;
  return request.ebookStatus !== 'landed' || request.audioStatus !== 'landed';
}

// ---------------------------------------------------------------------------
// ADR-057 (PLAN-045) — the composed read-models: per-shelf stats, the Goodreads items wall, and the
// household Library-Wanted overlay. All READS over the request ledger + the live shelf mirror — the
// books_items mirror stays pure (ADR-046); Wanted is a composition, never a mirror row.
// ---------------------------------------------------------------------------

/** The coarse phase a request is in — drives the corner-puck badge + the stats summary tiles. */
export type BookRequestPhase = 'have' | 'searching' | 'missing' | 'parked';

/**
 * Collapse a request's per-format statuses into the wall phase. Priority: a library match or any landed
 * format ⇒ 'have'; a parked comic ⇒ 'parked'; any format still actively looking (requested/wanted/grabbed)
 * ⇒ 'searching'; only when EVERY live format dead-ended ⇒ 'missing' (the state that offers Search again).
 */
export function requestPhase(request: {
  matchedBooksItemId: string | null;
  ebookStatus: BookRequestStatus;
  audioStatus: BookRequestStatus;
  comicStatus: BookRequestStatus | null;
  unroutableReason: string | null;
}): BookRequestPhase {
  if (request.matchedBooksItemId) return 'have';
  if (request.comicStatus != null) {
    if (request.comicStatus === 'landed') return 'have';
    if (request.unroutableReason === 'comic') return 'parked';
    return request.comicStatus === 'missing' ? 'missing' : 'searching';
  }
  if (request.ebookStatus === 'landed' || request.audioStatus === 'landed') return 'have';
  const active = (s: BookRequestStatus) => s === 'requested' || s === 'wanted' || s === 'grabbed';
  if (active(request.ebookStatus) || active(request.audioStatus)) return 'searching';
  return 'missing';
}

export interface ShelfCoverageRow {
  shelf: string;
  total: number;
  covered: number;
  pct: number;
}

export interface RequestPhaseSummary {
  have: number;
  searching: number;
  missing: number;
  parked: number;
}

export interface ShelfStats {
  /** Per-shelf coverage, in GOODREADS_SHELVES canonical order (unknown shelves after, A–Z). */
  shelves: ShelfCoverageRow[];
  /** Requests bucketed by phase (one bucket per request — the stats summary tiles). */
  phases: RequestPhaseSummary;
}

const shelfOrder = (shelf: string): number => {
  const i = (GOODREADS_SHELVES as readonly string[]).indexOf(shelf);
  return i === -1 ? GOODREADS_SHELVES.length : i;
};

/**
 * Per-shelf coverage + the request phase rollup for one integration (the Goodreads stats page — Q-02:
 * the headline stays the want shelf; this read supplies the per-shelf breakdown under it). Coverage uses
 * the computeCoverage predicate per shelf; a book shelved on several shelves counts in EACH shelf's row
 * (per-shelf coverage is per-shelf honest), while the phase rollup counts each REQUEST once.
 */
export async function computeShelfStats(input: {
  db?: DbClient;
  integrationId: string;
}): Promise<ShelfStats> {
  const rows = await resolveDb(input.db)
    .select({
      shelf: integrationShelfItems.shelf,
      matchedBooksItemId: bookRequests.matchedBooksItemId,
      ebookStatus: bookRequests.ebookStatus,
      audioStatus: bookRequests.audioStatus,
      comicStatus: bookRequests.comicStatus,
      unroutableReason: bookRequests.unroutableReason,
    })
    .from(bookRequests)
    .innerJoin(integrationShelfItems, eq(bookRequests.shelfItemId, integrationShelfItems.id))
    .where(
      and(
        eq(bookRequests.integrationId, input.integrationId),
        isNull(integrationShelfItems.deletedAt),
      ),
    );

  const perShelf = new Map<string, { total: number; covered: number }>();
  const phases: RequestPhaseSummary = { have: 0, searching: 0, missing: 0, parked: 0 };
  for (const row of rows) {
    const bucket = perShelf.get(row.shelf) ?? { total: 0, covered: 0 };
    bucket.total += 1;
    const phase = requestPhase(row);
    if (phase === 'have') bucket.covered += 1;
    perShelf.set(row.shelf, bucket);
    phases[phase] += 1;
  }

  const shelves = [...perShelf.entries()]
    .sort((a, b) => shelfOrder(a[0]) - shelfOrder(b[0]) || a[0].localeCompare(b[0]))
    .map(([shelf, c]) => ({
      shelf,
      total: c.total,
      covered: c.covered,
      pct: c.total > 0 ? Math.round((c.covered / c.total) * 100) : 0,
    }));
  return { shelves, phases };
}

/** One tile of the Goodreads ITEMS wall — a distinct shelf BOOK (shelf memberships aggregated). */
export interface ShelfWallItem {
  /** The Goodreads book id — the stable per-book key (the dedupe/grouping key across shelves). */
  externalBookId: string;
  title: string;
  author: string | null;
  /** Every live shelf the book sits on, in GOODREADS_SHELVES canonical order (the chip filter target). */
  shelves: string[];
  /** The newest shelved-at across its shelves (the wall's default sort key). */
  shelvedAt: Date | null;
  /** The canonical request (shelf-priority pick when the book sits on several shelves). */
  requestId: string | null;
  /** The matched books_items row id — the "Have it" card's click-through to `/library/books/[id]`. */
  matchedBooksItemId: string | null;
  /** The matched books_items row's cover keys, when the want is in the library (the cover-proxy art). */
  matched: { source: string; externalId: string; coverRef: string | null } | null;
  ebookStatus: BookRequestStatus | null;
  audioStatus: BookRequestStatus | null;
  comicStatus: BookRequestStatus | null;
  unroutableReason: string | null;
  llBookId: string | null;
  kapowarrVolumeId: string | null;
  lastSearchedAt: Date | null;
}

/**
 * The Goodreads items wall read (PLAN-045): every live shelf item of an integration joined with its
 * request + its library match, GROUPED per distinct book (a book on several shelves renders ONE tile
 * wearing all its shelf memberships; the canonical request follows GOODREADS_SHELVES priority).
 * Newest-shelved first.
 */
export async function getShelfWallItems(input: {
  db?: DbClient;
  integrationId: string;
}): Promise<ShelfWallItem[]> {
  const rows = await resolveDb(input.db)
    .select({
      shelf: integrationShelfItems.shelf,
      externalBookId: integrationShelfItems.externalBookId,
      itemTitle: integrationShelfItems.title,
      itemAuthor: integrationShelfItems.author,
      shelvedAt: integrationShelfItems.shelvedAt,
      requestId: bookRequests.id,
      matchedBooksItemId: bookRequests.matchedBooksItemId,
      ebookStatus: bookRequests.ebookStatus,
      audioStatus: bookRequests.audioStatus,
      comicStatus: bookRequests.comicStatus,
      unroutableReason: bookRequests.unroutableReason,
      llBookId: bookRequests.llBookId,
      kapowarrVolumeId: bookRequests.kapowarrVolumeId,
      lastSearchedAt: bookRequests.lastSearchedAt,
      matchedSource: booksItems.source,
      matchedExternalId: booksItems.externalId,
      matchedCoverRef: booksItems.coverRef,
    })
    .from(integrationShelfItems)
    .leftJoin(bookRequests, eq(bookRequests.shelfItemId, integrationShelfItems.id))
    .leftJoin(booksItems, eq(booksItems.id, bookRequests.matchedBooksItemId))
    .where(
      and(
        eq(integrationShelfItems.integrationId, input.integrationId),
        isNull(integrationShelfItems.deletedAt),
      ),
    );

  const byBook = new Map<string, { canonicalRank: number; item: ShelfWallItem }>();
  for (const row of rows) {
    const rank = shelfOrder(row.shelf);
    const existing = byBook.get(row.externalBookId);
    if (!existing) {
      byBook.set(row.externalBookId, {
        canonicalRank: rank,
        item: {
          externalBookId: row.externalBookId,
          title: row.itemTitle,
          author: row.itemAuthor,
          shelves: [row.shelf],
          shelvedAt: row.shelvedAt,
          requestId: row.requestId,
          matchedBooksItemId: row.matchedBooksItemId,
          matched:
            row.matchedSource && row.matchedExternalId
              ? { source: row.matchedSource, externalId: row.matchedExternalId, coverRef: row.matchedCoverRef }
              : null,
          ebookStatus: row.ebookStatus,
          audioStatus: row.audioStatus,
          comicStatus: row.comicStatus,
          unroutableReason: row.unroutableReason,
          llBookId: row.llBookId,
          kapowarrVolumeId: row.kapowarrVolumeId,
          lastSearchedAt: row.lastSearchedAt,
        },
      });
      continue;
    }
    if (!existing.item.shelves.includes(row.shelf)) existing.item.shelves.push(row.shelf);
    if ((row.shelvedAt?.getTime() ?? 0) > (existing.item.shelvedAt?.getTime() ?? 0)) {
      existing.item.shelvedAt = row.shelvedAt;
    }
    if (rank < existing.canonicalRank && row.requestId) {
      // A higher-priority shelf carries the canonical request/status for the tile.
      existing.canonicalRank = rank;
      existing.item.requestId = row.requestId;
      existing.item.matchedBooksItemId = row.matchedBooksItemId;
      existing.item.matched =
        row.matchedSource && row.matchedExternalId
          ? { source: row.matchedSource, externalId: row.matchedExternalId, coverRef: row.matchedCoverRef }
          : null;
      existing.item.ebookStatus = row.ebookStatus;
      existing.item.audioStatus = row.audioStatus;
      existing.item.comicStatus = row.comicStatus;
      existing.item.unroutableReason = row.unroutableReason;
      existing.item.llBookId = row.llBookId;
      existing.item.kapowarrVolumeId = row.kapowarrVolumeId;
      existing.item.lastSearchedAt = row.lastSearchedAt;
    }
  }

  const items = [...byBook.values()].map((v) => {
    v.item.shelves.sort((a, b) => shelfOrder(a) - shelfOrder(b) || a.localeCompare(b));
    return v.item;
  });
  items.sort((a, b) => (b.shelvedAt?.getTime() ?? 0) - (a.shelvedAt?.getTime() ?? 0));
  return items;
}

// ADR-065 C-04 — the SYSTEM want's presentation constants: the shelf slug the pairing wants wear on
// the wanted surfaces (labelled "Format pairing" client-side) and the attribution label that stands
// in for a requester name (a pairing want has no user).
export const PAIRING_SHELF = 'pairing';
export const PAIRING_REQUESTER_LABEL = 'Format pairing';

/** A Library-Wanted tile source row (the household composed-Wanted overlay, PLAN-045 / ADR-057). */
export interface WantedBookRequestView {
  requestId: string;
  /** ADR-065 — who minted the request: a user's shelf ('goodreads') or the estate ('pairing'). */
  origin: BookRequestOrigin;
  /** The app user whose integration minted the request (the ownership key for canSearch).
   *  NULL for a pairing want — no owner (ADR-065 C-05). */
  integrationUserId: string | null;
  /** Display names of everyone whose shelves want this book (deduped tile — household view).
   *  A pairing want carries the attribution label 'Format pairing'. */
  requestedBy: string[];
  title: string;
  author: string | null;
  /** The canonical source shelf (GOODREADS_SHELVES priority; 'pairing' for a system want). */
  shelf: string;
  shelvedAt: Date | null;
  /** The canonical request's mint instant — the want's ADDED-class sort key on the composed walls
   *  (PLAN-056 / DESIGN-029 amendment 3: a want participates in the wall's Added sort by when the
   *  app minted its request, the honest peer of an item's source_added_at). */
  createdAt: Date;
  /** The wall format's own status (ebook_status / audio_status / comic_status per requested format). */
  status: BookRequestStatus;
  isComic: boolean;
  unroutableReason: string | null;
  ebookStatus: BookRequestStatus;
  audioStatus: BookRequestStatus;
  comicStatus: BookRequestStatus | null;
  llBookId: string | null;
  kapowarrVolumeId: string | null;
  externalBookId: string | null;
}

/**
 * ADR-075 (PLAN-060) — the format a Wanted WALL composes over: one of the three request formats, or
 * 'work' = the unified Books wall's WORK grain (a want composes while EITHER book format is still
 * open — the union of the two retired per-format walls).
 */
export type WantedWallFormat = BookRequestFormat | 'work';

/**
 * The HOUSEHOLD Wanted overlay for one Library book wall (PLAN-045 step 4 — composed from the request
 * ledger; books_items untouched, ADR-046). Format decides the wall: 'work' ⇒ the unified Books wall
 * (either book format open — ADR-075), 'comic' ⇒ Comics ('ebook'/'audiobook' remain for per-format
 * callers). A request is WANTED on a wall while its wall format hasn't landed and the want isn't
 * already matched into the library. Reads across ALL linked integrations (household visibility — the
 * books-section gate is the caller's, Q-01), deduped per distinct book (same Goodreads id wanted by
 * several users ⇒ one tile listing every requester; the canonical request follows GOODREADS_SHELVES
 * priority, then age). Newest-shelved first.
 */
export async function getWantedBookRequests(input: {
  db?: DbClient;
  format: WantedWallFormat;
}): Promise<WantedBookRequestView[]> {
  const formatPredicate =
    input.format === 'comic'
      ? sql`${bookRequests.comicStatus} IS NOT NULL AND ${bookRequests.comicStatus} <> 'landed'`
      : input.format === 'audiobook'
        ? sql`${bookRequests.comicStatus} IS NULL AND ${bookRequests.audioStatus} <> 'landed'`
        : input.format === 'work'
          ? sql`${bookRequests.comicStatus} IS NULL AND (${bookRequests.ebookStatus} <> 'landed' OR ${bookRequests.audioStatus} <> 'landed')`
          : sql`${bookRequests.comicStatus} IS NULL AND ${bookRequests.ebookStatus} <> 'landed'`;

  // ADR-065 C-04 — the wanted composition admits TWO origins: a goodreads want rides its live shelf
  // item + LINKED integration (as before, now via LEFT joins), and a pairing (system) want rides
  // nothing — it composes on its own row. One read, one dedupe, one sort.
  const rows = await resolveDb(input.db)
    .select({
      requestId: bookRequests.id,
      origin: bookRequests.origin,
      integrationUserId: userIntegrations.userId,
      requesterName: users.displayName,
      title: bookRequests.title,
      author: bookRequests.author,
      shelf: integrationShelfItems.shelf,
      shelvedAt: integrationShelfItems.shelvedAt,
      externalBookId: integrationShelfItems.externalBookId,
      ebookStatus: bookRequests.ebookStatus,
      audioStatus: bookRequests.audioStatus,
      comicStatus: bookRequests.comicStatus,
      unroutableReason: bookRequests.unroutableReason,
      llBookId: bookRequests.llBookId,
      kapowarrVolumeId: bookRequests.kapowarrVolumeId,
      createdAt: bookRequests.createdAt,
    })
    .from(bookRequests)
    .leftJoin(integrationShelfItems, eq(bookRequests.shelfItemId, integrationShelfItems.id))
    .leftJoin(userIntegrations, eq(bookRequests.integrationId, userIntegrations.id))
    .leftJoin(users, eq(userIntegrations.userId, users.id))
    .where(
      and(
        isNull(bookRequests.matchedBooksItemId),
        formatPredicate,
        or(
          eq(bookRequests.origin, 'pairing'),
          and(isNull(integrationShelfItems.deletedAt), eq(userIntegrations.status, 'linked')),
        ),
      ),
    );

  const statusFor = (row: (typeof rows)[number]): BookRequestStatus =>
    input.format === 'comic'
      ? (row.comicStatus ?? 'requested')
      : input.format === 'audiobook'
        ? row.audioStatus
        : input.format === 'work'
          ? // The unified wall's badge status: the still-open format's status, ebook-first when both
            // are open (the deterministic ebook-anchor tie-break precedent, ADR-075 C-02).
            row.ebookStatus !== 'landed'
            ? row.ebookStatus
            : row.audioStatus
          : row.ebookStatus;

  const byBook = new Map<string, { rank: number; createdAt: Date; view: WantedBookRequestView }>();
  for (const row of rows) {
    const shelf = row.shelf ?? PAIRING_SHELF;
    const requesterName = row.requesterName ?? PAIRING_REQUESTER_LABEL;
    // A pairing want has no Goodreads book id — it dedupes on itself (one want per anchor item by
    // schema, so there is nothing to merge). Minted-at stands in for shelved-at on the wall sort.
    const dedupeKey = row.externalBookId ?? `pairing:${row.requestId}`;
    const shelvedAt = row.shelvedAt ?? (row.origin === 'pairing' ? row.createdAt : null);
    const rank = shelfOrder(shelf);
    const existing = byBook.get(dedupeKey);
    if (!existing) {
      byBook.set(dedupeKey, {
        rank,
        createdAt: row.createdAt,
        view: {
          requestId: row.requestId,
          origin: row.origin,
          integrationUserId: row.integrationUserId,
          requestedBy: [requesterName],
          title: row.title,
          author: row.author,
          shelf,
          shelvedAt,
          createdAt: row.createdAt,
          status: statusFor(row),
          isComic: row.comicStatus != null,
          unroutableReason: row.unroutableReason,
          ebookStatus: row.ebookStatus,
          audioStatus: row.audioStatus,
          comicStatus: row.comicStatus,
          llBookId: row.llBookId,
          kapowarrVolumeId: row.kapowarrVolumeId,
          externalBookId: row.externalBookId,
        },
      });
      continue;
    }
    if (!existing.view.requestedBy.includes(requesterName)) {
      existing.view.requestedBy.push(requesterName);
    }
    if ((shelvedAt?.getTime() ?? 0) > (existing.view.shelvedAt?.getTime() ?? 0)) {
      existing.view.shelvedAt = shelvedAt;
    }
    const wins =
      rank < existing.rank ||
      (rank === existing.rank && row.createdAt.getTime() < existing.createdAt.getTime());
    if (wins) {
      existing.rank = rank;
      existing.createdAt = row.createdAt;
      const keepRequesters = existing.view.requestedBy;
      existing.view = {
        ...existing.view,
        requestId: row.requestId,
        origin: row.origin,
        integrationUserId: row.integrationUserId,
        requestedBy: keepRequesters,
        title: row.title,
        author: row.author,
        shelf,
        createdAt: row.createdAt,
        status: statusFor(row),
        isComic: row.comicStatus != null,
        unroutableReason: row.unroutableReason,
        ebookStatus: row.ebookStatus,
        audioStatus: row.audioStatus,
        comicStatus: row.comicStatus,
        llBookId: row.llBookId,
        kapowarrVolumeId: row.kapowarrVolumeId,
      };
    }
  }

  const views = [...byBook.values()].map((v) => v.view);
  views.sort((a, b) => (b.shelvedAt?.getTime() ?? 0) - (a.shelvedAt?.getTime() ?? 0));
  return views;
}

// ---------------------------------------------------------------------------
// DESIGN-038 D-13 (2026-07-18) — COLLECTION wants: a books/audiobooks collection's MISSING members as
// book_requests (origin='collection'), minted from Libretto's member-level missing endpoint and rendered
// as Wanted tiles on the collection drill (held tiles + wanted tiles side by side — the owner's Stormlight
// "3 held + 15 wanted" view). A REBUILDABLE derived cache of Libretto's current missing set (the movies
// plex_collection_members wanted-row class): the wanted pass upserts the present-missing members and
// reconcile-DELETES the ones no longer missing (a member that became held drops out and its want resolves).
// Ownerless system wants (the ADR-065 pairing class) — no user, no shelf; attributed to the collection.
// Single-writer here (book_requests' own writer module), guard-listed. Each mint, refresh and drop records a Request
// Event (ADR-101).
// ---------------------------------------------------------------------------

/** The shelf slug a collection want wears on the wanted surfaces (attributed to its collection). */
export const COLLECTION_SHELF = 'collection';

/** The requester label a collection want falls back to when its collection title is unavailable. */
export const COLLECTION_REQUESTER_LABEL = 'Collection';

/** One MISSING member the collection-wants pass mints/reconciles (from Libretto's missing endpoint). */
export interface CollectionWantMember {
  /** The STABLE per-member key within the collection (ISBN-13 → identifier → normalized title). */
  memberRef: string;
  title: string;
  author: string | null;
  /** Complete contributor roster from Libretto, retained for coverage proof rather than the display primary. */
  authors?: readonly string[];
  /**
   * The resolved Google-Books volume id (the LL bookid) when Libretto's resolve broker matched one —
   * the want is then FORCE-SEARCHABLE (isRequestSearchable). null = unresolved this run: the want still
   * renders as a Wanted tile (visibility is the point), just not yet force-searchable (an honest gap).
   */
  llBookId: string | null;
}

export interface SyncCollectionWantsInput {
  db?: DbClient;
  collectionId: string;
  /** The collection's wall format (source-derived: kavita ⇒ 'ebook', audiobookshelf ⇒ 'audiobook'). */
  format: 'ebook' | 'audiobook';
  /** The recipe's CURRENT missing members (Libretto's `listMissingMembers`). Empty ⇒ nothing missing. */
  members: CollectionWantMember[];
  now?: Date;
}

export interface SyncCollectionWantsResult {
  minted: number;
  updated: number;
  /** Wants reconcile-DELETED (a member no longer missing — became held / left the recipe). */
  removed: number;
}

/**
 * PLAN-060 E-1 / ADR-076 C-05 — which collection members an ACTIVE pairing want (the anchor card's coverage-badge want,
 * ADR-075 C-05) already covers in `format`. The match is reuse-before-resolve: the llBookId when both sides hold one,
 * else the normalized title + author agreement (the conservative pairing-matcher rule, never a fabricated link).
 * `syncCollectionWants` skips a covered member; the wants pass asks it first with no id (title + author only) so it
 * never spends a Google Books resolve on a member the sync will skip anyway (2026-10-07: ten such resolves an hour,
 * reported as `resolved` while nothing kept them).
 */
export async function loadPairingCoverage(
  executor: DbClient | Transaction | undefined,
  format: 'ebook' | 'audiobook',
): Promise<(m: Pick<CollectionWantMember, 'title' | 'author' | 'authors' | 'llBookId'>) => boolean> {
  const activePairing = await resolveDb(executor as DbClient | undefined)
    .select({
      llBookId: bookRequests.llBookId,
      title: bookRequests.title,
      author: bookRequests.author,
      attrs: booksItems.attrs,
    })
    .from(bookRequests)
    .innerJoin(booksItems, eq(booksItems.id, bookRequests.pairingBooksItemId))
    .where(
      and(
        eq(bookRequests.origin, 'pairing'),
        isNull(booksItems.deletedAt),
        isNull(bookRequests.unroutableReason),
        format === 'audiobook'
          ? sql`${bookRequests.audioStatus} <> 'landed'`
          : sql`${bookRequests.ebookStatus} <> 'landed'`,
      ),
    );
  const pairingByLlBookId = new Set(
    activePairing.map((p) => p.llBookId).filter((id): id is string => id !== null),
  );
  const pairingByTitle = new Map<string, PairingCredit[]>();
  for (const p of activePairing) {
    const key = pairingTitleKey(p.title);
    if (!key) continue;
    const snapshot = snapshotCredit(p.author);
    const sourceCredits = readSourceAuthors(p.attrs);
    // A current source roster can disprove the request snapshot, never silently rename the book its old queue owns.
    if (sourceCredits !== undefined && !pairingCreditsAgree(snapshot, { author: null, authors: sourceCredits })) continue;
    const authors = pairingByTitle.get(key) ?? [];
    authors.push(snapshot);
    pairingByTitle.set(key, authors);
  }
  return (m) => {
    if (m.llBookId !== null && pairingByLlBookId.has(m.llBookId)) return true;
    const key = pairingTitleKey(m.title);
    if (!key) return false;
    const authors = pairingByTitle.get(key);
    if (!authors) return false;
    return authors.some((a) => pairingCreditsAgree(a, snapshotCredit(m.author, m.authors)));
  };
}

/**
 * Upsert one `book_requests` (origin='collection') per current MISSING member of a collection and
 * reconcile away the wants no longer missing — in ONE transaction (the derived-cache single-writer
 * discipline, the syncPlexCollections wanted-row analog). Idempotent: the upsert keys on
 * (collection_id, collection_member_ref) so a re-run never dupes; the reconcile drops any origin='collection'
 * want for this collection NOT stamped `last_reconciled_at = runStart` this run (a member that became held
 * drops out of Libretto's missing list ⇒ its want resolves). The ACTIVE format runs the lifecycle; the
 * inactive format sits `landed` (the ADR-065 pairing "held format sits landed" idiom — so `searchableFormats`
 * only searches the collection's own format). Called ONLY for a collection whose Libretto read SUCCEEDED
 * (the fully-resolved discipline — a Libretto outage never reconciles wants it couldn't re-see).
 */
export async function syncCollectionWants(
  input: SyncCollectionWantsInput,
): Promise<SyncCollectionWantsResult> {
  const runStart = input.now ?? new Date();
  let minted = 0;
  let updated = 0;
  let removed = 0;

  await inTransaction(input.db, async (tx) => {
    // PLAN-060 E-1 / ADR-076 C-05 — ONE active want per (work, format) across origins: when an
    // ACTIVE pairing want (the anchor card's coverage-badge want, ADR-075 C-05) already covers a
    // member's (identity, format), the collection want YIELDS — skip its mint/refresh, so a
    // superseded existing row falls out via the tail reconcile (never re-stamped this run). The
    // match is reuse-before-resolve: the llBookId when both sides hold one, else the normalized
    // title + author agreement (the conservative pairing-matcher rule — never a fabricated link).
    const pairingCovers = await loadPairingCoverage(tx, input.format);

    for (const m of input.members) {
      if (pairingCovers(m)) continue; // E-1 — the pairing want carries this (work, format)
      const [existing] = await tx
        .select()
        .from(bookRequests)
        .where(
          and(
            eq(bookRequests.collectionId, input.collectionId),
            eq(bookRequests.origin, 'collection'),
            eq(bookRequests.collectionMemberRef, m.memberRef),
          ),
        )
        .for('update');

      // The active format runs the lifecycle (never regressing a positive); the inactive sits 'landed'
      // (pairing idiom — keeps searchableFormats to the one real format). A fresh want starts 'requested'.
      const priorActive =
        input.format === 'audiobook' ? existing?.audioStatus : existing?.ebookStatus;
      const activeStatus: BookRequestStatus = priorActive ?? 'requested';
      const ebookStatus: BookRequestStatus = input.format === 'ebook' ? activeStatus : 'landed';
      const audioStatus: BookRequestStatus = input.format === 'audiobook' ? activeStatus : 'landed';
      // Preserve a previously-resolved LL id; otherwise take this run's resolution (may still be null). Issue #693:
      // a PARKED want keeps what it has (a `wrong_volume` park cleared its id; a resolve never refills it).
      const llBookId = existing?.unroutableReason
        ? existing.llBookId
        : (existing?.llBookId ?? m.llBookId ?? null);

      if (existing) {
        await updateBookRequests(
          tx,
          { writer: 'syncCollectionWants', reason: 'collection_want_refreshed' },
          eq(bookRequests.id, existing.id),
          {
            title: m.title,
            author: m.author,
            ebookStatus,
            audioStatus,
            llBookId,
            lastReconciledAt: runStart,
            updatedAt: runStart,
          },
        );
        updated += 1;
      } else {
        await insertBookRequest(
          tx,
          { writer: 'syncCollectionWants', reason: 'collection_want_minted' },
          {
            origin: 'collection',
            collectionId: input.collectionId,
            collectionMemberRef: m.memberRef,
            title: m.title,
            author: m.author,
            ebookStatus,
            audioStatus,
            comicStatus: null,
            llBookId,
            lastReconciledAt: runStart,
          },
        );
        minted += 1;
      }
    }

    // Reconcile — drop this collection's wants NOT re-seen this run (member no longer missing). Scoped to
    // origin='collection' + this collection, so goodreads/pairing wants are never touched.
    const deleted = await deleteBookRequests(
      tx,
      { writer: 'syncCollectionWants', reason: 'collection_want_dropped' },
      and(
        eq(bookRequests.collectionId, input.collectionId),
        eq(bookRequests.origin, 'collection'),
        or(isNull(bookRequests.lastReconciledAt), lt(bookRequests.lastReconciledAt, runStart)),
      )!,
    );
    removed = deleted.length;
    // Issue #735 — a dropped want's book is released: the member is held now (LazyLibrarian holds it too, and the drain
    // drops the release), or an active pairing want carries the work (it owns the book when it points at the same one).
    for (const row of deleted) {
      if (row.unroutableReason) continue; // a park already released what it had
      await recordLlReleases(tx, {
        llBookId: row.llBookId,
        formats: llQueuedFormats(row, [input.format]),
        reason: 'collection_want_dropped',
        requestId: row.id,
        now: runStart,
      });
    }
  });

  return { minted, updated, removed };
}

/**
 * Issue #693 (DESIGN-038 amendment 2026-10-05) — PARK a collection want whose LazyLibrarian book is another volume
 * or work than its member (`llBookMismatch`): `unroutable_reason = 'wrong_volume'` and the id cleared, so no job
 * queues that book for it again (the force-search, the gone rule and the one re-request all skip a park, and the
 * wants pass never re-resolves it — `loadParkedWantRefs`). The tile stays on the drill, wanted and unsearchable.
 * Single writer, one transaction, a `parked` Request Event (ADR-101), guarded on the want still pointing at that id and
 * still unparked. Issue #735: a format LazyLibrarian was searching for it (force-searched, not landed) is released in
 * the same transaction. Returns whether it parked.
 */
export async function parkCollectionWant(input: {
  db?: DbClient;
  requestId: string;
  llBookId: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const [row] = await tx
      .select({ want: bookRequests, source: booksCollections.source })
      .from(bookRequests)
      .leftJoin(booksCollections, eq(booksCollections.id, bookRequests.collectionId))
      .where(
        and(
          eq(bookRequests.id, input.requestId),
          eq(bookRequests.origin, 'collection'),
          isNull(bookRequests.unroutableReason),
          eq(bookRequests.llBookId, input.llBookId),
        ),
      )
      .for('update', { of: bookRequests });
    if (!row) return false;
    await updateBookRequests(
      tx,
      { writer: 'parkCollectionWant', reason: 'parked', detail: { llBookId: input.llBookId } },
      eq(bookRequests.id, row.want.id),
      { unroutableReason: 'wrong_volume', llBookId: null, updatedAt: now },
    );
    // Issue #735 — the other work's book this want had LazyLibrarian searching is released.
    await recordLlReleases(tx, {
      llBookId: input.llBookId,
      formats: row.source ? llQueuedFormats(row.want, [collectionFormatForSource(row.source)]) : [],
      reason: 'parked:wrong_volume',
      requestId: row.want.id,
      now,
    });
    return true;
  });
}

/**
 * Issue #771 (DESIGN-028 amendment 2026-10-06, the Author Check, T-286) — a collection want whose LazyLibrarian book is
 * credited to another author than its member's gives that book up: the id is cleared and remembered in
 * `wrong_author_ll_book_id`, `last_searched_at` is cleared so the want is due the moment it has a book again, and an active
 * format the wrong book moved past `requested` goes back to it. The next wants pass resolves the member again with its
 * author; a resolve that names this same book vouches for it, and the check then leaves it alone (no loop). Unlike a
 * `wrong_volume` park the want stays open: the member's own book is still worth finding. Single writer, one
 * transaction, a `wrong_author_released` Request Event (ADR-101), guarded on the want still pointing at that id, unparked
 * and unmatched. The format LazyLibrarian was searching for it is released in the same transaction (T-283), so the drain
 * unqueues another author's book nobody else wants. Returns whether it released.
 */
export async function releaseWrongAuthorCollectionWant(input: {
  db?: DbClient;
  requestId: string;
  llBookId: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const [row] = await tx
      .select({ want: bookRequests, source: booksCollections.source })
      .from(bookRequests)
      .leftJoin(booksCollections, eq(booksCollections.id, bookRequests.collectionId))
      .where(
        and(
          eq(bookRequests.id, input.requestId),
          eq(bookRequests.origin, 'collection'),
          isNull(bookRequests.unroutableReason),
          isNull(bookRequests.matchedBooksItemId),
          eq(bookRequests.llBookId, input.llBookId),
        ),
      )
      .for('update', { of: bookRequests });
    if (!row) return false;
    const format = row.source ? collectionFormatForSource(row.source) : null;
    const reopen = (status: BookRequestStatus): BookRequestStatus =>
      status === 'wanted' || status === 'grabbed' ? 'requested' : status;
    await updateBookRequests(
      tx,
      { writer: 'releaseWrongAuthorCollectionWant', reason: 'wrong_author_released' },
      eq(bookRequests.id, row.want.id),
      {
        llBookId: null,
        wrongAuthorLlBookId: input.llBookId,
        lastSearchedAt: null,
        ...(format === 'ebook' ? { ebookStatus: reopen(row.want.ebookStatus) } : {}),
        ...(format === 'audiobook' ? { audioStatus: reopen(row.want.audioStatus) } : {}),
        updatedAt: now,
      },
    );
    await recordLlReleases(tx, {
      llBookId: input.llBookId,
      formats: format ? llQueuedFormats(row.want, [format]) : [],
      reason: 'released:wrong_author',
      requestId: row.want.id,
      now,
    });
    return true;
  });
}

// ---------------------------------------------------------------------------
// Issue #719 (DESIGN-028 amendment 2026-10-05) — the ENGLISH EDITION of a want whose LazyLibrarian book is not English
// (the F10 English-only rule). Three single-writers, one per outcome of the one Google Books lookup the pass makes
// (`english-edition.ts`): switch the want to the English edition, park it because there is none, or just record that
// the lookup ran. The switch and the park record a Request Event (ADR-101); the stamp records none. The pass logs each
// outcome.
// ---------------------------------------------------------------------------

type EnglishEditionRow = Pick<BookRequestRow, 'origin' | 'ebookStatus' | 'audioStatus'>;

/**
 * The formats an English-edition outcome may rewrite: the ones the want still asks LazyLibrarian for. A goodreads want
 * asks for both, and is left alone once either has landed (a format that landed from the foreign book is a file the
 * library holds, which the F10 audit owns, and switching the book under it would make that `landed` untrue). A pairing
 * or collection want carries one acquired format (the other sits `landed` by construction), so it is every format
 * that has not landed. Empty = nothing to do.
 */
export function englishEditionOpenFormats(row: EnglishEditionRow): Array<'ebook' | 'audiobook'> {
  const open: Array<'ebook' | 'audiobook'> = [];
  if (row.ebookStatus !== 'landed') open.push('ebook');
  if (row.audioStatus !== 'landed') open.push('audiobook');
  if (row.origin === 'goodreads' && open.length < 2) return [];
  return open;
}

const ENGLISH_EDITION_REASONS = new Set<string | null>([null, FOREIGN_LANGUAGE_REASON, NO_ENGLISH_EDITION_REASON]);

async function lockEnglishEditionRow(
  tx: Transaction,
  input: { requestId: string; llBookId: string },
): Promise<BookRequestRow | null> {
  const [row] = await tx
    .select()
    .from(bookRequests)
    .where(eq(bookRequests.id, input.requestId))
    .for('update');
  if (
    !row ||
    row.comicStatus !== null ||
    row.matchedBooksItemId !== null ||
    row.llBookId !== input.llBookId ||
    !ENGLISH_EDITION_REASONS.has(row.unroutableReason) ||
    englishEditionOpenFormats(row).length === 0
  ) {
    return null;
  }
  return row;
}

/**
 * Point a want at the English edition of its book: `ll_book_id` becomes the English volume's id, every format the
 * want acquires (`englishEditionOpenFormats`) returns to `requested`, a park the foreign book put it under
 * (`foreign_language`, `no_english_edition`) is cleared, and the lookup is stamped. The want is then an ordinary
 * never-pushed one: the next run's push (addBook, queueBook, searchBook) takes it through the existing path. Guarded
 * on the id the caller read, on the want still being unmatched and not a comic, and on it still having open formats.
 * Issue #735: the formats LazyLibrarian was working on the foreign book for this want are released (same transaction).
 * Returns whether the row changed.
 */
export async function switchRequestToEnglishEdition(input: {
  db?: DbClient;
  requestId: string;
  fromLlBookId: string;
  toLlBookId: string;
  now?: Date;
}): Promise<boolean> {
  if (input.fromLlBookId === input.toLlBookId) return false;
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const row = await lockEnglishEditionRow(tx, { requestId: input.requestId, llBookId: input.fromLlBookId });
    if (!row) return false;
    const open = englishEditionOpenFormats(row);
    await updateBookRequests(
      tx,
      { writer: 'switchRequestToEnglishEdition', reason: 'english_edition_switched' },
      eq(bookRequests.id, row.id),
      {
        llBookId: input.toLlBookId,
        ...(open.includes('ebook') ? { ebookStatus: 'requested' as const } : {}),
        ...(open.includes('audiobook') ? { audioStatus: 'requested' as const } : {}),
        unroutableReason: null,
        englishEditionTriedAt: now,
        // A collection want's gone-book grace runs from its `last_searched_at` (nothing else marks it handed to
        // LazyLibrarian): left as it was, the English id (which LazyLibrarian cannot hold yet) would read as a book
        // LazyLibrarian lost and settle `missing` before the force-search ever adds it. NULL = never handed over.
        ...(row.origin === 'collection' || row.origin === 'list' ? { lastSearchedAt: null } : {}),
        // OP1648 (DESIGN-056 D-11): a list request's failed adds were for its old book.
        ...(row.origin === 'list' ? { lastReconciledAt: null, listAddFailures: 0 } : {}),
        updatedAt: now,
      },
    );
    // Issue #735 — the foreign book's formats LazyLibrarian was working for this want are released.
    await recordLlReleases(tx, {
      llBookId: input.fromLlBookId,
      formats: llQueuedFormats(row, open),
      reason: 'english_edition_switched',
      requestId: row.id,
      now,
    });
    return true;
  });
}

/**
 * Park a want whose LazyLibrarian book is not English because no English edition of the work exists (as far as Google
 * Books knows): `unroutable_reason = 'no_english_edition'`, the lookup stamped. Every job already skips a parked want
 * (the push, the reconcile and its Skipped sweep, the gone rule, the one re-request, the collection force-search), so
 * nothing is queued or searched on the foreign book. A goodreads want's open formats also settle `missing`, the honest
 * dead end (a pairing or collection want keeps its working status, like its other parks). Same guards as the switch.
 * Issue #735: a format LazyLibrarian was searching on the foreign book for this want is released (same transaction).
 * Returns whether the row changed.
 */
export async function parkRequestNoEnglishEdition(input: {
  db?: DbClient;
  requestId: string;
  llBookId: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const row = await lockEnglishEditionRow(tx, { requestId: input.requestId, llBookId: input.llBookId });
    if (!row) return false;
    const open = englishEditionOpenFormats(row);
    const settle = row.origin === 'goodreads';
    await updateBookRequests(
      tx,
      { writer: 'parkRequestNoEnglishEdition', reason: 'parked', detail: { llBookId: input.llBookId } },
      eq(bookRequests.id, row.id),
      {
        ...(settle && open.includes('ebook') ? { ebookStatus: 'missing' as const } : {}),
        ...(settle && open.includes('audiobook') ? { audioStatus: 'missing' as const } : {}),
        unroutableReason: NO_ENGLISH_EDITION_REASON,
        englishEditionTriedAt: now,
        updatedAt: now,
      },
    );
    // Issue #735 — nothing is pushed for a parked want, and LazyLibrarian stops searching the foreign book for it too.
    await recordLlReleases(tx, {
      llBookId: input.llBookId,
      formats: llQueuedFormats(row, open),
      reason: 'parked:no_english_edition',
      requestId: row.id,
      now,
    });
    return true;
  });
}

/** Record a completed but refused or failed English-edition lookup so it waits until the next quota-day. Returns whether it stamped. */
export async function stampEnglishEditionTried(input: {
  db?: DbClient;
  requestId: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const rows = await stampBookRequests(input.db, eq(bookRequests.id, input.requestId), { englishEditionTriedAt: now });
  return rows.length > 0;
}

/**
 * Lift a `no_english_edition` park whose reason is gone: LazyLibrarian's book now reads English (or unknown), so the
 * want is an ordinary one again. A goodreads want's `missing` formats return to `requested` (the park settled them),
 * so the push takes them again; the lookup stamp is cleared. Clears ONLY that park (every other is a different
 * decision), guarded on the id. Returns whether the row was lifted.
 */
export async function liftNoEnglishEditionPark(input: {
  db?: DbClient;
  requestId: string;
  llBookId: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const [row] = await tx
      .select()
      .from(bookRequests)
      .where(eq(bookRequests.id, input.requestId))
      .for('update');
    if (!row || row.llBookId !== input.llBookId || row.unroutableReason !== NO_ENGLISH_EDITION_REASON) return false;
    const reopen = row.origin === 'goodreads';
    await updateBookRequests(
      tx,
      { writer: 'liftNoEnglishEditionPark', reason: 'unparked' },
      eq(bookRequests.id, row.id),
      {
        ...(reopen && row.ebookStatus === 'missing' ? { ebookStatus: 'requested' as const } : {}),
        ...(reopen && row.audioStatus === 'missing' ? { audioStatus: 'requested' as const } : {}),
        unroutableReason: null,
        englishEditionTriedAt: null,
        updatedAt: now,
      },
    );
    return true;
  });
}

/**
 * DESIGN-038 D-13 — the collection drill's COLLECTION-SCOPED Wanted overlay: one collection's live
 * origin='collection' wants (active format not landed, not matched into the library), as `WantedBookRequestView`s
 * so the drill composes them through the SAME machinery as the household overlay (`toWantedWireItem`). The
 * wall format (ebook/audiobook) is derived from the collection's source; the want's `status` is that format's
 * status. A collection want is an ownerless system want (the pairing class) attributed to its collection.
 *
 * ADR-076 C-05 (PLAN-060) — a MERGED multi-target collection (mirror twins sharing a non-null
 * `libretto_recipe_id`) composes the wants of BOTH twins, DEDUPED on `collection_member_ref`: a work
 * missing from both targets shows ONE tile (the ebook-side row is canonical — the ADR-075 anchor
 * tie-break), with per-format statuses on its detail. An active PAIRING want with the same llBookId
 * supersedes a collection want at read time too (E-1 — the anchor card's badge already carries it).
 */
export async function getCollectionWantedBookRequests(input: {
  db?: DbClient;
  collectionId: string;
}): Promise<WantedBookRequestView[]> {
  const rows = await resolveDb(input.db)
    .select({
      requestId: bookRequests.id,
      memberRef: bookRequests.collectionMemberRef,
      title: bookRequests.title,
      author: bookRequests.author,
      ebookStatus: bookRequests.ebookStatus,
      audioStatus: bookRequests.audioStatus,
      llBookId: bookRequests.llBookId,
      createdAt: bookRequests.createdAt,
      source: booksCollections.source,
      collectionTitle: booksCollections.title,
    })
    .from(bookRequests)
    .innerJoin(booksCollections, eq(booksCollections.id, bookRequests.collectionId))
    .where(
      and(
        // The drilled collection AND its recipe twins (solo/hand collections resolve to themselves).
        sql`${bookRequests.collectionId} IN (
          SELECT c2.id FROM books_collections c2
           WHERE c2.id = ${input.collectionId}
              OR (c2.libretto_recipe_id IS NOT NULL
                  AND c2.libretto_recipe_id = (SELECT c3.libretto_recipe_id FROM books_collections c3
                                                WHERE c3.id = ${input.collectionId})))`,
        eq(bookRequests.origin, 'collection'),
        isNull(bookRequests.matchedBooksItemId),
        // Issue #759 — an own format that reads `landed` is NOT hidden: a collection want exists only while Libretto
        // lists the member missing from the library, so `landed` here means LazyLibrarian downloaded it and the library
        // cannot show it yet (`collection-want-downloaded.ts`). The tile stays, labelled Downloaded.
        // E-1 read guard — an ACTIVE pairing want for the same LL identity + format supersedes this
        // tile (its anchor already renders as a library card wearing the want on its coverage badge).
        sql`NOT EXISTS (
          SELECT 1 FROM book_requests pw
           JOIN books_items pa ON pa.id = pw.pairing_books_item_id
           WHERE pw.origin = 'pairing'
             AND pa.deleted_at IS NULL
             AND pw.unroutable_reason IS NULL
             AND pw.ll_book_id IS NOT NULL
             AND pw.ll_book_id = ${bookRequests.llBookId}
             AND CASE WHEN ${booksCollections.source} = 'audiobookshelf'
                      THEN pw.audio_status ELSE pw.ebook_status END <> 'landed')`,
      ),
    );

  // ADR-076 C-05 — dedupe on collection_member_ref across the twins: ONE tile per work. The
  // ebook-side (kavita) row is canonical (the anchor tie-break); age then id keep it deterministic.
  const byRef = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const key = r.memberRef ?? r.requestId;
    const prior = byRef.get(key);
    if (!prior) {
      byRef.set(key, r);
      continue;
    }
    const rank = (row: (typeof rows)[number]) => (row.source === 'audiobookshelf' ? 1 : 0);
    const wins =
      rank(r) < rank(prior) ||
      (rank(r) === rank(prior) &&
        (r.createdAt.getTime() < prior.createdAt.getTime() ||
          (r.createdAt.getTime() === prior.createdAt.getTime() &&
            r.requestId < prior.requestId)));
    if (wins) byRef.set(key, r);
  }

  return [...byRef.values()].map((r): WantedBookRequestView => {
    const isAudio = r.source === 'audiobookshelf';
    return {
      requestId: r.requestId,
      origin: 'collection',
      integrationUserId: null,
      requestedBy: [r.collectionTitle],
      title: r.title,
      author: r.author,
      shelf: COLLECTION_SHELF,
      shelvedAt: null,
      createdAt: r.createdAt,
      status: isAudio ? r.audioStatus : r.ebookStatus,
      isComic: false,
      unroutableReason: null,
      ebookStatus: r.ebookStatus,
      audioStatus: r.audioStatus,
      comicStatus: null,
      llBookId: r.llBookId,
      kapowarrVolumeId: null,
      externalBookId: null,
    };
  });
}
