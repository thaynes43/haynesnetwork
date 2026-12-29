// DESIGN-005 D-17 (OP1563): what a Force Search on a season or a whole show sends when copies of some of its episodes are
// already in the download queue, or when an open Fix Run holds some (DESIGN-055 D-16). search-flow.ts writes the audit
// event between the plan and the sending.
import type { DbClient } from '@hnet/db';
import { ArrHttpError } from '@hnet/arr';
import type { ArrClientBundle, ArrReaders } from './arr-clients';
import { getActivityFailure } from './activity/failures';
import { parseArrActivityRef } from './activity/arr-adapter';
import { readFixRunHolds, showsHeldByFixRuns, type HeldShow } from './episode-fix-holds';
import { FixRefusedError } from './errors';
import type { CopyState, LeftOutEpisode } from './fix-guards';
import { openSeasonFixEpisodes } from './fix-requests';
import { guardArrCall, hasAired, listMediaChildren, type MediaChildTarget } from './media-children';
import { copiesIn, readLeftOutCopies, withHeldByRun, type QueuedCopies } from './queued-copies';

export interface SearchLeftOutEpisode extends LeftOutEpisode {
  seasonNumber: number | null;
}

/** A season (or the show) not searched at all, because a queued download there names no episode. */
export interface UnplacedDownload {
  label: string;
  state: CopyState;
}

export interface RollupSearch {
  leftOut: SearchLeftOutEpisode[];
  unplaced: UnplacedDownload[];
  /** Searched by id: what is looked for in a season with a copy, where a season search would cover the copies too. */
  episodes: Array<{ episodeId: number; seasonNumber: number | null }>;
  /** Whole show: the seasons with no copy, searched as seasons, so packs are still found. */
  seasons: number[];
  /** The seasons with a copy that were looked at episode by episode: what is on disk there is not searched for. */
  missingOnly: number[];
  /** In those seasons an open season Fix is for some episodes, which are searched too, on disk or not. */
  fixing: boolean;
}

/** Null when nothing of the season or show is in the queue or being repaired: the ordinary season or show search is right then. */
export async function planRollupSearch(input: {
  db?: DbClient;
  arr: { read: ArrReaders };
  item: { id: string; arrItemId: number; title: string };
  /** Null for the whole show. */
  seasonNumber: number | null;
  /** The show's part of a queue the caller has read already, with the episodes being repaired (`withHeldByRun`). */
  copies?: QueuedCopies;
}): Promise<RollupSearch | null> {
  const { arr, item, seasonNumber } = input;
  const copies = input.copies ?? (await readLeftOutCopies({ db: input.db, arr, mediaItemId: item.id, seriesId: item.arrItemId }));
  if (copies.episodes.size === 0 && copies.unplaced.length === 0) return null;
  const covers = (season: number | null) => seasonNumber === null || season === seasonNumber;
  const children = (await listMediaChildren({ db: input.db, arr, mediaItemId: item.id })).filter((c) => covers(c.seasonNumber));
  const leftOut = children.flatMap((c): SearchLeftOutEpisode[] => {
    const state = copies.episodes.get(c.arrChildId);
    return state ? [{ episodeId: c.arrChildId, label: c.label, state, seasonNumber: c.seasonNumber }] : [];
  });
  /** By season; null is a download that names no season either, which may hold any episode. */
  const unknown = new Map<number | null, CopyState>();
  for (const u of copies.unplaced) {
    if (u.seasonNumber !== null && !covers(u.seasonNumber)) continue;
    if (unknown.get(u.seasonNumber) !== 'stopped') unknown.set(u.seasonNumber, u.state);
  }
  if (leftOut.length === 0 && unknown.size === 0) return null;

  const title = seasonNumber === null ? item.title : `Season ${seasonNumber}`;
  const found = {
    leftOut,
    unplaced: [...unknown].map(([season, state]) => ({ label: season === null ? title : `Season ${season}`, state })),
  };
  if (unknown.has(null)) return { ...found, episodes: [], seasons: [], missingOnly: [], fixing: false };

  const withCopy = new Set(leftOut.map((e) => e.seasonNumber));
  // A whole show is searched as Sonarr's own show search does it: every monitored season, or with none monitored each
  // missing episode by itself (SeriesSearchService, Sonarr 4.0.20.3012).
  const monitored =
    seasonNumber === null
      ? (await guardArrCall(`sonarr GET /series/${item.arrItemId}`, () => arr.read.sonarr.getSeasonMonitoring(item.arrItemId)))
          .filter((s) => s.monitored)
          .map((s) => s.seasonNumber)
          .sort((a, b) => a - b)
      : [seasonNumber];
  const beingFixed = await openSeasonFixEpisodes({ db: input.db, mediaItemId: item.id });
  const missing = (c: MediaChildTarget) =>
    !c.hasFile && c.monitored && hasAired(c) && (monitored.length === 0 || monitored.includes(c.seasonNumber!));
  const byId = children.filter(
    (c) =>
      !copies.episodes.has(c.arrChildId) &&
      !unknown.has(c.seasonNumber) &&
      (withCopy.has(c.seasonNumber) || monitored.length === 0) &&
      (missing(c) || beingFixed.has(c.arrChildId)),
  );
  const missingOnly = [...withCopy].flatMap((s) =>
    s !== null && !unknown.has(s) && (monitored.length === 0 || monitored.includes(s) || byId.some((c) => c.seasonNumber === s)) ? [s] : [],
  );
  return {
    ...found,
    missingOnly,
    episodes: byId.map((c) => ({ episodeId: c.arrChildId, seasonNumber: c.seasonNumber })),
    seasons: seasonNumber === null ? monitored.filter((s) => !withCopy.has(s) && !unknown.has(s)) : [],
    fixing: children.some((c) => beingFixed.has(c.arrChildId) && missingOnly.includes(c.seasonNumber!)),
  };
}

/**
 * Sends the plan's searches. One that Sonarr answers with an HTTP error does not stop the rest. A timeout or a dropped
 * connection does: each season after it could wait as long again, so those are not tried and count as failed too.
 * `error` is the first failure; `commandName` is null when nothing was sent.
 */
export async function sendRollupSearch(
  sonarr: ArrClientBundle['write']['sonarr'],
  seriesId: number,
  plan: RollupSearch,
): Promise<{ commandName: string | null; failedSeasons: number[]; error: Error | null }> {
  const byId = plan.episodes.map((e) => e.episodeId);
  const searches: Array<{ seasons: number[]; send: () => Promise<{ name: string }> }> = [
    ...(byId.length > 0
      ? [{ seasons: [...new Set(plan.episodes.flatMap((e) => e.seasonNumber ?? []))], send: () => sonarr.searchEpisodes(byId) }]
      : []),
    ...plan.seasons.map((season) => ({ seasons: [season], send: () => sonarr.searchSeason(seriesId, season) })),
  ];
  let commandName: string | null = null;
  let error: Error | null = null;
  const failedSeasons: number[] = [];
  for (const [i, { seasons, send }] of searches.entries()) {
    try {
      commandName = (await send()).name;
    } catch (err) {
      // The client throws fetch's own error, not an ArrError, when the connection is refused or dropped.
      error ??= err instanceof Error ? err : new Error(String(err));
      if (err instanceof ArrHttpError) {
        failedSeasons.push(...seasons);
        continue;
      }
      failedSeasons.push(...searches.slice(i).flatMap((s) => s.seasons));
      break;
    }
  }
  return { commandName, failedSeasons, error };
}

/** What an open Fix Run takes out of a search, in words; empty when it takes nothing out. */
export function beingRepairedText(leftOut: ReadonlyArray<{ label: string }>): string {
  const labels = leftOut.map((e) => e.label);
  if (labels.length === 0) return '';
  const list = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
  return `${list} ${labels.length === 1 ? 'is being repaired, so it was' : 'are being repaired, so they were'} not searched.`;
}

/** Force Search on one episode that an open Fix Run holds. */
export const episodeBeingRepaired = () => new FixRefusedError('being_repaired', 'This episode is being repaired right now, so it was not searched.');

interface ShowBesideFixRuns {
  leftOut: SearchLeftOutEpisode[];
  /** Null: nothing is left to search for. */
  send: (() => Promise<void>) | null;
}

/**
 * DESIGN-055 D-16: the search of a whole show for the callers that send nothing but that (the janitor, Activity, Add and
 * search), while an open Fix Run holds some of its episodes. Those are left out and the rest is searched; whatever else is in
 * the queue is not looked at, as without a run.
 */
export async function planShowBesideFixRuns(input: {
  db?: DbClient;
  arr: { read: ArrReaders; write: Pick<ArrClientBundle['write'], 'sonarr'> };
  seriesId: number;
  held: HeldShow;
}): Promise<ShowBesideFixRuns> {
  const { arr, seriesId, held } = input;
  const plan = await planRollupSearch({
    db: input.db,
    arr,
    item: { id: held.mediaItemId, arrItemId: seriesId, title: '' },
    seasonNumber: null,
    copies: withHeldByRun(copiesIn([]), held.episodeIds),
  });
  // None of them is in the show any more.
  if (plan === null) return { leftOut: [], send: async () => void (await arr.write.sonarr.searchSeries(seriesId)) };
  if (plan.episodes.length === 0 && plan.seasons.length === 0) return { leftOut: plan.leftOut, send: null };
  return {
    leftOut: plan.leftOut,
    send: async () => {
      const { error } = await sendRollupSearch(arr.write.sonarr, seriesId, plan);
      if (error) throw error;
    },
  };
}

/**
 * Force Search on a failed import in Activity while a Fix Run is open: null when the run holds nothing of it, and the
 * ordinary search is right. Refuses for a held episode, and for a show with nothing else to search for.
 */
export async function planActivitySearchBesideFixRuns(input: {
  db?: DbClient;
  arr: () => ArrClientBundle;
  failureId: string;
}): Promise<{ leftOut: string; send: () => Promise<void> } | null> {
  const shows = showsHeldByFixRuns(await readFixRunHolds({ db: input.db }));
  if (shows.size === 0) return null;
  const ref = parseArrActivityRef((await getActivityFailure({ db: input.db, failureId: input.failureId }))?.sourceRef ?? '');
  const held = ref?.arrKind === 'sonarr' ? shows.get(ref.parentId) : undefined;
  if (!ref || !held) return null;
  if (ref.targetId != null) {
    if (held.episodeIds.has(ref.targetId)) throw episodeBeingRepaired();
    return null;
  }
  const { leftOut, send } = await planShowBesideFixRuns({ db: input.db, arr: input.arr(), seriesId: ref.parentId, held });
  if (!send) throw new FixRefusedError('being_repaired', `${beingRepairedText(leftOut)} There is nothing else to search for.`);
  return { leftOut: beingRepairedText(leftOut), send };
}
