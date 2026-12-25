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
import { gbIsOmnibusVolume, gbLanguageMatches, type GbVolume } from '@hnet/goodreads';
import { resolveDb } from './db-client';
import { BookListRefusedError, NotFoundError } from './errors';
import { insertBookRequest, updateBookRequests } from './book-request-events';
import { guardedGbResolve, peekGbQuotaGate, type GbQuotaGuardedResolver } from './gb-quota-breaker';
import { gbBudgetCanStart, type GbBudgetTracker, type GbCallMeter } from './gb-call-budget';
import { mintBackoffKey, mintBackoffUntil, pairingBooksItemIdentity } from './format-pairing';
import { pairingCreditsAgree, pairingTitleKey } from './pairing-work-identity';
import { llBookAuthorMismatch, llBookMismatch, type LlBookNaming } from './ll-book-check';
import { isForeignLanguage } from './book-language';
import {
  llFormatAlreadyHeld,
  llFormatDownloading,
  llRecentSearchCovers,
  llReconcileStatus,
  recentlySearchedLlBookIds,
} from './book-requests';
import { decideLlGoneWant, llSnapshotUsable, LlRekeyIndex } from './ll-gone';
import type { LazyLibrarianClientBundle } from './lazylibrarian-clients';
import type { LlSearchCoverage } from './goodreads-sync';

export type ListBookFormat = 'ebook' | 'audiobook';
type Owner = { db?: DbClient; userId: string };
const statusOf = (row: BookRequestRow) =>
  row.listFormat === 'ebook' ? row.ebookStatus : row.audioStatus;

/** No network call. The partial unique index arbitrates truly concurrent presses. */
export async function requestListBook(input: Owner & { workKey: string; format: ListBookFormat }) {
  if (input.format !== 'ebook' && input.format !== 'audiobook')
    throw new BookListRefusedError('Choose ebook or audiobook.');
  const db = resolveDb(input.db);
  return db.transaction(async (tx) => {
    const where = and(
      eq(bookRequests.origin, 'list'),
      eq(bookRequests.listUserId, input.userId),
      eq(bookRequests.listWorkKey, input.workKey),
      eq(bookRequests.listFormat, input.format),
    )!;
    const [existing] = await tx.select().from(bookRequests).where(where);
    if (existing) return existing;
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
    if (book.languages.length > 0 && !book.languages.some((l) => /^(en|eng|english)(-|$)/i.test(l)))
      throw new BookListRefusedError(
        'Only English books can be requested. This work has no known English edition.',
      );
    const row = await insertBookRequest(
      tx,
      {
        writer: 'requestListBook',
        reason: 'list_want_minted',
        detail: { authors: book.authors },
        actor: 'user',
        actorUserId: input.userId,
      },
      {
        origin: 'list',
        listUserId: input.userId,
        listWorkKey: book.workKey,
        listFormat: input.format,
        listIsbn13: book.edition?.isbn13 ?? null,
        title: book.title,
        author: book.authors.join(', ') || null,
        ebookStatus: input.format === 'ebook' ? 'requested' : 'landed',
        audioStatus: input.format === 'audiobook' ? 'requested' : 'landed',
      },
      {
        onConflictDoNothing: {
          target: [bookRequests.listUserId, bookRequests.listWorkKey, bookRequests.listFormat],
          where: sql`${bookRequests.origin} = 'list'`,
        },
      },
    );
    if (row) return row;
    const [winner] = await tx.select().from(bookRequests).where(where);
    return winner!;
  });
}

export async function getListRequests(input: Owner) {
  return resolveDb(input.db)
    .select()
    .from(bookRequests)
    .where(and(eq(bookRequests.origin, 'list'), eq(bookRequests.listUserId, input.userId)))
    .orderBy(asc(bookRequests.createdAt), asc(bookRequests.id));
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
    const identity = pairingBooksItemIdentity(item);
    if (identity.kind !== 'one') continue;
    const key = `${item.mediaKind}:${pairingTitleKey(identity.title)}`;
    const bucket = byTitle.get(key) ?? [];
    bucket.push({ item, identity });
    byTitle.set(key, bucket);
  }
  return (book: Pick<BookListCandidate, 'title' | 'authors'>, format: ListBookFormat) => {
    const key = `${format === 'ebook' ? 'book' : 'audiobook'}:${pairingTitleKey(book.title)}`;
    return (
      (byTitle.get(key) ?? []).find(({ identity }) =>
        pairingCreditsAgree({ author: book.authors.join(', '), authors: book.authors }, identity),
      )?.item ?? null
    );
  };
}

export function listLibraryMatch(
  book: Pick<BookListCandidate, 'title' | 'authors'>,
  format: ListBookFormat,
  items: readonly (typeof booksItems.$inferSelect)[],
) {
  return listLibraryIndex(items)(book, format);
}

export type ListBookState = {
  label: 'In your library' | 'Arriving' | 'Downloading' | 'Looking for it' | 'Not found yet' | null;
  libraryItemId: string | null;
  requestId: string | null;
};

/** D-06, batched and user-scoped. `landed` on the unasked side is never read. */
export async function getListBookStates(input: Owner & { works: readonly BookListCandidate[] }) {
  if (input.works.length === 0) return {};
  const db = resolveDb(input.db);
  const items = await db
    .select()
    .from(booksItems)
    .where(and(isNull(booksItems.deletedAt), inArray(booksItems.mediaKind, ['book', 'audiobook'])));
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
    const state = (format: ListBookFormat): ListBookState => {
      const held = matchLibrary(book, format);
      const request = requests.find(
        (r) => r.listWorkKey === book.workKey && r.listFormat === format,
      );
      const status = request ? statusOf(request) : null;
      const label = held
        ? 'In your library'
        : status === 'landed'
          ? 'Arriving'
          : status === 'grabbed'
            ? 'Downloading'
            : status === 'missing' || (request?.mintBackoffCount ?? 0) > 0
              ? 'Not found yet'
              : status === 'requested' || status === 'wanted'
                ? 'Looking for it'
                : null;
      return { label, libraryItemId: held?.id ?? null, requestId: request?.id ?? null };
    };
    out[book.workKey] = { ebook: state('ebook'), audiobook: state('audiobook') };
  }
  return out;
}

const packaged = (value: string) =>
  /\b(?:box(?:ed)?\s*set|omnibus|bundle|books\s+\d+\s*[-–]\s*\d+)\b|#\s*\d+\s*[-–]\s*\d+/i.test(
    value,
  );
export function listBookIdentityMatches(
  want: { title: string; author: string | null },
  book: LlBookNaming,
): boolean {
  return (
    Boolean(want.author?.trim() && book.title?.trim() && book.author?.trim()) &&
    !packaged([book.title, book.subtitle].join(' ')) &&
    !gbIsOmnibusVolume({ title: book.title ?? undefined, subtitle: book.subtitle ?? undefined }) &&
    !llBookMismatch(want, book) &&
    !llBookAuthorMismatch(want.author, book)
  );
}

async function changeRequest(
  db: DbClient | undefined,
  row: BookRequestRow,
  reason:
    | 'list_want_resolved'
    | 'list_lookup_missed'
    | 'll_pushed'
    | 'll_reconciled'
    | 'll_book_gone_settled',
  set: Parameters<typeof updateBookRequests>[3],
) {
  return resolveDb(db).transaction(async (tx) =>
    updateBookRequests(
      tx,
      { writer: 'runListBookRequests', reason, site: 'goodreads-sync.list-requests' },
      and(eq(bookRequests.id, row.id), eq(bookRequests.origin, 'list'))!,
      set,
    ),
  );
}

export interface ListBookRequestsReport {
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
    examined: 0,
    landed: 0,
    resolved: 0,
    pushed: 0,
    failed: 0,
  };
  const rows = await db
    .select()
    .from(bookRequests)
    .where(eq(bookRequests.origin, 'list'))
    .orderBy(asc(bookRequests.createdAt), asc(bookRequests.id));
  if (rows.length === 0) {
    input.logger?.info?.('goodreads-sync: list hand-off complete', { ...report });
    return report;
  }
  const items = await db
    .select()
    .from(booksItems)
    .where(and(isNull(booksItems.deletedAt), inArray(booksItems.mediaKind, ['book', 'audiobook'])));
  const matchLibrary = listLibraryIndex(items);
  // The mint's immutable detail preserves complete coauthor boundaries after list/item deletion.
  const mints = rows.length
    ? await db
        .select({ requestId: bookRequestEvents.requestId, detail: bookRequestEvents.detail })
        .from(bookRequestEvents)
        .where(
          and(
            inArray(
              bookRequestEvents.requestId,
              rows.map((r) => r.id),
            ),
            eq(bookRequestEvents.kind, 'mint'),
          ),
        )
    : [];
  const authorsOf = new Map(
    mints.map((event) => [
      event.requestId,
      Array.isArray(event.detail?.authors) &&
      event.detail.authors.every((a) => typeof a === 'string')
        ? (event.detail.authors as string[])
        : null,
    ]),
  );
  // A failed snapshot is not evidence of absence: never add or settle from it.
  const snapshot = await input.ll.read.getAllBookStatuses().catch(() => new Map());
  let snapshotUsable = llSnapshotUsable(snapshot);
  let writeIndex = 0;
  const pace = () =>
    (
      input.pacer ??
      ((index: number) =>
        index === 0 ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, 250)))
    )(writeIndex++);
  const note = (row: BookRequestRow, reason: string) =>
    input.logger?.info?.('goodreads-sync: list request held back', { requestId: row.id, reason });
  const miss = async (row: BookRequestRow, reason: string) => {
    await changeRequest(input.db, row, 'list_lookup_missed', {
      mintBackoffCount: row.mintBackoffCount + 1,
      mintBackoffUntil: mintBackoffUntil(row.mintBackoffCount + 1, now),
      mintBackoffKey: mintBackoffKey({
        title: row.title,
        author: row.author,
        isbn: row.listIsbn13,
      }),
      updatedAt: now,
    });
    note(row, reason);
  };
  const recent = await recentlySearchedLlBookIds(input.db, now);
  const coverage = input.searchCoverage ?? new Map();
  for (let row of rows) {
    report.examined++;
    const format = row.listFormat!;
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
        await changeRequest(input.db, row, 'll_reconciled', {
          matchedBooksItemId: null,
          ...statusSet('requested'),
          updatedAt: now,
        });
      }
      if (row.mintBackoffUntil && row.mintBackoffUntil > now) {
        note(row, 'mint_backoff');
        continue;
      }
      if (!row.llBookId) {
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
                ? { title: row.title, author: row.author, language: 'en' }
                : { isbn: row.listIsbn13, title: row.title, author: row.author },
            });
          } finally {
            if (input.budget) await input.budget.spend((input.meter?.taken() ?? 0) - before);
          }
        };
        const usable = (volume: GbVolume | null) =>
          volume &&
          !volume.isComic &&
          gbLanguageMatches(volume.language, 'en') &&
          listBookIdentityMatches(row, { ...volume, author: volume.authors?.join(', ') });
        let result = await lookup(false);
        if (!result || (result.outcome !== 'resolved' && result.outcome !== 'no_match')) {
          note(row, 'lookup_unavailable');
          continue;
        }
        let volume = result.outcome === 'resolved' ? result.volume : null;
        // The plain resolver performs ISBN, title/author and its comic-confirm leg. A comic never falls through.
        if (volume?.isComic) {
          await miss(row, 'comic');
          continue;
        }
        if (!usable(volume)) {
          result = await lookup(true);
          if (!result || (result.outcome !== 'resolved' && result.outcome !== 'no_match')) {
            note(row, 'english_lookup_unavailable');
            continue;
          }
          volume = result.outcome === 'resolved' ? result.volume : null;
        }
        if (!volume || !usable(volume)) {
          await miss(row, 'no_matching_english_edition');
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
          await changeRequest(input.db, row, 'll_book_gone_settled', {
            ...statusSet('missing'),
            updatedAt: now,
          });
          continue;
        }
        if (decision.kind === 'rekey') {
          const candidate = snapshot.get(decision.toLlBookId);
          if (!candidate || !listBookIdentityMatches(row, candidate)) continue;
          const [rekeyed] = await changeRequest(input.db, row, 'list_want_resolved', {
            llBookId: decision.toLlBookId,
            updatedAt: now,
          });
          row = rekeyed!;
          book = candidate;
        } else {
          note(row, 'll_absence_grace');
          continue;
        }
      }
      if (!book) {
        if ((await peekGbQuotaGate({ db: input.db, now })).open) {
          note(row, 'quota_blocks_add');
          continue;
        }
        await pace();
        await input.ll.write.addBook(row.llBookId!);
        // addBook may seat another volume/author or a foreign edition. Verify before any queue.
        const fresh = await input.ll.read.getAllBookStatuses();
        if (!llSnapshotUsable(fresh)) {
          snapshotUsable = false;
          await miss(row, 'll_add_unacknowledged_snapshot');
          continue;
        }
        book = fresh.get(row.llBookId!);
        if (!book) {
          await miss(row, 'll_add_not_listed');
          continue;
        }
        snapshot.set(row.llBookId!, book);
      }
      if (!listBookIdentityMatches(row, book)) {
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('missing'),
          llBookId: null,
          lastSearchedAt: null,
          lastReconciledAt: null,
          mintBackoffCount: row.mintBackoffCount + 1,
          mintBackoffUntil: mintBackoffUntil(row.mintBackoffCount + 1, now),
          updatedAt: now,
        });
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
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('wanted'),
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
      if (row.lastSearchedAt) {
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('wanted'),
          lastReconciledAt: now,
          updatedAt: now,
        });
        continue;
      }
      const covered =
        coverage.get(row.llBookId!)?.has(format) ||
        llRecentSearchCovers(recent, row.llBookId!, beforeQueue, [format]);
      // Atomic claim before dispatch; two hourly workers cannot search the same request twice.
      const claimed = await db.transaction(async (tx) =>
        updateBookRequests(
          tx,
          {
            writer: 'runListBookRequests',
            reason: 'll_pushed',
            site: 'goodreads-sync.list-requests',
          },
          and(eq(bookRequests.id, row.id), isNull(bookRequests.lastSearchedAt))!,
          { ...statusSet('wanted'), lastSearchedAt: now, lastReconciledAt: now, updatedAt: now },
        ),
      );
      if (claimed.length && !covered) {
        await pace();
        await input.ll.write.searchBook(row.llBookId!, format);
        const formats = coverage.get(row.llBookId!) ?? new Set<ListBookFormat>();
        formats.add(format);
        coverage.set(row.llBookId!, formats);
      }
      report.pushed += claimed.length;
    } catch (error) {
      report.failed++;
      input.logger?.error?.('goodreads-sync: list request failed; retained for the next run', {
        requestId: row.id,
        reason: 'upstream_or_write_failure',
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
