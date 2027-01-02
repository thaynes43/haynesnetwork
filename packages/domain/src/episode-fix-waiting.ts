// DESIGN-055 D-16 (OpenProject #1646) — WHAT ELSE IS WAITING FOR THE EPISODE. Sonarr imports any finished download that it takes for an upgrade,
// and deletes the file that is there first. So a Fix asks before it begins, before it lets go of what keeps the old file, and before it says
// that the current file is still there.
//
// Three lists, because each has a gap: Sonarr's queue is empty for a while after a start and a grab, its history knows only what Sonarr sent
// for, and a download client knows no episodes. `waitingForEpisode` is pure; `whatMayLand` reads for it.
import type { ArrReleaseHistoryRecord, SonarrQueueRecord } from '@hnet/arr';
import type { EpisodeFixAttemptRow, EpisodeFixRunRow } from '@hnet/db';
import type { ArrClientBundle } from './arr-clients';
import { fixClientAt } from './episode-fix-client';
import type { FixDownloadClient, FixJob } from './episode-fix-engine';
import { queueRecordState, type QueueRecordState } from './queue-state';
import { normalizeTokens } from './title-evidence';

/** How long a download that Sonarr has just taken may be in its history only. Its queue is read from the clients once a minute. */
export const FIX_RIVAL_UNSEEN_MS = 10 * 60_000;
/**
 * A grab of Sonarr's that is older than this, is not in its queue, and whose job the client still lists as unfinished is one that stands still.
 * Of the 2,053 grabs in Sonarr's history from 2026-12-04 to 2027-01-02 half had ended after 4 minutes, 99 of 100 after 6.6 hours, and the
 * longest after 9.5 hours. Three more took 6 to 17 days, and were stuck.
 */
export const FIX_RIVAL_RUNS_MS = 12 * 60 * 60_000;
/** Sonarr writes its history and its queue a moment apart. */
const SLACK_MS = 2 * 60_000;
/** The checks of Sonarr's health page that say it does not reach a client: it is leaving one out after errors, or cannot talk to one. */
const NO_CLIENT: ReadonlySet<string> = new Set(['DownloadClientStatusCheck', 'DownloadClientCheck']);
/** The states of a download in Sonarr's queue (`trackedDownloadState`) after which nothing of it is imported. */
export const NEVER_IMPORTED: ReadonlySet<string> = new Set(['imported', 'failed', 'failedpending', 'ignored']);

export interface WaitingDownload {
  id: string | null;
  title: string;
  /** `client`: only a download client knows it. */
  from: 'queue' | 'history' | 'client';
  /** False: Sonarr matched it to no episode, or only its name says what it is. */
  placed: boolean;
  /** Of one in the queue: how it stands there. */
  state?: Exclude<QueueRecordState, 'failed'>;
  /** Of one that Sonarr has sent for and does not list. */
  grabbedAt?: Date;
  /** Of one whose job a client has finished. */
  finishedAt?: Date;
  /** Sonarr's name for the client that has it. */
  client?: string | null;
  /** No list has it, and none can say that it is over: its client did not answer, or this app cannot read it. */
  unread?: true;
  /** Sonarr's queue has it now, for this episode or for another one, as one that it can still import. */
  listed?: true;
  /** Sonarr's history calls it this, and that is not the end of it (`waitingForEpisode`). */
  ended?: 'failed' | 'ignored';
  /** Counts only for as long as Sonarr does not reach a client. */
  away?: true;
}

// ---- Names ----------------------------------------------------------------------------------------------------------

export interface NamedShow {
  /** Its title and its other names. */
  titles: readonly string[];
  /** Of its first episode, as Sonarr has it. */
  year?: number | null;
}
export interface NamedEpisode {
  seasonNumber: number;
  episodeNumber: number;
  /** Its number through all seasons, when Sonarr has one. Its type says little: One Piece is a standard show here, and its releases count so. */
  absoluteEpisodeNumber?: number | null;
  /** YYYY-MM-DD. */
  airDate?: string | null;
}

const YEAR = /^(19|20)\d\d$/;
const REGIONS: Readonly<Record<string, string>> = { us: 'us', usa: 'us', uk: 'uk', gb: 'uk', au: 'au', nz: 'nz', ca: 'ca', ie: 'ie' };
/** Sonarr leaves these out when it compares titles, unless one is the first or the last word. */
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'of']);

interface Title {
  /** The words in one piece, as Sonarr compares them. */
  key: string;
  year: number | null;
  region: string | null;
}
/** A title's words, and apart from them the year and the country at its end: releases leave those out or add them. */
function readTitle(words: readonly string[]): Title {
  const left = [...words];
  let [year, region] = [null as number | null, null as string | null];
  for (;;) {
    const last = left.at(-1)!;
    if (left.length > 1 && year === null && YEAR.test(last)) year = Number(last);
    else if (left.length > 1 && region === null && REGIONS[last]) region = REGIONS[last];
    else break;
    left.pop();
  }
  return { key: left.filter((w, i) => i === 0 || i === left.length - 1 || !SMALL.has(w)).join(''), year, region };
}

/** Is that the show? A year or a country that says otherwise makes it another one. Releases also put the year in which the episode aired. */
function isShow(words: readonly string[], show: NamedShow, aired: readonly number[]): boolean {
  // "Some Show COMPLETE S01", "Some Show The Complete Season 1", "Some Show (2020) (82505) - S01E01" with the show's number at TheTVDB.
  const left = [...words];
  for (const extra of [/^\d{5,8}$/, /^complete$/, /^the$/]) if (left.length > 1 && extra.test(left.at(-1)!)) left.pop();
  if (left.length === 0) return false;
  const name = readTitle(left);
  return show.titles.some((t) => {
    const title = readTitle(normalizeTokens(t));
    if (title.key === '' || title.key !== name.key) return false;
    if (name.region && title.region && name.region !== title.region) return false;
    const year = title.year ?? (show.year || null);
    return name.year === null || year === null || [year, ...aired].some((y) => Math.abs(y - name.year!) <= 1);
  });
}

const range = (from: number, to: number) => (to > from && to - from <= 200 ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [...new Set([from, to])]);
const B = '(?<![a-z0-9])';
const END = '(?![a-z0-9])';
const GAP = '[ ._-]*';
/** `S01E03`, `S01.E03`, `S01E01E02`, `S01E01+E02`, `S01E01,E02`, `S01E01-E04`, `S01E01-04`, `S01E01-S01E04`. */
const SXE = new RegExp(`${B}s(\\d{1,4})${GAP}e(\\d{1,4})((?:[ ._+,&-]*(?:s\\d{1,4})?e\\d{1,4}|-\\d{1,3}${END})*)`, 'gi');
/** `1x03`, `1x01-04`, `1x01-1x04`, `1x01x02`, `1x01+1x02`. */
const NXN = new RegExp(`${B}(\\d{1,2})x(\\d{1,3})((?:-\\d{1,3}|[ ._+,&-]*(?:\\d{1,2})?x\\d{1,3})*)${END}`, 'gi');
/** A series without seasons, which Sonarr takes for season 1: `E03`, `Ep03`, `E01-E03`, `Part 3`, `Part Three`, `3of8`. */
const PART = new RegExp(`${B}(?:(?:part|ep?)[ ._-]?(\\d{1,2})((?:[ ._+,&-]*(?:part[ ._-]?|ep?)\\d{1,2}|-\\d{1,2})*)|(\\d{1,2})[ ._-]?of[ ._-]?\\d+|part[ ._-](one|two|three|four|five|six|seven|eight|nine))${END}`, 'gi');
const SPELLED = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
/** `S01`, `S01-S03`, `S01-03`, `Season 1`, `Seasons 1-3`, and with an episode behind it `Season 1 Episode 3`. */
const SEASON = new RegExp(`${B}(?:s|(?:seasons?|series|saison|stagione)[ ._-]*)(\\d{1,4})${END}(?:[ ._]*(?:-|to|and|&|\\+)[ ._]*(?:s|season[ ._-]*)?(\\d{1,3})${END})?(?:[ ._-]+(?:e|ep|episodes?)[ ._-]*(\\d{1,4})(?:-e?(\\d{1,4}))?${END})?`, 'gi');
/** Every season there is. */
const COMPLETE = new RegExp(`${B}complete${END}`, 'gi');
const DATE = /(?<!\d)(\d{4})[ ._-](\d{1,2})[ ._-](\d{1,2})(?!\d)|(?<!\d)(\d{1,2})[ ._-](\d{1,2})[ ._-](\d{4})(?!\d)|(?<!\d)(\d{4})(\d\d)(\d\d)(?!\d)/g;
/** `137`, `E137`, `01-12`, `05v2`. */
const ABSOLUTE = new RegExp(`${B}(?:e|ep|episode|#)?[ ._]*(\\d{1,4})(?:v\\d)?(?:[ ._]*[-~][ ._]*(?:e|ep)?(\\d{1,4})(?:v\\d)?)?${END}`, 'gi');

/** A name as it is, and without what some posters put in front of it: a group or a number in brackets, a site, `abc-` in scene file names. */
function readings(name: string): string[] {
  const base = (name.split(/[\\/]/).filter(Boolean).pop() ?? name).replace(/\.(mkv|mp4|m4v|avi|ts|nzb)$/i, '');
  const bare = base.replace(/^(?:[\s._-]*(?:\[[^\]]*\]|\([^)]*\)|\{[^}]*\}|【[^】]*】))+[\s._-]*/, '');
  const site = bare.replace(/^(?:www[. ])?[a-z0-9-]+[. ](?:com|net|org|info|cc|to|tv|me|ws|site|xyz|online)[\s_-]+/i, '');
  const group = bare.replace(/^[a-z0-9]{2,12}-(?=[a-z0-9]+[._ ])/i, '');
  return [...new Set([base, bare, site, group])].filter(Boolean);
}

/**
 * Does a release's name say this show and one of these episodes, or a whole season of it? A name that says neither is no evidence. Where it can be
 * read both ways the answer is yes: that costs a wait, and a no can cost the file.
 */
export function nameMayBeFor(name: string, show: NamedShow, episodes: readonly NamedEpisode[]): boolean {
  const aired = episodes.flatMap((e) => (e.airDate ? [Number(e.airDate.slice(0, 4))] : []));
  const inSeason = (from: number, to: number) => episodes.some((e) => e.seasonNumber >= from && e.seasonNumber <= Math.max(from, to));
  const has = (season: number, numbers: readonly number[]) => episodes.some((e) => e.seasonNumber === season && numbers.includes(e.episodeNumber));
  const last = (rest: string | undefined, first: string) => Number([...(rest ?? '').matchAll(/(\d+)(?=$|[^\dx])/gi)].at(-1)?.[1] ?? first);
  const covers: Array<[RegExp, (m: RegExpMatchArray) => boolean]> = [
    [SXE, (m) => has(Number(m[1]), range(Number(m[2]), Number(/(\d+)$/.exec(m[3] ?? '')?.[1] ?? m[2])))],
    [NXN, (m) => has(Number(m[1]), range(Number(m[2]), last(m[3], m[2]!)))],
    [PART, (m) => has(1, m[4] ? [SPELLED.indexOf(m[4].toLowerCase()) + 1] : range(Number(m[3] ?? m[1]), Number(/(\d+)$/.exec(m[2] ?? '')?.[1] ?? m[3] ?? m[1])))],
    [SEASON, (m) => (m[3] ? has(Number(m[1]), range(Number(m[3]), Number(m[4] ?? m[3]))) : inSeason(Number(m[1]), Number(m[2] ?? m[1])))],
    [
      DATE,
      (m) => {
        const day = (y: string, a: string, b: string) => `${y}-${a.padStart(2, '0')}-${b.padStart(2, '0')}`;
        const days = m[1] ? [day(m[1], m[2]!, m[3]!)] : m[7] ? [day(m[7], m[8]!, m[9]!)] : [day(m[6]!, m[4]!, m[5]!), day(m[6]!, m[5]!, m[4]!)];
        return episodes.some((e) => e.airDate != null && days.includes(e.airDate.slice(0, 10)));
      },
    ],
  ];
  return readings(name).some((text) => {
    const shown = (m: RegExpMatchArray) => isShow(normalizeTokens(text.slice(0, m.index)), show, aired);
    if (covers.some(([at, covered]) => [...text.matchAll(at)].some((m) => shown(m) && covered(m)))) return true;
    // "COMPLETE" alone is every season, and a number alone counts through all of them. With a season in the name that counts.
    if ([SXE, NXN, SEASON].some((at) => [...text.matchAll(at)].some(shown))) return false;
    // Old scene names say 103 for S01E03, and Sonarr reads that too.
    const through = (m: RegExpMatchArray) =>
      episodes.some((e) => (e.absoluteEpisodeNumber != null && range(Number(m[1]), Number(m[2] ?? m[1])).includes(e.absoluteEpisodeNumber)) || (m[2] === undefined && /^\d{3,4}$/.test(m[1]!) && Number(m[1]) === e.seasonNumber * 100 + e.episodeNumber));
    return [...text.matchAll(COMPLETE)].some(shown) || [...text.matchAll(ABSOLUTE)].some((m) => shown(m) && through(m));
  });
}

// ---- The three lists ------------------------------------------------------------------------------------------------

/** One that this run has seen waiting, as its record keeps it (`diagnosis.seen`). */
export interface SeenDownload {
  id: string;
  title: string;
  /** Sonarr's name for the client that has it, when something says so. */
  client: string | null;
  /** Only its name said for which episode it is. */
  byName?: true;
  at: string;
  /** When Sonarr's queue last had it as one that it can still import, to the minute. */
  listed?: string;
}

export interface WaitingInput {
  show: NamedShow;
  /** Every episode of the file. */
  episodes: ReadonlyArray<NamedEpisode & { id: number }>;
  /** Of the show, or of more: only what may be for these episodes counts. `seriesId`: the show. */
  seriesId: number;
  queue: readonly SonarrQueueRecord[];
  history: readonly ArrReleaseHistoryRecord[];
  /** Of every client this app reads. `notSonarrs`: of a category that Sonarr does not look at. `client`: Sonarr's name for it. */
  jobs: ReadonlyArray<FixJob & { notSonarrs?: boolean; client?: string }>;
  /** Sonarr's names of the clients that this app reads and that have answered. Only of those a missing job says that it is gone. */
  answered: readonly string[];
  seen?: readonly SeenDownload[];
  /** Sonarr says that it does not reach a client. */
  away?: boolean;
  /** Taken out by this run through Sonarr, which said that it was done. Sonarr writes nothing in its history for that. */
  removed?: ReadonlyArray<{ id: string; at: Date }>;
  /** Download ids that are not another download. */
  ours?: readonly string[];
  now: Date;
}

export type LastWord = 'grabbed' | 'imported' | 'failed' | 'ignored';
const WORDS: Readonly<Record<string, LastWord>> = { grabbed: 'grabbed', downloadfolderimported: 'imported', downloadfailed: 'failed', downloadignored: 'ignored' };
/**
 * THE RULE BY THE EPISODE: what Sonarr's history says last of one download, for each episode. Sonarr is through with it for an episode when that is not
 * "grabbed". Other episodes of a pack say nothing about this one, and an end before the same torrent was sent for again says nothing either.
 */
export function lastWords(history: readonly ArrReleaseHistoryRecord[], id: string): Map<number, LastWord> {
  return new Map([...lastRecords(history, id)].map(([episode, { word }]) => [episode, word]));
}
function lastRecords(history: readonly ArrReleaseHistoryRecord[], id: string): Map<number, { row: number; word: LastWord; at: string | null }> {
  const last = new Map<number, { row: number; word: LastWord; at: string | null }>();
  for (const h of history) {
    const word = WORDS[h.eventType.toLowerCase()];
    if (!word || h.downloadId !== id || h.episodeId === null) continue;
    if (h.id >= (last.get(h.episodeId)?.row ?? 0)) last.set(h.episodeId, { row: h.id, word, at: h.date });
  }
  return last;
}
/** Was it imported onto every episode it was sent for? A pack of which one episode was refused was not. */
export function importedWhole(history: readonly ArrReleaseHistoryRecord[], id: string): boolean {
  const words = [...lastWords(history, id).values()];
  return words.length > 0 && words.every((w) => w === 'imported');
}

/**
 * Everything that Sonarr may still put on the episode. A download counts until something says that it is over, for every episode of the file:
 * - Sonarr's history has an end for it after its last grab. "Imported" is one. "Failed" and "ignored" are one when Sonarr's queue has not had it since
 *   and 10 minutes have passed, or when its job is gone: "Mark as failed" on Sonarr's history page writes that word and stops nothing, so Sonarr
 *   imports the download all the same, at the latest after its next start;
 * - its job is gone from a client that this app reads and that has answered;
 * - this run took it out itself.
 * That Sonarr's queue does not list it is never such a thing: the queue is empty after a start of Sonarr, and after one read of a client that
 * failed. When no list can say it, one that the run has seen counts to the end, and one that it has not seen for 12 hours after its grab, or for as
 * long as Sonarr does not reach a client.
 */
export function waitingForEpisode(input: WaitingInput): WaitingDownload[] {
  const ids = input.episodes.map((e) => e.id);
  const seasons = new Set(input.episodes.map((e) => e.seasonNumber));
  const ours = new Set(input.ours ?? []);
  const known = new Map<string, ReturnType<typeof lastRecords>>();
  const words = (id: string) => known.get(id) ?? known.set(id, lastRecords(input.history, id)).get(id)!;
  const found = new Map<string, WaitingDownload>();
  const add = (w: WaitingDownload) => void (found.has(w.id ?? w.title) || found.set(w.id ?? w.title, w));

  const listed = new Set(input.queue.flatMap((q) => (q.downloadId ? [q.downloadId] : [])));
  const dead = (q: SonarrQueueRecord) => queueRecordState(q) === 'failed' || NEVER_IMPORTED.has((q.trackedDownloadState ?? '').toLowerCase());
  const live = new Set(input.queue.flatMap((q) => (q.downloadId && !dead(q) ? [q.downloadId] : [])));
  const doneHere = new Set<string>();
  for (const q of input.queue) {
    if (q.downloadId && ours.has(q.downloadId)) continue;
    if (q.seriesId != null && q.seriesId !== input.seriesId) continue;
    const here = q.episodeId != null ? ids.filter((e) => e === q.episodeId) : q.seasonNumber == null || seasons.has(q.seasonNumber) ? ids : [];
    if (here.length === 0) continue;
    const state = queueRecordState(q);
    if (state === 'failed' || dead(q)) {
      if (q.downloadId) doneHere.add(q.downloadId);
      continue;
    }
    // A client can keep a job that Sonarr has imported.
    if (q.downloadId && here.every((e) => words(q.downloadId!).get(e)?.word === 'imported')) continue;
    add({ id: q.downloadId ?? null, title: q.title ?? 'unnamed', from: 'queue', placed: q.episodeId != null, state, client: q.downloadClient ?? null, listed: true });
  }

  const jobs = input.jobs.filter((j) => !j.failed);
  const jobOf = (id: string) => jobs.find((j) => j.id === id);
  const seen = (input.seen ?? []).filter((s) => !ours.has(s.id));
  /** Is that the end of it for this episode? */
  const over = (id: string, { word, at }: { word: LastWord; at: string | null }) => {
    if (word === 'grabbed') return false;
    // The queue itself has it as failed or ignored: then Sonarr is through with the whole download.
    if (word === 'imported' || (listed.has(id) && !live.has(id))) return true;
    const last = live.has(id) ? input.now.toISOString() : seen.find((s) => s.id === id)?.listed;
    return at !== null && input.now.getTime() - Date.parse(at) >= FIX_RIVAL_UNSEEN_MS && !(last && Date.parse(last) > Date.parse(at) + SLACK_MS);
  };
  const sentFor = (h: ArrReleaseHistoryRecord) => h.eventType.toLowerCase() === 'grabbed';
  // Newest first: the last grab of a download is the one that counts.
  for (const h of input.history.filter(sentFor).sort((a, b) => b.id - a.id)) {
    if (h.downloadId === null || ours.has(h.downloadId) || found.has(h.downloadId) || !ids.some((e) => e === h.episodeId)) continue;
    const id = h.downloadId;
    const word = words(id).get(h.episodeId!)!;
    if (over(id, word)) continue;
    const ended = word.word === 'failed' || word.word === 'ignored' ? { ended: word.word } : {};
    const grabbedAt = h.date === null ? undefined : new Date(h.date);
    const age = grabbedAt ? input.now.getTime() - grabbedAt.getTime() : 0;
    const job = jobOf(id);
    const removed = input.removed?.some((x) => x.id === id && !(grabbedAt && grabbedAt > x.at)) ?? false;
    const gone = !job && (removed || (h.downloadClientName !== undefined && input.answered.includes(h.downloadClientName)));
    const unsure = !gone && (age < FIX_RIVAL_RUNS_MS || seen.some((s) => s.id === id));
    const away = !gone && !unsure && !job && !listed.has(id) && input.away === true;
    if (!job && !listed.has(id) && !unsure && !away && (removed || ended.ended || age >= FIX_RIVAL_UNSEEN_MS)) continue;
    add({ id, title: h.sourceTitle ?? 'unnamed', from: 'history', placed: true, grabbedAt, finishedAt: job?.finishedAt, client: h.downloadClientName ?? null, ...(!job && !listed.has(id) && !gone ? { unread: true as const } : {}), ...(live.has(id) ? { listed: true as const } : {}), ...ended, ...(away ? { away } : {}) });
  }

  const byName = (name: string, id: string) => input.episodes.some((e) => !words(id).has(e.id) && nameMayBeFor(name, input.show, [e]));
  for (const j of jobs) {
    // Sent for by Sonarr, and for other episodes: that counts, whatever its name says.
    if (ours.has(j.id) || j.notSonarrs || listed.has(j.id) || input.history.some((h) => sentFor(h) && h.downloadId === j.id)) continue;
    if (byName(j.name, j.id)) add({ id: j.id, title: j.name, from: 'client', placed: false, finishedAt: j.finishedAt, client: j.client ?? null });
  }

  for (const s of seen) {
    const own = ids.flatMap((e) => words(s.id).get(e) ?? []);
    // With a word of Sonarr's for this episode it was judged above.
    if (found.has(s.id) || own.length > 0 || doneHere.has(s.id)) continue;
    // Only its name spoke for this episode, and Sonarr knows better now.
    if (s.byName && (listed.has(s.id) || words(s.id).size > 0)) continue;
    const job = jobOf(s.id);
    const gone = !job && !listed.has(s.id) && ((s.client !== null && input.answered.includes(s.client)) || (input.removed ?? []).some((x) => x.id === s.id));
    if (!gone) add({ id: s.id, title: s.title, from: s.byName ? 'client' : 'history', placed: !s.byName, finishedAt: job?.finishedAt, client: s.client, ...(!job && !listed.has(s.id) ? { unread: true as const } : {}) });
  }
  return [...found.values()];
}

/**
 * Has Sonarr had the time to list one that it does not list? It looks every minute. `up`: since when Sonarr has been there, as far as that is known;
 * one that was away has not looked. An unfinished job of its own that is far older than any that ran is standing still.
 */
export function sonarrPassedOver(w: WaitingDownload, o: { now: Date; up: readonly Date[] }): boolean {
  const long = (at: Date, ms: number) => o.now.getTime() - at.getTime() >= ms;
  if (w.from === 'queue' || !o.up.every((at) => long(at, FIX_RIVAL_UNSEEN_MS))) return false;
  if (w.finishedAt) return long(w.finishedAt, FIX_RIVAL_UNSEEN_MS);
  return w.from === 'history' && w.grabbedAt !== undefined && long(w.grabbedAt, FIX_RIVAL_RUNS_MS);
}

/** What this run has seen waiting for its episode. */
export const seenDownloads = (run: Pick<EpisodeFixRunRow, 'diagnosis'>): SeenDownload[] => (run.diagnosis as { seen?: SeenDownload[] }).seen ?? [];
/**
 * Of what was found now, what the run's record does not have yet, or has as listed more than a minute ago. One without an id is Sonarr's own to
 * remember: it has not been sent to a client. One that counts only while Sonarr does not reach a client is not written down.
 */
export const newlySeen = (run: Pick<EpisodeFixRunRow, 'diagnosis'>, found: readonly WaitingDownload[], now: Date): SeenDownload[] =>
  found.flatMap((w) => {
    if (w.id === null || w.away) return [];
    const known = seenDownloads(run).find((s) => s.id === w.id);
    if (known && (!w.listed || (known.listed && now.getTime() - Date.parse(known.listed) < 60_000))) return [];
    return [{ ...(known ?? { id: w.id, title: w.title, client: w.client ?? null, ...(w.from === 'client' ? { byName: true as const } : {}), at: now.toISOString() }), ...(w.listed ? { listed: now.toISOString() } : {}) }];
  });

export interface MayLand {
  found: WaitingDownload[];
  /** The clients that did not answer, by Sonarr's name for them. Not one that Sonarr has switched off: it takes nothing from that. */
  silent: string[];
  /** Every client of Sonarr's that nobody has looked into, and why. */
  unread: string[];
}
/**
 * MAY ANYTHING STILL LAND ON THE EPISODE? The one place that answers this, for every delete of a file of the run's, for the end of a run, for its report
 * and for staff. Read now: Sonarr's queue, its history, and every download client this app reads. The run's own downloads are not meant. It throws
 * when Sonarr does not answer.
 *
 * `last`: before a download is asked for, before the exchange, before a delete, and before it is said that the file is still there. Otherwise, while
 * nothing is at stake yet, one that Sonarr has had the time to list and does not list is left out.
 */
export async function whatMayLand(o: {
  sonarr: ArrClientBundle['read']['sonarr'];
  downloadClients: readonly FixDownloadClient[];
  run: Pick<EpisodeFixRunRow, 'seriesId' | 'episodeIds' | 'createdAt' | 'diagnosis'>;
  attempts: ReadonlyArray<Pick<EpisodeFixAttemptRow, 'downloadId' | 'calls'>>;
  last: boolean;
  now: Date;
}): Promise<MayLand> {
  const { sonarr, run, now, last } = o;
  // Before the queue: a client that comes back in between is then on this page, or its downloads are in the queue.
  const away = last && (await sonarr.listHealth()).some((h) => NO_CLIENT.has(h.source ?? ''));
  const [series, episodes, queue, history, clients] = await Promise.all([sonarr.getSeriesById(run.seriesId), sonarr.listEpisodes(run.seriesId), sonarr.getQueue(run.seriesId), sonarr.getSeriesReleaseHistory(run.seriesId), sonarr.listDownloadClients()]);
  const at = (c: (typeof clients)[number]) => (c.host !== null && c.port !== null ? fixClientAt({ host: c.host, port: c.port }) : null);
  const read = await Promise.all(
    o.downloadClients.map(async (c) => {
      const address = fixClientAt(c.address);
      const as = clients.filter((x) => at(x) === address);
      return { address, name: as[0]?.name ?? address, names: as.map((x) => x.name), on: as.some((x) => x.enabled), categories: as.map((x) => x.category?.toLowerCase() ?? null), jobs: await c.jobs().catch(() => null) };
    }),
  );
  const blind = clients.filter((c) => c.enabled && !read.some((x) => x.address === at(c)));
  const asked: WaitingInput = {
    show: { titles: [series.title, ...(series.alternateTitles ?? []).map((a) => a.title)], year: series.year },
    seriesId: run.seriesId,
    episodes: episodes.filter((e) => run.episodeIds.includes(e.id)),
    queue,
    history,
    jobs: read.flatMap((c) => (c.jobs ?? []).map((j) => ({ ...j, client: c.name, notSonarrs: j.category !== undefined && c.categories.length > 0 && !c.categories.some((x) => x === null || x === j.category!.toLowerCase()) }))),
    ours: o.attempts.flatMap((a) => (a.downloadId ? [a.downloadId] : [])),
    answered: read.flatMap((c) => (c.jobs === null ? [] : c.names)),
    seen: seenDownloads(run),
    // Sonarr said that it was done: with another answer its own list can have missed it.
    removed: o.attempts.flatMap((a) => a.calls.flatMap((c) => (c.kind === 'clear_queue' && c.result?.gone === true && c.result.error === undefined && typeof c.intent.downloadId === 'string' ? [{ id: c.intent.downloadId, at: new Date(c.at) }] : []))),
    away,
    now,
  };
  let found = waitingForEpisode(asked);
  if (found.some((w) => w.from === 'client')) {
    // Only its name says so, and another show can have that name. Sonarr may have given it to that one.
    const elsewhere = new Set((await sonarr.getQueueAll()).filter((q) => q.seriesId != null && q.seriesId !== run.seriesId).map((q) => q.downloadId));
    found = found.filter((w) => w.from !== 'client' || !elsewhere.has(w.id));
  }
  if (!last && found.some((w) => sonarrPassedOver(w, { now, up: [run.createdAt] }))) {
    const { startTime } = await sonarr.getSystemStatus();
    const since = startTime && !Number.isNaN(Date.parse(startTime)) ? new Date(startTime) : null;
    found = found.filter((w) => !sonarrPassedOver(w, { now, up: [run.createdAt, ...(since ? [since] : [])] }));
  }
  const silent = read.filter((c) => c.jobs === null);
  return {
    found,
    silent: silent.filter((c) => c.on).map((c) => c.name),
    unread: [...silent.map((c) => `${c.name} (it did not answer)`), ...blind.map((c) => `${c.name} (this app cannot read it)`)],
  };
}
