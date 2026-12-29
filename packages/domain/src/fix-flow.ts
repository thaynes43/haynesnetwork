// DESIGN-005 D-15 — the Fix flow orchestrator (ADR-007, AC-07/AC-08). Lives in
// packages/domain so the mutating *arr surface (@hnet/arr/write) stays confined to
// this package (D-12/D-18 guard). Sequence:
//
//   1. validate item + resolve the live child target/label (read-only lookups);
//   2. createFixRequest — pending row + 'fix_requested' event in ONE tx, BEFORE any
//      mutating *arr call (a crash mid-fix leaves an admin-visible pending row);
//   3. resolve the latest grab from LIVE *arr history;
//   4. primary path (AC-07): POST history/failed/{grabId} (blocklist) — or the
//      fallback (AC-08): delete the file(s) — then recordFixAction → 'actioned';
//   5. POST /command (EpisodeSearch | MoviesSearch | AlbumSearch) → 'search_triggered'.
//      D-25 (ADR-098 principle, issue #646): exactly one search per Fix. `history/failed`
//      cannot pass `skipRedownload`, so when the *arr's own Redownload Failed will search
//      after the mark (read from GET /config/downloadclient before it), the Fix sends no
//      search command of its own and records the skip.
//
// Every step's outcome (endpoint, status, response ids) is appended to
// fix_requests.actions_taken; any *arr failure lands 'failed' + a 'fix_failed' event
// and re-throws as ArrUpstreamError (D-17).
import {
  mediaItems,
  type ArrKind,
  type DbClient,
  type FixPath,
  type FixReason,
  type FixStatus,
} from '@hnet/db';
import type { FixActionEntry } from '@hnet/db';
import { eq } from 'drizzle-orm';
import {
  ArrError,
  ArrHttpError,
  LIDARR_GRABBED_EVENT_TYPE,
} from '@hnet/arr';
import {
  ArrUpstreamError,
  FixPlanChangedError,
  FixRefusedError,
  LedgerItemTombstonedError,
  NotFoundError,
  SubtitleFixUnsupportedError,
} from './errors';
import { getRepairGuideRemedies, type RepairGuideRemedies } from './repair-guide-settings';
import {
  assertEpisodeFixSafe,
  assertNoCopyOnItsWay,
  forgetReleaseLists,
  planApplies,
  planFixWithEpisodes,
  refuseStuckForOthers,
  seasonPlanTouches,
  type FixPlan,
  type PlanReplacement,
} from './fix-plan';
import {
  episodesHeldBy,
  heldPacksRefusal,
  leftOutStates,
  needsRedownloadSetting,
  readLeftOutCopies,
  readQueuedCopies,
  refuseUnplacedCopy,
  restOfDownload,
  seasonCopiesRefusal,
  withJustGrabbed,
  type PackStuck,
  type QueuedCopies,
} from './queued-copies';
import { languagePlanApplies, readLanguagePlan } from './language-replace';
import { languageVerdict, readFileAudio } from './language-check';
import {
  arrSearchesAfterMarkFailed,
  audioLanguageName,
  fileGrab,
  noMarkNote,
  type FileGrab,
  type LeftOutEpisode,
} from './fix-guards';
import { resolveDb } from './db-client';
import { assertFixAllowed, createFixRequest, recordFixAction, type EpisodeSeasons } from './fix-requests';
import { arrApiBasePath, type ArrClientBundle } from './arr-clients';
import type { ArrDownloadClientConfig } from '@hnet/arr';
import { guardArrCall, hasAired, listMediaChildren, type MediaChildTarget } from './media-children';
import { resolveFixTarget, type FixScope, type SearchScope } from './action-scope';

export interface RunFixRequestInput {
  /** PLAN-077 P7 — the Seerr issue the guide was opened from (kept only when it is open and on this title). */
  seerrIssueId?: number | null;
  db?: DbClient;
  arr: ArrClientBundle;
  /** null: the in-cluster staff tool, audited by createFixRequest; public API callers always pass their user id. */
  requesterId: string | null;
  /** Admins bypass the hourly rate limit (D-09). */
  requesterIsAdmin?: boolean;
  mediaItemId: string;
  /**
   * The fix scope (media-hierarchy actions): radarr 'item'; sonarr 'season' | 'episode';
   * lidarr 'album'. Omitted ⇒ the legacy default (radarr item / sonarr episode / lidarr
   * album). Whole-show/artist are Force-Search-only (D-15) — resolveFixTarget rejects
   * them here (widened to SearchScope only so the caller's union flows through cleanly).
   */
  scope?: SearchScope;
  /** Episode id (sonarr) / album id (lidarr); absent for radarr / a season (domain-validated). */
  targetChildId?: number;
  /** Sonarr season number — for the 'season' scope. */
  seasonNumber?: number;
  reason: FixReason;
  reasonText?: string;
  /**
   * ADR-109 / DESIGN-055 D-09 (PLAN-077 P1) — the Repair Guide's choices. Each is read only while its remedy is on
   * (`repair_guide_remedies`); with every remedy off the Fix runs exactly as before.
   * - `episodeIds`: season guard, the episodes the person marked wrong (absent ⇒ every on-disk episode);
   * - `replaceFile`: season guard, replace just this episode's file instead of blocking the pack that holds it;
   * - `blockWholePack`: season guard, the person saw the other episodes a pack blocklist costs and chose it anyway;
   * - `wantedLanguage`: language check, the audio language the person wanted (ISO 639-2, e.g. `eng`);
   * - `planDigest`: the digest of the plan the person confirmed; a different plan now is refused, not run.
   */
  episodeIds?: number[];
  replaceFile?: boolean;
  blockWholePack?: boolean;
  wantedLanguage?: string;
  planDigest?: string;
}

export interface RunFixRequestResult {
  id: string;
  status: FixStatus;
  pathTaken: FixPath;
  targetLabel: string | null;
  /** What the Fix did before it searched, for the result's first line. Absent on a subtitle request. */
  grabBlocked?: boolean;
  fileRemoved?: boolean;
  /**
   * DESIGN-055 D-08 rule 4 (PLAN-077 P6) — the Language Replace sent this release to download (its name). Absent on every
   * other path, and null when the grab failed and the Fix fell back to a search.
   */
  grabbedRelease?: string | null;
  /** With that fallback search only: the old release is not blocked, so the search can pick it again (OP1559). */
  mayFindOldRelease?: boolean;
  /** Season Fix: the episodes left out, because a copy of each is in the download queue (OP1563). */
  leftOut?: LeftOutEpisode[];
  /** Season Fix: episodes searched without blocking their pack, which also holds a left-out episode. */
  packKept?: string[];
  /** `packKept`: at least one of those left-out episodes is being repaired (DESIGN-055 D-16). */
  packKeptForRepair?: true;
  /** Other missing episodes of a blocked download, whose copy there was stuck: searched for too (OP1572). */
  alsoSearched?: string[];
  /** Those of them whose search could not be sent. */
  notAlsoSearched?: string[];
  /** Such episodes that are not searched for, because they are not monitored or have not aired. */
  packNotSearched?: string[];
}

const nowIso = () => new Date().toISOString();

function stepOk(
  step: string,
  endpoint: string,
  extra: Record<string, unknown> = {},
): FixActionEntry {
  return { step, endpoint, ok: true, at: nowIso(), ...extra };
}

function stepFailed(step: string, endpoint: string, err: unknown): FixActionEntry {
  return {
    step,
    endpoint,
    ok: false,
    at: nowIso(),
    ...(err instanceof ArrHttpError ? { status: err.status } : {}),
    error: err instanceof Error ? err.message : String(err),
  };
}

/** D-25 — the audit step for the Redownload Failed read. */
function redownloadEntry(
  base: string,
  config: ArrDownloadClientConfig,
  extra: Record<string, unknown>,
): FixActionEntry {
  return stepOk('redownload_check', `GET ${base}/config/downloadclient`, {
    autoRedownloadFailed: config.autoRedownloadFailed,
    ...(config.autoRedownloadFailedFromInteractiveSearch !== undefined
      ? { autoRedownloadFailedFromInteractiveSearch: config.autoRedownloadFailedFromInteractiveSearch }
      : {}),
    ...extra,
  });
}

/** D-25 — the search step when the *arr's own Redownload Failed searches instead of the Fix. */
function searchLeftToArr(base: string, kind: ArrKind): FixActionEntry {
  return stepOk('trigger_search', `POST ${base}/command`, {
    skipped: true,
    searchedBy: kind,
    note: `${kind} searches again by itself after the grab is marked failed (Redownload Failed is on), so the Fix sends no search of its own`,
  });
}

/** D-15 (OP1563) — the audit step naming the episodes a season Fix left out; nothing when there are none. */
function leftOutEntry(base: string, leftOut: readonly LeftOutEpisode[]): FixActionEntry[] {
  return leftOut.length > 0 ? [stepOk('left_out', `GET ${base}/queue`, { episodes: leftOut })] : [];
}

/** D-15 (OP1559) — the audit step for a Fix that marks no download failed, and why. */
function nothingMarked(base: string, state: FileGrab['state']): FixActionEntry {
  return stepOk('mark_failed', `POST ${base}/history/failed`, { skipped: true, note: noMarkNote(state) });
}

/** D-15 (OP1572) — the audit step for a Fix that leaves the file's download alone, because the queue has more of it. */
function leftInQueue(base: string, episodes: readonly string[]): FixActionEntry {
  return stepOk('mark_failed', `POST ${base}/history/failed`, {
    skipped: true,
    episodes: [...episodes],
    note: 'the download the current file came from is still in the download queue with these, so it is not marked failed: only the file is replaced',
  });
}

/** The marked download, by id: Sonarr leaves it in its queue, and a removal is not held up by the Fix that marked it. */
const marked = (downloadId: string | null | undefined) => (downloadId ? { downloadId } : {});

/** Those that a Fix searches for too, for its record: no Fix Run may take one of them then (DESIGN-055 D-16). */
const searchedToo = (stuck: readonly PackStuck[] | undefined) => (stuck ?? []).filter((e) => e.search).map((e) => e.episodeId);

type OthersSearched = Pick<RunFixRequestResult, 'alsoSearched' | 'notAlsoSearched' | 'packNotSearched'>;

/**
 * D-15 (OP1572) — the search for the other missing episodes of a marked download, and its audit step. It is a command of
 * its own: Sonarr reports a command's result for its last episode only, and the Fix goes by the asked episode's.
 * `coveredByArr`: the episodes the *arr's own Redownload Failed searches. It never throws, so it can follow a failed step.
 */
async function searchOthers(
  arr: ArrClientBundle,
  base: string,
  stuck: readonly PackStuck[] | undefined,
  coveredByArr: ReadonlySet<number>,
): Promise<{ actions: FixActionEntry[]; result: OthersSearched }> {
  if (!stuck || stuck.length === 0) return { actions: [], result: {} };
  const name = (list: readonly PackStuck[]) => list.map(({ episodeId, label }) => ({ episodeId, label }));
  const labels = (list: readonly PackStuck[]) => list.map((e) => e.label);
  const wanted = stuck.filter((e) => e.search);
  const left = stuck.filter((e) => !e.search);
  const own = wanted.filter((e) => !coveredByArr.has(e.episodeId));
  const skipped = left.length > 0 ? { packNotSearched: labels(left) } : {};
  const endpoint = `POST ${base}/command`;
  const about = { episodes: name(wanted), ...(left.length > 0 ? { notSearched: name(left) } : {}) };
  if (own.length === 0) {
    return {
      actions: [
        stepOk('search_others', endpoint, {
          ...about,
          skipped: true,
          ...(wanted.length > 0 ? { searchedBy: 'sonarr' } : { note: 'not monitored or not aired, so not searched' }),
        }),
      ],
      result: { ...(wanted.length > 0 ? { alsoSearched: labels(wanted) } : {}), ...skipped },
    };
  }
  try {
    const command = await arr.write.sonarr.searchEpisodes(own.map((e) => e.episodeId));
    return {
      actions: [stepOk('search_others', endpoint, { ...about, commandId: command.id, commandName: command.name })],
      result: { alsoSearched: labels(wanted), ...skipped },
    };
  } catch (err) {
    const covered = wanted.filter((e) => coveredByArr.has(e.episodeId));
    return {
      actions: [{ ...stepFailed('search_others', endpoint, err), ...about }],
      result: { ...(covered.length > 0 ? { alsoSearched: labels(covered) } : {}), notAlsoSearched: labels(own), ...skipped },
    };
  }
}

const seasonsOf = (children: readonly MediaChildTarget[]): EpisodeSeasons =>
  new Map(children.flatMap((c) => (c.seasonNumber === null ? [] : [[c.arrChildId, c.seasonNumber] as const])));

export async function runFixRequest(input: RunFixRequestInput): Promise<RunFixRequestResult> {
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
      `Media item ${input.mediaItemId} is tombstoned — nothing to fix in the *arr`,
    );
  }

  const kind = item.arrKind;
  const base = arrApiBasePath(kind);
  // Validate the (kind, scope, child, season) tuple up front. Kind/scope mismatches
  // throw FixTargetRequiredError here (also re-checked inside createFixRequest).
  const { scope, targetChildId, seasonNumber } = resolveFixTarget(kind, {
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });

  // D-15 (OP1559): read the queue before anything is written. Subtitles touch no file, so they do not wait.
  if (input.reason !== 'missing_subtitles') {
    await assertNoCopyOnItsWay(input.arr, { arrKind: kind, arrItemId: item.arrItemId, scope, episodeId: targetChildId });
  }

  await assertEpisodeFixSafe({
    ...input,
    arrKind: kind,
    arrItemId: item.arrItemId,
    scope,
    episodeId: targetChildId,
    seasonNumber,
  });

  // ADR-016 / D-19: a missing_subtitles Fix routes to Bazarr (subtitle search), never the
  // blocklist/delete paths — a subtitle gap is not a bad grab. Placed BEFORE the season
  // branch so a season-scoped subtitle fix does NOT fall into runSeasonFix's blocklist/
  // delete path; runSubtitleFix covers episode AND season scope via one series-level Bazarr
  // call. The kind guard (sonarr/radarr only) lands inside, before any fix_requests row.
  if (input.reason === 'missing_subtitles') {
    return runSubtitleFix(
      input,
      { id: item.id, arrKind: kind, arrItemId: item.arrItemId },
      { scope, targetChildId, seasonNumber },
    );
  }

  // ADR-109 / DESIGN-055 D-08, D-09 (PLAN-077 P1) — the Repair Guide's guards, each behind its kill switch. Every
  // check here reads only, and refuses BEFORE the pending row: a refused Fix writes nothing and uses no budget.
  const remedies = kind === 'sonarr' || kind === 'radarr' ? await getRepairGuideRemedies(input.db) : null;
  if (remedies && (kind === 'sonarr' || kind === 'radarr')) {
    // DESIGN-055 D-08 rule 4 (PLAN-077 P6): the Language Replace, which refuses a file that has the language itself.
    if (input.reason === 'wrong_language' && languagePlanApplies({ wantedLanguage: input.wantedLanguage, remedies })) {
      return runLanguageFix(input, { id: item.id, arrKind: kind, arrItemId: item.arrItemId }, remedies, {
        scope,
        targetChildId,
        seasonNumber,
      });
    }
    if (input.reason === 'wrong_language' && remedies.language_check && input.wantedLanguage) {
      const audio = await readFileAudio({
        db: input.db,
        arr: input.arr,
        mediaItemId: item.id,
        scope,
        targetChildId: targetChildId ?? undefined,
        seasonNumber: seasonNumber ?? undefined,
      });
      if (languageVerdict(audio, input.wantedLanguage) === 'present') {
        throw new FixRefusedError(
          'language_present',
          `${audioLanguageName(input.wantedLanguage)} audio is already in this file, so nothing was removed. Pick that track in Plex instead.`,
        );
      }
    }
    if (planApplies(kind, remedies)) {
      return runGuardedFix(input, { id: item.id, arrKind: kind, arrItemId: item.arrItemId }, remedies, {
        scope,
        targetChildId,
        seasonNumber,
      });
    }
  }

  // Season roll-up is its own orchestration (blocklist every backing grab + SeasonSearch).
  if (scope === 'season') {
    return runSeasonFix(input, { id: item.id, arrItemId: item.arrItemId }, seasonNumber!);
  }

  // Live target validation + display label (D-06: children are never synced). A read
  // that fails here aborts BEFORE the pending row — nothing has been promised yet.
  let targetLabel: string | null = null;
  let episodeFileId: number | null = null;
  let episodeSeasons: EpisodeSeasons | undefined;
  let children: MediaChildTarget[] = [];
  if (targetChildId !== null) {
    children = await listMediaChildren({
      db: input.db,
      arr: input.arr,
      mediaItemId: item.id,
    });
    const child = children.find((c) => c.arrChildId === targetChildId);
    if (!child) {
      throw new NotFoundError(
        `${kind} ${kind === 'sonarr' ? 'episode' : 'album'} ${targetChildId} not found on live item ${item.arrItemId}`,
      );
    }
    targetLabel = child.label;
    episodeFileId = child.episodeFileId;
    episodeSeasons = seasonsOf(children);
  }

  // D-15 (OP1559): the reads above take time, so the queue is read once more before anything is written.
  const queued = await assertNoCopyOnItsWay(input.arr, { arrKind: kind, arrItemId: item.arrItemId, scope, episodeId: targetChildId });
  // D-15 (OP1572): a download that still has another missing episode in the queue is for the planned Fix, whichever guards
  // are on: it knows when to leave that download alone, and what else to search for when it marks it.
  if (queued && remedies && (kind === 'sonarr' || kind === 'radarr')) {
    const holdsMore = (downloadId: string | null) => {
      const { coming, stuck } = restOfDownload(queued, downloadId, [targetChildId!], children);
      return coming.length + stuck.length > 0;
    };
    if ([...queued.holds.keys()].some(holdsMore)) {
      const history = await guardArrCall(`sonarr GET /history/series?seriesId=${item.arrItemId}`, () =>
        input.arr.read.sonarr.getSeriesReleaseHistory(item.arrItemId),
      );
      const own = fileGrab(history, { episodeId: targetChildId!, fileId: episodeFileId });
      if (own.state === 'known' && holdsMore(own.grab.downloadId)) {
        return runGuardedFix(input, { id: item.id, arrKind: kind, arrItemId: item.arrItemId }, remedies, { scope, targetChildId, seasonNumber });
      }
    }
  }

  // D-09: pending row + fix_requested event commit before any mutating *arr call.
  const { fixRequestId } = await createFixRequest({
    db: input.db,
    seerrIssueId: input.seerrIssueId ?? null,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope,
    targetArrChildId: targetChildId,
    episodeSeasons,
    targetLabel,
    reason: input.reason,
    reasonText: input.reasonText ?? null,
  });

  const fail = async (entry: FixActionEntry, err: unknown): Promise<never> => {
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'failed',
      actions: [entry],
    });
    throw new ArrUpstreamError(
      err instanceof Error ? err.message : `fix step ${entry.step} failed`,
      { cause: err, recorded: true },
    );
  };

  // ---- Step 1: the grab to mark, from LIVE history (D-15 / ADR-008 C-04). An episode's is the one its current file came
  // from (OP1559), so it reads the series history, which also holds the import that names the download. ----
  // The paged `/history` grab lookups filter by the INTEGER eventType enum (a lowercase
  // string 400s upstream — D-03/D-15); Radarr's separate `/history/movie` path is
  // tolerant and keeps the string form.
  const grabEndpoint =
    kind === 'sonarr'
      ? `GET ${base}/history/series?seriesId=${item.arrItemId}`
      : kind === 'radarr'
        ? `GET ${base}/history/movie?movieId=${item.arrItemId}&eventType=grabbed`
        : `GET ${base}/history?albumId=${targetChildId}&eventType=${LIDARR_GRABBED_EVENT_TYPE}`;
  let grab: { id: number; sourceTitle: string | null; downloadId?: string | null; data?: Record<string, unknown> } | null = null;
  let episodeGrab: FileGrab | null = null;
  const asGrab = (r: { id: number; sourceTitle?: string | null; data?: Record<string, unknown> }) => ({
    id: r.id,
    sourceTitle: r.sourceTitle ?? null,
    data: r.data,
  });
  try {
    if (kind === 'sonarr') {
      const history = await input.arr.read.sonarr.getSeriesReleaseHistory(item.arrItemId);
      episodeGrab = fileGrab(history, { episodeId: targetChildId!, fileId: episodeFileId });
      if (episodeGrab.state === 'known') {
        const { grabId, sourceTitle, releaseSource, downloadId } = episodeGrab.grab;
        grab = { id: grabId, sourceTitle, downloadId, data: releaseSource ? { releaseSource } : {} };
      }
    } else if (kind === 'radarr') {
      const records = await input.arr.read.radarr.getMovieGrabHistory(item.arrItemId);
      const newest = records.slice().sort((a, b) => b.date.localeCompare(a.date))[0];
      grab = newest ? asGrab(newest) : null;
    } else {
      const page = await input.arr.read.lidarr.getAlbumGrabHistory(targetChildId!);
      grab = page.records[0] ? asGrab(page.records[0]) : null;
    }
  } catch (err) {
    if (err instanceof ArrError) await fail(stepFailed('resolve_grab', grabEndpoint, err), err);
    throw err;
  }
  const resolveEntry = stepOk('resolve_grab', grabEndpoint, {
    grabHistoryId: grab?.id ?? null,
    ...(grab?.sourceTitle ? { sourceTitle: grab.sourceTitle } : {}),
    ...(kind === 'sonarr' ? { hadFile: (episodeFileId ?? 0) > 0 } : {}),
  });

  let pathTaken: FixPath;
  /** D-25: the *arr's own Redownload Failed searches after the mark, so the Fix does not. */
  let arrSearches = false;
  let fileRemoved = false;
  if (grab !== null) {
    // ---- Primary path (AC-07): blocklist via POST history/failed/{id}. ----
    pathTaken = 'blocklist_search';
    // D-25: read Redownload Failed BEFORE the mark, so a failed read leaves nothing changed.
    const configEndpoint = `GET ${base}/config/downloadclient`;
    let config: ArrDownloadClientConfig;
    try {
      config = await input.arr.read[kind].getDownloadClientConfig();
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('redownload_check', configEndpoint, err), err);
      throw err;
    }
    arrSearches = arrSearchesAfterMarkFailed(config, grab);
    const endpoint = `POST ${base}/history/failed/${grab.id}`;
    try {
      await input.arr.write[kind].markHistoryFailed(grab.id);
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('mark_failed', endpoint, err), err);
      throw err;
    }
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'actioned',
      pathTaken,
      actions: [
        resolveEntry,
        redownloadEntry(base, config, {
          ...(typeof grab.data?.releaseSource === 'string' ? { releaseSource: grab.data.releaseSource } : {}),
          arrSearches,
        }),
        stepOk('mark_failed', endpoint, { status: 200, ...marked(grab.downloadId) }),
      ],
    });
  } else if (episodeGrab !== null && episodeGrab.state !== 'no_record') {
    // ---- Sonarr grabbed this episode, but there is no download to mark: search only, and the file stays. ----
    pathTaken = 'blocklist_search';
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'actioned',
      pathTaken,
      actions: [resolveEntry, nothingMarked(base, episodeGrab.state)],
    });
  } else {
    // ---- Fallback path (AC-08): no grab history — delete the file(s) + search. The
    // *arr cannot blocklist without a grab record; the limitation rides on the row.
    pathTaken = 'delete_search';
    const deleteEntries: FixActionEntry[] = [];
    try {
      if (kind === 'sonarr') {
        if (episodeFileId !== null && episodeFileId > 0) {
          const endpoint = `DELETE ${base}/episodefile/${episodeFileId}`;
          await input.arr.write.sonarr.deleteEpisodeFile(episodeFileId);
          deleteEntries.push(stepOk('delete_file', endpoint, { status: 200 }));
        }
      } else if (kind === 'radarr') {
        const movie = await input.arr.read.radarr.getMovieById(item.arrItemId);
        if (movie.hasFile && movie.movieFileId > 0) {
          const endpoint = `DELETE ${base}/moviefile/${movie.movieFileId}`;
          await input.arr.write.radarr.deleteMovieFile(movie.movieFileId);
          deleteEntries.push(stepOk('delete_file', endpoint, { status: 200 }));
        }
      } else {
        // Lidarr deletes at track-file granularity — every file of the album (D-03).
        const files = await input.arr.read.lidarr.listTrackFiles(targetChildId!);
        for (const file of files) {
          const endpoint = `DELETE ${base}/trackfile/${file.id}`;
          await input.arr.write.lidarr.deleteTrackFile(file.id);
          deleteEntries.push(stepOk('delete_file', endpoint, { status: 200 }));
        }
      }
    } catch (err) {
      if (err instanceof ArrError) {
        await fail(stepFailed('delete_file', `${base} (fix fallback)`, err), err);
      }
      throw err;
    }
    fileRemoved = deleteEntries.length > 0;
    if (deleteEntries.length === 0) {
      deleteEntries.push(
        stepOk('delete_file', `${base} (fix fallback)`, {
          skipped: true,
          note: 'no grab history and nothing on disk to delete — search only',
        }),
      );
    }
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'actioned',
      pathTaken,
      actions: [resolveEntry, ...deleteEntries],
    });
  }

  const did = { grabBlocked: grab !== null, fileRemoved };

  // ---- Step 3: trigger the search command (D-03 command names) — unless the *arr's own
  // Redownload Failed already searches after the mark (D-25): one search per Fix, never two.
  if (arrSearches) {
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'search_triggered',
      actions: [searchLeftToArr(base, kind)],
    });
    return { id: fixRequestId, status: 'search_triggered', pathTaken, targetLabel, ...did };
  }
  const commandEndpoint = `POST ${base}/command`;
  try {
    const requestedAt = nowIso();
    const command =
      kind === 'sonarr'
        ? await input.arr.write.sonarr.searchEpisodes([targetChildId!])
        : kind === 'radarr'
          ? await input.arr.write.radarr.searchMovies([item.arrItemId])
          : await input.arr.write.lidarr.searchAlbums([targetChildId!]);
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'search_triggered',
      actions: [
        stepOk('trigger_search', commandEndpoint, {
          commandId: command.id,
          commandName: command.name,
          ...(kind === 'sonarr' ? { requestedAt } : {}),
        }),
      ],
    });
  } catch (err) {
    if (err instanceof ArrError)
      await fail(stepFailed('trigger_search', commandEndpoint, err), err);
    throw err;
  }
  return { id: fixRequestId, status: 'search_triggered', pathTaken, targetLabel, ...did };
}

/**
 * ADR-016 / DESIGN-005 D-19 — Subtitle Fix (reason 'missing_subtitles'). Routes to Bazarr
 * instead of the ADR-007 blocklist/delete paths: a subtitle gap is not a bad grab, so the
 * media file is left untouched. Fire-and-forget — Bazarr's async `search-missing` action is
 * triggered and the fix rests at 'search_triggered' (completeFixRequests excludes it, so an
 * unrelated later import can't spuriously complete it). Covers radarr (movie) and sonarr
 * (episode OR season — both trigger the series-level Bazarr search; Bazarr 1.5.6 has no async
 * per-episode action). Lidarr is unsupported (guarded before any fix_requests row).
 *
 *   1. guard kind ∈ {sonarr, radarr} else SubtitleFixUnsupportedError (no orphan pending row);
 *   2. resolve the display label (read-only): sonarr episode via listMediaChildren, season →
 *      'Season N', radarr → null (the movie is the target);
 *   3. createFixRequest — pending row + 'fix_requested' event committed BEFORE any Bazarr call;
 *   4. Bazarr pre-read (audit color: which languages are missing) then the PATCH search;
 *   5. recordFixAction → 'actioned' (path 'bazarr_subtitle') then 'search_triggered'.
 */
async function runSubtitleFix(
  input: RunFixRequestInput,
  item: { id: string; arrKind: ArrKind; arrItemId: number },
  resolved: { scope: FixScope; targetChildId: number | null; seasonNumber: number | null },
): Promise<RunFixRequestResult> {
  const kind = item.arrKind;
  // ---- Step 1: kind guard (BEFORE createFixRequest — no orphan pending row). ----
  if (kind !== 'sonarr' && kind !== 'radarr') {
    throw new SubtitleFixUnsupportedError(
      `Subtitle Fix is not available for ${kind} — Bazarr covers the Radarr/Sonarr estate only`,
    );
  }
  const base = '/api'; // Bazarr base path (for the audit endpoint strings)

  // ---- Step 2: resolve the display label (read-only). A read failure here aborts
  // BEFORE the pending row — nothing has been promised yet. ----
  let targetLabel: string | null = null;
  if (kind === 'sonarr') {
    if (resolved.scope === 'season') {
      targetLabel = `Season ${resolved.seasonNumber}`;
    } else if (resolved.targetChildId !== null) {
      const children = await listMediaChildren({
        db: input.db,
        arr: input.arr,
        mediaItemId: item.id,
      });
      const child = children.find((c) => c.arrChildId === resolved.targetChildId);
      if (!child) {
        throw new NotFoundError(
          `sonarr episode ${resolved.targetChildId} not found on live item ${item.arrItemId}`,
        );
      }
      targetLabel = child.label;
    }
  }
  // radarr: the movie itself is the target — no child, label stays null.

  // ---- Step 3: pending row + fix_requested event before any Bazarr call (D-09). ----
  const { fixRequestId } = await createFixRequest({
    db: input.db,
    seerrIssueId: input.seerrIssueId ?? null,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope: resolved.scope,
    targetArrChildId: resolved.targetChildId,
    seasonNumber: resolved.seasonNumber,
    targetLabel,
    reason: input.reason,
    reasonText: input.reasonText ?? null,
  });

  const fail = async (entry: FixActionEntry, err: unknown): Promise<never> => {
    await recordFixAction({ db: input.db, fixRequestId, transition: 'failed', actions: [entry] });
    throw new ArrUpstreamError(
      err instanceof Error ? err.message : `subtitle fix step ${entry.step} failed`,
      { cause: err, recorded: true },
    );
  };

  const actions: FixActionEntry[] = [];

  // ---- Step 4a: Bazarr pre-read (audit color — which languages are missing). Fail-closed:
  // Bazarr down = subtitle fix fails, no file touched. Season scope has no single target,
  // so it is skipped. ----
  if (kind === 'radarr') {
    const endpoint = `GET ${base}/movies?radarrid[]=${item.arrItemId}`;
    try {
      const state = await input.arr.read.bazarr.getMovieSubtitleState(item.arrItemId);
      actions.push(
        stepOk('bazarr_subtitle_state', endpoint, {
          missingSubtitles: state?.missing_subtitles.map((s) => s.code2) ?? [],
        }),
      );
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('bazarr_subtitle_state', endpoint, err), err);
      throw err;
    }
  } else if (resolved.scope !== 'season' && resolved.targetChildId !== null) {
    const endpoint = `GET ${base}/episodes?episodeid[]=${resolved.targetChildId}`;
    try {
      const state = await input.arr.read.bazarr.getEpisodeSubtitleState(resolved.targetChildId);
      actions.push(
        stepOk('bazarr_subtitle_state', endpoint, {
          missingSubtitles: state?.missing_subtitles.map((s) => s.code2) ?? [],
        }),
      );
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('bazarr_subtitle_state', endpoint, err), err);
      throw err;
    }
  }

  // ---- Step 4b: the Bazarr search-missing PATCH (async/queued — HTTP 204). ----
  const patchEndpoint =
    kind === 'radarr'
      ? `PATCH ${base}/movies?radarrid=${item.arrItemId}&action=search-missing`
      : `PATCH ${base}/series?seriesid=${item.arrItemId}&action=search-missing`;
  try {
    if (kind === 'radarr') {
      await input.arr.write.bazarr.searchMovieSubtitles(item.arrItemId);
    } else {
      // sonarr episode OR season — both trigger the series-level Bazarr search.
      await input.arr.write.bazarr.searchSeriesSubtitles(item.arrItemId);
    }
    actions.push(stepOk('bazarr_subtitle_search', patchEndpoint, { status: 204 }));
  } catch (err) {
    if (err instanceof ArrError)
      await fail(stepFailed('bazarr_subtitle_search', patchEndpoint, err), err);
    throw err;
  }

  // ---- Step 5: actioned (path 'bazarr_subtitle') then rest at search_triggered. ----
  const pathTaken: FixPath = 'bazarr_subtitle';
  await recordFixAction({ db: input.db, fixRequestId, transition: 'actioned', pathTaken, actions });
  await recordFixAction({ db: input.db, fixRequestId, transition: 'search_triggered' });

  return { id: fixRequestId, status: 'search_triggered', pathTaken, targetLabel };
}

/**
 * Season roll-up Fix (sonarr only, hierarchy-actions). Repairs a whole on-disk season:
 * leave out each episode with a copy already in the download queue (D-15, OP1563), resolve every ON-DISK episode's latest grab from LIVE per-episode history (reusing the
 * production-verified `GET /history?episodeId=&eventType=grabbed` per-target endpoint, so
 * this never hits the paged-history integer-eventType pitfall), blocklist each DISTINCT
 * backing download ONCE (one grab record per downloadId: Sonarr writes one record per
 * episode, so a season pack's episodes have different ids and one download — D-25), then
 * ONE search: the SeasonSearch, or, when the *arr's own Redownload Failed searches after
 * some marks, an EpisodeSearch for the season's episodes its search does not cover, or
 * none when it covers them all (D-25). When no on-disk episode has a grab record, fall
 * back to deleting the season's episode files (AC-08). One fix_requests row (scope
 * 'season') is the audit.
 */
async function runSeasonFix(
  input: RunFixRequestInput,
  item: { id: string; arrItemId: number },
  seasonNumber: number,
): Promise<RunFixRequestResult> {
  const base = arrApiBasePath('sonarr');
  const targetLabel = `Season ${seasonNumber}`;

  // D-15 (OP1563): the download queue, read first and again right before the row is written.
  let queued = await readQueuedCopies(input.arr, item.arrItemId);
  // Live season episodes (D-06). A read failure here aborts BEFORE the pending row.
  const children = await listMediaChildren({ db: input.db, arr: input.arr, mediaItemId: item.id });
  const seasonEpisodes = children.filter((c) => c.seasonNumber === seasonNumber);
  if (seasonEpisodes.length === 0) {
    throw new NotFoundError(
      `Season ${seasonNumber} has no episodes on live series ${item.arrItemId}`,
    );
  }
  const filesInSeason = seasonEpisodes.filter((c) => c.hasFile);
  // Each episode's newest grab, resolved BEFORE the last queue read: a copy grabbed after that is never the one marked.
  const grabs = new Map<number, Awaited<ReturnType<typeof input.arr.read.sonarr.getEpisodeGrabHistory>>['records'][number] | null>();
  for (const { arrChildId } of filesInSeason) {
    if (queued.episodes.has(arrChildId)) continue;
    const page = await guardArrCall(`sonarr GET /history?episodeId=${arrChildId}`, () =>
      input.arr.read.sonarr.getEpisodeGrabHistory(arrChildId),
    );
    grabs.set(arrChildId, page.records[0] ?? null);
  }
  queued = withJustGrabbed(
    queued,
    [...grabs].flatMap(([episodeId, g]) => (g ? [{ episodeId, downloadId: g.downloadId, date: g.date }] : [])),
  );
  const readHistory = async () => {
    const records = await guardArrCall(`sonarr GET /history/series?seriesId=${item.arrItemId}`, () =>
      input.arr.read.sonarr.getSeriesReleaseHistory(item.arrItemId),
    );
    queued = withJustGrabbed(queued, records.filter((h) => h.eventType === 'grabbed'));
    return records;
  };
  // Which episodes a download was grabbed for matters only beside a queued copy, so it is read only then.
  let history = queued.episodes.size > 0 ? await readHistory() : [];
  let config: ArrDownloadClientConfig | null = null;
  let copies: ReturnType<typeof leftOutStates>;
  /** By download id: the left-out episodes that keep it from being marked. */
  let held: Map<string, number[]>;
  for (;;) {
    // DESIGN-055 D-16: the last look also leaves out what an open Fix Run holds.
    const now = await readLeftOutCopies({ db: input.db, arr: input.arr, mediaItemId: item.id, seriesId: item.arrItemId }, queued);
    refuseUnplacedCopy(now, seasonNumber);
    const grew = now.episodes.size > queued.episodes.size || now.downloads.size > queued.downloads.size;
    queued = now;
    if (grew) {
      history = await readHistory();
      continue;
    }
    copies = leftOutStates(queued, children);
    const candidates = [...grabs].flatMap(([episodeId, grab]) => {
      if (!grab?.downloadId || copies.has(episodeId)) return [];
      const others = history.flatMap((h) =>
        h.eventType === 'grabbed' && h.downloadId === grab.downloadId && h.episodeId !== null ? [h.episodeId] : [],
      );
      const releaseSource = typeof grab.data?.releaseSource === 'string' ? grab.data.releaseSource : null;
      return [{ downloadId: grab.downloadId, releaseSource, grabbedEpisodeIds: [episodeId, ...others] }];
    });
    if (!config && candidates.some((d) => needsRedownloadSetting(d, copies))) {
      config = await guardArrCall('sonarr GET /config/downloadclient', () => input.arr.read.sonarr.getDownloadClientConfig());
      continue;
    }
    held = new Map(
      candidates.flatMap((d) => {
        const by = episodesHeldBy(d, queued, copies, config);
        return by.length > 0 ? [[d.downloadId, by] as const] : [];
      }),
    );
    break;
  }
  const leftOut = seasonEpisodes.flatMap((c): LeftOutEpisode[] => {
    const state = copies.get(c.arrChildId);
    return state ? [{ episodeId: c.arrChildId, label: c.label, state }] : [];
  });
  const onDisk = filesInSeason.filter((c) => !copies.has(c.arrChildId));
  // What a season search would look for, without the episodes left out.
  const rest = seasonEpisodes.filter((c) => (c.hasFile || (c.monitored && hasAired(c))) && !copies.has(c.arrChildId));
  if (leftOut.length > 0 && rest.length === 0) throw seasonCopiesRefusal(leftOut);
  const recorded = onDisk.flatMap((c) => grabs.get(c.arrChildId) ?? []);
  if (recorded.length > 0 && recorded.every((g) => g.downloadId && held.has(g.downloadId))) {
    const by = new Set([...held.values()].flat());
    throw heldPacksRefusal(
      children.flatMap((c) => (by.has(c.arrChildId) ? [{ label: c.label, state: copies.get(c.arrChildId) ?? 'on_its_way' }] : [])),
    );
  }

  // D-15 (OP1572): missing episodes with a stuck copy in a download that is marked below. The season search covers the
  // season's own, but not one that is not monitored or has not aired.
  const onDiskIds = onDisk.map((c) => c.arrChildId);
  const stuckIn = new Map(
    recorded.flatMap((g) =>
      g.downloadId && !held.has(g.downloadId)
        ? restOfDownload(queued, g.downloadId, onDiskIds, children).stuck.map((e) => [e.episodeId, { ...e, downloadId: g.downloadId! }] as const)
        : [],
    ),
  );
  const packStuck = [...stuckIn.values()].filter((e) => e.seasonNumber !== seasonNumber || !e.search);
  if (packStuck.length > 0 && history.length === 0) history = await readHistory();
  await refuseStuckForOthers(input.db, item.id, [...stuckIn.values()]);

  // D-09: pending row + fix_requested event commit before any mutating *arr call.
  const { fixRequestId } = await createFixRequest({
    db: input.db,
    seerrIssueId: input.seerrIssueId ?? null,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope: 'season',
    seasonNumber,
    episodeSeasons: seasonsOf(children),
    leftOutEpisodeIds: [...copies.keys()],
    alsoSearches: searchedToo(packStuck),
    targetLabel,
    reason: input.reason,
    reasonText: input.reasonText ?? null,
  });

  const fail = async (entry: FixActionEntry, err: unknown, more: FixActionEntry[] = []): Promise<never> => {
    await recordFixAction({ db: input.db, fixRequestId, transition: 'failed', actions: [entry, ...more] });
    throw new ArrUpstreamError(
      err instanceof Error ? err.message : `season fix step ${entry.step} failed`,
      { cause: err, recorded: true },
    );
  };

  // ---- Step 1: the distinct downloads backing the on-disk episodes. ----
  // Sonarr writes one grabbed record per episode of a download (a season pack's episodes have
  // DIFFERENT history ids, one downloadId), and marking any of them fails the whole download.
  // So the Fix marks ONE record per distinct download (D-25): marking each episode's record
  // would publish the download's failure once per episode, and with Redownload Failed on the
  // *arr would search once per episode. A record with no downloadId stands alone.
  const actions: FixActionEntry[] = leftOutEntry(base, leftOut);
  const packKept: string[] = [];
  const downloads = new Map<
    string,
    { grabId: number; data?: Record<string, unknown>; downloadId: string | null; episodes: number[] }
  >();
  const downloadKey = (g: { id: number; downloadId?: string | null }) =>
    g.downloadId && g.downloadId.trim() !== '' ? `dl:${g.downloadId}` : `id:${g.id}`;
  for (const ep of onDisk) {
    const grab = grabs.get(ep.arrChildId) ?? null;
    actions.push(
      stepOk('resolve_grab', `GET ${base}/history?episodeId=${ep.arrChildId}&eventType=grabbed`, {
        episodeId: ep.arrChildId,
        grabHistoryId: grab?.id ?? null,
      }),
    );
    if (!grab) continue;
    if (grab.downloadId && held.has(grab.downloadId)) {
      packKept.push(ep.label);
      continue;
    }
    const key = downloadKey(grab);
    const known = downloads.get(key);
    if (known) known.episodes.push(ep.arrChildId);
    else
      downloads.set(key, {
        grabId: grab.id,
        data: grab.data,
        downloadId: grab.downloadId ?? null,
        episodes: [ep.arrChildId],
      });
  }

  if (packKept.length > 0) {
    actions.push(
      stepOk('mark_failed', `POST ${base}/history/failed`, {
        skipped: true,
        episodes: packKept,
        note: 'marking their download would disturb a copy in the download queue or an open repair: search only',
      }),
    );
  }
  const did = () => ({
    grabBlocked: downloads.size > 0,
    fileRemoved: actions.some((a) => a.step === 'delete_file' && a.skipped !== true),
    ...(leftOut.length > 0 ? { leftOut } : {}),
    ...(packKept.length > 0 ? { packKept } : {}),
    ...(packKept.length > 0 && [...held.values()].flat().some((id) => copies.get(id) === 'being_repaired') ? { packKeptForRepair: true as const } : {}),
  });

  let pathTaken: FixPath;
  /** D-25: the downloads whose mark-failed the *arr's own Redownload Failed searches after. */
  const arrSearched = new Set<string>();
  if (downloads.size > 0 || packKept.length > 0) {
    // ---- Primary path (AC-07): blocklist every distinct backing download, once each. ----
    pathTaken = 'blocklist_search';
    // D-25: read Redownload Failed BEFORE any mark, so a failed read leaves nothing changed.
    const configEndpoint = `GET ${base}/config/downloadclient`;
    let settings: ArrDownloadClientConfig;
    try {
      settings = config ?? (await input.arr.read.sonarr.getDownloadClientConfig());
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('redownload_check', configEndpoint, err), err);
      throw err;
    }
    for (const [key, d] of downloads) {
      if (arrSearchesAfterMarkFailed(settings, d)) arrSearched.add(key);
    }
    actions.push(
      redownloadEntry(base, settings, {
        arrSearchesGrabs: [...downloads].filter(([key]) => arrSearched.has(key)).map(([, d]) => d.grabId),
      }),
    );
    for (const d of downloads.values()) {
      const endpoint = `POST ${base}/history/failed/${d.grabId}`;
      try {
        await input.arr.write.sonarr.markHistoryFailed(d.grabId);
      } catch (err) {
        if (err instanceof ArrError) await fail(stepFailed('mark_failed', endpoint, err), err);
        throw err;
      }
      actions.push(
        stepOk('mark_failed', endpoint, { status: 200, grabHistoryId: d.grabId, episodeIds: d.episodes, ...marked(d.downloadId) }),
      );
    }
  } else if (leftOut.length > 0 && onDisk.length === 0) {
    // Every episode on disk has a copy coming: only the missing ones are searched.
    pathTaken = 'blocklist_search';
    actions.push(
      stepOk('mark_failed', `POST ${base}/history/failed`, {
        skipped: true,
        note: 'no episode on disk is without a copy in the download queue: search only',
      }),
    );
  } else {
    // ---- Fallback (AC-08): no grabs to blocklist → delete the season's files. ----
    pathTaken = 'delete_search';
    try {
      for (const ep of onDisk) {
        if (ep.episodeFileId !== null && ep.episodeFileId > 0) {
          const endpoint = `DELETE ${base}/episodefile/${ep.episodeFileId}`;
          await input.arr.write.sonarr.deleteEpisodeFile(ep.episodeFileId);
          actions.push(stepOk('delete_file', endpoint, { status: 200, episodeId: ep.arrChildId }));
        }
      }
    } catch (err) {
      if (err instanceof ArrError)
        await fail(stepFailed('delete_file', `${base} (season fallback)`, err), err);
      throw err;
    }
    if (!actions.some((a) => a.step === 'delete_file')) {
      actions.push(
        stepOk('delete_file', `${base} (season fallback)`, {
          skipped: true,
          note: 'no grab history and nothing on disk to delete — search only',
        }),
      );
    }
  }
  await recordFixAction({ db: input.db, fixRequestId, transition: 'actioned', pathTaken, actions });

  /** Once per Fix, after the season's own search, whatever became of that one: the marks are behind both. */
  const alongside = () =>
    searchOthers(
      input.arr,
      base,
      packStuck,
      new Set(
        packStuck
          .filter((e) => arrSearched.has(`dl:${e.downloadId}`) && history.some((h) => h.eventType === 'grabbed' && h.downloadId === e.downloadId && h.episodeId === e.episodeId))
          .map((e) => e.episodeId),
      ),
    );

  // ---- Step 3: SeasonSearch for the whole season — unless (D-25) the *arr's own Redownload
  // Failed searches after some marks. Its search covers every episode of each such download
  // (upstream: every grabbed record of the downloadId), so the Fix searches only the season's
  // episodes it does not cover: on-disk episodes of the other downloads or with no grab, and
  // missing episodes, unless one was grabbed in a covered download. Nothing left: no command.
  let leftForFix = rest.map((e) => e.arrChildId);
  if (arrSearched.size > 0) {
    const covered = new Set<number>();
    const coveredDownloadIds = new Set<string>();
    for (const [key, d] of downloads) {
      if (!arrSearched.has(key)) continue;
      for (const id of d.episodes) covered.add(id);
      if (d.downloadId) coveredDownloadIds.add(d.downloadId);
    }
    try {
      for (const ep of seasonEpisodes) {
        if (covered.has(ep.arrChildId) || copies.has(ep.arrChildId) || ep.hasFile || coveredDownloadIds.size === 0) continue;
        const page = await input.arr.read.sonarr.getEpisodeGrabHistory(ep.arrChildId);
        if (page.records.some((r) => r.downloadId != null && coveredDownloadIds.has(r.downloadId))) {
          covered.add(ep.arrChildId);
        }
      }
    } catch (err) {
      // The marks landed and the *arr is searching its part: record the failed read, search nothing more.
      if (err instanceof ArrError)
        await fail(stepFailed('resolve_coverage', `${base}/history (season coverage)`, err), err);
      throw err;
    }
    leftForFix = leftForFix.filter((id) => !covered.has(id));
    if (leftForFix.length === 0) {
      const others = await alongside();
      await recordFixAction({
        db: input.db,
        fixRequestId,
        transition: 'search_triggered',
        actions: [searchLeftToArr(base, 'sonarr'), ...others.actions],
      });
      return { id: fixRequestId, status: 'search_triggered', pathTaken, targetLabel, ...did(), ...others.result };
    }
  }
  const commandEndpoint = `POST ${base}/command`;
  let others: Awaited<ReturnType<typeof alongside>>;
  try {
    const command =
      arrSearched.size > 0 || leftOut.length > 0
        ? await input.arr.write.sonarr.searchEpisodes(leftForFix)
        : await input.arr.write.sonarr.searchSeason(item.arrItemId, seasonNumber);
    others = await alongside();
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'search_triggered',
      actions: [
        stepOk('trigger_search', commandEndpoint, {
          commandId: command.id,
          commandName: command.name,
        }),
        ...others.actions,
      ],
    });
  } catch (err) {
    if (err instanceof ArrError) await fail(stepFailed('trigger_search', commandEndpoint, err), err, (await alongside()).actions);
    throw err;
  }

  return { id: fixRequestId, status: 'search_triggered', pathTaken, targetLabel, ...did(), ...others.result };
}

/**
 * ADR-109 C-03 / DESIGN-055 D-09 (PLAN-077 P1) — a Fix under the Repair Guide's guards. The plan is read again here (the
 * guide's preview is never trusted as is), compared with the one the person confirmed, and refused before the pending
 * row when it would destroy something it should not:
 * - a delete whose replacement is the Same Release, or with nothing acceptable to replace it (`replacement_preview`);
 * - a blocklist that would also cost other episodes' pack, unless the person chose that (`season_guard`);
 * - a season Fix in which every chosen episode was held back or refused.
 * Then it acts exactly as the plan says, with the same audit steps as an unguarded Fix plus the plan itself.
 */
async function runGuardedFix(
  input: RunFixRequestInput,
  item: { id: string; arrKind: 'sonarr' | 'radarr'; arrItemId: number },
  remedies: RepairGuideRemedies,
  resolved: { scope: FixScope; targetChildId: number | null; seasonNumber: number | null },
): Promise<RunFixRequestResult> {
  const kind = item.arrKind;
  const base = arrApiBasePath(kind);
  // Refuse early (read-only) what createFixRequest would refuse: planning may search every indexer.
  await assertFixAllowed({
    db: input.db,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope: resolved.scope,
    targetArrChildId: resolved.targetChildId,
    seasonNumber: resolved.seasonNumber,
    arr: input.arr,
    arrItemId: item.arrItemId,
  });
  let copies: Awaited<ReturnType<typeof planFixWithEpisodes>>['copies'];
  const readPlan = () => planFixWithEpisodes({
    db: input.db,
    arr: input.arr,
    mediaItemId: item.id,
    scope: resolved.scope,
    targetChildId: resolved.targetChildId ?? undefined,
    seasonNumber: resolved.seasonNumber ?? undefined,
    episodeIds: input.episodeIds,
    replaceFile: input.replaceFile,
    remedies,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
  }, copies);
  const refuseIfChanged = (now: FixPlan) => {
    if (input.planDigest !== undefined && input.planDigest !== now.digest) {
      throw new FixPlanChangedError(
        'Something changed since you looked, so nothing was done. Check the new preview before you confirm.',
      );
    }
    refuseUnsafePlan(now, remedies, input);
  };
  let plan: FixPlan;
  let children: MediaChildTarget[];
  ({ plan, children, copies } = await readPlan());
  refuseIfChanged(plan);
  // D-15 (OP1563): a copy may have turned up while a season was planned. It is planned again without that episode.
  for (let again = 0; plan.kind === 'season'; again += 1) {
    copies = await readQueuedCopies(input.arr, item.arrItemId, copies);
    if (!seasonPlanTouches(plan, copies, children)) break;
    if (again === 3) throw new FixPlanChangedError('New copies keep turning up for this season, so nothing was done. Try again in a little while.');
    ({ plan, children, copies } = await readPlan());
    refuseIfChanged(plan);
  }

  // D-15 (OP1559): the plan can take a minute, so the queue is read once more before anything is written. When it shows
  // more of the download to mark by then, the plan is made again with that (OP1572).
  for (let again = 0; ; again += 1) {
    const queued = await assertNoCopyOnItsWay(input.arr, {
      arrKind: kind,
      arrItemId: item.arrItemId,
      scope: resolved.scope,
      episodeId: resolved.targetChildId,
    });
    if (!queued || plan.kind !== 'blocklist' || !packGrew(plan, queued, resolved.targetChildId!, children)) break;
    if (again === 3) throw new FixPlanChangedError(PACK_KEEPS_CHANGING);
    copies = queued;
    ({ plan, children } = await readPlan());
    refuseIfChanged(plan);
  }
  if (plan.kind !== 'delete' && plan.kind !== 'language') await refuseStuckForOthers(input.db, item.id, plan.packStuck);
  if (plan.kind === 'language') throw new Error('runGuardedFix: the Language Replace runs in runLanguageFix');

  const targetLabel = plan.targetLabel;
  const { fixRequestId } = await createFixRequest({
    db: input.db,
    seerrIssueId: input.seerrIssueId ?? null,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope: resolved.scope,
    targetArrChildId: resolved.targetChildId,
    seasonNumber: resolved.seasonNumber,
    episodeSeasons: seasonsOf(children),
    leftOutEpisodeIds: resolved.scope === 'season' && copies ? [...leftOutStates(copies, children).keys()] : [],
    alsoSearches: plan.kind === 'delete' ? [] : searchedToo(plan.packStuck),
    targetLabel,
    reason: input.reason,
    reasonText: input.reasonText ?? null,
  });

  const fail = async (entry: FixActionEntry, err: unknown, more: FixActionEntry[] = []): Promise<never> => {
    await recordFixAction({ db: input.db, fixRequestId, transition: 'failed', actions: [entry, ...more] });
    throw new ArrUpstreamError(err instanceof Error ? err.message : `fix step ${entry.step} failed`, { cause: err, recorded: true });
  };
  const planEntry = stepOk('guard_plan', `${base} (read-only plan)`, {
    ...planSummary(plan),
    ...(input.wantedLanguage ? { wantedLanguage: input.wantedLanguage } : {}),
  });
  const readConfig = async (): Promise<ArrDownloadClientConfig> => {
    try {
      return await input.arr.read[kind].getDownloadClientConfig();
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('redownload_check', `GET ${base}/config/downloadclient`, err), err);
      throw err;
    }
  };
  // The missing episodes of a marked download are searched for right after, whatever became of the Fix's own search: the
  // mark is behind both (OP1572).
  const search = async (
    run: () => Promise<{ id: number; name: string }>,
    stuck?: readonly PackStuck[],
    coveredByArr: ReadonlySet<number> = new Set(),
  ): Promise<OthersSearched> => {
    const endpoint = `POST ${base}/command`;
    const alongside = () => searchOthers(input.arr, base, stuck, coveredByArr);
    try {
      const requestedAt = nowIso();
      const command = await run();
      const others = await alongside();
      await recordFixAction({
        db: input.db,
        fixRequestId,
        transition: 'search_triggered',
        actions: [
          stepOk('trigger_search', endpoint, {
            commandId: command.id,
            commandName: command.name,
            ...(kind === 'sonarr' && resolved.scope === 'episode' ? { requestedAt } : {}),
          }),
          ...others.actions,
        ],
      });
      return others.result;
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('trigger_search', endpoint, err), err, (await alongside()).actions);
      throw err;
    }
  };
  const leaveSearchToArr = async (stuck?: readonly PackStuck[], coveredByArr: ReadonlySet<number> = new Set()): Promise<OthersSearched> => {
    const others = await searchOthers(input.arr, base, stuck, coveredByArr);
    await recordFixAction({ db: input.db, fixRequestId, transition: 'search_triggered', actions: [searchLeftToArr(base, kind), ...others.actions] });
    return others.result;
  };
  const searchTarget = () =>
    kind === 'sonarr'
      ? input.arr.write.sonarr.searchEpisodes([resolved.targetChildId!])
      : input.arr.write.radarr.searchMovies([item.arrItemId]);

  if (plan.kind === 'blocklist') {
    if (plan.grab === null) {
      await recordFixAction({
        db: input.db,
        fixRequestId,
        transition: 'actioned',
        pathTaken: 'blocklist_search',
        actions: [
          planEntry,
          stepOk('resolve_grab', `GET ${base}/history (plan)`, {
            grabHistoryId: null,
            ...(plan.hadFile !== undefined ? { hadFile: plan.hadFile } : {}),
          }),
          nothingMarked(base, plan.grabState ?? 'unknown'),
        ],
      });
      await search(searchTarget);
      return {
        id: fixRequestId,
        status: 'search_triggered',
        pathTaken: 'blocklist_search',
        targetLabel,
        grabBlocked: false,
        fileRemoved: false,
      };
    }
    const config = await readConfig();
    const arrSearches = arrSearchesAfterMarkFailed(config, { data: { releaseSource: plan.grab.releaseSource } });
    const endpoint = `POST ${base}/history/failed/${plan.grab.grabId}`;
    try {
      await input.arr.write[kind].markHistoryFailed(plan.grab.grabId);
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('mark_failed', endpoint, err), err);
      throw err;
    }
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'actioned',
      pathTaken: 'blocklist_search',
      actions: [
        planEntry,
        stepOk('resolve_grab', `GET ${base}/history (plan)`, {
          grabHistoryId: plan.grab.grabId,
          ...(plan.grab.sourceTitle ? { sourceTitle: plan.grab.sourceTitle } : {}),
          ...(plan.hadFile !== undefined ? { hadFile: plan.hadFile } : {}),
        }),
        redownloadEntry(base, config, {
          ...(plan.grab.releaseSource ? { releaseSource: plan.grab.releaseSource } : {}),
          arrSearches,
        }),
        stepOk('mark_failed', endpoint, { status: 200, ...marked(plan.grab.downloadId) }),
      ],
    });
    const others = arrSearches
      ? await leaveSearchToArr(plan.packStuck, new Set(plan.grab.grabbedEpisodeIds))
      : await search(searchTarget, plan.packStuck);
    return { id: fixRequestId, status: 'search_triggered', pathTaken: 'blocklist_search', targetLabel, grabBlocked: true, fileRemoved: false, ...others };
  }

  if (plan.kind === 'delete') {
    const deleteEntries: FixActionEntry[] = plan.packQueued
      ? [
          stepOk('resolve_grab', `GET ${base}/history (plan)`, {
            grabHistoryId: plan.grab?.grabId ?? null,
            ...(plan.grab?.sourceTitle ? { sourceTitle: plan.grab.sourceTitle } : {}),
            hadFile: true,
          }),
          leftInQueue(base, plan.packQueued),
        ]
      : [];
    if (plan.file) {
      const endpoint =
        kind === 'sonarr' ? `DELETE ${base}/episodefile/${plan.file.fileId}` : `DELETE ${base}/moviefile/${plan.file.fileId}`;
      try {
        if (kind === 'sonarr') await input.arr.write.sonarr.deleteEpisodeFile(plan.file.fileId);
        else await input.arr.write.radarr.deleteMovieFile(plan.file.fileId);
      } catch (err) {
        if (err instanceof ArrError) await fail(stepFailed('delete_file', endpoint, err), err);
        throw err;
      }
      deleteEntries.push(stepOk('delete_file', endpoint, { status: 200 }));
    } else {
      deleteEntries.push(
        stepOk('delete_file', `${base} (fix fallback)`, {
          skipped: true,
          note: 'no grab history and nothing on disk to delete — search only',
        }),
      );
    }
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'actioned',
      pathTaken: 'delete_search',
      actions: [planEntry, ...deleteEntries],
    });
    await search(searchTarget);
    return { id: fixRequestId, status: 'search_triggered', pathTaken: 'delete_search', targetLabel, grabBlocked: false, fileRemoved: plan.file !== null };
  }

  // ---- season ----
  const did = {
    grabBlocked: plan.marks.length > 0,
    fileRemoved: plan.deletes.length > 0,
    ...(plan.leftOut.length > 0 ? { leftOut: plan.leftOut } : {}),
  };
  const sonarr = input.arr.write.sonarr;
  if (plan.mode === 'blocklist') {
    const config = await readConfig();
    const actions: FixActionEntry[] = [planEntry, ...leftOutEntry(base, plan.leftOut)];
    const covered = new Set<number>();
    for (const mark of plan.marks) {
      if (arrSearchesAfterMarkFailed(config, { data: { releaseSource: mark.releaseSource } })) {
        for (const id of mark.grabbedEpisodeIds) covered.add(id);
      }
    }
    actions.push(
      redownloadEntry(base, config, {
        arrSearchesGrabs: plan.marks
          .filter((m) => arrSearchesAfterMarkFailed(config, { data: { releaseSource: m.releaseSource } }))
          .map((m) => m.grabId),
      }),
    );
    for (const mark of plan.marks) {
      const endpoint = `POST ${base}/history/failed/${mark.grabId}`;
      try {
        await sonarr.markHistoryFailed(mark.grabId);
      } catch (err) {
        if (err instanceof ArrError) await fail(stepFailed('mark_failed', endpoint, err), err);
        throw err;
      }
      actions.push(
        stepOk('mark_failed', endpoint, {
          status: 200,
          grabHistoryId: mark.grabId,
          episodeIds: mark.episodes.map((e) => e.episodeId),
          ...marked(mark.downloadId),
        }),
      );
    }
    if (plan.marks.length === 0) {
      actions.push(
        stepOk('mark_failed', `POST ${base}/history/failed`, {
          skipped: true,
          note: 'no episode on disk is without a copy in the download queue: search only',
        }),
      );
    }
    await recordFixAction({ db: input.db, fixRequestId, transition: 'actioned', pathTaken: 'blocklist_search', actions });
    const left = plan.searchEpisodeIds.filter((id) => !covered.has(id));
    const others =
      plan.wholeSeason && covered.size === 0
        ? await search(() => sonarr.searchSeason(item.arrItemId, plan.seasonNumber), plan.packStuck)
        : left.length === 0
          ? await leaveSearchToArr(plan.packStuck, covered)
          : await search(() => sonarr.searchEpisodes(left), plan.packStuck, covered);
    return { id: fixRequestId, status: 'search_triggered', pathTaken: 'blocklist_search', targetLabel, ...did, ...others };
  }

  const actions: FixActionEntry[] = [planEntry, ...leftOutEntry(base, plan.leftOut)];
  for (const d of plan.deletes) {
    const endpoint = `DELETE ${base}/episodefile/${d.file.fileId}`;
    try {
      await sonarr.deleteEpisodeFile(d.file.fileId);
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('delete_file', endpoint, err), err);
      throw err;
    }
    actions.push(stepOk('delete_file', endpoint, { status: 200, episodeId: d.episode.episodeId }));
  }
  await recordFixAction({ db: input.db, fixRequestId, transition: 'actioned', pathTaken: 'delete_search', actions });
  if (plan.wholeSeason) await search(() => sonarr.searchSeason(item.arrItemId, plan.seasonNumber));
  else await search(() => sonarr.searchEpisodes(plan.searchEpisodeIds));
  return { id: fixRequestId, status: 'search_triggered', pathTaken: 'delete_search', targetLabel, ...did };
}

/**
 * ADR-109 C-02 / DESIGN-055 D-08 rule 4 (PLAN-077 P6) — the Language Replace. The plan is read again just before acting
 * (language-replace.ts); a different plan than the one confirmed, or no release in the wanted language, is refused before
 * the pending row (nothing written, no budget used). Then, in order, each step recorded: the file's download is marked
 * failed (blocked; never a pack that also holds other on-disk episodes), the file is deleted, and the chosen release is
 * grabbed with the plain body (`POST /release {guid, indexerId}`, the row the *arr mapped onto this target). A grab the
 * *arr refuses falls back to today's search, so the episode or movie is never left without one.
 */
async function runLanguageFix(
  input: RunFixRequestInput,
  item: { id: string; arrKind: 'sonarr' | 'radarr'; arrItemId: number },
  remedies: RepairGuideRemedies,
  resolved: { scope: FixScope; targetChildId: number | null; seasonNumber: number | null },
): Promise<RunFixRequestResult> {
  const kind = item.arrKind;
  const base = arrApiBasePath(kind);
  await assertFixAllowed({
    db: input.db,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope: resolved.scope,
    targetArrChildId: resolved.targetChildId,
    seasonNumber: resolved.seasonNumber,
    arr: input.arr,
    arrItemId: item.arrItemId,
  });
  const readPlan = async (known?: QueuedCopies) => {
    const read = await readLanguagePlan({
      db: input.db,
      arr: input.arr,
      mediaItemId: item.id,
      scope: resolved.scope,
      targetChildId: resolved.targetChildId ?? undefined,
      seasonNumber: resolved.seasonNumber ?? undefined,
      remedies,
      requesterId: input.requesterId,
      requesterIsAdmin: input.requesterIsAdmin,
      wantedLanguage: input.wantedLanguage!,
      known,
    });
    const { plan, release, listKey, episodeSeasons, children } = read;
    if (input.planDigest !== undefined && input.planDigest !== plan.digest) {
      throw new FixPlanChangedError(
        'Something changed since you looked, so nothing was done. Check the new preview before you confirm.',
      );
    }
    if (plan.verdict === 'no_language_release' || release === null || release.indexerId === null) {
      throw new FixRefusedError(
        'no_language_release',
        plan.queueKeepsOut
          ? `A release with ${plan.wanted.name} audio is there, but this file's download still holds ${(plan.packQueued ?? []).join(', ')} in the download queue, which keeps it out for now. Nothing was removed. Staff can take a look.`
          : `No release with ${plan.wanted.name} audio is available that the library would take, so nothing was removed.`,
      );
    }
    return { plan, release: { ...release, indexerId: release.indexerId }, listKey, episodeSeasons, children };
  };
  let read = await readPlan();

  // D-15 (OP1559): the plan can take a minute, so the queue is read once more before anything is written. When it shows
  // more of the download to mark by then, the plan is made again with that (OP1572).
  for (let again = 0; ; again += 1) {
    const queued = await assertNoCopyOnItsWay(input.arr, {
      arrKind: kind,
      arrItemId: item.arrItemId,
      scope: resolved.scope,
      episodeId: resolved.targetChildId,
    });
    if (!queued || !packGrew(read.plan, queued, resolved.targetChildId!, read.children)) break;
    if (again === 3) throw new FixPlanChangedError(PACK_KEEPS_CHANGING);
    read = await readPlan(queued);
  }
  await refuseStuckForOthers(input.db, item.id, read.plan.packStuck);
  const { plan, release, listKey, episodeSeasons } = read;

  const targetLabel = plan.targetLabel;
  const { fixRequestId } = await createFixRequest({
    db: input.db,
    seerrIssueId: input.seerrIssueId ?? null,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope: resolved.scope,
    targetArrChildId: resolved.targetChildId,
    seasonNumber: resolved.seasonNumber,
    episodeSeasons,
    alsoSearches: searchedToo(plan.packStuck),
    targetLabel,
    reason: input.reason,
    reasonText: input.reasonText ?? null,
  });
  const actions: FixActionEntry[] = [
    stepOk('guard_plan', `${base} (read-only plan)`, {
      plan: 'language',
      digest: plan.digest,
      wantedLanguage: plan.wanted.code,
      fileId: plan.file?.fileId ?? null,
      fileName: plan.file?.name ?? null,
      grabHistoryId: plan.grab?.grabId ?? null,
      ...(plan.grabState ? { grabState: plan.grabState } : {}),
      packKept: plan.packKept.map((e) => e.label),
      ...(plan.packQueued ? { packQueued: plan.packQueued } : {}),
      // D-25: the plan read Redownload Failed; with it on, the download is not marked (no blind search beside the grab).
      redownloadKept: plan.redownloadKept,
      candidate: plan.candidate
        ? { title: plan.candidate.title, languages: plan.candidate.languages, quality: plan.candidate.qualityName }
        : null,
    }),
  ];
  // A step that fails after an earlier write keeps the whole trail, so the record shows what was already done.
  const fail = async (entry: FixActionEntry, err: unknown, more: FixActionEntry[] = []): Promise<never> => {
    await recordFixAction({ db: input.db, fixRequestId, transition: 'failed', actions: [...actions, entry, ...more] });
    throw new ArrUpstreamError(err instanceof Error ? err.message : `fix step ${entry.step} failed`, { cause: err, recorded: true });
  };
  if (plan.grab) {
    const endpoint = `POST ${base}/history/failed/${plan.grab.grabId}`;
    try {
      await input.arr.write[kind].markHistoryFailed(plan.grab.grabId);
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('mark_failed', endpoint, err), err);
      throw err;
    }
    actions.push(stepOk('mark_failed', endpoint, { status: 200, grabHistoryId: plan.grab.grabId, ...marked(plan.grab.downloadId) }));
  } else if (plan.packQueued) {
    actions.push(leftInQueue(base, plan.packQueued));
  } else if (plan.grabState === 'unknown' || plan.grabState === 'already_failed') {
    // DESIGN-005 D-15 rule 3's one exception: the file still goes (it was measured to lack the language, and a named
    // release takes its place), so the record says why its download was not marked.
    actions.push(
      stepOk('mark_failed', `POST ${base}/history/failed`, {
        skipped: true,
        note:
          plan.grabState === 'already_failed'
            ? 'the download the current file came from is already marked failed, so it is not marked again'
            : 'the download the current file came from could not be identified, so nothing is marked failed',
      }),
    );
  }
  // The download was marked and Sonarr searches nothing by itself (`redownloadKept` marks nothing), so none is covered.
  const alongside = () => searchOthers(input.arr, base, plan.packStuck, new Set());
  if (plan.file) {
    const endpoint =
      kind === 'sonarr' ? `DELETE ${base}/episodefile/${plan.file.fileId}` : `DELETE ${base}/moviefile/${plan.file.fileId}`;
    try {
      if (kind === 'sonarr') await input.arr.write.sonarr.deleteEpisodeFile(plan.file.fileId);
      else await input.arr.write.radarr.deleteMovieFile(plan.file.fileId);
    } catch (err) {
      if (err instanceof ArrError) await fail(stepFailed('delete_file', endpoint, err), err, (await alongside()).actions);
      throw err;
    }
    actions.push(stepOk('delete_file', endpoint, { status: 200 }));
  }
  const pathTaken: FixPath = plan.file || !plan.grab ? 'delete_search' : 'blocklist_search';
  const did = { grabBlocked: plan.grab !== null, fileRemoved: plan.file !== null };
  await recordFixAction({ db: input.db, fixRequestId, transition: 'actioned', pathTaken, actions });

  const grabEndpoint = `POST ${base}/release`;
  // Only the call itself: a failed database write after a good grab must not start a second download.
  let grabFailure: { err: unknown } | null = null;
  try {
    await input.arr.write[kind].grabRelease({ guid: release.guid, indexerId: release.indexerId });
  } catch (err) {
    grabFailure = { err };
  }
  if (!grabFailure) {
    forgetReleaseLists([listKey]);
    const others = await alongside();
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'search_triggered',
      actions: [
        stepOk('language_grab', grabEndpoint, {
          title: release.title,
          key: plan.candidateKey,
          languages: release.languages,
          quality: release.qualityName,
        }),
        ...others.actions,
      ],
    });
    return { id: fixRequestId, status: 'search_triggered', pathTaken, targetLabel, ...did, ...others.result, grabbedRelease: release.title };
  }

  // A 4xx: the *arr refused the grab (the row left its 30-minute cache, the site refused the file). Anything else, a
  // dropped connection included, may come after it already took the release, so the record says so and an empty search is
  // not read as "not fixed" (DESIGN-055 D-15). Either way fall back to a search.
  const { err } = grabFailure;
  const refused = err instanceof ArrHttpError && err.status >= 400 && err.status < 500;
  const searchEndpoint = `POST ${base}/command`;
  const grabFailed: FixActionEntry = {
    ...stepFailed('language_grab', grabEndpoint, err),
    ...(refused ? {} : { uncertain: true, title: release.title }),
  };
  let command: { id: number; name: string };
  try {
    command =
      kind === 'sonarr'
        ? await input.arr.write.sonarr.searchEpisodes([resolved.targetChildId!])
        : await input.arr.write.radarr.searchMovies([item.arrItemId]);
  } catch (searchErr) {
    const others = await alongside();
    await recordFixAction({
      db: input.db,
      fixRequestId,
      transition: 'failed',
      actions: [grabFailed, stepFailed('trigger_search', searchEndpoint, searchErr), ...others.actions],
    });
    throw new ArrUpstreamError(searchErr instanceof Error ? searchErr.message : 'fix step trigger_search failed', { cause: searchErr, recorded: true });
  }
  const others = await alongside();
  await recordFixAction({
    db: input.db,
    fixRequestId,
    transition: 'search_triggered',
    actions: [grabFailed, stepOk('trigger_search', searchEndpoint, { commandId: command.id, commandName: command.name }), ...others.actions],
  });
  return {
    id: fixRequestId,
    status: 'search_triggered',
    pathTaken,
    targetLabel,
    ...did,
    ...others.result,
    grabbedRelease: null,
    mayFindOldRelease: plan.file !== null && !did.grabBlocked && plan.grabState !== 'already_failed',
  };
}

const PACK_KEEPS_CHANGING = 'The download this came from keeps changing in the queue, so nothing was done. Try again in a little while.';

/** Whether the queue now shows more of the download a plan marks than the plan knew: what must be left alone or searched. */
function packGrew(
  plan: { grab: { downloadId?: string | null } | null; packStuck?: readonly PackStuck[] },
  copies: QueuedCopies,
  episodeId: number,
  children: readonly MediaChildTarget[],
): boolean {
  const { coming, stuck } = restOfDownload(copies, plan.grab?.downloadId, [episodeId], children);
  return coming.length > 0 || stuck.some((e) => !plan.packStuck?.some((p) => p.episodeId === e.episodeId));
}

function replacementRefused(replacement: PlanReplacement): 'same_release' | 'no_replacement' | null {
  return replacement.verdict === 'same_release' || replacement.verdict === 'no_replacement' ? replacement.verdict : null;
}

/** The refusals (DESIGN-055 D-09). Thrown before the pending row: nothing written, no budget used. */
function refuseUnsafePlan(plan: FixPlan, remedies: RepairGuideRemedies, input: RunFixRequestInput): void {
  if (plan.kind === 'delete' && plan.file) {
    const refused = replacementRefused(plan.replacement);
    // OP1572: the old release cannot be blocked now, so there is no second way for the person to try.
    if (refused && plan.packQueued) {
      throw new FixRefusedError(
        refused,
        `Its download still holds ${plan.packQueued.join(', ')} in the download queue, and ${refused === 'same_release' ? 'deleting this file would download the same release again' : 'nothing better is available to replace this file'}, so nothing was changed. Staff can take a look.`,
      );
    }
    if (refused === 'same_release') {
      throw new FixRefusedError(
        'same_release',
        'Deleting this file would download the same release again, so nothing was removed.',
      );
    }
    if (refused === 'no_replacement') {
      throw new FixRefusedError(
        'no_replacement',
        'Deleting this file would leave nothing to replace it, so nothing was removed.',
      );
    }
  }
  if (plan.kind === 'blocklist' && plan.packCost.length > 0 && remedies.season_guard && input.blockWholePack !== true) {
    throw new FixRefusedError(
      'pack',
      `This download is a pack that also holds ${plan.packCost.length} other episode${plan.packCost.length === 1 ? '' : 's'}. Choose whether to replace just this episode or block the whole pack.`,
    );
  }
  if (plan.kind === 'season' && !plan.actionable) {
    const held = plan.heldBack.flatMap((h) => (h.copyFound ? h.others : []));
    if (held.length > 0) {
      throw heldPacksRefusal([...new Map(held.map((e) => [e.episodeId, { label: e.label, state: e.state ?? 'on_its_way' }])).values()]);
    }
    throw new FixRefusedError(
      'nothing_safe',
      'Nothing in this season can be fixed safely as a whole. Fix the episodes one at a time.',
    );
  }
}

/** The plan's audit entry: enough to see later what was previewed and why it was allowed (no URL, no guid). */
function planSummary(plan: Exclude<FixPlan, { kind: 'language' }>): Record<string, unknown> {
  if (plan.kind === 'blocklist') {
    return {
      plan: 'blocklist',
      digest: plan.digest,
      grabHistoryId: plan.grab?.grabId ?? null,
      ...(plan.grabState ? { grabState: plan.grabState } : {}),
      packCost: plan.packCost.map((e) => e.label),
    };
  }
  if (plan.kind === 'delete') {
    return {
      plan: 'delete',
      digest: plan.digest,
      fileId: plan.file?.fileId ?? null,
      fileName: plan.file?.name ?? null,
      insteadOfPack: plan.insteadOfPack,
      ...(plan.packQueued ? { packQueued: plan.packQueued } : {}),
      replacement: {
        verdict: plan.replacement.verdict,
        title: plan.replacement.candidate?.title ?? null,
        group: plan.replacement.candidate?.releaseGroup ?? null,
        quality: plan.replacement.candidate?.qualityName ?? null,
        size: plan.replacement.candidate?.size ?? null,
      },
    };
  }
  return {
    plan: `season_${plan.mode}`,
    digest: plan.digest,
    chosen: plan.chosen.map((e) => e.label),
    // OP1563: by id, for a later "Search again". A whole-season search covers every episode that was chosen.
    searchEpisodeIds: [...new Set([...(plan.wholeSeason ? plan.chosen.map((e) => e.episodeId) : []), ...plan.searchEpisodeIds])],
    marks: plan.marks.map((m) => ({ grabHistoryId: m.grabId, episodes: m.episodes.map((e) => e.label) })),
    heldBack: plan.heldBack.map((h) => ({ chosen: h.chosen.map((e) => e.label), others: h.others.map((e) => e.label) })),
    noRecord: plan.noRecord.map((e) => e.label),
    deletes: plan.deletes.map((d) => d.episode.label),
    refused: plan.refused.map((d) => ({ episode: d.episode.label, verdict: d.replacement.verdict })),
  };
}
