// DESIGN-055 D-16 decision 16 (OpenProject #1646) — STAFF CLEAR THE STAGING SHOW (`repair-guide.ts staging-clear`).
//
// A Fix Run that ended with another file on the episode than it should have leaves the safe copy of the old file on the Staging Show, and no
// other run uses that show. Staff look at the episode first. This takes away what the run left, and only that: a file whose path and exact size the
// run has on record. It deletes nothing while the episode has no file, because then the safe copy may be the only one there is. Nor while another
// download may still land on the episode, or nobody can tell (`whatMayLand`, the same question as before a run's own last delete), or a download of a
// Fix is there again: Sonarr would replace the episode's file with it. Then staff have to name the file they give up. So they do when the show or the
// episode has left Sonarr: nobody can say any more what the episode has, and the file may be the last one.
import { ArrHttpError, type SonarrEpisode, type SonarrEpisodeFileRelease } from '@hnet/arr';
import type { DbClient } from '@hnet/db';
import type { ArrClientBundle } from './arr-clients';
import { copiesOfFixes, episodeFixErrorText, jobsOfGrabs, seriesIsBusy, type EpisodeFixEngineDeps } from './episode-fix-engine';
import { readEpisodeFixRun, recordStagingClear } from './episode-fix-run';
import { whatMayLand, type WaitingDownload } from './episode-fix-waiting';
import { InvalidFixTransitionError } from './errors';
import { filesUnder } from './fix-staging-show';

type Lying = { path: string; size: number | null };
export interface ClearStagingShowResult {
  /** What the episode has now: for the person who decides. */
  episodeHas: Lying | null;
  /** The show, or an episode of the file, has left Sonarr. */
  gone: 'show' | 'episode' | null;
  /** The run's own files on the Staging Show. */
  deletes: Array<{ id: number; path: string; size: number }>;
  /** Everything else there. This never deletes it. */
  leaves: Lying[];
  /** What else Sonarr may still put on the episode. A string: why that could not be read. */
  waiting: WaitingDownload[] | string;
  /** Downloads of a Fix of this file that are there again. */
  ofFixes: string[];
  /** The clients of Sonarr's that nobody has looked into, and why. */
  notLookedInto: string[];
  /** It was read empty, and the next run may use it. */
  cleared: boolean;
}

/** Null: Sonarr says that it is not there. Every other error goes through. */
const orGone = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((err: unknown) => {
    if (err instanceof ArrHttpError && err.status === 404) return null;
    throw err;
  });

/** `apply: false` reads only. `giveUp`: the path of the safe copy, which staff let go although something waits for the episode. */
/** One that no list has any more says so: only a look in its download client can tell. */
export const stagingClearWaits = (w: WaitingDownload) =>
  `"${w.title}" (${w.id ?? 'no download id'})${w.client ? ` in ${w.client}` : ''}${w.ended ? ` - Sonarr's history says ${w.ended}, and that alone does not stop its import` : w.unread ? ' - nobody can tell whether this one is still there: look in its download client' : ''}`;

export async function clearStagingShow(input: { db?: DbClient; arr: Pick<ArrClientBundle, 'read' | 'write'>; downloadClients: EpisodeFixEngineDeps['downloadClients']; runId: string; apply: boolean; giveUp?: string; now?: Date }): Promise<ClearStagingShowResult> {
  const { sonarr } = input.arr.read;
  const { run, attempts } = await readEpisodeFixRun({ db: input.db, runId: input.runId });
  const showId = run.stagingSeriesId;
  if (showId === null) throw new InvalidFixTransitionError(`Fix run ${run.id} did not use the staging show`);
  if (run.finishedAt === null) throw new InvalidFixTransitionError(`Fix run ${run.id} is still open, and its files are its own`);
  if (run.stagingClearedAt !== null) throw new InvalidFixTransitionError(`Fix run ${run.id} has left nothing on the staging show`);
  const made = run.safeCopy?.file ?? null;
  const own = [...(made ? [made] : []), ...attempts.flatMap((a) => (a.stagedPath !== null && a.stagedSize !== null ? [{ path: a.stagedPath, size: a.stagedSize }] : []))];

  const read = async () => {
    const at = await orGone(sonarr.getSeriesById(showId));
    const [episodes, files]: [SonarrEpisode[], SonarrEpisodeFileRelease[]] = at ? await Promise.all([sonarr.listEpisodes(showId), sonarr.listEpisodeFileReleases(showId)]) : [[], []];
    const show = at && { path: at.path.replace(/[/\\]+$/, ''), episodes, files };
    // Gone from Sonarr, its folder can still hold the safe copy.
    const folder = show?.path ?? (own[0] ? own[0].path.slice(0, own[0].path.lastIndexOf('/')) : null);
    if (folder === null) throw new InvalidFixTransitionError(`The staging show ${showId} is not in Sonarr, and this run has no file on record there`);
    const onDisk = await filesUnder(sonarr, folder);
    const records = (show?.files ?? []).map((f) => ({ id: f.id, path: `${show!.path}/${f.relativePath ?? ''}`, size: f.size ?? null }));
    const deletes = records.flatMap((f) => (own.some((x) => x.path === f.path && x.size === f.size) && onDisk.some((x) => x.path === f.path && x.size === f.size) ? [{ ...f, size: f.size! }] : []));
    const rest = new Map<string, Lying>([...records, ...onDisk].filter((f) => !deletes.some((d) => d.path === f.path)).map((f) => [f.path, { path: f.path, size: f.size }]));
    return { deletes, leaves: [...rest.values()], empty: records.length === 0 && onDisk.length === 0 && (show?.episodes ?? []).every((e) => !e.hasFile) };
  };

  // Before the episode is read: what is imported in between shows there.
  const home = await orGone(sonarr.getSeriesById(run.seriesId));
  const episodes = home ? await sonarr.listEpisodes(run.seriesId) : [];
  const gone = !home ? 'show' : run.episodeIds.every((id) => episodes.some((e) => e.id === id)) ? null : 'episode';
  const reads = { db: input.db, sonarr, jobs: (grabs: Parameters<typeof jobsOfGrabs>[1]) => jobsOfGrabs(input.downloadClients, grabs), poll: (ready: () => Promise<boolean>) => ready() };
  const lands = async (): Promise<Pick<ClearStagingShowResult, 'waiting' | 'ofFixes' | 'notLookedInto'>> => {
    const { found, silent, unread } = await whatMayLand({ sonarr, downloadClients: input.downloadClients, run, attempts, last: true, now: input.now ?? new Date() });
    return { waiting: found.length === 0 && silent.length > 0 ? `${silent.join(' and ')} did not answer` : found, ofFixes: silent.length > 0 ? [] : await copiesOfFixes(reads, run), notLookedInto: unread };
  };
  // Without the episode there is nothing that a download could land on.
  const { waiting, ofFixes, notLookedInto } = gone ? { waiting: [], ofFixes: [], notLookedInto: [] } : await lands().catch((err: unknown) => ({ waiting: episodeFixErrorText(err), ofFixes: [], notLookedInto: [] }));
  const [there, files] = gone ? [[], []] : await Promise.all([sonarr.listEpisodes(run.seriesId), sonarr.listEpisodeFileReleases(run.seriesId)]);
  const held = new Set(run.episodeIds.map((id) => there.find((e) => e.id === id)?.episodeFileId ?? 0));
  const file = held.size === 1 ? files.find((f) => held.has(f.id)) : undefined;
  const path = home && file && `${home.path.replace(/[/\\]+$/, '')}/${file.relativePath ?? ''}`;
  const beside = path ? (await sonarr.listFolder(path.slice(0, path.lastIndexOf('/')))).files : [];
  const episodeHas = path && beside.some((f) => f.path === path && f.size === file.size) ? { path, size: file.size ?? null } : null;
  const said = { episodeHas, gone, waiting, ofFixes, notLookedInto } as const;

  let now = await read();
  if (!input.apply) return { ...said, deletes: now.deletes, leaves: now.leaves, cleared: false };
  if (!gone && !episodeHas) throw new InvalidFixTransitionError('The episode has no file, or not one file for all of its episodes, or it is not on the disk. The safe copy may be the only one there is, so nothing was deleted. Put the episode right first.');
  const commands = await sonarr.listCommands();
  if (seriesIsBusy(commands, run.seriesId) || seriesIsBusy(commands, showId)) throw new InvalidFixTransitionError('Sonarr is at work on the files of one of the two shows. Try again in a minute.');
  const { deletes } = now;
  // The file that staff have to name when it may be the last one. Without a safe copy that is the run's new copy.
  const safe = deletes.find((f) => f.path === made?.path) ?? (gone ? deletes[0] : undefined);
  if (input.giveUp !== undefined && input.giveUp !== safe?.path) throw new InvalidFixTransitionError(`The file to give up is not the safe copy of this run${safe ? `: that is ${safe.path}` : ', and it has none there'}`);
  const why = gone
    ? `The ${gone} is no longer in Sonarr, so nobody can say whether another copy of the file exists. This may be the last one: ${safe?.path} (${safe?.size} bytes).`
    : typeof waiting === 'string'
      ? `Whether another download waits for the episode could not be read (${waiting}).`
      : waiting.length > 0
        ? `Another download waits for the episode, and Sonarr can still replace its file with it: ${waiting.map(stagingClearWaits).join(', ')}.`
        : ofFixes.length > 0
          ? `A download of a Fix for this episode is there again, and Sonarr can still replace its file with it: ${ofFixes.join(', ')}.`
          : null;
  if (safe && input.giveUp === undefined && why) throw new InvalidFixTransitionError(`${why} Nothing was deleted. ${gone ? 'Keep it by copying it away first.' : 'Put that right first.'} To give up the ${safe.path === made?.path ? 'safe copy' : 'file'} all the same, name it: --give-up "${safe.path}"`);
  for (const f of deletes) {
    await recordStagingClear({ db: input.db, runId: run.id, step: 'delete', file: f, ...(input.giveUp === f.path ? { givenUp: true as const } : {}), now: input.now });
    await input.arr.write.sonarr.deleteEpisodeFile(f.id);
  }
  if (deletes.length > 0) now = await read();
  if (now.empty) await recordStagingClear({ db: input.db, runId: run.id, step: 'cleared', episodeHas, now: input.now });
  return { ...said, deletes, leaves: now.leaves, cleared: now.empty };
}
