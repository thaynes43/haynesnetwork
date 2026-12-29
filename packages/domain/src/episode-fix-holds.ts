// ADR-130 / DESIGN-055 D-16 (OpenProject #1562) — A HELD DOWNLOAD BELONGS TO ITS FIX RUN.
//
// A Fix Run grabs its release for a Staging Episode (P), so Sonarr holds the finished download instead of importing it.
// Sonarr lists it under the episode being fixed (E), finished and waiting for import. To every other reader that looks
// like a stuck import, and the queue janitor's `importable` cell would import it onto E, unchecked. These reads let the
// janitor, Activity and the ledger tell a run's own download apart. Read-only; the writer is episode-fix-run.ts.
import { episodeFixAttempts, episodeFixRuns, type DbClient } from '@hnet/db';
import { and, arrayContained, arrayOverlaps, desc, eq, gt, inArray, isNull, ne, not, or } from 'drizzle-orm';
import { resolveDb } from './db-client';
import { normalizeReleaseName } from './fix-guards';

/** The reason the janitor records on a download it leaves to a Fix Run. */
export const FIX_RUN_HOLD_REASON = 'Belongs to a one-press Fix, which decides what happens to it.';
/** The reason it records on somebody else's download that names an episode a Fix Run holds, for as long as the run is open. */
export const FIX_RUN_WAIT_REASON = 'Names an episode that a one-press Fix is working on, so it waits until that Fix has ended.';
/** The reason it records on a failed or stuck download that waited for a run which then put a checked copy on that episode. */
export const FIX_RUN_DONE_REASON = 'A one-press Fix has put a checked copy on this episode since, so no other is searched for or imported.';
/** The reason it records on a download that would be imported over the file a run left on its spare episode for staff. */
export const FIX_RUN_KEPT_REASON = 'A one-press Fix left a file on this episode for staff to look at, so nothing is imported over it.';

/**
 * Is an open Fix Run at work on this target? A run covers every episode of its file, and its Fix Request names only one of
 * them, so another Fix or repair on the second half of a two-episode file, or on the season, has to ask here too: either
 * could delete or move the file while the run is replacing it. The same goes for the Staging Episodes and their season, where
 * the new copy and then the old file lie. No episode and no season means the whole show.
 *
 * `leavingOut`: the episodes the asker does not touch. A run whose every episode is among them is not in its way.
 */
export async function hasOpenFixRunOn(
  db: DbClient,
  target: { mediaItemId: string; episodeIds: readonly number[]; seasonNumber: number | null; exceptRunId?: string; leavingOut?: readonly number[] },
): Promise<boolean> {
  const at = [
    ...(target.episodeIds.length > 0 ? [arrayOverlaps(episodeFixRuns.episodeIds, [...target.episodeIds]), arrayOverlaps(episodeFixRuns.stagingEpisodeIds, [...target.episodeIds])] : []),
    ...(target.seasonNumber !== null ? [eq(episodeFixRuns.seasonNumber, target.seasonNumber), eq(episodeFixRuns.stagingSeasonNumber, target.seasonNumber)] : []),
  ];
  const out = [...(target.leavingOut ?? [])];
  const apart = out.length > 0 ? and(arrayContained(episodeFixRuns.episodeIds, out), arrayContained(episodeFixRuns.stagingEpisodeIds, out)) : undefined;
  const [open] = await db
    .select({ id: episodeFixRuns.id })
    .from(episodeFixRuns)
    .where(and(eq(episodeFixRuns.mediaItemId, target.mediaItemId), isNull(episodeFixRuns.finishedAt), target.exceptRunId ? ne(episodeFixRuns.id, target.exceptRunId) : undefined, apart ? not(apart) : undefined, or(...at)))
    .limit(1);
  return open !== undefined;
}

/**
 * The episodes that open Fix Runs hold, by title: every episode of each file being fixed, and the Staging Episodes. A
 * search or a Fix of a season or a show leaves them out, whether or not the run's download is in the queue. A title no run
 * is on is not in the answer.
 */
export async function episodesHeldByFixRuns(input: { db?: DbClient; mediaItemIds: readonly string[] }): Promise<ReadonlyMap<string, ReadonlySet<number>>> {
  const held = new Map<string, Set<number>>();
  if (input.mediaItemIds.length === 0) return held;
  const open = await resolveDb(input.db)
    .select({ mediaItemId: episodeFixRuns.mediaItemId, episodeIds: episodeFixRuns.episodeIds, stagingEpisodeIds: episodeFixRuns.stagingEpisodeIds })
    .from(episodeFixRuns)
    .where(and(inArray(episodeFixRuns.mediaItemId, [...input.mediaItemIds]), isNull(episodeFixRuns.finishedAt)));
  for (const run of open) held.set(run.mediaItemId, new Set([...(held.get(run.mediaItemId) ?? []), ...run.episodeIds, ...run.stagingEpisodeIds]));
  return held;
}

/** What one Fix Run holds, or held, for a reader that knows a show by its Sonarr id. */
export interface FixRunHold {
  mediaItemId: string;
  seriesId: number;
  /** Every episode of the file being fixed, and the Staging Episodes. */
  episodeIds: ReadonlySet<number>;
  /** The episodes that got its checked copy. Empty unless it ended as `completed`. */
  replaced: ReadonlySet<number>;
  /** The Staging Episodes alone. */
  staging: ReadonlySet<number>;
  /** Those that may still hold a file staff were told is kept. Empty unless it ended as `needs_staff`. */
  kept: ReadonlySet<number>;
  /** The downloads it sent for itself. */
  downloadIds: ReadonlySet<string>;
  openedAt: Date;
  /** Null: the run is open. */
  endedAt: Date | null;
}

/** The open runs, and those that ended after `endedSince`. */
export async function readFixRunHolds(input: { db?: DbClient; endedSince?: Date } = {}): Promise<FixRunHold[]> {
  const db = resolveDb(input.db);
  const rows = await db
    .select({
      id: episodeFixRuns.id,
      state: episodeFixRuns.state,
      mediaItemId: episodeFixRuns.mediaItemId,
      seriesId: episodeFixRuns.seriesId,
      episodeIds: episodeFixRuns.episodeIds,
      stagingEpisodeIds: episodeFixRuns.stagingEpisodeIds,
      openedAt: episodeFixRuns.createdAt,
      endedAt: episodeFixRuns.finishedAt,
    })
    .from(episodeFixRuns)
    .where(or(isNull(episodeFixRuns.finishedAt), input.endedSince ? gt(episodeFixRuns.finishedAt, input.endedSince) : undefined));
  if (rows.length === 0) return [];
  const sent = await db
    .select({ runId: episodeFixAttempts.runId, downloadId: episodeFixAttempts.downloadId })
    .from(episodeFixAttempts)
    .where(inArray(episodeFixAttempts.runId, rows.map((r) => r.id)));
  return rows.map(({ id, state, episodeIds, stagingEpisodeIds, ...run }) => ({
    ...run,
    episodeIds: new Set([...episodeIds, ...stagingEpisodeIds]),
    replaced: new Set(state === 'completed' ? episodeIds : []),
    staging: new Set(stagingEpisodeIds),
    kept: new Set(state === 'needs_staff' ? stagingEpisodeIds : []),
    downloadIds: new Set(sent.flatMap((a) => (a.runId === id && a.downloadId !== null ? [a.downloadId] : []))),
  }));
}

/**
 * Did a run end after `at` that had this episode among its `which`? What failed or was sent for before that end is from before
 * the file that lies there now. `at` null: nobody knows when, so it counts as before.
 */
export function endedOnSince(
  holds: readonly FixRunHold[],
  which: 'replaced' | 'staging' | 'kept',
  of: { seriesId: number | null | undefined; episodeId: number | null | undefined; at: Date | null },
): boolean {
  return holds.some((h) => h.endedAt !== null && h.seriesId === of.seriesId && of.episodeId != null && h[which].has(of.episodeId) && (of.at === null || of.at <= h.endedAt));
}

/** A show that open Fix Runs are at work on, and the episodes they hold there. */
export interface HeldShow {
  mediaItemId: string;
  episodeIds: ReadonlySet<number>;
}

/** Those of the open runs, by Sonarr's series id. */
export function showsHeldByFixRuns(holds: readonly FixRunHold[]): ReadonlyMap<number, HeldShow> {
  const shows = new Map<number, HeldShow>();
  for (const { mediaItemId, seriesId, episodeIds, endedAt } of holds) {
    if (endedAt === null) shows.set(seriesId, { mediaItemId, episodeIds: new Set([...(shows.get(seriesId)?.episodeIds ?? []), ...episodeIds]) });
  }
  return shows;
}

/** One release a Fix Run sent for. */
export interface FixRunDownload {
  runId: string;
  /** The run has not ended. */
  open: boolean;
  /** The run is at this release now. */
  current: boolean;
  seriesId: number;
  /** The episodes being fixed. */
  episodeIds: number[];
  /** The Staging Episodes the grab names. */
  stagingEpisodeIds: number[];
  /** Null between the grab and its read-back. */
  downloadId: string | null;
  releaseTitle: string;
}

/**
 * The downloads of every open run, plus those of ended runs among `downloadIds`. A history reader passes the ids it is
 * looking at: it runs minutes or hours after the fact, when the run that owned the download may be over.
 */
export async function readFixRunDownloads(input: {
  db?: DbClient;
  downloadIds?: ReadonlyArray<string | null | undefined>;
}): Promise<FixRunDownload[]> {
  const ids = [...new Set((input.downloadIds ?? []).filter((id): id is string => !!id))];
  const rows = await resolveDb(input.db)
    .select({
      runId: episodeFixRuns.id,
      finishedAt: episodeFixRuns.finishedAt,
      outcome: episodeFixAttempts.outcome,
      seriesId: episodeFixRuns.seriesId,
      episodeIds: episodeFixRuns.episodeIds,
      stagingEpisodeIds: episodeFixRuns.stagingEpisodeIds,
      downloadId: episodeFixAttempts.downloadId,
      releaseTitle: episodeFixAttempts.releaseTitle,
    })
    .from(episodeFixAttempts)
    .innerJoin(episodeFixRuns, eq(episodeFixRuns.id, episodeFixAttempts.runId))
    .where(or(isNull(episodeFixRuns.finishedAt), ids.length > 0 ? inArray(episodeFixAttempts.downloadId, ids) : undefined))
    .orderBy(desc(episodeFixAttempts.createdAt));
  return rows.map(({ finishedAt, outcome, ...row }) => ({ ...row, open: finishedAt === null, current: finishedAt === null && outcome === null }));
}

/**
 * Is this Sonarr queue record a download an open run holds? By download id. A grab whose id is not read back yet (the
 * worker stopped right after it) has none, so until then the series and the release name decide, and only for the release
 * the run is at: one that failed without a download id would hide every later download of that name.
 */
export function isHeldByFixRun(
  downloads: readonly FixRunDownload[],
  record: { downloadId?: string | null; seriesId?: number | null; title?: string | null },
): boolean {
  return downloads.some(
    (d) =>
      d.open &&
      d.seriesId === record.seriesId &&
      (d.downloadId !== null
        ? d.downloadId === record.downloadId
        : d.current && !!record.title && normalizeReleaseName(d.releaseTitle) === normalizeReleaseName(record.title)),
  );
}

/** Did a run, open or ended, send for this failed download? Its next release is the run's to choose. */
export function isFixRunFailure(
  downloads: readonly FixRunDownload[],
  failure: { downloadId?: string | null; seriesId?: number | null },
): boolean {
  return downloads.some(
    (d) => d.downloadId !== null && d.downloadId === failure.downloadId && d.seriesId === failure.seriesId,
  );
}

/** Is this Sonarr history record a run's own download arriving on its Staging Episode? */
export function isFixRunStaging(
  downloads: readonly FixRunDownload[],
  record: { downloadId?: string | null; episodeId?: number | null },
): boolean {
  return downloads.some(
    (d) =>
      d.downloadId !== null &&
      d.downloadId === record.downloadId &&
      record.episodeId != null &&
      d.stagingEpisodeIds.includes(record.episodeId),
  );
}
