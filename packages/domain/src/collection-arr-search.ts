// ADR-071 owner ruling 2026-07-19 (DESIGN-035 D-16/D-17 amendment) — the BULK "Search Missing" leg
// for a movies/TV (arr-backed) collection. The owner asked for one control that force-searches ALL
// the still-missing members of a collection (from the drill header and, a page up, per-collection
// from the all-collections grid badge). Movies/TV have no app-side acquisition cron of their own
// (Kometa acquires on its schedule), so this simply FANS OUT the shipped per-item Radarr/Sonarr Force
// Search (runForceSearch) over the collection's resolved missing members, bounded by a sane per-call
// cap.
//
// GATING is EXACTLY the existing per-item movies/TV Force Search (PR #375 — study-and-reuse, no new
// grant): every member goes through runForceSearch → recordSearchRequest, which draws the shared
// per-requester hourly budget (admins bypass) and writes the audited 'search_requested' ledger event
// in the SAME transaction as the *arr command it authorizes (hard rule 6). So the bulk path adds NO
// new authority — it is N of the same audited, budget-checked, single-writer per-item searches the
// user could already fire one tile at a time. A non-admin who exhausts the shared budget mid-run
// stops cleanly (rateLimited=true); a single member's *arr error is counted, never fatal to the run.
//
// The caller (the ledger router) resolves the collection's missing member ids UNDER THE LIBRARY
// ACCESS GATE (THE INVARIANT — a caller can only search what they can see) and passes them in; this
// module owns only the cap + the per-item fan-out + the honest tally.
//
// OP1571: it reads the *arr's queue first, for 100 titles at a time. A movie with a copy on its way or stopped is left out,
// and so are such episodes of a show (rollup-search.ts). Nothing queued for a title sends exactly the search above. A title
// left out whole does not count towards the cap. The episodes an open Fix Run holds are left out too, queued or not
// (DESIGN-055 D-16), after one read of the runs per batch. The router puts the titles never searched first and the most recently
// searched last, so pressing again goes on with the ones a press did not get to.
import { mediaItems, type DbClient } from '@hnet/db';
import { and, inArray, isNull } from 'drizzle-orm';
import { resolveDb } from './db-client';
import { consoleDomainLogger } from './domain-logger';
import { FixRateLimitError } from './errors';
import { mediaActionBudgetSpent } from './fix-requests';
import { episodesHeldByFixRuns } from './episode-fix-holds';
import { copiesIn, withHeldByRun, type QueuedCopies } from './queued-copies';
import { leadQueueState } from './queue-state';
import { runForceSearch } from './search-flow';
import type { ArrClientBundle } from './arr-clients';

/** Owner-tunable per-call bound on the bulk arr force-search fan-out (politeness — env-tunable). */
export const ARR_COLLECTION_FORCE_SEARCH_CAP = Number(
  process.env.ARR_COLLECTION_FORCE_SEARCH_CAP ?? 25,
);

/** Titles per read of the queue: every id goes into the URL. */
const QUEUE_BATCH = 100;

export interface ForceSearchArrCollectionInput {
  db?: DbClient;
  arr: ArrClientBundle;
  requesterId: string;
  /** Admins bypass the shared per-requester hourly budget (same rule as the per-item path, D-17). */
  requesterIsAdmin?: boolean;
  /** The collection's resolved MISSING member ids (monitored, not on disk, live) — access-gated by
   *  the caller. Search order is the caller's: never searched first, then searched longest ago. */
  mediaItemIds: readonly string[];
  /** Per-call cap on the searches put on record, sent or failed (default ARR_COLLECTION_FORCE_SEARCH_CAP). */
  cap?: number;
}

export interface ForceSearchArrCollectionReport {
  /** Missing members found (pre-cap) — the "N missing" the confirm modal states. */
  candidates: number;
  /** Members this call actually force-searched (≤ cap). */
  searched: number;
  /** Members whose *arr search failed (e.g. a tombstoned/unresolved item) — counted, never fatal. */
  failed: number;
  /** True when titles were left because a non-admin's shared hourly budget is used up. */
  rateLimited: boolean;
  /** The cap that bounded this run (surfaced so the UI can say "searched the first N"). */
  cap: number;
  /** True when the *arr's queue could not be read, so nothing was sent from there on (OP1571). */
  queueUnread: boolean;
  /** The titles this run did not get to: the cap, the budget or an unreadable queue stopped it first (OP1571). */
  notLookedAt: number;
  /** Another press now goes on with those titles. */
  searchAgain: boolean;
  /** The titles some or all of which was not searched, in counts: a collection can be long (OP1571). */
  notSearched: CollectionNotSearched[];
}

export interface CollectionNotSearched {
  mediaItemId: string;
  title: string;
  /** Episodes with a copy on its way, or stopped. For a movie, 1 in the one that applies. */
  onItsWay: number;
  stopped: number;
  /** A show: the episodes that open Fix Runs hold (DESIGN-055 D-16). Absent: none. */
  beingRepaired?: number;
  /** A show: a queued download there names no episode, so what it may hold was not searched. Its state. */
  unplaced: 'on_its_way' | 'stopped' | null;
  /** A show: the seasons whose search failed when another one of it was sent (OP1563). */
  failedSeasons: number;
}

/** What the queue holds of the collection's titles, by media item id. */
interface CollectionQueue {
  shows: ReadonlyMap<string, { title: string; copies: QueuedCopies }>;
  movies: ReadonlyMap<string, { title: string; state: 'on_its_way' | 'stopped' }>;
}

/**
 * OP1571 — one read of the *arr's queue for a batch of titles, not one per title. A tombstoned title is left to the
 * per-item search, which refuses it.
 */
async function readCollectionQueue(input: { db?: DbClient; arr: ArrClientBundle; mediaItemIds: readonly string[] }): Promise<CollectionQueue> {
  const shows = new Map<string, { title: string; copies: QueuedCopies }>();
  const movies = new Map<string, { title: string; state: 'on_its_way' | 'stopped' }>();
  if (input.mediaItemIds.length === 0) return { shows, movies };
  const items = await resolveDb(input.db)
    .select({ id: mediaItems.id, title: mediaItems.title, arrKind: mediaItems.arrKind, arrItemId: mediaItems.arrItemId })
    .from(mediaItems)
    .where(and(inArray(mediaItems.id, [...input.mediaItemIds]), isNull(mediaItems.deletedFromArrAt)));
  const of = (kind: 'sonarr' | 'radarr') => items.filter((i) => i.arrKind === kind);
  const read = async <T>(arrKind: 'sonarr' | 'radarr', call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      // Not only an ArrError: the client throws fetch's own error when the connection is refused or dropped.
      const code = (error as { code?: string }).code ?? 'NETWORK_ERROR';
      consoleDomainLogger.warn('[collection-search] queue_unread', { arrKind, titles: of(arrKind).length, code });
      throw new QueueUnreadError();
    }
  };

  const series = await read('sonarr', () => input.arr.read.sonarr.getQueueOf(of('sonarr').map((i) => i.arrItemId)));
  const held = await episodesHeldByFixRuns({ db: input.db, mediaItemIds: of('sonarr').map((i) => i.id) });
  for (const item of of('sonarr')) {
    const records = series.filter((r) => r.seriesId === item.arrItemId);
    const repaired = held.get(item.id);
    if (records.length > 0 || repaired) shows.set(item.id, { title: item.title, copies: withHeldByRun(copiesIn(records), repaired) });
  }
  const films = await read('radarr', () => input.arr.read.radarr.getQueueOf(of('radarr').map((i) => i.arrItemId)));
  for (const item of of('radarr')) {
    const state = leadQueueState(films.filter((r) => r.movieId === item.arrItemId));
    if (state === 'on_its_way' || state === 'stopped') movies.set(item.id, { title: item.title, state });
  }
  return { shows, movies };
}

class QueueUnreadError extends Error {}

/**
 * Force-search a movies/TV collection's missing members in bulk. Fans out the shipped per-item Force
 * Search (runForceSearch) over `mediaItemIds`, capped. Each member's audit row + budget draw + *arr
 * command are runForceSearch's single-writer transaction — this loop adds only the cap, the queue
 * reads and the tally. A queue that cannot be read sends nothing more (`queueUnread`). Never throws for a
 * single member's *arr error (counted into `failed`); a non-admin hitting the shared budget stops the
 * run (`rateLimited`), because every remaining member would fail the same way. Only an unexpected error
 * (not FixRateLimitError) from a member propagates via the per-item try/catch as a `failed` increment.
 */
export async function forceSearchArrCollection(
  input: ForceSearchArrCollectionInput,
): Promise<ForceSearchArrCollectionReport> {
  const cap = input.cap ?? ARR_COLLECTION_FORCE_SEARCH_CAP;
  const report: ForceSearchArrCollectionReport = {
    candidates: input.mediaItemIds.length,
    searched: 0,
    failed: 0,
    rateLimited: false,
    cap,
    queueUnread: false,
    notLookedAt: 0,
    searchAgain: false,
    notSearched: [],
  };
  const members = input.mediaItemIds;
  let queue: CollectionQueue = { shows: new Map(), movies: new Map() };
  let looked = 0;
  // Searches on record, sent or not. A title that fails before that keeps its place at the front of the next press, so it
  // uses no slot: otherwise a few such titles would keep the rest out of reach. `cap` of them in a row stop the press: the
  // *arr is not answering.
  let used = 0;
  let unrecorded = 0;
  let unrecordedInAll = 0;
  for (; looked < members.length && used < cap && unrecorded < cap; looked += 1) {
    if (looked % QUEUE_BATCH === 0) {
      try {
        queue = await readCollectionQueue({ db: input.db, arr: input.arr, mediaItemIds: members.slice(looked, looked + QUEUE_BATCH) });
      } catch (error) {
        if (!(error instanceof QueueUnreadError)) throw error;
        report.queueUnread = true;
        break;
      }
    }
    const mediaItemId = members[looked]!;
    const movie = queue.movies.get(mediaItemId);
    if (movie) {
      const onItsWay = movie.state === 'on_its_way' ? 1 : 0;
      report.notSearched.push({ mediaItemId, title: movie.title, onItsWay, stopped: 1 - onItsWay, unplaced: null, failedSeasons: 0 });
      continue;
    }
    const show = queue.shows.get(mediaItemId);
    const usedBefore = used;
    try {
      const result = await runForceSearch({
        db: input.db,
        arr: input.arr,
        requesterId: input.requesterId,
        requesterIsAdmin: input.requesterIsAdmin,
        mediaItemId,
        // DESIGN-055 D-07 (PLAN-077 P2): the bulk search confirms "search these", never an import or a removal.
        searchOnly: true,
        copies: show?.copies,
        onRecorded: () => {
          used += 1;
        },
      });
      unrecorded = 0;
      if (result.outcome === 'searched') report.searched += 1;
      const { leftOut = [], unplaced = [], failed = [] } = result;
      const beingRepaired = leftOut.filter((e) => e.state === 'being_repaired').length;
      if (show && leftOut.length + unplaced.length + failed.length > 0) {
        report.notSearched.push({
          mediaItemId,
          title: show.title,
          onItsWay: leftOut.filter((e) => e.state === 'on_its_way').length,
          stopped: leftOut.filter((e) => e.state === 'stopped').length,
          ...(beingRepaired > 0 ? { beingRepaired } : {}),
          unplaced: unplaced.some((u) => u.state === 'stopped') ? 'stopped' : unplaced.length > 0 ? 'on_its_way' : null,
          failedSeasons: failed.length,
        });
      }
    } catch (error) {
      if (error instanceof FixRateLimitError) {
        // The shared hourly budget is spent — every remaining member would fail identically. Stop.
        report.rateLimited = true;
        break;
      }
      // A single member's *arr/tombstone error must not abort the whole collection run.
      report.failed += 1;
      if (used > usedBefore) unrecorded = 0;
      else {
        unrecorded += 1;
        unrecordedInAll += 1;
      }
    }
  }
  report.notLookedAt = members.length - looked;
  if (report.notLookedAt === 0 || report.queueUnread) return report;
  // The cap stopped it. With the budget used up too, another press is refused: that is the reason to give.
  report.rateLimited ||= !input.requesterIsAdmin && (await mediaActionBudgetSpent({ db: input.db, requesterId: input.requesterId }));
  // Each search on record puts its title behind these. The titles that failed before that all come first next time, one
  // after another, so with `cap` of them another press could stop there before it reached a new one.
  report.searchAgain = !report.rateLimited && used > 0 && unrecordedInAll < cap;
  return report;
}
