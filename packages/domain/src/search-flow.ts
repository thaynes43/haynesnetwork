// DESIGN-005 D-17 — Force Search orchestrator (ADR-008 sanctioned write: search only).
// Missing content is "not broken, just missing", so this path triggers ONLY the owning
// *arr's search command — never history/failed, never a file delete, no reason. Steps:
//
//   1. validate item (exists, not tombstoned) + resolve the live child label if a
//      sonarr episode / lidarr album target was given (read-only);
//   2. recordSearchRequest — the audited 'search_requested' ledger event, committed
//      under the shared per-requester hourly budget BEFORE the *arr call (D-07/D-17);
//   3. POST /command (EpisodeSearch | SeriesSearch | MoviesSearch | AlbumSearch).
//
// ADR-109 C-05 / DESIGN-055 D-07 (PLAN-077 P2): with the `import_check` remedy on, a Force Search on one episode or one
// movie reads the queue first (queue-aware-search.ts): nothing queued searches as above; a download on its way sends
// nothing; a stuck one gets the Import Check (an import is a Repair Request); a failed or defective one is removed with
// blocklist and searched once. The bulk collection search stays search-only (`searchOnly`).
//
// OP1563: a Force Search on a season or a whole show reads the queue first too (rollup-search.ts). Nothing of it queued
// sends SeasonSearch or SeriesSearch as above; otherwise only what has no copy yet is searched, and nothing when all has.
// The episodes an open Fix Run holds are left out the same way, whether or not its download is in the queue (DESIGN-055 D-16).
//
// Lives in packages/domain so @hnet/arr/write stays confined here (D-12/D-18 guard).
import { mediaItems, type DbClient } from '@hnet/db';
import { eq } from 'drizzle-orm';
import { ArrError } from '@hnet/arr';
import { ArrUpstreamError, LedgerItemTombstonedError, NotFoundError } from './errors';
import { resolveDb } from './db-client';
import { recordSearchRequest } from './search-requests';
import { type ArrClientBundle } from './arr-clients';
import { listMediaChildren } from './media-children';
import { resolveSearchTarget, type SearchScope } from './action-scope';
import { consoleDomainLogger } from './domain-logger';
import { episodeBeingRepaired, planRollupSearch, sendRollupSearch, type RollupSearch, type SearchLeftOutEpisode, type UnplacedDownload } from './rollup-search';
import { hasOpenFixRunOn } from './episode-fix-holds';
import type { QueuedCopies } from './queued-copies';
import { getRepairGuideRemedies } from './repair-guide-settings';
import { queueAwareEligible, runQueueAwareForceSearch, type ForceSearchDownload, type ForceSearchOutcome, type FreedFix } from './queue-aware-search';

export interface RunForceSearchInput {
  /** PLAN-077 P7 — the Seerr issue the guide was opened from (kept only when it is open and on this title). */
  seerrIssueId?: number | null;
  db?: DbClient;
  arr: ArrClientBundle;
  requesterId: string;
  /** Admins bypass the shared hourly budget (D-17). */
  requesterIsAdmin?: boolean;
  mediaItemId: string;
  /**
   * The roll-up scope (media-hierarchy actions): radarr 'item'; sonarr 'show' |
   * 'season' | 'episode'; lidarr 'artist' | 'album'. Omitted ⇒ the legacy default.
   */
  scope?: SearchScope;
  /** Episode id (sonarr) / album id (lidarr) — for the 'episode'/'album' scopes. */
  targetChildId?: number;
  /** Sonarr season number — for the 'season' scope. */
  seasonNumber?: number;
  /**
   * ADR-109 C-05 / DESIGN-055 D-07 (PLAN-077 P2) — the queue-aware plan the person confirmed (`fix.searchPlan`'s digest)
   * and, for "Import this download onto...", the episode they chose. An import or a removal needs it.
   */
  confirm?: { digest: string; ontoEpisodeId?: number } | null;
  /**
   * Search only, never queue-aware (the bulk collection search: a press there confirms "search these", not an import
   * or a removal it never showed).
   */
  searchOnly?: boolean;
  /**
   * With `searchOnly`: the show's copies in a queue read once for the whole collection, and its episodes being repaired. They
   * are left out (OP1571).
   */
  copies?: QueuedCopies;
  /** Called once the search is on record (`search_requested`, one unit of the budget), before it is sent (OP1571). */
  onRecorded?: () => void;
  /** How long a queue-aware import waits for the ManualImport command (tests shorten it). */
  commandWait?: { timeoutMs: number; intervalMs: number };
}

export interface RunForceSearchResult {
  /**
   * What the press did (DESIGN-055 D-07): `searched` (today's search), `on_its_way` (something is already
   * downloading; nothing sent), `imported` / `importing` (a stuck download was imported, or is being), or
   * `removed_and_searched` (a failed or defective download was removed with blocklist, then one search).
   */
  outcome: ForceSearchOutcome;
  /** The `search_requested` event, when the press searched. */
  eventId: string | null;
  /** The Repair Request, when the press imported. */
  repairRequestId: string | null;
  /** The existing Fix, when its owned download was continued without creating a Repair Request. */
  fixRequestId: string | null;
  targetLabel: string | null;
  /** The *arr command that was accepted, e.g. 'EpisodeSearch' or 'ManualImport' — surfaced to the UI. */
  commandName: string | null;
  /** On its way: the download that is already there (DESIGN-055 D-07, OP1559). */
  download?: ForceSearchDownload | null;
  /** Season or show: the episodes with a copy in the queue or being repaired, which were not searched (OP1563). */
  leftOut?: SearchLeftOutEpisode[];
  /** Season or show: the seasons with a copy, by label, where only missing episodes are searched for (OP1563). */
  missingOnly?: string[];
  /** Season or show: in those, the episodes an open season Fix is for are searched too, on disk or not (OP1563). */
  fixing?: boolean;
  /** Season or show: the seasons whose search failed, by label, when another one was sent (OP1563). */
  failed?: string[];
  /** Season or show: what was not searched because a queued download there names no episode (OP1563). */
  unplaced?: UnplacedDownload[];
}

export async function runForceSearch(input: RunForceSearchInput): Promise<RunForceSearchResult> {
  const db = resolveDb(input.db);
  let rollup: RollupSearch | null = null;
  if (!input.searchOnly || input.copies) {
    const [row] = await db
      .select({
        id: mediaItems.id,
        arrKind: mediaItems.arrKind,
        arrItemId: mediaItems.arrItemId,
        title: mediaItems.title,
        deletedFromArrAt: mediaItems.deletedFromArrAt,
      })
      .from(mediaItems)
      .where(eq(mediaItems.id, input.mediaItemId));
    if (row) {
      const resolved = resolveSearchTarget(row.arrKind, {
        scope: input.scope,
        targetChildId: input.targetChildId,
        seasonNumber: input.seasonNumber,
      });
      if (
        !input.searchOnly &&
        queueAwareEligible({
          arrKind: row.arrKind,
          scope: resolved.scope,
          targetChildId: resolved.targetChildId,
          importCheckOn: (await getRepairGuideRemedies(db)).import_check,
        })
      ) {
        return runQueueAwareForceSearch(input, (opts) => searchOnce(input, opts));
      }
      // The queue-aware search refuses for a held episode itself; without it nothing else would.
      if (
        row.arrKind === 'sonarr' &&
        resolved.scope === 'episode' &&
        resolved.targetChildId !== null &&
        (await hasOpenFixRunOn(db, { mediaItemId: row.id, episodeIds: [resolved.targetChildId], seasonNumber: null }))
      ) {
        throw episodeBeingRepaired();
      }
      if (row.arrKind === 'sonarr' && row.deletedFromArrAt === null && (resolved.scope === 'season' || resolved.scope === 'show')) {
        rollup = await planRollupSearch({ db: input.db, arr: input.arr, item: row, seasonNumber: resolved.seasonNumber, copies: input.copies });
      }
      if (rollup && rollup.episodes.length === 0 && rollup.seasons.length === 0) {
        // Nothing left to search: nothing is sent, so nothing is recorded and no budget is used. `leftOut` says why, also for
        // episodes that are being repaired.
        const { leftOut, unplaced } = rollup;
        return {
          outcome: [...leftOut, ...unplaced].some((e) => e.state === 'stopped') ? 'stopped' : 'on_its_way',
          eventId: null,
          repairRequestId: null,
          fixRequestId: null,
          targetLabel: resolved.seasonNumber === null ? row.title : `Season ${resolved.seasonNumber}`,
          commandName: null,
          ...foundThere(rollup),
        };
      }
    }
  }
  const r = await searchOnce(input, { rollup });
  return {
    outcome: 'searched',
    eventId: r.eventId,
    repairRequestId: null,
    fixRequestId: null,
    targetLabel: r.targetLabel,
    commandName: r.commandName,
    ...(rollup
      ? {
          ...foundThere(rollup),
          ...(r.failedSeasons?.length ? { failed: r.failedSeasons.map((n) => `Season ${n}`) } : {}),
        }
      : {}),
  };
}

/** What a season's or show's plan tells the person, whether or not anything was sent. */
const foundThere = (rollup: RollupSearch): Pick<RunForceSearchResult, 'leftOut' | 'unplaced' | 'missingOnly' | 'fixing'> => ({
  leftOut: rollup.leftOut,
  unplaced: rollup.unplaced,
  ...(rollup.missingOnly.length ? { missingOnly: rollup.missingOnly.map((n) => `Season ${n}`) } : {}),
  ...(rollup.fixing ? { fixing: true } : {}),
});

/**
 * Today's Force Search (DESIGN-005 D-17): the audited `search_requested` event, then the search command. A queue-aware
 * removal (D-07) rides in the same event and runs between the two (`beforeSearch`), so it is audited before any call.
 */
async function searchOnce(
  input: RunForceSearchInput,
  opts: {
    queueRemoval?: { downloadId: string | null; title: string | null; why: 'failed' | 'defect'; alsoSearch?: FreedFix[] } | null;
    beforeSearch?: (eventId: string) => Promise<void>;
    rollup?: RollupSearch | null;
  },
): Promise<{ eventId: string; targetLabel: string | null; commandName: string; failedSeasons?: number[] }> {
  const db = resolveDb(input.db);
  const [item] = await db
    .select({
      id: mediaItems.id,
      arrKind: mediaItems.arrKind,
      arrItemId: mediaItems.arrItemId,
      title: mediaItems.title,
      deletedFromArrAt: mediaItems.deletedFromArrAt,
    })
    .from(mediaItems)
    .where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (item.deletedFromArrAt !== null) {
    throw new LedgerItemTombstonedError(
      `Media item ${input.mediaItemId} is tombstoned — nothing to search in the *arr`,
    );
  }

  const kind = item.arrKind;
  // Validate the (kind, scope, child, season) tuple up front — a bad combo aborts
  // BEFORE the audit row (nothing promised yet). Kind/scope mismatches throw here.
  const { scope, targetChildId, seasonNumber } = resolveSearchTarget(kind, {
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });

  // Resolve the display label per scope (child labels come from the D-06 live children;
  // a read failure here still precedes the audit row). Whole-show/artist use the title.
  let targetLabel: string | null = null;
  if (scope === 'episode' || scope === 'album') {
    const children = await listMediaChildren({ db: input.db, arr: input.arr, mediaItemId: item.id });
    const child = children.find((c) => c.arrChildId === targetChildId);
    if (!child) {
      throw new NotFoundError(
        `${kind} ${scope} ${targetChildId} not found on live item ${item.arrItemId}`,
      );
    }
    targetLabel = child.label;
  } else if (scope === 'season') {
    targetLabel = `Season ${seasonNumber}`;
  } else if (scope === 'show' || scope === 'artist') {
    targetLabel = item.title;
  }

  // D-17: audit event commits (budget-checked, attributed) before the *arr call.
  const { eventId } = await recordSearchRequest({
    db: input.db,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope,
    targetArrChildId: targetChildId,
    seasonNumber,
    targetLabel,
    queueRemoval: opts.queueRemoval ?? null,
    rollup: opts.rollup ?? null,
  });
  input.onRecorded?.();

  // DESIGN-055 D-07: a failed or defective download is removed (with blocklist, skipRedownload) before the one search.
  if (opts.beforeSearch) await opts.beforeSearch(eventId);

  // Search only — no mark-failed, no delete (ADR-008: this is the whole point).
  try {
    const write = input.arr.write;
    if (opts.rollup) {
      const { commandName, failedSeasons, error } = await sendRollupSearch(write.sonarr, item.arrItemId, opts.rollup);
      if (error) {
        const code = (error as { code?: string }).code ?? 'NETWORK_ERROR';
        consoleDomainLogger.warn('[force-search] search_failed', { eventId, failedSeasons, nothingSent: commandName === null, code });
      }
      if (commandName === null) throw new ArrUpstreamError(error?.message ?? 'force-search command failed', { cause: error });
      return { eventId, targetLabel, commandName, failedSeasons };
    }
    const command =
      scope === 'episode'
        ? await write.sonarr.searchEpisodes([targetChildId!])
        : scope === 'season'
          ? await write.sonarr.searchSeason(item.arrItemId, seasonNumber!)
          : scope === 'show'
            ? await write.sonarr.searchSeries(item.arrItemId)
            : scope === 'album'
              ? await write.lidarr.searchAlbums([targetChildId!])
              : scope === 'artist'
                ? await write.lidarr.searchArtist(item.arrItemId)
                : await write.radarr.searchMovies([item.arrItemId]); // 'item'
    return { eventId, targetLabel, commandName: command.name };
  } catch (err) {
    if (err instanceof ArrError) {
      throw new ArrUpstreamError(
        err instanceof Error ? err.message : 'force-search command failed',
        { cause: err },
      );
    }
    throw err;
  }
}
