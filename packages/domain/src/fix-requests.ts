import {
  episodeFixRuns,
  fixRequests,
  ledgerEvents,
  mediaItems,
  repairRequests,
  users,
  watchCarries,
  type DbClient,
  type FixActionEntry,
  type FixPath,
  type FixReason,
  type FixRequestReason,
  type FixStatus,
  type Transaction,
} from '@hnet/db';
import { and, eq, gt, gte, inArray, isNull, ne, notExists, notInArray, sql } from 'drizzle-orm';
import type { SonarrClient } from '@hnet/arr/read';
import { setTimeout as delay } from 'node:timers/promises';
import {
  FixAlreadyOpenError,
  FixRateLimitError,
  InvalidFixTransitionError,
  LedgerItemTombstonedError,
  NotFoundError,
} from './errors';
import { inTransaction, resolveDb } from './db-client';
import { getAppSetting } from './app-settings';
import { hasOpenFixRunOn } from './episode-fix-holds';
import { seerrIssueLinkFor, type SeerrIssueAbout } from './seerr-issue-link';
import { effectiveMediaActionBudget, mediaActionBudgetReachedMessage } from './media-action-budgets';
import { resolveFixTarget, type FixScope, type SearchScope } from './action-scope';
import type { ArrClientBundle } from './arr-clients';
import { actedOnEpisodeIds, leftOutEpisodeIds, markedDownloadIds, otherEpisodeIds } from './fix-guards';
import { guardArrCall } from './media-children';
import { leftOutStates, readLeftOutCopies } from './queued-copies';
import {
  endLeavesFixOpen,
  findHeldFixGrab,
  episodeFixSearchEnd,
  episodeSearchObservationAction,
  isObservedEpisodeFix,
  OBSERVED_EPISODE_FIX_REASONS,
  observeEpisodeFixSearch,
  savedEpisodeFixSearchEnd,
  savedEpisodeFixSearchOutcome,
  savedEpisodeSearchGrab,
  type EpisodeFixSearchReader,
} from './episode-fix-search';

/** D-09: statuses that count as an open fix for the one-open-fix-per-target rule. */
export const OPEN_FIX_STATUSES = ['pending', 'actioned', 'search_triggered'] as const;

/** Terminal statuses a fix rests at — none block a new fix on the same target. */
export const TERMINAL_FIX_STATUSES = [
  'completed',
  'failed',
  'timed_out',
  'closed_manually',
] as const;

/**
 * The auto-close horizon (default 48h) for an OPEN fix that never reaches a confirmed import.
 * A fire-and-forget bazarr_subtitle fix (completeFixRequests never closes it) or any search that
 * simply never landed a replacement would otherwise sit in an OPEN status forever, permanently
 * tripping FixAlreadyOpenError on that target. expireStaleFixRequests sweeps them to 'timed_out'.
 * Env-tunable (cluster CronJob) like the ADR-028 windows; unset/invalid ⇒ the 48h default.
 */
export const FIX_TIMEOUT_HORIZON_MS = ((): number => {
  const raw = process.env.FIX_TIMEOUT_HORIZON_MS;
  if (raw === undefined || raw === '') return 48 * 60 * 60 * 1000;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 48 * 60 * 60 * 1000;
})();

/**
 * DESIGN-005 D-09/D-17 — the SHARED per-requester hourly budget: a Fix and a Force
 * Search both draw down the same 25/hour allowance, so a member can't sidestep the
 * limit by alternating the two actions. Counts this requester's fix_requests plus
 * their 'search_requested' ledger events inside the rolling hour. Callers run this
 * under the per-requester advisory lock so parallel submissions can't race past it.
 */
export async function countRecentFixBudget(
  tx: Transaction,
  requesterId: string,
): Promise<number> {
  const [fixes] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.requesterId, requesterId),
        sql`${fixRequests.createdAt} > now() - interval '1 hour'`,
      ),
    );
  // DESIGN-055 D-02, D-06 (PLAN-077 P5) — opening the Release Pick's list is one unit too (`release_list_requested`).
  const [searches] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(ledgerEvents)
    .where(
      and(
        inArray(ledgerEvents.eventType, ['search_requested', 'release_list_requested']),
        eq(ledgerEvents.requestedByUserId, requesterId),
        sql`${ledgerEvents.recordedAt} > now() - interval '1 hour'`,
      ),
    );
  // ADR-109 C-04 / DESIGN-055 D-02 (PLAN-077 P2) — a confirmed Repair Request is one unit of the same budget.
  const [repairs] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(repairRequests)
    .where(
      and(
        eq(repairRequests.requesterId, requesterId),
        sql`${repairRequests.createdAt} > now() - interval '1 hour'`,
      ),
    );
  return (fixes?.count ?? 0) + (searches?.count ?? 0) + (repairs?.count ?? 0);
}

/** Whether this member's next Fix or Force Search would be refused for the hourly budget. It only informs: no lock. */
export async function mediaActionBudgetSpent(input: { db?: DbClient; requesterId: string }): Promise<boolean> {
  return inTransaction(input.db, async (tx) => {
    const [user] = await tx.select({ roleId: users.roleId }).from(users).where(eq(users.id, input.requesterId));
    const limit = await effectiveMediaActionBudget({ db: tx, roleId: user?.roleId ?? null });
    return limit !== null && (await countRecentFixBudget(tx, input.requesterId)) >= limit;
  });
}

/**
 * ADR-109 C-04 / DESIGN-055 D-02 (PLAN-077 P2) — the open Repair Requests on a Fix's grain: the open check is
 * shared both ways. A movie Fix meets any open repair on the movie; a season Fix one on that season; an episode Fix one
 * that acts on its episode. `repairHoldsFix` then says which of them count. (repair-requests.ts runs the reverse check.)
 */
async function openRepairsForFix(
  tx: Transaction,
  grain: { mediaItemId: string; scope: string; targetArrChildId: number | null; seasonNumber: number | null },
  /** A Fix Run's episode: its season. A re-map moves files across the season, also through an episode it does not name. */
  runSeason?: number,
): Promise<OpenRepair[]> {
  const season = runSeason === undefined ? sql`false` : sql`(${repairRequests.scope} = 'season' AND ${repairRequests.seasonNumber} = ${runSeason})`;
  const grainMatch =
    grain.scope === 'season' && grain.seasonNumber !== null
      ? sql`${repairRequests.seasonNumber} = ${grain.seasonNumber}`
      : grain.targetArrChildId !== null && Number.isInteger(grain.targetArrChildId)
        ? sql`(${repairRequests.targetChildIds} @> ${sql.raw(`ARRAY[${grain.targetArrChildId}]::integer[]`)} OR ${season})`
        : sql`true`;
  return tx
    .select({ scope: repairRequests.scope, targetChildIds: repairRequests.targetChildIds })
    .from(repairRequests)
    .where(
      and(
        eq(repairRequests.mediaItemId, grain.mediaItemId),
        inArray(repairRequests.status, ['pending', 'actioned']),
        grainMatch,
        // DESIGN-055 P6 decision 4: an Audio Preference touches no file, so it never holds up a Fix.
        ne(repairRequests.kind, 'audio_preference'),
      ),
    );
}

type OpenRepair = { scope: string; targetChildIds: readonly number[] };

/** Whether an open repair on a Fix's grain holds it up: not a repair of episodes that a season Fix leaves out (OP1571). */
function repairHoldsFix(repair: OpenRepair, fixScope: string, leftOut: readonly number[]): boolean {
  const { scope, targetChildIds } = repair;
  return fixScope !== 'season' || scope !== 'episode' || targetChildIds.length === 0 || !targetChildIds.every((id) => leftOut.includes(id));
}

/**
 * DESIGN-005 D-19 (OP1559) — a subtitle request touches no video file, so it and a file repair never hold each other up.
 * Two subtitle requests on one target do, and so do two file repairs.
 */
function sameWork(reason: FixRequestReason | undefined) {
  return reason === 'missing_subtitles'
    ? eq(fixRequests.reason, 'missing_subtitles')
    : ne(fixRequests.reason, 'missing_subtitles');
}

/**
 * DESIGN-055 D-16: an open Fix Run holds up a file repair on any episode of its file or its Staging Episode, and on their
 * seasons, except a season Fix that leaves out every episode the run holds.
 */
async function fixRunInTheWay(
  tx: Transaction,
  t: { mediaItemId: string; scope: FixScope; targetArrChildId: number | null; seasonNumber: number | null; reason?: FixRequestReason; askingRunId?: string; leftOutEpisodeIds?: readonly number[] },
): Promise<boolean> {
  if (t.reason === 'missing_subtitles') return false;
  return hasOpenFixRunOn(tx, {
    mediaItemId: t.mediaItemId,
    episodeIds: t.scope === 'episode' && t.targetArrChildId !== null ? [t.targetArrChildId] : [],
    seasonNumber: t.scope === 'season' ? t.seasonNumber : null,
    exceptRunId: t.askingRunId,
    leavingOut: t.scope === 'season' ? t.leftOutEpisodeIds : undefined,
  });
}

/** The live episode list's seasons, by episode id: read from Sonarr by the caller, never taken from a client. */
export type EpisodeSeasons = ReadonlyMap<number, number>;

type FixGrain = {
  scope: string;
  targetArrChildId: number | null;
  seasonNumber: number | null;
  /** Season: the episodes it left out, which it does not hold (D-15). */
  leftOutEpisodeIds?: readonly number[];
};

/** Whether two file Fixes of one title cover the same episode. An episode whose season is not known counts as covered. */
function fixesOverlap(a: FixGrain, b: FixGrain, seasons: EpisodeSeasons | undefined): boolean {
  if (a.scope === 'item' || b.scope === 'item') return true;
  if (a.scope === b.scope) return a.targetArrChildId === b.targetArrChildId && a.seasonNumber === b.seasonNumber;
  const [season, episode] = a.scope === 'season' ? [a, b] : [b, a];
  if (episode.targetArrChildId !== null && season.leftOutEpisodeIds?.includes(episode.targetArrChildId)) return false;
  const known = episode.targetArrChildId === null ? undefined : seasons?.get(episode.targetArrChildId);
  return known === undefined || season.seasonNumber === null || known === season.seasonNumber;
}

/**
 * DESIGN-005 D-09 (OP1563) — the open file Fixes of the title that are not on this Fix's own grain but may cover the same
 * episodes. A subtitle request takes no part, on either side. A season Fix records what it left out as it acts, so until
 * then it holds every episode.
 */
async function openFixesOfOtherGrain(tx: Transaction, mediaItemId: string, grain: FixGrain): Promise<FixGrain[]> {
  const open = await tx
    .select({
      scope: fixRequests.targetScope,
      targetArrChildId: fixRequests.targetArrChildId,
      seasonNumber: fixRequests.targetSeason,
      actionsTaken: fixRequests.actionsTaken,
    })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.mediaItemId, mediaItemId),
        ne(fixRequests.targetScope, grain.scope as FixScope),
        inArray(fixRequests.status, [...OPEN_FIX_STATUSES]),
        sameWork(undefined),
      ),
    );
  return open.map(({ actionsTaken, ...o }) => ({ ...o, leftOutEpisodeIds: leftOutEpisodeIds(actionsTaken) }));
}

/**
 * D-15 (OP1563): the episodes the title's open season Fixes act on, from each Fix's own record. Their files are still on
 * disk after a mark, so a search has to be told they are looked for. A subtitle request looks for no new file.
 */
export async function openSeasonFixEpisodes(input: { db?: DbClient; mediaItemId: string }): Promise<ReadonlySet<number>> {
  const open = await resolveDb(input.db)
    .select({ actionsTaken: fixRequests.actionsTaken })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.mediaItemId, input.mediaItemId),
        eq(fixRequests.targetScope, 'season'),
        inArray(fixRequests.status, [...OPEN_FIX_STATUSES]),
        sameWork(undefined),
      ),
    );
  return new Set(open.flatMap((f) => actedOnEpisodeIds(f.actionsTaken)));
}

/** The episodes whose wrong files a Fix's wrong-content replacement removed, from its Watch Carry's detail; else none. */
export function wrongContentSlot(carries: ReadonlyArray<{ detail: unknown }>, fixRequestId: string): number[] {
  type Detail = { fixRequestId?: unknown; wrongContentDeletion?: { files?: unknown } | null } | null;
  const detail = carries.map((c) => c.detail as Detail).find((d) => d?.fixRequestId === fixRequestId);
  const files = detail?.wrongContentDeletion?.files;
  const ids = (Array.isArray(files) ? files : []).flatMap((f: { episodeIds?: unknown } | null) => (Array.isArray(f?.episodeIds) ? f.episodeIds : []));
  return [...new Set(ids.filter((id): id is number => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
}

const recordedIds = (actions: readonly FixActionEntry[], key: 'alsoReplaces' | 'alsoSearches'): number[] =>
  actions.flatMap((a) => (a.step === 'created' && Array.isArray(a[key]) ? (a[key] as number[]) : []));

/**
 * The episodes that the title's open Fixes work on beside the one they name: a Wrong-Content Replace removes the files of
 * several (`replaces`), and a Fix can search for the other missing episodes of a download it marked (`searches`, OP1572).
 */
export async function openFixesBeside(db: DbClient, mediaItemId: string): Promise<{ replaces: ReadonlySet<number>; searches: ReadonlySet<number> }> {
  const open = await db
    .select({ id: fixRequests.id, actionsTaken: fixRequests.actionsTaken })
    .from(fixRequests)
    .where(and(eq(fixRequests.mediaItemId, mediaItemId), inArray(fixRequests.status, [...OPEN_FIX_STATUSES]), sameWork(undefined)));
  const carries =
    open.length > 0
      ? await db
          .select({ detail: watchCarries.detail })
          .from(watchCarries)
          .where(and(eq(watchCarries.mediaItemId, mediaItemId), eq(watchCarries.kind, 'wrong_content')))
      : [];
  return {
    replaces: new Set(open.flatMap((f) => [...recordedIds(f.actionsTaken, 'alsoReplaces'), ...wrongContentSlot(carries, f.id)])),
    searches: new Set(open.flatMap((f) => [...recordedIds(f.actionsTaken, 'alsoSearches'), ...otherEpisodeIds(f.actionsTaken)])),
  };
}

/**
 * Whether an open file Fix of the title still waits for one of these episodes (OP1571, OP1572): what a Force Search on
 * `askedEpisodeId` would touch when it removes or imports a download. The asked episode's own Fix does not count for that
 * episode: a removal searches for it again, and an import brings its file. A Fix of one episode also waits for the others
 * its wrong-content replacement removed. An episode, or a season, that is not known counts as waited for. A Fix does not
 * wait for a download it marked failed itself, so `removing` that one is not held up by it.
 *
 * An open Fix Run (DESIGN-055 D-16) counts on every episode of its file and on its Staging Episodes, the asked one too: the
 * search after a removal, or the import, could put a file there that the run did not check.
 */
export async function openFixWaitsFor(input: {
  db?: DbClient;
  mediaItemId: string;
  /** null: every open Fix counts (OP1572, a Fix that is not on record yet). */
  askedEpisodeId: number | null;
  episodes: ReadonlyArray<{ episodeId: number | null; seasonNumber: number | null }>;
  seasons: EpisodeSeasons;
  /** The download a removal takes out of the queue. An import never passes it: that would put the marked copy back. */
  removing?: string | null;
}): Promise<boolean> {
  const db = resolveDb(input.db);
  const known = input.episodes.flatMap((e) => (e.episodeId === null ? [] : [e.episodeId]));
  const unknownIn = new Set(input.episodes.flatMap((e) => (e.episodeId === null ? [e.seasonNumber] : [])));
  const asks = [...(known.length > 0 ? [{ episodeIds: known, seasonNumber: null }] : []), ...[...unknownIn].map((seasonNumber) => ({ episodeIds: [], seasonNumber }))];
  for (const ask of asks) if (await hasOpenFixRunOn(db, { mediaItemId: input.mediaItemId, ...ask })) return true;
  const open = await db
    .select({
      id: fixRequests.id,
      scope: fixRequests.targetScope,
      episodeId: fixRequests.targetArrChildId,
      season: fixRequests.targetSeason,
      reason: fixRequests.reason,
      actionsTaken: fixRequests.actionsTaken,
    })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.mediaItemId, input.mediaItemId),
        inArray(fixRequests.status, [...OPEN_FIX_STATUSES]),
        sameWork(undefined),
      ),
    );
  const carries = open.some((f) => f.scope === 'episode' && f.reason === 'wrong_content')
    ? await db
        .select({ detail: watchCarries.detail })
        .from(watchCarries)
        .where(and(eq(watchCarries.mediaItemId, input.mediaItemId), eq(watchCarries.kind, 'wrong_content')))
    : [];
  return open.some((fix) => {
    if (input.removing && markedDownloadIds(fix.actionsTaken).includes(input.removing)) return false;
    if (fix.scope === 'season') {
      const leftOut = leftOutEpisodeIds(fix.actionsTaken);
      return input.episodes.some(
        (e) => (e.seasonNumber === null || e.seasonNumber === fix.season) && (e.episodeId === null || !leftOut.includes(e.episodeId)),
      );
    }
    if (fix.scope !== 'episode' || fix.episodeId === null) return true;
    const waited = [...new Set([fix.episodeId, ...wrongContentSlot(carries, fix.id), ...recordedIds(fix.actionsTaken, 'alsoReplaces')])].filter((id) => id !== input.askedEpisodeId);
    return input.episodes.some((e) => {
      if (e.episodeId !== null) return waited.includes(e.episodeId);
      return waited.some((id) => e.seasonNumber === null || (input.seasons.get(id) ?? e.seasonNumber) === e.seasonNumber);
    });
  });
}

/**
 * D-15 (OP1572) — the open Fixes that marked this download failed and still have nothing for an episode in it. While it
 * was in the queue, Sonarr turned down what was no better, and nothing else looks again: whoever removes it searches for
 * these too. `episodes`: what the download holds in the queue, without the asked episode. An episode's Fix counts only
 * once its own search has ended without an answer: before that a second search would blur the result it is read from, and
 * a Fix whose search found nothing closes and offers another. One that has its release does not count.
 */
export async function fixesFreedByRemoval(input: {
  db?: DbClient;
  mediaItemId: string;
  downloadId: string;
  episodes: ReadonlyArray<{ episodeId: number; seasonNumber: number; hasFile: boolean; wanted: boolean }>;
}): Promise<Array<{ fixRequestId: string; createdAt: Date; episodeIds: number[] }>> {
  if (input.episodes.length === 0) return [];
  const open = await resolveDb(input.db)
    .select({
      id: fixRequests.id,
      targetScope: fixRequests.targetScope,
      targetArrChildId: fixRequests.targetArrChildId,
      targetSeason: fixRequests.targetSeason,
      reason: fixRequests.reason,
      pathTaken: fixRequests.pathTaken,
      createdAt: fixRequests.createdAt,
      actionsTaken: fixRequests.actionsTaken,
      arrKind: mediaItems.arrKind,
      arrItemId: mediaItems.arrItemId,
    })
    .from(fixRequests)
    .innerJoin(mediaItems, eq(mediaItems.id, fixRequests.mediaItemId))
    .where(and(eq(fixRequests.mediaItemId, input.mediaItemId), eq(fixRequests.status, 'search_triggered'), sameWork(undefined)));
  return open.flatMap((fix) => {
    const actions = fix.actionsTaken;
    if (!markedDownloadIds(actions).includes(input.downloadId)) return [];
    let episodeIds: number[] = [];
    if (fix.targetScope === 'season') {
      const [own, leftOut] = [actedOnEpisodeIds(actions), leftOutEpisodeIds(actions)];
      episodeIds = input.episodes
        .filter((e) => e.seasonNumber === fix.targetSeason && !leftOut.includes(e.episodeId) && (e.hasFile ? own.includes(e.episodeId) : e.wanted))
        .map((e) => e.episodeId);
    } else if (isObservedEpisodeFix(fix)) {
      const byArr = actions.some((a) => a.step === 'trigger_search' && a.searchedBy === 'sonarr');
      const ended = endLeavesFixOpen(savedEpisodeFixSearchOutcome(actions));
      if (ended || (byArr && !savedEpisodeSearchGrab(actions))) {
        episodeIds = input.episodes.filter((e) => e.episodeId === fix.targetArrChildId).map((e) => e.episodeId);
      }
    }
    return episodeIds.length > 0 ? [{ fixRequestId: fix.id, createdAt: fix.createdAt, episodeIds }] : [];
  });
}

/**
 * D-15 (OP1572) — which of a marked download's other missing episodes another open Fix or Repair Request waits for. An
 * audio preference touches no file, so it does not count. A repair that names no episode counts for its whole season.
 */
export async function openWorkWaitsFor(input: {
  db?: DbClient;
  mediaItemId: string;
  episodes: ReadonlyArray<{ episodeId: number; seasonNumber: number | null }>;
}): Promise<ReadonlySet<number>> {
  if (input.episodes.length === 0) return new Set();
  const repairs = await resolveDb(input.db)
    .select({ seasonNumber: repairRequests.seasonNumber, targetChildIds: repairRequests.targetChildIds })
    .from(repairRequests)
    .where(
      and(
        eq(repairRequests.mediaItemId, input.mediaItemId),
        inArray(repairRequests.status, ['pending', 'actioned']),
        ne(repairRequests.kind, 'audio_preference'),
      ),
    );
  const seasons: EpisodeSeasons = new Map(input.episodes.flatMap((e) => (e.seasonNumber === null ? [] : [[e.episodeId, e.seasonNumber] as const])));
  const waited = new Set<number>();
  for (const e of input.episodes) {
    const repair = repairs.some((r) =>
      r.targetChildIds.length > 0 ? r.targetChildIds.includes(e.episodeId) : r.seasonNumber === null || e.seasonNumber === null || r.seasonNumber === e.seasonNumber,
    );
    if (repair || (await openFixWaitsFor({ db: input.db, mediaItemId: input.mediaItemId, askedEpisodeId: null, episodes: [e], seasons }))) waited.add(e.episodeId);
  }
  return waited;
}

function refuseOverlap(open: readonly FixGrain[], grain: FixGrain, seasons: EpisodeSeasons | undefined): void {
  const other = open.find((o) => fixesOverlap(o, grain, seasons));
  if (!other) return;
  throw new FixAlreadyOpenError(
    other.scope === 'episode'
      ? 'A fix for part of this season is already open.'
      : `A fix that covers this ${targetNoun(grain.scope as FixScope)} is already open.`,
  );
}

/** What a refusal calls the target: an id or an "item" means nothing to the person reading it. */
function targetNoun(scope: FixScope): string {
  return scope === 'item' ? 'movie' : scope;
}

/**
 * DESIGN-005 D-09 / DESIGN-055 D-02 — the locks a new Fix or Repair Request opens under, held to the end of its
 * transaction: the requester's, for the hourly budget, then the title's, so two people on one title take turns and the
 * second sees what the first opened (OP1563, OP1571). createFixRequest, createRepairRequest and startEpisodeFixRun call it,
 * and it is the first thing in the transaction, also where a caller passes its own, so whoever waits here holds no row. A
 * Fix Run that takes a Staging Episode (DESIGN-055 D-16) opens no request, so it takes only the title's, also first.
 * One caller takes another advisory lock after these: the Seerr bridge smoke test, its own (`seerr-bridge-smoke`). Whoever
 * holds that one reads and writes the smoke test's app setting, ends, and never waits for these two. So no two can wait for
 * each other.
 */
export async function lockForNewRequest(tx: Transaction, input: { requesterId: string | null; mediaItemId: string }): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('fix_requests'), hashtext(${input.requesterId ?? 'staff-tool'}))`,
  );
  await lockTitleRequests(tx, input.mediaItemId);
}

/** The title's half of `lockForNewRequest`: while it is held, no Fix, repair or Fix Run opens on the title. */
export async function lockTitleRequests(tx: Transaction, mediaItemId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('fix_titles'), hashtext(${mediaItemId}))`);
}

export interface CreateFixRequestInput {
  db?: DbClient;
  /**
   * The person asking. null is staff working from the in-cluster tool (`repair-guide.ts copy-run`, DESIGN-055 P4
   * decision 25): no person, no budget, recorded as the staff tool (the P4 decision 17 pattern of Repair Requests).
   */
  requesterId: string | null;
  /** Admins bypass the hourly rate limit (D-09). */
  requesterIsAdmin?: boolean;
  mediaItemId: string;
  /**
   * The fix scope (media-hierarchy actions): radarr 'item'; sonarr 'season' | 'episode';
   * lidarr 'album'. Omitted ⇒ the legacy default (radarr → item, sonarr → episode,
   * lidarr → album). Whole-show/artist are Force-Search-only (D-15) — resolveFixTarget
   * rejects them (widened to SearchScope only so the caller's union flows through).
   */
  scope?: SearchScope;
  /** Episode id (sonarr) / album id (lidarr); absent for radarr / a season (D-15). */
  targetArrChildId?: number | null;
  /** Sonarr season number — for the 'season' scope. */
  seasonNumber?: number | null;
  /**
   * Sonarr — the live episode list's seasons, so an episode and its season never have a file Fix open at once (OP1563).
   * Without it such a Fix is refused while the other kind is open on the title.
   */
  episodeSeasons?: EpisodeSeasons;
  /** A Fix Run (DESIGN-055 D-16): every episode of the target's file. */
  fileEpisodeIds?: readonly number[];
  /**
   * Episodes this Fix works on beside its target: those whose files it removes too, and those it searches for too (OP1572).
   * On record from the start, so that no Fix Run takes one afterwards, and refused while one has it (DESIGN-055 D-16).
   */
  alsoReplaces?: readonly number[];
  alsoSearches?: readonly number[];
  /** Season: the episodes this Fix leaves out (D-15, OP1563). An open Fix on one of them does not hold it up. */
  leftOutEpisodeIds?: readonly number[];
  /** Display-durable label, e.g. 'S06E02 · Rich' / album title / 'Season 6'. */
  targetLabel?: string | null;
  /** `auto` is a one-press Fix's (DESIGN-055 D-16): stored, and never offered to a person. */
  reason: FixRequestReason;
  /** Required iff reason === 'other' — backstopped by the D-09 CHECK (SQLSTATE 23514). */
  reasonText?: string | null;
  /**
   * PLAN-077 P7 — the Seerr issue the guide was opened from. Kept only for an open, mirrored issue on this title
   * (`seerrIssueLinkFor`); anything else links nothing and the Fix goes ahead. Its completion resolves the issue.
   */
  seerrIssueId?: number | null;
}

export interface CreateFixRequestResult {
  fixRequestId: string;
  status: FixStatus; // 'pending'
}

/**
 * Refuses while another Fix, repair or Fix Run holds this target. It is only as good as the title's lock
 * (`lockTitleRequests`), which the caller holds: without it, one could open right after the look.
 */
export async function assertNothingOpen(
  tx: Transaction,
  t: {
    mediaItemId: string;
    scope: FixScope;
    targetArrChildId: number | null;
    seasonNumber: number | null;
    reason: FixRequestReason;
    leftOutEpisodeIds?: readonly number[];
    episodeSeasons?: EpisodeSeasons;
    /** The Fix Run that asks: it is not in its own way. */
    askingRunId?: string;
  },
): Promise<void> {
  // One open fix per (item, scope, child, season): the scope + season keep two
  // different SEASONS of one show from colliding (both carry a null child id).
  const [open] = await tx
    .select({ id: fixRequests.id })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.mediaItemId, t.mediaItemId),
        eq(fixRequests.targetScope, t.scope),
        sql`${fixRequests.targetArrChildId} IS NOT DISTINCT FROM ${t.targetArrChildId}`,
        sql`${fixRequests.targetSeason} IS NOT DISTINCT FROM ${t.seasonNumber}`,
        inArray(fixRequests.status, [...OPEN_FIX_STATUSES]),
        sameWork(t.reason),
      ),
    );
  if (open || (await fixRunInTheWay(tx, t))) {
    throw new FixAlreadyOpenError(`A fix for this ${targetNoun(t.scope)} is already open.`);
  }
  if (t.reason === 'missing_subtitles') return;
  const runSeason = t.reason === 'auto' && t.targetArrChildId !== null ? t.episodeSeasons?.get(t.targetArrChildId) : undefined;
  if ((await openRepairsForFix(tx, t, runSeason)).some((r) => repairHoldsFix(r, t.scope, t.leftOutEpisodeIds ?? []))) {
    throw new FixAlreadyOpenError(`A repair for this ${targetNoun(t.scope)} is already open.`);
  }
  refuseOverlap(await openFixesOfOtherGrain(tx, t.mediaItemId, t), t, t.episodeSeasons);
  if (t.reason !== 'auto' || t.targetArrChildId === null) return;
  // Only a Fix Run asks for more than the episode a Fix names. A spare episode must not be searched for either.
  const { replaces, searches } = await openFixesBeside(tx, t.mediaItemId);
  if (replaces.has(t.targetArrChildId) || (t.askingRunId !== undefined && searches.has(t.targetArrChildId))) {
    throw new FixAlreadyOpenError('A fix that covers this episode is already open.');
  }
}

/**
 * What a Seerr report has to be about for this Fix to answer it (DESIGN-055 D-16). One-press Fix (`auto`) may answer any report about its
 * episode, or about the whole show: whether the person came from it only the page knows. The two named actions answer their own kind. A Fix
 * that asks its own questions links what it always did.
 */
async function issueAbout(tx: Transaction, input: CreateFixRequestInput): Promise<SeerrIssueAbout | undefined> {
  const types = ({ auto: null, wrong_language: [2], missing_subtitles: [3] } as Partial<Record<FixRequestReason, number[] | null>>)[input.reason];
  if (!input.seerrIssueId || input.scope !== 'episode' || input.targetArrChildId == null || types === undefined) return undefined;
  if (types !== null && (await getAppSetting(tx, 'one_press_fix')) !== true) return undefined;
  return { episodeIds: input.fileEpisodeIds ?? [input.targetArrChildId], code: input.targetLabel ?? null, ...(types ? { types } : {}) };
}

/**
 * DESIGN-005 D-09/D-12 — the single writer opening a fix: the fix_requests row
 * (status 'pending', actionsTaken[0] = requester snapshot) and its 'fix_requested'
 * ledger event commit in ONE transaction, BEFORE any *arr call — a crash mid-fix
 * leaves an admin-visible pending row, never a silent half-action.
 *
 * Guards inside the same transaction, under a per-requester advisory lock so parallel
 * submissions can't slip past (R-47): hourly rate limit (admins bypass), one open fix
 * per (media_item_id, target_arr_child_id), kind-specific target validation (D-15),
 * and no fixes on tombstoned items (nothing to fix in the *arr). A second lock, per title, covers two
 * people at once (`lockForNewRequest`).
 */
export async function createFixRequest(
  input: CreateFixRequestInput,
): Promise<CreateFixRequestResult> {
  return inTransaction(input.db, async (tx) => {
    await lockForNewRequest(tx, input);

    let requester: { id: string; email: string | null; displayName: string | null; roleId: string | null } | null = null;
    if (input.requesterId !== null) {
      const [row] = await tx
        .select({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          roleId: users.roleId,
        })
        .from(users)
        .where(eq(users.id, input.requesterId));
      if (!row) {
        throw new NotFoundError(`User ${input.requesterId} not found`);
      }
      requester = row;
    }

    const [item] = await tx
      .select({
        id: mediaItems.id,
        arrKind: mediaItems.arrKind,
        title: mediaItems.title,
        deletedFromArrAt: mediaItems.deletedFromArrAt,
      })
      .from(mediaItems)
      .where(eq(mediaItems.id, input.mediaItemId));
    if (!item) {
      throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
    }
    if (item.deletedFromArrAt !== null) {
      throw new LedgerItemTombstonedError(
        `Media item ${input.mediaItemId} is tombstoned — nothing to fix in the *arr`,
      );
    }

    // D-15 target validation (hierarchy-actions): radarr → the movie ('item'); sonarr →
    // a single 'episode' or a whole 'season'; lidarr → an 'album'. Whole-show/artist
    // are Force-Search-only, so resolveFixTarget rejects them here.
    const { scope, targetChildId, seasonNumber } = resolveFixTarget(item.arrKind, {
      scope: input.scope,
      targetChildId: input.targetArrChildId,
      seasonNumber: input.seasonNumber,
    });
    const targetArrChildId = targetChildId; // fix_requests column name

    if (requester !== null && !input.requesterIsAdmin) {
      // ADR-080 C-03/C-04 — the arr pool draws the REQUESTER'S ROLE budget (admin ⇒ null bypass,
      // else the role's row, else fallback 25). D-17 unchanged: Fix + Force Search share one hourly
      // counter (countRecentFixBudget) so the two actions can't be alternated to dodge the limit.
      const limit = await effectiveMediaActionBudget({ db: tx, roleId: requester.roleId });
      if (limit !== null) {
        const used = await countRecentFixBudget(tx, requester.id);
        if (used >= limit) {
          throw new FixRateLimitError(mediaActionBudgetReachedMessage(limit));
        }
      }
    }

    // A Fix Run replaces the whole file, so nothing may be open on any episode of it.
    const { mediaItemId, reason, leftOutEpisodeIds, episodeSeasons } = input;
    for (const child of new Set([targetArrChildId, ...(input.fileEpisodeIds ?? [])])) {
      await assertNothingOpen(tx, { mediaItemId, scope, targetArrChildId: child, seasonNumber, reason, leftOutEpisodeIds, episodeSeasons });
    }

    const [alsoReplaces, alsoSearches] = [[...(input.alsoReplaces ?? [])], [...(input.alsoSearches ?? [])]];
    const beside = [...alsoReplaces, ...alsoSearches];
    if (beside.length > 0 && (await hasOpenFixRunOn(tx, { mediaItemId, episodeIds: beside, seasonNumber: null }))) {
      throw new FixAlreadyOpenError('Another episode that this fix would touch is being repaired right now. Try again once that is done.');
    }

    const createdSnapshot: FixActionEntry = {
      step: 'created',
      at: new Date().toISOString(),
      requester: requester
        ? { email: requester.email, displayName: requester.displayName }
        : { staffTool: 'repair-guide.ts' },
      ...(alsoReplaces.length > 0 ? { alsoReplaces } : {}),
      ...(alsoSearches.length > 0 ? { alsoSearches } : {}),
    };
    const [fix] = await tx
      .insert(fixRequests)
      .values({
        seerrIssueId: await seerrIssueLinkFor(tx, { seerrIssueId: input.seerrIssueId, mediaItemId: input.mediaItemId, about: await issueAbout(tx, input) }),
        requesterId: input.requesterId,
        mediaItemId: input.mediaItemId,
        targetScope: scope,
        targetArrChildId,
        targetSeason: seasonNumber,
        targetLabel: input.targetLabel ?? null,
        reason: input.reason,
        reasonText: input.reasonText ?? null,
        actionsTaken: [createdSnapshot],
      })
      .returning({ id: fixRequests.id, status: fixRequests.status });
    if (!fix) {
      throw new Error('fix_requests insert returned no row');
    }

    await tx.insert(ledgerEvents).values({
      mediaItemId: input.mediaItemId,
      eventType: 'fix_requested',
      source: 'app',
      occurredAt: new Date(),
      payload: {
        fixRequestId: fix.id,
        reason: input.reason,
        reasonText: input.reasonText ?? null,
        scope,
        targetArrChildId,
        seasonNumber,
        targetLabel: input.targetLabel ?? null,
        requesterId: input.requesterId,
      },
    });

    return { fixRequestId: fix.id, status: fix.status };
  });
}

/**
 * ADR-109 / DESIGN-055 D-09 (PLAN-077 P1) — the guards createFixRequest applies, read-only and before any *arr read:
 * the requester's hourly budget (admins bypass) and one open fix per grain. A guarded Fix and its preview call this
 * BEFORE they plan, because planning may run a live release search across every indexer; a request that would be
 * refused anyway must not cost one. createFixRequest still checks both again under its advisory lock (the
 * authoritative check); this one only refuses early.
 */
export async function assertFixAllowed(input: {
  db?: DbClient;
  /** null: the staff tool, matching createFixRequest's budget and audit convention. */
  requesterId: string | null;
  requesterIsAdmin?: boolean;
  mediaItemId: string;
  scope: FixScope;
  targetArrChildId: number | null;
  seasonNumber: number | null;
  /** Absent: a file repair (a subtitle request is never planned). */
  reason?: FixReason;
  /**
   * Reads the live episode list and, for a season, the queue, only when a Fix of another grain or a repair of an episode in
   * the season is open on the title (OP1563, OP1571). Absent: such a Fix is not checked early, and such a repair refuses.
   */
  arr?: Pick<ArrClientBundle, 'read'>;
  arrItemId?: number;
}): Promise<void> {
  const refuseRepair = (): never => {
    throw new FixAlreadyOpenError(`A repair for this ${targetNoun(input.scope)} is already open.`);
  };
  const { arr, arrItemId } = input;
  const readable = arr !== undefined && arrItemId !== undefined;
  const { others, repairs } = await inTransaction(input.db, async (tx) => {
    if (input.requesterId !== null && !input.requesterIsAdmin) {
      const [requester] = await tx
        .select({ roleId: users.roleId })
        .from(users)
        .where(eq(users.id, input.requesterId));
      if (!requester) throw new NotFoundError(`User ${input.requesterId} not found`);
      const limit = await effectiveMediaActionBudget({ db: tx, roleId: requester.roleId });
      if (limit !== null && (await countRecentFixBudget(tx, input.requesterId)) >= limit) {
        throw new FixRateLimitError(mediaActionBudgetReachedMessage(limit));
      }
    }
    const [open] = await tx
      .select({ id: fixRequests.id })
      .from(fixRequests)
      .where(
        and(
          eq(fixRequests.mediaItemId, input.mediaItemId),
          eq(fixRequests.targetScope, input.scope),
          sql`${fixRequests.targetArrChildId} IS NOT DISTINCT FROM ${input.targetArrChildId}`,
          sql`${fixRequests.targetSeason} IS NOT DISTINCT FROM ${input.seasonNumber}`,
          inArray(fixRequests.status, [...OPEN_FIX_STATUSES]),
          sameWork(input.reason),
        ),
      );
    // A season's plan leaves out what a run holds; its Fix is checked against that when it is recorded.
    if (open || (!(input.scope === 'season' && readable) && (await fixRunInTheWay(tx, input)))) {
      throw new FixAlreadyOpenError(`A fix for this ${targetNoun(input.scope)} is already open.`);
    }
    if (input.reason === 'missing_subtitles') return { others: [], repairs: [] };
    const repairs = await openRepairsForFix(tx, {
      mediaItemId: input.mediaItemId,
      scope: input.scope,
      targetArrChildId: input.targetArrChildId,
      seasonNumber: input.seasonNumber,
    });
    // An episode's repair may be one the season Fix leaves out, which only the live queue can say.
    if (repairs.some((r) => !readable || repairHoldsFix(r, input.scope, r.targetChildIds))) refuseRepair();
    return { others: await openFixesOfOtherGrain(tx, input.mediaItemId, input), repairs };
  });
  if (!readable || (others.length === 0 && repairs.length === 0)) return;
  const episodes = await guardArrCall(`sonarr GET /episode?seriesId=${arrItemId}`, () =>
    arr.read.sonarr.listEpisodes(arrItemId),
  );
  // An episode with a copy in the queue, or being repaired, is left out of a season Fix, so its own open Fix does not hold the season up.
  const files = episodes.map((e) => ({ arrChildId: e.id, episodeFileId: e.episodeFileId ?? null }));
  const leftOut = input.scope === 'season' ? leftOutStates(await readLeftOutCopies({ db: input.db, arr, mediaItemId: input.mediaItemId, seriesId: arrItemId }), files) : new Map();
  if (repairs.some((r) => repairHoldsFix(r, input.scope, [...leftOut.keys()]))) refuseRepair();
  refuseOverlap(
    others,
    { scope: input.scope, targetArrChildId: input.targetArrChildId, seasonNumber: input.seasonNumber, leftOutEpisodeIds: [...leftOut.keys()] },
    new Map(episodes.map((e) => [e.id, e.seasonNumber])),
  );
}

/** The lifecycle steps recordFixAction may land (D-09; 'completed' is completeFixRequests'). */
export type FixTransition = 'actioned' | 'search_triggered' | 'failed';

/** Legal predecessors per transition (Fix Lifecycle, DDD-001 T-43). */
const LEGAL_TRANSITIONS: Record<FixTransition, readonly FixStatus[]> = {
  actioned: ['pending'],
  search_triggered: ['actioned'],
  failed: ['pending', 'actioned'],
};

export interface RecordFixActionInput {
  db?: DbClient;
  fixRequestId: string;
  transition: FixTransition;
  /** Required when transition === 'actioned' (AC-07 blocklist vs AC-08 delete fallback). */
  pathTaken?: FixPath;
  /** Ordered steps to append to actions_taken — raw *arr responses included (AC-07). */
  actions?: FixActionEntry[];
}

export interface RecordFixActionResult {
  status: FixStatus;
}

/**
 * DESIGN-005 D-09/D-12 — the single writer for fix lifecycle steps: one transaction
 * per step updates fix_requests.{status, path_taken, actions_taken} and writes the
 * matching ledger event ('fix_actioned' | 'fix_failed'; the search_triggered step
 * writes no event — LEDGER_EVENT_TYPES has no search marker, the accepted command id
 * lives in actions_taken). Illegal transitions throw InvalidFixTransitionError:
 * 'completed' and 'failed' are terminal — users re-raise rather than retry in place.
 */
export async function recordFixAction(input: RecordFixActionInput): Promise<RecordFixActionResult> {
  if (input.transition === 'actioned' && input.pathTaken === undefined) {
    throw new Error('recordFixAction: pathTaken is required for the actioned transition');
  }
  return inTransaction(input.db, async (tx) => {
    const [fix] = await tx
      .select({
        id: fixRequests.id,
        status: fixRequests.status,
        mediaItemId: fixRequests.mediaItemId,
      })
      .from(fixRequests)
      .where(eq(fixRequests.id, input.fixRequestId))
      .for('update');
    if (!fix) {
      throw new NotFoundError(`Fix request ${input.fixRequestId} not found`);
    }
    if (!LEGAL_TRANSITIONS[input.transition].includes(fix.status)) {
      throw new InvalidFixTransitionError(
        `Fix request ${fix.id} cannot transition '${fix.status}' → '${input.transition}'`,
      );
    }

    const actions = input.actions ?? [];
    await tx
      .update(fixRequests)
      .set({
        status: input.transition,
        ...(input.pathTaken !== undefined ? { pathTaken: input.pathTaken } : {}),
        ...(actions.length > 0
          ? {
              actionsTaken: sql`${fixRequests.actionsTaken} || ${JSON.stringify(actions)}::jsonb`,
            }
          : {}),
        updatedAt: sql`now()`,
      })
      .where(eq(fixRequests.id, fix.id));

    if (input.transition !== 'search_triggered') {
      await tx.insert(ledgerEvents).values({
        mediaItemId: fix.mediaItemId,
        eventType: input.transition === 'actioned' ? 'fix_actioned' : 'fix_failed',
        source: 'app',
        occurredAt: new Date(),
        payload: {
          fixRequestId: fix.id,
          transition: input.transition,
          ...(input.pathTaken !== undefined ? { pathTaken: input.pathTaken } : {}),
        },
      });
    }

    return { status: input.transition };
  });
}

/** Append a follow-through step to the original open Fix without pretending its lifecycle completed. */
export async function appendFixActions(input: {
  db?: DbClient;
  fixRequestId: string;
  actions: FixActionEntry[];
  /** Verified-import follow-through audit only; completed lifecycle is retained. */
  allowCompleted?: boolean;
}): Promise<void> {
  if (input.actions.length === 0) return;
  await inTransaction(input.db, async (tx) => {
    const [row] = await tx.select({ status: fixRequests.status }).from(fixRequests)
      .where(eq(fixRequests.id, input.fixRequestId)).for('update');
    if (!row || (!(OPEN_FIX_STATUSES as readonly string[]).includes(row.status) &&
      !(input.allowCompleted && row.status === 'completed'))) {
      throw new InvalidFixTransitionError('The Fix audit trail is closed');
    }
    await tx.update(fixRequests).set({
      actionsTaken: sql`${fixRequests.actionsTaken} || ${JSON.stringify(input.actions)}::jsonb`,
      updatedAt: sql`now()`,
    }).where(eq(fixRequests.id, input.fixRequestId));
  });
}

export interface CompleteFixRequestsInput {
  db?: DbClient;
  sonarr?: EpisodeFixSearchReader & Pick<SonarrClient, 'listEpisodes' | 'listEpisodeFileReleases'>;
  arrInstanceId?: string;
  asOf?: Date;
}

export interface CompletedFix {
  fixRequestId: string;
  completedEventId: string;
}

function episodeFixTargets(db: DbClient, arrInstanceId?: string, fixRequestId?: string) {
  return db.select({
    id: fixRequests.id,
    mediaItemId: fixRequests.mediaItemId,
    targetArrChildId: fixRequests.targetArrChildId,
    targetScope: fixRequests.targetScope,
    reason: fixRequests.reason,
    pathTaken: fixRequests.pathTaken,
    createdAt: fixRequests.createdAt,
    actionsTaken: fixRequests.actionsTaken,
    arrKind: mediaItems.arrKind,
    arrItemId: mediaItems.arrItemId,
    arrInstanceId: mediaItems.arrInstanceId,
  }).from(fixRequests).innerJoin(mediaItems, eq(mediaItems.id, fixRequests.mediaItemId)).where(and(
    eq(fixRequests.status, 'search_triggered'),
    inArray(fixRequests.reason, [...OBSERVED_EPISODE_FIX_REASONS]),
    eq(fixRequests.targetScope, 'episode'),
    eq(mediaItems.arrKind, 'sonarr'),
    arrInstanceId === undefined ? undefined : eq(mediaItems.arrInstanceId, arrInstanceId),
    fixRequestId === undefined ? undefined : eq(fixRequests.id, fixRequestId),
  ));
}

async function saveEpisodeSearchObservation(db: DbClient, fix: { id: string; mediaItemId: string }, action: FixActionEntry, now: Date) {
  const failed = action.ok === false && !endLeavesFixOpen(action.outcome);
  return inTransaction(db, async (tx) => {
    const [written] = await tx.update(fixRequests).set({
      ...(failed ? { status: 'failed' } : {}),
      actionsTaken: sql`${fixRequests.actionsTaken} || ${JSON.stringify([action])}::jsonb`,
      updatedAt: sql`now()`,
    }).where(and(
      eq(fixRequests.id, fix.id),
      eq(fixRequests.status, 'search_triggered'),
      sql`NOT ${fixRequests.actionsTaken} @> '[{"step":"observe_episode_search"}]'::jsonb`,
    )).returning({ id: fixRequests.id });
    if (written && failed) {
      await tx.insert(ledgerEvents).values({
        mediaItemId: fix.mediaItemId,
        eventType: 'fix_failed',
        source: 'app',
        occurredAt: now,
        payload: { fixRequestId: fix.id, transition: 'failed', reason: action.outcome, message: action.note },
      });
    }
    return written !== undefined;
  });
}

/** Observe a submitted Fix after the web response while Sonarr still has its command message. */
export async function captureEpisodeFixSearch(input: {
  db?: DbClient;
  fixRequestId: string;
  sonarr: EpisodeFixSearchReader;
  onReadError: (operation: string, error: unknown) => void;
  clock?: { now: () => number; wait: (ms: number) => Promise<void> };
}): Promise<void> {
  const db = resolveDb(input.db);
  const clock = input.clock ?? { now: Date.now, wait: (ms: number) => delay(ms) };
  const beganAt = clock.now();
  for (const offset of [1000, 8000, 30_000, 75_000, 150_000]) {
    await clock.wait(Math.max(0, beganAt + offset - clock.now()));
    const [fix] = await episodeFixTargets(db, undefined, input.fixRequestId);
    if (!fix || !isObservedEpisodeFix(fix) || savedEpisodeSearchGrab(fix.actionsTaken)) return;
    const timeout = AbortSignal.timeout(2500);
    const observation = await observeEpisodeFixSearch(
      fix, input.sonarr, new Date(clock.now()), input.onReadError, timeout,
    );
    if (timeout.aborted) {
      input.onReadError('command observation', timeout.reason);
      continue;
    }
    if (observation.outcome === 'delegated') return;
    if (observation.outcome === 'checking' || observation.outcome === 'searching') continue;
    const now = new Date(clock.now());
    await saveEpisodeSearchObservation(db, fix, episodeSearchObservationAction(observation, now, fix.actionsTaken), now);
    return;
  }
}

/** Read Sonarr and the ledger outside DB locks. The final status and audit land in one transaction. */
async function reconcileEpisodeFixSearches(input: CompleteFixRequestsInput, sonarr: NonNullable<CompleteFixRequestsInput['sonarr']>) {
  const db = resolveDb(input.db);
  const targets = await episodeFixTargets(db, input.arrInstanceId ?? 'main');
  const completed: CompletedFix[] = [];
  for (const fix of targets) {
    if (!isObservedEpisodeFix(fix)) continue;
    const now = input.asOf ?? new Date();
    // An end that proved nothing stays as recorded: Sonarr's evidence for a finished search only fades. The Fix is then
    // held, and only the import of its replacement can still complete it (findHeldFixGrab).
    const held = endLeavesFixOpen(savedEpisodeFixSearchOutcome(fix.actionsTaken));
    let grab = savedEpisodeSearchGrab(fix.actionsTaken);
    if (!grab && !held) {
      const observation = await observeEpisodeFixSearch(fix, sonarr, now);
      if (observation.outcome === 'checking' || observation.outcome === 'searching' || observation.outcome === 'delegated') continue;
      const written = await saveEpisodeSearchObservation(db, fix, episodeSearchObservationAction(observation, now, fix.actionsTaken), now);
      if (!written) continue;
      if (observation.outcome === 'grabbed') grab = observation;
      else if (!endLeavesFixOpen(observation.outcome)) continue;
    }
    const [event] = await db.select({ id: ledgerEvents.id, eventType: ledgerEvents.eventType, occurredAt: ledgerEvents.occurredAt, payload: ledgerEvents.payload })
      .from(ledgerEvents).where(and(
        eq(ledgerEvents.mediaItemId, fix.mediaItemId), eq(ledgerEvents.source, 'sonarr'),
        gt(ledgerEvents.occurredAt, grab?.grabbedAt ?? fix.createdAt),
        sql`${ledgerEvents.payload}->>'arrInstanceId' = ${fix.arrInstanceId}`,
        sql`${ledgerEvents.payload}->>'episodeId' = ${String(fix.targetArrChildId)}`,
        sql`${ledgerEvents.payload}->>'seriesId' = ${String(fix.arrItemId)}`,
        grab ? sql`${ledgerEvents.payload}->>'downloadId' = ${grab.downloadId}` : eq(ledgerEvents.eventType, 'imported'),
        sql`((${ledgerEvents.eventType} = 'imported'
          AND ${ledgerEvents.payload}->>'rawEventType' = 'downloadFolderImported'
          AND nullif(btrim(${ledgerEvents.payload}->>'downloadClient'), '') IS NOT NULL
          AND ${ledgerEvents.payload}->>'episodeFileId' IS NOT NULL
          AND ${ledgerEvents.payload}->>'size' IS NOT NULL)
          OR (${ledgerEvents.eventType} = 'download_failed' AND ${ledgerEvents.payload}->>'rawEventType' = 'downloadFailed'))`,
      )).orderBy(
        sql`${ledgerEvents.occurredAt} DESC`,
        sql`CASE WHEN ${ledgerEvents.eventType} = 'imported' THEN 0 ELSE 1 END`,
        ledgerEvents.id,
      ).limit(1);
    if (!event) continue;
    if (!grab) {
      const { downloadId } = event.payload;
      if (typeof downloadId === 'string' && downloadId) grab = await findHeldFixGrab(fix, downloadId, sonarr);
      if (!grab || event.occurredAt <= grab.grabbedAt) continue;
    }
    const grabbedAt = grab.grabbedAt.getTime();
    const failed = event.eventType === 'download_failed';
    const fileId = event.payload.episodeFileId;
    if (!failed) {
      const size = event.payload.size;
      if (typeof fileId !== 'number' || !Number.isSafeInteger(fileId) || fileId <= 0 ||
        typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) continue;
      const episodes = await sonarr.listEpisodes(fix.arrItemId).catch(() => []);
      if (!episodes.some((episode) => episode.id === fix.targetArrChildId && episode.seriesId === fix.arrItemId &&
        episode.hasFile && episode.episodeFileId === fileId)) continue;
      const files = await sonarr.listEpisodeFileReleases(fix.arrItemId).catch(() => []);
      if (!files.some((file) => file.id === fileId && file.seriesId === fix.arrItemId && file.size === size &&
        Date.parse(file.dateAdded ?? '') > grabbedAt)) continue;
    }
    const download = grab;
    const settled = await inTransaction(db, async (tx) => {
      const actions: FixActionEntry[] = [{
        step: 'settle_episode_search', at: now.toISOString(), ok: !failed,
        outcome: failed ? 'download_failed' : 'import_verified', downloadId: download.downloadId,
        eventId: event.id, ...(failed ? {} : { episodeFileId: fileId, size: event.payload.size }),
      }];
      const [written] = await tx.update(fixRequests).set({
        status: failed ? 'failed' : 'completed',
        completedEventId: failed ? null : event.id,
        actionsTaken: sql`${fixRequests.actionsTaken} || ${JSON.stringify(actions)}::jsonb`,
        updatedAt: sql`now()`,
      }).where(and(eq(fixRequests.id, fix.id), eq(fixRequests.status, 'search_triggered'))).returning({ id: fixRequests.id });
      if (!written) return false;
      await tx.insert(ledgerEvents).values({
        mediaItemId: fix.mediaItemId,
        eventType: failed ? 'fix_failed' : 'fix_completed',
        source: 'app',
        occurredAt: now,
        payload: { fixRequestId: fix.id, grabHistoryId: download.grabHistoryId,
          ...(failed ? { reason: 'download_failed', downloadFailedEventId: event.id, message: episodeFixSearchEnd('download_failed', []).message }
            : { completedEventId: event.id, episodeFileId: fileId }) },
      });
      return true;
    });
    if (settled && !failed) completed.push({ fixRequestId: fix.id, completedEventId: event.id });
  }
  return completed;
}

/**
 * DESIGN-005 D-09/D-12 — the matcher writer invoked by sync after import ingestion
 * (asynchronous by design — ADR-007 C-06): every 'search_triggered' fix whose target
 * has a later 'imported' ledger event (same media_item_id; child match via
 * payload.episodeId/payload.albumId for sonarr/lidarr, any import for radarr) flips
 * to 'completed', links completed_event_id, and writes a 'fix_completed' event — all
 * in one transaction.
 *
 * ADR-016 / D-19: subtitle fixes (path_taken 'bazarr_subtitle') are EXCLUDED — Bazarr
 * downloads subtitles, producing no 'imported' event, so an UNRELATED later import on the
 * same item (a normal re-grab of another file) must not spuriously flip the subtitle fix
 * to completed. They rest at 'search_triggered' (fire-and-forget).
 */
export async function completeFixRequests(
  input: CompleteFixRequestsInput = {},
): Promise<{ completed: CompletedFix[] }> {
  const verified = input.sonarr ? await reconcileEpisodeFixSearches(input, input.sonarr) : [];
  return inTransaction(input.db, async (tx) => {
    const open = await tx
      .select({
        id: fixRequests.id,
        mediaItemId: fixRequests.mediaItemId,
        targetArrChildId: fixRequests.targetArrChildId,
        targetScope: fixRequests.targetScope,
        createdAt: fixRequests.createdAt,
        reason: fixRequests.reason,
        pathTaken: fixRequests.pathTaken,
        actionsTaken: fixRequests.actionsTaken,
        arrKind: mediaItems.arrKind,
        arrItemId: mediaItems.arrItemId,
      })
      .from(fixRequests)
      .innerJoin(mediaItems, eq(mediaItems.id, fixRequests.mediaItemId))
      .where(
        and(
          eq(fixRequests.status, 'search_triggered'),
          sql`${fixRequests.pathTaken} IS DISTINCT FROM 'bazarr_subtitle'`,
        ),
      )
      .for('update', { of: fixRequests });

    const completed = verified;
    for (const fix of open) {
      if (isObservedEpisodeFix(fix)) continue;
      const matchedEventIds: string[] = [];
      let replacementIds: number[] | null = null;
      if (fix.reason === 'wrong_content' && fix.pathTaken === 'delete_search' &&
        fix.actionsTaken.some(a => a.step === 'wrong_content_replace')) {
        const carries = await tx.select().from(watchCarries).where(and(eq(watchCarries.mediaItemId, fix.mediaItemId),
          eq(watchCarries.kind, 'wrong_content')));
        const linked = carries.filter(c => c.detail.fixRequestId === fix.id);
        const carry = linked.length === 1 ? linked[0]! : null;
        const deletion = carry?.detail.wrongContentDeletion as { version?: number; grabStarted?: boolean; files?: Array<{
          id?: number; name?: string; size?: number; episodeIds?: number[] }> } | undefined;
        if (!carry || carry.status !== 'verified' || deletion?.version !== 1 || deletion.grabStarted !== true ||
          !Array.isArray(deletion.files) || !deletion.files.length || (Array.isArray(carry.scope.pendingDeletes) && carry.scope.pendingDeletes.length)) continue;
        if (deletion.files.some(f => !f || !Number.isInteger(f.id) || (f.id ?? 0) <= 0 || typeof f.name !== 'string' || !f.name ||
          typeof f.size !== 'number' || f.size <= 0 || !Array.isArray(f.episodeIds) || !f.episodeIds.length ||
          f.episodeIds.some(n => !Number.isInteger(n) || n <= 0))) continue;
        replacementIds = deletion.files.flatMap(f => f.episodeIds!);
        const [item] = await tx.select({ arrKind: mediaItems.arrKind, arrItemId: mediaItems.arrItemId }).from(mediaItems)
          .where(eq(mediaItems.id, fix.mediaItemId));
        if (!item || item.arrKind !== 'sonarr' || item.arrItemId !== carry.seriesId ||
          !replacementIds.includes(fix.targetArrChildId ?? -1) || new Set(replacementIds).size !== replacementIds.length) continue;
        for (const episodeId of replacementIds) {
          const [event] = await tx.select({ id: ledgerEvents.id }).from(ledgerEvents).where(and(
            eq(ledgerEvents.mediaItemId, fix.mediaItemId), eq(ledgerEvents.eventType, 'imported'),
            gte(ledgerEvents.occurredAt, fix.createdAt), sql`${ledgerEvents.payload}->>'episodeId' = ${String(episodeId)}`))
            .orderBy(ledgerEvents.occurredAt).limit(1);
          if (event) matchedEventIds.push(event.id);
        }
        if (matchedEventIds.length !== replacementIds.length) continue;
      }
      // A season Fix's own work never includes an episode it left out, whose copy was already coming (OP1563).
      // Nor does it include another episode of a download it marked, searched for too or not (OP1572).
      const leftOut = [...leftOutEpisodeIds(fix.actionsTaken), ...otherEpisodeIds(fix.actionsTaken)].map(String);
      const childMatch =
        fix.targetArrChildId === null
          ? leftOut.length > 0
            ? notInArray(sql`coalesce(${ledgerEvents.payload}->>'episodeId', '')`, leftOut)
            : sql`true`
          : sql`(${ledgerEvents.payload}->>'episodeId' = ${String(fix.targetArrChildId)}
              OR ${ledgerEvents.payload}->>'albumId' = ${String(fix.targetArrChildId)})`;
      const [ordinaryEvent] = replacementIds ? [] : await tx
        .select({ id: ledgerEvents.id })
        .from(ledgerEvents)
        .where(
          and(
            eq(ledgerEvents.mediaItemId, fix.mediaItemId),
            eq(ledgerEvents.eventType, 'imported'),
            gte(ledgerEvents.occurredAt, fix.createdAt),
            childMatch,
          ),
        )
        .orderBy(ledgerEvents.occurredAt)
        .limit(1);
      const event = replacementIds ? { id: matchedEventIds[0]! } : ordinaryEvent;
      if (!event) continue;

      await tx
        .update(fixRequests)
        .set({ status: 'completed', completedEventId: event.id, updatedAt: sql`now()` })
        .where(eq(fixRequests.id, fix.id));
      await tx.insert(ledgerEvents).values({
        mediaItemId: fix.mediaItemId,
        eventType: 'fix_completed',
        source: 'app',
        occurredAt: new Date(),
        payload: { fixRequestId: fix.id, completedEventId: event.id,
          ...(replacementIds ? { targetEpisodeIds: replacementIds, completedEventIds: matchedEventIds } : {}) },
      });
      completed.push({ fixRequestId: fix.id, completedEventId: event.id });
    }

    return { completed };
  });
}

export interface ExpireStaleFixRequestsInput {
  db?: DbClient;
  /** Override the age horizon (tests); default FIX_TIMEOUT_HORIZON_MS (48h, env-tunable). */
  horizonMs?: number;
  /** Reference "now" for the cutoff (tests/replay); default the DB clock. */
  asOf?: Date;
}

export interface TimedOutFix {
  fixRequestId: string;
}

/**
 * The never-stuck safety net (runs in the sync cron path alongside completeFixRequests). Any fix
 * still in an OPEN status (pending / actioned / search_triggered) older than the horizon closes to
 * the terminal 'timed_out' with an actions_taken audit note. A confirmed Sonarr episode search
 * download with no verified import also gets a reason in its History. This is the
 * ONLY lifecycle path that closes a bazarr_subtitle fix: it is fire-and-forget (completeFixRequests
 * excludes it — no 'imported' event ever lands), so without a timeout it would hold the
 * one-open-fix-per-target lock forever. 'timed_out' is NOT an OPEN status, so the block releases.
 * Anchored on created_at (updated_at only advances on a lifecycle transition, which stops at
 * search_triggered, so it can't distinguish a live download); 48h is well beyond any real import.
 */
export async function expireStaleFixRequests(
  input: ExpireStaleFixRequestsInput = {},
): Promise<{ timedOut: TimedOutFix[] }> {
  const horizonMs = input.horizonMs ?? FIX_TIMEOUT_HORIZON_MS;
  const horizonHours = Math.max(1, Math.round(horizonMs / 3_600_000));
  const ref = input.asOf ? sql`${input.asOf.toISOString()}::timestamptz` : sql`now()`;
  return inTransaction(input.db, async (tx) => {
    const stale = await tx
      .select({ id: fixRequests.id, mediaItemId: fixRequests.mediaItemId, actionsTaken: fixRequests.actionsTaken })
      .from(fixRequests)
      .where(
        and(
          inArray(fixRequests.status, [...OPEN_FIX_STATUSES]),
          sql`${fixRequests.createdAt} < ${ref} - (interval '1 millisecond' * ${horizonMs})`,
          // An open Fix Run has its own deadline, and may still have to delete or rename a file (DESIGN-055 D-16).
          notExists(
            tx
              .select({ id: episodeFixRuns.id })
              .from(episodeFixRuns)
              .where(and(eq(episodeFixRuns.fixRequestId, fixRequests.id), isNull(episodeFixRuns.finishedAt))),
          ),
        ),
      )
      .for('update');

    const timedOut: TimedOutFix[] = [];
    for (const fix of stale) {
      const grab = savedEpisodeSearchGrab(fix.actionsTaken);
      const unproved = savedEpisodeFixSearchEnd(fix.actionsTaken, 'timed_out');
      const note: FixActionEntry = {
        step: 'timed_out',
        at: new Date().toISOString(),
        note: `auto-closed after ${horizonHours}h with no confirmed import`,
        ...(grab ? { ok: false, outcome: 'import_unconfirmed', note: episodeFixSearchEnd('import_unconfirmed', []).message } : {}),
      };
      await tx
        .update(fixRequests)
        .set({
          status: 'timed_out',
          actionsTaken: sql`${fixRequests.actionsTaken} || ${JSON.stringify([note])}::jsonb`,
          updatedAt: sql`now()`,
        })
        .where(eq(fixRequests.id, fix.id));
      if (grab) {
        await tx.insert(ledgerEvents).values({
          mediaItemId: fix.mediaItemId,
          eventType: 'fix_failed',
          source: 'app',
          occurredAt: new Date(note.at),
          payload: { fixRequestId: fix.id, reason: note.outcome, message: note.note, grabHistoryId: grab.grabHistoryId },
        });
      } else if (unproved) {
        await tx.insert(ledgerEvents).values({
          mediaItemId: fix.mediaItemId,
          eventType: 'fix_failed',
          source: 'app',
          occurredAt: new Date(note.at),
          payload: { fixRequestId: fix.id, reason: savedEpisodeFixSearchOutcome(fix.actionsTaken), message: unproved.message },
        });
      }
      timedOut.push({ fixRequestId: fix.id });
    }
    return { timedOut };
  });
}

export interface CloseFixManuallyInput {
  db?: DbClient;
  fixRequestId: string;
  /** The actor closing the fix — must be the requester or an admin (else NOT_FOUND, no leak). */
  actorId: string;
  actorIsAdmin?: boolean;
}

/**
 * The manual unblock (fix.close) — cheap insurance when a fix is stuck open but the requester or an
 * admin knows it is done/abandoned. Closes an OPEN fix to the terminal 'closed_manually' with an
 * actions_taken audit note (actor + timestamp). Own-fix or admin only; a non-owner gets NOT_FOUND
 * (never reveal another member's fix). An already-terminal fix throws InvalidFixTransitionError.
 * Like 'timed_out', 'closed_manually' is not an OPEN status, so it releases the one-open-fix block.
 */
export async function closeFixManually(
  input: CloseFixManuallyInput,
): Promise<{ status: FixStatus }> {
  return inTransaction(input.db, async (tx) => {
    const [fix] = await tx
      .select({
        id: fixRequests.id,
        status: fixRequests.status,
        requesterId: fixRequests.requesterId,
      })
      .from(fixRequests)
      .where(eq(fixRequests.id, input.fixRequestId))
      .for('update');
    if (!fix) {
      throw new NotFoundError(`Fix request ${input.fixRequestId} not found`);
    }
    // Own-fix or admin. Non-owners get NOT_FOUND (mirrors computeFixProgress — no leak).
    if (fix.requesterId !== input.actorId && !input.actorIsAdmin) {
      throw new NotFoundError(`Fix request ${input.fixRequestId} not found`);
    }
    if (!(OPEN_FIX_STATUSES as readonly string[]).includes(fix.status)) {
      throw new InvalidFixTransitionError(
        `Fix request ${fix.id} is already '${fix.status}' — nothing to close`,
      );
    }

    const note: FixActionEntry = {
      step: 'closed_manually',
      at: new Date().toISOString(),
      by: input.actorId,
      priorStatus: fix.status,
    };
    await tx
      .update(fixRequests)
      .set({
        status: 'closed_manually',
        actionsTaken: sql`${fixRequests.actionsTaken} || ${JSON.stringify([note])}::jsonb`,
        updatedAt: sql`now()`,
      })
      .where(eq(fixRequests.id, fix.id));
    return { status: 'closed_manually' };
  });
}
