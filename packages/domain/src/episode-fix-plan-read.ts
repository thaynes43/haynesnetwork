// ADR-130 (Proposed) / DESIGN-055 D-16 step 1 — the reads behind the one-press Fix's plan and its library census.
// READ-ONLY by construction: every *arr call here is a GET on the read client and every database call is a SELECT. The
// release list is an interactive search (it costs every indexer a hit), so it runs only when the caller asks for it.
import { and, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { fixRequests, mediaItems, notifications, repairRequests, titleChecks, type DbClient } from '@hnet/db';
import type { ArrReleaseHistoryRecord, SonarrConnection, SonarrEpisode, SonarrEpisodeFileRelease, SonarrMediaManagement } from '@hnet/arr';
import type { SeerrClient } from '@hnet/arr/read';
import type { ArrClientBundle } from './arr-clients';
import { resolveDb } from './db-client';
import {
  chooseReplacement,
  diagnoseEpisode,
  episodeCodeOf,
  episodesNamedBy,
  fixSlot,
  isPlainSpare,
  isTwin,
  parseRuntimeSeconds,
  runtimeNeighbours,
  twinFiles,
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

/** One file as the plan and the Copy Check read it. */
export function planFileFacts(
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
  seasonNumber: number;
  label: string;
  monitored: boolean;
  aired: boolean;
}

export type FixPlace =
  /** A spare episode of the same show. */
  | { kind: 'spare'; episode: PlannedPlace; alternatives: number; usable: PlannedPlace[] }
  /** The show has no usable spare episode: staff, before anything is downloaded. Another real show is never borrowed. */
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
  /** Seerr's request list: which seasons someone is still waiting for. Null: not read, and the plan says so. */
  seerr?: SeerrRequestReader | null;
  mediaItemId: string;
  episodeId: number;
  /** Run the live release search (every indexer is asked). Off: the plan says it did not. */
  search?: boolean;
  /** Releases earlier Fix Runs tried: their grabs name the spare episode, so this episode's history does not show them. */
  tried?: { titles: readonly string[]; guids: readonly string[] };
  now?: Date;
}

/** The queue also lists releases Sonarr accepted and has not sent to the downloader (its pending releases). */
function heldBySonarr(status: string | null | undefined): { held?: 'delay' | 'no_downloader' } {
  const s = (status ?? '').toLowerCase();
  if (s === 'downloadclientunavailable') return { held: 'no_downloader' };
  return s === 'delay' || s === 'fallback' ? { held: 'delay' } : {};
}

export type SeerrRequestReader = Pick<SeerrClient, 'getRequests'>;

/** Seerr's MediaRequestStatus: declined and completed requests are finished, everything else still waits (3.5.0). */
const SEERR_FINISHED = new Set([3, 5]);
const SEERR_PAGES_MAX = 50;

/**
 * The seasons an unfinished Seerr request includes, by the show's TVDB id. Seerr marks a season available the moment its
 * episodes are all there, and then tells the requester so; a file on a spare episode for a minute can cause that. Null
 * when Seerr is absent or cannot be read to the end.
 */
export async function awaitedSeerrSeasons(seerr: SeerrRequestReader | null | undefined): Promise<Map<number, Set<number>> | null> {
  if (!seerr) return null;
  const out = new Map<number, Set<number>>();
  let skip = 0;
  try {
    for (let page = 0; page < SEERR_PAGES_MAX; page += 1) {
      const body = await seerr.getRequests({ take: 100, skip });
      for (const r of body.results) {
        if (r.type !== 'tv' || SEERR_FINISHED.has(r.status) || r.media.tvdbId == null) continue;
        const seasons = out.get(r.media.tvdbId) ?? new Set<number>();
        for (const s of r.seasons ?? []) seasons.add(s.seasonNumber);
        out.set(r.media.tvdbId, seasons);
      }
      skip += body.results.length;
      if (body.results.length === 0 || skip >= body.pageInfo.results) return out;
    }
  } catch {
    return null;
  }
  return null;
}

const NO_SEASONS: ReadonlySet<number> = new Set();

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
    const alike = files.filter((f) => isTwin(file, f)).length;
    if (alike > 0 && diagnosis.twins.length === 0) couldNotTell.push(`Whether another file of the show holds the same content: ${alike} file(s) have nearly this size and length, in a show where that happens by chance.`);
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
          tried: [...triedNames(history, slotIds, since), ...(input.tried?.titles ?? [])],
          triedGuids: input.tried?.guids,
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
    const awaited = await awaitedSeerrSeasons(input.seerr);
    const { usable, excluded } = spareEpisodes(episodes, {
      now,
      slotIds,
      queuedEpisodeIds: queuedIds,
      requestedEpisodeIds,
      namedEpisodeIds: named,
      unmonitoredOnly: settings.unmonitorsDeleted === true,
      awaitedSeasons: awaited ? (awaited.get(series.tvdbId) ?? NO_SEASONS) : undefined,
    });
    if (!awaited) couldNotTell.push('Which seasons someone is still waiting for in Seerr: it was not read, so an episode that would complete its season is left out.');
    for (const x of excluded) sparesLeftOut[x.why] = (sparesLeftOut[x.why] ?? 0) + 1;
    place =
      usable.length > 0
        ? { kind: 'spare', episode: placeOf(usable[0]!, now), alternatives: usable.length - 1, usable: usable.map((e) => placeOf(e, now)) }
        : { kind: 'none', why: 'this show has no spare episode a run may use' };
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
  seasonNumber: e.seasonNumber,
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

// ---------------------------------------------------------------------------------------------------------------------
// The census
// ---------------------------------------------------------------------------------------------------------------------

/** Size-difference buckets for file pairs of one show with the same length. */
export const TWIN_CENSUS_BUCKETS = [0, TWIN_SIZE_BYTES, 64 * 1024, 1024 * 1024] as const;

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
    /** Shows with an episode the full rule allows (not queued, and nobody waits for its season in Seerr). */
    seriesWithUsable: number;
    /** Of those, the shows a ban on completing a season would take away again. */
    usableOnlyByCompletingASeason: number;
    /** False: Seerr was not read, so an episode that would complete its season was left out. */
    seerrRead: boolean;
    seriesWithNone: number;
    continuingWithNone: number;
    filesInSeriesWithNone: number;
    largestWithNone: Array<{ title: string; files: number }>;
  };
  runtimes: {
    unknown: number;
    /** Files with another file of the season of exactly the same length. */
    sameSecond: number;
    /** Files where a length says nothing (enough neighbours within a second). */
    lengthSaysNothing: number;
  };
  twins: {
    /** Pairs within TWIN_SIZE_BYTES that are not believed: a file with two look-alikes, or a show with many. */
    ignored: number;
    /** The shows with too many such pairs to believe any. */
    manyInShow: string[];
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
  seerr?: SeerrRequestReader | null;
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
  const awaited = await awaitedSeerrSeasons(input.seerr);
  const queuedEpisodeIds = new Set(queue.flatMap((r) => (r.episodeId != null ? [r.episodeId] : [])));
  const shows = all.filter((s) => s.statistics.episodeFileCount > 0).sort((a, b) => a.sortTitle.localeCompare(b.sortTitle));
  const out: FixCensus = {
    seriesRead: 0,
    seriesFailed: [],
    files: 0,
    spares: { seriesWithPlain: 0, seriesWithPlainUnmonitored: 0, seriesWithUsable: 0, usableOnlyByCompletingASeason: 0, seerrRead: awaited !== null, seriesWithNone: 0, continuingWithNone: 0, filesInSeriesWithNone: 0, largestWithNone: [] },
    runtimes: { unknown: 0, sameSecond: 0, lengthSaysNothing: 0 },
    twins: { ignored: 0, manyInShow: [], sameLengthPairsWithin: TWIN_CENSUS_BUCKETS.map((b) => ({ bytes: b, pairs: 0 })), closeSizeOtherLength: 0, pairs: [] },
    settings: { ...settings, searchesAfterFailure: downloads.autoRedownloadFailed === true },
    connections,
  };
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
    const rules = { now, queuedEpisodeIds, unmonitoredOnly: settings.unmonitorsDeleted === true };
    const awaitedSeasons = awaited ? (awaited.get(s.tvdbId) ?? NO_SEASONS) : undefined;
    const usable = spareEpisodes(episodes, { ...rules, awaitedSeasons }).usable;
    if (usable.length > 0) {
      out.spares.seriesWithUsable += 1;
      const kept = new Set(spareEpisodes(episodes, rules).usable.map((e) => e.id));
      if (!usable.some((e) => kept.has(e.id))) out.spares.usableOnlyByCompletingASeason += 1;
    } else {
      out.spares.seriesWithNone += 1;
      if (!s.ended) out.spares.continuingWithNone += 1;
      out.spares.filesInSeriesWithNone += files.length;
      out.spares.largestWithNone.push({ title: s.title, files: files.length });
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
    const twins = twinFiles(files.filter((f) => labels.has(f.id)));
    out.twins.ignored += twins.ignored;
    if (twins.manyInShow) out.twins.manyInShow.push(s.title);
    for (const [a, b] of twins.pairs) {
      out.twins.pairs.push({ show: s.title, seriesId: s.id, a: labels.get(a.id)!, b: labels.get(b.id)!, sizeDifference: b.size! - a.size!, runtimeSeconds: a.runtimeSeconds! });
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
  out.twins.manyInShow.sort((a, b) => a.localeCompare(b));
  out.twins.pairs.sort((a, b) => a.sizeDifference - b.sizeDifference || a.show.localeCompare(b.show) || a.a.localeCompare(b.a));
  return out;
}
