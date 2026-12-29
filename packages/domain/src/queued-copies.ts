// DESIGN-005 D-15 (OP1563) — the copies of a series' episodes that are already in the download queue, as a season Fix and
// the overlap check read them, and what follows for a download the Fix would mark failed.
import type { ArrDownloadClientConfig, SonarrQueueRecord } from '@hnet/arr';
import type { DbClient } from '@hnet/db';
import type { ArrClientBundle } from './arr-clients';
import { episodesHeldByFixRuns } from './episode-fix-holds';
import { FixRefusedError } from './errors';
import { arrSearchesAfterMarkFailed, type CopyState, type LeftOutEpisode } from './fix-guards';
import { guardArrCall, hasAired, type MediaChildTarget } from './media-children';
import { queueRecordState } from './queue-state';

type LeftOutState = LeftOutEpisode['state'];

export interface QueuedCopies {
  /**
   * Each episode with a copy on its way or stopped, and with `withHeldByRun` each that is being repaired. A failed or stuck
   * download is not a copy.
   */
  episodes: ReadonlyMap<number, LeftOutState>;
  /** The downloads those copies are, by download id, with the episodes each holds. */
  downloads: ReadonlyMap<string, readonly number[]>;
  /** Copies whose record names no episode: any episode of the season (or, with no season, of the show) may be in it. */
  unplaced: ReadonlyArray<{ seasonNumber: number | null; state: CopyState }>;
  /** Every download id in the queue, whatever its state. */
  listed: ReadonlySet<string>;
  /**
   * What each download that has not failed still holds, by download id and episode (null: a record names no episode).
   * `stuck` is finished but not added; any other record of the episode in that download makes it a `copy`.
   */
  holds: ReadonlyMap<string, ReadonlyMap<number | null, 'copy' | 'stuck'>>;
}

/** Reads the whole queue of the series, after `known` when a Fix reads it again: a copy seen once stays left out. */
export async function readQueuedCopies(
  arr: Pick<ArrClientBundle, 'read'>,
  seriesId: number,
  known?: QueuedCopies,
): Promise<QueuedCopies> {
  return copiesIn(await guardArrCall(`sonarr GET /queue?seriesIds=${seriesId}`, () => arr.read.sonarr.getQueue(seriesId)), known);
}

/** The copies in the queue records of one series. */
export function copiesIn(queue: readonly SonarrQueueRecord[], known?: QueuedCopies): QueuedCopies {
  const listed = new Set(known?.listed);
  const episodes = new Map(known?.episodes);
  const downloads = new Map(known?.downloads);
  const holds = new Map(known?.holds);
  const unplaced: Array<QueuedCopies['unplaced'][number]> = [];
  for (const record of queue) {
    if (record.downloadId) listed.add(record.downloadId);
    const state = queueRecordState(record);
    if (record.downloadId && state !== 'failed') {
      const held = new Map(holds.get(record.downloadId));
      const id = record.episodeId ?? null;
      if (state !== 'stuck' || !held.has(id)) held.set(id, state === 'stuck' ? 'stuck' : 'copy');
      holds.set(record.downloadId, held);
    }
    if (state !== 'on_its_way' && state !== 'stopped') continue;
    if (record.episodeId == null) {
      unplaced.push({ seasonNumber: record.seasonNumber ?? null, state });
      continue;
    }
    const known = episodes.get(record.episodeId);
    if (!known || (state === 'on_its_way' && known === 'stopped')) episodes.set(record.episodeId, state);
    if (record.downloadId) {
      downloads.set(record.downloadId, [...new Set([...(downloads.get(record.downloadId) ?? []), record.episodeId])]);
    }
  }
  return { episodes, downloads, unplaced, listed, holds };
}

/**
 * DESIGN-055 D-16: the same with the episodes an open Fix Run holds, which are left out like those with a copy. They are
 * being repaired whatever the queue says of them: the run's own download is listed there as a copy of the episode.
 */
export function withHeldByRun(copies: QueuedCopies, held: ReadonlySet<number> | undefined): QueuedCopies {
  if (!held || held.size === 0) return copies;
  return { ...copies, episodes: new Map([...copies.episodes, ...[...held].map((id) => [id, 'being_repaired'] as const)]) };
}

/** What a season Fix or a search of a season or show leaves out: the queue is read first, so a run that grabbed just now is seen. */
export async function readLeftOutCopies(
  input: { db?: DbClient; arr: Pick<ArrClientBundle, 'read'>; mediaItemId: string; seriesId: number },
  known?: QueuedCopies,
): Promise<QueuedCopies> {
  const copies = await readQueuedCopies(input.arr, input.seriesId, known);
  return withHeldByRun(copies, (await episodesHeldByFixRuns({ db: input.db, mediaItemIds: [input.mediaItemId] })).get(input.mediaItemId));
}

/** A missing episode with a stuck copy in a download a Fix marks. `search`: monitored and aired, so it is searched for too. */
export interface PackStuck {
  episodeId: number;
  label: string;
  seasonNumber: number | null;
  search: boolean;
}

/**
 * D-15 (OP1572) — what a download still holds in the queue besides the episodes a Fix is for. `coming`: the download is
 * neither marked nor removed for these, because the copy is moving or stopped (null: its record names no episode).
 * `stuck`: missing episodes whose copy here is finished but not added; the download is marked, and they are searched for
 * too. An episode that has a file, or another copy in the queue, loses nothing and is in neither, and a stuck record that
 * names no episode of the show stops nothing. One that is being repaired does count, and the caller refuses for it.
 */
export function restOfDownload(
  copies: QueuedCopies,
  downloadId: string | null | undefined,
  own: readonly number[],
  children: readonly MediaChildTarget[],
): { coming: Array<number | null>; stuck: PackStuck[] } {
  const coming: Array<number | null> = [];
  const stuck: PackStuck[] = [];
  for (const [id, state] of (downloadId ? copies.holds.get(downloadId) : undefined) ?? []) {
    if (id !== null && own.includes(id)) continue;
    const child = children.find((c) => c.arrChildId === id);
    if (state === 'copy') coming.push(id);
    else if (child && !child.hasFile && (copies.episodes.get(child.arrChildId) ?? 'being_repaired') === 'being_repaired') {
      stuck.push({ episodeId: child.arrChildId, label: child.label, seasonNumber: child.seasonNumber, search: child.monitored && hasAired(child) });
    }
  }
  return { coming, stuck };
}

/** Those episodes as an answer or a record names them. */
export function queuedLabels(
  others: ReadonlyArray<number | null>,
  children: ReadonlyArray<{ arrChildId: number; label: string }>,
): string[] {
  return [...new Set(others.map((id) => children.find((c) => c.arrChildId === id)?.label ?? 'another episode'))];
}

/** The *arr records a grab in its history before its queue shows it: a grab this new is a copy on its way. */
const JUST_GRABBED_MS = 2 * 60_000;

/** The copies with those grabbed a moment ago, which the queue may not show yet. A download it does show is judged there. */
export function withJustGrabbed(
  copies: QueuedCopies,
  grabs: ReadonlyArray<{ episodeId: number | null; downloadId?: string | null; date: string | null }>,
): QueuedCopies {
  const episodes = new Map(copies.episodes);
  const downloads = new Map(copies.downloads);
  for (const { episodeId, downloadId, date } of grabs) {
    if (episodeId === null || date === null || !(Date.now() - Date.parse(date) < JUST_GRABBED_MS)) continue;
    if (downloadId && copies.listed.has(downloadId)) continue;
    if (!episodes.has(episodeId)) episodes.set(episodeId, 'on_its_way');
    if (downloadId) downloads.set(downloadId, [...new Set([...(downloads.get(downloadId) ?? []), episodeId])]);
  }
  return { ...copies, episodes, downloads };
}

/** The episodes a Fix leaves out: those with a copy or being repaired, and any that shares a file with one, which would lose it too. */
export function leftOutStates(
  copies: QueuedCopies,
  children: ReadonlyArray<{ arrChildId: number; episodeFileId: number | null }>,
): ReadonlyMap<number, LeftOutState> {
  const all = new Map(copies.episodes);
  for (const c of children) {
    const state = copies.episodes.get(c.arrChildId);
    if (!state || !c.episodeFileId) continue;
    for (const o of children) if (o.episodeFileId === c.episodeFileId && !all.has(o.arrChildId)) all.set(o.arrChildId, state);
  }
  return all;
}

/**
 * Whether the season may be in a copy whose record names no episode. It cannot be told which episodes to leave out then,
 * so a season Fix changes nothing.
 */
export function refuseUnplacedCopy(copies: QueuedCopies, seasonNumber: number): void {
  const states = copies.unplaced.filter((u) => u.seasonNumber === null || u.seasonNumber === seasonNumber).map((u) => u.state);
  const unknown = 'the media manager does not say which episodes it holds, so nothing was changed.';
  if (states.includes('stopped')) {
    throw new FixRefusedError('download_stopped', `A download for this show has stopped, and ${unknown} Staff can get it going again.`);
  }
  if (states.length > 0) {
    throw new FixRefusedError('on_its_way', `A download for this show is on its way, and ${unknown} Use Fix again once it is in.`);
  }
}

/** A download a season Fix would mark failed. `grabbedEpisodeIds`: every episode it was grabbed for. */
export interface MarkCandidate {
  downloadId: string | null;
  releaseSource: string | null;
  grabbedEpisodeIds: readonly number[];
}

/** Whether `episodesHeldBy` needs the download-client settings: the old download was also grabbed for a left-out episode. */
export function needsRedownloadSetting(d: MarkCandidate, leftOut: ReadonlyMap<number, LeftOutState>): boolean {
  return d.grabbedEpisodeIds.some((id) => leftOut.has(id));
}

/**
 * The left-out episodes that keep a download from being marked; empty when it may be. Marking costs a copy in two cases
 * only: the download is that copy, or the *arr's own Redownload Failed would search for every episode it was grabbed for
 * (D-25). Without the settings the second counts as so.
 */
export function episodesHeldBy(
  d: MarkCandidate,
  copies: QueuedCopies,
  leftOut: ReadonlyMap<number, LeftOutState>,
  config: ArrDownloadClientConfig | null,
): number[] {
  const own = d.downloadId ? (copies.downloads.get(d.downloadId) ?? []) : [];
  const searched = !config || arrSearchesAfterMarkFailed(config, { data: { releaseSource: d.releaseSource } });
  return [...new Set([...own, ...(searched ? d.grabbedEpisodeIds.filter((id) => leftOut.has(id)) : [])])];
}

/** A season Fix in which every episode has a copy coming or is being repaired: the episode Fix's own answer, for all of them. */
export function seasonCopiesRefusal(leftOut: readonly LeftOutEpisode[]): FixRefusedError {
  const repaired = leftOut.filter((e) => e.state === 'being_repaired').length;
  if (repaired > 0 && repaired === leftOut.length) {
    return new FixRefusedError(
      'being_repaired',
      `${repaired === 1 ? 'This episode is' : 'These episodes are'} being repaired right now, so nothing was changed. If ${repaired === 1 ? 'it' : 'one'} is still wrong after that, use Fix again.`,
    );
  }
  const start = repaired > 0 ? 'Some of these episodes are being repaired. New copies of the others' : 'New copies of these episodes';
  return leftOut.some((e) => e.state === 'stopped')
    ? new FixRefusedError(
        'download_stopped',
        `${start} were found, but a download has stopped, so nothing was changed. Staff can get it going again.`,
      )
    : new FixRefusedError(
        'on_its_way',
        `${start} are already on their way, so nothing was changed. If an episode is still wrong once its new copy is in, use Fix again.`,
      );
}

/**
 * A season Fix with nothing left to mark because of the packs held for a copy or a repair: it names the episodes that have
 * one. Of several reasons it gives the one that staff can end, then the repair.
 */
export function heldPacksRefusal(held: ReadonlyArray<{ label: string; state: LeftOutState }>): FixRefusedError {
  const of = (state: LeftOutState) => held.filter((e) => e.state === state);
  const named = [of('stopped'), of('being_repaired'), held].find((e) => e.length > 0) ?? held;
  const labels = named.map((e) => e.label);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}` : labels[0];
  const one = named.length === 1;
  const start = `Nothing in this season can be fixed safely right now. It came in the same pack as ${list},`;
  switch (named[0]?.state) {
    case 'stopped':
      return new FixRefusedError(
        'download_stopped',
        `${start} whose new ${one ? 'copy was found but has' : 'copies were found but have'} stopped downloading. Staff can get ${one ? 'it' : 'them'} going again.`,
      );
    case 'being_repaired':
      return new FixRefusedError('being_repaired', `${start} which ${one ? 'is' : 'are'} being repaired. Use Fix again once that is done.`);
    default:
      return new FixRefusedError(
        'on_its_way',
        `${start} which already ${one ? 'has a new copy' : 'have new copies'} on ${one ? 'its' : 'their'} way. Use Fix again once ${one ? 'that copy is' : 'those copies are'} in.`,
      );
  }
}
