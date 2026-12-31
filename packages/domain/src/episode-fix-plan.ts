// ADR-130 (Proposed) / DESIGN-055 D-16 step 1 — the one-press Fix's plan for ONE Sonarr episode, PURE: what looks wrong
// and what says so, which release would replace the file and why the others would not, and where the new file would be
// checked before anything happens to the current one. It decides nothing by itself and writes nothing: the reads live in
// `episode-fix-plan-read.ts`, staff see it through `repair-guide.ts fix-plan`, and no engine runs it yet.
import type { ArrRelease } from '@hnet/arr';
import type { NamesakeMatch, WrongShow } from './episode-fix-namesake';
import {
  audioLanguageName,
  fileHasLanguage,
  hasUnlabelledTrack,
  languageCodeFromArrName,
  normalizeReleaseName,
  parseAudioLanguages,
  sameReleaseBasis,
  type CurrentFileIdentity,
} from './fix-guards';
import type { QueueRecordState } from './queue-state';
import { classifyReleases, releaseKey, type ReleasePickOffer, type ReleasePickRow, type ReleasePickTarget } from './release-pick';
import { episodeTitleEvidence, parseReleaseName, type TitleVerdict } from './title-evidence';

// ---------------------------------------------------------------------------------------------------------------------
// Starting values (D-16). `fix-census` measures the library before any of them is fixed.
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Two files of one show this close in size, with the same length, LIKELY hold the same content; it is never proof. The
 * recorded Ghosts pair is 2,408 bytes apart. Of 103 pairs of exactly the same size outside Cops, 97 also matched at two
 * sampled points (2026-12-29).
 */
export const TWIN_SIZE_BYTES = 4 * 1024;
/** A show with more pairs that close has files of nearly one size (Cops 157, Whose Line 32, 2026-12-29): there it is chance. */
export const TWIN_SHOW_PAIRS_MAX = 5;
/** Sonarr gives a length in whole seconds, so two lengths up to 1 apart cannot be told apart. */
export const RUNTIME_NEAR_SECONDS = 1;
/** With this many other files of the season that near, a length says nothing about which episode a file is. */
export const RUNTIME_VOID_NEIGHBOURS = 2;
/** Below this share of the season's middle length a file is cut short. */
export const SHORT_RUNTIME_RATIO = 0.4;
export const SHORT_RUNTIME_MIN_FILES = 3;
/**
 * Above this many times BOTH the length of the show's other files and Sonarr's own minutes, a file is far too long. Files of two episodes
 * under one number are the big heap at 2, so the line is just above it (2026-12-30: 66,754 files, see D-16).
 */
export const LONG_RUNTIME_RATIO = 2.05;
/** For the first and the last two episodes of a season and any finale: a long one is ordinary there. */
export const LONG_RUNTIME_EDGE_RATIO = 2.5;
/**
 * Megabytes for each minute of the episode, by picture height, above which a RELEASE from the web or from TV is not this episode. A posting is
 * larger than the file in it: 14% in the middle, 24% for nine in ten (16,273 of Sonarr's own grabs, 2026-12-31). Of 13,010 grabs that were
 * right, 18 are above these, and 16 of those had been posted at more than 1.3 times their file. A Blu-ray has no such line.
 */
export const RELEASE_MB_PER_MINUTE: Readonly<Record<number, number>> = { 2160: 470, 1080: 230, 720: 175, 576: 175, 480: 175 };

const DAY_MS = 86_400_000;
export const SPARE_AIRED_WITHIN_MS = DAY_MS;
export const SPARE_AIRS_WITHIN_MS = 7 * DAY_MS;

// ---------------------------------------------------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------------------------------------------------

export interface FixPlanEpisode {
  id: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string | null;
  monitored: boolean;
  airDateUtc: string | null;
  /** Null when the episode has no file. */
  episodeFileId: number | null;
  /** Sonarr's minutes for the episode, else for the show; null when it has neither. */
  runtimeMinutes?: number | null;
  /** Sonarr calls it the finale of something. */
  finale?: boolean;
}

export interface FixPlanFile {
  id: number;
  size: number | null;
  /** Whole seconds; null when Sonarr has no media info for the file. */
  runtimeSeconds: number | null;
  audioStreamCount: number | null;
  /** `"1920x1080"`; `"0x0"` when there is no picture. */
  resolution: string | null;
  /** `mediaInfo.videoDynamicRangeType`, as Sonarr writes it. */
  dynamicRange?: string | null;
  /** `mediaInfo.audioLanguages` and `mediaInfo.subtitles`, as Sonarr writes them. */
  audioLanguages: string | null;
  subtitles: string | null;
  /** The names the file came in under (never its library name). */
  names: string[];
  identity: CurrentFileIdentity;
}

/** `"21:12"` or `"1:02:03"` as whole seconds; null for anything else, and for a zero length. */
export function parseRuntimeSeconds(value: string | null | undefined): number | null {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec((value ?? '').trim());
  if (!m) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return seconds > 0 ? seconds : null;
}

/**
 * As long as the Namesake's same episode, and this many times this show's own length: it is the Namesake's. The equal length says so already, so
 * this is lower than `LONG_RUNTIME_RATIO`. The 40 such files of 2026-12-30 have 1.75 and more; the ones that are both shows' alike have about 1.
 */
export const NAMESAKE_LONG_RATIO = 1.5;

export const episodeCodeOf = (e: { seasonNumber: number; episodeNumber: number }): string =>
  `S${String(e.seasonNumber).padStart(2, '0')}E${String(e.episodeNumber).padStart(2, '0')}`;

// ---------------------------------------------------------------------------------------------------------------------
// Twin Files and lengths
// ---------------------------------------------------------------------------------------------------------------------

type Measured = Pick<FixPlanFile, 'id' | 'size' | 'runtimeSeconds'>;

/**
 * Whether two files look the same: nearly the same size AND the same length. Unknown on either side is no. One such pair is
 * only a hint; `twinFiles` says which pairs count.
 */
export function isTwin(a: Measured, b: Measured): boolean {
  if (a.id === b.id) return false;
  if (!a.size || !b.size || a.runtimeSeconds === null || b.runtimeSeconds === null) return false;
  return a.runtimeSeconds === b.runtimeSeconds && Math.abs(a.size - b.size) <= TWIN_SIZE_BYTES;
}

/**
 * The Twin Files of one show (every file of it goes in): pairs that LIKELY hold the same content. A file with more than one
 * look-alike has none, and neither has a show with many pairs: nearly equal sizes are chance there.
 */
export function twinFiles<T extends Measured>(files: readonly T[]): { pairs: Array<[T, T]>; ignored: number; manyInShow: boolean } {
  const sorted = files.filter((f) => f.size && f.runtimeSeconds !== null).sort((a, b) => a.size! - b.size!);
  const near: Array<[T, T]> = [];
  const partners = new Map<number, number>();
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length && sorted[j]!.size! - sorted[i]!.size! <= TWIN_SIZE_BYTES; j += 1) {
      const pair: [T, T] = [sorted[i]!, sorted[j]!];
      if (!isTwin(...pair)) continue;
      near.push(pair);
      for (const f of pair) partners.set(f.id, (partners.get(f.id) ?? 0) + 1);
    }
  }
  const manyInShow = near.length > TWIN_SHOW_PAIRS_MAX;
  const pairs = manyInShow ? [] : near.filter((pair) => pair.every((f) => partners.get(f.id) === 1));
  return { pairs, ignored: near.length - pairs.length, manyInShow };
}

/** How many OTHER files have a length this near (the caller passes the files of one season). */
export function runtimeNeighbours(file: Measured, others: readonly Measured[]): number {
  if (file.runtimeSeconds === null) return 0;
  return others.filter(
    (o) => o.id !== file.id && o.runtimeSeconds !== null && Math.abs(o.runtimeSeconds - file.runtimeSeconds!) <= RUNTIME_NEAR_SECONDS,
  ).length;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

// ---------------------------------------------------------------------------------------------------------------------
// Far too long, and Dolby Vision only
// ---------------------------------------------------------------------------------------------------------------------

export interface LengthOfShow {
  /** Seconds Sonarr gives for the episodes together; null when it has no minutes for them. */
  expected: number | null;
  /** The middle length of the show's other files, for each episode in them; null with fewer than `SHORT_RUNTIME_MIN_FILES`. */
  middle: number | null;
  /** How many of those files are longer than `LONG_RUNTIME_RATIO` times Sonarr's minutes, and how many there are. */
  long: number;
  of: number;
}

/** What a file that holds `on` can be compared with. `others`: the show's files without the ones that are judged. Specials never count. */
export function lengthOfShow(on: readonly FixPlanEpisode[], episodes: readonly FixPlanEpisode[], others: readonly Measured[]): LengthOfShow {
  const held = new Map<number, FixPlanEpisode[]>();
  for (const e of episodes) if (e.episodeFileId !== null) held.set(e.episodeFileId, [...(held.get(e.episodeFileId) ?? []), e]);
  const minutes = (eps: readonly FixPlanEpisode[]) => (eps.length > 0 && eps.every((e) => e.runtimeMinutes) ? eps.reduce((n, e) => n + e.runtimeMinutes! * 60, 0) : null);
  const regular = others.flatMap((f) => {
    const eps = held.get(f.id);
    return f.runtimeSeconds === null || !eps || eps.some((e) => e.seasonNumber === 0) ? [] : [{ each: f.runtimeSeconds / eps.length, times: f.runtimeSeconds / (minutes(eps) ?? Infinity) }];
  });
  return {
    expected: minutes(on),
    middle: regular.length < SHORT_RUNTIME_MIN_FILES ? null : median(regular.map((r) => r.each)),
    long: regular.filter((r) => r.times > LONG_RUNTIME_RATIO).length,
    of: regular.length,
  };
}

/** Specials have any length, and a long first or last episode or finale is ordinary. */
function lengthRule(on: readonly FixPlanEpisode[], episodes: readonly FixPlanEpisode[]): 'none' | 'edge' | 'usual' {
  if (on.some((e) => e.seasonNumber === 0)) return 'none';
  const last = (season: number) => Math.max(...episodes.filter((e) => e.seasonNumber === season).map((e) => e.episodeNumber));
  return on.some((e) => e.finale || e.episodeNumber === 1 || e.episodeNumber >= last(e.seasonNumber) - 1) ? 'edge' : 'usual';
}

/**
 * The minutes a release's size is judged by: the longer of Sonarr's and what the show's other files have. Null, and no size is judged, where
 * a long episode is ordinary, and with too few files to say whether Sonarr's minutes are right.
 */
export function minutesForSize(on: readonly FixPlanEpisode[], episodes: readonly FixPlanEpisode[], show: LengthOfShow): number | null {
  if (show.middle === null || lengthRule(on, episodes) !== 'usual') return null;
  return Math.max(show.expected ?? 0, show.middle * on.length) / 60;
}

/** How many times too long a file is, by the kinder of the two measures; null when it is not far too long, or that cannot be told. */
export function timesTooLong(runtimeSeconds: number | null, on: readonly FixPlanEpisode[], episodes: readonly FixPlanEpisode[], show: LengthOfShow): number | null {
  const rule = lengthRule(on, episodes);
  if (runtimeSeconds === null || show.expected === null || show.middle === null || rule === 'none') return null;
  const times = Math.min(runtimeSeconds / show.expected, runtimeSeconds / (show.middle * on.length));
  return times > (rule === 'edge' ? LONG_RUNTIME_EDGE_RATIO : LONG_RUNTIME_RATIO) ? times : null;
}

/**
 * Nothing but Dolby Vision in the picture (profile 5): a screen or player without it shows green and purple, or nothing. Sonarr says so
 * itself: `DV`, where a file with something to fall back on is `DV HDR10`, `DV HDR10Plus` and so on.
 */
export const isDolbyVisionOnly = (f: Pick<FixPlanFile, 'dynamicRange'>): boolean => f.dynamicRange?.trim().toUpperCase() === 'DV';

/**
 * A release that very likely is: from the web, Dolby Vision in its name and no HDR beside it. Hulu's have HDR10+ without saying so, and a
 * disc always has HDR10. Of the 28 such files with a posted name every one reads like this; so do 11 that are not (2026-12-30).
 */
export function saysDolbyVisionOnly(name: string): boolean {
  const at = name.search(/[ ._-]S\d{1,4}[ ._-]?E\d/i);
  const tags = name.slice(Math.max(at, 0)).replace(/[^a-z0-9]+/gi, ' ').toLowerCase();
  return /\b(dv|dovi|dolby vision)\b/.test(tags) && /\bweb ?(dl|rip)?\b/.test(tags) && !/\b(hdr\w*|pq|hlg|hulu)\b/.test(tags);
}

/** Sonarr reads the resolution of an upscale as if it were real, so it would come before every genuine copy of a lower one. */
export function saysUpscaled(name: string): boolean {
  return /(?:^|[^a-z])(?:(?:ai)?up(?:[ ._-]?scal(?:e|ing)|scl)|ai[ ._-]?enhanced)/i.test(name);
}

/** What a name says, in words. */
export const NAME_SAYS: Record<TitleVerdict, string> = {
  agrees: "the name has this episode's title",
  disagrees: "the name has another episode's title",
  ambiguous: 'the name fits more than one episode',
  silent: 'the name has no episode title',
};

/** What a file's own names say about the episodes it is on: any `agrees`, else the first `disagrees`, and so on. */
export function fileTitleVerdict(
  file: Pick<FixPlanFile, 'id' | 'names'>,
  episodes: readonly FixPlanEpisode[],
): { verdict: TitleVerdict; name: string | null; namedEpisodeId: number | null } {
  const on = episodes.filter((e) => e.episodeFileId === file.id).map((e) => e.id);
  const rank: Record<TitleVerdict, number> = { agrees: 3, disagrees: 2, ambiguous: 1, silent: 0 };
  let best: { verdict: TitleVerdict; name: string | null; namedEpisodeId: number | null } = {
    verdict: 'silent',
    name: file.names[0] ?? null,
    namedEpisodeId: null,
  };
  for (const name of file.names) {
    const ev = episodeTitleEvidence({ name, episodes, againstEpisodeIds: on });
    if (rank[ev.verdict] <= rank[best.verdict]) continue;
    best = { verdict: ev.verdict, name, namedEpisodeId: ev.verdict === 'disagrees' ? ev.bestEpisodeId : null };
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// Spare episodes (D-16 decision 4)
// ---------------------------------------------------------------------------------------------------------------------

export type SpareExclusion =
  | 'has_file'
  /** An open Fix of the show has a copy on it for the moment. The other files of the show are not listed. */
  | 'held_by_a_fix'
  | 'being_fixed'
  | 'aired_or_airing_soon'
  | 'in_queue'
  | 'open_request'
  | 'named_by_a_file'
  /** Someone is still waiting for this season in Seerr: a file here for a minute can tell them it is ready. */
  | 'season_awaited_in_seerr'
  /** Seerr could not be read for this show, and this is the season's only missing episode. */
  | 'would_complete_season';

export interface SpareRules {
  now: Date;
  /** The episodes being fixed. */
  slotIds?: ReadonlySet<number>;
  queuedEpisodeIds?: ReadonlySet<number>;
  requestedEpisodeIds?: ReadonlySet<number>;
  /** The spare episodes that open Fixes of the show have chosen. */
  heldEpisodeIds?: ReadonlySet<number>;
  /** Episodes the current file or the chosen release is named after. */
  namedEpisodeIds?: ReadonlySet<number>;
  /** Sonarr unmonitors an episode whose file is deleted: only an unmonitored one is unharmed. */
  unmonitoredOnly?: boolean;
  /** Seasons an unfinished Seerr request includes. Absent: Seerr was not read, so no spare may complete its season. */
  awaitedSeasons?: ReadonlySet<number>;
  /** Seerr was read, and what it says about this show is not complete: both rules apply. */
  seerrUnsure?: boolean;
}

/** An episode with no file that is not in its airing window: the plain count the coordinator measured on 2026-12-29. */
export function isPlainSpare(e: FixPlanEpisode, now: Date): boolean {
  if (e.episodeFileId !== null) return false;
  const airs = e.airDateUtc ? Date.parse(e.airDateUtc) : NaN;
  if (Number.isNaN(airs)) return true;
  return airs < now.getTime() - SPARE_AIRED_WITHIN_MS || airs > now.getTime() + SPARE_AIRS_WITHIN_MS;
}

/** The spare episodes a run may use, best first, and why each other file-less episode is left out. */
export function spareEpisodes(
  episodes: readonly FixPlanEpisode[],
  rules: SpareRules,
): { usable: FixPlanEpisode[]; excluded: Array<{ episode: FixPlanEpisode; why: SpareExclusion | 'monitored' }> } {
  const missingBySeason = new Map<number, number>();
  for (const e of episodes) {
    if (e.episodeFileId === null) missingBySeason.set(e.seasonNumber, (missingBySeason.get(e.seasonNumber) ?? 0) + 1);
  }
  const usable: FixPlanEpisode[] = [];
  const excluded: Array<{ episode: FixPlanEpisode; why: SpareExclusion | 'monitored' }> = [];
  for (const e of episodes) {
    if (e.episodeFileId !== null) {
      if (rules.heldEpisodeIds?.has(e.id)) excluded.push({ episode: e, why: 'held_by_a_fix' });
      continue;
    }
    const why: SpareExclusion | 'monitored' | null = rules.slotIds?.has(e.id)
      ? 'being_fixed'
      : !isPlainSpare(e, rules.now)
        ? 'aired_or_airing_soon'
        : rules.queuedEpisodeIds?.has(e.id)
          ? 'in_queue'
          : rules.requestedEpisodeIds?.has(e.id)
            ? 'open_request'
            : rules.namedEpisodeIds?.has(e.id)
              ? 'named_by_a_file'
              : rules.awaitedSeasons?.has(e.seasonNumber)
                ? 'season_awaited_in_seerr'
                : (!rules.awaitedSeasons || rules.seerrUnsure) && missingBySeason.get(e.seasonNumber) === 1
                  ? 'would_complete_season'
                  : rules.unmonitoredOnly && e.monitored
                    ? 'monitored'
                    : null;
    if (why) excluded.push({ episode: e, why });
    else usable.push(e);
  }
  const season = episodes.find((e) => rules.slotIds?.has(e.id))?.seasonNumber ?? null;
  const place = (e: FixPlanEpisode) => (e.seasonNumber === season ? 0 : e.seasonNumber === 0 ? 1 : 2);
  const aired = (e: FixPlanEpisode) => (e.airDateUtc && Date.parse(e.airDateUtc) < rules.now.getTime() ? 0 : 1);
  usable.sort(
    (a, b) =>
      Number(a.monitored) - Number(b.monitored) ||
      place(a) - place(b) ||
      aired(a) - aired(b) ||
      a.seasonNumber - b.seasonNumber ||
      a.episodeNumber - b.episodeNumber,
  );
  return { usable, excluded };
}

/**
 * The spare episodes for one file: as many as it has episodes, all of one season (Sonarr imports a file into one), with numbers that follow
 * each other. Sonarr names a file for episodes 3 and 8 "S00E03-E08", and reads that as 3 to 8.
 */
export function chooseStagingEpisodes(usable: ReadonlyArray<{ episodeId: number; seasonNumber: number; episodeNumber: number }>, count: number): number[] | null {
  for (const first of usable) {
    const run = Array.from({ length: count }, (_, i) => usable.find((u) => u.seasonNumber === first.seasonNumber && u.episodeNumber === first.episodeNumber + i));
    if (run.every((u) => u !== undefined)) return run.map((u) => u.episodeId);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Diagnosis
// ---------------------------------------------------------------------------------------------------------------------

export type FixCause =
  /** Nearly every file of the show belongs to another one: the show is a person's to put right, and no single episode of it is replaced. */
  | 'show_filed_wrong'
  | 'on_its_way'
  | 'download_stopped'
  | 'search_running'
  | 'stuck_download'
  /** Stuck, and it also holds other episodes, or Sonarr does not say which: a person's to sort out. */
  | 'download_not_only_ours'
  | 'missing'
  | 'same_as_another_episode'
  | 'named_for_another_episode'
  | 'broken_file'
  | 'much_shorter_than_the_others'
  /** As long as the same episode of its Namesake, and far too long for this show. */
  | 'another_show_of_the_same_name'
  /** Far longer than the show's other files and than Sonarr's own minutes: another show of the same name, or several episodes in one. */
  | 'much_longer_than_the_others'
  /** No fallback for a screen or a player without Dolby Vision. */
  | 'dolby_vision_only'
  | 'audio_starts_in_another_language'
  | 'audio_missing'
  | 'no_english_subtitles'
  | 'nothing_found';

export type FixRemedy =
  /** Start nothing; look again when what is running has finished. */
  | 'wait'
  /** Import the download that finished and is stuck (D-07's Import Check). */
  | 'import_check'
  | 'get_a_copy'
  | 'replace'
  | 'audio_preference'
  | 'subtitle_search'
  | 'staff';

export interface FixEvidence {
  /** What was read. */
  source: 'show' | 'queue' | 'searches' | 'earlier_fixes' | 'file' | 'twin' | 'title' | 'media' | 'namesake' | 'picture' | 'audio' | 'subtitles' | 'playback';
  finding: string;
  /** What it proves, or that it proves nothing. */
  proves: string;
}

export interface FixDiagnosis {
  cause: FixCause;
  remedy: FixRemedy;
  /** The current file is believed to hold another episode: the new one must be named for this one. */
  wrongContent: boolean;
  /**
   * The current file's own name says so too. Only then is a new copy turned away for being as long as the current one, and
   * its release blocked: a Twin File alone is a hint.
   */
  nameDisagrees: boolean;
  /** `languagesNeeded`: the new copy must carry one of them. Empty: nothing is asked. */
  needsLanguages: string[];
  /** A Fix finished here in the last 30 days and did not settle it. */
  repeat: boolean;
  /** Done first, before the remedy. */
  before: string[];
  evidence: FixEvidence[];
  twins: Array<{ fileId: number; episodes: string; sizeDifference: number; runtimeSeconds: number }>;
}

export interface FixDiagnosisInput {
  episodes: readonly FixPlanEpisode[];
  files: readonly FixPlanFile[];
  /** The episode Fix was pressed on. */
  episodeId: number;
  /** `held`: accepted by Sonarr and not sent to the downloader yet, which its searches count as 0 downloaded. */
  queue: ReadonlyArray<{
    episodeId: number | null;
    /** Sonarr matched it to no episode, and it may be this one. */
    mayBeThis?: boolean;
    downloadId?: string | null;
    title: string | null;
    state: QueueRecordState;
    held?: 'delay' | 'no_downloader';
  }>;
  /** Running or queued Sonarr searches that could take this episode. */
  runningSearches: readonly string[];
  /** Fix Requests on this episode or its whole season in the last 30 days, newest first. */
  recentFixes: ReadonlyArray<{ reason: string; status: string; at: string; wholeSeason?: boolean }>;
  originalLanguage: string | null;
  /** `wholeShowIsAnother`, and the target file's entry in `namesakeMatches`. */
  wrongShow?: WrongShow | null;
  namesake?: NamesakeMatch | null;
  /** The ids of every file in `namesakeMatches`. */
  namesakeFiles?: ReadonlySet<number>;
  /** Failed plays of the SHOW in the last 48 hours (the stored events do not name the episode). */
  playbackErrors: number;
}

/** Every episode the target's file covers (itself alone when it has none). */
export function fixSlot(episodes: readonly FixPlanEpisode[], episodeId: number): FixPlanEpisode[] {
  const target = episodes.find((e) => e.id === episodeId);
  if (!target) return [];
  if (target.episodeFileId === null) return [target];
  return episodes
    .filter((e) => e.episodeFileId === target.episodeFileId)
    .sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
}

const FIX_REASON_WORDS: Record<string, string> = {
  wont_play_corrupt: "won't play",
  wrong_language: 'wrong language',
  wrong_version_quality: 'wrong version or quality',
  missing_subtitles: 'missing subtitles',
  wrong_content: 'wrong content',
  other: 'something else',
  auto: 'no reason asked',
};
const OPEN_FIX_WORDS = 'still open';
const FIX_STATUS_WORDS: Record<string, string> = {
  pending: OPEN_FIX_WORDS,
  actioned: OPEN_FIX_WORDS,
  search_triggered: OPEN_FIX_WORDS,
  completed: 'finished',
  failed: 'did not work',
  timed_out: 'ended without a result',
  closed_manually: 'closed by a person',
};

/** Sonarr's own numbers in a name, when they are not the ones of these episodes. */
function otherNumbers(name: string | null, slot: readonly FixPlanEpisode[]): string | null {
  const said = name === null ? null : parseReleaseName(name);
  if (!said || said.season === null || said.episodes.length === 0) return null;
  const same = slot.every((e) => e.seasonNumber === said.season) && [...said.episodes].sort((a, b) => a - b).join() === slot.map((e) => e.episodeNumber).join();
  return same ? null : said.episodes.map((n) => episodeCodeOf({ seasonNumber: said.season!, episodeNumber: n })).join(' + ');
}

const labelOf = (eps: readonly FixPlanEpisode[]) => eps.map(episodeCodeOf).join(' + ');
const bytes = (n: number) => `${n.toLocaleString('en-US')} bytes`;

/**
 * D-16 "The language of a new copy": it must have sound in one of these. What the current file has counts when it is this episode; else what most
 * of the show's other files have, without those that match another show of the same name (`namesakeFiles`): they say nothing about this one. Empty: Sonarr does not know the show's own language, and nothing else says English.
 */
export function languagesNeeded(input: { current: FixPlanFile | null; wrongContent: boolean; files: readonly FixPlanFile[]; originalLanguage: string | null; namesakeFiles?: ReadonlySet<number> }): string[] {
  const { current, originalLanguage: original } = input;
  const either = [...new Set(['eng', ...(original ? [original] : [])])];
  const has = current && !input.wrongContent ? parseAudioLanguages(current.audioLanguages) : [];
  if (has.includes('eng')) return ['eng'];
  if (!either.some((l) => has.includes(l))) {
    const labelled = input.files.filter((f) => f.id !== current?.id && !input.namesakeFiles?.has(f.id)).map((f) => parseAudioLanguages(f.audioLanguages)).filter((l) => l.length > 0);
    if (labelled.filter((l) => l.includes('eng')).length * 2 > labelled.length) return ['eng'];
  }
  return original ? either : [];
}

/** D-16's diagnosis table, first match wins. Every row that was read leaves its evidence, matched or not. */
export function diagnoseEpisode(input: FixDiagnosisInput): FixDiagnosis {
  const slot = fixSlot(input.episodes, input.episodeId);
  const slotIds = new Set(slot.map((e) => e.id));
  const file = input.files.find((f) => f.id === slot[0]?.episodeFileId) ?? null;
  const evidence: FixEvidence[] = [];
  const before: string[] = [];
  const twins: FixDiagnosis['twins'] = [];
  const own = file ? fileTitleVerdict(file, input.episodes) : null;
  const repeat = input.recentFixes.some((f) => f.status === 'completed' && !f.wholeSeason);
  const done = (cause: FixCause, remedy: FixRemedy, extra: Partial<FixDiagnosis> = {}): FixDiagnosis => ({
    cause,
    remedy,
    wrongContent: false,
    nameDisagrees: own?.verdict === 'disagrees',
    needsLanguages: remedy === 'replace' || remedy === 'get_a_copy' ? languagesNeeded({ current: file, wrongContent: extra.wrongContent ?? false, files: input.files, originalLanguage: input.originalLanguage, namesakeFiles: input.namesakeFiles }) : [],
    repeat,
    before,
    evidence,
    twins,
    ...extra,
  });

  // 0. The whole show
  if (input.wrongShow) {
    const w = input.wrongShow;
    evidence.push({
      source: 'show',
      finding: w.by === 'names' ? `${w.files} of the show's ${w.of} files are named for another show and its episodes: ${w.other}` : `${w.files} of the show's ${w.of} files are as long, to the second, as the same episodes of ${w.other}, and Sonarr's minutes for this show do not fit them`,
      proves: 'the files and the show in Sonarr do not belong together; one new episode would only mix the two',
    });
    return done('show_filed_wrong', 'staff');
  }

  // 1. The queue
  const isOurs = (id: number | null) => id !== null && slotIds.has(id);
  const queued = input.queue.filter((q) => isOurs(q.episodeId) || (q.episodeId === null && q.mayBeThis));
  /** Every record of the same download is this file's episode. Anything else is not this Fix's to remove. */
  const onlyOurs = (q: (typeof queued)[number]) => !!q.downloadId && input.queue.every((x) => x.downloadId !== q.downloadId || isOurs(x.episodeId));
  const coming = queued.find((q) => q.state === 'on_its_way');
  if (coming) {
    evidence.push({ source: 'queue', finding: `${coming.held === 'no_downloader' ? 'waiting in Sonarr until the downloader answers' : coming.held === 'delay' ? 'waiting in Sonarr for its set delay' : 'downloading now'}${coming.episodeId === null ? ', and Sonarr does not say for which episode' : ''}: ${coming.title ?? 'unnamed'}`, proves: 'a copy is already coming' });
    return done('on_its_way', 'wait');
  }
  // Paused, or stalled in the client: waiting does not end that, and nothing is written beside it (D-07, D-15).
  const stopped = queued.find((q) => q.state === 'stopped');
  if (stopped) {
    evidence.push({ source: 'queue', finding: `found, and its download has stopped: ${stopped.title ?? 'unnamed'}`, proves: 'a copy may still come; a person has to get it going or remove it' });
    return done('download_stopped', 'staff');
  }
  const stuck = queued.find((q) => q.state === 'stuck');
  const failed = queued.find((q) => q.state === 'failed');
  const shared = [stuck, failed].find((q) => q && !onlyOurs(q));
  if (shared) {
    evidence.push({
      source: 'queue',
      finding: `a download is stuck that ${shared.episodeId === null ? 'Sonarr matched to no episode' : 'may also hold other episodes'}: ${shared.title ?? 'unnamed'}`,
      proves: 'nothing about this file; removing it could take a copy from another episode',
    });
    return done('download_not_only_ours', 'staff');
  }
  if (stuck && !file) {
    evidence.push({ source: 'queue', finding: `finished and not imported: ${stuck.title ?? 'unnamed'}`, proves: 'a copy is here and waiting' });
    return done('stuck_download', 'import_check');
  }
  for (const q of [stuck, failed]) {
    if (!q) continue;
    evidence.push({
      source: 'queue',
      finding: `${q.state === 'failed' ? 'failed' : 'finished and held back'}: ${q.title ?? 'unnamed'}`,
      proves: 'an earlier try did not land; nothing about the current file',
    });
    before.push(`Remove it from the queue without blocking it: ${q.title ?? 'unnamed'}`);
  }
  if (queued.length === 0) evidence.push({ source: 'queue', finding: 'nothing in the queue', proves: 'nothing is on its way' });

  // 2. A search that could take this episode
  if (input.runningSearches.length > 0) {
    evidence.push({ source: 'searches', finding: `running: ${input.runningSearches.join(', ')}`, proves: 'Sonarr may take a copy any moment' });
    return done('search_running', 'wait');
  }

  // 3. Earlier Fixes
  if (input.recentFixes.length > 0) {
    evidence.push({
      source: 'earlier_fixes',
      finding: input.recentFixes
        .map((f) => `${f.at.slice(0, 10)}, ${FIX_REASON_WORDS[f.reason] ?? f.reason}${f.wholeSeason ? ', the whole season' : ''}: ${FIX_STATUS_WORDS[f.status] ?? f.status}`)
        .join('; '),
      proves: repeat
        ? 'a Fix finished and did not settle it: only a new file is tried now'
        : input.recentFixes.some((f) => f.status === 'completed')
          ? 'a Fix of the whole season finished; whether it changed this file is not known'
          : input.recentFixes.every((f) => FIX_STATUS_WORDS[f.status] === OPEN_FIX_WORDS)
            ? 'a Fix is at work here now'
            : 'earlier tries did not end in a new file',
    });
  }

  // 4. No file
  if (!file || !own) {
    evidence.push({ source: 'file', finding: 'no file', proves: 'the episode is missing' });
    return done('missing', 'get_a_copy');
  }

  // 5. Twin Files
  let twinSaysReplace = false;
  for (const pair of twinFiles(input.files).pairs) {
    if (!pair.some((f) => f.id === file.id)) continue;
    const other = pair[0].id === file.id ? pair[1] : pair[0];
    const on = input.episodes.filter((e) => e.episodeFileId === other.id);
    if (on.length === 0) continue;
    const label = labelOf(on);
    const difference = Math.abs(file.size! - other.size!);
    twins.push({ fileId: other.id, episodes: label, sizeDifference: difference, runtimeSeconds: file.runtimeSeconds! });
    const theirs = fileTitleVerdict(other, input.episodes);
    const twinIsWrong = own.verdict === 'agrees' && theirs.verdict === 'disagrees';
    if (!twinIsWrong) twinSaysReplace = true;
    evidence.push({
      source: 'twin',
      finding: `same length and ${bytes(difference)} apart from ${label}'s file (this one: ${NAME_SAYS[own.verdict]}; that one: ${NAME_SAYS[theirs.verdict]})`,
      proves: twinIsWrong
        ? `the two are likely the same, and by its name ${label}'s file is the misplaced one: tell staff about ${label}`
        : 'the two are likely the same, not proof; the person pressing Fix here says this is the misplaced one',
    });
  }
  if (twinSaysReplace) return done('same_as_another_episode', 'replace', { wrongContent: true });

  // 6. The name, then the media itself
  const named = own.namedEpisodeId === null ? null : (input.episodes.find((e) => e.id === own.namedEpisodeId) ?? null);
  const number = otherNumbers(own.name, slot);
  const hasNumber = own.name !== null && parseReleaseName(own.name).episodes.length > 0;
  const says =
    own.verdict === 'disagrees' && named
      ? `the name has the title of ${episodeCodeOf(named)}`
      : own.verdict !== 'silent'
        ? NAME_SAYS[own.verdict]
        : hasNumber
          ? 'the name has the right number and no episode title'
          : 'the name has no episode number and no episode title';
  evidence.push({
    source: 'title',
    finding:
      own.name === null
        ? 'no release name is known'
        : own.verdict === 'silent' && number
          ? `the number in the name is ${number}, not ${labelOf(slot)}: ${own.name}`
          : `${says}${number ? `, and its number is ${number}, not ${labelOf(slot)}` : ''}: ${own.name}`,
    proves:
      own.verdict === 'disagrees'
        ? 'the file is very likely another episode'
        : own.verdict === 'agrees'
          ? 'only that it was posted as this episode'
          : number
            ? 'it may be another episode, or only posted under another numbering'
            : 'nothing about the content',
  });
  if (own.verdict === 'disagrees') {
    if (named && named.episodeFileId === null) {
      evidence.push({ source: 'file', finding: `${episodeCodeOf(named)} has no file`, proves: 'this may be the only copy of that episode' });
      return done('named_for_another_episode', 'staff', { wrongContent: true });
    }
    return done('named_for_another_episode', 'replace', { wrongContent: true });
  }
  const seasonFiles = input.files.filter(
    (f) => f.id !== file.id && input.episodes.some((e) => e.episodeFileId === f.id && e.seasonNumber === slot[0]!.seasonNumber),
  );
  const middle = median(seasonFiles.flatMap((f) => (f.runtimeSeconds === null ? [] : [f.runtimeSeconds])));
  // Specials have any length, so it says nothing there.
  const short =
    slot[0]!.seasonNumber !== 0 &&
    file.runtimeSeconds !== null &&
    middle !== null &&
    seasonFiles.filter((f) => f.runtimeSeconds !== null).length >= SHORT_RUNTIME_MIN_FILES &&
    file.runtimeSeconds < middle * SHORT_RUNTIME_RATIO;
  const show = lengthOfShow(slot, input.episodes, input.files.filter((f) => f.id !== file.id));
  const times = timesTooLong(file.runtimeSeconds, slot, input.episodes, show);
  // This episode's title in the name is no excuse: of the 127 such files 3 have it, and by its length none of those is right (2026-12-30).
  const long = times !== null;
  const broken = file.audioStreamCount === 0 ? 'no sound' : file.resolution === '0x0' ? 'no picture' : null;
  evidence.push({
    source: 'media',
    finding: broken ?? (short ? `${file.runtimeSeconds} seconds; the season's middle length is ${middle} seconds` : long ? `${file.runtimeSeconds} seconds; the show's other files have about ${Math.round(show.middle! * slot.length)}, and Sonarr says ${show.expected}` : file.runtimeSeconds === null ? 'Sonarr has no length for the file' : `${file.runtimeSeconds} seconds, ${file.size === null ? 'size unknown' : bytes(file.size)}`),
    proves: broken ? 'the file is broken' : short ? 'it is much shorter than the others' : long ? 'it is far too long for this episode: another show may be in it, or several episodes' : input.namesake?.sure ? 'it is longer than this show usually is' : 'nothing wrong that can be measured',
  });
  if (broken) return done('broken_file', 'replace');
  if (short) return done('much_shorter_than_the_others', 'replace');
  if (input.namesake) {
    const n = input.namesake;
    evidence.push({
      source: 'namesake',
      finding: `${n.episodes} of ${n.show} has ${n.apart <= RUNTIME_NEAR_SECONDS ? 'the same length, to the second' : `nearly the same length (${n.seconds} seconds), and other files here have that show's to the second`}`,
      proves: n.sure ? 'it is very likely that show: it is far too long for this one, and other files here are that show too' : 'one of the two shows very likely has the wrong file; not which one',
    });
    if (n.sure) return done('another_show_of_the_same_name', 'replace', { wrongContent: true });
  }
  if (long) return done('much_longer_than_the_others', 'replace', { wrongContent: true });
  const dolbyVision = isDolbyVisionOnly(file);
  if (file.dynamicRange) {
    evidence.push({
      source: 'picture',
      finding: dolbyVision ? 'the picture is Dolby Vision with nothing to fall back on' : `the picture is ${file.dynamicRange}`,
      proves: dolbyVision ? 'a screen or player without Dolby Vision shows it in green and purple, or not at all' : 'nothing wrong',
    });
  }

  // 7. Audio
  const audio = parseAudioLanguages(file.audioLanguages);
  const original = input.originalLanguage;
  const wanted = [...new Set(['eng', ...(original ? [original] : [])])];
  const names = (codes: readonly string[]) => codes.map(audioLanguageName).join(', ');
  const unlabelled = hasUnlabelledTrack(file.audioLanguages);
  if (unlabelled) {
    // It could be the wanted language, so nothing is said to be missing, and nothing about which one plays first.
    evidence.push({ source: 'audio', finding: `a sound track has no language label${audio.length > 0 ? `; the others are ${names(audio)}` : ''}`, proves: 'nothing: which languages are there could not be told' });
  } else if (audio.length === 0) {
    evidence.push({ source: 'audio', finding: 'no language is written on the sound', proves: 'nothing' });
  } else {
    const carried = wanted.filter((w) => fileHasLanguage(audio, w));
    const starts = wanted.includes(audio[0]!);
    evidence.push({
      source: 'audio',
      finding: `sound in ${names(audio)}${original ? `; the show's own language is ${audioLanguageName(original)}` : ''}`,
      proves: carried.length === 0 ? "neither English nor the show's own language is there" : starts ? 'nothing wrong' : `it starts in ${audioLanguageName(audio[0]!)}`,
    });
    // Without the show's own language there is nothing to compare an unfamiliar track with.
    if (carried.length === 0 && original) return done('audio_missing', 'replace');
    if (carried.length > 0 && !starts && !repeat && !dolbyVision) return done('audio_starts_in_another_language', 'audio_preference');
  }

  // 8. Subtitles
  const subs = parseAudioLanguages(file.subtitles);
  if (audio.length > 0 && !unlabelled && !fileHasLanguage(audio, 'eng')) {
    const has = fileHasLanguage(subs, 'eng');
    const unsure = !has && hasUnlabelledTrack(file.subtitles);
    evidence.push({
      source: 'subtitles',
      finding: has ? 'English subtitles are in the file' : unsure ? 'subtitles without a language label are in the file' : 'no English subtitles in the file (subtitle files beside it are not read here)',
      proves: has ? 'nothing wrong' : unsure ? 'nothing: they may be English' : 'someone who does not speak the language cannot follow it, unless there is a subtitle file beside it',
    });
    if (!has && !unsure && !repeat && !dolbyVision) return done('no_english_subtitles', 'subtitle_search');
  }

  // 9. The picture. Only missing sound comes before it: the new copy needs that too, and the Copy Check looks at the picture either way.
  if (dolbyVision) return done('dolby_vision_only', 'replace');

  // 10. Playback: supports, never decides
  evidence.push({
    source: 'playback',
    finding: input.playbackErrors > 0 ? `${input.playbackErrors} failed play(s) of the show in 48 hours` : 'no failed play of the show in 48 hours',
    proves: 'nothing about this file: the events name the show, and a play can fail on the device or the server',
  });

  // 11.
  return done('nothing_found', 'replace');
}

// ---------------------------------------------------------------------------------------------------------------------
// Choosing the release
// ---------------------------------------------------------------------------------------------------------------------

export type ReleaseDrop =
  | 'not_allowed'
  | 'not_usenet'
  | 'needs_override'
  | 'passes_the_mark'
  | 'pack_or_other_episodes'
  | 'same_release'
  | 'same_group_and_quality'
  | 'tried_before'
  | 'named_for_another_episode'
  | 'name_does_not_confirm'
  | 'another_language'
  | 'dolby_vision_only'
  | 'too_big_for_its_length';

export const RELEASE_DROP_TEXT: Record<ReleaseDrop, string> = {
  not_allowed: 'Sonarr or the hard-refusal list would not take it even with no file there',
  not_usenet: 'is a torrent, or Sonarr does not say; this Fix takes only Usenet releases for now',
  needs_override: 'needs an override, which an episode with a file never gets',
  passes_the_mark: "says remux, or has the best quality of the show's profile: Sonarr could import it over the current file in spite of the mark",
  pack_or_other_episodes: 'does not hold exactly this episode',
  same_release: 'is the release the current file came from',
  same_group_and_quality: 'same release group and quality as the current file',
  tried_before: 'already tried in the last 30 days',
  named_for_another_episode: 'its name says another episode, or cannot be told',
  name_does_not_confirm: 'its name does not confirm the episode, which a wrong-episode repair needs',
  another_language: 'is only in a language that people here could not follow, by what Sonarr says',
  dolby_vision_only: 'says Dolby Vision and no HDR, so many screens would show it in green and purple or not at all',
  too_big_for_its_length: 'is too big for an episode of this length, so it is likely another show of the same name',
};

export interface PlannedRelease {
  key: string;
  title: string;
  group: string | null;
  quality: string | null;
  sizeBytes: number | null;
  indexer: string | null;
  titleVerdict: TitleVerdict | 'none' | null;
  override: boolean;
  /** What the grab sends. */
  offer: ReleasePickOffer;
}

export interface ReleaseChoice {
  /** In the order they would be tried. */
  ranked: PlannedRelease[];
  /** `named`: its name has this episode's title. */
  dropped: Array<{ title: string; indexer: string | null; why: ReleaseDrop; detail: string | null; named?: true }>;
  /** Releases of the season that are not this episode at all (never listed as dropped). */
  otherEpisodes: number;
}

export interface ReleaseChoiceInput {
  releases: readonly ArrRelease[];
  target: Extract<ReleasePickTarget, { kind: 'sonarr' }>;
  slot: readonly FixPlanEpisode[];
  current: CurrentFileIdentity | null;
  /** Release names grabbed for the slot in the last 30 days. */
  tried: readonly string[];
  triedGuids?: readonly string[];
  /** The best quality of the show's profile, when it was read: the Keep Mark has it too (decision 14). */
  bestQualityId?: number;
  wrongContent: boolean;
  needsLanguages: readonly string[];
  /** The show's own, which Sonarr also gives a release whose name says nothing. */
  originalLanguage: string | null;
  /** What is in the queue for these episodes failed or is stuck, and the run removes it before its grab: it is no reason against a release. */
  clearsQueue?: boolean;
  /** Take one that says Dolby Vision only when nothing else is left (`mayBeDolbyVisionOnly`). */
  dolbyVisionLast?: boolean;
  /** What is wrong has nothing to do with who posted the file (`GROUP_SAYS_NOTHING`), so its group is as good as another. */
  anyGroup?: boolean;
  /** `minutesForSize`. Null: no size is judged. */
  minutes?: number | null;
}

/** Causes in the encode or the sound. Where another show or episode may be in the file, its group may have posted it wrongly again. */
export const GROUP_SAYS_NOTHING: ReadonlySet<FixCause> = new Set(['broken_file', 'much_shorter_than_the_others', 'dolby_vision_only', 'audio_missing']);

/**
 * May a copy be Dolby Vision only, when nothing else is left? Never in place of one that is so itself, and not when the current file may well
 * be right (nothing was found, or only a Twin File hints at it): that one plays on every screen. Better than a broken file or another show, though.
 */
export function mayBeDolbyVisionOnly(d: { cause?: unknown; nameDisagrees: boolean }, current: Pick<FixPlanFile, 'dynamicRange'> | null): boolean {
  return current === null || (!isDolbyVisionOnly(current) && d.cause !== 'nothing_found' && (d.cause !== 'same_as_another_episode' || d.nameDisagrees));
}

/**
 * How clearly a release has the sound that is needed: 0, Sonarr lists it; 1, the name says more than one language or Sonarr lists none; 2, Sonarr
 * lists the show's own, as it also does when the name says nothing (and for `DUAL`). Null: only another language.
 */
function soundOf(release: Pick<ArrRelease, 'title' | 'languages'>, needs: readonly string[], original: string | null): 0 | 1 | 2 | null {
  const listed = release.languages.filter((name) => name.toLowerCase() !== 'unknown').map((name) => (name.toLowerCase() === 'original' ? original : languageCodeFromArrName(name)));
  if (needs.length === 0 || listed.some((l) => l !== null && needs.includes(l))) return 0;
  if (listed.length === 0 || /(?:^|[^a-z0-9])(?:multi|dual)(?![a-z0-9]|[ ._-]*subs?(?![a-z]))/i.test(release.title)) return 1;
  // Null is in both when the show's own language has no code here.
  return listed.includes(original) ? 2 : null;
}

/** D-16 "Choosing the release": the drops, then what is left in this order: no override, not Dolby Vision only, more than the show's own language when that is not enough, no upscale, name-confirmed, clearly the language, another group, then Sonarr's own order. */
export function chooseReplacement(input: ReleaseChoiceInput): ReleaseChoice {
  const slotIds = new Set(input.slot.map((e) => e.id));
  // Judged as if the slot were empty (P4 decision 38).
  const target = {
    ...input.target,
    seasonEpisodes: input.target.seasonEpisodes.map((e) => (slotIds.has(e.id) ? { ...e, hasFile: false } : e)),
  };
  const { rows, offers, counts } = classifyReleases(input.releases, target, { replacing: true, clearsQueue: input.clearsQueue });
  const byKey = new Map(input.releases.map((r) => [releaseKey(r), r] as const));
  const offerByKey = new Map(offers.map((o) => [o.key, o] as const));
  const tried = new Set(input.tried.map(normalizeReleaseName));
  const same = (a: string | null | undefined, b: string | null | undefined) =>
    !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
  const onDisk = input.current !== null;

  const why = (row: ReleasePickRow, release: ArrRelease): ReleaseDrop | null => {
    const heldIds = offerByKey.get(row.key)?.episodeIds ?? null;
    const isPack = release.fullSeason || row.reasons.some((r) => r.code === 'pack' || r.code === 'holds_episode_with_file');
    if (isPack || (row.state !== 'not_allowed' && (heldIds ? heldIds.length !== slotIds.size || heldIds.some((id) => !slotIds.has(id)) : slotIds.size !== 1))) {
      return 'pack_or_other_episodes';
    }
    if (row.reasons.some((r) => r.code === 'title_names_other_episode')) return 'named_for_another_episode';
    if (row.state === 'not_allowed') return 'not_allowed';
    // A torrent keeps its id, goes on seeding and is copied or linked, none of which the Checked Swap was proven with.
    if (release.protocol?.toLowerCase() !== 'usenet') return 'not_usenet';
    if (row.state === 'override' && onDisk) return 'needs_override';
    // At any resolution: Sonarr takes that from the picture, so a "1080p Remux" can turn out to be the best entry of the profile.
    if (onDisk && (/remux/i.test(release.title) || (input.bestQualityId !== undefined && release.qualityModel?.quality?.id === input.bestQualityId))) return 'passes_the_mark';
    if (input.current && sameReleaseBasis(input.current, release)) return 'same_release';
    if (input.current && same(input.current.releaseGroup, release.releaseGroup) && same(input.current.qualityName, release.qualityName)) {
      return 'same_group_and_quality';
    }
    if (tried.has(normalizeReleaseName(release.title)) || input.triedGuids?.includes(release.guid)) return 'tried_before';
    const verdict = row.evidence?.verdict ?? 'silent';
    if (verdict === 'ambiguous' || verdict === 'disagrees') return 'named_for_another_episode';
    if (input.wrongContent && verdict !== 'agrees') return 'name_does_not_confirm';
    if (soundOf(release, input.needsLanguages, input.originalLanguage) === null) return 'another_language';
    if (!input.dolbyVisionLast && saysDolbyVisionOnly(release.title)) return 'dolby_vision_only';
    const most = release.source?.toLowerCase().startsWith('bluray') ? undefined : RELEASE_MB_PER_MINUTE[release.resolution ?? 0];
    if (input.minutes && release.size !== null && most !== undefined && release.size / 1e6 > most * input.minutes) return 'too_big_for_its_length';
    return null;
  };

  const kept: Array<{ row: ReleasePickRow; at: number }> = [];
  const dropped: ReleaseChoice['dropped'] = [];
  rows.forEach((row, at) => {
    const release = byKey.get(row.key);
    if (!release) return;
    const drop = why(row, release);
    // Every row that may be taken has its offer; without one there is nothing to send.
    if (drop === null && offerByKey.has(row.key)) kept.push({ row, at });
    else if (drop === null) dropped.push({ title: row.title, indexer: row.indexer, why: 'not_allowed', detail: null });
    else dropped.push({ title: row.title, indexer: row.indexer, why: drop, detail: drop === 'not_allowed' || drop === 'needs_override' ? row.reasons.map((r) => r.text).join('; ') || null : null, ...(row.evidence?.verdict === 'agrees' ? { named: true as const } : {}) });
  });
  const agrees = (r: ReleasePickRow) => (r.evidence?.verdict === 'agrees' ? 0 : 1);
  // A missing group is not another one: it is not known.
  const group = (r: ReleasePickRow) => (input.anyGroup || !input.current ? 0 : !input.current.releaseGroup || !r.releaseGroup ? 1 : same(input.current.releaseGroup, r.releaseGroup) ? 2 : 0);
  const dolbyVision = (r: ReleasePickRow) => (saysDolbyVisionOnly(r.title) ? 1 : 0);
  const overrides = (r: ReleasePickRow) => (r.state === 'override' ? 1 : 0);
  const upscaled = (r: ReleasePickRow) => (saysUpscaled(r.title) ? 1 : 0);
  // One that is listed in the show's own language only seldom passes the check, and three such downloads end the run.
  const hopeless = (r: ReleasePickRow) => (sound(r) === 2 ? 1 : 0);
  const sound = (r: ReleasePickRow) => soundOf(byKey.get(r.key)!, input.needsLanguages, input.originalLanguage) ?? 3;
  kept.sort((a, b) => overrides(a.row) - overrides(b.row) || dolbyVision(a.row) - dolbyVision(b.row) || hopeless(a.row) - hopeless(b.row) || upscaled(a.row) - upscaled(b.row) || agrees(a.row) - agrees(b.row) || sound(a.row) - sound(b.row) || group(a.row) - group(b.row) || a.at - b.at);
  return {
    ranked: kept.map(({ row }) => ({
      key: row.key,
      title: row.title,
      group: row.releaseGroup,
      quality: row.qualityName,
      sizeBytes: row.sizeBytes,
      indexer: row.indexer,
      titleVerdict: row.evidence?.verdict ?? null,
      override: row.state === 'override',
      offer: offerByKey.get(row.key)!,
    })),
    dropped,
    otherEpisodes: counts.dropped,
  };
}

/** The episodes a name's own numbers point at (a Staging Episode must never be one of them). */
export function episodesNamedBy(names: readonly string[], episodes: readonly FixPlanEpisode[]): Set<number> {
  const out = new Set<number>();
  for (const name of names) {
    const parsed = parseReleaseName(name);
    if (parsed.season === null) continue;
    for (const e of episodes) if (e.seasonNumber === parsed.season && parsed.episodes.includes(e.episodeNumber)) out.add(e.id);
  }
  return out;
}
