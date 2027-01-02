// ADR-130 (Proposed) / DESIGN-055 D-16 (OpenProject #1562) — THE CHECKED SWAP'S STATE MACHINE. One pass advances one Fix
// Run (T-353) as far as it can go now. Staff-only, behind the `episode_fix_engine` setting, which is off.
//
// E is the episode being fixed, P the Staging Episode: another episode of the same show with no file. The release is
// grabbed for P, so Sonarr holds the finished download instead of importing it onto E. It is imported onto P, checked
// there, and then one ManualImport command exchanges the two files in Sonarr's records. Only then is the old file deleted.
//
// Rules every step keeps (each has its test in episode-fix-engine.test.ts):
// - No state trusts what an earlier step remembers: it reads Sonarr first, so a stopped worker loses nothing.
// - The intent is saved before every write. A command's own status proves nothing; the result is what a read finds.
// - Nothing is sent while a ManualImport is queued or running, wherever it came from.
// - Only two kinds of file are ever deleted: the run's own staged copy, on P; and the recorded old file, on P, after E was
//   read back with the new one. Both by the id of that read, and only when path and size are the recorded ones.
// - A run does not end while its own download or staged copy is still in Sonarr or in the download client.
// - Before the grab, the exchange and the delete it waits for a search of Sonarr's that can reach E or P, and then looks for
//   another download that may land on either. A lock could not do that: whoever sends a search does so after its own commit.
// - The grab names the one download client whose own list this app can read, and a list that could not be read proves nothing.
// - No scan is sent while Sonarr does not see the show's folder: that scan would drop every file record of the show.
// - Before the grab the old file gets the Keep Mark (decision 14): Sonarr's record of it reads as the best quality of the
//   profile, so Sonarr itself refuses to import anything over it, with or without a worker. It comes off only when no download
//   of the run is left, and the run does not end before the file's own quality was read back.
//
// A show without a free episode has no P. With the Staging Show on (decision 16), P is an episode of that show instead, and the old file is first
// copied onto another episode of it. `exchange` is then an import onto E, which deletes E's file first. So two more rules:
// - Nothing is downloaded, and nothing is put on E, before the safe copy was read back with the exact size of the old file.
// - The safe copy is deleted only when a scan and one read have E with the checked new file, or at the end with the very file it was made of. In
//   every other case it stays, staff are told, and no other run uses that show until they have cleared it.
//
// Hard rule 4: every Sonarr write goes through `@hnet/arr/write`, and only from here. The one write to the download client,
// the removal of the run's own job (decision 11), goes through `@hnet/downloads/write` in episode-fix-worker.ts.
import { ArrHttpError, ArrTimeoutError, isKeepMark, keepMarkFor, sameFileQuality, type ManualImportQuality, type SonarrEpisodeFileRecord, type ArrQueueRecordBase, type ArrCommandStatus, type ArrReleaseHistoryRecord, type SonarrEpisode, type SonarrEpisodeFileRelease, type SonarrManualImportFile, type SonarrQueueRecord } from '@hnet/arr';
import { isDeepStrictEqual } from 'node:util';
import { DownloadsHttpError } from '@hnet/downloads';
import { episodeFixRuns, mediaItems, type DbClient, type EpisodeFixAttemptRow, type EpisodeFixCall, type EpisodeFixFinalState, type EpisodeFixKeepMark, type EpisodeFixRunRow, type EpisodeFixState } from '@hnet/db';
import { and, eq, gte, inArray } from 'drizzle-orm';
import { getAppSetting, setAppSetting } from './app-settings';
import type { ArrClientBundle } from './arr-clients';
import { resolveDb } from './db-client';
import { checkCopy, LIKENESS_CHECKS, type CopyCheckResult } from './episode-fix-checks';
import { fixClientAt, readFixClient, type FixClientAddress } from './episode-fix-client';
import { planEpisodeFacts, planFileFacts, planEpisodeFix, searchReaches, type EpisodeFixPlan, type SeerrRequestReader } from './episode-fix-plan-read';
import type { FixDiagnosis, ReleaseChoice, ReleaseDrop } from './episode-fix-plan';
import {
  attemptsOnSameFile,
  type SameFile,
  beginEpisodeFixCall,
  beginEpisodeFixMarkCall,
  beginEpisodeFixSafeCall,
  EPISODE_FIX_LEASE_MS,
  EpisodeFixLeaseLostError,
  settleEpisodeFixSafeCall,
  stagingShowsOfRuns,
  StagingShowInUseError,
  EpisodeFixHeldBackError,
  fileOfRun,
  keepMarkInName,
  leftForAPerson,
  listEpisodeFixRunsLeftForAPerson,
  listMarkedEpisodeFixRuns,
  type MarkedFile,
  rememberEpisodeFixFiles,
  claimEpisodeFixRun,
  closeEpisodeFixAttempt,
  finishEpisodeFixRun,
  listEpisodeFixRuns,
  moveEpisodeFixRun,
  keepSafeCopyAtEnd,
  openEpisodeFixAttempt,
  reserveStagingShow,
  patchEpisodeFixAttempt,
  noteEpisodeFixSeen,
  patchEpisodeFixRun,
  qualityBeforeMark,
  readEpisodeFixRun,
  fixCopyTried,
  fixGrabError,
  fixReleaseForgotten,
  fixReleaseRefused,
  recentEpisodeFixAttempts,
  releaseEpisodeFixLease,
  renewEpisodeFixLease,
  setEpisodeFixEnding,
  startEpisodeFixRun,
  settleEpisodeFixCall,
  settleEpisodeFixMarkCall,
  tellStaffOfOpenEpisodeFixRun,
  endUntouchedEpisodeFixRun,
  type EpisodeFixAttemptPatch,
  type EpisodeFixLeftover,
  type EpisodeFixRunRecord,
  type FixGrabError,
} from './episode-fix-run';
import { filesUnder, folderAnswers, getFixStagingShow, readStagingShow } from './fix-staging-show';
import { fixEndTicket, fixNeverBeganTicket, fixOverdueTicket } from './episode-fix-ticket';
import { FixAlreadyOpenError, NotFoundError } from './errors';
import { normalizeReleaseName } from './fix-guards';
import { OPEN_FIX_STATUSES } from './fix-requests';
import { episodeLabel, guardArrCall } from './media-children';
import { FIX_RIVAL_UNSEEN_MS, importedWhole, lastWords, NEVER_IMPORTED, newlySeen, sonarrPassedOver, whatMayLand, type MayLand, type WaitingDownload } from './episode-fix-waiting';
import { leadQueueState, queueRecordState } from './queue-state';
import { carryTitleCheckForward } from './title-check';
import { parseReleaseName } from './title-evidence';

// ---------------------------------------------------------------------------------------------------------------------
// Bounds (D-16, starting values)
// ---------------------------------------------------------------------------------------------------------------------

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const FIX_DOWNLOADS_PER_PRESS = 3;
export const FIX_DOWNLOADS_PER_EPISODE = 5;
/** Releases a press may send for, those that never reached the downloader included. */
export const FIX_ATTEMPTS_PER_PRESS = 8;
/** So many refused grabs in a row say more about the indexer or the client than about the releases. */
export const FIX_REFUSALS_IN_A_ROW = 3;
/** Then the next one waits this long after the last, and so does each one after it. */
export const FIX_REFUSED_WAIT_MS = HOUR;
export const FIX_NO_PROGRESS_MS = 6 * HOUR;
/** A finished download is held at most this long before it is staged. */
export const FIX_HOLD_MS = 30 * MINUTE;
export const FIX_GRAB_LOOKUP_MS = 10 * MINUTE;
/**
 * So long the grab itself may take before this app looks for the download on its own. Sonarr goes on with it. A small release
 * is fetched in half a minute, and one that Sonarr did not write down has to be found before that.
 */
export const FIX_GRAB_SEND_MS = 30_000;
/**
 * So long a refused grab is looked for. Sonarr answers 409 to anything that goes wrong while it fetches the release, also after
 * its client took it, and such a job may show up a moment later (decision 14).
 */
export const FIX_GRAB_REFUSED_LOOK_MS = 20_000;
/** After a grab, how long to ask a Sonarr that is away while the client does not list the download either. */
export const FIX_GRAB_ANSWER_MS = 2 * MINUTE;
/** And how long while the client is certainly still fetching it. Then it is taken out of the client without asking Sonarr. */
export const FIX_GRAB_WAIT_MS = 10 * MINUTE;
/** One or two errors right after a grab are no reason for that yet. */
export const FIX_GRAB_BLIP_MS = 10_000;
/**
 * So long one read of Sonarr or the client may take while nothing proves that our download is held, second tries included. The
 * *arr client's own three tries of 30 seconds are longer than a download may need to finish. Under FIX_GRAB_BLIP_MS, so that
 * one slow answer is no reason yet.
 */
export const FIX_GRAB_READ_MS = 8_000;
/**
 * And so long while the client lists no one job that could be the grab's, for a Sonarr that is slow all the time. The same for a
 * client that did not answer, while Sonarr does not either.
 */
export const FIX_GRAB_SLOW_READ_MS = 30_000;
/** And so long all the reads of one look for the grab together. A healthy Sonarr that takes 5 seconds for each stays under it. */
export const FIX_GRAB_LOOK_MS = 20_000;
/**
 * So long a download must still take, at the least, to be left alone while Sonarr is away. That is room for the next look (3 and
 * 20 seconds) and, for a job that Sonarr did not write down, the wait for its queue (20, one more pause and one more read).
 */
export const FIX_GRAB_LEFT_MS = MINUTE;
/** The speed a client may reach at any moment, whatever it says now: 3 GB in two minutes. */
const FAST_MB_PER_SECOND = 25;
/** The part of a job that can be repair blocks, which are counted as left and are often never fetched. */
const REPAIR_PART = 0.2;
/** Sonarr's queue is empty for a while after a restart, so a download is gone only after this long. */
export const FIX_QUEUE_GONE_MS = 10 * MINUTE;
/** When a run ends: a download that Sonarr had recorded and that neither list shows for this long is gone. */
export const FIX_GONE_SURE_MS = MINUTE;
/** A download that nothing holds: how long to look for it in Sonarr's queue before the client is asked to remove it. */
export const FIX_LOOSE_LOOK_MS = 20_000;
/** And how long one pass looks for it when neither list shows it. While the client lists it, the pass goes on to its limit. */
export const FIX_LOOSE_PASS_MS = 2 * MINUTE;
/** Between two requests of one removal: 15 seconds, and 6 when nothing holds it, because Sonarr imports a finished one within a minute. */
const REMOVAL_RETRY_POLLS = 5;
const LOOSE_RETRY_POLLS = 2;
/** A run that is past its end and still open for this long is named to staff, once. */
export const FIX_OVERDUE_TELL_MS = HOUR;
/** And one that the switch holds for this long past its end, after the exchange: nobody turned the switch on again. */
export const FIX_HELD_TELL_MS = 24 * HOUR;
/** In a long job each run that needs a person is told again this often: well within the hour that its alert looks back. */
export const FIX_TELL_AGAIN_MS = 30 * MINUTE;
/** A download that only its grab in Sonarr's history shows holds the delete back this long: the queue may be empty after a restart. */
export { FIX_RIVAL_UNSEEN_MS } from './episode-fix-waiting';
/** The result of a scan that showed the spare episode empty counts for the import that follows it this soon. */
export const FIX_LOOK_FRESH_MS = 5 * MINUTE;
export const FIX_STAGE_SENDS = 3;
/** The exchange, and once more. */
export const FIX_EXCHANGE_SENDS = 2;
export const FIX_PARK_SENDS = 2;
export const FIX_UNDO_SENDS = 2;
/** With the Staging Show (decision 16): a way back counts as a try only while both folders can be read. */
export const FIX_WAY_BACK_TRIES = 3;
/** Between two ways back: the longer it goes on, the longer. */
export const FIX_WAY_BACK_PAUSES_MS = [1, 5, 15, 30, 60].map((n) => n * MINUTE);
/** An episode that an exchange has left without a file for this long: staff hear of it, while the run goes on. */
export const FIX_EMPTY_TELL_MS = 45 * MINUTE;
/** Of the safe copy (decision 16). */
export const FIX_SAVE_SENDS = 2;
/** A removal or delete that failed is tried again after this long. Not so for a download that nothing holds. */
export const FIX_REMOVAL_RETRY_MS = 10 * MINUTE;
export const FIX_CLEANING_MS = 24 * HOUR;
export const FIX_RENAME_RETRY_MS = HOUR;
/** How long one pass may wait for Sonarr: a staging copy can cross file servers. */
export const FIX_PASS_MS = 30 * MINUTE;
/** A worker sends nothing in the last minute of its lease, so that what it sends arrives within it. */
const FIX_LEASE_SPARE_MS = MINUTE;
const POLL_MS = 3_000;
const STEPS_PER_PASS = 80;

/** One job of the download client. */
export interface FixJob {
  id: string;
  name: string;
  /** Where a completed job put its files. Removing the job in the client leaves this folder on the disk. */
  folder?: string;
  /** When a completed job was done. */
  finishedAt?: Date;
  /** The client's own word for what the job is for. Sonarr takes only those of its own category. */
  category?: string;
  /** The client gave it up: nothing of it is imported. */
  failed?: true;
  /** Only while the client says that it is fetching it: what is left of it, of how much, and the client's speed now. */
  left?: { mb: number; ofMb: number; mbPerSecond: number };
}
/** A download client whose own list this app reads (decision 11). Sonarr may have others, which it cannot look into. */
export interface FixDownloadClient {
  /** Where this app reads it, to find the same client among Sonarr's. */
  address: FixClientAddress;
  jobs(signal?: AbortSignal): Promise<FixJob[]>;
  /** Remove one job with its files. Only for an id proved to be the run's own; its answer proves nothing. */
  remove(id: string): Promise<void>;
}

export interface EpisodeFixEngineDeps {
  db?: DbClient;
  arr: ArrClientBundle;
  seerr?: SeerrRequestReader | null;
  /**
   * Each has its own list of jobs. Sonarr's queue is a view of them that is empty for a while after a start and a grab. The first is
   * the one that older images knew, so a grab of theirs, which names no address, went there.
   */
  downloadClients: readonly FixDownloadClient[];
  /** This worker's name, unique per process. */
  owner: string;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  passMs?: number;
  /** For the tests: the machine's own clock, in milliseconds. */
  ticks?: () => number;
  /** For the tests: `FIX_LOOK_AGAIN_MS`, by the machine's own clock. */
  lookAgainMs?: number;
  /** For the tests: `FIX_TELL_AGAIN_MS`, by the machine's own clock. */
  tellAgainMs?: number;
  /** Stop after this many steps: a planned stop, for the proof on a live episode. */
  maxSteps?: number;
  /** Told of each run that needs a person (decision 15), once for each reason, and again every half hour of a long job. */
  onNeedsPerson?: (run: EpisodeFixRunForAPerson) => void;
}

export interface EpisodeFixPassResult {
  runId: string;
  state: EpisodeFixState;
  steps: number;
  ended: boolean;
  /** What the run waits for, or what failed. The next pass reads Sonarr again. */
  waiting: string | null;
  /** Past its end by an hour and still open. Staff were told of it once. */
  overdue?: true;
}

/** `other`: what it waits for is somebody else's download. That is kept on the run, for what is said when its time is up. */
type Step = 'go' | 'done' | { wait: string; other?: true };
const GO = 'go' as const;
const wait = (why: string): Step => ({ wait: why });
const waitForOther = (why: string): Step => ({ wait: why, other: true });

interface FileOnDisk {
  id: number;
  path: string;
  size: number | null;
  raw: SonarrEpisodeFileRelease;
}
/** What a set of episodes holds. */
/** `dangling`: the episode has the id of a file that Sonarr has no record of. `mixed`: its episodes do not have one file together. */
type Side = { kind: 'gone' | 'none' | 'mixed' | 'dangling'; file: null } | { kind: 'file'; file: FileOnDisk };
interface Sides {
  title: string;
  show: { runtime?: number };
  episodes: SonarrEpisode[];
  files: FileOnDisk[];
  e: Side;
  p: Side;
  /** Decision 16: the episode(s) with the safe copy. Null: this run uses a spare episode. */
  s: Side | null;
  /** The files of the show that `p` and `s` are of. */
  spare: FileOnDisk[];
}
type Known = { path: string; size: number };
/** What became of our grab. */
type Located = { at: 'here'; id: string; on: Array<number | null>; client: string | null } | { at: 'imported'; id: string } | { at: 'not_ours'; ids: string[]; why: string } | { at: 'looking' } | { at: 'nowhere' };
/** A download of somebody else that Sonarr may put on E or on P. */
interface Rival {
  id: string | null;
  title: string;
  onE: boolean;
  onP: boolean;
  /** False: Sonarr matched it to no episode, so it may be for any of the season or the show. */
  placed: boolean;
  from: 'queue' | 'history' | 'client';
  /** No list has it, and none says that it is over. */
  unread?: true;
  ended?: WaitingDownload['ended'];
  /** Sonarr's name for its client. */
  client?: string | null;
}
type Holds = 'old' | 'new' | 'none' | 'other';
interface MarkWanted {
  mark: ManualImportQuality;
  propers: string | null;
}
/** About the mark, for staff: one sentence for the reason, and what to do about it for the report. */
interface MarkNote {
  reason: string;
  lines: string[];
  /** Which of the two files keeps its mark. */
  kept: { old: boolean; fresh: boolean };
}

const RUNNING = new Set(['queued', 'started']);
const running = (c: ArrCommandStatus) => RUNNING.has(c.status.toLowerCase());
const imports = (cs: readonly ArrCommandStatus[]) => cs.some((c) => c.name === 'ManualImport' && running(c));
const REFRESH = 'RefreshMonitoredDownloads';
const IMPORT_FINISHED = 'ProcessMonitoredDownloads';
/** Commands that can put a finished download on an episode. */
const IMPORTS = new Set([IMPORT_FINISHED, 'ManualImport', 'DownloadedEpisodesScan']);
/** Commands that move, scan or re-link a show's files. The housekeeping drops the record of every file without an episode. */
const FILE_COMMANDS = new Set(['Housekeeping', 'ManualImport', 'ProcessMonitoredDownloads', 'RescanSeries', 'RefreshSeries', 'RenameFiles', 'RenameSeries', 'MoveSeries', 'BulkMoveSeries', 'DownloadedEpisodesScan']);
/** Is one of them queued or running for this series, or for every series? */
export function seriesIsBusy(commands: readonly ArrCommandStatus[], seriesId: number): boolean {
  return commands.some((c) => {
    if (!FILE_COMMANDS.has(c.name) || !running(c)) return false;
    if (c.name === 'ManualImport') return true;
    const ids = [...(c.body?.seriesIds ?? []), ...(c.body?.seriesId ? [c.body.seriesId] : [])];
    return ids.length === 0 || ids.includes(seriesId);
  });
}

/**
 * Called when a download of ours is gone. A round of Sonarr's that read the client before it still imports the job. So wait for
 * the refresh that is running now, for the imports that are queued or running now, and, once that refresh has ended, for the
 * import it queued. It does that before it ends, or leaves it to one that is still queued or running, so there is no moment
 * between the two. A later round does not find the job, so a Sonarr that is always busy holds nobody up. What the episode
 * holds is read after this. `poll` asks again until it is true, or gives up with false.
 */
export function sonarrRoundOver(list: () => Promise<ArrCommandStatus[]>, poll: (ready: () => Promise<boolean>) => Promise<boolean>): Promise<boolean> {
  let first: { refresh: boolean } | null = null;
  let ids = new Set<number>();
  return poll(async () => {
    const now = (await list()).filter(running);
    if (first === null) {
      const refreshes = now.filter((c) => c.name === REFRESH && c.status.toLowerCase() === 'started');
      first = { refresh: refreshes.length > 0 };
      ids = new Set([...refreshes, ...now.filter((c) => IMPORTS.has(c.name))].map((c) => c.id));
    }
    if (now.some((c) => ids.has(c.id))) return false;
    if (!first.refresh) return true;
    first.refresh = false;
    ids = new Set(now.filter((c) => c.name === IMPORT_FINISHED).map((c) => c.id));
    return ids.size === 0;
  });
}
const THIRD_FILE = 'During the exchange the two episodes held something else than the two files. This run deleted nothing.';
/** The calls that take a download out. */
const REMOVALS = new Set(['remove_download', 'remove_job', 'clear_queue']);
const ROUND_BUSY = 'a round of Sonarr that is still running';

/** What the rule about taking a mark off reads, and how it waits. */
export interface UnmarkReads {
  db?: DbClient;
  sonarr: Pick<ArrClientBundle['read']['sonarr'], 'getQueueAll' | 'listCommands' | 'getSeriesReleaseHistory'>;
  /** The jobs of the download clients that these grabs named (`jobsOfGrabs`). */
  jobs: (grabs: readonly EpisodeFixCall[]) => Promise<FixJob[]>;
  poll: (ready: () => Promise<boolean>) => Promise<boolean>;
  /** The file as it is now, when the caller found it another way than by what the run saved. */
  also?: SameFile;
}
/**
 * Downloads that Sonarr can import over the old file of this run once it has no mark: any with the name of a release that this run or
 * another one about the same file or episode sent for. A run takes out only what it can prove to be its own, and a retry has a new id.
 */
export async function downloadsUnderMark({ db, sonarr, jobs, also }: UnmarkReads, run: EpisodeFixRunRow): Promise<string[]> {
  const attempts = await attemptsOnSameFile({ db, run, also });
  const grabs = attempts.flatMap((a) => lastCall(a, 'grab') ?? []);
  if (grabs.length === 0) return [];
  const shows = [run.seriesId, ...(await stagingShowsOfRuns(db, run.seriesId))];
  const [queue, list, ...history] = await Promise.all([sonarr.getQueueAll(), jobs(grabs), ...shows.map((id) => historyOf(sonarr, id, id === run.seriesId))]);
  return downloadsOfGrabs(attempts, queue, list, history.flat());
}
/** Of those, the ones that a run sent for or that came back since. One that was there before every grab is somebody else's, and is asked for as such (`whatMayLand`). */
export async function copiesOfFixes(reads: UnmarkReads, run: EpisodeFixRunRow): Promise<string[]> {
  const left = await downloadsUnderMark(reads, run);
  if (left.length === 0) return left;
  const grabs = (await attemptsOnSameFile({ db: reads.db, run })).flatMap((a) => lastCall(a, 'grab') ?? []);
  return left.filter((id) => !grabs.every((g) => wereThere(g).includes(id)));
}
/** The ids that were there right before a grab: Sonarr's queue for the show, and the client's jobs of that name. */
const wereThere = (grab: EpisodeFixCall | null): string[] => (grab?.intent.queued as string[] | undefined) ?? [];
/**
 * THE RULE FOR TAKING A MARK OFF, for the engine and for staff alike. No download is there; the round of Sonarr's that may have seen one is
 * over; nothing works on the show's files, because a scan writes back what it read before; and, read last of all, there is still no
 * download. `file` is read in between, so that the caller writes to what is there now. An error of a read goes through: then nobody
 * knows, and the mark stays.
 */
export async function beforeUnmark<T>(reads: UnmarkReads, run: EpisodeFixRunRow, file: () => Promise<T>): Promise<{ wait: string } | { left: string[]; file: T }> {
  const list = () => reads.sonarr.listCommands();
  const before = await downloadsUnderMark(reads, run);
  if (before.length === 0 && !(await sonarrRoundOver(list, reads.poll))) return { wait: ROUND_BUSY };
  if (!(await reads.poll(async () => !seriesIsBusy(await list(), run.seriesId)))) return { wait: FILES_BUSY };
  const now = await file();
  return { file: now, left: before.length > 0 ? before : await downloadsUnderMark(reads, run) };
}

/** What the sides hold, for a call's result. */
const seen = ({ e, p, s }: Sides) => {
  const what = (x: Side) => (x.file ? { path: x.file.path, size: x.file.size } : x.kind);
  return { e: what(e), p: what(p), ...(s ? { s: what(s) } : {}) };
};
/** The history of one show. The Staging Show can have left Sonarr, and then there is none. */
async function historyOf(sonarr: Pick<ArrClientBundle['read']['sonarr'], 'getSeriesReleaseHistory'>, seriesId: number, must: boolean, signal?: AbortSignal): Promise<ArrReleaseHistoryRecord[]> {
  try {
    return await sonarr.getSeriesReleaseHistory(seriesId, signal);
  } catch (err) {
    if (!must && err instanceof ArrHttpError && err.status === 404) return [];
    throw err;
  }
}
const same = (f: Pick<FileOnDisk, 'path' | 'size'>, k: Known | null) => k !== null && f.path === k.path && f.size === k.size;
const calls = (a: EpisodeFixAttemptRow, kind: string) => a.calls.filter((c) => c.kind === kind);
const lastCall = (a: EpisodeFixAttemptRow, kind: string): EpisodeFixCall | null => calls(a, kind).at(-1) ?? null;
/** The client that a grab named, by its address. Sonarr's settings and the show's tags may have changed since. */
function clientOfGrab(clients: readonly FixDownloadClient[], grab: EpisodeFixCall | null): FixDownloadClient {
  const named = grab?.intent.client as { name?: string; at?: string } | undefined;
  const client = named?.at === undefined ? clients[0] : clients.find((c) => fixClientAt(c.address) === named.at);
  if (!client) throw noAnswer(`this app has no key for "${named?.name ?? 'the client'}", or its address has changed. The download of this Fix went there`);
  return client;
}
/** The jobs of every client that one of these grabs named. All of them have to answer. */
export async function jobsOfGrabs(clients: readonly FixDownloadClient[], grabs: readonly EpisodeFixCall[]): Promise<FixJob[]> {
  return (await Promise.all([...new Set(grabs.map((g) => clientOfGrab(clients, g)))].map((c) => c.jobs()))).flat();
}
/** Will the client be fetching this job for at least so long? No, when that is not certain. */
function fetchesFor({ left }: FixJob, ms: number): boolean {
  if (!left) return false;
  return ((left.mb - REPAIR_PART * left.ofMb) / Math.max(left.mbPerSecond, FAST_MB_PER_SECOND)) * 1000 >= ms;
}
/** An error as it is stored and shown: without the addresses of our own services. */
export function episodeFixErrorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e))
    .replace(/\bhttps?:\/\/[^\s/"'),]+/gi, '')
    .replace(/\b[\w-]+(?:\.[\w-]+)*\.svc\b(?:\.[\w-]+)*(?::\d+)?/gi, '(address)')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '(address)');
}
const ENGINE_OFF = 'the engine is off';
const STAGING_OFF = 'the staging show is off';
const STAGING_IN_USE = 'the staging show, which another Fix is using';
const STAGING_GONE = 'Nothing was downloaded: the staging show or its episodes are no longer in Sonarr.';
const SAFE_COPY_GONE = 'The safe copy of the old file is not on the staging show any more. The old file is still on the episode.';
const DOWNLOAD_STOPPED = 'Nothing was downloaded: another copy of this episode was found, and its download has stopped. A person has to get it going again or remove it.';
const LONG_AFTER_ALL = 'The current file is far too long for this show, and so was another copy that was tried. The episode may really be that long, so no shorter one was put in its place. A person has to look at it.';
const WRONG_SHOW = 'Nothing was downloaded: nearly every file of this show belongs to another show, so one new episode would only mix the two. A person has to put the whole show right.';
/** The file is far too long, and only a person can say that the episode is not. */
const TOO_LONG: ReadonlySet<unknown> = new Set<FixDiagnosis['cause']>(['much_longer_than_the_others', 'another_show_of_the_same_name']);
const NOT_ONLY_OURS = "Nothing was downloaded: a stuck download in Sonarr's queue may also hold other episodes. A person has to sort it out.";
const REDOWNLOAD_ON = "Sonarr's own \"Redownload Failed\" is on, so a copy we turn away would make Sonarr search for the spare episode.";
const NO_MARK = "The best entry of this show's quality profile is a group, or there is none, so the current file cannot be marked, and nothing would keep it safe from the download.";
/**
 * Sonarr does not hold these back while an import runs (CommandQueue: only commands that need the disk wait for each other), and each of them
 * drops the record of a file without an episode, which a file that is being linked is for a moment. So no command is sent when Sonarr
 * is about to start one by itself, or is late with it: 30 seconds after its own start it starts whatever is overdue.
 */
const BESIDE_AN_IMPORT = new Set(['Housekeeping', 'RefreshSeries', 'RescanSeries']);
const FIX_TASK_SOON_MS = 2 * 60_000;
const TASKS_NOT_THERE = 'Sonarr to have its schedule, which it does not have yet right after its start';
const TASK_SOON = "one of Sonarr's own tasks that is about to start and works on every show's files";
const FILES_BUSY = "a scan, refresh or import of the show's files";
/** The staff command that takes a mark off (repair-guide.ts). */
const UNMARK = (runId: string, fileId?: number) => `repair-guide.ts fix-unmark --run ${runId}${fileId === undefined ? '' : ` --file ${fileId}`} --apply.`;
const SPARE_GETS_FREE = 'the spare episode, which another Fix of this show has just used';
const NOT_ON_SPARE = 'Sonarr did not record the download on the spare episode, so nothing would have held it back.';
const finished = (r: ArrQueueRecordBase) => queueRecordState(r) === 'stuck' || (r.status ?? '').toLowerCase() === 'completed';

// ---------------------------------------------------------------------------------------------------------------------
// One pass
// ---------------------------------------------------------------------------------------------------------------------

/** ADR-130: is the engine on? Off: no run starts, and nothing is written to Sonarr for the runs that are open. */
export async function episodeFixEngineOn(db?: DbClient): Promise<boolean> {
  return (await getAppSetting(db, 'episode_fix_engine')) === true;
}

/**
 * Audited write of that switch. Off sends nothing forward: no grab, staging import, exchange or delete of an old file. An
 * open run stays where it is, no file is lost, and it goes on when the switch is on again (`listPausedEpisodeFixRuns`).
 */
export function setEpisodeFixEngine(input: { db?: DbClient; on: boolean; actorId: string | null }) {
  return setAppSetting({ db: input.db, key: 'episode_fix_engine', value: input.on, actorId: input.actorId });
}

/** What keeps this run from going forward: the engine's switch, or for one on the Staging Show that one's own. Null: nothing. */
export async function episodeFixHeldBy(db: DbClient | undefined, run: Pick<EpisodeFixRunRow, 'stagingSeriesId'>): Promise<string | null> {
  if (!(await episodeFixEngineOn(db))) return ENGINE_OFF;
  if (run.stagingSeriesId === null) return null;
  const show = await getFixStagingShow(db);
  return show.enabled && show.seriesId === run.stagingSeriesId ? null : STAGING_OFF;
}

/**
 * May this run go on while the switch is off? Only to take back or finish what was started: an ending that is decided or
 * asked for, its deadline before an exchange, a grab whose download has to be found, an exchange that is half done, and what
 * follows the old file's delete.
 */
export function episodeFixGoesOnWhileOff({ run, current }: Pick<EpisodeFixRunRecord, 'run' | 'current'>, now = new Date()): boolean {
  if (run.ending) return true;
  const exchanged = current !== null && calls(current, 'exchange').length > 0;
  if ((run.stopRequestedAt || now >= run.deadlineAt) && !exchanged) return true;
  if (run.state === 'grabbing') return current !== null && lastCall(current, 'grab') !== null;
  if (run.state === 'exchanging') return exchanged;
  // After a stop it looks whether a person has put the old file back. The delete stays held.
  return run.state === 'cleaning' && current !== null && (run.stopRequestedAt !== null || calls(current, 'delete_old').some((c) => c.result?.gone === true));
}

/**
 * Does this open run wait for the switch? Two more do than the ones that stand still. They look at the files on every pass, but
 * what is left for them to do is held: to exchange again after a scan undid the exchange, and to delete the old file.
 */
export function episodeFixWaitsForSwitch(rec: Pick<EpisodeFixRunRecord, 'run' | 'current'>, now = new Date()): boolean {
  if (!episodeFixGoesOnWhileOff(rec, now)) return true;
  const { run, current } = rec;
  if (run.ending || current === null) return false;
  if (run.state === 'cleaning') return !calls(current, 'delete_old').some((c) => c.result?.gone === true);
  if (run.state !== 'exchanging' || run.stopRequestedAt) return false;
  const last = current.calls.filter((c) => ['exchange', 'undo', 'look', 'rescan'].includes(c.kind)).at(-1);
  const is = (side: unknown, word: Holds, path: string | null) => side === word || (side as { path?: unknown } | null | undefined)?.path === path;
  return is(last?.result?.e, 'old', run.oldPath) && is(last?.result?.p, 'new', current.stagedPath);
}

/** An open run that the switch holds. Its download stays hidden from Activity and the janitor, so somebody has to be told. */
export interface PausedEpisodeFixRun {
  runId: string;
  state: string;
  episode: string;
  release: string | null;
  downloadId: string | null;
}
/** The runs that wait for the switch. Empty while it is on, but for one on the Staging Show, which has a switch of its own. */
export async function listPausedEpisodeFixRuns(db?: DbClient, now = new Date()): Promise<PausedEpisodeFixRun[]> {
  const on = await episodeFixEngineOn(db);
  const open: EpisodeFixRunRow[] = [];
  for (const r of await listEpisodeFixRuns({ db, openOnly: true, limit: 1000 })) if (!on || (await episodeFixHeldBy(db, r)) !== null) open.push(r);
  const records = await Promise.all(open.map((r) => readEpisodeFixRun({ db, runId: r.id })));
  return records
    .filter((r) => r.run.finishedAt === null && episodeFixWaitsForSwitch(r, now))
    .map(({ run, fix, current }) => ({ runId: run.id, state: run.state, episode: fix.targetLabel ?? `episode ${run.leadEpisodeId}`, release: current?.releaseTitle ?? null, downloadId: current?.downloadId ?? null }));
}

/** Staff were told that the exchange has left the episode without a file, and the run is still at it. */
const toldOfNoFile = (r: EpisodeFixRunRow) => r.finishedAt === null && r.stagingSeriesId !== null && r.state === 'exchanging' && r.report !== null;
/** A run that a person has to look at: DESIGN-055 D-16 decision 15. */
export interface EpisodeFixRunForAPerson {
  runId: string;
  show: string;
  episode: string;
  state: string;
  /**
   * `overdue`: still open an hour after its deadline, and not because of the switch, or its exchange has left the episode without a file for 45 minutes. `held`: because of the switch, a day after its
   * deadline. That is always a run that has exchanged its files: any other one ends then, also while the switch is off. The rest:
   * `EpisodeFixLeftover`.
   */
  why: Array<'overdue' | 'held' | EpisodeFixLeftover>;
  /** The deadline of an open run, the end of an ended one. */
  since: string;
}
/**
 * The runs that need a person, read from the database, so that a run whose passes all break off and one that no pass takes up are
 * there too. An open run that the switch holds is there after a day. An ended one is there whatever the switch says, until staff close it.
 */
export async function listEpisodeFixRunsForAPerson(db?: DbClient, now = new Date()): Promise<EpisodeFixRunForAPerson[]> {
  const late = (await listEpisodeFixRuns({ db, openOnly: true, limit: 1000 })).filter((r) => now.getTime() - r.deadlineAt.getTime() >= FIX_OVERDUE_TELL_MS || toldOfNoFile(r));
  const ended = await listEpisodeFixRunsLeftForAPerson(db);
  if (late.length + ended.length === 0) return [];
  const shows = new Map(
    (await resolveDb(db).select({ id: mediaItems.id, title: mediaItems.title }).from(mediaItems).where(inArray(mediaItems.id, [...late, ...ended].map((r) => r.mediaItemId)))).map((m) => [m.id, m.title]),
  );
  const found: EpisodeFixRunForAPerson[] = [];
  for (const { id } of [...late, ...ended]) {
    const rec = await readEpisodeFixRun({ db, runId: id });
    const { run, fix } = rec;
    // Read again: a pass may have ended it since.
    const held = (await episodeFixHeldBy(db, run)) !== null && episodeFixWaitsForSwitch(rec, now);
    const open = !held ? (['overdue'] as const) : now.getTime() - run.deadlineAt.getTime() >= FIX_HELD_TELL_MS ? (['held'] as const) : [];
    const why = run.finishedAt === null ? open : leftForAPerson(run);
    if (why.length === 0) continue;
    found.push({ runId: id, show: shows.get(run.mediaItemId) ?? 'a show', episode: fix.targetLabel ?? `episode ${run.leadEpisodeId}`, state: run.state, why: [...why], since: (run.finishedAt ?? (toldOfNoFile(run) ? run.stateAt : run.deadlineAt)).toISOString() });
  }
  return found;
}

/** The attempts since the last one that was not refused, the newest first. One that Sonarr had forgotten says nothing about the indexer. */
function refusedInARow(attempts: readonly EpisodeFixAttemptRow[]): EpisodeFixAttemptRow[] {
  const lately = attempts.filter((a) => !fixReleaseForgotten(a)).reverse();
  const other = lately.findIndex((a) => !fixReleaseRefused(a));
  return other < 0 ? lately : lately.slice(0, other);
}
/** An hour after this refusal. By its answer, so that it is not before Sonarr uses the indexer again. */
const hourAfter = (a: EpisodeFixAttemptRow) => {
  const grab = lastCall(a, 'grab')!;
  return new Date(new Date(grab.resultAt ?? grab.at).getTime() + FIX_REFUSED_WAIT_MS);
};
/** Somebody else's download that the run waited for when it was last looked at. */
const waitedFor = (run: EpisodeFixRunRecord['run']) => (run.diagnosis as { waitsFor?: string }).waitsFor ?? null;
/** When the one more search of this run is due, or was: it is asked for once, and written down before the run waits for it. */
const searchAgainAt = (run: EpisodeFixRunRecord['run']) => (run.diagnosis as { searchAgainAt?: string }).searchAgainAt ?? null;
const ONE_MORE_SEARCH = (until: string) => `an hour to pass after a refused release, until ${until}, for one more search`;
/** What a run that chooses a release waits for because of refused ones, if anything. */
function waitsAfterRefusal({ run, attempts }: Pick<EpisodeFixRunRecord, 'run' | 'attempts'>, now: Date): string | null {
  const again = searchAgainAt(run);
  if (again && now < new Date(again)) return ONE_MORE_SEARCH(again);
  const row = refusedInARow(attempts);
  if (row.length < FIX_REFUSALS_IN_A_ROW || now >= hourAfter(row[0]!)) return null;
  return `an hour to pass after ${row.length} refused releases in a row, until ${hourAfter(row[0]!).toISOString()}`;
}

/** Does the file being replaced have the mark, as far as this app has written down? What Sonarr says is read before each use. */
export function episodeFixIsMarked({ keepMark }: Pick<EpisodeFixRunRow, 'keepMark'>): boolean {
  const last = keepMark?.calls.at(-1);
  return last !== undefined && !(last.kind === 'unmark' ? last.result?.off === true : last.result?.on === false);
}
/** Downloads, by id, with the name of a release that one of these attempts sent for. Not one that Sonarr is through with. */
export function downloadsOfGrabs(attempts: readonly EpisodeFixAttemptRow[], queue: readonly ArrQueueRecordBase[], jobs: readonly FixJob[], history: readonly ArrReleaseHistoryRecord[]): string[] {
  const names = new Set(attempts.filter((a) => lastCall(a, 'grab')).map((a) => a.normalizedTitle));
  const found = [...queue.map((q) => ({ id: q.downloadId ?? null, name: q.title ?? '' })), ...jobs].filter((j) => names.has(normalizeReleaseName(j.name)) && !(j.id && importedWhole(history, j.id)));
  return [...new Set(found.map((j) => j.id ?? j.name))];
}
/** A quality as staff read it, with the version and real count when they are not the usual ones. */
export function qualityText(q: Record<string, unknown> | ManualImportQuality): string {
  const { quality, revision } = q as Partial<ManualImportQuality>;
  const [version, real] = [revision?.version ?? 1, revision?.real ?? 0];
  return `${quality?.name ?? 'unknown'}${version !== 1 || real !== 0 ? `, version ${version}, real ${real}` : ''}`;
}

/** The same for a run with the Staging Show, where it differs. */
function nextWithShow(run: EpisodeFixRunRow, done: (kind: string) => boolean): string | null {
  switch (run.state) {
    case 'choosing':
      return run.safeCopy?.file ? null : 'copy the current file to the staging show and read that copy back. The episode does not change';
    case 'grabbing':
      return done('grab') ? null : 'send the grab for the staging show';
    case 'staging':
      return done('stage') ? 'read what the import put on the staging show' : "scan the staging show's folder, then import the copy there";
    case 'checking':
      return 'check the copy on the staging show; no file changes';
    case 'rejecting':
      return 'remove the copy on the staging show and its download';
    case 'exchanging':
      return done('exchange')
        ? 'read what the last command did: then the new file gets its mark, or an empty episode gets the new file once more, or the old one back from its safe copy'
        : 'THE EXCHANGE: Sonarr deletes the old file on the episode and moves the new one there. The safe copy of the old file stays on the staging show';
    case 'cleaning':
      return done('delete_old') ? null : 'THE DELETE: scan both shows, read all three places once more, and delete the safe copy of the old file';
    default:
      return null;
  }
}

/** What the run does next, in words, for the person who watches it with `--max-steps=1`. */
export function episodeFixNextStep({ run, current: a, attempts }: Pick<EpisodeFixRunRecord, 'run' | 'current' | 'attempts'>, now = new Date()): string {
  if (run.finishedAt) return 'nothing: the run has ended';
  if (run.ending) return `take the run's own download and copy out, ${episodeFixIsMarked(run) && run.ending.state !== 'needs_staff' ? 'then the mark off the old file, ' : ''}and end`;
  const done = (kind: string) => a !== null && calls(a, kind).length > 0;
  const withShow = run.stagingSeriesId === null ? null : nextWithShow(run, done);
  if (withShow) return withShow;
  switch (run.state) {
    case 'diagnosing':
      return 'read what is wrong with the file';
    case 'choosing': {
      const waits = waitsAfterRefusal({ run, attempts }, now);
      return waits ? `wait for ${waits}` : `search for a release and choose one${episodeFixIsMarked(run) ? '' : ', and mark the current file in Sonarr so that nothing is imported over it'}`;
    }
    case 'grabbing':
      return done('grab') ? 'read back where the grab went' : 'send the grab for the spare episode';
    case 'downloading':
      return 'look at the download';
    case 'staging':
      return done('stage') ? 'read what the import put on the spare episode' : "scan the show's folder, then import the copy onto the spare episode";
    case 'checking':
      return 'check the copy on the spare episode; no file changes';
    case 'rejecting':
      return 'remove the copy on the spare episode and its download';
    case 'exchanging':
      return done('exchange')
        ? 'read what the last command did: then the old file goes to the spare episode, or the command is sent once more. No file is deleted'
        : 'THE EXCHANGE: the new file goes to the episode, and in the next step the old one to the spare episode. No file is deleted';
    case 'cleaning':
      return a !== null && calls(a, 'delete_old').some((c) => c.result?.gone === true)
        ? 'give the new file its own quality back in Sonarr, rename it, look for subtitles and end'
        : 'THE DELETE: scan, read both episodes once more, and delete the old file from the disk';
    default:
      return run.state;
  }
}

/** Advance one run this worker owns. Throws only when the lease is lost or the database fails. */
export async function advanceEpisodeFixRun(deps: EpisodeFixEngineDeps, runId: string): Promise<EpisodeFixPassResult> {
  const pass = new Pass(deps, runId);
  let result: EpisodeFixPassResult;
  try {
    result = await advanceSteps(deps, runId, pass);
  } catch (err) {
    // Nobody reads a run that breaks off on every pass, so staff hear of it like of any other that does not end. A worker
    // that has lost the run cannot write to it (`owned`), so it tells nobody.
    await pass.tellWhenOverdue(`a person: each pass breaks off on an error of this app (${episodeFixErrorText(err)})`).catch(() => false);
    throw err;
  }
  return !result.ended && (await pass.tellWhenOverdue(result.waiting)) ? { ...result, overdue: true } : result;
}

async function advanceSteps(deps: EpisodeFixEngineDeps, runId: string, pass: Pass): Promise<EpisodeFixPassResult> {
  let steps = 0;
  for (;;) {
    const rec = await readEpisodeFixRun({ db: deps.db, runId });
    const result = (ended: boolean, waiting: string | null): EpisodeFixPassResult => ({ runId, state: rec.run.state, steps, ended, waiting });
    if (rec.run.finishedAt !== null) return result(true, null);
    const stays = await pass.stays(rec);
    if (steps >= (deps.maxSteps ?? STEPS_PER_PASS) && !stays) return result(false, 'stopped as asked, after its last step');
    const off = await episodeFixHeldBy(deps.db, rec.run);
    if (off !== null && !episodeFixGoesOnWhileOff(rec, pass.now())) return result(false, off);
    await pass.renew();
    let step: Step;
    try {
      step = await pass.advance(rec);
    } catch (err) {
      if (err instanceof EpisodeFixHeldBackError) {
        const held = await episodeFixHeldBy(deps.db, rec.run);
        if (held !== null) return result(false, held);
        steps += 1;
        continue;
      }
      if (!isUpstream(err)) throw err;
      await pass.startAbsenceAgain();
      if (await pass.stays(await readEpisodeFixRun({ db: deps.db, runId }))) {
        await pass.lookAgainSoon();
        continue;
      }
      return result(false, episodeFixErrorText(err));
    }
    steps += 1;
    if (typeof step === 'object') {
      const now = await readEpisodeFixRun({ db: deps.db, runId });
      if (await pass.stays(now)) {
        await pass.lookAgainSoon();
        continue;
      }
      return { runId, state: now.run.state, steps, ended: false, waiting: step.wait };
    }
  }
}

/** One request to Sonarr or the client that is given up after `ms`, the client's own second tries and the body included. */
async function within<T>(ms: number, path: string, read: (signal: AbortSignal) => Promise<T>, method = 'GET'): Promise<T> {
  const limit = new AbortController();
  const late = new ArrTimeoutError(method, path, Math.max(0, ms));
  if (ms <= 0) throw late;
  const timer = setTimeout(() => limit.abort(late), ms);
  try {
    return await read(limit.signal);
  } finally {
    clearTimeout(timer);
  }
}
const noAnswer = (why: string) => Object.assign(new Error(`the download client did not answer: ${why}`), { code: 'FIX_DOWNLOAD_CLIENT' });
const isClientSilent = (err: unknown): boolean => (err as { code?: unknown } | null)?.code === 'FIX_DOWNLOAD_CLIENT';
/** A read of a download client. Any error of it counts as one that did not answer. */
async function fromClient<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    throw (err as { code?: unknown } | null)?.code === 'FIX_DOWNLOAD_CLIENT' ? err : noAnswer(episodeFixErrorText(err));
  }
}
/** Sonarr, the download client or Bazarr did not answer, or answered with an error. */
function isUpstream(err: unknown): boolean {
  // fetch reports a refused or dropped connection as a TypeError, which the *arr client passes on as it is.
  if (err instanceof TypeError && err.message === 'fetch failed') return true;
  if (err instanceof DownloadsHttpError) return true;
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (code.startsWith('ARR_') || code === 'FIX_DOWNLOAD_CLIENT');
}

export interface EpisodeFixWorkerResult {
  /** The setting is off: only what `episodeFixGoesOnWhileOff` allows was done. */
  off: boolean;
  /** What waits for the switch after this pass. */
  paused: PausedEpisodeFixRun[];
  passes: EpisodeFixPassResult[];
  /** Runs whose pass broke off on an error of our own. The next pass takes them up again. */
  failed: Array<{ runId: string; error: string }>;
  /** Why the runs that need a person could not be read. The passes went on, but the job has to fail, or nobody would know. */
  tellError: string | null;
}

/** So many runs are worked on side by side. Each is of another series, with a lease of its own. */
export const FIX_RUNS_AT_ONCE = 4;
/** While a slow pass goes on, the others are looked at again this often. */
export const FIX_LOOK_AGAIN_MS = MINUTE;

/**
 * Every open run once, oldest first; of one series only the oldest. One pass can take 30 minutes, so up to four runs are
 * worked on side by side. For as long as one of them is still at work the others get their next pass here too, and new runs
 * their first: the next start of the job may be waiting for this one to end. That stops after the time of one pass, and a first
 * pass begins only within the time of two, so the job ends. Not so with `maxSteps`: then each run gets just what was asked for.
 */
export async function advanceEpisodeFixRuns(deps: EpisodeFixEngineDeps): Promise<EpisodeFixWorkerResult> {
  const off = !(await episodeFixEngineOn(deps.db));
  // The last pass of each run counts. An error of our own is kept, also when a later pass went well.
  const passes = new Map<string, EpisodeFixPassResult>();
  const failed = new Map<string, EpisodeFixWorkerResult['failed'][number]>();
  const active = new Map<string, Promise<void>>();
  const lookAgainMs = deps.lookAgainMs ?? FIX_LOOK_AGAIN_MS;
  const started = Date.now();
  const passMs = deps.passMs ?? FIX_PASS_MS;
  const mayRepeat = () => deps.maxSteps === undefined && Date.now() - started < passMs;
  /** A run that had no pass here yet may still get one for as long again. Then nothing new begins, so that the job has an end. */
  const mayBegin = () => deps.maxSteps !== undefined || Date.now() - started < 2 * passMs;
  const told = new Map<string, string>();
  let tellError: string | null = null;
  /** The runs that need a person, each once here for each reason, or `again`. Never rejects: an alert that cannot be read must not stop a repair. */
  const tell = async (which: (r: EpisodeFixRunForAPerson) => boolean = () => true, again = false) => {
    if (!deps.onNeedsPerson) return;
    try {
      for (const r of await listEpisodeFixRunsForAPerson(deps.db, deps.now?.())) {
        if (!which(r) || (!again && told.get(r.runId) === r.why.join())) continue;
        told.set(r.runId, r.why.join());
        deps.onNeedsPerson(r);
      }
    } catch (err) {
      tellError = episodeFixErrorText(err);
    }
  };
  /** When each run had its last pass here, by this machine's own clock. */
  const rested = new Map<string, number>();
  // Never rejects: an error of one run must not end the others in the middle of a write. A lease that cannot be given back runs out.
  const work = async (runId: string) => {
    const broke = (err: unknown) => void failed.set(runId, { runId, error: episodeFixErrorText(err) });
    await advanceEpisodeFixRun(deps, runId).then((pass) => passes.set(runId, pass), broke);
    rested.set(runId, Date.now());
    await (async () => releaseEpisodeFixLease({ db: deps.db, runId, owner: deps.owner }))().catch(broke);
    await tell((r) => r.runId === runId);
    active.delete(runId);
  };
  // A pass can take hours, and the alert looks back one hour. All of them, also one that is under way: it was past its end before.
  let telling = Promise.resolve();
  const again = setInterval(() => void (telling = telling.then(() => tell(undefined, true))), deps.tellAgainMs ?? FIX_TELL_AGAIN_MS);
  try {
    for (const f of await endRunsThatNeverBegan(deps)) failed.set(f.runId, f);
    // The ended ones first, because a pass can take long. An open one gets its pass before that, which may be the one that ends it.
    await tell((r) => !r.why.includes('overdue'));
    for (;;) {
      while (active.size < FIX_RUNS_AT_ONCE && mayBegin()) {
        const repeat = active.size > 0 && mayRepeat();
        const resting = [...rested].filter(([, at]) => !repeat || Date.now() - at < lookAgainMs).map(([id]) => id);
        const runId = await claimEpisodeFixRun({ db: deps.db, owner: deps.owner, except: new Set([...active.keys(), ...resting]), now: deps.now?.() });
        if (runId === null) break;
        active.set(runId, work(runId));
      }
      if (active.size === 0) break;
      let timer: NodeJS.Timeout | undefined;
      const later = mayRepeat() ? [new Promise<void>((r) => (timer = setTimeout(r, lookAgainMs)))] : [];
      await Promise.race([...active.values(), ...later]).finally(() => clearTimeout(timer));
    }
  } finally {
    // When a claim fails, the passes that are under way still end before the caller goes.
    await Promise.all(active.values());
    clearInterval(again);
    await telling;
  }
  // Also a run that no pass took up: another worker has it, or an older run of its show is in the way.
  await tell();
  return { off, passes: [...passes.values()], failed: [...failed.values()], tellError, paused: await listPausedEpisodeFixRuns(deps.db, deps.now?.()) };
}

/**
 * A run behind another one of its show gets no pass, so its own end is looked for here: a Stop, or its 24 hours. Without this it would wait for as
 * long as the other one does. An error with one of them does not keep the passes from beginning.
 */
async function endRunsThatNeverBegan(deps: EpisodeFixEngineDeps): Promise<EpisodeFixWorkerResult['failed']> {
  const now = deps.now?.() ?? new Date();
  const failed: EpisodeFixWorkerResult['failed'] = [];
  const first = new Map<number, string>();
  const open = (await listEpisodeFixRuns({ db: deps.db, openOnly: true, limit: 1000 })).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  for (const run of open) {
    const before = first.get(run.seriesId);
    if (before === undefined) {
      first.set(run.seriesId, run.id);
      continue;
    }
    if (run.stopRequestedAt === null && now < run.deadlineAt) continue;
    try {
      if (run.stopRequestedAt !== null) {
        await endUntouchedEpisodeFixRun({ db: deps.db, runId: run.id, now, state: 'stopped', reason: 'Stopped by a person before it had begun.', report: null });
        continue;
      }
      const { fix } = await readEpisodeFixRun({ db: deps.db, runId: run.id });
      const [item] = await resolveDb(deps.db).select({ title: mediaItems.title }).from(mediaItems).where(eq(mediaItems.id, run.mediaItemId));
      const episode = await deps.arr.read.sonarr.listEpisodes(run.seriesId).then(
        (all) => all.find((e) => e.id === run.leadEpisodeId) ?? null,
        (err: unknown) => {
          if (!isUpstream(err)) throw err;
          return undefined;
        },
      );
      const hasFile = episode === undefined ? undefined : episode !== null && episode.hasFile;
      const changed = hasFile !== undefined && !(hasFile && episode!.episodeFileId === run.oldFileId);
      const reason = `It waited for 24 hours for another Fix of the show (run ${before}) and never began. Nothing was downloaded.${changed ? ' The episode does not have the file any more that the Fix was to replace.' : ''}`;
      await endUntouchedEpisodeFixRun({
        db: deps.db,
        runId: run.id,
        now,
        state: changed ? 'superseded' : 'not_fixed',
        reason,
        hasFile,
        report: {
          title: `Fix needs a person: ${item?.title ?? 'a show'} ${fix.targetLabel ?? ''}`.trim(),
          body: [reason, '', `Started with: ${run.oldPath ?? 'no file'}${run.oldSize === null ? '' : ` (${run.oldSize} bytes)`}`, `Run ${run.id}`].join('\n'),
          ticket: fixNeverBeganTicket({ hasFile: changed ? undefined : hasFile }),
          season: run.seasonNumber,
          episode: Number(/S(\d+)E(\d+)/.exec(fix.targetLabel ?? '')?.[2] ?? 0),
        },
      });
    } catch (err) {
      failed.push({ runId: run.id, error: episodeFixErrorText(err) });
    }
  }
  return failed;
}

/** So long after another Fix of the show has ended, Sonarr may still list its download for the spare episode. */
export const FIX_SPARE_FREES_MS = 30 * MINUTE;

class Pass {
  private readonly sonarr;
  private readonly writes;
  /** When this worker last had its lease made longer, by the machine's own clock. */
  private heldFrom: number;
  private readonly until: number;
  /** After a command of the exchange: so long the pass goes on, past its own limits, until the episode is read back with a file on it. */
  private stayUntil = 0;
  /** Before the grab of this copy: the client Sonarr would choose for it now. */
  private sendsTo: { attemptId: string; client: FixDownloadClient } | null = null;
  /** When the grab of this pass came back, with an answer or without. */
  private grabBack: number | null = null;
  constructor(
    private readonly deps: EpisodeFixEngineDeps,
    private readonly runId: string,
  ) {
    this.sonarr = deps.arr.read.sonarr;
    this.writes = deps.arr.write.sonarr;
    this.heldFrom = this.ticks();
    this.until = this.now().getTime() + (deps.passMs ?? FIX_PASS_MS);
  }
  /** This run checks its copies on the Staging Show. Its reasons are written for a spare episode, so that word is put right in one place. */
  private onShow = false;
  private say(text: string): string {
    return this.onShow ? text.replaceAll('spare episode', 'staging show') : text;
  }

  /** After an exchange with the Staging Show, by this pass: has the episode no file, or can nobody see it? Null: it has one. Undefined: this pass did not get so far. */
  private bare: 'none' | 'unknown' | null | undefined;

  // ---- Small tools --------------------------------------------------------------------------------------------------

  now(): Date {
    return this.deps.now?.() ?? new Date();
  }
  private own() {
    return { db: this.deps.db, runId: this.runId, owner: this.deps.owner, now: this.now() };
  }
  async renew(): Promise<void> {
    await this.holding(() => renewEpisodeFixLease(this.own()));
  }
  private ticks(): number {
    return this.deps.ticks?.() ?? performance.now();
  }
  /** A write that makes the lease longer. It counts from before it was sent. */
  private async holding<T>(write: () => Promise<T>): Promise<T> {
    const from = this.ticks();
    const done = await write();
    this.heldFrom = from;
    return done;
  }
  /**
   * Everything that changes something in Sonarr goes through here. The process can stand still between its record and the call, for example on a node
   * that stops for minutes. After its lease another worker has the run and goes on from what it has read, and nobody expects a delete or a move of this
   * one any more. So the time is asked right before the call, with nothing in between that waits. It does not help for a call that is already on its way.
   */
  private get write() {
    if (this.ticks() - this.heldFrom > EPISODE_FIX_LEASE_MS - FIX_LEASE_SPARE_MS) throw new EpisodeFixLeaseLostError(`Fix run ${this.runId}: this worker stood still for too long, so nothing was sent`);
    return this.writes;
  }
  private since(at: Date | string): number {
    return this.now().getTime() - new Date(at).getTime();
  }
  /** `forward`: refused while the switch is off or after a Stop, checked together with saving the intent. */
  private begin(kind: string, intent: Record<string, unknown>, forward = false, fresh?: EpisodeFixKeepMark['fresh']) {
    return this.holding(() => beginEpisodeFixCall({ ...this.own(), kind, intent, forward, fresh }));
  }
  private beginSafe(kind: 'look' | 'save' | 'delete_safe', intent: Record<string, unknown>) {
    return this.holding(() => beginEpisodeFixSafeCall({ ...this.own(), kind, intent }));
  }
  private settle(callId: string, result: Record<string, unknown>) {
    return settleEpisodeFixCall({ ...this.own(), callId, result });
  }
  private patch(set: EpisodeFixAttemptPatch) {
    return patchEpisodeFixAttempt({ ...this.own(), set });
  }
  /** Something could not be read, so nobody knows whether our download was listed in the meantime. */
  async startAbsenceAgain(): Promise<void> {
    const { current } = await readEpisodeFixRun({ db: this.deps.db, runId: this.runId });
    if (current && (current.missingSince !== null || current.unlistedSince !== null)) await this.patch({ missingSince: null, unlistedSince: null });
  }
  /** Has an exchange with the Staging Show left the episode without a file for a while? By this pass, or by the last command that was read back. */
  private bareFor(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow | null): 'none' | 'unknown' | null {
    if (run.stagingSeriesId === null || run.state !== 'exchanging' || a === null) return null;
    const sent = a.calls.filter((c) => c.kind === 'exchange' || c.kind === 'undo');
    const last = sent.at(-1);
    if (!last || this.since(sent[0]!.at) < FIX_EMPTY_TELL_MS || this.since(run.stateAt) < FIX_EMPTY_TELL_MS) return null;
    return this.bare !== undefined ? this.bare : last.result === undefined ? 'unknown' : last.result.e === 'none' ? 'none' : null;
  }
  /** Is the run past its end, or its episode without a file? Then staff hear of it, once, with what it waits for and what of it is where. */
  async tellWhenOverdue(waiting: string | null): Promise<boolean> {
    const rec = await readEpisodeFixRun({ db: this.deps.db, runId: this.runId });
    const { run, current, fix } = rec;
    const bare = this.bareFor(run, current);
    if (run.finishedAt !== null || (bare === null && this.since(run.deadlineAt) < FIX_OVERDUE_TELL_MS)) return false;
    if (run.report !== null) return true;
    const [item] = await resolveDb(this.deps.db).select({ title: mediaItems.title }).from(mediaItems).where(eq(mediaItems.id, run.mediaItemId));
    const numbers = /S(\d+)E(\d+)/.exec(fix.targetLabel ?? '');
    const client = current && lastCall(current, 'grab')?.intent.client as { name?: string } | undefined;
    const removals = (current?.calls ?? []).filter((c) => REMOVALS.has(c.kind));
    // Sonarr and the client are asked in turn, and only one of them may say what is wrong.
    const refused = removals.at(-1)?.result?.gone === true ? null : ((removals.map((c) => c.result?.error).filter((e) => typeof e === 'string').at(-1) as string | undefined) ?? null);
    await tellStaffOfOpenEpisodeFixRun({
      ...this.own(),
      report: {
        title: `${bare === 'none' ? 'Fix has left an episode without a file for now' : bare ? 'Fix cannot see whether the episode has a file' : 'Fix is past its end'}: ${item?.title ?? 'a show'} ${fix.targetLabel ?? ''}`.trim(),
        body: [
          bare === null
            ? `This Fix should have ended by ${run.deadlineAt.toISOString()} and is still open. It goes on by itself once it can.`
            : `${bare === 'none' ? 'THE EPISODE HAS NO FILE just now' : 'Nobody can see just now whether the episode has a file'}. The exchange stopped half way. The run goes on by itself for two days and puts the new file or the old one on the episode once both folders can be read. Look whether Sonarr is up and can read its disk. Do not delete anything on the staging show.`,
          `It waits for: ${waiting ?? 'its next pass'}`,
          `Next step: ${episodeFixNextStep(rec, this.now())}`,
          ...(run.ending ? [`It will end as ${run.ending.state}: ${run.ending.reason}`] : []),
          '',
          `Started with: ${run.oldPath} (${run.oldSize} bytes)`,
          ...(current ? [`Release: ${current.releaseTitle}`] : []),
          ...(current?.downloadId ? [`Its download: ${current.downloadId} in ${client?.name ?? 'the download client'}. Activity and the clean-up leave it alone for as long as the run is open.`] : []),
          ...(refused ? [`The last error when its download was to be removed: ${refused.replace(/\.$/, '')}.`] : []),
          ...(current?.stagedPath ? [`Its copy was put at: ${current.stagedPath} (${current.stagedSize} bytes)`] : []),
          ...leftFolders(rec.attempts),
          ...(run.keepMark && episodeFixIsMarked(run) ? [`Its old file is marked in Sonarr as ${qualityText(run.keepMark.marks.at(-1)!)}, so that nothing is imported over it. Its own quality is ${qualityText(run.keepMark.original)}, and goes back when the run ends.`] : []),
          ...(run.safeCopy?.file ? [`The safe copy of the old file was put on the staging show: ${run.safeCopy.file.path} (${run.safeCopy.file.size} bytes)`] : []),
          ...(run.stagingSeriesId !== null && bare === null && current && calls(current, 'exchange').length > 0 ? ['The exchange has begun: Sonarr deletes the old file on the episode and moves the new one there, and the new one can have the mark too.'] : []),
          ...(run.stagingSeriesId === null && current && calls(current, 'exchange').length > 0 ? ['The exchange of the two files has begun: the old file can be on the spare episode or without a place in Sonarr now, and the new copy can have the mark too.'] : []),
          '',
          `Run ${run.id}`,
        ].join('\n'),
        ticket: fixOverdueTicket({ swapping: current !== null && calls(current, 'exchange').length > 0, bare }),
        season: run.seasonNumber,
        episode: Number(numbers?.[2] ?? 0),
      },
    });
    return true;
  }
  private async nextRelease(outcome: 'rejected' | 'failed' | 'abandoned', reason: string): Promise<Step> {
    await closeEpisodeFixAttempt({ ...this.own(), outcome, reason: this.say(reason) });
    return GO;
  }
  private async decide(state: EpisodeFixFinalState, reason: string, tellStaff = true, more: { longAfterAll?: true; otherLanguage?: true } = {}): Promise<Step> {
    await setEpisodeFixEnding({ ...this.own(), ending: { state, reason: this.say(reason), tellStaff, ...more } });
    return GO;
  }
  private async nap(times = 1): Promise<void> {
    await (this.deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(times * (this.deps.pollMs ?? POLL_MS));
    await this.renew();
  }
  private async poll(ready: () => Promise<boolean>): Promise<boolean> {
    for (;;) {
      if (await ready()) return true;
      if (this.now().getTime() >= Math.max(this.until, this.stayUntil)) return false;
      await this.nap();
    }
  }
  /**
   * Nobody has seen a file on the episode since the last command of the exchange. Then the pass does not end, whatever its limits are and
   * whatever cannot be read: the next one may be a long time off, and in that time Sonarr would import anything there. It gives up after
   * the time of one more pass, because the worker's job has to end.
   */
  async stays({ run, current }: Pick<EpisodeFixRunRecord, 'run' | 'current'>): Promise<boolean> {
    const last = run.state === 'exchanging' && !run.ending && !run.finishedAt ? current?.calls.filter((c) => ['exchange', 'park', 'undo'].includes(c.kind)).at(-1) : undefined;
    const open = last !== undefined && (last.result === undefined ? last.kind !== 'park' : last.result.e === 'none');
    if (!open) this.stayUntil = 0;
    else if (this.stayUntil === 0) this.stayUntil = this.now().getTime() + (this.deps.passMs ?? FIX_PASS_MS);
    return open && this.now().getTime() < this.stayUntil;
  }
  async lookAgainSoon(): Promise<void> {
    await this.nap(3);
  }
  /** Wait until no ManualImport is queued or running, a leftover from before a restart included. */
  private importsQuiet(): Promise<boolean> {
    return this.poll(async () => !imports(await this.sonarr.listCommands()));
  }
  /** Wait until nothing works on the show's files: no scan, refresh, rename or import. */
  private filesQuiet(run: EpisodeFixRunRow): Promise<boolean> {
    return this.poll(async () => !this.isBusy(await this.sonarr.listCommands(), run));
  }
  private isBusy(commands: readonly ArrCommandStatus[], run: EpisodeFixRunRow): boolean {
    return seriesIsBusy(commands, run.seriesId) || (run.stagingSeriesId !== null && seriesIsBusy(commands, run.stagingSeriesId));
  }
  /** Called right after a removal of ours (sonarrRoundOver). */
  private roundOver(): Promise<boolean> {
    return sonarrRoundOver(() => this.sonarr.listCommands(), (ready) => this.poll(ready));
  }
  /** Wait until no search is queued or running that can take a release for E or for P. What it took is read after this. */
  private searchesQuiet(run: EpisodeFixRunRow): Promise<boolean> {
    const at = {
      seriesId: run.seriesId,
      episodeIds: new Set([...run.episodeIds, ...run.stagingEpisodeIds]),
      seasons: new Set([run.seasonNumber, ...(run.stagingSeasonNumber === null ? [] : [run.stagingSeasonNumber])]),
    };
    const show = run.stagingSeriesId;
    // Of the Staging Show every search counts, whatever its season.
    const reaches = (c: ArrCommandStatus) =>
      searchReaches(c, at) || (show !== null && searchReaches(c, { seriesId: show, episodeIds: new Set([...run.stagingEpisodeIds, ...run.safeEpisodeIds]), seasons: new Set(c.body?.seasonNumber == null ? [] : [c.body.seasonNumber]) }));
    return this.poll(async () => !(await this.sonarr.listCommands()).some(reaches));
  }
  /** Wait for one command to end. Null: Sonarr no longer knows it, or the pass ran out of time. */
  private async commandEnd(id: number): Promise<string | null> {
    let status: string | null = null;
    await this.poll(async () => {
      try {
        const c = await this.sonarr.getCommand(id);
        status = running(c) ? null : c.status.toLowerCase();
        return !running(c);
      } catch (err) {
        if (err instanceof ArrHttpError && err.status === 404) return true;
        throw err;
      }
    });
    return status;
  }

  private async sides(run: EpisodeFixRunRow): Promise<Sides> {
    const read = async (seriesId: number) => {
      const [series, episodes, raw] = await Promise.all([this.sonarr.getSeriesById(seriesId), this.sonarr.listEpisodes(seriesId), this.sonarr.listEpisodeFileReleases(seriesId)]);
      const root = series.path.replace(/[/\\]+$/, '');
      return { series, episodes, files: raw.map((f): FileOnDisk => ({ id: f.id, path: `${root}/${f.relativePath ?? ''}`, size: f.size ?? null, raw: f })) };
    };
    // The Staging Show can have left Sonarr. Then its episodes are gone, and the run goes on with what it knows of E.
    const [home, show] = await Promise.all([
      read(run.seriesId),
      run.stagingSeriesId === null
        ? null
        : read(run.stagingSeriesId).catch((err: unknown) => {
            if (err instanceof ArrHttpError && err.status === 404) return { episodes: [], files: [] };
            throw err;
          }),
    ]);
    const side = ({ episodes, files }: Pick<typeof home, 'episodes' | 'files'>, ids: readonly number[]): Side => {
      const eps = ids.map((id) => episodes.find((e) => e.id === id));
      if (ids.length === 0 || eps.some((e) => !e)) return { kind: 'gone', file: null };
      const held = new Set(eps.map((e) => (e!.hasFile && e!.episodeFileId ? e!.episodeFileId : 0)));
      if (held.size > 1) return { kind: 'mixed', file: null };
      const [id] = held;
      if (!id) return { kind: 'none', file: null };
      const file = files.find((f) => f.id === id);
      return file ? { kind: 'file', file } : { kind: 'dangling', file: null };
    };
    return { title: home.series.title, show: home.series, episodes: home.episodes, files: home.files, e: side(home, run.episodeIds), p: side(show ?? home, run.stagingEpisodeIds), s: show && side(show, run.safeEpisodeIds), spare: (show ?? home).files };
  }
  /** Sonarr's queue and history of the show, and of the Staging Show when the run uses it: the grab is recorded there. */
  private queueFor(run: EpisodeFixRunRow): Promise<SonarrQueueRecord[]> {
    return run.stagingSeriesId === null ? this.sonarr.getQueue(run.seriesId) : this.sonarr.getQueueOf([run.seriesId, run.stagingSeriesId]);
  }
  private async historyFor(run: EpisodeFixRunRow, signal?: AbortSignal, inSonarr = true): Promise<ArrReleaseHistoryRecord[]> {
    const [home, show] = await Promise.all([inSonarr ? this.sonarr.getSeriesReleaseHistory(run.seriesId, signal) : [], run.stagingSeriesId === null ? [] : historyOf(this.sonarr, run.stagingSeriesId, false, signal)]);
    return [...home, ...show];
  }

  private queueOf(records: readonly SonarrQueueRecord[], downloadId: string): SonarrQueueRecord[] {
    return records.filter((r) => r.downloadId === downloadId);
  }

  // ---- The step for each state --------------------------------------------------------------------------------------

  /** One step, or the end of the run when its show has left Sonarr: waiting for that would never end. */
  async advance(rec: EpisodeFixRunRecord): Promise<Step> {
    this.onShow = rec.run.stagingSeriesId !== null;
    try {
      const step = await this.step(rec);
      await this.noteWait(rec.run, step);
      return typeof step === 'object' ? { ...step, wait: this.say(step.wait) } : step;
    } catch (err) {
      if (!(err instanceof ArrHttpError) || err.status !== 404 || !(await this.showIsGone(rec.run.seriesId))) throw err;
      // Read again: this very step may have sent a grab.
      return this.endWithoutShow(await readEpisodeFixRun({ db: this.deps.db, runId: this.runId }));
    }
  }
  /** What a run waits for is written down when the wait begins, and goes when it is over: by its deadline the lists can show something else. */
  private async noteWait(before: EpisodeFixRunRow, step: Step): Promise<void> {
    const waits = typeof step === 'object' && step.other ? step.wait : null;
    if (before.ending || waits === waitedFor(before)) return;
    const { run } = await readEpisodeFixRun({ db: this.deps.db, runId: before.id });
    if (run.finishedAt || run.ending || waits === waitedFor(run)) return;
    const { waitsFor: _, ...diagnosis } = run.diagnosis as Record<string, unknown>;
    await patchEpisodeFixRun({ ...this.own(), set: { diagnosis: waits === null ? diagnosis : { ...diagnosis, waitsFor: waits } } });
  }
  private async showIsGone(seriesId: number): Promise<boolean> {
    try {
      await this.sonarr.getSeriesById(seriesId);
      return false;
    } catch (err) {
      if (err instanceof ArrHttpError && err.status === 404) return true;
      throw err;
    }
  }
  /** Our download may still be in the client, and goes first. What became of the files cannot be read any more. */
  private async endWithoutShow({ run, current }: EpisodeFixRunRecord): Promise<Step> {
    const why = 'The show is no longer in Sonarr, so what became of its files could not be read.';
    if (current && lastCall(current, 'grab')) {
      const left = await this.dropDownload(run, current, false);
      if (left) return left;
    }
    const exchanged = current !== null && calls(current, 'exchange').length > 0;
    await this.finish(run, exchanged ? 'needs_staff' : 'not_fixed', run.ending ? `${run.ending.reason} ${why}` : why, true, null);
    return 'done';
  }

  private async step(rec: EpisodeFixRunRecord): Promise<Step> {
    const { run, current } = rec;
    if (run.ending) return this.end(rec);
    // Once an exchange was sent the run finishes what it started; before that it can stop or run out of time.
    if (current === null || calls(current, 'exchange').length === 0) {
      if (run.stopRequestedAt) return this.decide('stopped', 'Stopped by a person.', false);
      if (!(OPEN_FIX_STATUSES as readonly string[]).includes(rec.fix.status)) return this.decide('stopped', `The Fix was closed (${rec.fix.status}).`, false);
      if (this.now() >= run.deadlineAt) {
        const waits = waitedFor(run);
        return this.decide('not_fixed', `It did not finish in its 24 hours.${waits ? ` It waited for ${waits}.` : ''}`);
      }
    } else if (this.since(run.stateAt) > FIX_CLEANING_MS && run.state !== 'cleaning' && run.state !== 'exchanging') {
      // Those two count for themselves: what they find has to be looked at first.
      return this.decide('needs_staff', "The two files were not exchanged, and the run's own copy could not be taken away in 24 hours.");
    }
    switch (run.state) {
      case 'diagnosing':
        return this.diagnosing(run);
      case 'choosing':
        return this.choosing(rec);
      case 'grabbing':
        return this.grabbing(run, current!);
      case 'downloading':
        return this.downloading(run, current!);
      case 'staging':
        return this.staging(run, current!);
      case 'checking':
        return this.checking(run, current!);
      case 'rejecting':
        return this.rejecting(run, current!);
      case 'exchanging':
        return this.exchanging(run, current!);
      case 'cleaning':
        return this.cleaning(run, current!);
      default:
        return this.decide('not_fixed', `This engine has no step for '${run.state}'.`);
    }
  }

  private old(run: EpisodeFixRunRow): Known & { id: number } {
    if (run.oldFileId === null || run.oldPath === null || run.oldSize === null) throw new Error(`Fix run ${run.id} records no old file`);
    return { id: run.oldFileId, path: run.oldPath, size: run.oldSize };
  }
  private staged(a: EpisodeFixAttemptRow): (Known & { id: number }) | null {
    return a.stagedFileId === null || a.stagedPath === null || a.stagedSize === null ? null : { id: a.stagedFileId, path: a.stagedPath, size: a.stagedSize };
  }
  /** Does E still hold the very file the run started from? */
  private unchanged(run: EpisodeFixRunRow, e: Side): boolean {
    const old = this.old(run);
    return e.kind === 'file' && e.file.id === old.id && same(e.file, old);
  }

  /** Is the safe copy where it was read back, whole? By its path and size: a scan can make its record again. */
  private isSafe(run: EpisodeFixRunRow, s: Side | null): s is Extract<Side, { kind: 'file' }> {
    return s?.kind === 'file' && run.safeCopy?.file != null && same(s.file, run.safeCopy.file);
  }

  private async diagnosing(run: EpisodeFixRunRow): Promise<Step> {
    const sides = await this.sides(run);
    if (sides.e.kind === 'gone') return this.decide('not_fixed', 'The episode is no longer in the series.');
    if (!this.unchanged(run, sides.e)) return this.decide('superseded', 'The file changed before anything was done.', false);
    const other = await this.othersFirst(run, false);
    if (other) return other;
    const plan = await this.plan(run, false);
    const refusal = this.refusal(plan);
    if (refusal === 'wait') return wait(plan.diagnosis.evidence.at(-1)?.finding ?? 'something is already on its way');
    if (refusal && (await this.spareGetsFree(run, plan))) return wait(SPARE_GETS_FREE);
    if (!refusal && plan.place.kind === 'show' && plan.place.inUseBy) return wait(STAGING_IN_USE);
    const diagnosis = { ...this.summary(plan), oldGrabId: await this.oldGrab(run) };
    if (refusal) {
      await patchEpisodeFixRun({ ...this.own(), set: { diagnosis } });
      return this.decide('not_fixed', refusal);
    }
    // The safe copy is the first thing the run does, so the show is taken before the search.
    if (plan.place.kind === 'show') return this.takeStagingShow(plan.place, diagnosis);
    await moveEpisodeFixRun({ ...this.own(), to: 'choosing', set: { diagnosis } });
    return GO;
  }
  private async takeStagingShow(place: Extract<EpisodeFixPlan['place'], { kind: 'show' }>, diagnosis?: Record<string, unknown>): Promise<Step> {
    try {
      await reserveStagingShow({ ...this.own(), seriesId: place.seriesId, folder: place.path, stagingEpisodeIds: place.episodes.map((x) => x.episodeId), safeEpisodeIds: place.safe.map((x) => x.episodeId), diagnosis });
      return GO;
    } catch (err) {
      if (err instanceof StagingShowInUseError) return wait(STAGING_IN_USE);
      throw err;
    }
  }

  private plan(run: EpisodeFixRunRow, search: boolean, tried?: { titles: string[]; guids: string[] }, mark?: ManualImportQuality): Promise<EpisodeFixPlan> {
    return planEpisodeFix({ isAnotherShow: run.diagnosis.cause === 'another_show_of_the_same_name', bestQualityId: mark?.quality.id, db: this.deps.db, arr: this.deps.arr, seerr: this.deps.seerr, mediaItemId: run.mediaItemId, episodeId: run.leadEpisodeId, search, tried, clientAddresses: this.deps.downloadClients.map((c) => c.address), exceptFixRequestId: run.fixRequestId, stagingRun: run, now: this.now() });
  }

  private summary({ diagnosis: d, couldNotTell }: EpisodeFixPlan): Record<string, unknown> {
    return { cause: d.cause, remedy: d.remedy, wrongContent: d.wrongContent, nameDisagrees: d.nameDisagrees, repeat: d.repeat, needsLanguages: d.needsLanguages, twins: d.twins, evidence: d.evidence, couldNotTell };
  }

  /** Why this plan ends the run before anything is downloaded; `wait` when something else has to finish first. */
  private refusal(plan: EpisodeFixPlan): string | 'wait' | null {
    const { diagnosis: d } = plan;
    if (d.remedy === 'wait') return 'wait';
    if (d.remedy !== 'replace') {
      const what: Record<Exclude<FixDiagnosis['remedy'], 'wait' | 'replace'>, string> = {
        import_check: 'a finished download is waiting for this episode, which is a person\'s to import for now',
        get_a_copy: 'the episode has no file, and this repair only replaces one',
        audio_preference: 'the file has the right sound and starts in another language, so a new file is not what it needs',
        subtitle_search: 'what is missing is subtitles, so a new file is not what it needs',
        staff: 'the current file may be the only copy of another episode',
      };
      if (d.cause === 'show_filed_wrong') return WRONG_SHOW;
      if (d.cause === 'download_stopped') return DOWNLOAD_STOPPED;
      if (d.cause === 'download_not_only_ours') return NOT_ONLY_OURS;
      return `Nothing was downloaded: ${what[d.remedy]}.`;
    }
    if ('why' in plan.downloadClient) return `Nothing was downloaded. ${plan.downloadClient.why}`;
    if (plan.settings.searchesAfterFailure) return `Nothing was downloaded: ${REDOWNLOAD_ON}`;
    if (plan.settings.mediaInfoOn === false) return 'Nothing was downloaded: Sonarr does not read media info, so a new copy could not be checked.';
    if (plan.place.kind === 'none') {
      if (plan.place.because === 'staging') return `Nothing was downloaded: ${plan.place.why}`;
      return 'Nothing was downloaded: this show has no spare episode where a new copy could be checked first.';
    }
    return null;
  }

  /** Is the only thing in the way that the spare episode was the last Fix's a moment ago? */
  private async spareGetsFree(run: EpisodeFixRunRow, plan: EpisodeFixPlan): Promise<boolean> {
    if (plan.diagnosis.remedy !== 'replace' || 'why' in plan.downloadClient || plan.place.kind !== 'none' || plan.place.because !== 'soon') return false;
    const [last] = await resolveDb(this.deps.db)
      .select({ at: episodeFixRuns.finishedAt })
      .from(episodeFixRuns)
      .where(and(eq(episodeFixRuns.seriesId, run.seriesId), gte(episodeFixRuns.finishedAt, new Date(this.now().getTime() - FIX_SPARE_FREES_MS))))
      .limit(1);
    return last !== undefined;
  }

  /** The grab the old file came from, when it was for exactly these episodes: the only kind that may be blocked. */
  private async oldGrab(run: EpisodeFixRunRow): Promise<number | null> {
    const history = await this.sonarr.getSeriesReleaseHistory(run.seriesId);
    const download = history.find((h) => h.fileId === run.oldFileId && h.downloadId !== null)?.downloadId;
    const grabs = history.filter((h) => h.downloadId === download && h.eventType.toLowerCase() === 'grabbed');
    if (!download || grabs.length === 0) return null;
    const named = parseReleaseName(grabs[0]!.sourceTitle ?? '');
    const forThese = new Set(grabs.map((g) => g.episodeId));
    const exactly = forThese.size === run.episodeIds.length && run.episodeIds.every((id) => forThese.has(id));
    return exactly && named.episodes.length === run.episodeIds.length ? Math.max(...grabs.map((g) => g.id)) : null;
  }

  private async choosing(rec: EpisodeFixRunRecord): Promise<Step> {
    const { run } = rec;
    const sides = await this.sides(run);
    if (!this.unchanged(run, sides.e)) return this.decide('superseded', 'The file changed while the next copy was chosen.', rec.attempts.length > 0 || run.stagingSeriesId !== null);
    if (run.stagingSeriesId !== null) {
      const left = await this.makeSafeCopy(run);
      if (left) return left;
    }
    const tried = await recentEpisodeFixAttempts({ db: this.deps.db, seriesId: run.seriesId, episodeIds: run.episodeIds, runId: run.id, now: this.now() });
    const copies = rec.attempts.filter(fixCopyTried);
    const grabbed = copies.length;
    const allSame = grabbed > 0 && copies.every((a) => (a.checks as Partial<CopyCheckResult>).sameAsCurrent === true);
    const spent =
      grabbed >= FIX_DOWNLOADS_PER_PRESS
        ? `${grabbed} copies were tried and none could be used.`
        : tried.downloads >= FIX_DOWNLOADS_PER_EPISODE
          ? `${tried.downloads} copies were already downloaded for this episode in 30 days.`
          : rec.attempts.length >= FIX_ATTEMPTS_PER_PRESS
            ? `${rec.attempts.length} releases were tried and none could be used.`
            : null;
    const foreign = (left: ReleaseChoice['dropped'] = []) =>
      copies.some((a) => (a.checks as Partial<CopyCheckResult>).failed?.some((f) => f.check === 'language')) || left.some((d) => d.why === 'another_language') ? { otherLanguage: true as const } : {};
    const everyCopy = allSame ? ' Every copy was the current file again, so the episode may be right already.' : '';
    // Another copy is far too long as well: the episode may really be that long, and a copy of the usual length only a part of it. Asked before
    // the limits, so that staff read it after the last copy too.
    if (TOO_LONG.has(run.diagnosis.cause) && tried.tooLong > 0) return this.decide('not_fixed', LONG_AFTER_ALL, true, { longAfterAll: true });
    if (spent) return this.decide('not_fixed', spent + everyCopy, true, foreign());
    const waits = waitsAfterRefusal(rec, this.now());
    if (waits) return wait(waits);
    // Before the search: that asks every indexer, and the next pass would ask them all again.
    const early = await this.othersFirst(run);
    if (early) return early;

    // With the Staging Show the old file never lies in the show's folder without a record, so its name does not matter.
    const mayUseShow = run.stagingSeriesId !== null || (run.stagingEpisodeIds.length === 0 && sides.episodes.every((x) => x.hasFile) && (await getFixStagingShow(this.deps.db)).enabled);
    const misnamed = mayUseShow ? null : await this.misnamed(this.old(run).path, sides, [run.episodeIds]);
    if (misnamed) {
      const e = sides.e.file!;
      const marked = isKeepMark(e.raw.quality) ? await qualityBeforeMark({ db: this.deps.db, seriesId: run.seriesId, file: { ...e, size: e.size ?? 0, quality: e.raw.quality } }) : null;
      const first = marked ? `First take the mark of an earlier Fix off it: ${UNMARK(marked.runId, e.id)} Then rename it in Sonarr,` : 'First rename it in Sonarr,';
      return this.decide('not_fixed', `Nothing was downloaded: ${misnamed} It has no place in Sonarr for a moment during the exchange, and a scan could then put it there. ${first} and press Fix again.`);
    }
    // The exchange waits a day for these. One that has not moved for a day would only cost a download.
    const still = run.oldPath === null ? undefined : (await this.downloadsOfShow(run, null)).find((d) => d.stuck && d.added !== null && this.since(d.added) > FIX_CLEANING_MS);
    if (still) return this.decide('not_fixed', `Nothing was downloaded: a download of this show has been stuck in Sonarr for more than a day, and the exchange cannot be made while it is there: "${still.title}" (${still.id ?? 'no download id'}). Import or remove it in Sonarr, then press Fix again.`);
    const wanted = await this.markWanted(run);
    if ('why' in wanted) return this.decide('not_fixed', wanted.why);
    const plan = await this.plan(run, true, tried, wanted.mark);
    const refusal = this.refusal(plan);
    if (refusal === 'wait') return wait(plan.diagnosis.evidence.at(-1)?.finding ?? 'something is already on its way');
    if (refusal && (await this.spareGetsFree(run, plan))) return wait(SPARE_GETS_FREE);
    // This plan is what the release is chosen by, so the check of the copy and the ticket go by it too. An older image, or a file that came since,
    // can have left another cause on the run. What the run itself has noted stays. So does what it read about the other show of the same name, when
    // the plan has kept that cause. The language is no part of that: an older image saved none.
    const known = [run.diagnosis.cause, plan.diagnosis.cause].every((c) => c === 'another_show_of_the_same_name');
    const diagnosis = known ? { ...run.diagnosis, needsLanguages: plan.diagnosis.needsLanguages } : { ...run.diagnosis, ...(JSON.parse(JSON.stringify(this.summary(plan))) as Record<string, unknown>) };
    if (!isDeepStrictEqual(diagnosis, run.diagnosis)) await patchEpisodeFixRun({ ...this.own(), set: { diagnosis } });
    if (refusal) return this.decide('not_fixed', refusal);
    if (plan.place.kind === 'show' && plan.place.inUseBy) return wait(STAGING_IN_USE);
    // The show had a spare episode when this run began, and has none now. The safe copy comes before the release, and the search again after it.
    if (plan.place.kind === 'show' && run.stagingSeriesId === null) return this.takeStagingShow(plan.place);
    const best = plan.releases?.ranked[0];
    if (!best) {
      // Zero releases can mean that Sonarr has just taken one and waits for its downloader.
      const late = (await this.queueFor(run)).some((q) => this.isFor(run, q) && queueRecordState(q) === 'on_its_way');
      if (late) return wait('Sonarr has a copy on its way');
      const found = `${plan.releases?.searched ?? 0} were found${whatIsLeftOut(plan.releases?.dropped ?? [])}`;
      // After a grab that an indexer refused, Sonarr leaves that indexer out of its searches for a while. So an empty one says little.
      const [refused] = refusedInARow(rec.attempts);
      if (!refused) return this.decide('not_fixed', `No other release can be used (${found}).${everyCopy}`, true, foreign(plan.releases?.dropped));
      const until = hourAfter(refused);
      if (searchAgainAt(run) === null && this.now() < until) {
        await patchEpisodeFixRun({ ...this.own(), set: { diagnosis: { ...diagnosis, searchAgainAt: until.toISOString() } } });
        return wait(ONE_MORE_SEARCH(until.toISOString()));
      }
      return this.decide('not_fixed', `Sonarr or the indexer refused the last release that was asked for, and a search after that found no other one that can be used (${found}). A new Fix can ask again when the indexer works.${everyCopy}`, true, foreign(plan.releases?.dropped));
    }
    const spares = plan.place.kind === 'spare' || plan.place.kind === 'show' ? plan.place.episodes : [];
    if (spares.length !== run.episodeIds.length) return this.decide('not_fixed', 'This show has no spare episode where a new copy could be checked first.');
    // The search took its time. Without the mark nothing keeps a finished download off the episode.
    const other = await this.othersFirst(run);
    if (other) return other;
    const marked = await this.setMark(run, wanted);
    if (marked !== 'on' && marked !== 'written') return marked;
    try {
      await openEpisodeFixAttempt({
        ...this.own(),
        stagingEpisodeIds: spares.map((p) => p.episodeId),
        // A repair of that season of this very show would be in the way. The Staging Show has no repairs.
        stagingSeasonNumber: plan.place.kind === 'show' ? null : spares[0]!.seasonNumber,
        release: { guid: best.offer.guid, indexerId: best.offer.indexerId, title: best.title, body: { quality: best.offer.quality, languages: best.offer.languages } },
        note: { others: plan.releases!.ranked.length - 1, searched: plan.releases!.searched },
      });
    } catch (err) {
      // Someone asked for the spare episode since the plan was made. The next pass plans again and takes another.
      if (err instanceof FixAlreadyOpenError) return wait('another spare episode: someone has just asked for the one that was chosen');
      throw err;
    }
    return GO;
  }

  /** Is this queue record for E? One that Sonarr matched to no episode may be. */
  private isFor(run: EpisodeFixRunRow, q: SonarrQueueRecord): boolean {
    if (run.stagingSeriesId !== null && q.seriesId === run.stagingSeriesId) return false;
    return q.episodeId != null ? run.episodeIds.includes(q.episodeId) : q.seasonNumber == null || q.seasonNumber === run.seasonNumber;
  }

  private isForSpare(run: EpisodeFixRunRow, q: SonarrQueueRecord): boolean {
    // The Staging Show is this run's alone, every episode of it.
    if (run.stagingSeriesId !== null) return q.seriesId === run.stagingSeriesId;
    return q.episodeId != null ? run.stagingEpisodeIds.includes(q.episodeId) : q.seasonNumber == null || q.seasonNumber === run.stagingSeasonNumber;
  }

  /** The downloads of others that may land on E or P: those in Sonarr's queue, and those it has taken since our grab. */
  private rivals(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, queue: readonly SonarrQueueRecord[], history: readonly ArrReleaseHistoryRecord[]): Rival[] {
    const found = new Map<string, Rival>();
    const add = (id: string | null, title: string | null | undefined, on: Pick<Rival, 'onE' | 'onP' | 'placed'>, from: Rival['from']) => {
      if (!on.onE && !on.onP) return;
      const key = id ?? `no id: ${title ?? ''}`;
      const known = found.get(key);
      if (known) Object.assign(known, { onE: known.onE || on.onE, onP: known.onP || on.onP, placed: known.placed || on.placed });
      else found.set(key, { id, title: title ?? 'unnamed', ...on, from });
    };
    for (const q of queue) {
      if (q.downloadId !== a.downloadId) add(q.downloadId ?? null, q.title, { onE: this.isFor(run, q), onP: this.isForSpare(run, q), placed: q.episodeId != null }, 'queue');
    }
    const after = Number(lastCall(a, 'grab')?.intent.historyAfter ?? 0);
    for (const h of history) {
      if (h.id <= after || h.eventType.toLowerCase() !== 'grabbed' || h.downloadId === a.downloadId || h.episodeId === null) continue;
      // Our own grab, if Sonarr wrote it down without the client's id.
      if (h.downloadId === null && h.sourceTitle !== null && normalizeReleaseName(h.sourceTitle) === a.normalizedTitle) continue;
      add(h.downloadId, h.sourceTitle, { onE: run.episodeIds.includes(h.episodeId), onP: run.stagingEpisodeIds.includes(h.episodeId), placed: true }, 'history');
    }
    return [...found.values()].sort((x, y) => Number(y.onE) - Number(x.onE));
  }
  /**
   * Every download of this show that Sonarr may still import, whatever the episode. An import that finds its file name taken starts a scan
   * of the show, and that one runs beside a command of ours. One that Sonarr has just taken shows in its history first.
   */
  private async downloadsOfShow(run: EpisodeFixRunRow, ours: string | null): Promise<Array<{ id: string | null; title: string; stuck: boolean; added: string | null }>> {
    const [queue, history] = await Promise.all([this.queueFor(run), this.historyFor(run)]);
    // The client can keep a job that Sonarr has imported. By episode: of a pack, some can be imported and the rest be tried again every minute.
    const imported = (q: SonarrQueueRecord) => q.downloadId != null && (q.episodeId == null ? importedWhole(history, q.downloadId) : lastWords(history, q.downloadId).get(q.episodeId) === 'imported');
    return [
      ...queue.filter((q) => (ours === null || q.downloadId !== ours) && !NEVER_IMPORTED.has((q.trackedDownloadState ?? '').toLowerCase()) && !imported(q)).map((q) => ({ id: q.downloadId ?? null, title: q.title ?? 'unnamed', stuck: queueRecordState(q) !== 'on_its_way', added: q.added ?? null })),
      ...history.filter((h) => h.eventType.toLowerCase() === 'grabbed' && h.downloadId !== null && h.downloadId !== ours && h.date !== null && this.since(h.date) < FIX_RIVAL_UNSEEN_MS && !queue.some((q) => q.downloadId === h.downloadId) && h.episodeId !== null && lastWords(history, h.downloadId).get(h.episodeId) === 'grabbed').map((h) => ({ id: h.downloadId, title: h.sourceTitle ?? 'unnamed', stuck: false, added: h.date })),
    ];
  }
  private async rivalsNow(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Rival[]> {
    const [queue, history] = await Promise.all([this.queueFor(run), this.historyFor(run)]);
    return this.rivals(run, a, queue, history);
  }
  /**
   * What holds the delete of the old file back. The new, checked file is on E and the old one lies on P. A download for E may
   * still replace the new one, so the old one is kept for as long as that is there. One for P alone cannot: the old file is
   * the next to go anyway. A failed one lands nowhere, and the janitor leaves it alone until this run has ended.
   */
  private async holdsDelete(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Rival | { silent: string[] } | null> {
    const { found, silent } = await this.mayLand(run, true);
    const [other] = found;
    if (other) {
      const both = (await this.rivalsNow(run, a)).find((r) => r.onE && (r.id ?? r.title) === (other.id ?? other.title));
      return { ...(both ?? { id: other.id, title: other.title, onE: true, onP: false, placed: other.placed, from: other.from }), client: other.client, ...(other.unread ? { unread: true as const } : {}), ...(other.ended ? { ended: other.ended } : {}) };
    }
    return silent.length > 0 ? { silent } : null;
  }
  /** May anything still land on the episode? Asked before every delete of a file of this run's, and before it is said that the current one stays. */
  private async mayLand(run: EpisodeFixRunRow, last: boolean): Promise<MayLand> {
    // The run as it is saved now: what an earlier look of this very step has seen counts.
    const { run: saved, attempts } = await readEpisodeFixRun({ db: this.deps.db, runId: run.id });
    const may = await whatMayLand({ sonarr: this.sonarr, downloadClients: this.deps.downloadClients, run: saved, attempts, last, now: this.now() });
    const seen = newlySeen(saved, may.found, this.now());
    if (seen.length > 0) await noteEpisodeFixSeen({ ...this.own(), seen });
    return may;
  }
  /**
   * Before the run does something for the episode: one that Sonarr's queue does not list. Only a client knows it, or Sonarr has just taken it. A client
   * that is away does not hold up a show that downloads with the other one. `last`: from the search on it is asked as strictly as before the exchange.
   * Otherwise the run would load a copy, wait beside it for 24 hours, and throw it away. With the Staging Show it is asked as strictly as before the
   * last delete all the time, silent clients included: what would keep the safe copy there for good at the end keeps the run from its work now. Null: nothing.
   */
  private async othersFirst(run: EpisodeFixRunRow, last = true): Promise<Step | null> {
    const there = run.stagingSeriesId !== null;
    const { found, silent } = await this.mayLand(run, last || there);
    const other = found.find((w) => w.from !== 'queue');
    if (other) return waitForOther(waitsForUnlisted(other));
    return there && silent.length > 0 ? wait(waitsForAnswer(silent)) : null;
  }

  private async grabbing(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step> {
    const grab = lastCall(a, 'grab');
    if (grab) return this.findGrab(run, a, grab);

    if (!(await this.searchesQuiet(run))) return wait(A_SEARCH);
    const [sides, queue, history] = await Promise.all([this.sides(run), this.queueFor(run), this.historyFor(run)]);
    if (!this.unchanged(run, sides.e)) return this.decide('superseded', 'The file changed before the download was asked for.');
    if (run.stagingSeriesId !== null && !this.isSafe(run, sides.s)) return this.decide('not_fixed', SAFE_COPY_GONE);
    if (run.stagingSeriesId !== null && sides.p.kind === 'gone') return this.decide('not_fixed', STAGING_GONE);
    if (run.stagingSeriesId !== null && sides.p.kind !== 'none') return this.decide('not_fixed', 'Nothing was downloaded: the staging show got a file of its own.');
    if (sides.p.kind !== 'none') return this.nextRelease('abandoned', 'The spare episode was taken before the download was asked for.');
    // What is stuck in the queue for E goes first, without blocking it: the hold check below must find nothing there.
    const forE = queue.filter((q) => this.isFor(run, q));
    const lead = leadQueueState(forE);
    if (lead === 'on_its_way') return this.nextRelease('abandoned', 'Another copy is on its way to this episode.');
    if (lead === 'stopped') return this.decide('not_fixed', DOWNLOAD_STOPPED);
    if (run.stagingSeriesId !== null && queue.some((q) => this.isForSpare(run, q))) return this.decide('not_fixed', 'Nothing was downloaded: somebody else has a download for the staging show.');
    if (queue.some((q) => this.isForSpare(run, q))) return this.nextRelease('abandoned', 'Another download for the spare episode appeared before ours was asked for.');
    const { tags } = await this.sonarr.getSeriesById(run.seriesId);
    const client = await readFixClient({ sonarr: this.sonarr, tags, indexerId: a.indexerId, addresses: this.deps.downloadClients.map((c) => c.address) });
    if ('why' in client) return this.decide('not_fixed', `Nothing was downloaded. ${client.why}`);
    this.sendsTo = { attemptId: a.id, client: this.deps.downloadClients.find((c) => fixClientAt(c.address) === client.at)! };
    const [stuck] = forE;
    if (stuck) {
      // Every record of it, in the whole queue: one download can hold episodes of another show too.
      const all = (await this.sonarr.getQueueAll()).filter((q) => q.downloadId === stuck.downloadId);
      if (!stuck.downloadId || all.length === 0 || all.some((q) => q.episodeId == null || !run.episodeIds.includes(q.episodeId))) return this.decide('not_fixed', NOT_ONLY_OURS);
      if (calls(a, 'clear_queue').length >= 3) return this.decide('not_fixed', `Nothing was downloaded: "${stuck.title}" is stuck in Sonarr's queue and could not be removed.`);
      return (await this.removeDownload('clear_queue', stuck, stuck.downloadId, { elsewhere: true })) ? GO : wait('an earlier download to leave the queue');
    }
    // Sonarr's queue shows a download some seconds after it was taken. Its history shows the grab at once.
    const jobs = await this.clientJobs();
    const taken = history.find(
      (h) =>
        h.eventType.toLowerCase() === 'grabbed' && h.downloadId !== null && h.date !== null && this.since(h.date) < FIX_RIVAL_UNSEEN_MS &&
        h.episodeId !== null && (run.episodeIds.includes(h.episodeId) || run.stagingEpisodeIds.includes(h.episodeId)) &&
        !queue.some((q) => q.downloadId === h.downloadId) && jobs.some((j) => j.id === h.downloadId) &&
        lastWords(history, h.downloadId).get(h.episodeId) === 'grabbed',
    );
    if (taken) return waitForOther(`the queue to show a download that Sonarr has just taken: "${taken.sourceTitle ?? 'unnamed'}"`);
    const other = await this.othersFirst(run);
    if (other) return other;
    // The last reads before the grab. When one of them differs from what was written, there is no grab with that mark.
    const wanted = await this.markWanted(run);
    if ('why' in wanted) return this.decide('not_fixed', wanted.why);
    const marked = await this.setMark(run, wanted);
    if (marked !== 'on') return marked === 'written' ? GO : marked;
    const call = await this.begin('grab', {
      // Not the guid: it can carry an indexer's own link, and this trail is shown in the app.
      indexerId: a.indexerId,
      title: a.releaseTitle,
      episodeIds: run.stagingEpisodeIds,
      client,
      historyAfter: Math.max(0, ...history.map((h) => h.id)),
      queued: [...new Set([...queue.flatMap((q) => (q.downloadId ? [q.downloadId] : [])), ...jobs.filter((j) => normalizeReleaseName(j.name) === a.normalizedTitle).map((j) => j.id)])],
    }, true);
    const body = a.release as { quality?: Record<string, unknown>; languages?: Array<Record<string, unknown>> };
    try {
      const order = {
        guid: a.guid,
        indexerId: a.indexerId,
        seriesId: run.stagingSeriesId ?? run.seriesId,
        episodeIds: run.stagingEpisodeIds,
        quality: body.quality ?? {},
        languages: body.languages ?? [],
        downloadClientId: client.id,
        shouldOverride: true as const,
      };
      await within(FIX_GRAB_SEND_MS, 'release', (signal) => this.write.grabRelease(order, signal), 'POST');
    } catch (err) {
      if (!isUpstream(err)) throw err;
      // Refused: nothing should have been sent to the downloader. After any other error something may have been.
      if (err instanceof ArrHttpError && err.status < 500) {
        // Sonarr keeps what a search found in memory, for 30 minutes and not beyond a restart. The next search finds it again.
        const forgotten = err.status === 404 && /requested release in cache/i.test(err.bodySnippet ?? '');
        await this.settle(call, { ok: false, error: episodeFixErrorText(err), ...(forgotten ? { forgotten } : {}) });
      } else if (err instanceof ArrHttpError) {
        // Sonarr passes on what its download client said, and its description names the kind of the error.
        const client = /DownloadClient\w*Exception|SABnzbd|[Dd]ownload client/.test(err.bodySnippet ?? '');
        await this.patch({ checks: { grabError: { status: err.status, client } satisfies FixGrabError } });
      } else {
        await this.patch({ checks: { noAnswer: true } });
      }
    }
    this.grabBack = this.now().getTime();
    const again = (await readEpisodeFixRun({ db: this.deps.db, runId: run.id })).current!;
    return this.findGrab(run, again, lastCall(again, 'grab')!);
  }

  /**
   * Read the grab back. Sonarr must have recorded it on exactly the Staging Episode(s) and for the client it was told to use,
   * and that client must list it. Anything else is a download that nothing holds, or that nobody here can watch: it goes.
   */
  private async findGrab(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, grab: EpisodeFixCall): Promise<Step> {
    if (!a.downloadId || grab.result === undefined) {
      let found = await this.lookForGrab(run, grab, true);
      // The answer was not waited for to the end, so Sonarr may still be about to pass the grab on.
      const sent = new Date(grab.at).getTime();
      while (found?.at === 'looking' && this.now().getTime() - sent < FIX_GRAB_ANSWER_MS && !(await this.stopAsked())) {
        await this.nap();
        found = await this.lookForGrab(run, grab, true);
      }
      if (found === null) return this.takeBackUnseen(a, grab);
      switch (found.at) {
        case 'looking':
          return wait('Sonarr or the download client to show the download');
        case 'nowhere':
          await this.settle(grab.id, { ok: false, found: false });
          return this.nextRelease('failed', notTaken(await this.attempt(), grab));
        case 'not_ours':
          await this.settle(grab.id, { ok: false, notOurs: found.ids });
          return this.decide('not_fixed', found.why);
        case 'imported':
          await this.imported(grab, found.id);
          return this.decide('superseded', ownImport(found.id));
        case 'here':
          await this.taken(run, grab, found);
      }
    }
    const now = await this.attempt();
    const result = lastCall(now, 'grab')!.result!;
    if (result.ok === true) {
      await moveEpisodeFixRun({ ...this.own(), to: 'downloading' });
      return GO;
    }
    if (this.elsewhere(lastCall(now, 'grab')!)) return this.decide('not_fixed', `Sonarr sent the download to another download client (${String(result.client)}) than it was told, where this Fix does not watch it.`);
    const why = result.listed === false ? 'The download client did not list the download that Sonarr had sent to it.' : result.unanswered === true ? 'Sonarr did not answer after the grab, so its download was taken out again.' : NOT_ON_SPARE;
    if (!(await this.gone(now.downloadId!))) return wait('our download to leave the queue');
    return (await this.roundOver()) ? this.nextRelease('failed', why) : wait(ROUND_BUSY);
  }

  /** Write down what is known of the grab's download. `ok`: it is held, and this app can watch it. */
  private async taken(run: EpisodeFixRunRow, grab: EpisodeFixCall, found: Extract<Located, { at: 'here' }>): Promise<void> {
    const ours = grab.intent.client as { name: string };
    const right = found.on.length === run.stagingEpisodeIds.length && found.on.every((id) => id !== null && run.stagingEpisodeIds.includes(id)) && found.client === ours.name;
    const from = this.now().getTime();
    let listed: boolean | null = null;
    const look = async () => (listed = (await this.clientJobs()).some((j) => j.id === found.id));
    if (right) while (!(await look()) && this.now().getTime() - from < FIX_LOOSE_LOOK_MS) await this.nap();
    await this.patch({ grabbed: true, downloadId: found.id, progressAt: this.now(), missingSince: null, unlistedSince: null });
    await this.settle(grab.id, { ok: right && listed, downloadId: found.id, recordedOn: found.on, client: found.client, ...(listed === null ? {} : { listed }) });
  }
  /** Did Sonarr send the download to a client this app cannot look into? */
  private elsewhere(grab: EpisodeFixCall): boolean {
    const { client } = grab.result ?? {};
    return typeof client === 'string' && client !== (grab.intent.client as { name?: string } | undefined)?.name;
  }
  private async imported(grab: EpisodeFixCall, id: string): Promise<void> {
    await this.patch({ grabbed: true, downloadId: id });
    await this.settle(grab.id, { ok: false, imported: true, downloadId: id });
  }

  /**
   * Where our grab went. Null: Sonarr is away, or does not answer in time, and what it did not write down it will import, so
   * the job has to go now. SABnzbd obeys a delete only until it starts to unpack. So Sonarr is waited for only while the
   * client is certainly going to fetch the job for another minute, for 10 minutes at most, and only when the download is
   * still `wanted`. When in doubt it goes: a lost download is cheap, the old file is not.
   */
  private async lookForGrab(run: EpisodeFixRunRow, grab: EpisodeFixCall, wanted: boolean, inSonarr = true): Promise<Located | null> {
    const from = this.grabBack ?? new Date(grab.at).getTime();
    for (let patience = FIX_GRAB_READ_MS; ; ) {
      const asked = this.now().getTime();
      const a = await this.attempt();
      try {
        return await this.locate(run, a, grab, { each: FIX_GRAB_READ_MS, until: asked + FIX_GRAB_LOOK_MS }, inSonarr);
      } catch (err) {
        const away = (e: unknown) => isUpstream(e) && !(e instanceof ArrHttpError && e.status === 404);
        if (!away(err)) throw err;
        const jobs = await this.clientJobs(patience).catch(() => null);
        const now = this.now().getTime();
        // No one job that could be imported in the meantime: a Sonarr that is only slow gets more time.
        if (jobs !== null && this.jobsOf(a, grab, jobs).length !== 1 && now - from >= FIX_GRAB_ANSWER_MS) {
          const found = await this.locate(run, a, grab, { each: FIX_GRAB_SLOW_READ_MS, until: Infinity }, inSonarr).catch((e: unknown) => {
            if (!away(e)) throw e;
            return null;
          });
          if (found === null) await this.startAbsenceAgain();
          return found;
        }
        // Nobody knows whether one of them showed it in the meantime.
        await this.startAbsenceAgain();
        // While the client does not answer either, nobody can take the job out: go on asking both. A slow one gets more time,
        // up to a bound: one that refuses at once is asked every 3 seconds, and a timer of more than 24 days ends at once.
        if (jobs === null) patience = Math.min(2 * patience, FIX_GRAB_SLOW_READ_MS);
        else {
          patience = FIX_GRAB_READ_MS;
          const ours = this.jobsOf(a, grab, jobs);
          const job = ours.length === 1 ? ours[0]! : null;
          // Reading may take as long again the next time.
          const mayWait = wanted && job !== null && now < this.until && now - from < FIX_GRAB_WAIT_MS && fetchesFor(job, FIX_GRAB_LEFT_MS + now - asked) && !(await this.stopAsked());
          if (job !== null && !mayWait && now - from >= FIX_GRAB_BLIP_MS) return null;
        }
        if (now >= this.until) throw err;
      }
      await this.nap();
    }
  }
  private async stopAsked(): Promise<boolean> {
    return (await readEpisodeFixRun({ db: this.deps.db, runId: this.runId })).run.stopRequestedAt !== null;
  }
  /**
   * Sonarr is away after a grab. If it never wrote the grab down, it imports the finished download the moment it is back, so
   * the job goes now. If it did write it down, one good download is lost.
   */
  private async takeBackUnseen(a: EpisodeFixAttemptRow, grab: EpisodeFixCall): Promise<Step> {
    const [job, ...more] = this.jobsOf(a, grab, await this.jobsInTheEnd());
    if (job && more.length === 0) {
      await this.patch({ grabbed: true, downloadId: job.id });
      await this.settle(grab.id, { ok: false, unanswered: true, downloadId: job.id });
      await this.removeJob(job, 'name', { loose: true, sonarrAway: true });
    }
    return wait('Sonarr to answer again');
  }

  /**
   * Where did our grab go? Sonarr's history says it, on whatever episode it was recorded. When Sonarr stopped before it wrote
   * the grab down, only the download client and the queue have it, under the release's name. Such a download is held by
   * nothing. An unknown grab counts as never taken only after FIX_GRAB_LOOKUP_MS in which none of the three showed it, a refused
   * one after FIX_GRAB_REFUSED_LOOK_MS, and one of a release that Sonarr had forgotten at once: nobody was asked for that. All
   * reads have to be done by `until`, and `each` in so many milliseconds. Not `inSonarr`: the show is gone, and its history with it.
   */
  private async locate(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, grab: EpisodeFixCall, may: { each: number; until: number }, inSonarr: boolean): Promise<Located> {
    const limit = () => Math.min(may.each, may.until - this.now().getTime());
    const read = async () => (inSonarr || run.stagingSeriesId !== null ? within(limit(), 'history/series', (signal) => this.historyFor(run, signal, inSonarr)) : []);
    const history = await read();
    const after = Number(grab.intent.historyAfter ?? 0);
    const before = new Set([...wereThere(grab), ...history.filter((h) => h.id <= after && h.downloadId).map((h) => h.downloadId!)]);
    const mine = this.grabsOf(a, grab, history).filter((h) => h.downloadId !== null);
    const named = (n: string | null | undefined) => !!n && normalizeReleaseName(n) === a.normalizedTitle;
    const onE = history.find((h) => h.id > after && h.eventType.toLowerCase() === 'downloadfolderimported' && h.downloadId !== null && !before.has(h.downloadId) && h.episodeId !== null && run.episodeIds.includes(h.episodeId) && (named(h.sourceTitle) || mine.some((m) => m.downloadId === h.downloadId)));
    const held = mine.find((h) => h.episodeId !== null && run.stagingEpisodeIds.includes(h.episodeId));
    if (onE && !held) return { at: 'imported', id: onE.downloadId! };
    const record = held ?? mine[0];
    if (record) {
      const id = record.downloadId!;
      // A torrent keeps its id, so the client can hand back a download that was there before us. It is not ours to remove.
      if (before.has(id)) return { at: 'not_ours', ids: [id], why: `The download client already had this release (${id}), so it was left alone. A person has to look at it.` };
      return { at: 'here', id, on: [...new Set(mine.filter((h) => h.downloadId === id).map((h) => h.episodeId))], client: record.downloadClientName ?? null };
    }
    const [queue, jobs] = await this.bothLists(limit());
    const ours = this.jobsOf(a, grab, jobs);
    const listed = queue.filter((q) => named(q.title));
    const ids = [...new Set([...listed.flatMap((q) => (q.downloadId ? [q.downloadId] : [])), ...ours.map((j) => j.id)])].filter((id) => !before.has(id));
    if (ids.length > 1) return { at: 'not_ours', ids, why: `The download client has this release more than once (${ids.join(', ')}), and Sonarr did not say which one is ours. They were left alone. ${EITHER_MAY_REPLACE} A person has to look at them.` };
    if (ids.length > 0 || listed.some((q) => !q.downloadId)) {
      if (a.missingSince !== null) await this.patch({ missingSince: null });
      if (!ids[0]) return { at: 'looking' };
      // Sonarr writes the grab down right after the client took it. Not there a moment later: it never will be, and the
      // download has to go before it finishes.
      await this.nap();
      const later = this.grabsOf(a, grab, await read()).filter((h) => h.downloadId === ids[0]);
      const client = later[0]?.downloadClientName ?? (ours.length > 0 ? (grab.intent.client as { name: string }).name : (listed[0]?.downloadClient ?? null));
      return { at: 'here', id: ids[0], on: [...new Set(later.map((h) => h.episodeId))], client };
    }
    if (grab.result?.ok === false) return grab.result.forgotten === true || this.since(grab.resultAt ?? grab.at) >= FIX_GRAB_REFUSED_LOOK_MS ? { at: 'nowhere' } : { at: 'looking' };
    return (await this.absent(a, FIX_GRAB_LOOKUP_MS)) ? { at: 'nowhere' } : { at: 'looking' };
  }
  /** Jobs that can be this grab's: the name of the release, and not there right before the grab. It is ours when it is the only one. */
  private jobsOf(a: EpisodeFixAttemptRow, grab: EpisodeFixCall, jobs: readonly FixJob[]): FixJob[] {
    return jobs.filter((j) => normalizeReleaseName(j.name) === a.normalizedTitle && !wereThere(grab).includes(j.id));
  }

  private grabsOf(a: EpisodeFixAttemptRow, grab: EpisodeFixCall, history: readonly ArrReleaseHistoryRecord[]): ArrReleaseHistoryRecord[] {
    const after = Number(grab.intent.historyAfter ?? 0);
    return history.filter((h) => h.id > after && h.eventType.toLowerCase() === 'grabbed' && h.sourceTitle !== null && normalizeReleaseName(h.sourceTitle) === a.normalizedTitle);
  }

  /** Remove one download and its files through Sonarr, without blocking the release and without a new search. True once it is gone. */
  private removeDownload(kind: 'remove_download' | 'clear_queue', record: SonarrQueueRecord, downloadId: string, o: { loose?: boolean; elsewhere?: boolean } = {}): Promise<boolean> {
    return this.takeOut(kind, downloadId, { queueId: record.id, title: record.title ?? null, blocklist: false }, o, () =>
      this.write.deleteQueueItem(record.id, { removeFromClient: true, blocklist: false, skipRedownload: true }),
    );
  }
  /**
   * Remove our own job in the download client itself, because Sonarr does not list it. `proof`: Sonarr recorded the id for our
   * grab, or it was the only job with the name of the release that was not there before it.
   */
  private removeJob(job: FixJob, proof: 'grab' | 'name', o: { loose: boolean; sonarrAway?: boolean }): Promise<boolean> {
    let last = job;
    const send = async () => {
      // Read once more right before each request: a job that has finished by now leaves its folder behind.
      last = (await this.clientJobs()).find((j) => j.id === job.id) ?? last;
      await (await this.client()).remove(job.id);
    };
    return this.takeOut('remove_job', job.id, { name: job.name, proof }, o, send, () => (last.folder ? { folder: last.folder } : {}));
  }
  /**
   * One removal: the intent, the request, and what both lists show after it. A client that verifies, repairs or unpacks a job
   * ignores the delete and answers with success, so while it lists the job the request is repeated, to the end of the pass. So
   * is that for a download that nothing holds, which can be imported any minute.
   */
  private async takeOut(kind: string, downloadId: string, intent: Record<string, unknown>, o: { loose?: boolean; elsewhere?: boolean; sonarrAway?: boolean }, send: () => Promise<unknown>, note: () => Record<string, unknown> = () => ({})): Promise<boolean> {
    if (await this.triedJustNow(kind, o.loose)) return false;
    const call = await this.begin(kind, { ...intent, downloadId });
    let listed = this.now().getTime();
    for (let tries = 1; ; tries += 1) {
      let error: string | null = null;
      try {
        await send();
      } catch (err) {
        if (!isUpstream(err)) throw err;
        error = episodeFixErrorText(err);
      }
      // Sonarr's queue alone says nothing: it may be empty because Sonarr has just started. The client's own list counts.
      const inClient = async () => ({ record: null, job: (await this.jobsInTheEnd()).find((j) => j.id === downloadId) ?? null });
      const left = o.sonarrAway
        ? await inClient()
        : await this.whereIs(downloadId, o.loose ? FIX_GRAB_READ_MS : undefined).catch((err: unknown) => {
            // A delete that the client ignored has to be repeated, whether Sonarr answers or not.
            if (o.loose && !o.elsewhere && isUpstream(err)) return inClient();
            throw err;
          });
      // In a client this app cannot look into, only Sonarr's own word counts.
      const gone = !left.record && !left.job && !(o.elsewhere && error !== null);
      // Nothing holds it and Sonarr has let go of it: the client is asked itself. A held one is Sonarr's to remove when it lists it.
      const otherWay = kind === 'remove_job' ? !o.loose && left.record !== null && left.job !== null : left.record === null && (o.loose === true || !left.job);
      const now = this.now().getTime();
      if (left.job) listed = now;
      // Only Sonarr still shows it: its next round, within a minute, tells whether that is old news.
      if (gone || otherWay || now >= this.until || now - listed >= FIX_LOOSE_PASS_MS) {
        await this.settle(call, { gone, ...note(), ...(tries > 1 ? { tries } : {}), ...(error ? { error } : {}) });
        return gone;
      }
      for (let i = 0; i < (o.loose ? LOOSE_RETRY_POLLS : REMOVAL_RETRY_POLLS); i += 1) await this.nap();
    }
  }

  /** Sonarr's whole queue, and the download client's own jobs. `ms`: how long each may take; else as long as its client waits. */
  private bothLists(ms?: number): Promise<[SonarrQueueRecord[], FixJob[]]> {
    return Promise.all([ms === undefined ? this.sonarr.getQueueAll() : within(ms, 'queue', (signal) => this.sonarr.getQueueAll(signal)), this.clientJobs(ms)]);
  }
  private async whereIs(downloadId: string, ms?: number): Promise<{ record: SonarrQueueRecord | null; job: FixJob | null }> {
    const [queue, jobs] = await this.bothLists(ms);
    return { record: this.queueOf(queue, downloadId)[0] ?? null, job: jobs.find((j) => j.id === downloadId) ?? null };
  }
  /** Has nothing shown it for this long? Every read that fails starts the count again (see advanceEpisodeFixRun). */
  private async absent(a: EpisodeFixAttemptRow, ms: number): Promise<boolean> {
    if (a.missingSince !== null) return this.since(a.missingSince) >= ms;
    await this.patch({ missingSince: this.now() });
    return false;
  }
  /**
   * Our download is lost only after 10 minutes in which neither Sonarr nor the download client listed it. An empty queue
   * says nothing: it is empty for a minute after every start of Sonarr, and for some seconds after a grab. `failed`: Sonarr
   * wrote down that this very download failed. It then takes the job out of the client itself, so there is nothing to wait for.
   */
  private async lost(downloadId: string, failed = false): Promise<boolean> {
    const a = await this.attempt();
    const { record, job } = await this.whereIs(downloadId);
    if (!record && !job) return failed || this.absent(a, FIX_QUEUE_GONE_MS);
    if (a.missingSince !== null) await this.patch({ missingSince: null });
    return false;
  }
  /**
   * Take our download out: through Sonarr when it lists it, because Sonarr also removes the folder of a finished one, and in
   * the client itself when it does not. A held one is left to Sonarr for 10 minutes. One that nothing holds is looked for
   * every few seconds, within this pass: until 2 minutes after the client last listed it. True only when a removal of ours was
   * read back, when neither list has shown a held one for a minute, or when it is lost by the rule above.
   */
  private async gone(downloadId: string): Promise<boolean> {
    const grab = lastCall(await this.attempt(), 'grab');
    const loose = grab?.result?.ok !== true;
    const elsewhere = grab !== null && this.elsewhere(grab);
    const proof = ((grab?.result?.recordedOn as unknown[] | undefined) ?? []).length > 0 ? 'grab' : 'name';
    const from = this.now().getTime();
    let listed = from;
    const removed = (a: EpisodeFixAttemptRow) => ['remove_download', 'remove_job'].some((k) => lastCall(a, k)?.result?.gone === true);
    // Not `missingSince`: that can be from a pass before the run had to end. A list that shows it again ends this pass.
    let unseen: number | null = null;
    for (;;) {
      const a = await this.attempt();
      const { record, job } = await this.whereIs(downloadId, loose ? FIX_GRAB_READ_MS : undefined).catch(async (err: unknown) => {
        // Sonarr is away or takes too long, and would import what nothing holds as soon as it is back.
        const job = loose && isUpstream(err) ? (await this.jobsInTheEnd()).find((j) => j.id === downloadId) : undefined;
        if (job) await this.removeJob(job, proof, { loose, sonarrAway: true });
        // Our removal was read back, so there is no hurry: a Sonarr that is only slow gets all the time that its client gives it.
        else if (loose && isUpstream(err) && removed(a)) return this.whereIs(downloadId);
        throw err;
      });
      const looked = this.now().getTime();
      const waited = looked - from;
      let looking = loose;
      if (job) listed = looked;
      if (record || job) {
        if (a.missingSince !== null || (record && a.unlistedSince !== null)) await this.patch({ missingSince: null, ...(record ? { unlistedSince: null } : {}) });
      }
      if (record) {
        if (await this.removeDownload('remove_download', record, downloadId, { loose, elsewhere })) return true;
      } else if (job) {
        // One that Sonarr never wrote down is imported by the very round that would list it, so that is not waited for.
        if (loose ? waited >= FIX_LOOSE_LOOK_MS || (await this.unwritten(a, grab)) : await this.unlisted(a)) {
          if (await this.removeJob(job, proof, { loose })) return true;
        }
      } else if (grab?.result?.imported === true || removed(a)) {
        return true;
      } else if (!loose && !elsewhere && proof === 'grab') {
        // The client that has to have it was read, and so was Sonarr. Seen by neither for a minute of such looks: it is gone.
        unseen ??= looked;
        if (looked - unseen >= FIX_GONE_SURE_MS) return true;
        looking = true;
      } else if (!loose || waited >= FIX_LOOSE_LOOK_MS) {
        return elsewhere ? false : this.lost(downloadId);
      }
      // As long as the client lists it, the search goes on to the end of the pass: a delete is ignored while a job is unpacked.
      // Otherwise by the time of this look, not of now: a removal through Sonarr that took longer is still followed by one more.
      if (!looking || this.now().getTime() >= this.until || looked - listed >= FIX_LOOSE_PASS_MS) return false;
      await this.nap();
    }
  }
  /** Sonarr answers, and its history does not have this grab. False when it does not answer in time: then nobody knows. */
  private async unwritten(a: EpisodeFixAttemptRow, grab: EpisodeFixCall | null): Promise<boolean> {
    if (grab === null) return false;
    const { run } = await readEpisodeFixRun({ db: this.deps.db, runId: this.runId });
    try {
      const history = await within(FIX_GRAB_READ_MS, 'history/series', (signal) => this.historyFor(run, signal));
      return this.grabsOf(a, grab, history).length === 0;
    } catch (err) {
      if (!isUpstream(err)) throw err;
      return false;
    }
  }
  /** Sonarr has not listed it for 10 minutes and the client has: it is outside the 60 newest jobs that Sonarr reads there. */
  private async unlisted(a: EpisodeFixAttemptRow): Promise<boolean> {
    if (a.unlistedSince !== null) return this.since(a.unlistedSince) >= FIX_QUEUE_GONE_MS;
    await this.patch({ unlistedSince: this.now() });
    return false;
  }
  private async attempt(): Promise<EpisodeFixAttemptRow> {
    return (await readEpisodeFixRun({ db: this.deps.db, runId: this.runId })).current!;
  }
  /** A removal that did not work is tried again after a while, not on every pass. */
  private async triedJustNow(kind: string, loose = false): Promise<boolean> {
    const { run, current } = await readEpisodeFixRun({ db: this.deps.db, runId: this.runId });
    const last = current && lastCall(current, kind);
    // A download that nothing holds is not left waiting, until the run is overdue and staff know of it.
    if (loose && this.now() < run.deadlineAt) return false;
    return !!last && last.result?.gone === false && this.since(last.resultAt ?? last.at) < FIX_REMOVAL_RETRY_MS;
  }

  /**
   * Decision 3's checks, on every pass while the download is held. The hold depends on the download's id and P's history,
   * so a second copy of the job, or a grab for E, gets past it. Null: all is as it should be.
   */
  private async holdBroken(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, sides: Sides, queue: readonly SonarrQueueRecord[], history: readonly ArrReleaseHistoryRecord[]): Promise<Step | null> {
    if (!this.unchanged(run, sides.e)) {
      return this.decide('superseded', sides.e.kind === 'file' ? "The episode's file was replaced another way while our copy was held. The old file is gone from it." : "The episode's file was removed another way while our copy was held.");
    }
    if (sides.p.kind === 'gone') return this.decide('not_fixed', run.stagingSeriesId === null ? 'The spare episode is no longer in the series.' : 'The staging show or its episodes are no longer in Sonarr.');
    if (run.stagingSeriesId !== null && !this.isSafe(run, sides.s)) return this.decide('not_fixed', SAFE_COPY_GONE);
    const name = (n: string | null | undefined) => (n ? normalizeReleaseName(n) : null);
    const twin = queue.find((q) => q.downloadId !== a.downloadId && name(q.title) === a.normalizedTitle);
    if (twin) return this.decide('not_fixed', `The same release is in Sonarr's queue a second time (${twin.downloadId ?? 'no download id'}). It was left alone: Sonarr may import it onto the episode.`);
    const [rival] = this.rivals(run, a, queue, history);
    if (rival) return this.decide('not_fixed', rivalText(rival));
    // What was there before the grab is no second copy of it. A Retry gives a job a new id.
    const there = wereThere(lastCall(a, 'grab'));
    const job = (await this.clientJobs()).find((j) => j.id !== a.downloadId && name(j.name) === a.normalizedTitle && !there.includes(j.id));
    if (job) return this.decide('not_fixed', `The download client has the same release a second time (${job.id}). It was left alone: Sonarr may import it onto the episode.`);
    return null;
  }
  /**
   * The client's jobs, for a download that nothing holds. A client that does not answer, or refuses at once because it restarts,
   * is asked again to the end of the pass: with one refusal as the end of it, the job would be left to a Sonarr that comes back.
   */
  private async jobsInTheEnd() {
    for (;;) {
      try {
        return await this.clientJobs();
      } catch (err) {
        if (!isUpstream(err) || this.now().getTime() >= this.until) throw err;
      }
      await this.nap();
    }
  }
  /** The one client that this copy's download is in: the one its grab named, or before that the one it is about to name. */
  private async client(): Promise<FixDownloadClient> {
    const a = await this.attempt();
    const grab = lastCall(a, 'grab');
    return grab === null && this.sendsTo?.attemptId === a.id ? this.sendsTo.client : clientOfGrab(this.deps.downloadClients, grab);
  }
  /** `ms`: give up after that. Else each of its requests has the client's own limit. */
  private clientJobs(ms?: number) {
    return this.client().then((client) => fromClient(() => (ms === undefined ? client.jobs() : within(ms, 'jobs', (signal) => client.jobs(signal)))));
  }
  /** Did Sonarr import OUR download onto P by itself? It does when it can read no episode from the name. */
  private importedOurs(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, history: readonly ArrReleaseHistoryRecord[]): boolean {
    return this.lastImportOnP(run, a, history)?.downloadId === a.downloadId;
  }
  private lastImportOnP(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, history: readonly ArrReleaseHistoryRecord[]): ArrReleaseHistoryRecord | null {
    const after = Number(lastCall(a, 'grab')?.intent.historyAfter ?? 0);
    return history
      .filter((h) => h.id > after && h.eventType.toLowerCase() === 'downloadfolderimported' && h.episodeId !== null && run.stagingEpisodeIds.includes(h.episodeId))
      .reduce<ArrReleaseHistoryRecord | null>((best, h) => (best === null || h.id > best.id ? h : best), null);
  }

  private async downloading(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step> {
    const id = a.downloadId!;
    const [sides, queue, history] = await Promise.all([this.sides(run), this.queueFor(run), this.historyFor(run)]);
    const broken = await this.holdBroken(run, a, sides, queue, history);
    if (broken) return broken;
    if (sides.p.kind !== 'none') {
      if (!this.importedOurs(run, a, history)) return this.decide('not_fixed', 'The spare episode got a file of its own.');
      await moveEpisodeFixRun({ ...this.own(), to: 'staging', note: { importedBySonarr: true } });
      return GO;
    }
    const [q] = this.queueOf(queue, id);
    if (!q) {
      const failed = this.failureOf(a, history);
      if (!(await this.lost(id, failed !== null))) return wait('Sonarr to list the download again');
      return failed ? this.failedDownload(failed.message ?? null, true) : this.nextRelease('failed', 'The download is gone from the download client.');
    }
    if (a.missingSince !== null) await this.patch({ missingSince: null });
    if (queueRecordState(q) === 'failed') {
      const failed = this.failureOf(a, history);
      return (await this.gone(id)) ? this.failedDownload(failed?.message ?? q.errorMessage ?? null, failed !== null) : wait('the failed download to leave the queue');
    }
    if (finished(q)) {
      if (a.downloadedAt === null) await this.patch({ downloadedAt: this.now() });
      await moveEpisodeFixRun({ ...this.own(), to: 'staging' });
      return GO;
    }
    const left = q.sizeleft ?? null;
    if (left !== a.progressLeft || a.progressAt === null) await this.patch({ progressAt: this.now(), progressLeft: left });
    else if (this.since(a.progressAt) >= FIX_NO_PROGRESS_MS) {
      return (await this.gone(id)) ? this.nextRelease('failed', 'The download did not move for 6 hours.') : wait('the stalled download to leave the queue');
    }
    return wait('the download');
  }

  /** The next release after a failed download. One that the client refused as a duplicate was no copy (`fixCopyTried`). */
  private async failedDownload(said: string | null, recorded: boolean): Promise<Step> {
    if (isDuplicate(said)) await this.patch({ checks: { duplicate: true } });
    return this.nextRelease('failed', whyFailed(said, recorded));
  }
  /** Sonarr's own record that this very download failed, made after our grab. */
  private failureOf(a: EpisodeFixAttemptRow, history: readonly ArrReleaseHistoryRecord[]): ArrReleaseHistoryRecord | null {
    const after = Number(lastCall(a, 'grab')?.intent.historyAfter ?? 0);
    return history.find((h) => h.id > after && h.downloadId === a.downloadId && h.eventType.toLowerCase() === 'downloadfailed') ?? null;
  }

  private async staging(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step> {
    const id = a.downloadId!;
    if (!(await this.importsQuiet())) return wait('an import that is still running');
    const read = async () => {
      const [sides, queue, history] = await Promise.all([this.sides(run), this.queueFor(run), this.historyFor(run)]);
      return { sides, queue, history };
    };
    const { sides, queue, history } = await read();
    const broken = await this.holdBroken(run, a, sides, queue, history);
    if (broken) return broken;

    const sends = calls(a, 'stage');
    const open = sends.find((c) => c.result === undefined);
    if (open) await this.settle(open.id, { found: sides.p.kind, file: sides.p.file && { id: sides.p.file.id, path: sides.p.file.path, size: sides.p.file.size } });

    if (sides.p.kind !== 'none') {
      const f = sides.p.file;
      const ours = sends.length > 0 || this.importedOurs(run, a, history);
      if (!ours || !f) return this.decide('not_fixed', 'The spare episode got a file of its own before our copy was put there.');
      if (f.size !== null && f.size === a.downloadSize) {
        await this.patch({ stagedFileId: f.id, stagedPath: f.path, stagedSize: f.size });
        await this.lost(id); // Sonarr takes an imported download out itself; the count of when it was last listed starts here.
        await moveEpisodeFixRun({ ...this.own(), to: 'checking' });
        return GO;
      }
      const theirs = this.lastImportOnP(run, a, history);
      if ((theirs && theirs.downloadId !== id) || (a.downloadSize !== null && (f.size ?? 0) > a.downloadSize)) {
        return this.decide('not_fixed', 'The spare episode holds a file that is not ours. It was left alone.');
      }
      if (!this.provedOurs(run, a, f, history)) return this.decide('not_fixed', 'The spare episode holds a smaller file, and nothing shows that it is ours. It was left alone.');
      // A copy that was cut off. Sonarr reads its length and sound from the start of the file, so only the size shows it.
      if (!(await this.deleteStaged(run, f))) return wait('the incomplete copy to be removed');
      if (a.downloadSize !== null) return GO;
      return wait('our download to leave the queue');
    }
    if (sends.length === 0 && lastCall(a, 'delete_staged')?.result?.gone === true) {
      return (await this.gone(id)) ? this.nextRelease('failed', 'Sonarr put the copy on the spare episode by itself, so it could not be told whether it is complete.') : wait('our download to leave the queue');
    }

    if (this.mayHideACopy(a, run.stateAt)) return this.look(run);

    const empty = sends.filter((c) => c === open || c.result?.found === 'none').length;
    if (sends.length >= FIX_STAGE_SENDS || empty >= 2) {
      return (await this.gone(id)) ? this.nextRelease('failed', 'Sonarr could not put a complete copy on the spare episode.') : wait('our download to leave the queue');
    }
    if (a.downloadedAt !== null && this.since(a.downloadedAt) >= FIX_HOLD_MS) return this.decide('not_fixed', 'The finished download could not be put on the spare episode within 30 minutes.');

    const files = (await this.sonarr.getManualImport(id)).filter((c) => !(c.rejections ?? []).some((r) => /^sample$/i.test(r.reason.trim())));
    if (files.length === 0) {
      if (this.queueOf(queue, id).length > 0) return wait("the download's files");
      return (await this.lost(id)) ? this.nextRelease('failed', 'The download is gone from the download client.') : wait('Sonarr to list the download again');
    }
    if (a.missingSince !== null) await this.patch({ missingSince: null });
    const [file] = files;
    if (files.length > 1 || !file!.size || !file!.quality) {
      return (await this.gone(id)) ? this.nextRelease('failed', files.length > 1 ? `The download holds ${files.length} videos.` : 'Sonarr could not read the download.') : wait('our download to leave the queue');
    }
    if (a.downloadSize === null) await this.patch({ downloadSize: file!.size });
    else if (a.downloadSize !== file!.size) {
      return (await this.gone(id)) ? this.nextRelease('failed', 'The finished download changed its size.') : wait('our download to leave the queue');
    }
    // A file that lies at P's name without a record would be taken for our own copy after the import. A scan shows it first.
    if (!this.lookedJustNow(a)) return this.look(run);
    // Read again right before the import: it deletes whatever P holds by then.
    const last = await read();
    const late = await this.holdBroken(run, a, last.sides, last.queue, last.history);
    if (late) return late;
    if (last.sides.p.kind !== 'none' || imports(await this.sonarr.listCommands())) return GO;
    const entry: SonarrManualImportFile = {
      path: file!.path,
      ...(file!.folderName ? { folderName: file!.folderName } : {}),
      seriesId: run.stagingSeriesId ?? run.seriesId,
      episodeIds: run.stagingEpisodeIds,
      ...(file!.releaseGroup ? { releaseGroup: file!.releaseGroup } : {}),
      quality: file!.quality,
      languages: file!.languages ?? [],
      indexerFlags: file!.indexerFlags ?? 0,
      ...(file!.releaseType ? { releaseType: file!.releaseType } : {}),
      downloadId: id,
    };
    await this.begin('stage', { path: file!.path, size: file!.size, episodeIds: run.stagingEpisodeIds, downloadId: id }, true);
    return this.sendImport([entry]);
  }

  /**
   * The spare episode reads empty, but one of our imports was sent. An import that was cut off, or that found its target
   * name taken, leaves a file there without a record: it reports success, and only a later scan links the file (proven on the
   * disposable Sonarr, probe of run 013). So nothing is decided on an empty spare episode before a scan of our own ended,
   * in this state, after the last import. A copy that our own delete took away hides nothing.
   */
  private mayHideACopy(a: EpisodeFixAttemptRow, since: Date | string): boolean {
    const last = a.calls.filter((c) => ['stage', 'exchange', 'park', 'undo', 'delete_staged', 'look'].includes(c.kind)).at(-1);
    if (!last || (last.kind === 'delete_staged' && last.result?.gone === true)) return false;
    return !(last.kind === 'look' && last.result?.status === 'completed' && new Date(last.at) >= new Date(since));
  }
  private lookedJustNow(a: EpisodeFixAttemptRow): boolean {
    const last = a.calls.filter((c) => ['stage', 'delete_staged', 'look'].includes(c.kind)).at(-1);
    return last?.kind === 'look' && last.result?.status === 'completed' && this.since(last.resultAt ?? last.at) < FIX_LOOK_FRESH_MS;
  }
  /**
   * A file on P that is not the whole download: is it a piece of our copy? Sonarr says so when it recorded that file for our
   * download. Otherwise a scan has to have shown P empty right before our import, with nothing else imported there since.
   */
  private provedOurs(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, f: FileOnDisk, history: readonly ArrReleaseHistoryRecord[]): boolean {
    const theirs = this.lastImportOnP(run, a, history);
    if (theirs) return theirs.downloadId === a.downloadId && theirs.fileId === f.id;
    const at = a.calls.map((c) => c.kind).lastIndexOf('stage');
    const before = a.calls.slice(0, Math.max(0, at)).filter((c) => c.kind === 'look').at(-1);
    return before?.result?.p === 'none' && f.size !== null && a.downloadSize !== null && f.size <= a.downloadSize;
  }
  /** Have Sonarr scan the show, and write down what each side holds after it: the command's own status proves nothing. */
  private async look(run: EpisodeFixRunRow): Promise<Step> {
    const scan = await this.scan(run, 'look', run.stagingSeriesId ?? run.seriesId);
    if ('wait' in scan) return scan;
    return scan.status === 'completed' ? ((await this.markFound(run, scan.sides)) ?? GO) : wait('Sonarr to look at the folder again');
  }
  /** A scan of ours can put the old file back on E without its mark. It is written in the same step, so that no pass ends in between. */
  private async markFound(run: EpisodeFixRunRow, { e }: Sides): Promise<Step | null> {
    const { current } = await readEpisodeFixRun({ db: this.deps.db, runId: run.id });
    if (run.ending || e.kind !== 'file' || !same(e.file, this.old(run)) || current === null || calls(current, 'exchange').length === 0) return null;
    return this.markAgain(run, e.file);
  }
  /**
   * One scan of the show, while nothing else works on its files. One that outlasts the pass stays open and is picked up by the
   * next, however long Sonarr takes. Never while Sonarr does not see the show's folder: that scan drops every file record.
   */
  private async scan(run: EpisodeFixRunRow, kind: 'look' | 'rescan', seriesId = run.seriesId): Promise<{ wait: string } | { status: string; sides: Sides; commands: ArrCommandStatus[] }> {
    // A run without a release writes its looks at the Staging Show to its safe copy.
    const { run: now, current } = await readEpisodeFixRun({ db: this.deps.db, runId: run.id });
    const ended = async (callId: string, status: string) => {
      const [sides, commands] = await Promise.all([this.sides(run), this.sonarr.listCommands()]);
      const result = { status, ...seen(sides) };
      await (current ? this.settle(callId, result) : settleEpisodeFixSafeCall({ ...this.own(), callId, result }));
      return { status, sides, commands };
    };
    if (!(await this.filesQuiet(run))) return { wait: "a scan, refresh or import of the show's files" };
    const open = current ? lastCall(current, kind) : now.safeCopy?.calls.filter((c) => c.kind === kind).at(-1);
    if (open && open.result === undefined) {
      const mine = (await this.sonarr.listCommands()).filter((c) => c.name === 'RescanSeries' && c.body?.seriesId === seriesId && c.ended && new Date(c.ended) >= new Date(open.at)).at(-1);
      const result = await ended(open.id, mine ? mine.status.toLowerCase() : 'forgotten');
      if (mine) return result;
    }
    if (!(await this.showFolderIsThere(run, seriesId))) return { wait: "the show's folder: Sonarr does not see it, and a scan now would drop every file record of the show" };
    const call = current ? await this.begin(kind, { seriesId }) : await this.beginSafe('look', { seriesId });
    const status = await this.commandEnd((await this.write.rescanSeries(seriesId)).id);
    return status === null ? { wait: 'Sonarr to finish looking at the folder' } : ended(call, status);
  }
  /**
   * An empty folder counts as missing: that is what a share that is not mounted looks like. The Staging Show's own folder is often empty, so for
   * that one the folder beside it counts as well: the show's own, on the same server.
   */
  private async showFolderIsThere(run: EpisodeFixRunRow, seriesId: number): Promise<boolean> {
    for (const id of new Set([seriesId, ...(seriesId === run.stagingSeriesId ? [run.seriesId] : [])])) {
      const { directories, files } = await this.sonarr.listFolder((await this.sonarr.getSeriesById(id)).path);
      if (directories.length + files.length > 0) return true;
    }
    return false;
  }
  private oldOnDisk(run: EpisodeFixRunRow): Promise<'there' | 'gone' | 'unknown'> {
    return this.onDisk(this.old(run));
  }
  private async onDisk(old: Known): Promise<'there' | 'gone' | 'unknown'> {
    const folder = await this.sonarr.listFolder(old.path.slice(0, old.path.lastIndexOf('/'))).catch((err: unknown) => {
      if (!isUpstream(err)) throw err;
      return null;
    });
    if (!folder) return 'unknown';
    const { directories, files } = folder;
    if (files.some((f) => same(f, old))) return 'there';
    return directories.length + files.length === 0 || files.some((f) => f.path === old.path) ? 'unknown' : 'gone';
  }

  /**
   * Every file in the show's folder and the folders in it, whether Sonarr knows it or not, and the folders that answer that they are
   * empty: that is what a folder looks like whose share is away. Null: they could not be read, or there is no file at all.
   */
  private async filesOfShow(run: EpisodeFixRunRow): Promise<{ files: Array<{ path: string; size?: number | null }>; empty: string[] } | null> {
    try {
      const seen: Array<{ path: string; size?: number | null }> = [];
      const empty: string[] = [];
      let folders = [(await this.sonarr.getSeriesById(run.seriesId)).path];
      for (let depth = 0; depth < 3 && folders.length > 0; depth += 1) {
        const next: string[] = [];
        for (const at of folders) {
          const { directories, files } = await this.sonarr.listFolder(at);
          if (directories.length + files.length === 0) empty.push(at.replace(/\/+$/, ''));
          seen.push(...files);
          next.push(...directories);
        }
        folders = next;
      }
      return seen.length === 0 ? null : { files: seen, empty };
    } catch (err) {
      if (!isUpstream(err)) throw err;
      return null;
    }
  }
  /** What a report says before anything else: one of the two files is not where it was, and nobody may take the rest of the report for "all is there". */
  private async lostFiles(run: EpisodeFixRunRow, attempts: readonly EpisodeFixAttemptRow[], state: EpisodeFixFinalState, sides: Sides): Promise<{ lines: string[]; oldInDoubt: boolean }> {
    if (run.oldPath === null || (state !== 'needs_staff' && state !== 'superseded')) return { lines: [], oldInDoubt: false };
    if (run.stagingSeriesId !== null) return this.lostWithShow(run, attempts, sides);
    let oldInDoubt = false;
    const deletes = attempts.flatMap((x) => calls(x, 'delete_old'));
    const show = await this.filesOfShow(run);
    const paths = { old: run.oldPath, fresh: run.keepMark?.fresh?.path };
    const say = (what: string, whose: MarkedFile, f: Known, then: string): string[] => {
      const which = `${f.path} (${f.size} bytes)`;
      const doubt = (line: string) => {
        if (whose === 'old') oldInDoubt = true;
        return [line];
      };
      if (show === null) return doubt(`It is not known whether ${what.toLowerCase()} is still there: ${which}. The show's folder could not be read.${then}`);
      const { files, empty } = show;
      if (files.some((x) => same({ path: x.path, size: x.size ?? null }, f))) return [];
      const now = sides.files.find((x) => this.which(run, x) === whose);
      if (now && files.some((x) => same({ path: x.path, size: x.size ?? null }, { path: now.path, size: f.size }))) return [`${what} has another name now: ${now.path} (${f.size} bytes). It was ${f.path}.`];
      if (empty.includes(f.path.slice(0, f.path.lastIndexOf('/')))) return doubt(`It is not known whether ${what.toLowerCase()} is still there: ${which}. Its folder answers that it is empty, and that can also be a folder that is away.${then}`);
      const like = files.find((x) => x.size === f.size && x.path !== (whose === 'old' ? paths.fresh : paths.old));
      if (like) return doubt(`${what} is not at its place any more: ${which}. A file of exactly that size is at ${like.path}, and that may be it.${then}`);
      return doubt(`${what} is not there any more: ${which}. ${files.some((x) => x.path === f.path) ? 'Another file has taken its place.' : 'There is no file in its place.'} ${(whose === 'old' && deletes.length > 0) || askedToDelete(attempts, f) ? 'This run had asked Sonarr to delete it.' : 'This run did not delete it.'}${then}`);
    };
    const last = attempts.filter((x) => calls(x, 'exchange').length > 0).at(-1);
    const old = deletes.some((c) => c.result?.gone === true) ? [] : say('The old file', 'old', this.old(run), ' The way back is the safe copy, if one was made.');
    return { lines: [...old, ...(last && state === 'needs_staff' ? say('The new copy', 'fresh', this.staged(last)!, '') : [])], oldInDoubt };
  }

  /** The same for a run with the Staging Show. What it says of the run is from the run's own record. The old file is on the episode, or it is the safe copy. */
  private async lostWithShow(run: EpisodeFixRunRow, attempts: readonly EpisodeFixAttemptRow[], sides: Sides): Promise<{ lines: string[]; oldInDoubt: boolean }> {
    if ((await this.oldIsThere(run, sides)) === 'there') return { lines: [], oldInDoubt: false };
    const made = run.safeCopy?.file;
    const sent = (kind: string) => run.safeCopy?.calls.filter((c) => c.kind === kind) ?? [];
    if (!made) {
      const copy = sent('save').length === 0 ? 'This run had made no safe copy of it yet' : 'This run had asked Sonarr for a safe copy of it, and never read a complete one back. A part of it can lie on the staging show';
      return { lines: [`The old file is not on the episode any more: ${run.oldPath} (${run.oldSize} bytes). ${copy}, and it did not touch the old file.`], oldInDoubt: true };
    }
    const copy = `${made.path} (${made.size} bytes)`;
    // Always the disk: without the show in Sonarr the file can still be there, and somebody may empty the folder on this word.
    const there = await this.safeOnDisk(made);
    if (there === 'there') return { lines: [`THE OLD FILE IS SAFE, ${sides.s?.kind === 'gone' ? 'in the folder of the staging show, which is no longer in Sonarr' : 'on the staging show'}: ${copy}. It was ${run.safeCopy!.from}.`], oldInDoubt: false };
    if (there === 'changed') return { lines: [`The old file is not on the episode, and the file at the place of its safe copy has another size than it had: ${copy}.`], oldInDoubt: true };
    if (there === 'unread') return { lines: [`It is not known whether the safe copy of the old file is still there: ${copy}. Its folder could not be read.`], oldInDoubt: true };
    const asked = sent('delete_safe').length > 0 || askedToDelete(attempts, made);
    return { lines: [`The old file is not on the episode, and its safe copy is not there any more: ${copy}. ${asked ? 'This run had asked Sonarr to delete it.' : 'This run did not delete it.'}`], oldInDoubt: true };
  }

  /** Send one ManualImport and wait until none is queued or running. What it did is read by the state it returns to. */
  private async sendImport(files: SonarrManualImportFile[], mode: 'auto' | 'copy' | 'move' = 'auto'): Promise<Step> {
    const command = await this.write.manualImport(files, mode);
    await this.commandEnd(command.id);
    return (await this.importsQuiet()) ? GO : wait('the import');
  }

  /** Delete a file of ours on P: recorded first, by the id of this read, never one that E also holds. */
  private async deleteStaged(run: EpisodeFixRunRow, f: FileOnDisk): Promise<boolean> {
    if (f.size === null) return false;
    await this.patch({ stagedFileId: f.id, stagedPath: f.path, stagedSize: f.size });
    if (await this.triedJustNow('delete_staged')) return false;
    const before = await this.sides(run);
    if (before.p.kind !== 'file' || before.p.file.id !== f.id || !same(before.p.file, { path: f.path, size: f.size }) || (before.e.kind === 'file' && before.e.file.id === f.id)) return false;
    const call = await this.begin('delete_staged', { fileId: f.id, path: f.path, size: f.size });
    return this.deleteFile(run, call, f.id);
  }
  private async deleteFile(run: EpisodeFixRunRow, call: string, fileId: number, from: 'p' | 's' = 'p'): Promise<boolean> {
    let error: string | null = null;
    try {
      await this.write.deleteEpisodeFile(fileId);
    } catch (err) {
      if (!isUpstream(err)) throw err;
      error = episodeFixErrorText(err);
    }
    const after = await this.sides(run);
    const gone = ![...after.files, ...after.spare].some((x) => x.id === fileId) && after[from]?.kind === 'none';
    const result = { gone, ...(error ? { error } : {}) };
    await (call.startsWith('delete_safe') ? settleEpisodeFixSafeCall({ ...this.own(), callId: call, result }) : this.settle(call, result));
    return gone;
  }

  private async checking(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step> {
    const staged = this.staged(a)!;
    const [sides, history] = await Promise.all([this.sides(run), this.historyFor(run)]);
    if (!this.unchanged(run, sides.e)) return this.decide('superseded', "The episode's file was replaced another way while the new copy was checked.");
    if (sides.p.kind !== 'file' || sides.p.file.id !== staged.id || !same(sides.p.file, staged)) {
      return this.decide('not_fixed', 'The spare episode no longer holds our copy. What it holds now was left alone.');
    }
    const d = run.diagnosis as unknown as Pick<FixDiagnosis, 'cause' | 'nameDisagrees' | 'repeat' | 'needsLanguages' | 'twins'>;
    const linked = new Set(sides.episodes.map((x) => x.episodeFileId));
    // On the Staging Show the copy is not one of the show's files yet, and is compared with them all the same.
    const facts = [...sides.files.filter((f) => linked.has(f.id)), ...(run.stagingSeriesId === null ? [] : [sides.p.file])].map((f) => planFileFacts(f.raw, history, null));
    const e = sides.e as Extract<Side, { kind: 'file' }>;
    const result = checkCopy({
      copy: facts.find((f) => f.id === staged.id)!,
      downloadSize: a.downloadSize!,
      current: facts.find((f) => f.id === e.file.id)!,
      files: facts.filter((f) => f.id !== staged.id),
      episodes: sides.episodes.map((x) => planEpisodeFacts(x, sides.show)),
      episodeIds: run.episodeIds,
      releaseTitle: a.releaseTitle,
      innerName: String(lastCall(a, 'stage')?.intent.path ?? '').split(/[/\\]/).at(-1) || null,
      cause: d.cause,
      nameDisagrees: d.nameDisagrees,
      repeat: d.repeat,
      needsLanguages: d.needsLanguages,
      twinFileIds: d.twins.map((t) => t.fileId),
    });
    await this.patch({ checks: { ...result } });
    await moveEpisodeFixRun({ ...this.own(), to: result.failed.length > 0 ? 'rejecting' : 'exchanging', note: { failed: result.failed.map((f) => f.check) } });
    return GO;
  }

  /** Our copy goes. A copy that failed its check is blocked; one that Sonarr could not exchange is not. */
  private async rejecting(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step> {
    if (!(await this.importsQuiet())) return wait('an import that is still running');
    const staged = this.staged(a)!;
    const sides = await this.sides(run);
    if (sides.e.kind === 'file' && (same(sides.e.file, staged) || (run.stagingSeriesId !== null && this.onE(run, a, sides.e) === 'new'))) return this.decide('needs_staff', 'The episode holds the copy that was to be removed. Nothing was deleted.');
    if (sides.p.kind === 'file') {
      if (!same(sides.p.file, staged)) return this.decide('not_fixed', 'The spare episode holds a file that is not ours. It was left alone.');
      if (!(await this.deleteStaged(run, sides.p.file))) return wait('our copy to be removed');
    } else if (sides.p.kind === 'none' && this.mayHideACopy(a, run.stateAt)) return this.look(run);
    if (!(await this.gone(a.downloadId!))) return wait('our download to leave the queue');
    const failed = (a.checks as Partial<CopyCheckResult>).failed ?? [];
    if (failed.length === 0) return this.nextRelease('failed', 'Sonarr could not exchange the two files. The old one is back in place.');
    const rejected = this.nextRelease.bind(this, 'rejected', failed.map((f) => f.text).join(' '));
    // Looking like a file we have is a hint. Only with the old file's own name against it is the release blocked in Sonarr.
    // This app does not take it again for 30 days either way.
    if (run.diagnosis.nameDisagrees !== true && failed.every((f) => LIKENESS_CHECKS.has(f.check))) return rejected();
    await this.block('block_new', a, async () => {
      const history = await this.historyFor(run);
      return Math.max(0, ...this.grabsOf(a, lastCall(a, 'grab')!, history).filter((h) => h.downloadId === a.downloadId).map((h) => h.id)) || null;
    });
    return rejected();
  }

  /**
   * Mark a grab failed, which blocks the release in Sonarr. Never while Sonarr's own Redownload Failed is on: Sonarr would
   * then search for the episode of that grab by itself (ADR-098). Tried once; this app's records exclude the release anyway.
   */
  private async block(kind: 'block_new' | 'block_old', a: EpisodeFixAttemptRow, find: () => Promise<number | null>): Promise<void> {
    if (calls(a, kind).length > 0) return;
    try {
      if ((await this.sonarr.getDownloadClientConfig()).autoRedownloadFailed) return;
      const historyId = await find();
      if (historyId === null) return;
      const call = await this.begin(kind, { historyId });
      await this.write.markHistoryFailed(historyId);
      await this.settle(call, { ok: true });
    } catch (err) {
      if (!isUpstream(err)) throw err;
    }
  }

  // ---- The Keep Mark (decision 14) ------------------------------------------------------------------------------------

  /** What the mark has to be right now: the last entry of the show's profile, as recyclarr or a person left it. */
  private async markWanted(run: EpisodeFixRunRow): Promise<MarkWanted | { why: string }> {
    const [{ qualityProfileId }, { propers }] = await Promise.all([this.sonarr.getSeriesById(run.seriesId), this.sonarr.getMediaManagement()]);
    const mark = keepMarkFor(await this.sonarr.getQualityLadder(qualityProfileId));
    return mark ? { mark, propers } : { why: `Nothing was downloaded. ${NO_MARK}` };
  }
  private beginMark(kind: 'mark' | 'unmark', file: SonarrEpisodeFileRecord, to: ManualImportQuality, set?: Omit<EpisodeFixKeepMark, 'calls'>, again = false): Promise<string> {
    const intent = { fileId: file.id, path: file.path, size: file.size, from: file.quality, to };
    return this.holding(() => beginEpisodeFixMarkCall({ ...this.own(), intent, ...(kind === 'mark' ? { kind, set: set!, again } : { kind }) }));
  }
  private settleMark(callId: string, result: Record<string, unknown>): Promise<void> {
    return settleEpisodeFixMarkCall({ ...this.own(), callId, result });
  }
  /** Send one quality. The answer proves nothing, so an error is only kept for the record. */
  private async sendQuality(fileId: number, quality: ManualImportQuality): Promise<{ error?: string }> {
    try {
      await this.write.setEpisodeFileQuality(fileId, quality);
      return {};
    } catch (err) {
      if (!isUpstream(err)) throw err;
      return { error: episodeFixErrorText(err) };
    }
  }

  /**
   * Is the old file marked, by reads of this moment? If not, mark it. `written`: it is now, and what was read before that is old.
   * A scan reads a file's record, takes its time over the video and writes the whole record back. So the write waits until nothing
   * works on the show, and it counts only once the show is quiet again and the mark is still there. `againAs`: the old file's id now,
   * when it lost the mark inside the exchange.
   */
  private async setMark(run: EpisodeFixRunRow, want: MarkWanted, againAs?: number): Promise<'on' | 'written' | Step> {
    const old = this.old(run);
    const was = run.keepMark;
    const last = was?.calls.at(-1);
    const read = async () => {
      const f = await this.sonarr.findEpisodeFile(againAs ?? old.id);
      return f && same(f, old) ? f : null;
    };
    const changed = () => (againAs === undefined ? this.decide('superseded', 'The file changed before the download was asked for.') : GO);
    // The worker stopped after a write. A scan from before it may still be running.
    if (last && last.result === undefined && !(await this.filesQuiet(run))) return wait(FILES_BUSY);
    let file = await read();
    if (last && last.result === undefined) await this.settleMark(last.id, last.kind === 'mark' ? { on: file !== null && sameFileQuality(file.quality, last.intent.to as ManualImportQuality) } : { off: file === null || !this.isMine(run, file) });
    if (!file) return changed();
    if (was && was.propers === want.propers && sameFileQuality(was.marks.at(-1), want.mark) && sameFileQuality(file.quality, want.mark)) return 'on';

    if (!(await this.filesQuiet(run))) return wait(FILES_BUSY);
    file = await read();
    if (!file) return changed();
    // Linked again, it has the quality that its name says. Its own one is on record.
    const original = againAs !== undefined && was ? was.original : await this.ownQuality(run, file);
    if (!original) return this.decide('not_fixed', `Nothing was downloaded: Sonarr has the current file down as ${qualityText(file.quality)}, which is the mark of a Fix, and no record says what its own quality is. A person has to set that in Sonarr.`);
    // One that an earlier run left counts as this run's from now on: the profile can have changed since, and the write below can fail.
    const marks = [...(was?.marks ?? (isKeepMark(file.quality) ? [file.quality] : [])).filter((m) => !sameFileQuality(m, want.mark)), want.mark];
    const call = await this.beginMark('mark', file, want.mark, { original, marks, propers: want.propers }, againAs !== undefined);
    const sent = await this.sendQuality(file.id, want.mark);
    if (!(await this.filesQuiet(run))) return wait(FILES_BUSY);
    const after = await read();
    const on = after !== null && sameFileQuality(after.quality, want.mark);
    await this.settleMark(call, { on, ...(on ? {} : { quality: after?.quality ?? null }), ...sent });
    return on ? 'written' : after ? wait('Sonarr to keep the mark on the current file') : changed();
  }
  /**
   * E holds the old file again, under a new id and without the mark: E was empty, by somebody's hand or because a scan ran inside a
   * command of ours, and a scan put it back. From that moment Sonarr imports any copy of ours over it, so it is marked before anything
   * else is decided, also after a stop or with the switch off. Null: it has the mark.
   */
  private async markAgain(run: EpisodeFixRunRow, file: FileOnDisk): Promise<Step | null> {
    const was = run.keepMark;
    if (!was) return null;
    const lost = !was.marks.some((m) => sameFileQuality(m, file.raw.quality));
    if (!lost && was.calls.at(-1)?.result !== undefined) return null;
    const wanted = await this.markWanted(run);
    const done = await this.setMark(run, 'why' in wanted ? { mark: was.marks.at(-1) as ManualImportQuality, propers: was.propers } : wanted, file.id);
    return done === 'on' ? null : done === 'written' ? GO : done;
  }
  /** The quality that goes back. Never a mark: one that an earlier run left there has its own quality in that run's record. */
  private async ownQuality(run: EpisodeFixRunRow, file: SonarrEpisodeFileRecord): Promise<Record<string, unknown> | null> {
    const was = run.keepMark;
    if (isKeepMark(file.quality)) return was?.original ?? (await qualityBeforeMark({ db: this.deps.db, seriesId: run.seriesId, file }))?.original ?? null;
    // Under a new id it was linked again after a half done exchange, and its quality is what its name says.
    const at = was?.calls.filter((c) => c.kind === 'mark').at(-1)?.intent.fileId;
    return was && at !== file.id ? was.original : file.quality;
  }
  private isMine(run: EpisodeFixRunRow, file: SonarrEpisodeFileRecord): boolean {
    return run.keepMark?.marks.some((m) => sameFileQuality(m, file.quality)) === true;
  }
  /**
   * The old file, wherever it is: by its id, which a rename keeps, or by its path and size, which being linked again keeps. When
   * its size is another one by now, somebody wrote over it, and it still has our mark: that is what tells it then.
   */
  private async oldFile(run: EpisodeFixRunRow): Promise<SonarrEpisodeFileRecord | null> {
    const old = this.old(run);
    const byId = await this.sonarr.findEpisodeFile(old.id);
    if (byId && byId.size === old.size && byId.seriesId === run.seriesId) return byId;
    const again = this.oldAmong(run, await this.sides(run));
    return again ? this.sonarr.findEpisodeFile(again.id) : null;
  }
  private oldAmong(run: EpisodeFixRunRow, { files, episodes }: Sides): FileOnDisk | null {
    const known = files.find((f) => this.which(run, f) === 'old');
    if (known) return known;
    const old = this.old(run);
    const at = new Set(episodes.filter((e) => run.episodeIds.includes(e.id) || run.stagingEpisodeIds.includes(e.id)).map((e) => e.episodeFileId));
    // Once the new file is there too, its place says nothing any more, and one with the new file's size is never taken for the old one.
    const fresh = run.keepMark?.fresh;
    return files.find((f) => (f.id === old.id || f.id === run.keepMark?.oldId || f.path === old.path || (!fresh && at.has(f.id))) && f.size !== fresh?.size && this.which(run, f) === null && this.hasMark(run, f)) ?? null;
  }
  private which(run: EpisodeFixRunRow, f: FileOnDisk): MarkedFile | null {
    return fileOfRun(run, { id: f.id, path: f.path, size: f.size, quality: f.raw.quality });
  }
  private hasMark(run: EpisodeFixRunRow, f: FileOnDisk): boolean {
    return run.keepMark?.marks.some((m) => sameFileQuality(m, f.raw.quality)) === true;
  }

  /**
   * Put the file's own quality back, at the end of a run whose download is gone. Null: it has no mark of ours, or has to keep it
   * (`markNote` says so). Another quality than ours was set by somebody else, and stays.
   */
  private async takeMarkOff(run: EpisodeFixRunRow): Promise<Step | null> {
    const was = run.keepMark;
    if (!was) return null;
    const now = await beforeUnmark(this.unmarkReads(), run, () => this.oldFile(run));
    if ('wait' in now) return wait(now.wait);
    const { file, left } = now;
    const mine = file !== null && this.isMine(run, file);
    const last = was.calls.at(-1);
    if (last && last.result === undefined) await this.settleMark(last.id, last.kind === 'mark' ? { on: mine } : { off: !mine });
    if (!mine || left.length > 0) return null;
    const own = was.original as ManualImportQuality;
    const call = await this.beginMark('unmark', file, own);
    const sent = await this.sendQuality(file.id, own);
    if (!(await this.filesQuiet(run))) return wait(FILES_BUSY);
    const after = await this.sonarr.findEpisodeFile(file.id);
    const off = after === null || !this.isMine(run, after);
    await this.settleMark(call, { off, ...(after && sameFileQuality(after.quality, own) ? {} : { quality: after?.quality ?? null }), ...sent });
    return off ? null : wait("Sonarr to keep the old file's own quality");
  }
  /**
   * The new file gets its own quality at once after the delete: while it has the mark it cannot be renamed, and Plex shows it as the spare
   * episode. No download of a Fix was left right before the delete, so only a scan that is still running can write the mark back.
   * `kept`: it could not be written in 24 hours.
   */
  private async freshMarkOff(run: EpisodeFixRunRow, f: FileOnDisk, late: boolean): Promise<Step | null | 'kept'> {
    const last = run.keepMark?.calls.at(-1);
    const own = run.keepMark?.fresh?.original as ManualImportQuality | undefined;
    const mine = (q: SonarrEpisodeFileRelease['quality']) => run.keepMark?.marks.some((m) => sameFileQuality(m, q)) === true;
    if (last && last.result === undefined && !(await this.filesQuiet(run))) return late ? 'kept' : wait(FILES_BUSY);
    if (last && last.result === undefined) await this.settleMark(last.id, last.kind === 'mark' ? { on: false } : { off: !mine(f.raw.quality) });
    if (!own || !mine(f.raw.quality)) return null;
    if (late && last?.kind === 'unmark') return 'kept';
    if (!(await this.roundOver())) return wait(ROUND_BUSY);
    if (!(await this.filesQuiet(run))) return wait(FILES_BUSY);
    const file = await this.sonarr.findEpisodeFile(f.id);
    if (!file || file.size !== f.size || !mine(file.quality)) return GO;
    const call = await this.beginMark('unmark', file, own);
    const sent = await this.sendQuality(file.id, own);
    if (!(await this.filesQuiet(run))) return wait(FILES_BUSY);
    const after = await this.sonarr.findEpisodeFile(file.id);
    const off = after === null || !mine(after.quality);
    await this.settleMark(call, { off, ...(after && sameFileQuality(after.quality, own) ? {} : { quality: after?.quality ?? null }), ...sent });
    return off ? GO : wait("Sonarr to keep the new file's own quality");
  }
  /**
   * Copies of a release that a Fix sent for, by the same rule as for the old file's mark. Not a job with that name from before every
   * such grab: that one is somebody's own, and both files have the mark for as long as the old one is there.
   */
  private copiesOfFixes(run: EpisodeFixRunRow): Promise<string[]> {
    return copiesOfFixes(this.unmarkReads(), run);
  }
  private unmarkReads(): UnmarkReads {
    return { db: this.deps.db, sonarr: this.sonarr, jobs: (grabs) => fromClient(() => jobsOfGrabs(this.deps.downloadClients, grabs)), poll: (ready) => this.poll(ready) };
  }

  /** What staff have to know about the marks when the run ends. */
  private async markNote(run: EpisodeFixRunRow, sides: Sides): Promise<MarkNote | null> {
    const old = await this.oldMarkNote(run, sides);
    const fresh = await this.freshMarkNote(run, sides, old?.kept.old === true);
    const both = old && fresh ? { reason: `${old.reason} ${fresh.reason}`, lines: [...fresh.lines, ...old.lines], kept: { old: old.kept.old, fresh: true } } : (fresh ?? old);
    const strays = await this.strays(run, sides);
    if (strays.length === 0) return both;
    // Whose it is nobody knows, so the record of each file that is not accounted for stays open.
    const { current } = await readEpisodeFixRun({ db: this.deps.db, runId: run.id });
    const gone = current !== null && calls(current, 'delete_old').some((c) => c.result?.gone === true);
    const unseen = { old: !gone && this.oldAmong(run, sides) === null, fresh: run.keepMark?.fresh !== undefined && !sides.files.some((f) => this.which(run, f) === 'fresh') };
    return {
      reason: [both?.reason, 'A marked file of unknown origin is in the show.'].filter(Boolean).join(' '),
      lines: [
        ...(both?.lines ?? []),
        ...strays.map((f) => `A marked file of unknown origin: ${f.path} (file ${f.id}, ${f.size ?? 'unknown'} bytes). It has the mark of a Fix, and is neither the old file nor the new copy by its id, its name or its size. Its own quality is not known, so nothing was written. Look at the file, and set its quality in Sonarr by hand.`),
      ],
      kept: { old: both?.kept.old === true || unseen.old, fresh: both?.kept.fresh === true || unseen.fresh },
    };
  }
  /** Files with this run's mark that are neither of its two files, nor one of another run that has ended. */
  private async strays(run: EpisodeFixRunRow, sides: Sides): Promise<FileOnDisk[]> {
    const old = this.oldAmong(run, sides);
    const marked = sides.files.filter((f) => this.hasMark(run, f) && f !== old && this.which(run, f) === null);
    if (marked.length === 0) return [];
    const others = (await listMarkedEpisodeFixRuns(this.deps.db)).filter((r) => r.seriesId === run.seriesId && r.id !== run.id);
    return marked.filter((f) => !others.some((r) => this.which(r, f) !== null));
  }
  private async freshMarkNote(run: EpisodeFixRunRow, sides: Sides, both: boolean): Promise<MarkNote | null> {
    const fresh = run.keepMark?.fresh;
    // A record that was made anew after a rename has read the mark from the name, as a false quality.
    const misread = (f: FileOnDisk) => keepMarkInName(run.keepMark!, f.path) !== undefined && !sameFileQuality(f.raw.quality, fresh!.original as ManualImportQuality);
    const file = fresh && sides.files.find((f) => this.which(run, f) === 'fresh' && (this.hasMark(run, f) || misread(f)));
    if (!file) return null;
    const old = this.old(run);
    const placed = sides.files.some((f) => this.which(run, f) === 'old' && sides.episodes.some((x) => x.episodeFileId === f.id));
    const loose = run.stagingSeriesId === null && !placed && (await this.oldOnDisk(run)) !== 'gone';
    return {
      kept: { old: false, fresh: true },
      reason: `The new copy has the mark in Sonarr${both ? ' as well' : ''}.`,
      lines: [
        ...(loose ? [`FIRST give the old file a place in Sonarr: ${old.path} has none, and without the mark on the new copy a scan could put it back on the episode. In the show's Manage Episodes, without a season, set it to the spare episode. Or delete it from the disk.`] : []),
        `The new copy, marked in Sonarr as ${qualityText(file.raw.quality as Record<string, unknown>)}: ${file.path} (file ${file.id}). Its own quality is ${qualityText(fresh.original)}.${file.size === fresh.size ? '' : ` Somebody has changed it since: it had ${fresh.size} bytes and has ${file.size ?? 'unknown'} now, so do not trust that quality.`}`,
        `${loose ? 'Then take' : 'Take'} the mark off the new copy${both ? ', and off the old file if it stays' : ''}: ${UNMARK(run.id, file.id)} After that, rename the new copy in Sonarr.`,
      ],
    };
  }
  /** That the old file keeps its mark, or what a rename or a lost record made of it. */
  private async oldMarkNote(run: EpisodeFixRunRow, sides: Sides): Promise<MarkNote | null> {
    // Read again: the mark may have come off in this very step.
    const was = run.keepMark && (await readEpisodeFixRun({ db: this.deps.db, runId: run.id })).run.keepMark;
    if (!was) return null;
    const old = this.old(run);
    const own = qualityText(was.original);
    const file = await this.oldFile(run);
    // Another size: found by its mark, now or when that came off a moment ago.
    const off = was.calls.filter((c) => c.kind === 'unmark' && !(was.fresh && same({ path: String(c.intent.path), size: Number(c.intent.size) }, was.fresh))).at(-1)?.intent.fileId;
    const other = file ? (file.size === old.size ? null : file) : (sides.files.find((f) => f.id === off && f.size !== old.size && this.which(run, f) !== 'fresh') ?? null);
    const changed = other && {
      reason: 'Somebody changed the old file during the run, so it is not the file the Fix started with.',
      line: `Changed by somebody during the run: ${other.path} (file ${other.id}, ${other.size ?? 'unknown'} bytes now, ${old.size} before). Its quality in Sonarr, ${own}, is that of the old file. Nobody has read it from this one, so do not trust it.`,
    };
    if (file && this.isMine(run, file)) {
      const left = await downloadsUnderMark(this.unmarkReads(), run);
      const still = left.length > 0 ? `: the release is still in the download client or in Sonarr's queue (${left.join(', ')})` : '';
      const placed = sides.episodes.some((x) => x.episodeFileId === file.id);
      return {
        kept: { old: true, fresh: false },
        reason: `${changed ? `${changed.reason} ` : ''}${placed ? `The old file keeps its mark in Sonarr, so that nothing is imported over it${still}.` : `The old file has the mark in Sonarr, but it is on no episode, and nothing protects it${still}.`}`,
        lines: [...(changed ? [changed.line] : []), `Marked in Sonarr as ${qualityText(file.quality)}: ${file.path} (file ${file.id}). Its own quality is ${own}.`, `When no download for this episode is left, take the mark off: ${UNMARK(run.id, run.keepMark?.fresh ? file.id : undefined)}`],
      };
    }
    if (changed) return { kept: { old: false, fresh: false }, reason: changed.reason, lines: [changed.line] };
    // Renaming writes the quality into the name. A record that is made again after that reads it from there.
    const says = (path: string) => keepMarkInName(was, path);
    const named = file && file.path !== old.path ? file : (sides.files.find((f) => f.size === old.size && f.path !== old.path && says(f.path) && (!was.fresh || this.which(run, f) === 'old')) ?? null);
    const what = named && !says(old.path) ? says(named.path) : undefined;
    if (!named || !what) return null;
    const right = file !== null && sameFileQuality(file.quality, was.original as ManualImportQuality);
    return {
      kept: { old: false, fresh: false },
      reason: `The old file was renamed while it was marked, so its name now says "${what}", which is false.`,
      lines: [
        `The false name: ${named.path} (file ${named.id}). It was: ${old.path}. Its own quality is ${own}.`,
        right ? 'Sonarr has its own quality again. Rename the file in Sonarr, and it gets its old name back.' : `Sonarr has read the false quality back from the name. First set its own quality: ${UNMARK(run.id)} Then rename the file in Sonarr.`,
      ],
    };
  }

  // ---- The exchange -------------------------------------------------------------------------------------------------

  private holds(side: Side, old: Known, staged: Known): Holds {
    if (side.kind === 'none' || side.kind === 'dangling') return 'none';
    if (side.kind !== 'file') return 'other';
    return same(side.file, staged) ? 'new' : same(side.file, old) ? 'old' : 'other';
  }

  /**
   * THE EPISODE ALWAYS HAS A FILE WITH THE MARK. Two commands, each of one file that is in the show's folder already: `exchange` puts the
   * new file on E, with the mark as its quality, and `park` then puts the old one on P. The first takes the old file off E in the one
   * write that puts the new one there. So whatever stops in between, Sonarr imports nothing over the file on E, and no scan puts
   * another one there. The old file has no place for a moment. It lies on the disk, and nothing of Sonarr's deletes a file it has no record of.
   */
  private async exchanging(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step> {
    if (run.stagingSeriesId !== null) return this.swapping(run, a);
    const sent = calls(a, 'exchange');
    const parked = calls(a, 'park');
    const undone = calls(a, 'undo');
    const old = this.old(run);
    const staged = this.staged(a)!;
    // From the exchange on it has 24 hours, and a second day for what keeps it from looking.
    const over = (days: number) => sent.length > 0 && this.since(run.stateAt) > days * FIX_CLEANING_MS;
    const outOfTime = (now: Sides) =>
      this.holds(now.e, old, staged) === 'old'
        ? this.decide('not_fixed', 'The two files were not exchanged in 24 hours. The old file is on the episode.')
        : this.decide('needs_staff', `The exchange was still half done after 24 hours. ${this.placed(run, a, now)} Nothing was deleted.`);
    // What a command did counts only once nothing works on the show: Sonarr runs a scan beside an import, and says that both worked.
    if (!(await this.filesQuiet(run))) return over(2) ? outOfTime(await this.sides(run)) : wait(FILES_BUSY);
    const sides = await this.sides(run);
    const e = this.holds(sides.e, old, staged);
    const p = this.holds(sides.p, old, staged);
    const unread = [...sent, ...parked, ...undone].filter((c) => c.result === undefined);
    for (const c of unread) await this.settle(c.id, { e, p });
    await this.remember(sides, { e, p });

    if (e === 'new' && p === 'old') {
      await moveEpisodeFixRun({ ...this.own(), to: 'cleaning' });
      return GO;
    }
    if (e === 'old' && sent.length > 0) {
      const left = await this.markAgain(run, sides.e.file!);
      if (left) return typeof left === 'object' && over(2) ? this.decide('needs_staff', `The mark could not be written on the old file again in two days. ${this.placed(run, a, sides)} Nothing was deleted.`) : left;
    }
    // A supervised run stops between the two commands, once the episode has a file.
    if (unread.some((c) => c.kind !== 'park') && e !== 'none' && this.deps.maxSteps !== undefined) return GO;
    // A person put the old file back, or the exchange never worked, and somebody asked for a stop: then it is not exchanged again.
    if (sent.length > 0 && run.stopRequestedAt && e === 'old' && (p === 'new' || p === 'none')) return this.decide('stopped', 'Stopped by a person. The old file is on the episode.', false);
    if (sent.length === 0) {
      if (!this.unchanged(run, sides.e)) return this.decide('superseded', "The episode's file was replaced another way before the exchange. The old file is gone from it.");
      if (p !== 'new' || sides.p.file!.id !== staged.id) return this.decide('not_fixed', 'The spare episode no longer holds our copy. What it holds now was left alone.');
      // In the exchange each of the two has no record for a moment, and a scan then goes by the name.
      const misnamed = (await this.misnamed(old.path, sides, [run.episodeIds])) ?? (await this.misnamed(staged.path, sides, [run.stagingEpisodeIds, run.episodeIds]));
      if (misnamed) return this.decide('not_fixed', `The two files were not exchanged: ${misnamed} A scan during the exchange could put it there. Rename the file in Sonarr first, then press Fix again.`);
    } else if (e === 'other' || p === 'other') {
      return this.decide('needs_staff', `${THIRD_FILE} ${this.placed(run, a, sides)}`);
    }

    const { former, fresh } = sent.length > 0 ? this.exchanged(run, sent[0]!) : { former: await this.entry(run, sides.e.file!, run.stagingEpisodeIds), fresh: await this.entry(run, sides.p.file!, run.episodeIds) };
    // The old file gets its place before anything else is looked at, however late it is. The first command is never sent again now.
    if (e === 'new' && parked.length < FIX_PARK_SENDS && !over(2)) return this.link(run, a, 'park', former, { e, p });
    // Its time is over, and the episode has no file: the way back is sent before the run says so.
    if (over(1) && e === 'none' && p !== 'old' && undone.length < FIX_UNDO_SENDS) return this.link(run, a, 'undo', { ...former, episodeIds: run.episodeIds }, { e, p });
    if (over(1)) return outOfTime(sides);
    const [rival] = sent.length > 0 && e === 'old' ? await this.rivalsNow(run, a) : [];
    if (rival) return this.decide('not_fixed', `${rivalText(rival)} The old file is on the episode.`);
    if (e !== 'new' && sent.length < FIX_EXCHANGE_SENDS) return this.link(run, a, 'exchange', fresh, { e, p }, former);
    // Everything was sent and the spare episode reads empty: look at the folder before anything is concluded from that.
    // Not while E is empty: that scan would put the old file there without its mark.
    if (e !== 'none' && p === 'none' && this.mayHideACopy(a, run.stateAt)) return this.look(run);
    if (e === 'new') {
      const where = { there: 'The old file is on the disk without a place in Sonarr. Nothing was deleted.', gone: `The old file is not on the disk any more, and this run ${askedToDelete([a], old) ? 'had asked Sonarr to delete it' : 'did not delete it'}.`, unknown: 'Whether the old file is still on the disk could not be read. Nothing was deleted.' };
      return this.decide('needs_staff', `The new copy is in place. ${where[await this.oldOnDisk(run)]}`);
    }
    // The new file never came. What is left of it on P can be removed.
    if (e === 'old') {
      await moveEpisodeFixRun({ ...this.own(), to: 'rejecting', set: { oldFileId: sides.e.file!.id } });
      return GO;
    }
    // The old file is the only one with a place in Sonarr, and moving it would take that away for a moment.
    if (p === 'old') return this.decide('needs_staff', `The new copy is gone from the episode, and this run did not take it away. ${this.placed(run, a, sides)} Nothing was deleted.`);
    if (undone.length >= FIX_UNDO_SENDS) {
      const where = { there: 'It is still on the disk, and nothing was deleted.', gone: `It is not on the disk any more, and this run ${askedToDelete([a], old) ? 'had asked Sonarr to delete it' : 'did not delete it'}.`, unknown: 'Whether it is still on the disk could not be read. Nothing was deleted.' };
      return this.decide('needs_staff', `The old file could not be put back on the episode. ${where[await this.oldOnDisk(run)]}`);
    }
    return this.link(run, a, 'undo', { ...former, episodeIds: run.episodeIds }, { e, p });
  }
  /** Sonarr gives a file a new id with each command, and a rename keeps it. */
  private async remember(sides: Sides, { e, p }: { e: Holds; p: Holds }): Promise<void> {
    await rememberEpisodeFixFiles({ ...this.own(), ...(p === 'old' ? { old: sides.p.file!.id } : {}), ...(e === 'new' ? { fresh: sides.e.file!.id } : {}) });
  }
  /** What each side holds, for a report. */
  private placed(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, sides: Sides): string {
    const old = this.old(run);
    const staged = this.staged(a)!;
    if (run.stagingSeriesId !== null) {
      const has = { old: 'The episode has the old file', new: 'The new copy is in place', none: 'The episode has no file', other: 'The episode has another file' }[this.onE(run, a, sides.e)];
      const also = this.holds(sides.p, old, staged) === 'new' ? ' The new copy is on the staging show as well.' : '';
      const safe = this.isSafe(run, sides.s) ? 'The old file is safe on the staging show.' : sides.s?.kind === 'gone' ? 'The staging show is no longer in Sonarr, and the safe copy of the old file can still be in its folder.' : 'Sonarr does not list the safe copy of the old file on the staging show.';
      return `${has}. ${safe}${also}`;
    }
    const on = (side: Side) => ({ old: 'the old file', new: 'the new copy', none: 'no file', other: side.kind === 'mixed' ? 'more than one file' : 'another file' })[this.holds(side, old, staged)];
    const [e, p] = [on(sides.e), on(sides.p)];
    return `${e === 'the new copy' ? 'The new copy is in place' : `The episode has ${e}`}, and ${p === 'no file' ? 'the spare episode has no file' : `${p} is on the spare episode`}.`;
  }
  /** The two entries as they were first sent. A run of an older image has both in one command: they are told apart by their episodes. */
  private exchanged(run: EpisodeFixRunRow, call: EpisodeFixCall): { former: SonarrManualImportFile; fresh: SonarrManualImportFile } {
    const files = [...(call.intent.files as SonarrManualImportFile[]), ...(call.intent.former ? [call.intent.former as SonarrManualImportFile] : [])];
    const toE = (f: SonarrManualImportFile) => f.episodeIds.some((id) => run.episodeIds.includes(id));
    return { former: files.find((f) => !toE(f))!, fresh: files.find(toE)! };
  }
  /**
   * Does the name of this file say other episodes than one of these sets? A file without a record goes where its name says when the next
   * scan comes, over the file of that episode when that is no better, and the next download for it would then delete this one.
   */
  private async misnamed(path: string, sides: Sides, allowed: readonly (readonly number[])[]): Promise<string | null> {
    const { parsedEpisodeInfo: said, episodes } = await this.sonarr.parsePath(path);
    const at = (season: number, n: number) => sides.episodes.find((x) => x.seasonNumber === season && x.episodeNumber === n)?.id;
    // The numbers first: a scan of the library takes them as they are. A date or a running number only Sonarr can tell.
    const numbers = said?.episodeNumbers ?? [];
    const ids = numbers.length > 0 && said?.seasonNumber != null ? numbers.map((n) => at(said.seasonNumber!, n)) : (episodes ?? []).map((x) => x.id);
    if (ids.length > 0 && allowed.some((set) => set.length === ids.length && set.every((id) => ids.includes(id)))) return null;
    const label = sides.episodes.filter((x) => ids.includes(x.id)).map((x) => episodeLabel(x.seasonNumber, x.episodeNumber, '').trim()).join(' + ');
    return `Sonarr reads ${label ? `another episode (${label})` : 'no episode it knows'} in the name of ${path}.`;
  }

  /**
   * One command that only rewrites Sonarr's records: the file is already in the series folder. It names every episode of the file and never
   * a download id. Sent only while nothing else works on the series' files, and only when a read made in the same step finds both sides as
   * they were judged. Both files get the mark. `former`: the other entry, saved with the first command, because Sonarr lists a file
   * without a record nowhere.
   */
  private async link(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, kind: 'exchange' | 'park' | 'undo', file: SonarrManualImportFile, judged: { e: Holds; p: Holds }, former?: SonarrManualImportFile): Promise<Step> {
    // Nothing is half done while E has the old file and P the new one, so that is a start, a second try included.
    const start = kind === 'exchange' && judged.e === 'old' && judged.p === 'new';
    const look = await this.lastLook(run, a, { start, empty: judged.e === 'none', ofShow: kind === 'exchange' && judged.e === 'old' });
    if ('wait' in look) return look;
    const { again, commands } = look;
    const old = this.old(run);
    const staged = this.staged(a)!;
    const first = kind === 'exchange' && calls(a, kind).length === 0;
    const asJudged =
      this.holds(again.e, old, staged) === judged.e &&
      this.holds(again.p, old, staged) === judged.p &&
      (!first || (again.e.file!.id === old.id && again.p.file!.id === staged.id));
    if (!asJudged || this.isBusy(commands, run)) return GO;
    const other = await this.keepsFromExchange(look);
    if (other) return other;
    const mark = run.keepMark?.marks.at(-1) as ManualImportQuality | undefined;
    if (!mark) return this.decide('needs_staff', 'The old file has no mark on record, so the two files were not exchanged any further.');
    const files = [{ ...file, quality: mark }];
    // The new file's own quality is on record before the mark is written over it.
    const own = kind === 'exchange' && !isKeepMark(file.quality) ? { original: file.quality as Record<string, unknown>, path: staged.path, size: staged.size } : undefined;
    await this.begin(kind, { files, before: judged, ...(former ? { former } : {}) }, start, own);
    this.stayUntil = this.now().getTime() + (this.deps.passMs ?? FIX_PASS_MS);
    return this.sendImport(files);
  }

  /**
   * The last look before a command of the exchange. `start`: nothing is half done yet, so everything that could come between is looked at.
   * `empty`: the episode has no file, and every minute counts more than all of that.
   */
  private async lastLook(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, o: { start: boolean; empty: boolean; ofShow: boolean }): Promise<{ wait: string } | { again: Sides; commands: ArrCommandStatus[]; rivals: Rival[]; copies: string[]; ofShow: Array<{ id: string | null; title: string }>; may: MayLand | null }> {
    if (o.start && !(await this.searchesQuiet(run))) return { wait: A_SEARCH };
    // The same question as before a delete. A client can take a minute to answer, so the reads of Sonarr come after it.
    const may = o.start ? await this.mayLand(run, true) : null;
    if (!(await this.filesQuiet(run))) return { wait: FILES_BUSY };
    // The last look. A schedule or a list that cannot be read sends nothing: the read throws, and the next pass looks again. With no file
    // on the episode, every minute counts more than all of that: a file with the mark goes there at once.
    // The schedule comes before the commands: Sonarr fills it at its start right after it has put its queued commands back, so with the
    // whole list there the commands are all there too (4.0.20.3012). A list without these two is not filled yet.
    const { tasks, now } = o.empty ? { tasks: null, now: null } : await this.sonarr.listTasks();
    if (tasks && !['Housekeeping', 'RefreshSeries'].every((name) => tasks.some((t) => t.taskName === name))) return { wait: TASKS_NOT_THERE };
    const [again, commands, rivals, copies, ofShow] = await Promise.all([
      this.sides(run),
      this.sonarr.listCommands(),
      o.start ? this.rivalsNow(run, a) : [],
      o.start ? this.copiesOfFixes(run) : [],
      o.ofShow ? this.downloadsOfShow(run, a.downloadId) : [],
    ]);
    // By Sonarr's own clock when it tells: two minutes are little between two clocks.
    const soon = (at: string) => !(Date.parse(at) - (now ?? this.now()).getTime() >= FIX_TASK_SOON_MS);
    if (tasks?.some((t) => BESIDE_AN_IMPORT.has(t.taskName) && t.interval !== 0 && soon(t.nextExecution))) return { wait: TASK_SOON };
    return { again, commands, rivals, copies, ofShow, may };
  }
  /** What that look found in the way. */
  private async keepsFromExchange({ rivals, copies, ofShow, may }: { rivals: Rival[]; copies: string[]; ofShow: Array<{ id: string | null; title: string }>; may: MayLand | null }): Promise<Step | null> {
    if (copies.length > 0) return this.decide('not_fixed', `The two files were not exchanged: a download of a Fix for this episode is still there (${copies.join(', ')}).`);
    if (rivals[0]) return this.decide('not_fixed', `${rivalText(rivals[0])} The two files were not exchanged.`);
    if (may?.found[0]) return waitForOther(waitsForRival(may.found[0]));
    if (may && may.silent.length > 0) return waitForOther(waitsForAnswer(may.silent));
    return ofShow[0] ? waitForOther(waitsForDownload(ofShow[0])) : null;
  }

  /** A library file as Sonarr's own import screen would send it. `from` and `to`: the shows it lies in and goes to. */
  private async entry(run: EpisodeFixRunRow, f: FileOnDisk, episodeIds: number[], from = run.seriesId, to = run.seriesId): Promise<SonarrManualImportFile> {
    const season = f.raw.seasonNumber ?? run.seasonNumber;
    const c = (await this.sonarr.listSeasonImportCandidates(from, season)).find((x) => x.path === f.path);
    if (!c?.quality) throw Object.assign(new Error(`Sonarr did not list ${f.path} for import`), { code: 'ARR_FILE_NOT_LISTED' });
    return {
      path: c.path,
      seriesId: to,
      episodeIds,
      ...(c.releaseGroup ? { releaseGroup: c.releaseGroup } : {}),
      quality: c.quality,
      languages: c.languages ?? [],
      indexerFlags: c.indexerFlags ?? 0,
      ...(c.releaseType ? { releaseType: c.releaseType } : {}),
    };
  }

  // ---- With the Staging Show (decision 16) --------------------------------------------------------------------------

  /**
   * What E holds. The old file is known by its path and size. Sonarr names a file that comes from the Staging Show, so after the exchange or
   * the way back only the exact size tells the two apart: they are not exchanged when they have the same one.
   */
  private onE(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, e: Side): Holds {
    if (e.kind === 'none' || e.kind === 'dangling') return 'none';
    if (e.kind !== 'file') return 'other';
    const old = this.old(run);
    if (same(e.file, old)) return 'old';
    if (calls(a, 'exchange').length === 0) return 'other';
    return e.file.size === this.staged(a)?.size ? 'new' : e.file.size === old.size ? 'old' : 'other';
  }
  private lookedSince(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow | null, kind: 'look' | 'rescan', at: string): boolean {
    return [...(run.safeCopy?.calls.filter((c) => c.kind === kind) ?? []), ...(a ? calls(a, kind) : [])].some((c) => c.result?.status === 'completed' && new Date(c.at) >= new Date(at));
  }

  /**
   * THE SAFE COPY, the first thing a run with the Staging Show does after its diagnosis. Null: it was read back, whole, and the episode is as it was.
   * Until then the old file has nothing that another file does not have: Sonarr replaces it by any copy that it takes for better.
   */
  private async makeSafeCopy(run: EpisodeFixRunRow): Promise<Step | null> {
    if (!(await this.filesQuiet(run))) return wait(FILES_BUSY);
    const sides = await this.sides(run);
    const [old, s, safe] = [this.old(run), sides.s!, run.safeCopy];
    if (!this.unchanged(run, sides.e)) return this.decide('superseded', 'The file changed while the safe copy of it was made.');
    if (s.kind === 'gone' || sides.p.kind === 'gone') return this.decide('not_fixed', STAGING_GONE);
    if (safe?.file) return this.isSafe(run, s) ? null : this.decide('not_fixed', SAFE_COPY_GONE);
    const sent = safe?.calls.filter((c) => c.kind === 'save') ?? [];
    const last = sent.at(-1);
    const settle = (result: Record<string, unknown>, file?: { id: number; path: string; size: number }) => settleEpisodeFixSafeCall({ ...this.own(), callId: last!.id, result, file });
    if (s.kind !== 'none') {
      if (!last || s.kind !== 'file') return this.decide('not_fixed', 'Nothing was downloaded: the staging show got a file of its own.');
      const copy = { id: s.file.id, path: s.file.path, size: s.file.size ?? 0 };
      // Both sizes: what Sonarr wrote down, and what lies on the disk.
      const there = copy.size === old.size ? await this.onDisk(copy) : 'gone';
      if (there === 'unknown') return wait('Sonarr to show the safe copy on the disk');
      if (last.result !== undefined) return this.decide('not_fixed', 'Nothing was downloaded: the safe copy of the old file is not complete.');
      await settle({ found: 'file', file: copy, complete: there === 'there' }, there === 'there' ? copy : undefined);
      return GO;
    }
    // A copy that was cut off can lie there without a record.
    if (last && !this.lookedSince(run, null, 'look', last.at)) return this.look(run);
    if (last && last.result === undefined) await settle({ found: 'none' });
    if (sent.length >= FIX_SAVE_SENDS) return this.decide('not_fixed', 'Nothing was downloaded: Sonarr could not make a safe copy of the old file. Its disk may be full.');
    const setting = await getFixStagingShow(this.deps.db);
    const { problems } = await readStagingShow(this.sonarr, { seriesId: run.stagingSeriesId, tvdbId: setting.tvdbId });
    if (problems.length > 0) return this.decide('not_fixed', `Nothing was downloaded: the staging show cannot be used. ${problems.join(' ')}`);
    if ((await this.onDisk(old)) !== 'there') return wait('Sonarr to see the current file on the disk');
    const entry = await this.entry(run, sides.e.file!, run.safeEpisodeIds, run.seriesId, run.stagingSeriesId!);
    const file = { ...entry, quality: ((await this.ownQuality(run, sides.e.file!.raw as SonarrEpisodeFileRecord)) as ManualImportQuality | null) ?? entry.quality };
    // Right before it is sent: with another download on its way, Sonarr may delete the old file while it is being copied.
    const { found, silent } = await this.mayLand(run, true);
    const first = found.find((w) => w.state !== 'stuck');
    if (first) return waitForOther(first.from === 'queue' ? `another copy that is on its way to this episode: ${named(first)}` : waitsForUnlisted(first));
    if (silent.length > 0) return wait(waitsForAnswer(silent));
    const [again, commands] = await Promise.all([this.sides(run), this.sonarr.listCommands()]);
    if (!this.unchanged(run, again.e) || again.s!.kind !== 'none' || this.isBusy(commands, run)) return GO;
    await this.beginSafe('save', { files: [file], size: old.size });
    return this.sendImport([file], 'copy');
  }

  /**
   * THE EXCHANGE when E has no spare episode beside it: Sonarr deletes the file on E and moves the new one there. What stops in between leaves E
   * empty, and every pass reads E first. Empty: the same once more when the new file is still at its place, else the way back, a copy of the safe copy.
   */
  private async swapping(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step> {
    const sent = calls(a, 'exchange');
    const undone = calls(a, 'undo');
    const old = this.old(run);
    const staged = this.staged(a)!;
    const over = (days: number) => sent.length > 0 && this.since(run.stateAt) > days * FIX_CLEANING_MS;
    const give = async (why: string) => this.decide('needs_staff', `${why} ${this.placed(run, a, await this.sides(run))} Nothing was deleted by this run since then.`);
    if (!(await this.filesQuiet(run))) return over(2) ? give('The exchange was still half done after two days.') : wait(FILES_BUSY);
    const sides = await this.sides(run);
    const e = this.onE(run, a, sides.e);
    const p: Holds = this.holds(sides.p, old, staged);
    const safe = this.isSafe(run, sides.s);
    // The way back needs the safe copy and the show's folder. A share that is away answers like an empty folder.
    const way = e === 'none' && sent.length > 0 ? await this.wayBack(run) : null;
    for (const c of [...sent, ...undone].filter((x) => x.result === undefined)) await this.settle(c.id, { e, p, safe, ...(way === 'unread' ? { away: true } : {}) });
    this.bare = e === 'none' ? 'none' : null;

    if (e === 'new') {
      const file = sides.e.file!;
      await rememberEpisodeFixFiles({ ...this.own(), fresh: file.id, freshPath: file.path });
      const left = await this.markFresh(await this.runNow(), file);
      if (left) return typeof left === 'object' && over(2) ? give('The mark could not be written on the new file in two days.') : left;
      await moveEpisodeFixRun({ ...this.own(), to: 'cleaning' });
      return GO;
    }
    if (e === 'other') {
      return sent.length === 0
        ? this.decide('superseded', "The episode's file was replaced another way before the exchange. The old file is gone from it.")
        : give('During the exchange the episode got another file than the two of this run.');
    }
    if (sent.length === 0) {
      if (!this.unchanged(run, sides.e)) return this.decide('superseded', "The episode's file was replaced another way before the exchange. The old file is gone from it.");
      if (p !== 'new' || sides.p.file!.id !== staged.id) return this.decide('not_fixed', 'The spare episode no longer holds our copy. What it holds now was left alone.');
      if (!safe) return this.decide('not_fixed', SAFE_COPY_GONE);
      if (old.size === staged.size) return this.decide('not_fixed', 'The new copy has exactly the size of the old file, so after the exchange nobody could tell which of them is on the episode. The two files were not exchanged.');
      return this.swap(run, a, 'exchange', await this.entry(run, sides.p.file!, run.episodeIds, run.stagingSeriesId!, run.seriesId), e);
    }
    const fresh = (sent[0]!.intent.files as SonarrManualImportFile[])[0]!;
    if (e === 'old') {
      const file = sides.e.file!;
      if (file.id !== old.id || file.path !== old.path) {
        await patchEpisodeFixRun({ ...this.own(), set: { oldFileId: file.id, oldPath: file.path } });
        return GO;
      }
      // A Sonarr that stops right after it deleted the file still has its record (rig, 2027-01-01). Only the disk says that the episode has it.
      const lies = await this.oldOnDisk(run);
      if (lies !== 'there') {
        this.bare = lies === 'gone' ? 'none' : 'unknown';
        const last = calls(a, 'rescan').at(-1);
        const again = !last || new Date(last.at) < new Date([...sent, ...undone].at(-1)!.at) || this.since(last.at) >= FIX_REMOVAL_RETRY_MS;
        if (again && (await this.homeAnswers(run))) {
          const scan = await this.scan(run, 'rescan');
          if (!('wait' in scan)) return GO;
        }
        return over(2) ? give('Sonarr lists the old file on the episode, and it is not on the disk.') : wait('Sonarr to see what is on the disk for the episode');
      }
      const left = await this.markAgain(run, file);
      if (left) return typeof left === 'object' && over(2) ? give('The mark could not be written on the old file again in two days.') : left;
      if (run.stopRequestedAt) return this.decide('stopped', 'Stopped by a person. The old file is on the episode.', false);
      if (undone.length > 0) return this.decide('not_fixed', 'The new copy did not get onto the episode, and the old file was put back from its safe copy.');
      if (over(1)) return this.decide('not_fixed', 'The two files were not exchanged in 24 hours. The old file is on the episode.');
      const [rival] = await this.rivalsNow(run, a);
      if (rival) return this.decide('not_fixed', `${rivalText(rival)} The old file is on the episode.`);
      if (p === 'new' && safe && sent.length < FIX_EXCHANGE_SENDS) return this.swap(run, a, 'exchange', fresh, e);
      await moveEpisodeFixRun({ ...this.own(), to: 'rejecting' });
      return GO;
    }
    // The episode is empty. Nothing is sent before both folders can be read: it would fail, and the tries are counted.
    if (way === 'unread') return over(2) ? give('The episode is empty, and for two days the folder of its show or the one with the safe copy could not be read.') : wait('Sonarr to read the disk again: the episode has no file until then');
    // The new file is at its place on the staging show, or already in the show's folder without a record, or gone.
    if (undone.length === 0) {
      const there = p === 'new' && (await this.onDisk(staged)) === 'there';
      if (there && sent.length < FIX_EXCHANGE_SENDS && !run.stopRequestedAt && !over(1)) return this.swap(run, a, 'exchange', fresh, e);
      if (!there && !this.lookedSince(run, a, 'rescan', sent.at(-1)!.at)) {
        const scan = await this.scan(run, 'rescan');
        if ('wait' in scan) return over(2) ? give('The exchange was still half done after two days.') : scan;
        // A scan that did not work says nothing about the file, and the episode does not wait for the next one.
        if (this.onE(run, a, scan.sides.e) !== 'none') return GO;
      }
    }
    if (way === 'gone') return give('The episode is empty, and the safe copy of the old file is not in its folder any more.');
    // One that failed while a folder could not be read says nothing about the next one.
    if (undone.filter((c) => c.result?.away !== true).length >= FIX_WAY_BACK_TRIES) return give('The episode is empty, and the old file could not be put back on it.');
    if (over(2)) return give('The episode is empty, and in two days the old file could not be put back on it.');
    const before = undone.at(-1);
    if (before && this.since(before.at) < FIX_WAY_BACK_PAUSES_MS[Math.min(undone.length, FIX_WAY_BACK_PAUSES_MS.length) - 1]!) return wait('the next try to put the old file back on the episode');
    const saved = (run.safeCopy!.calls.find((c) => c.kind === 'save')!.intent.files as SonarrManualImportFile[])[0]!;
    return this.swap(run, a, 'undo', { ...saved, path: run.safeCopy!.file!.path, seriesId: run.seriesId, episodeIds: run.episodeIds }, e);
  }
  /** Can Sonarr read the folder of the episode's show? */
  private async homeAnswers(run: EpisodeFixRunRow): Promise<boolean> {
    try {
      return await folderAnswers(this.sonarr, (await this.sonarr.getSeriesById(run.seriesId)).path);
    } catch (err) {
      if (!isUpstream(err)) throw err;
      return false;
    }
  }
  /** The safe copy by the disk alone. Its folder can be empty without it, and then the one above says whether that is an answer. */
  private async safeOnDisk(made: { path: string; size: number }): Promise<'there' | 'changed' | 'gone' | 'unread'> {
    const folder = made.path.slice(0, made.path.lastIndexOf('/'));
    try {
      const { files } = await this.sonarr.listFolder(folder);
      const file = files.find((f) => f.path === made.path);
      return file ? (file.size === made.size ? 'there' : 'changed') : (await folderAnswers(this.sonarr, folder)) ? 'gone' : 'unread';
    } catch (err) {
      if (!isUpstream(err)) throw err;
      return 'unread';
    }
  }
  /** Before the old file goes back onto an empty episode, by the disk: Sonarr can have lost the staging show or its record. */
  private async wayBack(run: EpisodeFixRunRow): Promise<'open' | 'unread' | 'gone'> {
    const made = run.safeCopy?.file;
    if (!made) return 'gone';
    const [home, copy] = [await this.homeAnswers(run), await this.safeOnDisk(made)];
    return !home || copy === 'unread' ? 'unread' : copy === 'there' ? 'open' : 'gone';
  }
  private async runNow(): Promise<EpisodeFixRunRow> {
    return (await readEpisodeFixRun({ db: this.deps.db, runId: this.runId })).run;
  }

  /**
   * One file onto E, with its own quality, because Sonarr writes that into its name. Never with a download id. Over a file it is sent only when
   * the last look finds the three places as they have to be: after this command the file on E is gone.
   */
  private async swap(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, kind: 'exchange' | 'undo', file: SonarrManualImportFile, e: 'old' | 'none'): Promise<Step> {
    const start = e === 'old';
    const look = await this.lastLook(run, a, { start, empty: !start, ofShow: start });
    if ('wait' in look) return look;
    const { again, commands } = look;
    if (this.onE(run, a, again.e) !== e || this.isBusy(commands, run)) return GO;
    if (start) {
      if (!this.unchanged(run, again.e) || this.holds(again.p, this.old(run), this.staged(a)!) !== 'new' || !this.isSafe(run, again.s)) return GO;
      const other = await this.keepsFromExchange(look);
      if (other) return other;
      // Sonarr's record of the safe copy is not enough: the next command deletes the only other one.
      if ((await this.onDisk(again.s.file as Known)) !== 'there') return wait('Sonarr to show the safe copy on the disk');
    }
    const staged = this.staged(a)!;
    const own = kind === 'exchange' ? { original: file.quality as Record<string, unknown>, path: staged.path, size: staged.size } : undefined;
    await this.begin(kind, { files: [file], before: { e } }, start, own);
    this.stayUntil = this.now().getTime() + (this.deps.passMs ?? FIX_PASS_MS);
    return this.sendImport([file], kind === 'exchange' ? 'move' : 'copy');
  }

  /** The Keep Mark on the new file, at once: without it Sonarr replaces the file by any equal copy. Null: it has it. */
  private async markFresh(run: EpisodeFixRunRow, file: FileOnDisk): Promise<Step | null> {
    const was = run.keepMark;
    if (!was) return this.decide('needs_staff', 'The old file has no mark on record, so the new one could not be marked.');
    const last = was.calls.at(-1);
    const on = this.hasMark(run, file);
    if (last && last.result === undefined) await this.settleMark(last.id, last.kind === 'mark' ? { on } : { off: !on });
    if (on) return null;
    const wanted = await this.markWanted(run);
    const { mark, propers } = 'why' in wanted ? { mark: was.marks.at(-1) as ManualImportQuality, propers: was.propers } : wanted;
    const read = async () => {
      const f = await this.sonarr.findEpisodeFile(file.id);
      return f && f.size === file.size ? f : null;
    };
    const now = await read();
    if (!now) return GO;
    const call = await this.beginMark('mark', now, mark, { original: was.original, marks: [...was.marks.filter((m) => !sameFileQuality(m, mark)), mark], propers }, true);
    const sent = await this.sendQuality(file.id, mark);
    if (!(await this.filesQuiet(run))) return wait(FILES_BUSY);
    const after = await read();
    const done = after !== null && sameFileQuality(after.quality, mark);
    await this.settleMark(call, { on: done, ...(done ? {} : { quality: after?.quality ?? null }), ...sent });
    return done || !after ? GO : wait('Sonarr to keep the mark on the new file');
  }

  /**
   * The last step: a scan of both shows, one read of all three places, and only then the delete of the safe copy. Until then it is the way back.
   * Anything else on E than the new file: nothing is deleted.
   */
  private async deleteSafeCopy(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, deletes: readonly EpisodeFixCall[]): Promise<Step> {
    const first = deletes[0] ?? calls(a, 'rescan').find((c) => new Date(c.at) >= run.stateAt);
    const later = async (why: string): Promise<Step> =>
      this.since(first?.at ?? run.stateAt) < FIX_CLEANING_MS ? wait(why) : this.decide('needs_staff', `The safe copy of the old file was not deleted in 24 hours. ${this.placed(run, a, await this.sides(run))} It waited for ${why}.`);
    const held = (rival: Rival | { silent: string[] }) => later('silent' in rival ? waitsForAnswer(rival.silent) : waitsForRival(rival));
    const before = await this.sides(run);
    const e0 = this.onE(run, a, before.e);
    if (deletes.length === 0 && (e0 === 'none' || e0 === 'old')) {
      await moveEpisodeFixRun({ ...this.own(), to: 'exchanging', note: { found: { e: e0 } } });
      return GO;
    }
    if (before.s!.kind === 'gone') return this.decide('needs_staff', 'The staging show is no longer in Sonarr. The safe copy of the old file may still be in its folder.');
    if (await this.triedJustNow('delete_old')) return later('the next try to delete the safe copy');
    if (!(await this.searchesQuiet(run))) return later(A_SEARCH);
    const early = e0 === 'new' && first && !deletes.some((c) => c.result === undefined) ? await this.holdsDelete(run, a) : null;
    if (early) return held(early);
    const home = await this.scan(run, 'rescan');
    if ('wait' in home) return later(home.wait);
    if (home.status !== 'completed') return later('Sonarr to look at the folder again');
    const show = await this.scan(run, 'look', run.stagingSeriesId!);
    if ('wait' in show) return later(show.wait);
    if (show.status !== 'completed') return later('Sonarr to look at the folder of the staging show again');
    const { sides, commands } = show;
    if (this.isBusy(commands, run)) return GO;
    const e = this.onE(run, a, sides.e);
    const s = sides.s!;
    if (e === 'new') {
      const fresh = sides.e.file!;
      await rememberEpisodeFixFiles({ ...this.own(), fresh: fresh.id, freshPath: fresh.path });
      const unmarked = await this.markFresh(await this.runNow(), fresh);
      if (unmarked) return unmarked;
      if (sides.p.kind === 'file' && same(sides.p.file, this.staged(a))) return (await this.deleteStaged(run, sides.p.file)) ? GO : later('the copy on the staging show to be removed');
      if (sides.p.kind === 'none' && this.isSafe(run, s)) {
        const rival = await this.holdsDelete(run, a);
        if (rival) return held(rival);
        const left = await this.copiesOfFixes(run);
        if (left.length > 0) return later(`a download of a Fix for this episode to go (${left.join(', ')})`);
        // Read after those lists: one that was imported in between is on none of them any more. In Sonarr and on the disk, because the safe copy is the only other one.
        const now = await this.sides(run);
        if (this.onE(run, a, now.e) !== 'new' || now.e.file!.id !== fresh.id || !this.isSafe(run, now.s)) return GO;
        if ((await this.onDisk({ path: now.e.file!.path, size: now.e.file!.size! })) !== 'there') return later('Sonarr to see the new file on the disk');
        const call = await this.begin('delete_old', { fileId: s.file.id, path: s.file.path, size: s.file.size, newFile: { id: fresh.id, size: fresh.size } }, true);
        return (await this.deleteFile(run, call, s.file.id, 's')) ? GO : later('the safe copy to be deleted');
      }
      if (sides.p.kind === 'none' && s.kind === 'none') {
        // The worker stopped between the delete and its result, or somebody else took the safe copy away. The new file is there either way.
        const last = deletes.at(-1);
        const call = last && last.result === undefined ? last.id : await this.begin('delete_old', { path: run.safeCopy?.file?.path ?? null, alreadyGone: true });
        await this.settle(call, { gone: true });
        return GO;
      }
    } else if (deletes.length === 0 && e !== 'other') {
      await moveEpisodeFixRun({ ...this.own(), to: 'exchanging', note: { found: { e } } });
      return GO;
    }
    return this.decide('needs_staff', `After the exchange the files were not the ones the run had put there. ${this.placed(run, a, sides)} ${deletes.length === 0 ? 'Nothing was deleted.' : 'Before that this run had asked Sonarr to delete the safe copy.'}`);
  }

  /** Is the very file that the run started with on the episode, in Sonarr and on the disk? Only then the safe copy is not needed any more. */
  private async oldIsThere(run: EpisodeFixRunRow, sides: Sides): Promise<'there' | 'gone' | 'unknown'> {
    return sides.e.kind === 'file' && same(sides.e.file, this.old(run)) ? this.oldOnDisk(run) : 'gone';
  }
  /**
   * The rule at the end of a run that did not put a new copy in place: the safe copy goes only when the episode has the old file AND nothing else
   * waits for the episode. This is asked while the mark is still on the old file, and again right before the delete. A download that waits, or a
   * client that does not answer to the end of the pass, keeps it for good: the answer is written down before the mark goes, and staff clear the show (`staging-clear`).
   * Null: nothing waits, or it is written down already.
   */
  private async keepsSafeCopy(run: EpisodeFixRunRow): Promise<Step | null> {
    if (!run.safeCopy || run.ending!.keepsSafeCopy || run.safeCopy.calls.some((c) => c.kind === 'delete_safe' && c.result?.gone === true)) return null;
    const why = await this.whyKeep(run);
    if (why === null) return null;
    await keepSafeCopyAtEnd({ ...this.own(), why });
    return GO;
  }
  private async whyKeep(run: EpisodeFixRunRow): Promise<string | null> {
    for (;;) {
      try {
        const { found, silent } = await this.mayLand(run, true);
        if (found[0]) return `another download was waiting for the episode: ${named(found[0])}`;
        if (silent.length === 0) {
          const [fix] = await this.copiesOfFixes(run);
          return fix === undefined ? null : `a download of a Fix was waiting for the episode (${fix})`;
        }
        if (this.now().getTime() >= this.until) return `${silent.join(' and ')} did not answer, so nobody knows whether another download waits for the episode`;
      } catch (err) {
        // Without Sonarr this pass ends, and nothing was deleted or let go.
        if (!isClientSilent(err)) throw err;
        if (this.now().getTime() >= this.until) return 'a download client did not answer, so nobody knows whether another download waits for the episode';
      }
      await this.nap();
    }
  }
  /** At the end: the safe copy goes when the episode has the old file and nothing waits for it. In every other case it stays. Null: nothing is left to do here. */
  private async takeSafeCopyAway(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow | null): Promise<Step | null> {
    const safe = run.safeCopy;
    const last = safe?.calls.filter((c) => c.kind !== 'look').at(-1);
    if (!safe || !last || run.ending!.keepsSafeCopy) return null;
    if (!(await this.filesQuiet(run))) return wait(FILES_BUSY);
    const sides = await this.sides(run);
    const s = sides.s!;
    if (last.result === undefined) await settleEpisodeFixSafeCall({ ...this.own(), callId: last.id, result: last.kind === 'save' ? { found: s.kind } : { gone: s.kind === 'none' } });
    const old = await this.oldIsThere(run, sides);
    const late = this.since(run.ending!.at) >= FIX_CLEANING_MS;
    if (old === 'unknown' && !late) return wait('Sonarr to show the current file on the disk');
    if (old !== 'there' || s.kind === 'gone') return null;
    if (s.kind === 'none') {
      // A copy that was cut off has no record before a scan.
      if (last.kind === 'delete_safe' || this.lookedSince(run, a, 'look', last.at)) return null;
      return late ? null : this.look(run);
    }
    // Ours: what was read back. Without that only a file of exactly the old one's size. Anything else can be somebody's, a part of our own copy too: staff look at it.
    const ours = s.kind === 'file' && (safe.file ? this.isSafe(run, s) : s.file.size === run.oldSize);
    if (!ours || late) return null;
    if (last.kind === 'delete_safe' && this.since(last.at) < FIX_REMOVAL_RETRY_MS) return wait('the next try to delete the safe copy');
    // The mark is off by now, and something can have come since it was asked. The episode is read after the lists: what was imported in between is
    // on none of them any more.
    const kept = await this.keepsSafeCopy(run);
    if (kept) return kept;
    if ((await this.oldIsThere(run, await this.sides(run))) !== 'there') return GO;
    const call = await this.beginSafe('delete_safe', { fileId: s.file.id, path: s.file.path, size: s.file.size });
    return (await this.deleteFile(run, call, s.file.id, 's')) ? GO : wait('the safe copy to be deleted');
  }
  /** What the Staging Show holds now: no record, and no file in its folder? Else it stays taken until staff clear it. */
  private async stagingHolds(run: EpisodeFixRunRow): Promise<'nothing' | 'something' | 'unread'> {
    try {
      const show = await this.sonarr.getSeriesById(run.stagingSeriesId!);
      const [episodes, files, onDisk] = await Promise.all([this.sonarr.listEpisodes(show.id), this.sonarr.listEpisodeFileReleases(show.id), filesUnder(this.sonarr, show.path)]);
      if (onDisk.length === 0 && !(await folderAnswers(this.sonarr, show.path))) return 'unread';
      return files.length === 0 && onDisk.length === 0 && episodes.every((x) => !x.hasFile) ? 'nothing' : 'something';
    } catch (err) {
      if (!isUpstream(err)) throw err;
      return 'unread';
    }
  }

  // ---- After the exchange ------------------------------------------------------------------------------------------

  private async cleaning(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step> {
    const deletes = calls(a, 'delete_old');
    if (!deletes.some((c) => c.result?.gone === true)) return run.stagingSeriesId === null ? this.deleteOld(run, a, deletes) : this.deleteSafeCopy(run, a, deletes);
    const staged = this.staged(a)!;
    const sides = await this.sides(run);
    const lostIt = 'The old file was deleted, and now the episode does not hold the new one.';
    // The id survives a rename; the path does not.
    const file = sides.e.kind === 'file' && sides.e.file.size === staged.size ? sides.e.file : null;
    if (!file) return this.decide('needs_staff', lostIt);
    // The new file's own quality first: renaming writes the quality into the name.
    const deleted = new Date(deletes.find((c) => c.result?.gone === true)!.resultAt!);
    const marked = await this.freshMarkOff(run, file, this.since(deleted) >= FIX_CLEANING_MS);
    if (marked !== null && marked !== 'kept') return marked;
    let renameFailed = false;
    const season = file.raw.seasonNumber ?? run.seasonNumber;
    const due = async () => (await this.sonarr.listRenamePreview(run.seriesId, season)).some((r) => r.episodeFileId === file.id);
    if (marked === null && (await due())) {
      const last = lastCall(a, 'rename');
      const first = calls(a, 'rename')[0];
      renameFailed = !!first && this.since(first.at) >= FIX_CLEANING_MS;
      if (!renameFailed) {
        if (last && this.since(last.at) < FIX_RENAME_RETRY_MS) return wait('the next try to rename the new file');
        const call = await this.begin('rename', { fileId: file.id, path: file.path });
        const command = await this.write.renameFiles(run.seriesId, [file.id]);
        const status = await this.commandEnd(command.id);
        const renamed = !(await due());
        await this.settle(call, { renamed, status });
        return renamed ? GO : wait('the next try to rename the new file');
      }
    }
    if (calls(a, 'title_check').length === 0) {
      const call = await this.begin('title_check', { fileId: file.id });
      const carried = await carryTitleCheckForward({
        db: this.deps.db,
        seriesId: run.seriesId,
        mediaItemId: run.mediaItemId,
        oldFileId: this.old(run).id,
        newFileId: file.id,
        names: [a.releaseTitle],
        episodes: sides.episodes.map((x) => ({ id: x.id, seasonNumber: x.seasonNumber, episodeNumber: x.episodeNumber, title: x.title ?? null })),
        fileEpisodeIds: run.episodeIds,
        now: this.now(),
      });
      await this.settle(call, { ...carried });
    }
    if (calls(a, 'subtitles').length === 0) {
      const call = await this.begin('subtitles', { seriesId: run.seriesId });
      try {
        await this.deps.arr.write.bazarr.searchSeriesSubtitles(run.seriesId);
        await this.settle(call, { ok: true });
      } catch (err) {
        if (!isUpstream(err)) throw err;
        await this.settle(call, { ok: false, error: episodeFixErrorText(err) });
      }
    }
    await this.block('block_old', a, async () => Number(run.diagnosis.oldGrabId ?? 0) || null);
    // Sonarr takes an imported download out of the client. One it left there would be imported onto the episode one day.
    const left = await this.whereIs(a.downloadId!);
    // Read again: it may have been asked for in this very step.
    const cleared = calls(await this.attempt(), 'subtitles')[0]!;
    if ((left.record || left.job) && this.since(cleared.at) < FIX_CLEANING_MS) {
      return (await this.gone(a.downloadId!)) ? GO : wait('our download to leave the download client');
    }
    const end = await this.sides(run);
    if (end.e.kind !== 'file' || end.e.file.size !== staged.size) return this.decide('needs_staff', lostIt);
    const notes = [
      `Replaced with ${a.releaseTitle}.`,
      left.record || left.job ? `The download (${a.downloadId}) is still in the download client and could not be removed in 24 hours.` : '',
      renameFailed ? 'The new file plays but could not be renamed in 24 hours.' : '',
      run.diagnosis.wrongContent === true ? "Watch marks were left as they are: they may belong to the episode the old file really was." : '',
    ];
    const mark = await this.markNote(run, end);
    if (mark) notes.push(mark.reason);
    await this.finish(run, 'completed', notes.filter(Boolean).join(' '), renameFailed || left.record !== null || left.job !== null || mark !== null, end, false, mark);
    return 'done';
  }

  /** Decision 2: nothing importing, a fresh scan, one read of both sides, and only then the delete. */
  private async deleteOld(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, deletes: readonly EpisodeFixCall[]): Promise<Step> {
    // The 24 hours count from the first try, and are looked at after a try: a run that was paused gets one first.
    // What holds up the first scan can also last for ever, and then they count from the exchange.
    const first = deletes[0] ?? calls(a, 'rescan')[0];
    const later = async (why: string, said?: string): Promise<Step> => {
      if (this.since(first?.at ?? run.stateAt) < FIX_CLEANING_MS) return wait(why);
      return this.decide('needs_staff', `The old file was not deleted in 24 hours. ${this.placed(run, a, await this.sides(run))}${said ? ` ${said}` : ''}`);
    };
    const kept = (rival: Rival | { silent: string[] }): Promise<Step> | Step =>
      'silent' in rival
        ? later(waitsForAnswer(rival.silent), `${rival.silent.join(' and ')} did not answer, so nobody knows whether another download for this episode is there.`)
        : rival.onP && rival.placed
        ? this.decide('needs_staff', `The new copy is in place, and the old file is on the spare episode. ${rivalText(rival)} It names both episodes, so Sonarr may replace both files with it when it finishes. Nothing was deleted.`)
        : later(waitsForRival(rival), rivalText(rival));
    // Before anything waits: both files have to be where the run put them. An old file without a place gets it back first.
    const before = await this.sides(run);
    const [e0, p0] = [before.e, before.p].map((s) => this.holds(s, this.old(run), this.staged(a)!));
    const both = e0 === 'new' && p0 === 'old';
    if (deletes.length === 0 && e0 === 'new' && p0 === 'none') {
      await moveEpisodeFixRun({ ...this.own(), to: 'exchanging', note: { found: { e: e0, p: p0 } } });
      return GO;
    }
    if (await this.triedJustNow('delete_old')) return later('the next try to delete the old file');
    if (!(await this.searchesQuiet(run))) return later(A_SEARCH);
    // The first scan starts the 24 hours. After that there is no scan on every pass for as long as another download is there.
    const early = both && first && !deletes.some((c) => c.result === undefined) ? await this.holdsDelete(run, a) : null;
    if (early) return kept(early);
    if (!(await this.filesQuiet(run))) return later("a scan, refresh or import of the show's files");
    // Sonarr reports success also for a scan it skipped, so what counts is what the two episodes hold after it.
    const scan = await this.scan(run, 'rescan');
    if ('wait' in scan) return later(scan.wait);
    const { status, sides, commands } = scan;
    if (status !== 'completed') return later('Sonarr to look at the folder again');
    if (seriesIsBusy(commands, run.seriesId)) return GO;
    const old = this.old(run);
    const staged = this.staged(a)!;
    const e = this.holds(sides.e, old, staged);
    const p = this.holds(sides.p, old, staged);
    await this.remember(sides, { e, p });
    if (e === 'new' && p === 'old') {
      const rival = await this.holdsDelete(run, a);
      if (rival) return kept(rival);
      // Read last: after the delete the new file loses its mark at once, and then any copy of a Fix would be imported over it.
      const left = await this.copiesOfFixes(run);
      if (left.length > 0) return later(`a download of a Fix for this episode to go (${left.join(', ')})`);
      // Read after those lists: one that was imported in between is on none of them any more. In Sonarr and on the disk, because the old file is the only other copy.
      const now = await this.sides(run);
      if (this.holds(now.e, old, staged) !== 'new' || this.holds(now.p, old, staged) !== 'old') return GO;
      if ((await this.onDisk({ path: now.e.file!.path, size: now.e.file!.size! })) !== 'there') return later('Sonarr to see the new file on the disk');
      const file = now.p.file!;
      const call = await this.begin('delete_old', { fileId: file.id, path: file.path, size: file.size, newFile: { id: sides.e.file!.id, size: sides.e.file!.size } }, true);
      return (await this.deleteFile(run, call, file.id)) ? GO : later('the old file to be deleted');
    }
    const last = deletes.at(-1);
    if (e === 'new' && p === 'none' && last && !sides.files.some((f) => f.path === old.path)) {
      // The worker stopped between the delete and its result.
      if (last.result === undefined) await this.settle(last.id, { gone: true });
      else {
        const call = await this.begin('delete_old', { fileId: last.intent.fileId, path: old.path, size: old.size, alreadyGone: true });
        await this.settle(call, { gone: true });
      }
      return GO;
    }
    // A scan can put the old file back on E, or leave E empty. No bytes are lost, and the exchange is judged again.
    if (deletes.length === 0 && e !== 'other' && p !== 'other') {
      const left = await this.markFound(run, sides);
      if (left) return left;
      await moveEpisodeFixRun({ ...this.own(), to: 'exchanging', note: { found: { e, p } } });
      return GO;
    }
    return this.decide('needs_staff', `After the exchange the files were not the ones the run had put there. ${deletes.length === 0 ? 'Nothing was deleted.' : 'Before that this run had asked Sonarr to delete the old file.'}`);
  }

  // ---- Ending -------------------------------------------------------------------------------------------------------

  /**
   * Take our own things out of Sonarr, read what the episode holds, then end. `needs_staff` leaves everything where it is.
   * A run that says "not fixed" or "stopped" says that the current file is still there, so that is read first.
   */
  private async end({ run, current, attempts }: EpisodeFixRunRecord): Promise<Step> {
    const ending = run.ending!;
    if (ending.state !== 'needs_staff') {
      // The safe copy goes last: until the download and the copy are gone, something can still happen to the episode.
      // Once the mark is off, the download and the copy were gone. To ask for them again would need a client that may not answer any more.
      const letGo = run.stagingSeriesId !== null && run.keepMark !== null && !episodeFixIsMarked(run);
      const left = (letGo ? null : current && (await this.cleanUp(run, current))) ?? (await this.keepsSafeCopy(run)) ?? (letGo ? null : await this.takeMarkOff(run)) ?? (run.stagingSeriesId === null ? null : await this.takeSafeCopyAway(run, current));
      if (left) return left;
    }
    // Before the files are read: one that is imported in between shows there.
    const waits = ending.state === 'stopped' || ending.state === 'not_fixed' ? await this.whatWaits(run) : NOTHING_WAITS;
    const sides = await this.sides(run);
    const mark = await this.markNote(run, sides);
    const changed = (ending.state === 'stopped' || ending.state === 'not_fixed') && !(sides.e.kind === 'file' && same(sides.e.file, this.old(run)));
    if (changed || ending.state === 'superseded') {
      const own = await this.ownOnEpisode(run, attempts);
      const reason = own ? `${changed ? `${ending.reason} ` : ''}${ownImport(own)}` : changed ? `${ending.reason} By then the episode no longer held the file the Fix had started with.` : ending.reason;
      if (changed || own) {
        await this.finish(run, 'superseded', [reason, ...(mark ? [mark.reason] : [])].join(' '), true, sides, own !== null, mark);
        return 'done';
      }
    }
    // Sonarr can list a file that is not on the disk. While the safe copy is there, nobody is told then that the current file is as it was.
    if ((ending.state === 'stopped' || ending.state === 'not_fixed') && this.isSafe(run, sides.s) && (await this.oldOnDisk(run)) !== 'there') {
      await this.finish(run, 'needs_staff', [ending.reason, 'Sonarr lists the old file on the episode, and it was not seen on the disk.', ...(mark ? [mark.reason] : [])].join(' '), true, sides, false, mark);
      return 'done';
    }
    const stays = ending.keepsSafeCopy !== undefined && sides.s != null && sides.s.kind !== 'none' && sides.s.kind !== 'gone';
    const kept = stays ? `${run.safeCopy!.file ? `The safe copy of the old file was kept (${run.safeCopy!.file.path})` : 'What the run had copied of the old file to the staging show was kept'}, because ${ending.keepsSafeCopy}.` : '';
    // Whatever lies on the spare episode now was not proved to be ours, so it stays, and somebody has to know.
    // Read again: the clean-up above may just have found out that a download is not ours to remove.
    const grab = current && ending.state !== 'needs_staff' ? lastCall(await this.attempt(), 'grab') : null;
    const left = [
      grab && (sides.p.kind === 'file' || sides.p.kind === 'mixed' || sides.p.kind === 'dangling') ? 'The spare episode holds a file that was left alone.' : '',
      grab?.result?.notOurs && !ending.reason.includes('download client') ? `The download client has this release (${(grab.result.notOurs as string[]).join(', ')}) and nothing says that it is ours, so it was left alone.${(grab.result.notOurs as string[]).length > 1 ? ` ${EITHER_MAY_REPLACE}` : ''}` : '',
      mark?.reason ?? '',
    ].filter(Boolean);
    // With the mark still on, Sonarr takes no download for an upgrade of the file.
    const others = mark?.kept.old || sides.e.kind !== 'file' ? { ...NOTHING_WAITS, unread: waits.unread } : waits;
    await this.finish(run, kept && ending.state !== 'completed' ? 'needs_staff' : ending.state, [ending.reason, ...left, kept, others.said].filter(Boolean).join(' '), ending.tellStaff || left.length > 0 || kept !== '', sides, false, mark, others);
    return 'done';
  }
  /** What a report has to say before it says that the current file is still there. */
  private async whatWaits(run: EpisodeFixRunRow): Promise<Others> {
    try {
      const { found, silent, unread } = await this.mayLand(run, true);
      // Sonarr refused it only because this run's mark was on the file, and now the mark is off.
      const refusedByUs = (w: WaitingDownload) => run.keepMark !== null && w.state === 'stuck' && w.placed;
      const comes = (w: WaitingDownload) => !w.unread && (w.state === 'on_its_way' || refusedByUs(w) || (w.from === 'history' && !(w.ended && !w.listed) && !sonarrPassedOver(w, { now: this.now(), up: [] })));
      const said = found.map((w) => (comes(w) ? willReplace(w) : w.from === 'queue' ? standsStill(w) : w.unread ? mayStillBeThere(w) : mayReplace(w)));
      const may: Others['may'] = found.some(comes) ? 'replace' : silent.length > 0 || found.some((w) => w.from !== 'queue') ? 'unknown' : 'no';
      return { may, said: [...said, ...(silent.length > 0 ? [notRead(`${silent.join(' and ')} did not answer`)] : [])].join(' '), unread };
    } catch (err) {
      if (!isUpstream(err)) throw err;
      return { may: 'unknown', said: notRead('Sonarr did not answer'), unread: [] };
    }
  }

  /** Did Sonarr import a download of this very run onto the episode by itself? The exchange carries no download id. */
  private async ownOnEpisode(run: EpisodeFixRunRow, attempts: readonly EpisodeFixAttemptRow[]): Promise<string | null> {
    const ids = attempts.flatMap((x) => (x.downloadId ? [x.downloadId] : []));
    if (ids.length === 0) return null;
    const history = await this.historyFor(run);
    return history.find((h) => h.eventType.toLowerCase() === 'downloadfolderimported' && h.downloadId !== null && ids.includes(h.downloadId) && h.episodeId !== null && run.episodeIds.includes(h.episodeId))?.downloadId ?? null;
  }

  private async cleanUp(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow): Promise<Step | null> {
    const grab = lastCall(a, 'grab');
    if (!grab) return null;
    if (a.downloadId === null) {
      const found = await this.lookForGrab(run, grab, false);
      if (found === null) return this.takeBackUnseen(a, grab);
      // Written down at once: one that nothing holds has to go before the reads below.
      if (found.at === 'here') {
        await this.taken(run, grab, found);
        return GO;
      }
    }
    // A download that nothing holds goes before everything else: it can be imported any minute, or when Sonarr is back.
    const loose = grab.result !== undefined && grab.result.ok !== true && grab.result.imported !== true;
    if (loose && a.downloadId !== null) {
      if (!(await this.gone(a.downloadId))) return wait('our download to leave the queue');
      if (!(await this.roundOver())) return wait(ROUND_BUSY);
    }
    if (!(await this.importsQuiet())) return wait('an import that is still running');
    const ourCopy = async (): Promise<FileOnDisk | 'unseen' | null> => {
      const [sides, history] = await Promise.all([this.sides(run), this.historyFor(run)]);
      if (sides.p.kind === 'none' && this.mayHideACopy(a, run.ending!.at)) return 'unseen';
      if (sides.p.kind !== 'file') return null;
      const f = sides.p.file;
      const staged = this.staged(a);
      return (staged ? same(f, staged) : this.provedOurs(run, a, f, history)) ? f : null;
    };
    // The copy first, so that the spare episode is not filled for as long as the download takes to go.
    const copy = await ourCopy();
    if (copy === 'unseen') return this.look(run);
    if (copy) return (await this.deleteStaged(run, copy)) ? GO : wait('our copy to be removed');
    const left = await this.dropDownload(run, a);
    if (left) return left;
    return (await ourCopy()) === null ? null : GO;
  }
  /** Our download out of Sonarr and its client. The run does not end before its grab is found, or known never to have been taken. */
  private async dropDownload(run: EpisodeFixRunRow, a: EpisodeFixAttemptRow, inSonarr = true): Promise<Step | null> {
    const grab = lastCall(a, 'grab')!;
    let id = a.downloadId;
    if (id === null || grab.result === undefined) {
      const found = await this.lookForGrab(run, grab, false, inSonarr);
      if (found === null) return this.takeBackUnseen(a, grab);
      if (found.at === 'looking') return wait('Sonarr or the download client to show whether it took the release');
      if (found.at === 'imported') await this.imported(grab, found.id);
      else if (found.at === 'here') await this.taken(run, grab, found);
      else {
        await this.settle(grab.id, found.at === 'nowhere' ? { ok: false, found: false } : { ok: false, notOurs: found.ids });
        return null;
      }
      id = found.id;
    }
    return (await this.gone(id)) ? null : wait('our download to leave the queue');
  }

  /** `sides`: what was read in this very step; null when the show is gone. `own`: the episode got a download of this run. */
  private async finish(run: EpisodeFixRunRow, state: EpisodeFixFinalState, reason: string, tellStaff: boolean, sides: Sides | null, own = false, mark: MarkNote | null = null, others: Others = NOTHING_WAITS): Promise<void> {
    const rec = await readEpisodeFixRun({ db: this.deps.db, runId: run.id });
    const lead = sides?.episodes.find((x) => x.id === run.leadEpisodeId);
    const numbers = /S(\d+)E(\d+)/.exec(rec.fix.targetLabel ?? '');
    const lost = sides ? await this.lostFiles(rec.run, rec.attempts, state, sides) : { lines: [], oldInDoubt: true };
    // A run that had asked for nothing yet cannot have lost the file: then someone else replaced it, as on any other day.
    const begun = rec.run.keepMark !== null || rec.run.safeCopy !== null || rec.attempts.some((a) => a.calls.length > 0);
    const hasFile = sides && state !== 'completed' ? sides.e.kind === 'file' : undefined;
    const shows = run.stagingSeriesId !== null;
    // A run that never asked for a copy or a download has put nothing there, also when nobody can look because the show has left Sonarr.
    const used = rec.run.safeCopy?.calls.some((c) => c.kind === 'save') === true || rec.attempts.some((a) => calls(a, 'grab').length > 0);
    const there = shows ? await this.stagingHolds(run) : 'nothing';
    const show = there === 'unread' && !used ? 'nothing' : there;
    const stagingCleared = shows && show === 'nothing';
    const held = shows && !stagingCleared;
    // Staff who were told that it could not end hear that it did.
    const tell = tellStaff || held || run.report !== null;
    await finishEpisodeFixRun({
      ...this.own(),
      state,
      reason: held ? `${reason} ${show === 'unread' ? 'Whether the staging show is empty could not be read' : 'The staging show is not empty'}, so no other Fix uses it until staff have cleared it.` : reason,
      stagingCleared,
      markKept: mark?.kept,
      oldFileInDoubt: begun && lost.oldInDoubt,
      hasFile,
      otherWaits: others.may !== 'no',
      report: tell
        ? {
            title: `Fix needs a person: ${sides?.title ?? 'a show'} ${rec.fix.targetLabel ?? ''}`.trim(),
            body: [...lost.lines, episodeFixReport(rec, state, reason, sides, own, mark, others), ...(held ? [`${show === 'unread' ? 'What is on the staging show could not be read. It' : 'What is on the staging show'} stays there, and no Fix of a show without a free episode starts. First put the episode right. Then: repair-guide.ts staging-clear --run ${run.id} --apply`] : [])].join('\n'),
            ticket: fixEndTicket({ state, settled: !tellStaff && !held, copies: rec.attempts.filter(fixCopyTried).length, downloaded: rec.attempts.some((a) => a.grabbed), hasFile, unchecked: own, oldInDoubt: begun && lost.oldInDoubt, held: mark !== null && (mark.kept.old || mark.kept.fresh), cause: (run.diagnosis as { cause?: string }).cause, longAfterAll: run.ending?.longAfterAll, otherLanguage: run.ending?.otherLanguage, otherWaits: others.may === 'unknown' ? 'unread' : others.may === 'replace' }),
            season: run.seasonNumber,
            episode: lead?.episodeNumber ?? Number(numbers?.[2] ?? 0),
          }
        : null,
    });
  }
}

/** Why nothing came of a grab. */
function notTaken(a: EpisodeFixAttemptRow, grab: EpisodeFixCall): string {
  if (grab.result?.forgotten === true) return 'Sonarr no longer knew the release from its search, so it is searched for again.';
  const error = fixGrabError(a);
  if (error?.client) return 'Sonarr could not hand the release to the download client.';
  return grab.result?.ok === false || error ? 'Sonarr or the indexer refused the release.' : 'Sonarr never took the release.';
}
/** SABnzbd fails a job at once, as "Duplicate NZB", when it has completed one of that name or content before. */
const isDuplicate = (said: string | null) => /^\s*duplicate nzb\s*$/i.test(said ?? '');
/** Why a download failed. */
function whyFailed(said: string | null, recorded: boolean): string {
  return isDuplicate(said)
    ? `The download client refused the release as a duplicate, because it has downloaded it before. Nothing was downloaded, and nothing is known against the release.${recorded ? ' Sonarr has put it on its blocklist all the same, where staff can take it off.' : ''}`
    : `The download failed or could not be unpacked.${recorded ? ' Sonarr recorded it as failed, and blocks the release when it does that.' : ''}`;
}
/** By the run's own record, and not by what it is meant to do: did it ever ask Sonarr to delete this very file? */
const askedToDelete = (attempts: readonly EpisodeFixAttemptRow[], f: Known): boolean => attempts.some((x) => x.calls.some((c) => c.kind.startsWith('delete_') && c.intent.path === f.path && c.intent.size === f.size));
const A_SEARCH = "a search of Sonarr's that can take a copy for the episode or the spare one";
/** Why the run does not go on beside a download of somebody else. */
const rivalText = (r: Rival) =>
  r.unread ? `There was another download for this episode: "${r.title}" (${r.id ?? 'no download id'}). Sonarr does not list it now, its history has no end for it, and this app cannot see in its download client whether it is still there. Look there.` :
  r.from === 'client' ? `A download client has another download that may be for this episode, and Sonarr does not list it: "${r.title}" (${r.id ?? 'no download id'}). It was left alone.` :
  `${r.from === 'history' ? 'Someone sent another copy' : 'Another download'} ${r.placed ? 'for' : 'that may be for'} ${r.onE ? 'this episode' : 'the spare episode'}${r.from === 'history' ? '' : ' appeared'}: "${r.title}" (${r.id ?? 'no download id'}). It was left alone.`;
/** Before the exchange, while the old file is on the episode. */
const waitsForDownload = (d: { id: string | null; title: string }) => `a download of this show to leave Sonarr's queue, because its import can start a scan: "${d.title}" (${d.id ?? 'no download id'})`;
const waitsForRival = (r: Pick<Rival, 'id' | 'title' | 'unread' | 'ended' | 'client'>) =>
  `another download that may be for the episode to go: "${r.title}" (${r.id ?? 'no download id'})${r.client ? ` in ${r.client}` : ''}${r.ended ? `. Sonarr's history says ${r.ended}, and that alone does not stop its import` : r.unread ? '. Nothing lists it any more, and nothing says that it is over' : ''}`;
const waitsForAnswer = (silent: readonly string[]) => `an answer of ${silent.join(' and ')}: another download for the episode may be there`;
/** Before the run does anything for the episode. */
const waitsForUnlisted = (w: WaitingDownload) =>
  w.unread || w.ended ? waitsForRival(w) :
  w.from === 'client' ? `a download that may be for this episode and that Sonarr does not list yet: ${named(w)}` : `a download that Sonarr has sent for and does not list yet: ${named(w)}`;
/** At the end, with the old file on the episode and nothing of this run's that keeps it there any more: what of others is there. */
interface Others {
  /** May one of them still take the place of the file? `no`: none is there, or none that moves. */
  may: 'replace' | 'unknown' | 'no';
  said: string;
  /** The clients that nobody has looked into, and why. */
  unread: string[];
}
const NOTHING_WAITS: Others = { may: 'no', said: '', unread: [] };
const named = (w: WaitingDownload) => `"${w.title}" (${w.id ?? 'no download id'})`;
/** It is on its way, or was refused only because of this run's mark. */
const willReplace = (w: WaitingDownload) => `Another download for this episode is waiting, and Sonarr will probably replace the current file with it: ${named(w)}. Nobody has checked that one.`;
/** Sonarr has refused it, or it has stopped, or Sonarr does not know for which episode it is. */
const standsStill = (w: WaitingDownload) => `Another download ${w.placed ? 'for' : 'that may be for'} this episode is in Sonarr's queue and does not move: ${named(w)}. As things are, Sonarr does not put it on the episode.`;
/** Sonarr does not list it, and only its name or an old grab says for which episode it is. */
const mayReplace = (w: WaitingDownload) => `${w.client ?? 'A download client'} has a download that may be for this episode, and Sonarr does not list it for this show: ${named(w)}. If Sonarr takes it after all, it can replace the current file with it.`;
/** Nothing lists it, and nothing says that it is over. */
const mayStillBeThere = (w: WaitingDownload) => `There was another download for this episode, and nobody can tell whether it is still there: ${named(w)}. Sonarr does not list it now, and this app cannot see in its download client${w.client ? ` (${w.client})` : ''}. If it is there, Sonarr can replace the current file with it.`;
const notRead = (why: string) => `Whether another download is waiting for this episode could not be read: ${why}. If one is, Sonarr can still replace the current file with it.`;
const EITHER_MAY_REPLACE = 'Either may still replace the current file when it finishes.';
/** Sonarr was faster than the removal. */
const ownImport = (id: string) => `Sonarr put the download on the episode by itself before it could be taken back. It was this Fix's own download (${id}). The old file is gone from the episode, and nobody has checked the new one.`;

/** The download client removes a finished job, but not the folder with its files. What still lies there, one line each. */
export function leftFolders(attempts: readonly EpisodeFixAttemptRow[]): string[] {
  const folders = attempts.flatMap((a) => calls(a, 'remove_job').flatMap((c) => (c.result?.gone === true && typeof c.result.folder === 'string' ? [c.result.folder] : [])));
  return folders.map((f) => `Left on the download disk: ${f}. The download client keeps the folder of a finished job, and nothing will use it.`);
}

/** Of the releases that were found, the ones a person may want to know about when none was taken. */
function whatIsLeftOut(dropped: ReleaseChoice['dropped']): string {
  const count = (why: ReleaseDrop, named = false) => dropped.filter((d) => d.why === why && (!named || d.named)).length;
  const say = (n: number, one: string, many: string) => (n === 0 ? [] : [`${n} ${n === 1 ? one : many}`]);
  const parts = [
    ...say(count('passes_the_mark'), "says remux or has the best quality of the show's profile, and a Fix never takes those", "say remux or have the best quality of the show's profile, and a Fix never takes those"),
    ...say(count('dolby_vision_only'), 'says Dolby Vision and no HDR, which many screens cannot show', 'say Dolby Vision and no HDR, which many screens cannot show'),
    ...say(count('too_big_for_its_length'), 'is too big for an episode of this length', 'are too big for an episode of this length'),
    ...say(count('another_language'), 'is only in a language that people here could not follow', 'are only in a language that people here could not follow'),
    ...say(count('needs_override', true), "has this episode's title and a quality, score or number that Sonarr does not take by itself", "have this episode's title and a quality, score or number that Sonarr does not take by itself"),
  ];
  return parts.length > 0 ? `, of which ${parts.join('; ')}` : '';
}

/** What staff read about a run that needs them: the evidence, each copy and why it failed, and what is where now. */
/** What became of the safe copy when nobody could read it: only what the run has on record. */
function safeCopyByRecord({ run, attempts }: EpisodeFixRunRecord): string[] {
  const made = run.safeCopy?.file;
  if (!made) return [];
  const deletes = [...run.safeCopy!.calls.filter((c) => c.kind === 'delete_safe'), ...attempts.flatMap((a) => calls(a, 'delete_old'))];
  const which = `${made.path} (${made.size} bytes)`;
  if (deletes.some((c) => c.result?.gone === true)) return [`The safe copy of the old file was deleted by this run: ${which}`];
  return [`The run put a safe copy of the old file on the staging show: ${which}. ${deletes.length > 0 ? 'It had asked Sonarr to delete that' : 'It did not ask for its delete'}, and it was not read again at the end.`];
}
function episodeFixReport(rec: EpisodeFixRunRecord, state: EpisodeFixFinalState, reason: string, sides: Sides | null, own: boolean, mark: MarkNote | null, others: Others = NOTHING_WAITS): string {
  const { run, attempts } = rec;
  const d = run.diagnosis as Partial<Pick<FixDiagnosis, 'evidence'>> & { couldNotTell?: string[] };
  const holds = (name: string, side: Side) => `${name}: ${side.kind === 'file' ? `${side.file.path} (${side.file.size} bytes, file ${side.file.id})` : side.kind === 'none' ? 'no file' : side.kind === 'gone' ? 'not in the series' : 'could not be told'}`;
  const spare = sides?.episodes.filter((e) => run.stagingEpisodeIds.includes(e.id)).map((e) => episodeLabel(e.seasonNumber, e.episodeNumber, '')).join(' + ');
  const leftAlone = attempts.some((a) => ((lastCall(a, 'grab')?.result?.notOurs as string[] | undefined) ?? []).length > 1);
  const still = leftAlone ? ' The current file is still there for now, but a download that was left alone may still replace it.' : others.may !== 'no' ? ' The current file is still there for now.' : ' The current file is still there.';
  const result: Record<EpisodeFixFinalState, string> = {
    completed: 'The new copy is in place.',
    not_fixed: `The Fix found no copy it could use.${sides ? still : ''}`,
    stopped: 'The Fix was stopped.',
    superseded: own ? 'The Fix lost control of its own download. Check that the new file is right: the old one is gone.' : 'The file changed another way while the Fix was working. Check that it is right: the old file may be gone.',
    needs_staff: 'The Fix stopped half way and needs a person.',
  };
  return [
    result[state],
    reason,
    '',
    `Started with: ${run.oldPath ?? 'no file'}${run.oldSize === null ? '' : ` (${run.oldSize} bytes)`}`,
    ...(sides ? [holds('The episode now', sides.e), ...(sides.s ? [...(attempts.length > 0 ? [holds('The new copy on the staging show', sides.p)] : []), ...(run.safeCopy ? [holds('The safe copy on the staging show', sides.s)] : [])] : run.stagingEpisodeIds.length > 0 ? [holds(`The spare episode ${spare} now`, sides.p)] : [])] : sides === null ? safeCopyByRecord(rec) : []),
    '',
    'What was read:',
    ...(d.evidence ?? []).map((e) => `- ${e.finding} (${e.proves})`),
    ...(sides && (state === 'not_fixed' || state === 'stopped') && others.unread.length > 0 ? [`- Not looked into for other downloads of this episode: ${others.unread.join(', ')}.`] : []),
    '',
    attempts.length === 0 ? 'No copy was tried.' : 'Copies tried:',
    ...attempts.map((a) => {
      const checks = a.checks as Partial<CopyCheckResult>;
      const why = a.outcomeReason ?? checks.failed?.map((f) => f.text).join(' ');
      return [`- ${a.releaseTitle}: ${a.outcome !== null ? a.outcome : state === 'needs_staff' ? 'in use when the run ended' : 'not used'}${why ? `. ${why}` : ''}`, ...(checks.notes ?? []).map((n) => `  ${n}`)].join('\n');
    }),
    ...leftFolders(attempts),
    ...(mark?.lines ?? []),
    '',
    `Run ${run.id}`,
  ].join('\n');
}

/** Fix cannot start here. The message is for the person who pressed it. */
export class EpisodeFixRefusedError extends Error {
  readonly code = 'EPISODE_FIX_REFUSED' as const;
  /** `episode`: another episode of the show may well be repaired. `setting`: no show can, until a setting of Sonarr's is changed. */
  constructor(message: string, readonly about: 'show' | 'episode' | 'setting' = 'show') {
    super(message);
  }
}

export interface StartEpisodeFixInput {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  mediaItemId: string;
  /** Sonarr's episode id. */
  episodeId: number;
  /** The download clients this app reads. */
  clientAddresses: readonly FixClientAddress[];
  /** Null: staff, from the in-cluster tool. */
  requesterId: string | null;
  requesterIsAdmin?: boolean;
  seerrIssueId?: number | null;
  now?: Date;
}

/** One press of Fix. It reads what the episode holds now and records the run; the worker does everything else. */
export async function startEpisodeFix(input: StartEpisodeFixInput): Promise<{ runId: string; fixRequestId: string; joined: boolean }> {
  if (!(await episodeFixEngineOn(input.db))) throw new EpisodeFixRefusedError('This repair is switched off.');
  const [item] = await resolveDb(input.db).select().from(mediaItems).where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (item.arrKind !== 'sonarr') throw new EpisodeFixRefusedError('This Fix is for one TV episode.');
  const sonarr = input.arr.read.sonarr;
  const seriesId = item.arrItemId;
  const [series, episodes, files, downloads] = await guardArrCall(`sonarr reads for series ${seriesId}`, () =>
    Promise.all([sonarr.getSeriesById(seriesId), sonarr.listEpisodes(seriesId), sonarr.listEpisodeFileReleases(seriesId), sonarr.getDownloadClientConfig()]),
  );
  if (downloads.autoRedownloadFailed) throw new EpisodeFixRefusedError(`This repair cannot start. ${REDOWNLOAD_ON}`, 'setting');
  const client = await readFixClient({ sonarr, tags: series.tags, addresses: input.clientAddresses });
  if ('why' in client) throw new EpisodeFixRefusedError(`This repair cannot start. ${client.why}`);
  const ladder = await guardArrCall('sonarr quality profile', () => sonarr.getQualityLadder(series.qualityProfileId));
  if (!keepMarkFor(ladder)) throw new EpisodeFixRefusedError(`This repair cannot start. ${NO_MARK}`);
  const target = episodes.find((e) => e.id === input.episodeId);
  if (!target) throw new NotFoundError(`sonarr episode ${input.episodeId} not found on series ${seriesId}`);
  const file = target.hasFile ? files.find((f) => f.id === target.episodeFileId) : undefined;
  // D-16 step 4: a missing episode keeps Force Search until then.
  if (!file) throw new EpisodeFixRefusedError('This episode has no file. This repair only replaces one.', 'episode');
  if (!file.size || !file.relativePath) throw new EpisodeFixRefusedError('Sonarr does not know the size of this file, so it could not be replaced safely.', 'episode');
  const slot = episodes
    .filter((e) => e.hasFile && e.episodeFileId === file.id)
    .sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
  return startEpisodeFixRun({
    db: input.db,
    mediaItemId: item.id,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    seerrIssueId: input.seerrIssueId,
    seriesId,
    seasonNumber: target.seasonNumber,
    episodeId: target.id,
    episodeIds: slot.map((e) => e.id),
    oldFile: { id: file.id, path: `${series.path.replace(/[/\\]+$/, '')}/${file.relativePath}`, size: file.size },
    label: episodeLabel(target.seasonNumber, target.episodeNumber, target.title ?? ''),
    now: input.now,
  });
}
