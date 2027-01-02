// ADR-130 C-10 / DESIGN-055 D-16 decision 16 (OpenProject #1646) — THE STAGING SHOW: one real series in Sonarr that nobody here has or wants,
// in a folder of its own beside the library. A Fix of a show without a free episode keeps the old file on it and checks the new copy there.
//
// This file says which show that is (the audited setting `fix_staging_show`, off by default), whether it is as staff set it up and empty, and
// who uses it. The engine's steps are in episode-fix-engine.ts. Read-only towards Sonarr.
//
// NOT IN THE LIBRARY: the show is named here by its TVDB id before it is added to Sonarr, and `leaveOutStagingShow` then keeps it out of every
// list this app reads of the whole of Sonarr (`SonarrClient.ofLibrary`). So it gets no library item, and with that no page, no Feed or Ledger
// entry, no Trash candidate, no Title Check and no place in a picker. Whether the switch is on does not matter for that.
import { ArrHttpError, type ArrFolder, type SonarrEpisode, type SonarrEpisodeFileRelease } from '@hnet/arr';
import type { LeftOutSeries, SonarrClient } from '@hnet/arr/read';
import { episodeFixRuns, fixRequests, mediaItems, type DbClient, type EpisodeFixRunRow } from '@hnet/db';
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { getAppSetting, setAppSetting, type FixStagingShowSetting } from './app-settings';
import { inTransaction, resolveDb } from './db-client';
import { InvalidFixTransitionError } from './errors';
import { chooseStagingEpisodes } from './episode-fix-plan';

const id = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);

/** The setting. Whatever a stored value lacks reads as not named, and a show that is not named in full is never on. */
export async function getFixStagingShow(db?: DbClient): Promise<FixStagingShowSetting> {
  const stored = (await getAppSetting(db, 'fix_staging_show')) as Partial<FixStagingShowSetting> | null;
  const [seriesId, tvdbId] = [id(stored?.seriesId), id(stored?.tvdbId)];
  return { enabled: stored?.enabled === true && seriesId !== null && tvdbId !== null, seriesId, tvdbId };
}

/** What a client of the whole of Sonarr leaves out. Asked before each such read, so a show that is named counts at once. */
export const leaveOutStagingShow = (db?: DbClient) => async (): Promise<LeftOutSeries | null> => {
  const { seriesId, tvdbId } = await getFixStagingShow(db);
  return seriesId === null && tvdbId === null ? null : { seriesId, tvdbId };
};

/** Taken by whoever names the show and by the run that is about to use it, so that neither acts on what the other changes. */
export const lockStagingShow = (tx: DbClient) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('fix_staging_show'), 0)`);

/** The run that uses the Staging Show, or that left something on it. The database allows one (`episode_fix_runs_staging_show_uq`). */
export interface StagingShowUser {
  run: EpisodeFixRunRow;
  episode: string;
}
export async function readStagingShowUser(db?: DbClient): Promise<StagingShowUser | null> {
  const [row] = await resolveDb(db)
    .select({ run: episodeFixRuns, label: fixRequests.targetLabel })
    .from(episodeFixRuns)
    .innerJoin(fixRequests, eq(fixRequests.id, episodeFixRuns.fixRequestId))
    .where(and(isNotNull(episodeFixRuns.stagingSeriesId), isNull(episodeFixRuns.stagingClearedAt)));
  return row ? { run: row.run, episode: row.label ?? `episode ${row.run.leadEpisodeId}` } : null;
}

export interface SetFixStagingShowInput {
  db?: DbClient;
  /** What to change. `null` takes a name away. */
  set: Partial<FixStagingShowSetting>;
  actorId: string | null;
}
/**
 * Audited write of the setting. Another show cannot be named while a run uses the one that is, or has left something on it: its files would
 * be out of this app's sight. Off is always possible. Whether the show is fit for it is the caller's to ask (`readStagingShow`) before `enabled`.
 */
export async function setFixStagingShow(input: SetFixStagingShowInput): Promise<{ before: FixStagingShowSetting; after: FixStagingShowSetting }> {
  return inTransaction(input.db, async (tx) => {
    await lockStagingShow(tx);
    const before = await getFixStagingShow(tx);
    const after = { ...before, ...input.set };
    const named = after.seriesId !== before.seriesId || after.tvdbId !== before.tvdbId;
    if (named) {
      const user = await readStagingShowUser(tx);
      if (user) throw new InvalidFixTransitionError(`Another staging show cannot be named now: Fix run ${user.run.id} ${user.run.finishedAt === null ? 'uses this one' : 'has left something on this one'}.`);
      const [item] = await tx
        .select({ title: mediaItems.title })
        .from(mediaItems)
        .where(and(eq(mediaItems.arrKind, 'sonarr'), isNull(mediaItems.deletedFromArrAt), or(after.tvdbId === null ? undefined : eq(mediaItems.tvdbId, after.tvdbId), after.seriesId === null ? undefined : eq(mediaItems.arrItemId, after.seriesId))))
        .limit(1);
      if (item && (after.tvdbId !== null || after.seriesId !== null)) throw new InvalidFixTransitionError(`"${item.title}" is a show of this library. The staging show must be one that nobody has, and it has to be named here by its TVDB id before it is added to Sonarr.`);
    }
    if (after.enabled && (after.seriesId === null || after.tvdbId === null)) throw new InvalidFixTransitionError('The staging show cannot be switched on before both its Sonarr id and its TVDB id are named.');
    await setAppSetting({ db: tx, key: 'fix_staging_show', value: after, actorId: input.actorId });
    return { before, after };
  });
}

/** The episodes of the Staging Show for one file: `staging` takes the new copy (S1) and `safe` the old one (S2). */
export interface StagingShowPlaces {
  seasonNumber: number;
  staging: SonarrEpisode[];
  safe: SonarrEpisode[];
}
export interface StagingShow {
  seriesId: number;
  title: string;
  path: string;
  /** What is not as it has to be, each in a sentence. Empty: a run may start. */
  problems: string[];
  /** What is there: the records of Sonarr, and the files in its folder. */
  files: SonarrEpisodeFileRelease[];
  onDisk: Array<{ path: string; size: number | null }>;
  episodes: SonarrEpisode[];
}

export type StagingShowReader = Pick<SonarrClient, 'getSeriesById' | 'listEpisodes' | 'listEpisodeFileReleases' | 'listRootFolders' | 'listFolder' | 'getQueue'>;
const plain = (p: string) => p.replace(/[/\\]+$/, '');
const parent = (p: string) => plain(p).slice(0, plain(p).lastIndexOf('/'));

/** Can this folder be read? One whose share is away answers like an empty one, so an empty folder counts only when the one above it lists something. */
export async function folderAnswers(sonarr: { listFolder(path: string): Promise<ArrFolder> }, path: string): Promise<boolean> {
  for (const at of [plain(path), parent(path) || '/']) {
    const { directories, files } = await sonarr.listFolder(at);
    if (directories.length + files.length > 0) return true;
  }
  return false;
}
/** Every file under a folder, three levels deep. A folder that is not there answers like an empty one. */
export async function filesUnder(sonarr: { listFolder(path: string): Promise<ArrFolder> }, path: string): Promise<Array<{ path: string; size: number | null }>> {
  const found: Array<{ path: string; size: number | null }> = [];
  let folders = [path];
  for (let depth = 0; depth < 3 && folders.length > 0; depth += 1) {
    const next: string[] = [];
    for (const at of folders) {
      const { directories, files } = await sonarr.listFolder(at);
      found.push(...files.map((f) => ({ path: f.path, size: f.size ?? null })));
      next.push(...directories);
    }
    folders = next;
  }
  return found;
}

/** S1 and S2 for a file of `count` episodes: twice as many episodes of one season, with numbers that follow each other. */
export function placesOnStagingShow(episodes: readonly SonarrEpisode[], count: number): StagingShowPlaces | null {
  const inOrder = episodes.filter((e) => e.seasonNumber > 0).sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
  const ids = chooseStagingEpisodes(inOrder.map((e) => ({ episodeId: e.id, seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber })), 2 * count);
  if (!ids) return null;
  const all = ids.map((x) => inOrder.find((e) => e.id === x)!);
  return { seasonNumber: all[0]!.seasonNumber, staging: all.slice(0, count), safe: all.slice(count) };
}

/** The Staging Show has four episodes in a row at the least: a file of two episodes needs two for each of its copies. */
export const STAGING_SHOW_EPISODES = 2;

/**
 * Is the show as staff set it up, and empty? Read before every run that wants it. Somebody may have asked for it in Seerr, added it to a list,
 * moved it or put a file there, and TheTVDB can take it or its episodes away. It throws when Sonarr does not answer.
 */
export async function readStagingShow(sonarr: StagingShowReader, named: Pick<FixStagingShowSetting, 'seriesId' | 'tvdbId'>): Promise<StagingShow> {
  const seriesId = named.seriesId ?? 0;
  const gone = (why: string): StagingShow => ({ seriesId, title: 'the staging show', path: '', problems: [why], files: [], onDisk: [], episodes: [] });
  if (named.seriesId === null) return gone('Its Sonarr id is not named yet.');
  let show;
  try {
    show = await sonarr.getSeriesById(seriesId);
  } catch (err) {
    if (err instanceof ArrHttpError && err.status === 404) return gone(`Sonarr has no show with the id ${seriesId}.`);
    throw err;
  }
  const [episodes, files, roots, onDisk, queue] = await Promise.all([sonarr.listEpisodes(seriesId), sonarr.listEpisodeFileReleases(seriesId), sonarr.listRootFolders(), filesUnder(sonarr, show.path), sonarr.getQueue(seriesId)]);
  const path = plain(show.path);
  const problems: string[] = [];
  const need = (ok: boolean, why: string) => void (ok || problems.push(why));
  need(show.tvdbId === named.tvdbId, `Sonarr's show ${seriesId} is "${show.title}" with the TVDB id ${show.tvdbId}, and ${named.tvdbId} was named.`);
  need(!show.monitored, 'It is monitored, so Sonarr would download it.');
  need(show.monitorNewItems.toLowerCase() === 'none', 'Sonarr would monitor its new seasons.');
  need(!show.seasonFolder, 'It uses season folders.');
  need(roots.every((r) => path !== plain(r.path) && !path.startsWith(`${plain(r.path)}/`)), `Its folder is inside the library: ${path}.`);
  need(roots.some((r) => parent(r.path) === parent(path)), `Its folder is not beside the library's: ${path}.`);
  need(placesOnStagingShow(episodes, STAGING_SHOW_EPISODES) !== null, 'It has no season with four episodes in a row.');
  const held = episodes.filter((e) => e.hasFile).length;
  need(files.length === 0 && held === 0, `It is not empty: Sonarr has ${files.length} file(s) for it.`);
  need(onDisk.length === 0, `Its folder is not empty: ${onDisk.slice(0, 3).map((f) => f.path).join(', ')}${onDisk.length > 3 ? ` and ${onDisk.length - 3} more` : ''}.`);
  need(queue.length === 0, `A download for it is in Sonarr's queue: "${queue[0]?.title ?? 'unnamed'}".`);
  return { seriesId, title: show.title, path, problems, files, onDisk, episodes };
}
