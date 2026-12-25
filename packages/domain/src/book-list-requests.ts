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
import { gbLanguageMatches, type GbVolume } from '@hnet/goodreads';
import { resolveDb } from './db-client';
import { NotFoundError } from './errors';
import { insertBookRequest, updateBookRequests } from './book-request-events';
import { guardedGbResolve, type GbQuotaGuardedResolver } from './gb-quota-breaker';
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
import { decideLlGoneWant, LlRekeyIndex } from './ll-gone';
import type { LazyLibrarianClientBundle } from './lazylibrarian-clients';
import type { LlSearchCoverage } from './goodreads-sync';

export type ListBookFormat = 'ebook' | 'audiobook';
type Owner = { db?: DbClient; userId: string };
const statusOf = (row: BookRequestRow) =>
  row.listFormat === 'ebook' ? row.ebookStatus : row.audioStatus;

/** No network call. The partial unique index arbitrates truly concurrent presses. */
export async function requestListBook(input: Owner & { workKey: string; format: ListBookFormat }) {
  if (input.format !== 'ebook' && input.format !== 'audiobook')
    throw new Error('Choose ebook or audiobook.');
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
      throw new Error(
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

/** #693: no subtitle truncation, aggregate series, other kind or merely overlapping author. */
export function listLibraryMatch(
  book: Pick<BookListCandidate, 'title' | 'authors'>,
  format: ListBookFormat,
  items: readonly (typeof booksItems.$inferSelect)[],
) {
  return (
    items.find((item) => {
      if (item.deletedAt !== null || item.mediaKind !== (format === 'ebook' ? 'book' : 'audiobook'))
        return false;
      const identity = pairingBooksItemIdentity(item);
      return (
        identity.kind === 'one' &&
        pairingTitleKey(book.title) === pairingTitleKey(identity.title) &&
        pairingCreditsAgree({ author: book.authors.join(', '), authors: book.authors }, identity)
      );
    }) ?? null
  );
}

export type ListBookState = {
  label: 'In your library' | 'Arriving' | 'Downloading' | 'Looking for it' | 'Not found yet' | null;
  libraryItemId: string | null;
  requestId: string | null;
};

/** D-06, batched and user-scoped. `landed` on the unasked side is never read. */
export async function getListBookStates(input: Owner & { works: readonly BookListCandidate[] }) {
  const db = resolveDb(input.db);
  const items = await db.select().from(booksItems).where(isNull(booksItems.deletedAt));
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
      const held = listLibraryMatch(book, format, items);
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
  logger?: { error?: (message: string, fields?: Record<string, unknown>) => void };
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
  if (rows.length === 0) return report;
  const items = await db.select().from(booksItems).where(isNull(booksItems.deletedAt));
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
  const snapshot = await input.ll.read.getAllBookStatuses();
  const recent = await recentlySearchedLlBookIds(input.db, now);
  const coverage = input.searchCoverage ?? new Map();
  for (let row of rows) {
    report.examined++;
    const format = row.listFormat!;
    const statusSet = (status: BookRequestStatus) =>
      format === 'ebook' ? { ebookStatus: status } : { audioStatus: status };
    try {
      const held = listLibraryMatch(
        { title: row.title, authors: authorsOf.get(row.id) ?? (row.author ? [row.author] : []) },
        format,
        items,
      );
      if (held) {
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('landed'),
          matchedBooksItemId: held.id,
          lastReconciledAt: now,
          updatedAt: now,
        });
        report.landed++;
        continue;
      }
      if (row.matchedBooksItemId) {
        await changeRequest(input.db, row, 'll_reconciled', {
          matchedBooksItemId: null,
          ...statusSet('requested'),
          updatedAt: now,
        });
      }
      if (!row.llBookId) {
        if (row.mintBackoffUntil && row.mintBackoffUntil > now) continue;
        if (input.budget && !(await gbBudgetCanStart(input.budget))) continue;
        const before = input.meter?.taken() ?? 0;
        let result;
        try {
          result = await guardedGbResolve({
            db: input.db,
            gb: input.gb,
            consumer: 'goodreads',
            now,
            query: { isbn: row.listIsbn13, title: row.title, author: row.author, language: 'en' },
          });
        } finally {
          if (input.budget) await input.budget.spend((input.meter?.taken() ?? 0) - before);
        }
        if (result.outcome !== 'resolved' && result.outcome !== 'no_match') continue;
        const volume = result.outcome === 'resolved' ? result.volume : null;
        if (
          !volume ||
          volume.isComic ||
          !gbLanguageMatches(volume.language, 'en') ||
          !listBookIdentityMatches(row, { ...volume, author: volume.authors?.join(', ') })
        ) {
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
        } else continue;
      }
      if (!book) {
        await input.ll.write.addBook(row.llBookId!);
        // addBook may seat another volume/author or a foreign edition. Verify before any queue.
        const fresh = await input.ll.read.getAllBookStatuses();
        book = fresh.get(row.llBookId!);
        if (!book) continue;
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
        continue;
      }
      if (isForeignLanguage(book.language) || row.unroutableReason) continue;
      const llStatus = llReconcileStatus(book, format);
      if (llFormatAlreadyHeld(book, format) || llFormatDownloading(book, format)) {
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
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('wanted'),
          lastReconciledAt: now,
          updatedAt: now,
        });
        continue;
      }
      const beforeQueue = book;
      if (!wanted) {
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
        await input.ll.write.searchBook(row.llBookId!, format);
        const formats = coverage.get(row.llBookId!) ?? new Set<ListBookFormat>();
        formats.add(format);
        coverage.set(row.llBookId!, formats);
      }
      report.pushed += claimed.length;
    } catch {
      report.failed++;
      input.logger?.error?.('goodreads-sync: list request failed; retained for the next run', {
        requestId: row.id,
      });
    }
  }
  return report;
}
