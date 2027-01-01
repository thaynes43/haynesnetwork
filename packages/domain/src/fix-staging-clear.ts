// DESIGN-055 D-16 decision 16 (OpenProject #1646) — STAFF CLEAR THE STAGING SHOW (`repair-guide.ts staging-clear`).
//
// A Fix Run that ended with another file on the episode than it should have leaves the safe copy of the old file on the Staging Show, and no
// other run uses that show. Staff look at the episode first. This takes away what the run left, and only that: a file whose path and exact size the
// run has on record. It deletes nothing while the episode has no file, because then the safe copy may be the only one there is.
import { ArrHttpError, type SonarrEpisode, type SonarrEpisodeFileRelease } from '@hnet/arr';
import type { DbClient } from '@hnet/db';
import type { ArrClientBundle } from './arr-clients';
import { seriesIsBusy } from './episode-fix-engine';
import { readEpisodeFixRun, recordStagingClear } from './episode-fix-run';
import { InvalidFixTransitionError } from './errors';
import { filesUnder } from './fix-staging-show';

type Lying = { path: string; size: number | null };
export interface ClearStagingShowResult {
  /** What the episode has now: for the person who decides. */
  episodeHas: Lying | null;
  /** The run's own files on the Staging Show. */
  deletes: Array<{ id: number; path: string; size: number }>;
  /** Everything else there. This never deletes it. */
  leaves: Lying[];
  /** It was read empty, and the next run may use it. */
  cleared: boolean;
}

/** `apply: false` reads only. */
export async function clearStagingShow(input: { db?: DbClient; arr: Pick<ArrClientBundle, 'read' | 'write'>; runId: string; apply: boolean; now?: Date }): Promise<ClearStagingShowResult> {
  const { sonarr } = input.arr.read;
  const { run, attempts } = await readEpisodeFixRun({ db: input.db, runId: input.runId });
  const showId = run.stagingSeriesId;
  if (showId === null) throw new InvalidFixTransitionError(`Fix run ${run.id} did not use the staging show`);
  if (run.finishedAt === null) throw new InvalidFixTransitionError(`Fix run ${run.id} is still open, and its files are its own`);
  if (run.stagingClearedAt !== null) throw new InvalidFixTransitionError(`Fix run ${run.id} has left nothing on the staging show`);
  const made = run.safeCopy?.file ?? null;
  const own = [...(made ? [made] : []), ...attempts.flatMap((a) => (a.stagedPath !== null && a.stagedSize !== null ? [{ path: a.stagedPath, size: a.stagedSize }] : []))];

  const read = async () => {
    let show: { path: string; episodes: SonarrEpisode[]; files: SonarrEpisodeFileRelease[] } | null = null;
    try {
      const { path } = await sonarr.getSeriesById(showId);
      const [episodes, files] = await Promise.all([sonarr.listEpisodes(showId), sonarr.listEpisodeFileReleases(showId)]);
      show = { path: path.replace(/[/\\]+$/, ''), episodes, files };
    } catch (err) {
      if (!(err instanceof ArrHttpError) || err.status !== 404) throw err;
    }
    // Gone from Sonarr, its folder can still hold the safe copy.
    const folder = show?.path ?? (own[0] ? own[0].path.slice(0, own[0].path.lastIndexOf('/')) : null);
    if (folder === null) throw new InvalidFixTransitionError(`The staging show ${showId} is not in Sonarr, and this run has no file on record there`);
    const onDisk = await filesUnder(sonarr, folder);
    const records = (show?.files ?? []).map((f) => ({ id: f.id, path: `${show!.path}/${f.relativePath ?? ''}`, size: f.size ?? null }));
    const deletes = records.flatMap((f) => (own.some((x) => x.path === f.path && x.size === f.size) && onDisk.some((x) => x.path === f.path && x.size === f.size) ? [{ ...f, size: f.size! }] : []));
    const rest = new Map<string, Lying>([...records, ...onDisk].filter((f) => !deletes.some((d) => d.path === f.path)).map((f) => [f.path, { path: f.path, size: f.size }]));
    return { deletes, leaves: [...rest.values()], empty: records.length === 0 && onDisk.length === 0 && (show?.episodes ?? []).every((e) => !e.hasFile) };
  };

  const [home, episodes, files] = await Promise.all([sonarr.getSeriesById(run.seriesId), sonarr.listEpisodes(run.seriesId), sonarr.listEpisodeFileReleases(run.seriesId)]);
  const held = new Set(run.episodeIds.map((id) => episodes.find((e) => e.id === id)?.episodeFileId ?? 0));
  const file = held.size === 1 ? files.find((f) => held.has(f.id)) : undefined;
  const path = file && `${home.path.replace(/[/\\]+$/, '')}/${file.relativePath ?? ''}`;
  const beside = path ? (await sonarr.listFolder(path.slice(0, path.lastIndexOf('/')))).files : [];
  const episodeHas = path && beside.some((f) => f.path === path && f.size === file.size) ? { path, size: file.size ?? null } : null;

  let now = await read();
  if (!input.apply) return { episodeHas, deletes: now.deletes, leaves: now.leaves, cleared: false };
  if (!episodeHas) throw new InvalidFixTransitionError('The episode has no file, or not one file for all of its episodes, or it is not on the disk. The safe copy may be the only one there is, so nothing was deleted. Put the episode right first.');
  const commands = await sonarr.listCommands();
  if (seriesIsBusy(commands, run.seriesId) || seriesIsBusy(commands, showId)) throw new InvalidFixTransitionError('Sonarr is at work on the files of one of the two shows. Try again in a minute.');
  const { deletes } = now;
  for (const f of deletes) {
    await recordStagingClear({ db: input.db, runId: run.id, step: 'delete', file: f, now: input.now });
    await input.arr.write.sonarr.deleteEpisodeFile(f.id);
  }
  if (deletes.length > 0) now = await read();
  if (now.empty) await recordStagingClear({ db: input.db, runId: run.id, step: 'cleared', episodeHas, now: input.now });
  return { episodeHas, deletes, leaves: now.leaves, cleared: now.empty };
}
