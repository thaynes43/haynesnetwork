// DESIGN-055 D-16 (OpenProject #1646) — WHAT ELSE IS WAITING FOR THE EPISODE. Sonarr imports any finished download that it takes for an upgrade,
// and deletes the file that is there first. So a Fix asks before it begins, before it lets go of what keeps the old file, and before it says
// that the current file is still there.
//
// Three lists, because each has a gap: Sonarr's queue is empty for a while after a start and a grab, its history knows only what Sonarr sent
// for, and a download client knows no episodes. `waitingForEpisode` is pure; `whatMayLand` reads for it.
import type { ArrReleaseHistoryRecord, SonarrQueueRecord } from '@hnet/arr';
import type { EpisodeFixAttemptRow, EpisodeFixRunRow } from '@hnet/db';
import type { ArrClientBundle } from './arr-clients';
import { fixClientAt, sonarrAvoidsAClient } from './episode-fix-client';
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
  /** Sonarr sent it to a client that this app cannot read, so nobody has looked whether its job is there. */
  unread?: true;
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
/** `S01E03`, `S01.E03`, `S01E01E02`, `S01E01-E04`, `S01E01-04`, `S01E01-S01E04`. */
const SXE = new RegExp(`${B}s(\\d{1,4})${GAP}e(\\d{1,4})((?:${GAP}(?:s\\d{1,4})?e\\d{1,4}|-\\d{1,3}${END})*)`, 'gi');
/** `1x03`, `1x01-04`, `1x01-1x04`. */
const NXN = new RegExp(`${B}(\\d{1,2})x(\\d{1,3})((?:-(?:\\d{1,2}x)?\\d{1,3})*)${END}`, 'gi');
/** `S01`, `S01-S03`, `S01-03`, `Season 1`, `Seasons 1-3`, and with an episode behind it `Season 1 Episode 3`. */
const SEASON = new RegExp(`${B}(?:s|(?:seasons?|series)[ ._-]*)(\\d{1,4})${END}(?:[ ._]*(?:-|to|and|&|\\+)[ ._]*(?:s|season[ ._-]*)?(\\d{1,3})${END})?(?:[ ._-]+(?:e|ep|episodes?)[ ._-]*(\\d{1,4})(?:-e?(\\d{1,4}))?${END})?`, 'gi');
/** Every season there is. */
const COMPLETE = new RegExp(`${B}complete${END}`, 'gi');
const DATE = /(?<!\d)(\d{4})[ ._-](\d{1,2})[ ._-](\d{1,2})(?!\d)|(?<!\d)(\d{1,2})[ ._-](\d{1,2})[ ._-](\d{4})(?!\d)/g;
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
    [SEASON, (m) => (m[3] ? has(Number(m[1]), range(Number(m[3]), Number(m[4] ?? m[3]))) : inSeason(Number(m[1]), Number(m[2] ?? m[1])))],
    [
      DATE,
      (m) => {
        const day = (y: string, a: string, b: string) => `${y}-${a.padStart(2, '0')}-${b.padStart(2, '0')}`;
        const days = m[1] ? [day(m[1], m[2]!, m[3]!)] : [day(m[6]!, m[4]!, m[5]!), day(m[6]!, m[5]!, m[4]!)];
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

export interface WaitingInput {
  show: NamedShow;
  /** Every episode of the file. */
  episodes: ReadonlyArray<NamedEpisode & { id: number }>;
  /** Of the show, or of more: only what may be for these episodes counts. `seriesId`: the show. */
  seriesId: number;
  queue: readonly SonarrQueueRecord[];
  history: readonly ArrReleaseHistoryRecord[];
  /** Of every client this app reads. `notSonarrs`: of a category that Sonarr does not look at. */
  jobs: ReadonlyArray<FixJob & { notSonarrs?: boolean }>;
  /** Names of Sonarr's clients that this app cannot read. */
  unread?: readonly string[];
  /** Download ids that are not another download. */
  ours?: readonly string[];
  now: Date;
}

const is = (h: ArrReleaseHistoryRecord, kind: string, id: string) => h.downloadId === id && h.eventType.toLowerCase() === kind;
/** Is Sonarr through with a download: was it imported onto every episode it was sent for? A pack of which one episode was refused is not. */
export function importedWhole(history: readonly ArrReleaseHistoryRecord[], id: string): boolean {
  const onto = new Set(history.flatMap((h) => (is(h, 'downloadfolderimported', id) ? [h.episodeId] : [])));
  return onto.size > 0 && history.every((h) => !is(h, 'grabbed', id) || onto.has(h.episodeId));
}

/**
 * Everything that Sonarr may still put on the episode. It asks by the episode, as Sonarr does (AlreadyImportedSpecification): a pack of which the other
 * episodes were imported can still bring this one. A queue that does not list something is no answer: it is empty after a start of Sonarr, and after
 * one read of a client that failed. A job in a client counts, and a grab without an import of this episode. What Sonarr itself says about a
 * download comes before what its name says.
 */
export function waitingForEpisode(input: WaitingInput): WaitingDownload[] {
  const ids = new Set(input.episodes.map((e) => e.id));
  const seasons = new Set(input.episodes.map((e) => e.seasonNumber));
  const ours = new Set(input.ours ?? []);
  const by = (kind: string, id: string | null | undefined, here = false) => id != null && input.history.some((h) => is(h, kind, id) && (!here || (h.episodeId !== null && ids.has(h.episodeId))));
  const over = (id: string | null | undefined) => by('downloadfolderimported', id, true) || by('downloadfailed', id) || by('downloadignored', id);
  const found = new Map<string, WaitingDownload>();
  const add = (w: WaitingDownload) => void (found.has(w.id ?? w.title) || found.set(w.id ?? w.title, w));

  const listed = new Set(input.queue.flatMap((q) => (q.downloadId ? [q.downloadId] : [])));
  // A download can be in the queue for its other episodes alone. That is no answer for this one.
  const judged = new Set<string>();
  for (const q of input.queue) {
    if (q.downloadId && ours.has(q.downloadId)) continue;
    if (q.seriesId != null && q.seriesId !== input.seriesId) continue;
    if (q.episodeId != null ? !ids.has(q.episodeId) : q.seasonNumber != null && !seasons.has(q.seasonNumber)) continue;
    if (q.downloadId) judged.add(q.downloadId);
    const state = queueRecordState(q);
    if (state === 'failed' || NEVER_IMPORTED.has((q.trackedDownloadState ?? '').toLowerCase()) || by('downloadfolderimported', q.downloadId, true)) continue;
    add({ id: q.downloadId ?? null, title: q.title ?? 'unnamed', from: 'queue', placed: q.episodeId != null, state });
  }
  const jobs = input.jobs.filter((j) => !j.failed && !ours.has(j.id) && !judged.has(j.id) && !over(j.id));
  for (const h of input.history) {
    if (h.eventType.toLowerCase() !== 'grabbed' || h.downloadId === null || h.episodeId === null || !ids.has(h.episodeId)) continue;
    if (ours.has(h.downloadId) || judged.has(h.downloadId) || over(h.downloadId)) continue;
    const grabbedAt = h.date === null ? undefined : new Date(h.date);
    const job = jobs.find((j) => j.id === h.downloadId);
    const fresh = grabbedAt !== undefined && input.now.getTime() - grabbedAt.getTime() < FIX_RIVAL_UNSEEN_MS;
    const unread = !fresh && !job && h.downloadClientName !== undefined && (input.unread ?? []).includes(h.downloadClientName);
    if (job || fresh || unread || listed.has(h.downloadId)) add({ id: h.downloadId, title: h.sourceTitle ?? 'unnamed', from: 'history', placed: true, grabbedAt, finishedAt: job?.finishedAt, ...(unread ? { unread } : {}) });
  }
  for (const j of jobs) {
    // Sent for by Sonarr, and for other episodes: that counts, whatever its name says.
    if (j.notSonarrs || listed.has(j.id) || by('grabbed', j.id)) continue;
    if (nameMayBeFor(j.name, input.show, input.episodes)) add({ id: j.id, title: j.name, from: 'client', placed: false, finishedAt: j.finishedAt });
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
 * `last`: before a delete, and before it is said that the file is still there. Otherwise, while nothing is at stake yet, one that Sonarr has had the time
 * to list and does not list is left out.
 */
export async function whatMayLand(o: {
  sonarr: ArrClientBundle['read']['sonarr'];
  downloadClients: readonly FixDownloadClient[];
  run: Pick<EpisodeFixRunRow, 'seriesId' | 'episodeIds' | 'createdAt'>;
  attempts: ReadonlyArray<Pick<EpisodeFixAttemptRow, 'downloadId'>>;
  last: boolean;
  now: Date;
}): Promise<MayLand> {
  const { sonarr, run, now, last } = o;
  const [series, episodes, queue, history, clients] = await Promise.all([sonarr.getSeriesById(run.seriesId), sonarr.listEpisodes(run.seriesId), sonarr.getQueue(run.seriesId), sonarr.getSeriesReleaseHistory(run.seriesId), sonarr.listDownloadClients()]);
  const at = (c: (typeof clients)[number]) => (c.host !== null && c.port !== null ? fixClientAt({ host: c.host, port: c.port }) : null);
  const read = await Promise.all(
    o.downloadClients.map(async (c) => {
      const address = fixClientAt(c.address);
      const as = clients.filter((x) => at(x) === address);
      return { address, name: as[0]?.name ?? address, on: as.some((x) => x.enabled), categories: as.map((x) => x.category?.toLowerCase() ?? null), jobs: await c.jobs().catch(() => null) };
    }),
  );
  const blind = clients.filter((c) => c.enabled && !read.some((x) => x.address === at(c)));
  let found = waitingForEpisode({
    show: { titles: [series.title, ...(series.alternateTitles ?? []).map((a) => a.title)], year: series.year },
    seriesId: run.seriesId,
    episodes: episodes.filter((e) => run.episodeIds.includes(e.id)),
    queue,
    history,
    jobs: read.flatMap((c) => (c.jobs ?? []).map((j) => ({ ...j, notSonarrs: j.category !== undefined && c.categories.length > 0 && !c.categories.some((x) => x === null || x === j.category!.toLowerCase()) }))),
    ours: o.attempts.flatMap((a) => (a.downloadId ? [a.downloadId] : [])),
    unread: blind.map((c) => c.name),
    now,
  });
  if (found.some((w) => w.from === 'client')) {
    // Only its name says so, and another show can have that name. Sonarr may have given it to that one.
    const elsewhere = new Set((await sonarr.getQueueAll()).filter((q) => q.seriesId != null && q.seriesId !== run.seriesId).map((q) => q.downloadId));
    found = found.filter((w) => w.from !== 'client' || !elsewhere.has(w.id));
  }
  const started = async () => {
    const { startTime } = await sonarr.getSystemStatus();
    return startTime && !Number.isNaN(Date.parse(startTime)) ? new Date(startTime) : null;
  };
  if (found.some((w) => w.unread)) {
    // Only Sonarr can look into that client. Its queue is the one answer there is, and a whole one after 10 minutes, when Sonarr can read all its clients.
    const since = last ? await started() : null;
    const whole = !last || (since !== null && now.getTime() - since.getTime() >= FIX_RIVAL_UNSEEN_MS && (await sonarrAvoidsAClient(sonarr)) === false);
    if (whole) found = found.filter((w) => !w.unread);
  }
  if (!last && found.some((w) => sonarrPassedOver(w, { now, up: [run.createdAt] }))) {
    const since = await started();
    found = found.filter((w) => !sonarrPassedOver(w, { now, up: [run.createdAt, ...(since ? [since] : [])] }));
  }
  const silent = read.filter((c) => c.jobs === null);
  return {
    found,
    silent: silent.filter((c) => c.on).map((c) => c.name),
    unread: [...silent.map((c) => `${c.name} (it did not answer)`), ...blind.map((c) => `${c.name} (this app cannot read it)`)],
  };
}
