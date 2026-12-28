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
import { listBookIdentityMatches, listBookIsPackaged } from './book-list-identity';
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
    if (!listBookRequestable(book))
      throw new BookListRefusedError(
        'Only English books can be requested. This work has no known English edition.',
      );
    const row = await insertBookRequest(
      tx,
      {
        writer: 'requestListBook',
        reason: 'list_want_minted',
        detail: { authors: book.authors, coverId: book.coverId },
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
  'In your library' | 'Arriving' | 'Downloading' | 'Looking for it' | 'Not found yet';
export type ListBookState = {
  label: ListBookLabel | null;
  libraryItemId: string | null;
  requestId: string | null;
};

/** D-06. The library answers first; a request speaks only for the format it asked for. */
function listBookState(
  held: { id: string } | null,
  request: BookRequestRow | undefined,
): ListBookState {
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

export interface ListRequestView {
  id: string;
  workKey: string;
  format: ListBookFormat;
  title: string;
  authors: string[];
  coverId: number | null;
  requestedAt: Date;
  state: ListBookState;
}

/** D-06 for My requests: newest first, whether or not the book is still on a list. */
export async function getListRequestViews(input: Owner): Promise<ListRequestView[]> {
  const db = resolveDb(input.db);
  const rows = await getListRequests({ db, userId: input.userId });
  if (rows.length === 0) return [];
  const mints = await listMintDetails(
    db,
    rows.map((r) => r.id),
  );
  const matchLibrary = listLibraryIndex(await listLibraryItems(db));
  return rows
    .map((row) => {
      const mint = mints.get(row.id);
      const authors = mint?.authors ?? (row.author ? [row.author] : []);
      const format = row.listFormat!;
      return {
        id: row.id,
        workKey: row.listWorkKey!,
        format,
        title: row.title,
        authors,
        coverId: mint?.coverId ?? null,
        requestedAt: row.createdAt,
        state: listBookState(matchLibrary({ title: row.title, authors }, format), row),
      };
    })
    .reverse();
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
    const state = (format: ListBookFormat) =>
      listBookState(
        matchLibrary(book, format),
        requests.find((r) => r.listWorkKey === book.workKey && r.listFormat === format),
      );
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
  const note = (row: BookRequestRow, reason: string) =>
    input.logger?.info?.('goodreads-sync: list request held back', { requestId: row.id, reason });
  const miss = async (
    row: BookRequestRow,
    reason: string,
    previousCount = row.mintBackoffCount,
  ) => {
    const count = Math.max(previousCount, row.mintBackoffCount) + 1;
    await changeRequest(input.db, row, 'list_lookup_missed', {
      mintBackoffCount: count,
      mintBackoffUntil: mintBackoffUntil(count, now),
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
  const coverage = input.searchCoverage ?? new Map<string, Set<ListBookFormat>>();
  const pending = new Map<
    string,
    Array<{ row: BookRequestRow; format: ListBookFormat; beforeQueue: LlBookStatus }>
  >();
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
      if (!row.llBookId) {
        if (row.mintBackoffUntil && row.mintBackoffUntil > now) {
          note(row, 'mint_backoff');
          continue;
        }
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
                ? { title: row.title, author: row.author, language: 'en', confirmComic: true }
                : {
                    isbn: row.listIsbn13,
                    title: row.title,
                    author: row.author,
                    confirmComic: true,
                  },
            });
          } catch (error) {
            if (!(error instanceof GbClassificationUnavailableError)) throw error;
            await miss(row, 'comic_check_unavailable');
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
          listBookIdentityMatches(identity, { ...volume, author: volume.authors?.join(', ') });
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
          await miss(row, 'comic');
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
          await input.ll.write.addBook(row.llBookId!);
          viaAdd = true;
          const fresh = await readSnapshot();
          if (!llSnapshotUsable(fresh)) {
            snapshotUsable = false;
            await miss(row, 'll_add_unacknowledged_snapshot', previousMisses);
            continue;
          }
          book = fresh.get(row.llBookId!);
          if (!book) {
            await miss(row, 'll_add_not_listed', previousMisses);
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
        await changeRequest(input.db, row, 'll_reconciled', {
          ...statusSet('missing'),
          llBookId: null,
          lastSearchedAt: null,
          lastReconciledAt: null,
          mintBackoffCount: previousMisses + 1,
          mintBackoffUntil: mintBackoffUntil(previousMisses + 1, now),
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
