import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  bookRequestEvents,
  bookListItems,
  bookLists,
  bookRequests,
  booksItems,
  type BookListCandidate,
  type BookRequestRow,
  type BookRequestStatus,
  type DbClient,
} from '@hnet/db';
import {
  GbClassificationUnavailableError,
  gbLanguageMatches,
  type GbVolume,
} from '@hnet/goodreads';
import { resolveDb } from './db-client';
import { BookListRefusedError, NotFoundError } from './errors';
import { insertBookRequest, updateBookRequests } from './book-request-events';
import { guardedGbResolve, peekGbQuotaGate, type GbQuotaGuardedResolver } from './gb-quota-breaker';
import { gbBudgetCanStart, type GbBudgetTracker, type GbCallMeter } from './gb-call-budget';
import {
  heldBookIdentities,
  mintBackoffKey,
  mintBackoffUntil,
  pairingBooksItemIdentity,
} from './format-pairing';
import { llSeriesPositions } from './ll-book-check';
import { pairingCreditsAgree, pairingTitleKey } from './pairing-work-identity';
import {
  listBookHitAcceptor,
  listBookIdentityMatches,
  listBookIsPackaged,
} from './book-list-identity';
export { listBookIdentityMatches } from './book-list-identity';
import { recordLlReleases, llQueuedFormats } from './ll-release-record';
import { isForeignLanguage, readItemLanguage } from './book-language';
import {
  llFormatAlreadyHeld,
  llFormatDownloading,
  llRecentSearchCovers,
  llReconcileStatus,
  recentlySearchedLlBookIds,
} from './book-requests';
import { decideLlGoneWant, planLlRerequest, llSnapshotUsable, LlRekeyIndex } from './ll-gone';
import { readLlAddAnswer, type LlAddAnswer } from './ll-add-answer';
import type { LlBookStatus } from '@hnet/lazylibrarian/read';
import type { LazyLibrarianClientBundle } from './lazylibrarian-clients';
import type { LlSearchCoverage } from './goodreads-sync';

export type ListBookFormat = 'ebook' | 'audiobook';
type Owner = { db?: DbClient; userId: string };
const statusOf = (row: BookRequestRow) =>
  row.listFormat === 'ebook' ? row.ebookStatus : row.audioStatus;

/** F10: known languages without English refuse a request; an unknown language does not. */
export function listBookRequestable(book: Pick<BookListCandidate, 'languages'>): boolean {
  return (
    book.languages.length === 0 || book.languages.some((l) => /^(en|eng|english)(-|$)/i.test(l))
  );
}

export const LIST_BOOK_FORMATS = [
  'ebook',
  'audiobook',
] as const satisfies readonly ListBookFormat[];
const otherFormat = (format: ListBookFormat): ListBookFormat =>
  format === 'ebook' ? 'audiobook' : 'ebook';

/** One row's values: its own format starts `requested`, the other column holds the `landed` sentinel (D-04). */
function listRequestValues(
  owner: {
    userId: string;
    workKey: string;
    title: string;
    author: string | null;
    isbn13: string | null;
  },
  format: ListBookFormat,
) {
  return {
    origin: 'list' as const,
    listUserId: owner.userId,
    listWorkKey: owner.workKey,
    listFormat: format,
    listIsbn13: owner.isbn13,
    title: owner.title,
    author: owner.author,
    ebookStatus: format === 'ebook' ? ('requested' as const) : ('landed' as const),
    audioStatus: format === 'audiobook' ? ('requested' as const) : ('landed' as const),
  };
}

const listConflict = {
  onConflictDoNothing: {
    target: [bookRequests.listUserId, bookRequests.listWorkKey, bookRequests.listFormat],
    where: sql`${bookRequests.origin} = 'list'`,
  },
};

/**
 * ADR-128: one press asks for the book, so both formats. In one transaction it makes the ebook and the audiobook row
 * for this person and work, adds whichever is missing, and returns the existing rows on a repeat. No network call; the
 * partial unique index arbitrates truly concurrent presses. A format already in the library is still a row: the next
 * pass lands it with no queue or search (D-05).
 */
export async function requestListBook(
  input: Owner & { workKey: string },
): Promise<Record<ListBookFormat, BookRequestRow>> {
  const db = resolveDb(input.db);
  return db.transaction(async (tx) => {
    const where = and(
      eq(bookRequests.origin, 'list'),
      eq(bookRequests.listUserId, input.userId),
      eq(bookRequests.listWorkKey, input.workKey),
    )!;
    const read = async () => {
      const rows = await tx.select().from(bookRequests).where(where);
      const of = (format: ListBookFormat) => rows.find((r) => r.listFormat === format);
      return { ebook: of('ebook'), audiobook: of('audiobook') };
    };
    const existing = await read();
    const missing = LIST_BOOK_FORMATS.filter((format) => !existing[format]);
    if (missing.length === 0) return existing as Record<ListBookFormat, BookRequestRow>;
    const [item] = await tx
      .select({ snapshot: bookListItems.snapshot })
      .from(bookListItems)
      .innerJoin(bookLists, eq(bookLists.id, bookListItems.listId))
      .where(and(eq(bookLists.userId, input.userId), eq(bookListItems.workKey, input.workKey)))
      .orderBy(asc(bookListItems.addedAt), asc(bookListItems.id))
      .limit(1)
      .for('share');
    if (!item) throw new NotFoundError('Book not found on your lists');
    const book = item.snapshot;
    if (!listBookRequestable(book))
      throw new BookListRefusedError(
        'Only English books can be requested. This work has no known English edition.',
      );
    const owner = {
      userId: input.userId,
      workKey: book.workKey,
      title: book.title,
      author: book.authors.join(', ') || null,
      isbn13: book.edition?.isbn13 ?? null,
    };
    for (const format of missing)
      await insertBookRequest(
        tx,
        {
          writer: 'requestListBook',
          reason: 'list_want_minted',
          detail: { authors: book.authors, coverId: book.coverId },
          actor: 'user',
          actorUserId: input.userId,
        },
        listRequestValues(owner, format),
        listConflict,
      );
    // A concurrent press that won the index has committed its rows by now; read them back.
    return (await read()) as Record<ListBookFormat, BookRequestRow>;
  });
}

/**
 * ADR-128 C-02: a list request made before both formats were always asked for (or by an older pod during a rollout) has
 * one row. Add the other format, copied from it and its mint detail, so the pass looks for both. Idempotent through the
 * partial unique index; it never changes the existing row, and a parked row spawns nothing.
 */
export async function fillListRequestTwins(input: {
  db?: DbClient;
  rows: readonly BookRequestRow[];
}): Promise<number> {
  const db = resolveDb(input.db);
  const byWork = new Map<string, BookRequestRow[]>();
  for (const row of input.rows) {
    if (row.origin !== 'list' || !row.listUserId || !row.listWorkKey || !row.listFormat) continue;
    const key = `${row.listUserId} ${row.listWorkKey}`;
    byWork.set(key, [...(byWork.get(key) ?? []), row]);
  }
  const lonely = [...byWork.values()].flatMap((group) =>
    group.length === 1 && group[0]!.unroutableReason === null ? group : [],
  );
  if (lonely.length === 0) return 0;
  const mints = await listMintDetails(
    db,
    lonely.map((row) => row.id),
  );
  let added = 0;
  for (const row of lonely) {
    const mint = mints.get(row.id);
    const minted = await db.transaction((tx) =>
      insertBookRequest(
        tx,
        {
          writer: 'runListBookRequests',
          reason: 'list_twin_minted',
          site: 'goodreads-sync.list-requests',
          actor: 'sync',
          detail: {
            authors: mint?.authors ?? null,
            coverId: mint?.coverId ?? null,
            twinOf: row.id,
          },
        },
        listRequestValues(
          {
            userId: row.listUserId!,
            workKey: row.listWorkKey!,
            title: row.title,
            author: row.author,
            isbn13: row.listIsbn13,
          },
          otherFormat(row.listFormat!),
        ),
        listConflict,
      ),
    );
    if (minted) added++;
  }
  return added;
}

export async function getListRequests(input: Owner) {
  return resolveDb(input.db)
    .select()
    .from(bookRequests)
    .where(and(eq(bookRequests.origin, 'list'), eq(bookRequests.listUserId, input.userId)))
    .orderBy(asc(bookRequests.createdAt), asc(bookRequests.id));
}

/** "Series (Series #2)" reads as the bare series title once stripped, which is also the first book's title. */
function namesLaterVolumeOnly(book: { sourceTitle: string; title: string }, series: string) {
  const positions = llSeriesPositions(book.sourceTitle);
  return (
    pairingTitleKey(book.title) === pairingTitleKey(series) &&
    positions.size > 0 &&
    !positions.has(1)
  );
}

/** #693: full physical work identity, indexed once per batch, never aggregate series titles. */
function listLibraryIndex(items: readonly (typeof booksItems.$inferSelect)[]) {
  const byTitle = new Map<
    string,
    Array<{
      item: typeof booksItems.$inferSelect;
      identity: { title: string; author: string | null; authors?: readonly string[] };
    }>
  >();
  for (const item of items) {
    if (item.deletedAt !== null || (item.mediaKind !== 'book' && item.mediaKind !== 'audiobook'))
      continue;
    if (isForeignLanguage(readItemLanguage(item.attrs))) continue;
    const identity = pairingBooksItemIdentity(item);
    // A multi-book row is named after its series, and "… Trilogy" there says nothing about the books it holds.
    const identities =
      identity.kind === 'one'
        ? listBookIsPackaged(item)
          ? []
          : [identity]
        : identity.kind === 'multi_book'
          ? heldBookIdentities(item).filter((book) => !namesLaterVolumeOnly(book, item.title))
          : [];
    for (const identity of identities) {
      if (listBookIsPackaged(identity)) continue;
      const key = `${item.mediaKind}:${pairingTitleKey(identity.title)}`;
      const bucket = byTitle.get(key) ?? [];
      bucket.push({ item, identity });
      byTitle.set(key, bucket);
    }
  }
  return (book: Pick<BookListCandidate, 'title' | 'authors'>, format: ListBookFormat) => {
    const title = pairingTitleKey(book.title);
    if (!title) return null;
    const key = `${format === 'ebook' ? 'book' : 'audiobook'}:${title}`;
    return (
      (byTitle.get(key) ?? []).find(({ identity }) =>
        pairingCreditsAgree({ author: book.authors.join(', '), authors: book.authors }, identity),
      )?.item ?? null
    );
  };
}

const listLibraryItems = (db: DbClient) =>
  db
    .select()
    .from(booksItems)
    .where(and(isNull(booksItems.deletedAt), inArray(booksItems.mediaKind, ['book', 'audiobook'])));

export function listLibraryMatch(
  book: Pick<BookListCandidate, 'title' | 'authors'>,
  format: ListBookFormat,
  items: readonly (typeof booksItems.$inferSelect)[],
) {
  return listLibraryIndex(items)(book, format);
}

export type ListBookLabel =
  | 'In your library'
  | 'Arriving'
  | 'Downloading'
  | 'Looking for it'
  | 'Found, trying again'
  | 'Not found yet';
export type ListBookState = {
  label: ListBookLabel | null;
  libraryItemId: string | null;
  requestId: string | null;
};

/**
 * OP1593 (D-06): a request still to be added and backing off. Its own format is `requested`, or `missing` because an
 * earlier book was named as another work (the pass then clears the book id and keeps `missing` through the next
 * resolve). It is not parked, and it is in Mint Backoff.
 */
function listAwaitsAdd(row: BookRequestRow): boolean {
  const status = statusOf(row);
  return (
    (status === 'requested' || status === 'missing') &&
    row.unroutableReason === null &&
    row.mintBackoffCount > 0
  );
}

/**
 * The pass chose this row's book, LazyLibrarian has never listed it for this request, and the add waits out its Mint
 * Backoff to be tried again. A failed add is what leaves a row like this: a lookup miss and a book found to be another
 * work have no book id, and a book LazyLibrarian once listed, lost or not, has `last_reconciled_at`. One edge reads
 * alike: a book whose add later went through but that LazyLibrarian lists as non-English keeps its old backoff, and the
 * list pass adds nothing more, until the English-edition pass switches it (to a book still to be added) or parks it.
 */
function listAddFailed(row: BookRequestRow): boolean {
  return row.llBookId !== null && row.lastReconciledAt === null && listAwaitsAdd(row);
}

/**
 * Its twin's add failed, and this format, with no book of its own, waits on that add under the same lookup key. Its own
 * `last_reconciled_at` says nothing here: a format asked for again after its library copy went away keeps it.
 */
function listWaitsOnFailedAdd(row: BookRequestRow, twin: BookRequestRow | undefined): boolean {
  return (
    twin !== undefined &&
    listAddFailed(twin) &&
    row.llBookId === null &&
    listAwaitsAdd(row) &&
    row.mintBackoffKey === twin.mintBackoffKey
  );
}

/**
 * D-06. The library answers first; a request speaks only for the format it asked for, and its twin (the same person's
 * other format of the work) only to say that this format waits on the twin's failed add.
 */
function listBookState(
  held: { id: string } | null,
  request: BookRequestRow | undefined,
  twin?: BookRequestRow,
): ListBookState {
  const status = request ? statusOf(request) : null;
  const label = held
    ? 'In your library'
    : status === 'landed'
      ? 'Arriving'
      : status === 'grabbed'
        ? 'Downloading'
        : request && (listAddFailed(request) || listWaitsOnFailedAdd(request, twin))
          ? 'Found, trying again'
          : status === 'missing' || (request?.mintBackoffCount ?? 0) > 0
            ? 'Not found yet'
            : status === 'requested' || status === 'wanted'
              ? 'Looking for it'
              : null;
  return { label, libraryItemId: held?.id ?? null, requestId: request?.id ?? null };
}

/** The mint's immutable detail keeps the complete credits and cover after the list item is gone. */
async function listMintDetails(db: DbClient, requestIds: readonly string[]) {
  if (requestIds.length === 0)
    return new Map<string, { authors: string[] | null; coverId: number | null }>();
  const mints = await db
    .select({ requestId: bookRequestEvents.requestId, detail: bookRequestEvents.detail })
    .from(bookRequestEvents)
    .where(
      and(
        inArray(bookRequestEvents.requestId, [...requestIds]),
        eq(bookRequestEvents.kind, 'mint'),
      ),
    );
  return new Map(
    mints.map(({ requestId, detail }) => [
      requestId,
      {
        authors:
          Array.isArray(detail?.authors) && detail.authors.every((a) => typeof a === 'string')
            ? (detail.authors as string[])
            : null,
        coverId: typeof detail?.coverId === 'number' ? detail.coverId : null,
      },
    ]),
  );
}

export interface ListRequestFormatView {
  /**
   * Null for a format with no row: a request from before ADR-128, until the next pass adds it (never beside a parked
   * row).
   */
  requestId: string | null;
  requestedAt: Date | null;
  /** A requested format reads its request; one with no row can only read "In your library", or nothing. */
  state: ListBookState;
}

export interface ListRequestView {
  workKey: string;
  title: string;
  authors: string[];
  coverId: number | null;
  /** When the book was first asked for, which places it in My requests (newest first). */
  requestedAt: Date;
  formats: Record<ListBookFormat, ListRequestFormatView>;
}

/**
 * D-06 for My requests: one entry per work, both formats side by side, the newest first request first, whether or not
 * the book is still on a list. Title, credits and cover come from the work's first request and its mint event, so a
 * format row added later never changes how the book reads or where it sits.
 */
export async function getListRequestViews(input: Owner): Promise<ListRequestView[]> {
  const db = resolveDb(input.db);
  const rows = await getListRequests({ db, userId: input.userId });
  if (rows.length === 0) return [];
  // Rows arrive oldest first, so a work's first row is its first request.
  const byWork = new Map<string, BookRequestRow[]>();
  for (const row of rows)
    byWork.set(row.listWorkKey!, [...(byWork.get(row.listWorkKey!) ?? []), row]);
  const mints = await listMintDetails(
    db,
    rows.map((r) => r.id),
  );
  const matchLibrary = listLibraryIndex(await listLibraryItems(db));
  const authorsOf = (row: BookRequestRow) =>
    mints.get(row.id)?.authors ?? (row.author ? [row.author] : []);
  return [...byWork].reverse().map(([workKey, work]) => {
    const first = work[0]!;
    const book = { title: first.title, authors: authorsOf(first) };
    const format = (format: ListBookFormat): ListRequestFormatView => {
      const row = work.find((r) => r.listFormat === format);
      if (!row)
        return {
          requestId: null,
          requestedAt: null,
          state: listBookState(matchLibrary(book, format), undefined),
        };
      return {
        requestId: row.id,
        requestedAt: row.createdAt,
        state: listBookState(
          matchLibrary({ title: row.title, authors: authorsOf(row) }, format),
          row,
          work.find((r) => r.listFormat === otherFormat(format)),
        ),
      };
    };
    return {
      workKey,
      ...book,
      coverId: mints.get(first.id)?.coverId ?? null,
      requestedAt: first.createdAt,
      formats: { ebook: format('ebook'), audiobook: format('audiobook') },
    };
  });
}

/** D-06, batched and user-scoped. `landed` on the unasked side is never read. */
export async function getListBookStates(input: Owner & { works: readonly BookListCandidate[] }) {
  if (input.works.length === 0) return {};
  const db = resolveDb(input.db);
  const items = await listLibraryItems(db);
  const matchLibrary = listLibraryIndex(items);
  const requests = input.works.length
    ? await db
        .select()
        .from(bookRequests)
        .where(
          and(
            eq(bookRequests.origin, 'list'),
            eq(bookRequests.listUserId, input.userId),
            inArray(
              bookRequests.listWorkKey,
              input.works.map((b) => b.workKey),
            ),
          ),
        )
    : [];
  const out: Record<string, Record<ListBookFormat, ListBookState>> = {};
  for (const book of input.works) {
    const row = (format: ListBookFormat) =>
      requests.find((r) => r.listWorkKey === book.workKey && r.listFormat === format);
    const state = (format: ListBookFormat) =>
      listBookState(matchLibrary(book, format), row(format), row(otherFormat(format)));
    out[book.workKey] = { ebook: state('ebook'), audiobook: state('audiobook') };
  }
  return out;
}

async function changeRequest(
  db: DbClient | undefined,
  row: BookRequestRow,
  reason:
    | 'list_want_resolved'
    | 'list_lookup_missed'
    | 'll_pushed'
    | 'll_reconciled'
    | 'll_book_gone_settled'
    | 'll_rerequest',
  set: Parameters<typeof updateBookRequests>[3],
) {
  return resolveDb(db).transaction(async (tx) => {
    // Give up only formats this request actually queued, together with its pointer/state change.
    const relinquished =
      (set.llBookId !== undefined && set.llBookId !== row.llBookId) ||
      set.matchedBooksItemId != null ||
      reason === 'll_book_gone_settled';
    if (relinquished && row.llBookId)
      await recordLlReleases(tx, {
        llBookId: row.llBookId,
        formats: llQueuedFormats(row, [row.listFormat!]),
        requestId: row.id,
        reason: set.matchedBooksItemId != null ? 'library_held' : 'reidentified',
      });
    return updateBookRequests(
      tx,
      { writer: 'runListBookRequests', reason, site: 'goodreads-sync.list-requests' },
      and(eq(bookRequests.id, row.id), eq(bookRequests.origin, 'list'))!,
      set,
    );
  });
}

export interface ListBookRequestsReport {
  /** Other-format rows added for one-format requests from before ADR-128. */
  twins: number;
  examined: number;
  landed: number;
  resolved: number;
  pushed: number;
  failed: number;
}

/** D-05. Outside calls stay out of transactions; each request failure is isolated. */
export async function runListBookRequests(input: {
  db?: DbClient;
  ll: LazyLibrarianClientBundle;
  gb: GbQuotaGuardedResolver<GbVolume>;
  budget?: GbBudgetTracker;
  meter?: GbCallMeter;
  searchCoverage?: LlSearchCoverage;
  now?: Date;
  pacer?: (index: number) => Promise<void>;
  logger?: {
    info?: (message: string, fields?: Record<string, unknown>) => void;
    error?: (message: string, fields?: Record<string, unknown>) => void;
  };
}): Promise<ListBookRequestsReport> {
  const db = resolveDb(input.db),
    now = input.now ?? new Date();
  const report: ListBookRequestsReport = {
    twins: 0,
    examined: 0,
    landed: 0,
    resolved: 0,
    pushed: 0,
    failed: 0,
  };
  const readRows = () =>
    db
      .select()
      .from(bookRequests)
      .where(eq(bookRequests.origin, 'list'))
      .orderBy(asc(bookRequests.createdAt), asc(bookRequests.id));
  let rows = await readRows();
  // ADR-128: every request looks for both formats, so a one-format request gets its other format first.
  report.twins = await fillListRequestTwins({ db: input.db, rows });
  if (report.twins > 0) rows = await readRows();
  if (rows.length === 0) {
    input.logger?.info?.('goodreads-sync: list hand-off complete', { ...report });
    return report;
  }
  const items = await listLibraryItems(db);
  const matchLibrary = listLibraryIndex(items);
  // The mint's immutable detail preserves complete coauthor boundaries after list/item deletion.
  const mints = await listMintDetails(
    db,
    rows.map((r) => r.id),
  );
  const authorsOf = new Map([...mints].map(([id, mint]) => [id, mint.authors]));
  // A failed snapshot is not evidence of absence: never add or settle from it.
  const readSnapshot = () =>
    input.ll.read.getAllBookStatuses().catch(() => new Map<string, LlBookStatus>());
  const snapshot = await readSnapshot();
  let snapshotUsable = llSnapshotUsable(snapshot);
  let writeIndex = 0;
  const pace = () =>
    (
      input.pacer ??
      ((index: number) =>
        index === 0 ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, 250)))
    )(writeIndex++);
  // `extra` carries ids and coded values only, never a title or an author.
  const note = (row: BookRequestRow, reason: string, extra: Record<string, string | null> = {}) =>
    input.logger?.info?.('goodreads-sync: list request held back', {
      requestId: row.id,
      reason,
      ...extra,
    });
  // ADR-128: the two formats of one person's work share one lookup and one add per run. A miss or a failed add on one
  // format (for the same lookup key) holds the other back with no second Google Books call or addBook.
  const workOf = (row: BookRequestRow) => `${row.listUserId} ${row.listWorkKey}`;
  const keyOf = (row: BookRequestRow) =>
    mintBackoffKey({ title: row.title, author: row.author, isbn: row.listIsbn13 });
  const failedThisRun = new Set<string>();
  const miss = async (
    row: BookRequestRow,
    reason: string,
    previousCount = row.mintBackoffCount,
    extra: Record<string, string | null> = {},
  ): Promise<BookRequestRow> => {
    const count = Math.max(previousCount, row.mintBackoffCount) + 1;
    const [missed] = await changeRequest(input.db, row, 'list_lookup_missed', {
      mintBackoffCount: count,
      mintBackoffUntil: mintBackoffUntil(count, now),
      mintBackoffKey: keyOf(row),
      updatedAt: now,
    });
    failedThisRun.add(`${workOf(row)} ${keyOf(row)}`);
    note(row, reason, extra);
    return missed ?? row;
  };
  const recent = await recentlySearchedLlBookIds(input.db, now);
  const coverage = input.searchCoverage ?? new Map<string, Set<ListBookFormat>>();
  const pending = new Map<
    string,
    Array<{ row: BookRequestRow; format: ListBookFormat; beforeQueue: LlBookStatus }>
  >();
  // Each row as this run last left it, so a format can reuse the book its other format just found.
  const latest = new Map(rows.map((r) => [r.id, r]));
  const twinOf = (row: BookRequestRow) => {
    const twin = rows.find(
      (r) =>
        r.listUserId === row.listUserId &&
        r.listWorkKey === row.listWorkKey &&
        r.listFormat !== row.listFormat,
    );
    return twin ? latest.get(twin.id)! : undefined;
  };
  for (let row of rows) {
    report.examined++;
    const format = row.listFormat!;
    const identity = {
      title: row.title,
      author: row.author,
      authors: authorsOf.get(row.id) ?? undefined,
    };
    let recovering = false;
    let viaAdd = false;
    const previousMisses = row.mintBackoffCount;
    const statusSet = (status: BookRequestStatus) =>
      format === 'ebook' ? { ebookStatus: status } : { audioStatus: status };
    try {
      const held = matchLibrary(
        { title: row.title, authors: authorsOf.get(row.id) ?? (row.author ? [row.author] : []) },
        format,
      );
      if (held) {
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('landed'),
          matchedBooksItemId: held.id,
          lastReconciledAt: now,
          updatedAt: now,
        });
        report.landed++;
        note(row, 'library_held');
        continue;
      }
      if (row.matchedBooksItemId) {
        const [opened] = await changeRequest(input.db, row, 'll_reconciled', {
          matchedBooksItemId: null,
          ...statusSet(row.llBookId ? 'missing' : 'requested'),
          updatedAt: now,
        });
        row = opened!;
      }
      if (row.unroutableReason) {
        note(row, 'parked');
        continue;
      }
      // One book in LazyLibrarian per work and person: the other format's book, still the same work, needs no lookup.
      const twin = row.llBookId ? undefined : twinOf(row);
      const shared =
        twin?.llBookId && !twin.unroutableReason ? snapshot.get(twin.llBookId) : undefined;
      if (twin && shared && listBookIdentityMatches(identity, shared)) {
        const [resolved] = await changeRequest(input.db, row, 'list_want_resolved', {
          llBookId: twin.llBookId,
          lastReconciledAt: null,
          lastSearchedAt: null,
          mintBackoffCount: 0,
          mintBackoffUntil: null,
          mintBackoffKey: null,
          updatedAt: now,
        });
        row = resolved!;
        report.resolved++;
      }
      // Still no usable book, and its other format (same lookup key, and no book of its own beside the other's) already
      // failed this lookup this run, or is backing off from it: no second lookup or add. It shares the other's Mint
      // Backoff, so both read alike ("Not found yet", or "Found, trying again" after a failed add, D-06) and retry
      // together. On an unreadable snapshot nothing can be added this run, so a format with no id waits, with no
      // backoff, while the other already holds one.
      const sibling = twinOf(row);
      const listed = (r: BookRequestRow) =>
        r.llBookId !== null && snapshotUsable && snapshot.has(r.llBookId);
      if (
        sibling &&
        !listed(row) &&
        (!row.llBookId || row.llBookId === sibling.llBookId) &&
        !sibling.unroutableReason &&
        keyOf(sibling) === keyOf(row)
      ) {
        const failed = failedThisRun.has(`${workOf(row)} ${keyOf(row)}`);
        const until = sibling.mintBackoffUntil;
        const backingOff =
          !listed(sibling) &&
          until !== null &&
          until > now &&
          sibling.mintBackoffKey === keyOf(row);
        const waiting = !snapshotUsable && !row.llBookId && sibling.llBookId !== null;
        if (failed || backingOff || waiting) {
          if (backingOff && !(row.mintBackoffUntil && row.mintBackoffUntil >= until)) {
            const [shared] = await changeRequest(input.db, row, 'list_lookup_missed', {
              mintBackoffCount: sibling.mintBackoffCount,
              mintBackoffUntil: until,
              mintBackoffKey: sibling.mintBackoffKey,
              updatedAt: now,
            });
            row = shared ?? row;
          }
          note(row, 'other_format_attempt_failed');
          continue;
        }
      }
      if (!row.llBookId) {
        if (row.mintBackoffUntil && row.mintBackoffUntil > now) {
          note(row, 'mint_backoff');
          continue;
        }
        const acceptHit = listBookHitAcceptor(identity);
        const lookup = async (english: boolean) => {
          if (input.budget && !(await gbBudgetCanStart(input.budget))) {
            note(row, 'budget');
            return null;
          }
          const before = input.meter?.taken() ?? 0;
          try {
            return await guardedGbResolve({
              db: input.db,
              gb: input.gb,
              consumer: 'goodreads',
              now,
              query: english
                ? {
                    title: row.title,
                    author: row.author,
                    language: 'en',
                    confirmComic: true,
                    // OP1567: the walk skips another edition of the work and goes on to the exact one.
                    accept: acceptHit,
                  }
                : {
                    isbn: row.listIsbn13,
                    title: row.title,
                    author: row.author,
                    confirmComic: true,
                  },
            });
          } catch (error) {
            if (!(error instanceof GbClassificationUnavailableError)) throw error;
            row = await miss(row, 'comic_check_unavailable');
            return { outcome: 'unclassified' as const };
          } finally {
            if (input.budget) await input.budget.spend((input.meter?.taken() ?? 0) - before);
          }
        };
        const usable = (volume: GbVolume | null) =>
          volume &&
          !volume.isComic &&
          volume.comicChecked === true &&
          gbLanguageMatches(volume.language, 'en') &&
          // The acceptor, so a split edition ("Part 1") answering the first lookup goes on to the English one (OP1567).
          acceptHit({
            title: volume.title ?? null,
            subtitle: volume.subtitle ?? null,
            authors: volume.authors ?? [],
            language: volume.language ?? null,
          });
        let result = await lookup(false);
        if (result?.outcome === 'unclassified') continue;
        if (!result || (result.outcome !== 'resolved' && result.outcome !== 'no_match')) {
          note(row, 'lookup_unavailable');
          continue;
        }
        let volume = result.outcome === 'resolved' ? result.volume : null;
        // A comic of the wanted work stops; another work (including a comic box set) still gets a title lookup.
        if (
          volume?.isComic &&
          listBookIdentityMatches(identity, { ...volume, author: volume.authors?.join(', ') })
        ) {
          row = await miss(row, 'comic');
          continue;
        }
        if (!usable(volume)) {
          result = await lookup(true);
          if (result?.outcome === 'unclassified') continue;
          if (!result || (result.outcome !== 'resolved' && result.outcome !== 'no_match')) {
            note(row, 'english_lookup_unavailable');
            continue;
          }
          volume = result.outcome === 'resolved' ? result.volume : null;
        }
        if (!volume || !usable(volume)) {
          row = await miss(row, 'no_matching_english_edition');
          continue;
        }
        const [resolved] = await changeRequest(input.db, row, 'list_want_resolved', {
          llBookId: volume.volumeId,
          lastReconciledAt: null,
          lastSearchedAt: null,
          mintBackoffCount: 0,
          mintBackoffUntil: null,
          mintBackoffKey: null,
          updatedAt: now,
        });
        row = resolved!;
        report.resolved++;
      }
      if (!snapshotUsable) {
        note(row, 'll_snapshot_unusable');
        continue;
      }
      let book = snapshot.get(row.llBookId!);
      if (!book && row.lastReconciledAt) {
        const decision = decideLlGoneWant({
          want: { ...row, lastSeenAt: row.lastReconciledAt },
          snapshot,
          index: new LlRekeyIndex(snapshot),
          now,
          formats: [format],
          includeLanded: true,
        });
        if (decision.kind === 'settle') {
          const [settled] = await changeRequest(input.db, row, 'll_book_gone_settled', {
            ...statusSet('missing'),
            updatedAt: now,
          });
          row = settled!;
        }
        if (decision.kind === 'rekey') {
          const candidate = snapshot.get(decision.toLlBookId);
          if (!candidate || !listBookIdentityMatches(identity, candidate)) continue;
          const [rekeyed] = await changeRequest(input.db, row, 'list_want_resolved', {
            llBookId: decision.toLlBookId,
            updatedAt: now,
          });
          row = rekeyed!;
          book = candidate;
        } else {
          const recovery = planLlRerequest({
            want: row,
            snapshot,
            index: new LlRekeyIndex(snapshot),
            formats: [format],
          });
          if (recovery.kind === 'skip') {
            note(row, 'll_absence_grace_or_settled');
            continue;
          }
          recovering = true;
          if (recovery.toLlBookId !== row.llBookId) {
            const candidate = snapshot.get(recovery.toLlBookId);
            if (!candidate || !listBookIdentityMatches(identity, candidate)) continue;
            const [rekeyed] = await changeRequest(input.db, row, 'list_want_resolved', {
              llBookId: recovery.toLlBookId,
              updatedAt: now,
            });
            row = rekeyed!;
            book = candidate;
          }
        }
      }
      if (!book) {
        if (row.mintBackoffUntil && row.mintBackoffUntil > now) {
          note(row, 'mint_backoff');
          continue;
        }
        if ((await peekGbQuotaGate({ db: input.db, now })).open) {
          note(row, 'quota_blocks_add');
          continue;
        }
        await pace();
        // Another job may have seated/held it since this run's initial snapshot. Never reset that book.
        const beforeAdd = await readSnapshot();
        if (!llSnapshotUsable(beforeAdd)) {
          snapshotUsable = false;
          note(row, 'll_pre_add_snapshot_unusable');
          continue;
        }
        book = beforeAdd.get(row.llBookId!);
        if (!book) {
          let answer: LlAddAnswer;
          try {
            answer = readLlAddAnswer(await input.ll.write.addBook(row.llBookId!));
          } catch (error) {
            failedThisRun.add(`${workOf(row)} ${keyOf(row)}`);
            throw error;
          }
          viaAdd = true;
          // OP1593: what to look at next time. The volume id and the coded answer, never the answer's own text.
          const addFields = { llBookId: row.llBookId, llAnswer: answer };
          const fresh = await readSnapshot();
          if (!llSnapshotUsable(fresh)) {
            snapshotUsable = false;
            row = await miss(row, 'll_add_unacknowledged_snapshot', previousMisses, addFields);
            continue;
          }
          // The snapshot decides: a listed book goes on whatever the answer was. Unlisted after `false`,
          // LazyLibrarian refused it (Google Books gave it no usable reply); after anything else, it is only unlisted.
          book = fresh.get(row.llBookId!);
          if (!book) {
            row = await miss(
              row,
              answer === 'refused' ? 'll_add_refused' : 'll_add_not_listed',
              previousMisses,
              addFields,
            );
            if (recovering)
              await changeRequest(input.db, row, 'll_rerequest', {
                llRerequestFailures: row.llRerequestFailures + 1,
                llRerequestFailedAt: now,
                ...(row.llRerequestFailures + 1 >= 3 ? { llRerequestedAt: now } : {}),
                updatedAt: now,
              });
            continue;
          }
        }
        snapshot.set(row.llBookId!, book);
      }
      if (!listBookIdentityMatches(identity, book)) {
        const [mismatched] = await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('missing'),
          llBookId: null,
          lastSearchedAt: null,
          lastReconciledAt: null,
          mintBackoffCount: previousMisses + 1,
          mintBackoffUntil: mintBackoffUntil(previousMisses + 1, now),
          mintBackoffKey: keyOf(row),
          updatedAt: now,
        });
        failedThisRun.add(`${workOf(row)} ${keyOf(row)}`);
        row = mismatched ?? row;
        note(row, 'll_identity_mismatch');
        continue;
      }
      if (isForeignLanguage(book.language) || row.unroutableReason) {
        note(row, 'foreign_or_parked');
        continue;
      }
      if (row.mintBackoffCount > 0)
        await changeRequest(input.db, row, 'll_reconciled', {
          mintBackoffCount: 0,
          mintBackoffUntil: null,
          mintBackoffKey: null,
          updatedAt: now,
        });
      const llStatus = llReconcileStatus(book, format);
      if (llFormatAlreadyHeld(book, format) || llFormatDownloading(book, format)) {
        note(row, llFormatAlreadyHeld(book, format) ? 'll_held' : 'll_downloading');
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet(llStatus ?? 'requested'),
          ...(recovering
            ? { llRerequestedAt: now, ...(viaAdd ? { llRerequestAddedAt: now } : {}) }
            : {}),
          lastReconciledAt: now,
          updatedAt: now,
        });
        continue;
      }
      const raw = format === 'ebook' ? book.ebookStatus : book.audioStatus;
      if (raw?.toLowerCase() === 'ignored' || raw?.toLowerCase() === 'matched') {
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet(llStatus ?? 'missing'),
          lastReconciledAt: now,
          updatedAt: now,
        });
        continue;
      }
      const wanted = raw?.trim().toLowerCase() === 'wanted';
      // A previous dispatch remains uncertain: no replay, even after the recent-search window.
      if (wanted && row.lastSearchedAt) {
        note(row, 'search_already_claimed');
        await changeRequest(input.db, row, recovering ? 'll_rerequest' : 'll_reconciled', {
          ...statusSet('wanted'),
          ...(recovering
            ? { llRerequestedAt: now, ...(viaAdd ? { llRerequestAddedAt: now } : {}) }
            : {}),
          lastReconciledAt: now,
          updatedAt: now,
        });
        continue;
      }
      const beforeQueue = book;
      if (!wanted) {
        await pace();
        await input.ll.write.queueBook(row.llBookId!, format);
        if (format === 'ebook') book = { ...book, ebookStatus: 'Wanted' };
        else book = { ...book, audioStatus: 'Wanted' };
        snapshot.set(row.llBookId!, book);
      }
      if (recovering) {
        await changeRequest(input.db, row, 'll_rerequest', {
          ...statusSet('wanted'),
          llRerequestedAt: now,
          ...(viaAdd ? { llRerequestAddedAt: now } : {}),
          lastReconciledAt: now,
          updatedAt: now,
        });
        continue;
      }
      if (row.lastSearchedAt) {
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('wanted'),
          lastReconciledAt: now,
          updatedAt: now,
        });
        continue;
      }
      await changeRequest(input.db, row, 'll_pushed', {
        ...statusSet('wanted'),
        lastReconciledAt: now,
        updatedAt: now,
      });
      const group = pending.get(row.llBookId!) ?? [];
      group.push({ row, format, beforeQueue });
      pending.set(row.llBookId!, group);
    } catch (error) {
      report.failed++;
      input.logger?.error?.('goodreads-sync: list request failed; retained for the next run', {
        requestId: row.id,
        reason: 'upstream_or_write_failure',
        failure: bookListFailureCode(error),
      });
    } finally {
      latest.set(row.id, row);
    }
  }
  // Queue every requested format first: LL ignores the search's format argument.
  for (const [id, entries] of pending) {
    if (!snapshotUsable) break;
    let group = entries;
    try {
      const fresh = await readSnapshot();
      if (!llSnapshotUsable(fresh)) {
        for (const entry of group) note(entry.row, 'll_search_snapshot_unusable');
        break;
      }
      const book = fresh.get(id);
      if (
        !book ||
        isForeignLanguage(book.language) ||
        group.some(
          ({ row }) =>
            !listBookIdentityMatches({ ...row, authors: authorsOf.get(row.id) ?? undefined }, book),
        )
      ) {
        for (const entry of group) {
          note(entry.row, 'll_search_identity_changed');
          if (
            book &&
            !listBookIdentityMatches(
              { ...entry.row, authors: authorsOf.get(entry.row.id) ?? undefined },
              book,
            )
          ) {
            const [current] = await db
              .select()
              .from(bookRequests)
              .where(eq(bookRequests.id, entry.row.id));
            if (current)
              await changeRequest(input.db, current, 'll_reconciled', {
                llBookId: null,
                lastSearchedAt: null,
                lastReconciledAt: null,
                ...(entry.format === 'ebook'
                  ? { ebookStatus: 'missing' }
                  : { audioStatus: 'missing' }),
                mintBackoffCount: current.mintBackoffCount + 1,
                mintBackoffUntil: mintBackoffUntil(current.mintBackoffCount + 1, now),
                // Keyed, so a format that ended this run with no book and no backoff waits with it next run.
                mintBackoffKey: keyOf(current),
                updatedAt: now,
              });
          }
        }
        continue;
      }
      const waiting = group.filter(
        ({ format }) =>
          (format === 'ebook' ? book.ebookStatus : book.audioStatus)?.trim().toLowerCase() ===
            'wanted' &&
          !llFormatAlreadyHeld(book, format) &&
          !llFormatDownloading(book, format),
      );
      for (const { row, format } of group.filter((entry) => !waiting.includes(entry))) {
        await changeRequest(input.db, row, 'll_reconciled', {
          ...(format === 'ebook'
            ? { ebookStatus: llReconcileStatus(book, format) ?? 'requested' }
            : { audioStatus: llReconcileStatus(book, format) ?? 'requested' }),
          lastReconciledAt: now,
          updatedAt: now,
        });
      }
      group = waiting;
      if (group.length === 0) continue;
      const covered = group.every(
        ({ format, beforeQueue }) =>
          coverage.get(id)?.has(format) || llRecentSearchCovers(recent, id, beforeQueue, [format]),
      );
      const claimed = await db.transaction(async (tx) => {
        const claimedRows: BookRequestRow[] = [];
        for (const { row, format } of group)
          claimedRows.push(
            ...(await updateBookRequests(
              tx,
              {
                writer: 'runListBookRequests',
                reason: 'll_pushed',
                site: 'goodreads-sync.list-requests',
              },
              and(eq(bookRequests.id, row.id), isNull(bookRequests.lastSearchedAt))!,
              {
                ...(format === 'ebook'
                  ? { ebookStatus: 'wanted' as const }
                  : { audioStatus: 'wanted' as const }),
                lastSearchedAt: now,
                lastReconciledAt: now,
                updatedAt: now,
              },
            )),
          );
        return claimedRows;
      });
      if (claimed.length && !covered) {
        await pace();
        await input.ll.write.searchBook(id, group[0]!.format);
        const formats = coverage.get(id) ?? new Set<ListBookFormat>();
        if (book.ebookStatus?.trim().toLowerCase() === 'wanted') formats.add('ebook');
        if (book.audioStatus?.trim().toLowerCase() === 'wanted') formats.add('audiobook');
        coverage.set(id, formats);
      }
      report.pushed += claimed.length;
    } catch (error) {
      report.failed += group.length;
      for (const { row } of group)
        input.logger?.error?.('goodreads-sync: list search failed; dispatch not replayed', {
          requestId: row.id,
          failure: bookListFailureCode(error),
        });
    }
  }
  input.logger?.info?.('goodreads-sync: list hand-off complete', { ...report });
  return report;
}

/** Safe diagnostics: upstream messages may embed query text, provider URLs or credentials. */
export function bookListFailureCode(error: unknown): string {
  const status =
    typeof error === 'object' && error !== null && 'status' in error ? error.status : null;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599)
    return `http_${status}`;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    return 'timeout';
  if (error instanceof TypeError) return 'network';
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `database_${code}`;
  return 'unexpected';
}
