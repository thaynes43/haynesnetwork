// DESIGN-055 D-16 (OpenProject #1646) — WHAT ELSE IS WAITING FOR THE EPISODE. Sonarr imports any finished download that it takes for an upgrade,
// and deletes the file that is there first. So a Fix asks before it begins, before it lets go of what keeps the old file, and before it says
// that the current file is still there.
//
// Three lists, because each has a gap: Sonarr's queue is empty for a while after a start and a grab, its history knows only what Sonarr sent
// for, and a download client knows no episodes. `waitingForEpisode` is pure; `readWhatWaits` reads for it.
import type { ArrReleaseHistoryRecord, SonarrQueueRecord } from '@hnet/arr';
import type { EpisodeFixAttemptRow, EpisodeFixRunRow } from '@hnet/db';
import type { ArrClientBundle } from './arr-clients';
import type { FixJob } from './episode-fix-engine';
import { queueRecordState } from './queue-state';
import { normalizeTokens, parseReleaseName } from './title-evidence';

/** How long a download that Sonarr has just taken may be in its history only. Its queue is read from the clients once a minute. */
export const FIX_RIVAL_UNSEEN_MS = 10 * 60_000;
/** The states of a download in Sonarr's queue (`trackedDownloadState`) after which nothing of it is imported. */
export const NEVER_IMPORTED: ReadonlySet<string> = new Set(['imported', 'failed', 'failedpending', 'ignored']);

export interface WaitingDownload {
  id: string | null;
  title: string;
  /** `client`: only a download client knows it. */
  from: 'queue' | 'history' | 'client';
  /** False: Sonarr matched it to no episode, or only its name says what it is. */
  placed: boolean;
  /** It is in the queue, and Sonarr does not take it by itself as things are. */
  stuck?: true;
  /** Of one that only a client knows: when it was done. */
  finishedAt?: Date;
}

const REGION = new Set(['us', 'uk', 'au', 'nz', 'ca', 'ie']);
/** A show's title as words, without the year or the country at its end: releases leave them out or add them. */
function showWords(words: readonly string[]): string {
  const left = [...words];
  while (left.length > 1 && (/^(19|20)\d\d$/.test(left.at(-1)!) || REGION.has(left.at(-1)!))) left.pop();
  return left.join(' ');
}
const SEASON = /^s(\d{1,3})$/;

/** Does a release's name say this show and one of these episodes, or a whole season of it? A name that says neither is no evidence. */
export function nameMayBeFor(name: string, show: readonly string[], episodes: ReadonlyArray<{ seasonNumber: number; episodeNumber: number }>): boolean {
  const titles = new Set(show.map((t) => showWords(normalizeTokens(t))).filter(Boolean));
  const parsed = parseReleaseName(name);
  if (parsed.season !== null) {
    return titles.has(showWords(parsed.seriesTokens)) && episodes.some((e) => e.seasonNumber === parsed.season && parsed.episodes.includes(e.episodeNumber));
  }
  const words = normalizeTokens(name);
  const at = words.findIndex((w) => SEASON.test(w));
  const numbers = at < 0 ? null : /^(\d{1,3})$/.exec(words[at + 1] ?? '');
  const [from, to] = at < 0 ? [0, -1] : [Number(SEASON.exec(words[at]!)![1]), Number(SEASON.exec(words[at + 1] ?? '')?.[1] ?? SEASON.exec(words[at]!)![1])];
  return at > 0 && !numbers && titles.has(showWords(words.slice(0, at))) && episodes.some((e) => e.seasonNumber >= from && e.seasonNumber <= to);
}

export interface WaitingInput {
  /** The show's title and its other names. */
  show: readonly string[];
  /** Every episode of the file. */
  episodes: ReadonlyArray<{ id: number; seasonNumber: number; episodeNumber: number }>;
  /** Of the show, or of more: only what may be for these episodes counts. `seriesId`: the show. */
  seriesId: number;
  queue: readonly SonarrQueueRecord[];
  history: readonly ArrReleaseHistoryRecord[];
  /** Of every client this app reads. */
  jobs: readonly FixJob[];
  /** Download ids that are not another download. */
  ours?: readonly string[];
  now: Date;
}

/** Everything that Sonarr may still put on the episode. What Sonarr itself says about a download comes before what its name says. */
export function waitingForEpisode(input: WaitingInput): WaitingDownload[] {
  const ids = new Set(input.episodes.map((e) => e.id));
  const seasons = new Set(input.episodes.map((e) => e.seasonNumber));
  const ours = new Set(input.ours ?? []);
  const by = (kind: string, id: string | null | undefined, here = false) => id != null && input.history.some((h) => h.downloadId === id && h.eventType.toLowerCase() === kind && (!here || (h.episodeId !== null && ids.has(h.episodeId))));
  const over = (id: string | null | undefined) => by('downloadfolderimported', id, true) || by('downloadfailed', id) || by('downloadignored', id);
  const found = new Map<string, WaitingDownload>();
  const add = (w: WaitingDownload) => void (found.has(w.id ?? w.title) || found.set(w.id ?? w.title, w));

  const listed = new Set(input.queue.flatMap((q) => (q.downloadId ? [q.downloadId] : [])));
  for (const q of input.queue) {
    if (q.downloadId && ours.has(q.downloadId)) continue;
    if (q.seriesId != null && q.seriesId !== input.seriesId) continue;
    if (q.episodeId != null ? !ids.has(q.episodeId) : q.seasonNumber != null && !seasons.has(q.seasonNumber)) continue;
    if (queueRecordState(q) === 'failed' || NEVER_IMPORTED.has((q.trackedDownloadState ?? '').toLowerCase()) || by('downloadfolderimported', q.downloadId, true)) continue;
    add({ id: q.downloadId ?? null, title: q.title ?? 'unnamed', from: 'queue', placed: q.episodeId != null, ...(queueRecordState(q) === 'stuck' ? { stuck: true as const } : {}) });
  }
  const jobs = input.jobs.filter((j) => !j.failed && !ours.has(j.id) && !listed.has(j.id) && !over(j.id));
  for (const h of input.history) {
    if (h.eventType.toLowerCase() !== 'grabbed' || h.downloadId === null || h.episodeId === null || !ids.has(h.episodeId)) continue;
    if (ours.has(h.downloadId) || listed.has(h.downloadId) || over(h.downloadId)) continue;
    const fresh = h.date !== null && input.now.getTime() - new Date(h.date).getTime() < FIX_RIVAL_UNSEEN_MS;
    if (fresh || jobs.some((j) => j.id === h.downloadId)) add({ id: h.downloadId, title: h.sourceTitle ?? 'unnamed', from: 'history', placed: true });
  }
  for (const j of jobs) {
    // Sent for by Sonarr, and for other episodes: that counts, whatever its name says.
    if (by('grabbed', j.id)) continue;
    if (nameMayBeFor(j.name, input.show, input.episodes)) add({ id: j.id, title: j.name, from: 'client', placed: false, finishedAt: j.finishedAt });
  }
  return [...found.values()];
}

/**
 * What waits for a run's episode, read now. The run's own downloads are not meant. It throws when Sonarr does not answer, and what `jobs` throws.
 *
 * `strict`: for the delete of a safe copy, the only other one there is. Otherwise a job that was done long ago does not count: Sonarr looks every
 * minute, and once it has had its time it would list that one if it wanted it. A Sonarr that was away until now has not had it.
 */
export async function readWhatWaits(o: {
  sonarr: ArrClientBundle['read']['sonarr'];
  jobs: () => Promise<FixJob[]>;
  run: Pick<EpisodeFixRunRow, 'seriesId' | 'episodeIds' | 'createdAt'>;
  attempts: ReadonlyArray<Pick<EpisodeFixAttemptRow, 'downloadId'>>;
  strict: boolean;
  now: Date;
}): Promise<WaitingDownload[]> {
  const { sonarr, run, now } = o;
  const [series, episodes, queue, history] = await Promise.all([sonarr.getSeriesById(run.seriesId), sonarr.listEpisodes(run.seriesId), sonarr.getQueue(run.seriesId), sonarr.getSeriesReleaseHistory(run.seriesId)]);
  const found = waitingForEpisode({
    show: [series.title, ...(series.alternateTitles ?? []).map((a) => a.title)],
    seriesId: run.seriesId,
    episodes: episodes.filter((e) => run.episodeIds.includes(e.id)),
    queue,
    history,
    jobs: await o.jobs(),
    ours: o.attempts.flatMap((a) => (a.downloadId ? [a.downloadId] : [])),
    now,
  });
  if (!found.some((w) => w.from === 'client')) return found;
  // Only its name says so, and another show can have that name. Sonarr may have given it to that one.
  const elsewhere = new Set((await sonarr.getQueueAll()).filter((q) => q.seriesId != null && q.seriesId !== run.seriesId).map((q) => q.downloadId));
  const long = (at: Date) => now.getTime() - at.getTime() >= FIX_RIVAL_UNSEEN_MS;
  const settled = (w: WaitingDownload) => !o.strict && w.finishedAt !== undefined && long(w.finishedAt) && long(run.createdAt);
  return found.filter((w) => w.from !== 'client' || (!elsewhere.has(w.id) && !settled(w)));
}
