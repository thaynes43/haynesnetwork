// ADR-129 (Proposed) / DESIGN-055 D-16 step 1 — the reads behind the one-press Fix's plan and its library census.
// READ-ONLY by construction: every *arr call here is a GET on the read client and every database call is a SELECT. The
// release list is an interactive search (it costs every indexer a hit), so it runs only when the caller asks for it.
import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { fixRequests, mediaItems, notifications, repairRequests, titleChecks, type DbClient } from '@hnet/db';
import type { ArrReleaseHistoryRecord, SonarrConnection, SonarrEpisode, SonarrEpisodeFileRelease, SonarrMediaManagement } from '@hnet/arr';
import type { ArrClientBundle } from './arr-clients';
import { resolveDb } from './db-client';
import {
  chooseReplacement,
  diagnoseEpisode,
  episodeCodeOf,
  episodesNamedBy,
  fixSlot,
  guestEpisodes,
  isPlainSpare,
  isTwin,
  parseRuntimeSeconds,
  runtimeNeighbours,
  spareEpisodes,
  RUNTIME_VOID_NEIGHBOURS,
  TWIN_SIZE_BYTES,
  type FixDiagnosis,
  type FixPlanEpisode,
  type FixPlanFile,
  type ReleaseChoice,
  type SpareExclusion,
} from './episode-fix-plan';
import { FixTargetRequiredError, LedgerItemTombstonedError, NotFoundError } from './errors';
import { languageCodeFromArrName, parseAudioLanguages } from './fix-guards';
import { fileIdentity } from './fix-plan';
import { OPEN_FIX_STATUSES } from './fix-requests';
import { episodeLabel, guardArrCall } from './media-children';
import { queueRecordState } from './queue-aware-search';
import { OPEN_REPAIR_STATUSES } from './repair-requests';
import { isLibraryFileName } from './title-check';

/** How far back an earlier try counts (D-16). */
export const FIX_TRIED_WINDOW_MS = 30 * 86_400_000;
const PLAYBACK_WINDOW_MS = 48 * 3_600_000;
/** How many other shows are read for Guest Episodes before the plan says it found none. */
export const GUEST_SHOWS_READ_MAX = 25;
const SEARCH_COMMANDS = new Set(['EpisodeSearch', 'SeasonSearch', 'SeriesSearch', 'MissingEpisodeSearch', 'CutoffUnmetEpisodeSearch']);

const planEpisode = (e: SonarrEpisode): FixPlanEpisode => ({
  id: e.id,
  seasonNumber: e.seasonNumber,
  episodeNumber: e.episodeNumber,
  title: e.title,
  monitored: e.monitored,
  airDateUtc: e.airDateUtc ?? null,
  episodeFileId: e.hasFile && e.episodeFileId ? e.episodeFileId : null,
});

function planFileFacts(
  f: SonarrEpisodeFileRelease,
  history: readonly ArrReleaseHistoryRecord[],
  judgedName: string | null,
): FixPlanFile {
  const identity = fileIdentity(f, history);
  const names = [identity.sceneName, identity.releaseName, judgedName]
    .map((n) => n?.trim() ?? '')
    .filter((n) => n !== '' && !isLibraryFileName(n));
  return {
    id: f.id,
    size: f.size ?? null,
    runtimeSeconds: parseRuntimeSeconds(f.mediaInfo?.runTime),
    audioStreamCount: f.mediaInfo?.audioStreamCount ?? null,
    resolution: f.mediaInfo?.resolution ?? null,
    audioLanguages: f.mediaInfo?.audioLanguages ?? null,
    subtitles: f.mediaInfo?.subtitles ?? null,
    names: [...new Set(names)],
    identity,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// One episode
// ---------------------------------------------------------------------------------------------------------------------

export interface PlannedPlace {
  episodeId: number;
  label: string;
  monitored: boolean;
  aired: boolean;
}

export type FixPlace =
  /** A spare episode of the same show. */
  | { kind: 'spare'; episode: PlannedPlace; alternatives: number }
  /** Two spare episodes of other shows in the same root folder (one when there is no current file to copy). */
  | { kind: 'guest'; episodes: Array<PlannedPlace & { show: string; seriesId: number }> }
  | { kind: 'none'; why: string }
  /** The remedy needs no new file. */
  | { kind: 'not_needed' };

export interface EpisodeFixPlan {
  seriesId: number;
  title: string;
  /** Every episode the file covers. */
  episodes: Array<{ id: number; label: string }>;
  file: { id: number; size: number | null; runtimeSeconds: number | null; group: string | null; quality: string | null; names: string[] } | null;
  diagnosis: FixDiagnosis;
  /** Null when no search was asked for, or the remedy needs no release. */
  releases: (ReleaseChoice & { searched: number }) | null;
  place: FixPlace;
  /** File-less episodes of the show that were left out, by reason. */
  sparesLeftOut: Partial<Record<SpareExclusion | 'monitored', number>>;
  settings: SonarrMediaManagement;
  /** Plain sentences: what this plan could not tell. */
  couldNotTell: string[];
}

export interface PlanEpisodeFixInput {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  mediaItemId: string;
  episodeId: number;
  /** Run the live release search (every indexer is asked). Off: the plan says it did not. */
  search?: boolean;
  now?: Date;
}

/** The queue also lists releases Sonarr accepted and has not sent to the downloader (its pending releases). */
function heldBySonarr(status: string | null | undefined): { held?: 'delay' | 'no_downloader' } {
  const s = (status ?? '').toLowerCase();
  if (s === 'downloadclientunavailable') return { held: 'no_downloader' };
  return s === 'delay' || s === 'fallback' ? { held: 'delay' } : {};
}

const needsNewFile = (d: FixDiagnosis) => d.remedy === 'replace' || d.remedy === 'get_a_copy';

/** D-16 step 1 — what one press of Fix on this episode would do. Reads only. */
export async function planEpisodeFix(input: PlanEpisodeFixInput): Promise<EpisodeFixPlan> {
  const db = resolveDb(input.db);
  const now = input.now ?? new Date();
  const [item] = await db
    .select({
      id: mediaItems.id,
      arrKind: mediaItems.arrKind,
      arrItemId: mediaItems.arrItemId,
      tvdbId: mediaItems.tvdbId,
      title: mediaItems.title,
      deletedFromArrAt: mediaItems.deletedFromArrAt,
    })
    .from(mediaItems)
    .where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (item.arrKind !== 'sonarr') throw new FixTargetRequiredError('This plan is for one TV episode.');
  if (item.deletedFromArrAt !== null) throw new LedgerItemTombstonedError(`Media item ${item.id} is tombstoned`);

  const sonarr = input.arr.read.sonarr;
  const seriesId = item.arrItemId;
  const [series, rawEpisodes, rawFiles, history, queue, commands, settings] = await guardArrCall(`sonarr reads for series ${seriesId}`, () =>
    Promise.all([
      sonarr.getSeriesById(seriesId),
      sonarr.listEpisodes(seriesId),
      sonarr.listEpisodeFileReleases(seriesId),
      sonarr.getSeriesReleaseHistory(seriesId),
      sonarr.getQueue(seriesId),
      sonarr.listCommands(),
      sonarr.getMediaManagement(),
    ]),
  );
  const episodes = rawEpisodes.map(planEpisode);
  const slot = fixSlot(episodes, input.episodeId);
  if (slot.length === 0) throw new NotFoundError(`sonarr episode ${input.episodeId} not found on series ${seriesId}`);
  const slotIds = new Set(slot.map((e) => e.id));
  const judged = new Map(
    (
      await db
        .select({ fileId: titleChecks.episodeFileId, name: titleChecks.sourceTitle })
        .from(titleChecks)
        .where(and(eq(titleChecks.instance, 'sonarr'), eq(titleChecks.seriesId, seriesId)))
    ).map((r) => [r.fileId, r.name] as const),
  );
  const files = rawFiles.map((f) => planFileFacts(f, history, judged.get(f.id) ?? null));
  const file = files.find((f) => f.id === slot[0]!.episodeFileId) ?? null;
  const since = new Date(now.getTime() - FIX_TRIED_WINDOW_MS);

  const recent = await db
    .select({ reason: fixRequests.reason, status: fixRequests.status, createdAt: fixRequests.createdAt })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.mediaItemId, item.id),
        inArray(fixRequests.targetArrChildId, [...slotIds]),
        gte(fixRequests.createdAt, since),
      ),
    )
    .orderBy(desc(fixRequests.createdAt));
  const requestedEpisodeIds = await openRequestEpisodes(db, item.id);
  const [errors] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(
      and(
        eq(notifications.source, 'tautulli'),
        inArray(notifications.type, ['error', 'pberror']),
        gte(notifications.occurredAt, new Date(now.getTime() - PLAYBACK_WINDOW_MS)),
        item.tvdbId === null
          ? eq(notifications.mediaItemId, item.id)
          : or(eq(notifications.mediaItemId, item.id), eq(notifications.tvdbId, item.tvdbId)),
      ),
    );
  const seasons = new Set(slot.map((e) => e.seasonNumber));
  const runningSearches = commands
    .filter((c) => {
      if (!SEARCH_COMMANDS.has(c.name) || !['queued', 'started'].includes(c.status.toLowerCase())) return false;
      const b = c.body;
      if (b?.episodeIds && b.episodeIds.length > 0) return b.episodeIds.some((id) => slotIds.has(id));
      if (b?.seriesId != null && b.seriesId !== seriesId) return false;
      return b?.seasonNumber == null || c.name !== 'SeasonSearch' || seasons.has(b.seasonNumber);
    })
    .map((c) => c.name);

  const diagnosis = diagnoseEpisode({
    episodes,
    files,
    episodeId: input.episodeId,
    queue: queue.map((r) => ({
      // A record with no episode may hold this one when it names the season, or nothing at all.
      episodeId: r.episodeId ?? (r.seasonNumber == null || seasons.has(r.seasonNumber) ? slot[0]!.id : null),
      title: r.title ?? null,
      state: queueRecordState(r),
      ...heldBySonarr(r.status),
    })),
    runningSearches,
    recentFixes: recent.map((r) => ({ reason: r.reason, status: r.status, at: r.createdAt.toISOString() })),
    originalLanguage: languageCodeFromArrName(series.originalLanguage?.name),
    playbackErrors: errors?.n ?? 0,
  });

  const couldNotTell: string[] = [];
  if (file) couldNotTell.push('Whether the picture is the right episode. Nothing here can see it; only a person can.');
  if (file && file.runtimeSeconds === null) couldNotTell.push("The file's length: Sonarr has no media info for it, so a copy of another episode cannot be found.");
  if (file) {
    const unmeasured = files.filter((f) => f.id !== file.id && (f.runtimeSeconds === null || !f.size)).length;
    if (unmeasured > 0) couldNotTell.push(`Whether ${unmeasured} other file(s) of the show hold the same content: Sonarr has no length or size for them.`);
    const seasonFiles = files.filter((f) => episodes.some((e) => e.episodeFileId === f.id && seasons.has(e.seasonNumber)));
    const twinIds = new Set(diagnosis.twins.map((t) => t.fileId));
    const near = runtimeNeighbours(file, seasonFiles.filter((f) => !twinIds.has(f.id)));
    if (near >= RUNTIME_VOID_NEIGHBOURS) {
      couldNotTell.push(`Which episode a new copy is, from its length: ${near} other file(s) of the season are within a second of this one. Only a copy of nearly the same size would be caught.`);
    }
    if (parseAudioLanguages(file.audioLanguages).length > 1) couldNotTell.push('Which sound track a player starts with: Sonarr gives the order of the tracks, not the one marked as default.');
    if (file.names.length === 0) couldNotTell.push('What the file was posted as: no release name is known for it.');
  }
  if (diagnosis.evidence.some((e) => e.source === 'subtitles')) couldNotTell.push('Whether there is a subtitle file beside the video.');
  if ((errors?.n ?? 0) > 0) couldNotTell.push('Which episode the failed plays were of.');

  let releases: EpisodeFixPlan['releases'] = null;
  let place: FixPlace = { kind: 'not_needed' };
  const sparesLeftOut: EpisodeFixPlan['sparesLeftOut'] = {};
  if (needsNewFile(diagnosis)) {
    if (input.search) {
      const season = slot[0]!.seasonNumber;
      const listed = await guardArrCall('sonarr release search', () => sonarr.listSeasonReleases(seriesId, season));
      const target = slot.find((e) => e.id === input.episodeId)!;
      releases = {
        ...chooseReplacement({
          releases: listed,
          target: {
            kind: 'sonarr',
            seriesId,
            seriesYear: series.year ?? null,
            episodeId: target.id,
            seasonNumber: target.seasonNumber,
            episodeNumber: target.episodeNumber,
            label: episodeLabel(target.seasonNumber, target.episodeNumber, target.title ?? ''),
            seasonEpisodes: episodes
              .filter((e) => e.seasonNumber === target.seasonNumber)
              .map((e) => ({ id: e.id, seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber, title: e.title, hasFile: e.episodeFileId !== null })),
          },
          slot,
          current: file?.identity ?? null,
          tried: triedNames(history, slotIds, since),
          wrongContent: diagnosis.wrongContent,
          needsLanguages: diagnosis.needsLanguages,
        }),
        searched: listed.length,
      };
    } else {
      couldNotTell.push('Which release it would take: no search was run (it asks every indexer). Run it again with --search.');
    }
    const named = episodesNamedBy([...(file?.names ?? []), ...(releases?.ranked[0] ? [releases.ranked[0].title] : [])], episodes);
    // A record Sonarr could not match to an episode holds its whole season (or the whole show).
    const queuedIds = new Set(
      queue.flatMap((r) =>
        r.episodeId != null
          ? [r.episodeId]
          : episodes.filter((e) => r.seasonNumber == null || e.seasonNumber === r.seasonNumber).map((e) => e.id),
      ),
    );
    const { usable, excluded } = spareEpisodes(episodes, {
      now,
      slotIds,
      queuedEpisodeIds: queuedIds,
      requestedEpisodeIds,
      namedEpisodeIds: named,
      unmonitoredOnly: settings.unmonitorsDeleted === true,
    });
    for (const x of excluded) sparesLeftOut[x.why] = (sparesLeftOut[x.why] ?? 0) + 1;
    place =
      usable.length > 0
        ? { kind: 'spare', episode: placeOf(usable[0]!, now), alternatives: usable.length - 1 }
        : await findGuests({ db, arr: input.arr, exceptSeriesId: seriesId, rootFolder: series.rootFolderPath, want: file ? 2 : 1, now });
  }

  return {
    seriesId,
    title: item.title,
    episodes: slot.map((e) => ({ id: e.id, label: episodeLabel(e.seasonNumber, e.episodeNumber, e.title ?? '') })),
    file: file && {
      id: file.id,
      size: file.size,
      runtimeSeconds: file.runtimeSeconds,
      group: file.identity.releaseGroup,
      quality: file.identity.qualityName,
      names: file.names,
    },
    diagnosis,
    releases,
    place,
    sparesLeftOut,
    settings,
    couldNotTell,
  };
}

const placeOf = (e: FixPlanEpisode, now: Date): PlannedPlace => ({
  episodeId: e.id,
  label: episodeLabel(e.seasonNumber, e.episodeNumber, e.title ?? ''),
  monitored: e.monitored,
  aired: e.airDateUtc !== null && Date.parse(e.airDateUtc) < now.getTime(),
});

/** Release names Sonarr grabbed for the slot since `since`. */
function triedNames(history: readonly ArrReleaseHistoryRecord[], slotIds: ReadonlySet<number>, since: Date): string[] {
  return [
    ...new Set(
      history
        .filter(
          (h) =>
            h.eventType.toLowerCase() === 'grabbed' &&
            h.episodeId !== null &&
            slotIds.has(h.episodeId) &&
            h.sourceTitle !== null &&
            h.date !== null &&
            Date.parse(h.date) >= since.getTime(),
        )
        .map((h) => h.sourceTitle!),
    ),
  ];
}

/** Episodes of one title an open Fix or repair already holds. */
async function openRequestEpisodes(db: DbClient, mediaItemId: string): Promise<Set<number>> {
  const fixes = await db
    .select({ id: fixRequests.targetArrChildId })
    .from(fixRequests)
    .where(and(eq(fixRequests.mediaItemId, mediaItemId), inArray(fixRequests.status, [...OPEN_FIX_STATUSES])));
  const repairs = await db
    .select({ ids: repairRequests.targetChildIds })
    .from(repairRequests)
    .where(and(eq(repairRequests.mediaItemId, mediaItemId), inArray(repairRequests.status, [...OPEN_REPAIR_STATUSES])));
  return new Set([...fixes.flatMap((f) => (f.id === null ? [] : [f.id])), ...repairs.flatMap((r) => r.ids)]);
}

/** Shows with an open Fix or repair: never asked for a Guest Episode. */
async function busySeriesIds(db: DbClient): Promise<Set<number>> {
  const fixes = await db
    .select({ id: mediaItems.arrItemId })
    .from(fixRequests)
    .innerJoin(mediaItems, eq(mediaItems.id, fixRequests.mediaItemId))
    .where(and(eq(mediaItems.arrKind, 'sonarr'), inArray(fixRequests.status, [...OPEN_FIX_STATUSES])));
  const repairs = await db
    .select({ id: mediaItems.arrItemId })
    .from(repairRequests)
    .innerJoin(mediaItems, eq(mediaItems.id, repairRequests.mediaItemId))
    .where(and(eq(mediaItems.arrKind, 'sonarr'), inArray(repairRequests.status, [...OPEN_REPAIR_STATUSES])));
  return new Set([...fixes, ...repairs].map((r) => r.id));
}

const sameFolder = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

async function findGuests(input: {
  db: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  exceptSeriesId: number;
  rootFolder: string;
  want: number;
  now: Date;
}): Promise<FixPlace> {
  const sonarr = input.arr.read.sonarr;
  const [all, queue] = await guardArrCall('sonarr reads for guest episodes', () => Promise.all([sonarr.listSeries(), sonarr.getQueueAll()]));
  const busy = await busySeriesIds(input.db);
  const queued = new Set(queue.flatMap((r) => (r.seriesId != null ? [r.seriesId] : [])));
  const candidates = all
    .filter(
      (s) =>
        s.id !== input.exceptSeriesId &&
        sameFolder(s.rootFolderPath, input.rootFolder) &&
        s.statistics.episodeFileCount > 0 &&
        s.statistics.totalEpisodeCount > s.statistics.episodeFileCount &&
        !busy.has(s.id) &&
        !queued.has(s.id),
    )
    .sort((a, b) => Number(b.ended) - Number(a.ended) || Number(a.monitored) - Number(b.monitored) || a.sortTitle.localeCompare(b.sortTitle));
  const found: Array<PlannedPlace & { show: string; seriesId: number }> = [];
  let read = 0;
  for (const s of candidates) {
    if (found.length >= input.want || read >= GUEST_SHOWS_READ_MAX) break;
    read += 1;
    const episodes = (await guardArrCall(`sonarr GET /episode?seriesId=${s.id}`, () => sonarr.listEpisodes(s.id))).map(planEpisode);
    for (const e of guestEpisodes(episodes, { now: input.now }, input.want - found.length)) {
      found.push({ ...placeOf(e, input.now), show: s.title, seriesId: s.id });
    }
  }
  if (found.length < input.want) {
    return { kind: 'none', why: `this show has no spare episode, and ${read} other show(s) in ${input.rootFolder} gave ${found.length} of the ${input.want} needed` };
  }
  return { kind: 'guest', episodes: found };
}

// ---------------------------------------------------------------------------------------------------------------------
// The census
// ---------------------------------------------------------------------------------------------------------------------

/** Size-difference buckets for file pairs of one show with the same length. */
export const TWIN_CENSUS_BUCKETS = [4 * 1024, TWIN_SIZE_BYTES, 256 * 1024, 1024 * 1024, 5 * 1024 * 1024] as const;

export interface FixCensusTwin {
  show: string;
  seriesId: number;
  a: string;
  b: string;
  sizeDifference: number;
  runtimeSeconds: number;
}

export interface FixCensus {
  seriesRead: number;
  seriesFailed: string[];
  files: number;
  spares: {
    /** Shows with an episode that has no file and is outside its airing window (the 2026-12-29 count). */
    seriesWithPlain: number;
    seriesWithPlainUnmonitored: number;
    /** Shows with an episode the full rule allows (it would not complete its season, is not queued). */
    seriesWithUsable: number;
    seriesWithNone: number;
    continuingWithNone: number;
    filesInSeriesWithNone: number;
    largestWithNone: Array<{ title: string; files: number }>;
  };
  /** Guest Episodes each root folder can lend, and how many shows there need one. */
  guests: Array<{ rootFolder: string; available: number; showsWithout: number }>;
  runtimes: {
    unknown: number;
    /** Files with another file of the season of exactly the same length. */
    sameSecond: number;
    /** Files where a length says nothing (enough neighbours within a second). */
    lengthSaysNothing: number;
  };
  twins: {
    /** Same length and at most this many bytes apart, cumulative, pairs of files within one show. */
    sameLengthPairsWithin: Array<{ bytes: number; pairs: number }>;
    /** Pairs that close in size with DIFFERENT lengths: how often size alone would be wrong. */
    closeSizeOtherLength: number;
    pairs: FixCensusTwin[];
  };
  settings: SonarrMediaManagement & { searchesAfterFailure: boolean };
  connections: SonarrConnection[];
}

export interface FixCensusInput {
  arr: Pick<ArrClientBundle, 'read'>;
  /** Shows read at the same time (1 to 4). */
  concurrency?: number;
  now?: Date;
  onProgress?: (done: number, total: number) => void;
}

/** D-16 step 1 — the library's spare episodes, equal lengths and Twin Files, and what Sonarr is set to do. Two GETs a show. */
export async function runFixCensus(input: FixCensusInput): Promise<FixCensus> {
  const sonarr = input.arr.read.sonarr;
  const now = input.now ?? new Date();
  const [all, queue, settings, downloads, connections] = await guardArrCall('sonarr census reads', () =>
    Promise.all([sonarr.listSeries(), sonarr.getQueueAll(), sonarr.getMediaManagement(), sonarr.getDownloadClientConfig(), sonarr.listConnections()]),
  );
  const queuedEpisodeIds = new Set(queue.flatMap((r) => (r.episodeId != null ? [r.episodeId] : [])));
  const shows = all.filter((s) => s.statistics.episodeFileCount > 0).sort((a, b) => a.sortTitle.localeCompare(b.sortTitle));
  const out: FixCensus = {
    seriesRead: 0,
    seriesFailed: [],
    files: 0,
    spares: { seriesWithPlain: 0, seriesWithPlainUnmonitored: 0, seriesWithUsable: 0, seriesWithNone: 0, continuingWithNone: 0, filesInSeriesWithNone: 0, largestWithNone: [] },
    guests: [],
    runtimes: { unknown: 0, sameSecond: 0, lengthSaysNothing: 0 },
    twins: { sameLengthPairsWithin: TWIN_CENSUS_BUCKETS.map((b) => ({ bytes: b, pairs: 0 })), closeSizeOtherLength: 0, pairs: [] },
    settings: { ...settings, searchesAfterFailure: downloads.autoRedownloadFailed === true },
    connections,
  };
  const guests = new Map<string, { available: number; showsWithout: number }>();
  const widest = TWIN_CENSUS_BUCKETS[TWIN_CENSUS_BUCKETS.length - 1]!;
  let next = 0;
  let finished = 0;

  const readOne = async (s: (typeof shows)[number]) => {
    const [rawEpisodes, rawFiles] = await Promise.all([sonarr.listEpisodes(s.id), sonarr.listEpisodeFileReleases(s.id)]);
    const episodes = rawEpisodes.map(planEpisode);
    const files = rawFiles.map((f) => ({ id: f.id, size: f.size ?? null, runtimeSeconds: parseRuntimeSeconds(f.mediaInfo?.runTime) }));
    out.seriesRead += 1;
    out.files += files.length;

    const plain = episodes.filter((e) => isPlainSpare(e, now));
    if (plain.length > 0) out.spares.seriesWithPlain += 1;
    if (plain.some((e) => !e.monitored)) out.spares.seriesWithPlainUnmonitored += 1;
    const root = guests.get(s.rootFolderPath) ?? { available: 0, showsWithout: 0 };
    guests.set(s.rootFolderPath, root);
    root.available += guestEpisodes(episodes, { now, queuedEpisodeIds }, Number.POSITIVE_INFINITY).length;
    if (spareEpisodes(episodes, { now, queuedEpisodeIds, unmonitoredOnly: settings.unmonitorsDeleted === true }).usable.length > 0) {
      out.spares.seriesWithUsable += 1;
    } else {
      out.spares.seriesWithNone += 1;
      if (!s.ended) out.spares.continuingWithNone += 1;
      out.spares.filesInSeriesWithNone += files.length;
      out.spares.largestWithNone.push({ title: s.title, files: files.length });
      root.showsWithout += 1;
    }

    const labels = new Map<number, string>();
    const seasonOf = new Map<number, number>();
    for (const e of episodes) {
      if (e.episodeFileId === null) continue;
      const had = labels.get(e.episodeFileId);
      labels.set(e.episodeFileId, had ? `${had}+${episodeCodeOf(e)}` : episodeCodeOf(e));
      if (!seasonOf.has(e.episodeFileId)) seasonOf.set(e.episodeFileId, e.seasonNumber);
    }
    const bySeason = new Map<number, typeof files>();
    for (const f of files) {
      const season = seasonOf.get(f.id);
      if (season === undefined) continue;
      bySeason.set(season, [...(bySeason.get(season) ?? []), f]);
    }
    for (const season of bySeason.values()) {
      for (const f of season) {
        if (f.runtimeSeconds === null) {
          out.runtimes.unknown += 1;
          continue;
        }
        if (season.some((o) => o.id !== f.id && o.runtimeSeconds === f.runtimeSeconds)) out.runtimes.sameSecond += 1;
        if (runtimeNeighbours(f, season) >= RUNTIME_VOID_NEIGHBOURS) out.runtimes.lengthSaysNothing += 1;
      }
    }
    const sized = files.filter((f) => f.size && f.runtimeSeconds !== null && labels.has(f.id)).sort((a, b) => a.size! - b.size!);
    for (let i = 0; i < sized.length; i += 1) {
      for (let j = i + 1; j < sized.length && sized[j]!.size! - sized[i]!.size! <= widest; j += 1) {
        const a = sized[i]!;
        const b = sized[j]!;
        const difference = b.size! - a.size!;
        if (a.runtimeSeconds !== b.runtimeSeconds) {
          if (difference <= TWIN_SIZE_BYTES) out.twins.closeSizeOtherLength += 1;
          continue;
        }
        for (const bucket of out.twins.sameLengthPairsWithin) if (difference <= bucket.bytes) bucket.pairs += 1;
        if (isTwin(a, b)) {
          out.twins.pairs.push({ show: s.title, seriesId: s.id, a: labels.get(a.id)!, b: labels.get(b.id)!, sizeDifference: difference, runtimeSeconds: a.runtimeSeconds! });
        }
      }
    }
  };
  const worker = async () => {
    while (next < shows.length) {
      const s = shows[next]!;
      next += 1;
      try {
        await readOne(s);
      } catch (err) {
        out.seriesFailed.push(`${s.title}: ${err instanceof Error ? err.message : 'read failed'}`);
      }
      finished += 1;
      input.onProgress?.(finished, shows.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, Math.max(1, input.concurrency ?? 2)) }, worker));
  out.spares.largestWithNone = out.spares.largestWithNone.sort((a, b) => b.files - a.files || a.title.localeCompare(b.title)).slice(0, 10);
  out.guests = [...guests].map(([rootFolder, g]) => ({ rootFolder, ...g })).sort((a, b) => a.rootFolder.localeCompare(b.rootFolder));
  out.twins.pairs.sort((a, b) => a.sizeDifference - b.sizeDifference || a.show.localeCompare(b.show) || a.a.localeCompare(b.a));
  return out;
}
