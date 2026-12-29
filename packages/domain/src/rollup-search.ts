// DESIGN-005 D-17 (OP1563): what a Force Search on a season or a whole show sends when copies of some of its episodes are
// already in the download queue. search-flow.ts writes the audit event between the plan and the sending.
import type { DbClient } from '@hnet/db';
import { ArrError } from '@hnet/arr';
import type { ArrClientBundle } from './arr-clients';
import type { LeftOutEpisode } from './fix-guards';
import { openSeasonFixEpisodes } from './fix-requests';
import { guardArrCall, hasAired, listMediaChildren, type MediaChildTarget } from './media-children';
import { readQueuedCopies } from './queued-copies';

export interface SearchLeftOutEpisode extends LeftOutEpisode {
  seasonNumber: number | null;
}

/** A season (or the show) not searched at all, because a queued download there names no episode. */
export interface UnplacedDownload {
  label: string;
  state: LeftOutEpisode['state'];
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

/** What was really sent. A season is in `failedSeasons` when its command failed, by id or as a season. */
export interface RollupSent {
  episodeIds: number[];
  seasons: number[];
  failedSeasons: number[];
}

/** Null when nothing of the season or show is in the queue: the ordinary season or show search is right then. */
export async function planRollupSearch(input: {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  item: { id: string; arrItemId: number; title: string };
  /** Null for the whole show. */
  seasonNumber: number | null;
}): Promise<RollupSearch | null> {
  const { arr, item, seasonNumber } = input;
  const copies = await readQueuedCopies(arr, item.arrItemId);
  if (copies.episodes.size === 0 && copies.unplaced.length === 0) return null;
  const covers = (season: number | null) => seasonNumber === null || season === seasonNumber;
  const children = (await listMediaChildren({ db: input.db, arr, mediaItemId: item.id })).filter((c) => covers(c.seasonNumber));
  const leftOut = children.flatMap((c): SearchLeftOutEpisode[] => {
    const state = copies.episodes.get(c.arrChildId);
    return state ? [{ episodeId: c.arrChildId, label: c.label, state, seasonNumber: c.seasonNumber }] : [];
  });
  /** By season; null is a download that names no season either, which may hold any episode. */
  const unknown = new Map<number | null, LeftOutEpisode['state']>();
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

/** Sends every search of the plan, past one that fails. `error` is the first failure. */
export async function sendRollupSearch(
  sonarr: ArrClientBundle['write']['sonarr'],
  seriesId: number,
  plan: RollupSearch,
): Promise<{ sent: RollupSent; commandName: string | null; error: ArrError | null }> {
  const sent: RollupSent = { episodeIds: [], seasons: [], failedSeasons: [] };
  let commandName: string | null = null;
  let error: ArrError | null = null;
  const send = async (seasons: number[], run: () => Promise<{ name: string }>): Promise<boolean> => {
    try {
      commandName = (await run()).name;
      return true;
    } catch (err) {
      if (!(err instanceof ArrError)) throw err;
      error ??= err;
      sent.failedSeasons.push(...seasons);
      return false;
    }
  };
  const ids = plan.episodes.map((e) => e.episodeId);
  const seasonsById = [...new Set(plan.episodes.flatMap((e) => e.seasonNumber ?? []))];
  if (ids.length > 0 && (await send(seasonsById, () => sonarr.searchEpisodes(ids)))) sent.episodeIds = ids;
  for (const season of plan.seasons) {
    if (await send([season], () => sonarr.searchSeason(seriesId, season))) sent.seasons.push(season);
  }
  return { sent, commandName, error };
}
