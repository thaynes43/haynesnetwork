// ADR-130 (Proposed) / DESIGN-055 D-16 step 1 — the reads behind the one-press Fix's plan and its library census.
// READ-ONLY by construction: every *arr call here is a GET on the read client and every database call is a SELECT. The
// release list is an interactive search (it costs every indexer a hit), so it runs only when the caller asks for it.
import { and, desc, eq, gt, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { episodeFixRuns, fixRequests, mediaItems, notifications, repairRequests, titleChecks, type DbClient, type EpisodeFixRunRow } from '@hnet/db';
import { ArrHttpError, isKeepMark, type ArrCommandStatus, type ArrReleaseHistoryRecord, type SonarrConnection, type SonarrEpisode, type SonarrEpisodeFileRelease, type SonarrMediaManagement } from '@hnet/arr';
import type { SeerrClient } from '@hnet/arr/read';
import type { ArrClientBundle } from './arr-clients';
import { resolveDb } from './db-client';
import { chooseFixClient, readFixClient, sonarrAvoidsAClient, type FixClient, type FixClientAddress } from './episode-fix-client';
import {
  chooseReplacement,
  chooseStagingEpisodes,
  diagnoseEpisode,
  episodeCodeOf,
  episodesNamedBy,
  fixSlot,
  GROUP_SAYS_NOTHING,
  isPlainSpare,
  isTwin,
  languagesNeeded,
  lengthOfShow,
  LONG_RUNTIME_RATIO,
  mayBeDolbyVisionOnly,
  minutesForSize,
  parseRuntimeSeconds,
  runtimeNeighbours,
  twinFiles,
  spareEpisodes,
  RUNTIME_VOID_NEIGHBOURS,
  TWIN_SIZE_BYTES,
  type FixCause,
  type FixDiagnosis,
  type FixPlanEpisode,
  type FixPlanFile,
  type ReleaseChoice,
  type SpareExclusion,
  type SpareRules,
} from './episode-fix-plan';
import { isNamesakeTitle, namesakeMatches, wholeShowIsAnother, type Namesake, type NamesakeMatch } from './episode-fix-namesake';
import { qualityBeforeMark } from './episode-fix-run';
import { FixTargetRequiredError, LedgerItemTombstonedError, NotFoundError } from './errors';
import { languageCodeFromArrName, parseAudioLanguages } from './fix-guards';
import { fileIdentity } from './fix-plan';
import { OPEN_FIX_STATUSES, openFixesBeside } from './fix-requests';
import { getFixStagingShow, placesOnStagingShow, readStagingShow, readStagingShowUser } from './fix-staging-show';
import { episodeLabel, guardArrCall } from './media-children';
import { queueRecordState } from './queue-state';
import { OPEN_REPAIR_STATUSES } from './repair-requests';
import { isLibraryFileName } from './title-check';

/** How far back an earlier try counts (D-16). */
export const FIX_TRIED_WINDOW_MS = 30 * 86_400_000;
const PLAYBACK_WINDOW_MS = 48 * 3_600_000;
const SEARCH_COMMANDS = new Set(['EpisodeSearch', 'SeasonSearch', 'SeriesSearch', 'MissingEpisodeSearch', 'CutoffUnmetEpisodeSearch']);
/** Is this a queued or running search of Sonarr's that can take a release for one of these episodes? */
export function searchReaches(c: ArrCommandStatus, at: { seriesId: number; episodeIds: ReadonlySet<number>; seasons: ReadonlySet<number> }): boolean {
  if (!SEARCH_COMMANDS.has(c.name) || !['queued', 'started'].includes(c.status.toLowerCase())) return false;
  const b = c.body;
  if (b?.episodeIds && b.episodeIds.length > 0) return b.episodeIds.some((id) => at.episodeIds.has(id));
  if (b?.seriesId != null && b.seriesId !== at.seriesId) return false;
  return b?.seasonNumber == null || c.name !== 'SeasonSearch' || at.seasons.has(b.seasonNumber);
}

/** One episode as the plan and the Copy Check read it. */
export const planEpisodeFacts = (e: SonarrEpisode, show: { runtime?: number }): FixPlanEpisode => ({
  id: e.id,
  seasonNumber: e.seasonNumber,
  episodeNumber: e.episodeNumber,
  title: e.title,
  monitored: e.monitored,
  airDateUtc: e.airDateUtc ?? null,
  episodeFileId: e.hasFile && e.episodeFileId ? e.episodeFileId : null,
  runtimeMinutes: e.runtime || show.runtime || null,
  finale: !!e.finaleType,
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
    dynamicRange: f.mediaInfo?.videoDynamicRangeType ?? null,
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
  /** Spare episodes of the same show: one for each episode of the file, all in one season. */
  | { kind: 'spare'; episodes: PlannedPlace[]; alternatives: number; usable: PlannedPlace[] }
  /**
   * The show has no episode without a file, and the Staging Show is on (D-16 decision 16): `episodes` take the new copy and `safe` the old
   * file. `inUseBy`: another open Fix Run has it now, and this one has to wait for it.
   */
  | { kind: 'show'; seriesId: number; title: string; path: string; episodes: PlannedPlace[]; safe: PlannedPlace[]; inUseBy: string | null }
  /** No spare episode can be used now: nothing is downloaded. Another real show is never borrowed. `because`: see `NoPlace`. */
  | { kind: 'none'; why: string; because: NoPlace }
  /** The remedy needs no new file. */
  | { kind: 'not_needed' };

/**
 * What an absent place is about. `soon`: another Fix, a download or a request has the spare episode, and lets go of it. `later`: it airs about now,
 * someone waits for its season, or it cannot be told whether someone does. `setting`: Sonarr would stop monitoring it, which its own setting decides. `file`: there is one, and
 * not for this file. `show`: there is none at all. `staging`: the same, and the Staging Show is on, but
 * cannot be used: it is not as staff set it up, or an earlier Fix left its safe copy there.
 */
export type NoPlace = 'soon' | 'later' | 'setting' | 'file' | 'show' | 'staging';
const LETS_GO: Partial<Record<SpareExclusion | 'monitored', NoPlace>> = {
  held_by_a_fix: 'soon',
  in_queue: 'soon',
  open_request: 'soon',
  aired_or_airing_soon: 'later',
  season_awaited_in_seerr: 'later',
  // Only left out while Seerr's requests are unclear or were not read, and a request ends.
  would_complete_season: 'later',
  monitored: 'setting',
};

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
  /** What Seerr's open requests mean for the spare episodes, for staff, with the numbers of the requests. Null: they are in no way. */
  seerrRequests: string | null;
  /** `searchesAfterFailure`: Sonarr's Redownload Failed. With it on, a blocked copy makes Sonarr search for the spare episode. */
  settings: SonarrMediaManagement & { searchesAfterFailure: boolean };
  /** The client Sonarr would send the download to, or why a Fix may not download for this show (decision 11). */
  downloadClient: FixClient;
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
  /** The download clients this app reads. */
  clientAddresses: readonly FixClientAddress[];
  /** The best quality of the show's profile, for a run that marks the current file with it (decision 14). */
  bestQualityId?: number;
  /** Run the live release search (every indexer is asked). Off: the plan says it did not. */
  search?: boolean;
  /** Releases earlier Fix Runs tried: their grabs name the spare episode, so this episode's history does not show them. */
  tried?: { titles: readonly string[]; guids: readonly string[] };
  /**
   * The run that asks has already found the current file to be another show of the same name, and the file is unchanged. That was known by files that
   * may be repaired by now, or gone from the other show, so this plan keeps it, unless it leaves the episode to a person or waits.
   */
  isAnotherShow?: boolean;
  /** The Fix Request of the run that asks: it is not an earlier Fix. */
  exceptFixRequestId?: string;
  /** The run that asks. It checks every copy in one place: on the Staging Show once it has used that, and never there after a spare episode. */
  stagingRun?: Pick<EpisodeFixRunRow, 'stagingSeriesId' | 'stagingFolder' | 'stagingEpisodeIds' | 'safeEpisodeIds'>;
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

/** What Seerr's unfinished series requests say, by show. */
interface SeerrWaiting {
  seasons: Map<number, Set<number>>;
  /** Every such request of a show, by TVDB id. */
  requests: Map<number, number[]>;
  /** The requests that do not say which seasons, by TVDB id, and those without a TVDB id, by TMDB id. */
  unsureTvdb: Map<number, number[]>;
  unsureTmdb: Map<number, number[]>;
  /** The requests that name no show at all: they could be for any. */
  unsureAny: number[];
}
const addTo = (all: Map<number, number[]>, key: number, id: number) => void all.set(key, [...(all.get(key) ?? []), id]);

/**
 * The seasons an unfinished Seerr request includes, by the show's TVDB id. Seerr marks a season available the moment its
 * episodes are all there, and then tells the requester so; a file on a spare episode for a minute can cause that. Null
 * when Seerr is absent or cannot be read to the end.
 */
export async function awaitedSeerrSeasons(seerr: SeerrRequestReader | null | undefined): Promise<SeerrWaiting | null> {
  if (!seerr) return null;
  const out: SeerrWaiting = { seasons: new Map(), requests: new Map(), unsureTvdb: new Map(), unsureTmdb: new Map(), unsureAny: [] };
  let skip = 0;
  try {
    for (let page = 0; page < SEERR_PAGES_MAX; page += 1) {
      const body = await seerr.getRequests({ take: 100, skip });
      for (const r of body.results) {
        if (r.type !== 'tv' || SEERR_FINISHED.has(r.status)) continue;
        const { tvdbId, tmdbId } = r.media;
        if (tvdbId == null) {
          if (tmdbId == null) out.unsureAny.push(r.id);
          else addTo(out.unsureTmdb, tmdbId, r.id);
          continue;
        }
        addTo(out.requests, tvdbId, r.id);
        if (!r.seasons || r.seasons.length === 0) addTo(out.unsureTvdb, tvdbId, r.id);
        const seasons = out.seasons.get(tvdbId) ?? new Set<number>();
        for (const s of r.seasons ?? []) seasons.add(s.seasonNumber);
        out.seasons.set(tvdbId, seasons);
      }
      skip += body.results.length;
      if (body.results.length === 0 || skip >= body.pageInfo.results) return out;
    }
  } catch {
    return null;
  }
  return null;
}

/** The Seerr half of the spare-episode rules for one show, and what could not be told about it. */
export function seerrRulesFor(
  waiting: SeerrWaiting | null,
  show: { tvdbId: number; tmdbId?: number; seriesType: string },
  seasonNumbers: ReadonlySet<number>,
): Pick<SpareRules, 'awaitedSeasons' | 'seerrUnsure'> & { why: string | null; requests: string | null } {
  if (!waiting) return { why: 'it was not read', requests: null };
  const awaitedSeasons = waiting.seasons.get(show.tvdbId) ?? new Set<number>();
  const unknown = [...awaitedSeasons].filter((n) => !seasonNumbers.has(n));
  const nameless = [...waiting.unsureAny, ...(show.tmdbId === undefined ? [...waiting.unsureTmdb.values()].flat() : (waiting.unsureTmdb.get(show.tmdbId) ?? []))];
  const why = waiting.unsureTvdb.has(show.tvdbId)
    ? 'a request for this show does not say which seasons'
    : nameless.length > 0
      ? 'a request there may be for this show and has no TVDB number to tell'
      : unknown.length > 0
        ? `someone asked for season ${unknown.join(', ')}, which Sonarr does not have, so the two count seasons differently`
        : awaitedSeasons.size > 0 && show.seriesType === 'anime'
          ? 'this is an anime show with an open request, and Seerr and Sonarr often number those seasons differently'
          : null;
  const ids = [...new Set([...(waiting.requests.get(show.tvdbId) ?? []), ...nameless])].sort((a, b) => a - b);
  const requests = ids.length === 0 ? null : `Seerr request ${ids.join(', ')}`;
  return { awaitedSeasons, ...(why ? { seerrUnsure: true } : {}), why, requests };
}

const needsNewFile = (d: FixDiagnosis) => d.remedy === 'replace' || d.remedy === 'get_a_copy';

/** What the show's names, the queue or a search have settled: the length of the file does not change it. */
const DECIDED_BEFORE_THE_FILE: ReadonlySet<FixCause> = new Set<FixCause>(['show_filed_wrong', 'on_its_way', 'download_stopped', 'download_not_only_ours', 'stuck_download', 'search_running']);

/** The shows with this one's title that have files, read from Sonarr. Seldom more than one, and mostly none. */
async function readNamesakes(db: DbClient, sonarr: ArrClientBundle['read']['sonarr'], show: { seriesId: number; title: string }): Promise<Namesake[]> {
  const others = await db
    .select({ id: mediaItems.arrItemId, title: mediaItems.title, year: mediaItems.year })
    .from(mediaItems)
    .where(and(eq(mediaItems.arrKind, 'sonarr'), ne(mediaItems.arrItemId, show.seriesId), isNull(mediaItems.deletedFromArrAt), gt(mediaItems.onDiskFileCount, 0)));
  const out: Namesake[] = [];
  for (const o of others.filter((x) => isNamesakeTitle(x.title, show.title))) {
    const read = await guardArrCall(`sonarr reads for series ${o.id}`, () =>
      Promise.all([sonarr.listEpisodes(o.id), sonarr.listEpisodeFileReleases(o.id)]).catch((err: unknown) => {
        // Gone from Sonarr since the last sync.
        if (err instanceof ArrHttpError && err.status === 404) return null;
        throw err;
      }),
    );
    if (read) out.push({ title: o.title, year: o.year, episodes: read[0].map((e) => planEpisodeFacts(e, {})), files: read[1].map((f) => ({ id: f.id, runtimeSeconds: parseRuntimeSeconds(f.mediaInfo?.runTime) })) });
  }
  return out;
}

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
  const [series, rawEpisodes, rawFiles, history, queue, commands, management, downloads] = await guardArrCall(`sonarr reads for series ${seriesId}`, () =>
    Promise.all([
      sonarr.getSeriesById(seriesId),
      sonarr.listEpisodes(seriesId),
      sonarr.listEpisodeFileReleases(seriesId),
      sonarr.getSeriesReleaseHistory(seriesId),
      sonarr.getQueue(seriesId),
      sonarr.listCommands(),
      sonarr.getMediaManagement(),
      sonarr.getDownloadClientConfig(),
    ]),
  );
  const settings = { ...management, searchesAfterFailure: downloads.autoRedownloadFailed === true };
  const episodes = rawEpisodes.map((e) => planEpisodeFacts(e, series));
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
  // A record linked to no episode is left over from something else: it is not a file of the show.
  const linked = new Set(episodes.map((e) => e.episodeFileId));
  // A file with a Keep Mark is judged by its own quality, which only the run that marked it knows.
  const marked = rawFiles.find((f) => f.id === slot[0]!.episodeFileId && isKeepMark(f.quality));
  const own = marked && (await qualityBeforeMark({ db, seriesId, file: { id: marked.id, path: `${series.path.replace(/[/\\]+$/, '')}/${marked.relativePath ?? ''}`, size: marked.size ?? 0, quality: marked.quality } }));
  if (own) marked.quality = own.original;
  const files = rawFiles.filter((f) => linked.has(f.id)).map((f) => planFileFacts(f, history, judged.get(f.id) ?? null));
  const file = files.find((f) => f.id === slot[0]!.episodeFileId) ?? null;
  const since = new Date(now.getTime() - FIX_TRIED_WINDOW_MS);

  const recent = await db
    .select({ reason: fixRequests.reason, status: fixRequests.status, createdAt: fixRequests.createdAt, scope: fixRequests.targetScope })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.mediaItemId, item.id),
        or(
          inArray(fixRequests.targetArrChildId, [...slotIds]),
          and(eq(fixRequests.targetScope, 'season'), inArray(fixRequests.targetSeason, [...new Set(slot.map((e) => e.seasonNumber))])),
        ),
        gte(fixRequests.createdAt, since),
        input.exceptFixRequestId ? ne(fixRequests.id, input.exceptFixRequestId) : undefined,
      ),
    )
    .orderBy(desc(fixRequests.createdAt));
  const requestedEpisodeIds = await openRequestEpisodes(db, item.id, episodes);
  const held = await db
    .select({ on: episodeFixRuns.stagingEpisodeIds })
    .from(episodeFixRuns)
    .where(and(eq(episodeFixRuns.seriesId, seriesId), isNull(episodeFixRuns.finishedAt), input.exceptFixRequestId ? ne(episodeFixRuns.fixRequestId, input.exceptFixRequestId) : undefined));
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
  const runningSearches = commands.filter((c) => searchReaches(c, { seriesId, episodeIds: slotIds, seasons })).map((c) => c.name);

  const queued = queue.map((r) => ({
    episodeId: r.episodeId ?? null,
    // A record with no episode may hold this one when it names the season, or nothing at all.
    mayBeThis: r.episodeId == null && (r.seasonNumber == null || seasons.has(r.seasonNumber)),
    downloadId: r.downloadId ?? null,
    title: r.title ?? null,
    state: queueRecordState(r),
    ...heldBySonarr(r.status),
  }));
  // One download can hold episodes of other shows, which this show's queue does not list.
  const stuckHere = queued.filter((q) => (q.state === 'stuck' || q.state === 'failed') && (q.mayBeThis || (q.episodeId !== null && slotIds.has(q.episodeId))));
  if (stuckHere.length > 0) {
    const ids = new Set(stuckHere.map((q) => q.downloadId));
    for (const r of await guardArrCall('sonarr queue', () => sonarr.getQueueAll())) {
      if (!r.downloadId || !ids.has(r.downloadId) || queue.some((q) => q.id === r.id)) continue;
      queued.push({ episodeId: null, mayBeThis: false, downloadId: r.downloadId, title: r.title ?? null, state: queueRecordState(r) });
    }
  }
  const facts = {
    episodes,
    files,
    episodeId: input.episodeId,
    queue: queued,
    runningSearches,
    recentFixes: recent.map((r) => ({ reason: r.reason, status: r.status, at: r.createdAt.toISOString(), wholeSeason: r.scope === 'season' })),
    originalLanguage: languageCodeFromArrName(series.originalLanguage?.name),
    playbackErrors: errors?.n ?? 0,
  };
  const whole = { title: series.title, alternateTitles: (series.alternateTitles ?? []).map((a) => a.title), year: series.year || null, episodes, files };
  let namesake: NamesakeMatch | null = null;
  let namesakeFiles: ReadonlySet<number> = new Set();
  let diagnosis = diagnoseEpisode({ ...facts, wrongShow: wholeShowIsAnother(whole, new Map()) });
  // The Namesake costs two reads. A run that waits looks again every pass, and what it waits for does not depend on them. Specials have any
  // length, so nothing is compared there.
  if (file && slot[0]!.seasonNumber !== 0 && !DECIDED_BEFORE_THE_FILE.has(diagnosis.cause)) {
    const matches = namesakeMatches(episodes, files, await readNamesakes(db, sonarr, { seriesId, title: series.title }));
    namesake = matches.get(file.id) ?? null;
    namesakeFiles = new Set(matches.keys());
    if (matches.size > 0) diagnosis = diagnoseEpisode({ ...facts, wrongShow: wholeShowIsAnother(whole, matches), namesake, namesakeFiles });
  }
  if (input.isAnotherShow && file && diagnosis.remedy !== 'staff' && diagnosis.remedy !== 'wait') {
    diagnosis = { ...diagnosis, cause: 'another_show_of_the_same_name', remedy: 'replace', wrongContent: true, needsLanguages: languagesNeeded({ current: file, wrongContent: true, files, originalLanguage: facts.originalLanguage, namesakeFiles }) };
  }

  const lengths = lengthOfShow(slot, episodes, files.filter((f) => f.id !== file?.id));
  const couldNotTell: string[] = [];
  if (file) couldNotTell.push('Whether the picture is the right episode. Nothing here can see it; only a person can.');
  if (file && file.runtimeSeconds === null) couldNotTell.push("The file's length: Sonarr has no media info for it, so a copy of another episode cannot be found.");
  if (file) {
    if (file.runtimeSeconds !== null && lengths.expected !== null && lengths.long > 0 && lengths.long * 2 >= lengths.of && file.runtimeSeconds > lengths.expected * LONG_RUNTIME_RATIO) {
      couldNotTell.push(`Whether the file is too long: Sonarr says ${Math.round(lengths.expected / 60)} minutes and it has ${Math.round(file.runtimeSeconds / 60)}, but ${lengths.long} of the ${lengths.of} other files are as far off. Either Sonarr's minutes are wrong, or many files of this show are.`);
    }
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
    if (namesake && !namesake.sure && diagnosis.cause !== 'show_filed_wrong') {
      couldNotTell.push(`Whether the file is this show or ${namesake.show}: ${namesake.episodes} has the same length in both, to the second, so one of the two very likely has the wrong file. Play it.`);
    }
    if (parseAudioLanguages(file.audioLanguages).length > 1) couldNotTell.push('Which sound track a player starts with: Sonarr gives the order of the tracks, not the one marked as default.');
    if (file.names.length === 0) couldNotTell.push('What the file was posted as: no release name is known for it.');
  }
  if (diagnosis.evidence.some((e) => e.source === 'subtitles')) couldNotTell.push('Whether there is a subtitle file beside the video.');
  if ((errors?.n ?? 0) > 0) couldNotTell.push('Which episode the failed plays were of.');

  let downloadClient = await readFixClient({ sonarr, tags: series.tags, addresses: input.clientAddresses });
  let releases: EpisodeFixPlan['releases'] = null;
  let place: FixPlace = { kind: 'not_needed' };
  const sparesLeftOut: EpisodeFixPlan['sparesLeftOut'] = {};
  let seerrRequests: string | null = null;
  if (needsNewFile(diagnosis)) {
    if ('why' in downloadClient) {
      couldNotTell.push('Which release it would take: no search was run, because nothing may be downloaded for this show.');
    } else if (input.search) {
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
          // What is removed from the queue first counts as tried too.
          tried: [...triedNames(history, slotIds, since), ...stuckHere.flatMap((q) => (q.title === null ? [] : [q.title])), ...(input.tried?.titles ?? [])],
          triedGuids: input.tried?.guids,
          bestQualityId: input.bestQualityId,
          wrongContent: diagnosis.wrongContent,
          needsLanguages: diagnosis.needsLanguages,
          originalLanguage: facts.originalLanguage,
          clearsQueue: diagnosis.before.length > 0,
          dolbyVisionLast: mayBeDolbyVisionOnly(diagnosis, file),
          anyGroup: GROUP_SAYS_NOTHING.has(diagnosis.cause),
          minutes: minutesForSize(slot, episodes, lengths),
        }),
        searched: listed.length,
      };
      const best = releases.ranked[0];
      if (best) downloadClient = await readFixClient({ sonarr, tags: series.tags, indexerId: best.offer.indexerId, addresses: input.clientAddresses });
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
    const { why: seerrGap, requests, ...seerrRules } = seerrRulesFor(await awaitedSeerrSeasons(input.seerr), series, new Set(episodes.map((e) => e.seasonNumber)));
    const { usable, excluded } = spareEpisodes(episodes, {
      now,
      slotIds,
      queuedEpisodeIds: queuedIds,
      requestedEpisodeIds,
      heldEpisodeIds: new Set(held.flatMap((r) => r.on)),
      namedEpisodeIds: named,
      unmonitoredOnly: settings.unmonitorsDeleted === true,
      ...seerrRules,
    });
    if (seerrGap) couldNotTell.push(`Which seasons someone is still waiting for in Seerr: ${seerrGap}${requests ? ` (${requests})` : ''}. So an episode that would complete its season is left out.`);
    if (seerrGap || requests) seerrRequests = [seerrGap ?? `someone still waits for season ${[...(seerrRules.awaitedSeasons ?? [])].join(', ')}`, ...(requests ? [`(${requests})`] : [])].join(' ');
    for (const x of excluded) sparesLeftOut[x.why] = (sparesLeftOut[x.why] ?? 0) + 1;
    const places = usable.map((e) => placeOf(e, now));
    const chosen = chooseStagingEpisodes(usable.map((e) => ({ episodeId: e.id, seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber })), slot.length);
    place =
      chosen !== null
        ? { kind: 'spare', episodes: chosen.map((id) => places.find((p) => p.episodeId === id)!), alternatives: usable.length - chosen.length, usable: places }
        : {
            kind: 'none',
            why:
              slot.length > 1 && usable.length > 0
                ? `this file holds ${slot.length} episodes, and no season of the show has ${slot.length} spare episodes with numbers that follow each other`
                : 'this show has no spare episode a run may use',
            because: whyNoPlace(usable, excluded, slot.length),
          };
    // Only for a show whose every episode has a file. One that is only left out now gets free, and is the better place: E always has a file there.
    const own = input.stagingRun?.stagingSeriesId != null;
    const usedSpares = !own && (input.stagingRun?.stagingEpisodeIds.length ?? 0) > 0;
    if (own || (place.kind === 'none' && !usedSpares && episodes.every((e) => e.episodeFileId !== null))) {
      place = (await placeOnStagingShow({ db, sonarr, count: slot.length, run: own ? input.stagingRun! : null, now })) ?? place;
    }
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
    seerrRequests,
    settings,
    downloadClient,
    couldNotTell,
  };
}

/** The first of these that would give the file a place once it is over; else whether there is a spare episode at all. */
export function whyNoPlace(usable: readonly FixPlanEpisode[], excluded: ReadonlyArray<{ episode: FixPlanEpisode; why: SpareExclusion | 'monitored' }>, count: number): NoPlace {
  const over: NoPlace[] = [];
  for (const because of ['soon', 'later', 'setting'] as const) {
    over.push(because);
    const free = [...usable, ...excluded.filter((x) => over.includes(LETS_GO[x.why] ?? 'show')).map((x) => x.episode)];
    if (chooseStagingEpisodes(free.map((e) => ({ episodeId: e.id, seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber })), count) !== null) return because;
  }
  return usable.length > 0 || excluded.some((x) => x.why === 'named_by_a_file' || LETS_GO[x.why]) ? 'file' : 'show';
}

/** Decision 16. Null: the Staging Show is off, and everything is as without it. `run`: the one that uses it already, and then it stays there. */
async function placeOnStagingShow(o: { db: DbClient; sonarr: ArrClientBundle['read']['sonarr']; count: number; run: Pick<EpisodeFixRunRow, 'stagingSeriesId' | 'stagingFolder' | 'stagingEpisodeIds' | 'safeEpisodeIds'> | null; now: Date }): Promise<FixPlace | null> {
  const named = await getFixStagingShow(o.db);
  const at = (episodes: readonly SonarrEpisode[]) => episodes.map((e) => placeOf(planEpisodeFacts(e, {}), o.now));
  const none = (why: string): FixPlace => ({ kind: 'none', because: 'staging', why: `every episode of this show has a file, and the staging show cannot be used. ${why}` });
  if (o.run) {
    const seriesId = o.run.stagingSeriesId!;
    const all = await guardArrCall('sonarr staging show', () => o.sonarr.listEpisodes(seriesId));
    const [episodes, safe] = [o.run.stagingEpisodeIds, o.run.safeEpisodeIds].map((ids) => at(all.filter((e) => ids.includes(e.id)))) as [PlannedPlace[], PlannedPlace[]];
    return episodes.length === o.count && safe.length === o.count ? { kind: 'show', seriesId, title: '', path: o.run.stagingFolder ?? '', episodes, safe, inUseBy: null } : none('Its episodes are no longer in Sonarr.');
  }
  if (!named.enabled) return null;
  const user = await readStagingShowUser(o.db);
  if (user && user.run.finishedAt !== null) return none(`Fix run ${user.run.id} (${user.episode}) has left the safe copy of an old file on it. Staff have to see to that episode and then clear it: staging-clear.`);
  const show = await guardArrCall('sonarr staging show', () => readStagingShow(o.sonarr, named));
  if (!user && show.problems.length > 0) return none(show.problems.join(' '));
  // More episodes in one file than it has room for: as without it.
  const places = placesOnStagingShow(show.episodes, o.count);
  if (!places) return null;
  return { kind: 'show', seriesId: show.seriesId, title: show.title, path: show.path, episodes: at(places.staging), safe: at(places.safe), inUseBy: user?.run.id ?? null };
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
async function openRequestEpisodes(db: DbClient, mediaItemId: string, episodes: readonly FixPlanEpisode[]): Promise<Set<number>> {
  const fixes = await db
    .select({ id: fixRequests.targetArrChildId, scope: fixRequests.targetScope, season: fixRequests.targetSeason })
    .from(fixRequests)
    .where(and(eq(fixRequests.mediaItemId, mediaItemId), inArray(fixRequests.status, [...OPEN_FIX_STATUSES])));
  const repairs = await db
    .select({ ids: repairRequests.targetChildIds, scope: repairRequests.scope, season: repairRequests.seasonNumber })
    .from(repairRequests)
    .where(and(eq(repairRequests.mediaItemId, mediaItemId), inArray(repairRequests.status, [...OPEN_REPAIR_STATUSES])));
  const beside = await openFixesBeside(db, mediaItemId);
  // One on a season or on the whole show covers every episode of it, listed or not.
  const covered = (scope: string, season: number | null) =>
    scope === 'episode' ? [] : episodes.filter((e) => scope === 'item' || e.seasonNumber === season).map((e) => e.id);
  return new Set([
    ...fixes.flatMap((f) => [...(f.id === null ? [] : [f.id]), ...covered(f.scope, f.season)]),
    ...repairs.flatMap((r) => [...r.ids, ...covered(r.scope, r.season)]),
    ...beside.replaces,
    ...beside.searches,
  ]);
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
    /** Files with no place to check a new copy, and how many of them hold several episodes: those need a spare for each. */
    filesWithNoPlace: number;
    multiEpisodeFilesWithNoPlace: number;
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
  /** Where Sonarr sends the downloads of the shows with files: a client a Fix may use (`why` null), or why it may not. */
  clients: Array<{ client: string | null; why: string | null; shows: number; files: number }>;
  connections: SonarrConnection[];
}

export interface FixCensusInput {
  arr: Pick<ArrClientBundle, 'read'>;
  /** The download clients this app reads. */
  clientAddresses: readonly FixClientAddress[];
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
  const [all, queue, settings, downloads, connections, downloadClients, avoids] = await guardArrCall('sonarr census reads', () =>
    Promise.all([sonarr.listSeries(), sonarr.getQueueAll(), sonarr.getMediaManagement(), sonarr.getDownloadClientConfig(), sonarr.listConnections(), sonarr.listDownloadClients(), sonarrAvoidsAClient(sonarr)]),
  );
  const awaited = await awaitedSeerrSeasons(input.seerr);
  const queuedEpisodeIds = new Set(queue.flatMap((r) => (r.episodeId != null ? [r.episodeId] : [])));
  const shows = all.filter((s) => s.statistics.episodeFileCount > 0).sort((a, b) => a.sortTitle.localeCompare(b.sortTitle));
  const out: FixCensus = {
    seriesRead: 0,
    seriesFailed: [],
    files: 0,
    spares: { seriesWithPlain: 0, seriesWithPlainUnmonitored: 0, seriesWithUsable: 0, usableOnlyByCompletingASeason: 0, seerrRead: awaited !== null, seriesWithNone: 0, continuingWithNone: 0, filesInSeriesWithNone: 0, filesWithNoPlace: 0, multiEpisodeFilesWithNoPlace: 0, largestWithNone: [] },
    runtimes: { unknown: 0, sameSecond: 0, lengthSaysNothing: 0 },
    twins: { ignored: 0, manyInShow: [], sameLengthPairsWithin: TWIN_CENSUS_BUCKETS.map((b) => ({ bytes: b, pairs: 0 })), closeSizeOtherLength: 0, pairs: [] },
    settings: { ...settings, searchesAfterFailure: downloads.autoRedownloadFailed === true },
    clients: [],
    connections,
  };
  for (const s of shows) {
    const c = chooseFixClient({ clients: downloadClients, tags: s.tags, avoids, addresses: input.clientAddresses });
    const [client, why] = 'why' in c ? [null, c.why] : [c.name, null];
    let row = out.clients.find((r) => r.client === client && r.why === why);
    if (!row) out.clients.push((row = { client, why, shows: 0, files: 0 }));
    row.shows += 1;
    row.files += s.statistics.episodeFileCount;
  }
  out.clients.sort((a, b) => b.shows - a.shows);
  const widest = TWIN_CENSUS_BUCKETS[TWIN_CENSUS_BUCKETS.length - 1]!;
  let next = 0;
  let finished = 0;

  const readOne = async (s: (typeof shows)[number]) => {
    const [rawEpisodes, rawFiles] = await Promise.all([sonarr.listEpisodes(s.id), sonarr.listEpisodeFileReleases(s.id)]);
    const episodes = rawEpisodes.map((e) => planEpisodeFacts(e, s));
    const files = rawFiles.map((f) => ({ id: f.id, size: f.size ?? null, runtimeSeconds: parseRuntimeSeconds(f.mediaInfo?.runTime) }));
    out.seriesRead += 1;
    out.files += files.length;

    const plain = episodes.filter((e) => isPlainSpare(e, now));
    if (plain.length > 0) out.spares.seriesWithPlain += 1;
    if (plain.some((e) => !e.monitored)) out.spares.seriesWithPlainUnmonitored += 1;
    const rules = { now, queuedEpisodeIds, unmonitoredOnly: settings.unmonitorsDeleted === true };
    const { why: _, requests: __, ...seerrRules } = seerrRulesFor(awaited, s, new Set(episodes.map((e) => e.seasonNumber)));
    const usable = spareEpisodes(episodes, { ...rules, ...seerrRules }).usable;
    const places = usable.map((e) => ({ episodeId: e.id, seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber }));
    for (const f of files) {
      const holds = episodes.filter((e) => e.episodeFileId === f.id).length;
      if (holds === 0 || chooseStagingEpisodes(places, holds)) continue;
      out.spares.filesWithNoPlace += 1;
      if (holds > 1) out.spares.multiEpisodeFilesWithNoPlace += 1;
    }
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
