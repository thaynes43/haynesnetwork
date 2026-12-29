// DESIGN-005 D-17 (OP1563): what a Force Search on a season or a whole show sends when copies of some of its episodes are
// already in the download queue. Read-only; search-flow.ts sends it.
import type { DbClient } from '@hnet/db';
import type { ArrClientBundle } from './arr-clients';
import type { LeftOutEpisode } from './fix-guards';
import { hasAired, listMediaChildren } from './media-children';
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
  /** The other missing episodes of a season with a copy, searched by id: a season search would cover the copies too. */
  episodeIds: number[];
  /** Whole show: the seasons with something missing and no copy, searched as seasons, so packs are still found. */
  seasons: number[];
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

  const wanted = unknown.has(null)
    ? []
    : children.filter(
        (c) => !c.hasFile && c.monitored && hasAired(c) && !copies.episodes.has(c.arrChildId) && !unknown.has(c.seasonNumber),
      );
  const withCopy = new Set(leftOut.map((e) => e.seasonNumber));
  const whole = seasonNumber === null ? item.title : `Season ${seasonNumber}`;
  return {
    leftOut,
    unplaced: [...unknown].map(([season, state]) => ({ label: season === null ? whole : `Season ${season}`, state })),
    episodeIds: wanted.filter((c) => withCopy.has(c.seasonNumber)).map((c) => c.arrChildId),
    seasons: [...new Set(wanted.flatMap((c) => (c.seasonNumber === null || withCopy.has(c.seasonNumber) ? [] : [c.seasonNumber])))],
  };
}
