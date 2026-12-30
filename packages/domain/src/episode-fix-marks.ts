// DESIGN-055 D-16 decision 14 (OpenProject #1562) — the Keep Mark (T-358) for staff: which files in Sonarr have one, and the
// command that puts a file's own quality back after its run has ended. An open run takes its mark off by itself.
//
// Hard rule 4: the write is `@hnet/arr/write`'s setEpisodeFileQuality, with its intent and result saved by episode-fix-run.ts.
import { isKeepMark, sameFileQuality, type ManualImportQuality, type SonarrEpisodeFileRelease } from '@hnet/arr';
import type { DbClient, EpisodeFixRunRow } from '@hnet/db';
import type { ArrClientBundle } from './arr-clients';
import { beforeUnmark, downloadsUnderMark, episodeFixErrorText, EpisodeFixRefusedError, jobsOfGrabs, qualityText, seriesIsBusy, type FixDownloadClient, type UnmarkReads } from './episode-fix-engine';
import { beginStaffUnmark, closeStaffMark, fileOfRun, keepMarkInName, leftForAPerson, listEpisodeFixRuns, listMarkedEpisodeFixRuns, ownQualityOf, readEpisodeFixRun, runsThatKeptTheirMark, sameOldFile, settleStaffUnmark, type MarkedFile } from './episode-fix-run';
import { guardArrCall } from './media-children';

export interface KeepMarkFound {
  series: string;
  seriesId: number;
  fileId: number;
  path: string;
  size: number | null;
  quality: string;
  /** The run that knows the file's own quality. Null: none does. */
  run: { id: string; open: boolean; state: string; ownQuality: string } | null;
}

export interface KeepMarkList {
  shows: number;
  files: number;
  marks: KeepMarkFound[];
  /** Shows that could not be read: the list says nothing about them. */
  failed: string[];
}

const markedBy = (runs: readonly EpisodeFixRunRow[], f: ReturnType<typeof inShow>, seriesId: number): { run: EpisodeFixRunRow; which: MarkedFile } | null => {
  const here = runs.filter((r) => r.seriesId === seriesId);
  const known = here.find((r) => fileOfRun(r, f));
  if (known) return { run: known, which: fileOfRun(known, f)! };
  const bySize = here.find((r) => !r.keepMark?.fresh && r.oldSize === f.size);
  return bySize ? { run: bySize, which: 'old' } : null;
};
const inShow = (root: string, f: SonarrEpisodeFileRelease) => ({ id: f.id, path: `${root.replace(/[/\\]+$/, '')}/${f.relativePath ?? ''}`, size: f.size ?? null, quality: f.quality });

/** Every marked file in Sonarr, one read per show, two shows at a time. It writes nothing. */
export async function listKeepMarks(input: { db?: DbClient; arr: ArrClientBundle; onProgress?: (done: number, total: number) => void }): Promise<KeepMarkList> {
  const sonarr = input.arr.read.sonarr;
  const runs = await listMarkedEpisodeFixRuns(input.db);
  const shows = (await guardArrCall('sonarr series', () => sonarr.listSeries())).filter((s) => s.statistics.episodeFileCount > 0);
  const out: KeepMarkList = { shows: 0, files: 0, marks: [], failed: [] };
  let next = 0;
  let done = 0;
  const work = async () => {
    for (let s = shows[next++]; s; s = shows[next++]) {
      try {
        const files = await sonarr.listEpisodeFileReleases(s.id);
        out.shows += 1;
        out.files += files.length;
        for (const f of files.map((x) => inShow(s.path, x)).filter((x) => isKeepMark(x.quality))) {
          const { run, which } = markedBy(runs, f, s.id) ?? { run: null, which: 'old' as const };
          out.marks.push({
            series: s.title,
            seriesId: s.id,
            fileId: f.id,
            path: f.path,
            size: f.size,
            quality: qualityText(f.quality as Record<string, unknown>),
            run: run && { id: run.id, open: run.finishedAt === null, state: run.state, ownQuality: qualityText(ownQualityOf(run, which)) },
          });
        }
      } catch (err) {
        out.failed.push(`${s.title}: ${episodeFixErrorText(err)}`);
      }
      input.onProgress?.((done += 1), shows.length);
    }
  };
  await Promise.all([work(), work()]);
  return out;
}

export interface TakeKeepMarkOffInput {
  db?: DbClient;
  arr: ArrClientBundle;
  downloadClients: readonly FixDownloadClient[];
  runId: string;
  /** Needed only when more than one file could be meant, or nothing but the caller says that this one is. */
  fileId?: number;
  /** False: say what would be written, and write nothing. */
  apply: boolean;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

/** How long the command waits for a scan or import of the show to end. */
export const UNMARK_WAIT_MS = 10 * 60_000;

/**
 * Put back the own quality of a file an ended run had marked: the one it started with, or the new copy. Refused while the run is open,
 * while another Fix of the show is, and while a download is there that Sonarr would import over the file once the mark is gone. For
 * the new copy also while the old file has no place in Sonarr: a scan would put that one on the episode.
 */
export async function takeKeepMarkOff(input: TakeKeepMarkOffInput): Promise<{ done: boolean; lines: string[] }> {
  const { db, arr } = input;
  const sonarr = arr.read.sonarr;
  const now = input.now ?? (() => new Date());
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const { run } = await readEpisodeFixRun({ db, runId: input.runId });
  const mark = run.keepMark;
  if (!mark) throw new EpisodeFixRefusedError('This run has marked no file.');
  if (run.finishedAt === null) throw new EpisodeFixRefusedError('This run is still open, and takes its mark off itself when it ends. To end it: fix-stop.');
  const other = (await listEpisodeFixRuns({ db, openOnly: true, limit: 1000 })).find((r) => r.seriesId === run.seriesId);
  if (other) throw new EpisodeFixRefusedError(`Another Fix of this show is open (${other.id}). Wait until it has ended.`);

  const mine = (f: Pick<SonarrEpisodeFileRelease, 'quality'>) => mark.marks.some((m) => sameFileQuality(m, f.quality));
  const read = async () => {
    const { path } = await sonarr.getSeriesById(run.seriesId);
    return (await sonarr.listEpisodeFileReleases(run.seriesId)).map((f) => inShow(path, f));
  };
  const files = await read();
  // The run can have marked two files. One that has lost its mark is not meant while the other one has it.
  const ours = files.filter((f) => fileOfRun(run, f));
  /** Marked, or read back from a name that says the mark. */
  const wrong = (f: (typeof files)[number]) => mine(f) || (keepMarkInName(mark, f.path) !== undefined && !sameFileQuality(f.quality, ownQualityOf(run, fileOfRun(run, f)!) as ManualImportQuality));
  const known = ours.some(wrong) ? ours.filter(wrong) : ours.slice(0, 1);
  // A run that has put a new file on the episode knows both by themselves. A size that both have says nothing.
  const bySize = (f: { size: number | null }): MarkedFile | null => (f.size === null || mark.fresh?.size === run.oldSize ? null : f.size === run.oldSize ? 'old' : f.size === mark.fresh?.size ? 'fresh' : null);
  // All marks of one profile are equal, so a mark alone does not say whose file it is. What another run started with is that run's.
  const others = (await listMarkedEpisodeFixRuns(db)).filter((r) => r.seriesId === run.seriesId && r.id !== run.id);
  const ownerOf = (f: (typeof files)[number]) => (ours.includes(f) ? undefined : others.find((r) => fileOfRun(r, f)));
  const byMark = files.filter((f) => mine(f) || (bySize(f) && keepMarkInName(mark, f.path)));
  /** Marked, and nothing says whose it is. */
  const strays = mark.fresh ? files.filter((f) => mine(f) && !ours.includes(f) && !ownerOf(f)) : [];
  const unknown = strays.map((f) => `A marked file of unknown origin: ${f.path} (file ${f.id}, ${f.size ?? 'unknown'} bytes). Its own quality is not known, so nothing was written to it. Look at the file, and set its quality in Sonarr by hand.`);
  const likely = known.length > 0 ? known : mark.fresh ? [] : byMark.filter((f) => !ownerOf(f));
  const file = input.fileId !== undefined ? files.find((f) => f.id === input.fileId) : likely.length === 1 ? likely[0] : undefined;
  const which: MarkedFile = (file && (fileOfRun(run, file) ?? (mark.fresh ? bySize(file) : null))) ?? 'old';
  const own = ownQualityOf(run, which) as ManualImportQuality;
  const until = now().getTime() + UNMARK_WAIT_MS;
  const poll = async (ready: () => Promise<boolean>) => {
    while (!(await ready())) {
      if (now().getTime() >= until) return false;
      await sleep(2_000);
    }
    return true;
  };
  // The episodes the file is on now, which can be others than the run's.
  const episodes = file ? await sonarr.listEpisodes(run.seriesId) : [];
  const on = episodes.filter((e) => e.episodeFileId === file?.id).map((e) => e.id);
  const reads: UnmarkReads = { db, sonarr, jobs: (grabs) => jobsOfGrabs(input.downloadClients, grabs), poll, ...(file ? { also: { fileId: file.id, path: file.path, episodeIds: on } } : {}) };
  const quiet = () => poll(async () => !seriesIsBusy(await sonarr.listCommands(), run.seriesId));
  /**
   * There is nothing to take off: only this app's record of the mark is closed. Not while a scan runs, which can write the mark back, or
   * put a file back that it has not found yet.
   */
  const close = async (lines: string[], found: Record<string, unknown>) => {
    lines = [...lines, ...unknown];
    if (runsThatKeptTheirMark([run]).length === 0) return { done: true, lines };
    // The file has no mark, or is another one: what is there of the release is imported over it.
    let there: string[] | null = null;
    try {
      there = await downloadsUnderMark(reads, run);
    } catch {
      lines = [...lines, 'Whether a download of a Fix for this episode is still there could not be read.'];
    }
    if (there && there.length > 0) lines = [...lines, `CAREFUL: a download of a Fix for this episode is still there (${there.join(', ')}), and no mark protects the episode's file. Sonarr can import it over that file. Remove it.`];
    if (!input.apply) return { done: true, lines: [...lines, 'Nothing was written. Add --apply to close the record of this mark, so that fix-open does not name it any more.'] };
    const still = async () => JSON.stringify((await read()).map((f) => [f.id, f.path, f.size, f.quality]));
    const before = JSON.stringify(files.map((f) => [f.id, f.path, f.size, f.quality]));
    if (!(await quiet()) || (await still()) !== before) return { done: false, lines: [...lines, 'The record was not closed: a scan, refresh or import of the show is still running, or has changed its files. Run this command again.'] };
    // One that is not found can be a marked file that nobody knows, so its record stays open for as long as there is one.
    const over = (['old', 'fresh'] as const).filter((w) => (strays.length === 0 || files.some((f) => fileOfRun(run, f) === w)) && !ours.some((f) => wrong(f) && fileOfRun(run, f) === w));
    // `file` can be one of them with another size or path.
    const gone = over.filter((w) => !files.some((f) => fileOfRun(run, f) === w) && !(file && w === which));
    if (over.length > 0) await closeStaffMark({ db, runId: run.id, which: over, gone, found, now: now() });
    const doubt = leftForAPerson((await readEpisodeFixRun({ db, runId: run.id })).run).includes('old_file') ? [`This run still needs a person, because a file that had its mark is not in the show any more. Find out where it is, then: fix-close --run ${run.id}`] : [];
    const open = strays.length > 0 && runsThatKeptTheirMark([(await readEpisodeFixRun({ db, runId: run.id })).run]).length > 0;
    return open ? { done: false, lines: [...lines, 'The record of this run stays open because of that file.'] } : { done: true, lines: [...lines, 'The record of this mark is closed.', ...doubt] };
  };
  const owner = file && ownerOf(file);
  if (owner) throw new EpisodeFixRefusedError(`File ${file.id} (${file.path}) is ${fileOfRun(owner, file!) === 'fresh' ? 'the new copy of another Fix' : 'the file another Fix started with'} (run ${owner.id}), so its own quality is on that run's record. Name that run instead.`);
  // Another run's file can have a new path and size too. Then only its mark is left to go by, and that is anybody's.
  const same = { id: run.oldFileId, path: run.oldPath, size: run.oldSize };
  const lost = runsThatKeptTheirMark(others).find((r) => !sameOldFile(r, same) && !files.some((f) => sameOldFile(r, { id: f.id, path: f.path, size: f.size ?? null })));
  if (file && input.fileId === undefined && file.size !== run.oldSize && !ours.includes(file) && lost) {
    throw new EpisodeFixRefusedError(`File ${file.id} (${file.path}) has a mark, and it can be the file of this run or of run ${lost.id}. Look at both runs with fix-show, then name the file with --file ${file.id}.`);
  }
  if (file && mark.fresh && !ours.includes(file) && (mine(file) || !bySize(file))) {
    throw new EpisodeFixRefusedError(mine(file) ? unknown.find((x) => x.includes(`(file ${file.id},`))! : `File ${file.id} (${file.path}) is not a file this run had marked: it has no mark and another size.`);
  }
  if (!file) {
    if (input.fileId === undefined && likely.length === 0) return close([`The file this run had marked is not in the show any more, and ${byMark.length > 0 ? 'the marked files there are those of other runs' : 'no other file has its mark'}.`], { file: null });
    if (input.fileId === undefined && likely.length > 1) throw new EpisodeFixRefusedError(`More than one file could be meant. Name one with --file: ${likely.map((f) => `${f.id} (${f.path})`).join(', ')}.`);
    throw new EpisodeFixRefusedError(`Sonarr has no file ${input.fileId} in this show.`);
  }
  // The saved quality is that of one file. The mark tells it, or its size.
  if (!mine(file) && !ours.includes(file) && !bySize(file)) throw new EpisodeFixRefusedError(`File ${file.id} (${file.path}) is not the file this run had marked: it has no mark and another size.`);
  const wrongName = keepMarkInName(mark, file.path);
  const rename = which === 'fresh' && file.path === mark.fresh?.path ? ['Its name is still that of the spare episode. Rename the file in Sonarr.'] : wrongName ? [`Its name says "${wrongName}", which is false. Rename the file in Sonarr, and it gets its old name back.`] : [];
  const lines = [`File ${file.id}: ${file.path} (${file.size ?? 'unknown'} bytes)`, `In Sonarr now: ${qualityText(file.quality as Record<string, unknown>)}. Its own quality: ${qualityText(own)}.`, ...(which === 'fresh' && file.size !== mark.fresh?.size ? [`Somebody has changed this file since it was read: it had ${mark.fresh?.size} bytes. Do not trust that quality.`] : [])];
  if (sameFileQuality(file.quality, own)) return close([...lines, 'It has its own quality. There is nothing to take off.', ...rename], { fileId: file.id, quality: file.quality });
  if (!mine(file) && !wrongName && input.fileId === undefined) {
    return close([...lines, `It has no mark: it is down as ${qualityText(file.quality as Record<string, unknown>)}, which somebody else has set. That was left alone. To write its own quality (${qualityText(own)}) all the same, name it with --file ${file.id}.`], { fileId: file.id, quality: file.quality });
  }

  /** `f`, `e`: what Sonarr has now. */
  const refuseIfOldIsLoose = async (f: typeof files, e: typeof episodes) => {
    if (which !== 'fresh' || run.oldPath === null || f.some((x) => fileOfRun(run, x) === 'old' && e.some((y) => y.episodeFileId === x.id))) return;
    const { directories, files: there } = await sonarr.listFolder(run.oldPath.slice(0, run.oldPath.lastIndexOf('/')));
    if (there.some((f) => f.path === run.oldPath && f.path !== file.path) || directories.length + there.length === 0) {
      throw new EpisodeFixRefusedError(`The old file has no place in Sonarr: ${run.oldPath}. Once the new copy has no mark, a scan can put the old one back on the episode. First set the old file to the spare episode in the show's Manage Episodes (without a season), or delete it from the disk.`);
    }
  };
  await refuseIfOldIsLoose(files, episodes);
  const refuseIf = (left: readonly string[]) => {
    if (left.length > 0) throw new EpisodeFixRefusedError(`A download of a Fix for this episode is still there (${left.join(', ')}). Sonarr would import it over the file once the mark is gone. Remove it first.`);
  };
  if (!input.apply) {
    refuseIf(await downloadsUnderMark(reads, run));
    return { done: false, lines: [...lines, 'Nothing was written. Add --apply to write its own quality.', ...rename] };
  }
  const ready = await beforeUnmark(reads, run, async () => (await read()).find((f) => f.id === file.id));
  if ('wait' in ready) return { done: false, lines: [...lines, `Nothing was written: ${ready.wait}${ready.wait.endsWith('running') ? '' : ' is still running'}. Try again later.`] };
  refuseIf(ready.left);
  const was = ready.file;
  if (!was || was.path !== file.path || was.size !== file.size || !sameFileQuality(was.quality, file.quality as ManualImportQuality)) {
    return { done: false, lines: [...lines, 'Nothing was written: the file has changed in Sonarr since it was read. Run this command again.'] };
  }
  await refuseIfOldIsLoose(await read(), await sonarr.listEpisodes(run.seriesId));
  const call = await beginStaffUnmark({ db, runId: run.id, intent: { fileId: file.id, path: file.path, size: file.size, from: file.quality, to: own }, now: now() });
  let error: string | undefined;
  try {
    await arr.write.sonarr.setEpisodeFileQuality(file.id, own);
  } catch (err) {
    // The answer proves nothing. What Sonarr has now does.
    error = episodeFixErrorText(err);
  }
  // A scan that read the record before the write puts the old quality back when it ends.
  const settled = await quiet();
  const after = (await read()).find((f) => f.id === file.id);
  const off = settled && after !== undefined && sameFileQuality(after.quality, own);
  await settleStaffUnmark({ db, runId: run.id, callId: call, which, result: { off, ...(off ? {} : { quality: after?.quality ?? null }), ...(error ? { error } : {}) }, now: now() });
  return off
    ? { done: true, lines: [...lines, 'Its own quality was written and read back.', ...rename, ...ours.filter((f) => f !== file && mine(f)).map((f) => `The other file of this run still has its mark: ${f.path} (file ${f.id}).`)] }
    : { done: false, lines: [...lines, `It did not stay: Sonarr has ${after ? qualityText(after.quality as Record<string, unknown>) : 'no such file'}${settled ? '' : ', and a scan is still running'}.${error ? ` ${error}` : ''} Run this command again.`] };
}
