// A stand-in for Sonarr 4.0.20.3012 and its download client, over HTTP, for the Checked Swap's tests. It does what the
// disposable Sonarr did in the proof of 2026-12-29 (DESIGN-055 D-16, run 009), the misleading parts included:
// - a command always ends `completed`/`successful`, also when nothing was imported or a partial file was linked;
// - an import onto an episode with a file deletes that file first; with a file already at the target name nothing is
//   imported, and a scan that Sonarr queues afterwards links that file as it is;
// - ManualImport commands with the same paths are joined; a queued one survives a restart, a running one does not;
// - re-linking a file in the series folder gives it a new id and moves no bytes; with a download id it deletes the old file;
// - a finished download whose grab names another episode is held, and imported the moment that no longer applies;
// - a file from another show's folder counts as a new download (rig of 2027-01-01): the episode's file is deleted first, then the other one
//   is copied or moved there, and with a file already at the target name the old one is gone all the same;
// - a scan links a stray file to the episode its name says, and is the only thing that sees a change made by hand;
// - its first download client is SABnzbd 5.2.0 as its source has it, asked by the app's own SabnzbdWriteClient;
// - it has two SABnzbd clients: a show with the second one's tag goes there unless the grab names a client by id
//   (DownloadService.DownloadReport), and a client that is down is missing from the queue without an error;
// - an automatic import is checked against the file that is there (UpgradeSpecification), by the place of the quality in the profile and
//   then by the revision, which counts only when propers are preferred. With both equal it goes through, as every score here is the same;
// - a scan while the show's folder is not there drops every file record of the show (DiskScanService.Scan).
import { createHash } from 'node:crypto';
import { SabnzbdWriteClient } from '@hnet/downloads/write';
import { sabnzbdFixClient } from '../src/index';

/** The job id SABnzbd 5 gives (`str(uuid.uuid4())`, nzbqueue.py), the same one for the same label. */
export const nzo = (label: string): string => {
  const h = createHash('sha1').update(label).digest('hex');
  return [h.slice(0, 8), h.slice(8, 12), `4${h.slice(13, 16)}`, `a${h.slice(17, 20)}`, h.slice(20, 32)].join('-');
};

export interface Content {
  /** What the bytes are: the test's own label. */
  what: string;
  size: number;
  /** `"21:12"`; null: Sonarr cannot read it. */
  runTime: string | null;
  audio?: string;
  audioStreams?: number;
  resolution?: string;
  /** Sonarr's word for the range of the picture (`DV`, `DV HDR10`); none: SDR; null: it did not read it. */
  range?: string | null;
  /** The quality Sonarr reads from the finished file: its name, its title, its picture. None: that of its release. */
  reads?: string;
  /** The size it should have: a copy that was cut off keeps the length and the sound of the whole. */
  partOf?: number;
}
interface Episode {
  id: number;
  seriesId: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  monitored: boolean;
  airDateUtc: string;
  episodeFileId: number;
  /** Its own minutes, before those of the show. */
  runtime?: number;
  finaleType?: string;
}
interface Record_ {
  id: number;
  path: string;
  size: number;
  seasonNumber: number;
  what: Content;
  quality: Quality;
}
export interface Quality {
  quality: { id: number; name: string; source: string; resolution: number };
  revision: { version: number; real: number; isRepack: boolean };
}
interface History {
  id: number;
  eventType: string;
  date: string;
  sourceTitle: string;
  downloadId: string | null;
  episodeId: number;
  data: Record<string, string>;
}
export interface Job {
  queueId: number;
  downloadId: string;
  title: string;
  file: { path: string; content: Content };
  sizeLeft: number;
  state: 'downloading' | 'paused' | 'done' | 'failed';
  /** When Sonarr took it. */
  added?: string;
  /** Sonarr has not looked at its client since it sent this one: 2 seconds on the disposable one (probe of run 013). */
  unlisted?: boolean;
  /** Outside the 60 newest jobs Sonarr reads from its client: never listed. */
  agedOut?: boolean;
  /** The client it is in; none: the one this show's downloads go to. */
  client?: number;
  /** The client verifies, repairs or unpacks it until then: a delete is answered with success and does nothing. */
  busyUntil?: Date;
  /** What SABnzbd says of a failed one. */
  failed?: string;
  /** When SABnzbd was done with it; none: when it was first asked about it after that. */
  doneAt?: Date;
  /** In SABnzbd; none: the one that Sonarr has set for its own. */
  category?: string;
}
interface Command {
  id: number;
  name: string;
  status: 'queued' | 'started' | 'completed';
  body: { [k: string]: unknown; files?: Entry[]; seriesId?: number; importMode?: string };
  ended?: string;
}
interface Entry {
  path: string;
  seriesId?: number;
  episodeIds: number[];
  downloadId?: string;
  quality?: Quality;
}
export interface Release {
  /** What Sonarr reads from the name; `EN` without it. */
  languages?: string[];
  guid: string;
  title: string;
  content: Content;
  group?: string;
  quality?: string;
  /** The name of the file inside the download. */
  inner?: string;
}

const ROOT = '/tv/Some Show';
/** The Staging Show (decision 16): a second show in the same Sonarr, in a folder of its own beside the library. */
export const STAGING = { id: 88, tvdbId: 2, title: 'Hot Show', path: '/Hot Show' };
const SAB_URL = 'http://sab.downloads.svc.cluster.local:8080';
const FAST_URL = 'http://sab-fast.downloads.svc.cluster.local:8080';
/**
 * Every test of the engine can also run with two clients (OpenProject #1623): FIX_TEST_CLIENTS=first has the show's downloads in the
 * first client and =second, with the tag, in the second. The other one then lists a job of the same name for each of ours.
 */
export const TWO_CLIENTS = process.env.FIX_TEST_CLIENTS as 'first' | 'second' | undefined;
const OURS = TWO_CLIENTS === 'second' ? 2 : 1;
const IDS: Record<string, number> = { 'HDTV-720p': 4, 'WEBDL-720p': 5, 'WEBDL-1080p': 3, 'Bluray-1080p': 7, 'Bluray-1080p Remux': 20, 'WEBDL-2160p': 18, 'Bluray-2160p': 19, 'Bluray-2160p Remux': 21, 'Raw-HD': 10 };
export const Q = (name: string, version = 1, real = 0): Quality => ({
  quality: { id: IDS[name]!, name, source: name.startsWith('Bluray') ? 'bluray' : name.startsWith('HDTV') ? 'television' : 'web', resolution: Number(/(\d+)p/.exec(name)?.[1] ?? 1080) },
  revision: { version, real, isRepack: false },
});
/** What naming with {Quality Full} makes of it, as the rig's Sonarr did. */
const fullName = (q: Quality) => `${q.quality.name}${q.revision.version > 1 ? ' Proper' : ''}${q.revision.real > 0 ? ' REAL' : ''}`;
const EN = [{ id: 1, name: 'English' }];

const whyFailed = (j: Job) => j.failed ?? 'Aborted, cannot be completed - https://sabnzbd.org/not-complete';

export class StubSonarr {
  episodes: Episode[] = [];
  records: Record_[] = [];
  disk = new Map<string, Content>();
  history: History[] = [];
  jobs: Job[] = [];
  commands: Command[] = [];
  releases: Release[] = [];
  blocked: string[] = [];
  mediaInfoOn = true;
  /** Sonarr's minutes for an episode of the show; undefined: it has none. */
  minutes: number | undefined = undefined;
  /** Another show in the same Sonarr, with files: `[season, episode, length]`. `gone`: Sonarr no longer has it. */
  namesake: { id: number; files: Array<[number, number, string]>; gone?: boolean } | null = null;
  /** What Sonarr says of the Staging Show. Null: it is not there. */
  staging: { monitored: boolean; monitorNewItems: string; seasonFolder: boolean; tvdbId: number; path: string } | null = null;
  /**
   * An import out of another show's folder stops once, when the episode's old file is deleted and nothing else is done. `disk`: before that is
   * written down, so Sonarr still lists the file (the rig, 2027-01-01).
   */
  stopsEmptied: boolean | 'disk' = false;
  /** The show's quality profile, the worst first. A list in it is a group. */
  profile: Array<string | string[]> = ['HDTV-720p', 'WEBDL-720p', 'WEBDL-1080p', 'Bluray-1080p', 'WEBDL-2160p', 'Bluray-2160p', 'Bluray-2160p Remux'];
  propers: 'preferAndUpgrade' | 'doNotUpgrade' | 'doNotPrefer' = 'doNotPrefer';
  /** The naming format has the quality in it. */
  qualityInName = false;
  /** A write of a file's quality is answered with success and does nothing. */
  keepsQuality = false;
  originalLanguage = 'English';
  seriesType = 'standard';
  redownloadFailed = false;
  /** Sonarr's Remove Failed: it takes a failed download out of its client. On in the live system, for both SABnzbd clients. */
  removesFailed = true;
  /** Sonarr leaves an imported download in its client. */
  keepsImported = false;
  /** Someone removed the show: its queue records are gone with it, the download is not. */
  showGone = false;
  /** Commands stay queued. */
  frozen = false;
  down = false;
  /** Where the grab is recorded, when not where it was asked. */
  recordGrabOn: number[] | null = null;
  /** More records of a job, for episodes its name does not give. Another show's are only in the whole queue. */
  alsoQueued: Array<{ downloadId: string; episodeId?: number; seasonNumber?: number; seriesId?: number }> = [];
  /**
   * What happens once inside the next ManualImport: `cut` stops the copy, `unrecorded` stops it after the copy
   * and the clean-up of the download, before the file is recorded. With a file of the library, `inside` stops it when the file's old
   * record is deleted and the new one is not written yet, and `between` right after it is on its new episode.
   * `unwritten` stops it in the next grab, between its client and its history.
   */
  crash: 'unwritten' | 'cut' | 'unrecorded' | 'between' | 'inside' | null = null;
  /**
   * Where the next ManualImport of a file that is in the library already stops, right before that write. Its four writes: `delete` the
   * file's record, `clear` the episodes that had it, `insert` the new record, `link` it to its episodes, one by one (`link2`: before the
   * second one). `dies`: Sonarr stops. Otherwise that write fails and Sonarr goes on as the real one does: an entry breaks off when a
   * record cannot be written, an episode's id that cannot be written is only logged, and the command reports success all the same.
   */
  stopAt: { write: 'delete' | 'clear' | 'insert' | 'link' | 'link2'; dies: boolean } | null = null;
  /** How far Sonarr's clock is ahead of ours. Null: it does not say what time it is. */
  ahead: number | null = 0;
  /** When Sonarr starts its own tasks next. */
  tasks: Array<{ taskName: string; nextExecution: string; interval?: number }> = [];
  /** Right after its start its schedule is empty, and then it is filled task by task. */
  schedule: 'whole' | 'without Housekeeping' | 'without RefreshSeries' | 'empty' = 'whole';
  /** What Sonarr reads in the name of a file, when not what its numbers say. */
  reads = new Map<string, number[]>();
  /** Called before each of these writes, for what another command does at that moment. */
  beforeWrite: ((write: string) => void) | null = null;
  /** Called once, after a file of the library got another episode: between the two commands of an exchange. */
  between: (() => void) | null = null;
  /** Deletes of episode files and renames that do nothing. */
  /** `link:101`: an import of a file of the library onto that episode does nothing, and reports success. */
  refuse = new Set<'quality' | 'job' | 'delete' | 'rename' | 'remove' | 'grab' | 'copy' | 'scan' | 'tasks' | `link:${number}`>();
  /** Every write that reached Sonarr, in order. */
  sent: Array<{ what: string; body: unknown }> = [];
  /** Each write of a file's quality, with the jobs that were in the client at that moment, and the marked episodes at each grab. */
  qualityWrites: Array<{ from: string; to: string; jobs: string[] }> = [];
  markedAtGrab: number[][] = [];
  bazarr = 0;
  /** Sonarr's download clients. The second one is for shows with its tag. This app reads the first, and the second when a test says so. */
  clients = [
    { id: 1, name: 'SABnzbd', implementation: 'Sabnzbd', enable: true, protocol: 'usenet', priority: 1, host: 'sab.downloads', port: 8080, tags: [] as number[], category: 'tv' },
    { id: 2, name: 'SABnzbd-Fast', implementation: 'Sabnzbd', enable: true, protocol: 'usenet', priority: 1, host: 'sab-fast.downloads', port: 8080, tags: [5], category: 'tv' },
  ];
  showTags: number[] = OURS === 2 ? [5] : [];
  /** The download client the indexer of every release is set to. 0: none. */
  indexerClient = 0;
  /** Since when Sonarr has been up. */
  startedAt: string | undefined = '2026-12-01T00:00:00Z';
  /** Sonarr says that it avoids a client after errors. */
  avoidsAClient = false;
  clientsDown = new Set<number>();
  /** What this app hears from a client instead of an answer: nothing, or that its key is wrong. */
  appHears = new Map<number, 'nothing' | 'wrong key'>();
  /** Sonarr sends the grab to the other client than the one it is told. */
  ignoresClient = false;
  /** The show's folder is not there: a share that is not mounted. */
  folderGone = false;
  /** Jobs this app removed in its client by itself, and every request it sent for that. */
  removed: string[] = [];
  asked: string[] = [];
  /** What SABnzbd says of a job it is fetching: megabytes in all and left, and its speed in megabytes a second. A long way to go. */
  fetching: (j: Job) => { mb: number; left: number; speed: number } = () => ({ mb: 10_000, left: 8_000, speed: 10 });
  private stale: Job[] = [];

  /** SABnzbd's duplicate check (`no_dupes` 3): a new job of a name that it has completed fails at once. On in the live system. */
  noDupes = true;
  /** Names of completed jobs that were taken out of its history and are still in its archive. */
  archived = new Set<string>();
  private archive(j: Job): void {
    if (j.state === 'done') this.archived.add(j.title);
  }
  now: () => Date = () => new Date();
  /** The id of the job a grab makes, by the release's guid. */
  idOf = nzo;
  private ids = 1000;
  private killAt: { match: (method: string, path: string, body: Record<string, unknown>) => boolean; after: boolean; hit: () => void } | null = null;

  constructor(seasons: Record<number, Array<{ n: number; title: string; content?: Content }>>) {
    for (const [season, eps] of Object.entries(seasons)) {
      for (const e of eps) {
        const s = Number(season);
        const ep: Episode = { id: s * 100 + e.n, seriesId: 77, seasonNumber: s, episodeNumber: e.n, title: e.title, monitored: true, airDateUtc: '2020-01-01T00:00:00Z', episodeFileId: 0 };
        this.episodes.push(ep);
        if (e.content) this.put([ep.id], e.content);
      }
    }
  }

  // ---- What a test sets up and looks at --------------------------------------------------------------------------------

  /** Add the Staging Show with six episodes: ids 8801 to 8806. */
  addStaging(): void {
    this.staging = { monitored: false, monitorNewItems: 'none', seasonFolder: false, tvdbId: STAGING.tvdbId, path: STAGING.path };
    for (let n = 1; n <= 6; n += 1) this.episodes.push({ id: 8800 + n, seriesId: STAGING.id, seasonNumber: 1, episodeNumber: n, title: `Hot ${n}`, monitored: false, airDateUtc: '2006-01-01T00:00:00Z', episodeFileId: 0 });
  }
  private rootOf(seriesId: number): string {
    return seriesId === STAGING.id ? STAGING.path : ROOT;
  }
  private showOf(path: string): number | null {
    return path.startsWith(`${ROOT}/`) ? 77 : path.startsWith(`${STAGING.path}/`) ? STAGING.id : null;
  }

  ep(id: number): Episode {
    return this.episodes.find((e) => e.id === id)!;
  }
  /** The quality of the file an episode has, as Sonarr has it written down. */
  qualityOf(id: number): string | null {
    const r = this.records.find((x) => x.id === this.ep(id).episodeFileId);
    return r ? `${r.quality.quality.name} v${r.quality.revision.version} r${r.quality.revision.real}` : null;
  }
  /** A scan that reads the records now and writes them back when the returned function is called (UpdateMediaInfoService). */
  slowScan(): () => void {
    const before = this.records.map((r) => [r.id, r.quality] as const);
    const c: Command = { id: this.ids++, name: 'RescanSeries', status: 'started', body: { seriesId: 77 } };
    this.commands.push(c);
    return () => {
      for (const [id, quality] of before) for (const r of this.records) if (r.id === id) r.quality = quality;
      Object.assign(c, { status: 'completed', ended: this.now().toISOString() });
    };
  }
  nameFor(ids: number[], quality = Q('WEBDL-1080p')): string {
    const eps = ids.map((id) => this.ep(id));
    const s = String(eps[0]!.seasonNumber).padStart(2, '0');
    if (eps[0]!.seriesId === STAGING.id) return `${STAGING.path}/Hot Show - S${s}${eps.map((e) => `E${String(e.episodeNumber).padStart(2, '0')}`).join('')}.mkv`;
    return `${ROOT}/Season ${s}/Some Show - S${s}${eps.map((e) => `E${String(e.episodeNumber).padStart(2, '0')}`).join('')}${this.qualityInName ? ` - ${fullName(quality)}` : ''}.mkv`;
  }
  /** Put a file on disk under its proper name and link it. */
  put(ids: number[], content: Content, path = this.nameFor(ids)): Record_ {
    this.disk.set(path, content);
    return this.link(path, ids, Q(content.reads ?? 'WEBDL-1080p'));
  }
  holds(id: number): string | null {
    const e = this.ep(id);
    const r = this.records.find((x) => x.id === e.episodeFileId);
    return e.episodeFileId === 0 ? null : r ? (this.disk.get(r.path)?.what ?? 'GONE') : 'DANGLING';
  }
  onDisk(what: string): string[] {
    return [...this.disk].filter(([, c]) => c.what === what && (c.partOf ?? c.size) === c.size).map(([p]) => p);
  }
  finish(title?: string): void {
    for (const j of this.jobs) if (j.state !== 'failed' && (!title || j.title === title)) Object.assign(j, { state: 'done', sizeLeft: 0 });
  }
  private busy = (j: Job) => j.busyUntil !== undefined && this.now() < j.busyUntil;
  grab(title: string, content: Content, episodeIds: number[], downloadId: string, inner?: string, client = OURS): void {
    // The same name: refused after a completed job, paused behind one that is still in the queue.
    const same = this.noDupes ? this.jobs.filter((j) => j.title === title && j.state !== 'failed') : [];
    const refused = this.noDupes && (this.archived.has(title) || same.some((j) => j.state === 'done'));
    const state = refused ? 'failed' : same.length > 0 ? 'paused' : 'downloading';
    this.jobs.push({ queueId: this.ids++, downloadId, title, file: { path: `/dl/${downloadId}/${inner ?? title}.mkv`, content }, sizeLeft: content.size, state, client, ...(refused ? { failed: 'Duplicate NZB' } : {}) });
    for (const id of episodeIds) this.event('grabbed', title, downloadId, id, { downloadClient: 'SABnzbd', downloadClientName: this.clientOf(client).name });
  }
  clientOf(id = OURS) {
    return this.clients.find((c) => c.id === id)!;
  }
  event(eventType: string, sourceTitle: string, downloadId: string | null, episodeId: number, data: Record<string, string> = {}, at = this.now().getTime()): void {
    this.history.push({ id: this.ids++, eventType, date: new Date(at).toISOString(), sourceTitle, downloadId, episodeId, data });
  }
  /**
   * SABnzbd's own API, as the real 5.2.0 answered on the rig (D-16, "With the real SABnzbd"). Its queue has what is still fetched, its
   * history the rest, also a job it is still working on, which has no path yet. A completed job names the one file in its
   * folder, and stays in the archive after its removal, unless the delete says `archive=0`. A delete asks each list for its own jobs,
   * takes a comma-separated list or a word such as `all`, and compares ids letter by letter. The history answers an unknown
   * id and a job it is working on with success, and does nothing.
   */
  private sab = (id: number) => (async (input: unknown) => {
    const hears = this.appHears.get(id);
    if (hears === 'nothing') throw new TypeError('fetch failed');
    if (hears === 'wrong key') return new Response('API Key Incorrect', { status: 403 });
    const q = new URL(String(input)).searchParams;
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const mode = q.get('mode');
    const fetching = (j: Job) => (j.state === 'downloading' || j.state === 'paused') && !this.busy(j);
    const own = this.jobs.filter((j) => (j.client ?? OURS) === id && fetching(j) === (mode === 'queue'));
    if (q.get('name') === 'delete') {
      const value = q.get('value') ?? '';
      if (mode === 'queue' && !this.refuse.has('job')) this.asked.push(value);
      const words = mode === 'queue' ? ['all'] : ['all', 'failed', 'completed'];
      const ids = value.split(',').map((x) => x.trim());
      const hit = this.refuse.has('job') ? [] : own.filter((j) => (words.includes(value.toLowerCase()) || ids.includes(j.downloadId)) && !this.busy(j));
      this.removed.push(...hit.map((j) => j.downloadId));
      if (q.get('archive') !== '0') for (const j of hit) this.archive(j);
      // Sonarr knows nothing of it, and shows the job until its next round (rig run 021).
      this.stale.push(...hit.filter((j) => this.lists(j)));
      this.jobs = this.jobs.filter((j) => !hit.includes(j));
      return json(mode === 'queue' ? { status: hit.length > 0, nzo_ids: hit.map((j) => j.downloadId) } : { status: true });
    }
    if (mode === 'queue') {
      const slots = own.map((j) => {
        const { mb, left } = this.fetching(j);
        return { nzo_id: j.downloadId, filename: j.title, percentage: String(Math.floor(((mb - left) / mb) * 100)), mb: mb.toFixed(2), mbleft: left.toFixed(2), status: j.state === 'paused' ? 'Paused' : 'Downloading', cat: j.category ?? 'tv' };
      });
      return json({ queue: { kbpersec: (own[0] ? this.fetching(own[0]).speed * 1024 : 0).toFixed(2), slots } });
    }
    const status = (j: Job) => (this.busy(j) ? 'Extracting' : j.state === 'failed' ? 'Failed' : 'Completed');
    return json({ history: { slots: own.map((j) => ({ nzo_id: j.downloadId, name: j.title, status: status(j), category: j.category ?? 'tv', storage: status(j) === 'Completed' ? j.file.path : status(j) === 'Failed' ? `/incomplete/${j.title}` : '', fail_message: status(j) === 'Failed' ? whyFailed(j) : '', completed: Math.floor((j.doneAt ??= this.now()).getTime() / 1000) })) } });
  }) as typeof fetch;
  /** What the download client itself lists. Sonarr's queue is a view of it that can be late. */
  first = sabnzbdFixClient(new SabnzbdWriteClient({ baseUrl: SAB_URL, apiKey: 'test', fetchImpl: this.sab(1) }), SAB_URL);
  second = sabnzbdFixClient(new SabnzbdWriteClient({ baseUrl: FAST_URL, apiKey: 'test', fetchImpl: this.sab(2) }), FAST_URL);
  client = OURS === 2 ? this.second : this.first;
  api = this.sab(OURS);
  /** Stop the worker at its next matching request: it never hears back. Resolves when that happens. */
  kill(what: string, after: boolean): Promise<void> {
    return new Promise((resolve) => {
      this.killAt = {
        after,
        hit: resolve,
        match: (method, path, body) => `${method} ${path}${body.name ? ` ${String(body.name)}` : ''}`.includes(what),
      };
    });
  }

  // ---- Its own work ---------------------------------------------------------------------------------------------------

  /** One round of Sonarr's monitor (every minute): import what is finished, unless its grab names another episode. A failed one is recorded, blocked and taken out of the client. */
  round(): void {
    this.forgets = false;
    this.stale = [];
    for (const j of this.jobs) j.unlisted = false;
    for (const j of [...this.jobs]) {
      const grabs = this.history.filter((h) => h.eventType === 'grabbed' && h.downloadId === j.downloadId);
      if (j.state === 'failed' && this.lists(j) && grabs.length > 0) {
        if (!this.history.some((h) => h.eventType === 'downloadFailed' && h.downloadId === j.downloadId)) {
          for (const h of grabs) this.event('downloadFailed', j.title, j.downloadId, h.episodeId, { message: whyFailed(j) });
          this.blocked.push(j.title);
        }
        if (this.removesFailed) this.jobs = this.jobs.filter((x) => x !== j);
      }
      if (j.state !== 'done' || !this.lists(j)) continue;
      // It knows from its history what it has imported, by the episode, and does not take that twice (AlreadyImportedSpecification).
      const imported = this.history.filter((h) => h.eventType === 'downloadFolderImported' && h.downloadId === j.downloadId).map((h) => h.episodeId);
      if (imported.length > 0 && grabs.every((h) => imported.includes(h.episodeId))) continue;
      const named = this.namedBy(j.file.path) ?? this.namedBy(j.title);
      const grabbed = grabs.map((h) => h.episodeId);
      const onto = named ?? (grabbed.length > 0 ? grabbed : null);
      if (!onto || (grabbed.length > 0 && onto.some((id) => !grabbed.includes(id)))) continue;
      if (this.isNoUpgrade(j, onto)) continue;
      this.importDownload(j, onto);
    }
  }
  /** "Not an upgrade for existing episode file(s)". The job stays, and is tried again in every round. */
  private isNoUpgrade(j: Job, ids: number[]): boolean {
    return this.isWorse(this.readsAs(j), ids);
  }
  private isWorse(fresh: Quality, ids: number[]): boolean {
    const place = (q: Quality) => this.profile.findIndex((x) => [x].flat().includes(q.quality.name));
    return ids.some((id) => {
      const r = this.records.find((x) => x.id === this.ep(id).episodeFileId);
      if (!r) return false;
      const d = place(fresh) - place(r.quality);
      if (d !== 0) return d < 0;
      const [a, b] = [fresh.revision, r.quality.revision];
      return this.propers === 'preferAndUpgrade' && (a.real - b.real || a.version - b.version) < 0;
    });
  }
  private readsAs = (j: Job) => Q(j.file.content.reads ?? 'WEBDL-1080p');
  private lists(j: Job): boolean {
    return !this.forgets && !j.unlisted && !j.agedOut && !this.clientsDown.has(j.client ?? OURS);
  }
  /** Run what is queued. Everything it does looks like a success from outside. */
  work(): void {
    if (this.frozen || this.down) return;
    for (const c of [...this.commands]) {
      if (c.status !== 'queued') continue;
      c.status = 'started';
      if (c.name === 'ManualImport') this.manualImport(c.body.files ?? [], c.body.importMode);
      else if (c.name === 'RescanSeries') this.rescan(c.body.seriesId);
      else if (c.name === 'RenameFiles') this.rename(c.body.files as unknown as number[]);
      if (this.down) return; // It died in the middle; `restart` forgets the running command and keeps the queued ones.
      Object.assign(c, { status: 'completed', ended: this.now().toISOString() });
    }
  }
  /** Right after a start Sonarr lists no download and offers none to import, until its first round (rig run 011). */
  private forgets = false;
  /** What a search found is kept in memory for 30 minutes, and a grab needs it (ReleaseController). When each was found. */
  private found = new Map<string, number>();
  private scheduled(): StubSonarr['tasks'] {
    if (this.schedule === 'empty') return [];
    const later = new Date(this.now().getTime() + 6 * 3_600_000).toISOString();
    const own = ['MessagingCleanup', 'RefreshSeries', 'Housekeeping'].filter((n) => !this.tasks.some((t) => t.taskName === n)).map((taskName) => ({ taskName, nextExecution: later }));
    return [...own, ...this.tasks].filter((t) => this.schedule !== `without ${t.taskName}`);
  }
  restart(): void {
    this.forgets = true;
    this.found.clear();
    this.commands = this.commands.filter((c) => c.status === 'queued');
    this.down = false;
  }

  private namedBy(path: string, seriesId = 77): number[] | null {
    const m = /S(\d+)((?:E\d+)+)/i.exec(path.split('/').at(-1) ?? '');
    if (!m) return null;
    const numbers = [...m[2]!.matchAll(/E(\d+)/gi)].map((x) => Number(x[1]));
    const ids = numbers.flatMap((n) => this.episodes.filter((e) => e.seriesId === seriesId && e.seasonNumber === Number(m[1]) && e.episodeNumber === n).map((e) => e.id));
    return ids.length > 0 ? ids : null;
  }
  private named(path: string): Quality | null {
    const name = Object.keys(IDS).sort((a, b) => b.length - a.length).find((q) => path.includes(` ${q}`));
    return name ? Q(name, path.includes(' Proper') ? 2 : 1, path.includes(' REAL') ? 1 : 0) : null;
  }
  private unlink(fileId: number): void {
    this.records = this.records.filter((r) => r.id !== fileId);
    for (const e of this.episodes) if (e.episodeFileId === fileId) e.episodeFileId = 0;
  }
  /** `quality`: what the import says. A scan has only the name of the file. */
  private link(path: string, ids: number[], quality?: Quality): Record_ {
    const content = this.disk.get(path)!;
    for (const old of this.records.filter((r) => r.path === path)) this.unlink(old.id);
    const r: Record_ = { id: this.ids++, path, size: content.size, seasonNumber: this.ep(ids[0]!).seasonNumber, what: content, quality: quality ?? this.named(path) ?? Q('WEBDL-1080p') };
    this.records.push(r);
    for (const id of ids) this.ep(id).episodeFileId = r.id;
    return r;
  }
  /** What a ManualImport does with a file of the library, write by write (ImportApprovedEpisodes, MediaFileService). */
  private relink(path: string, ids: number[], quality?: Quality): void {
    const stops = (write: NonNullable<StubSonarr['stopAt']>['write']) => {
      this.beforeWrite?.(write);
      if (this.stopAt?.write !== write) return false;
      this.down = this.stopAt.dies;
      this.stopAt = null;
      return true;
    };
    for (const old of this.records.filter((r) => r.path === path)) {
      if (stops('delete')) return;
      this.records = this.records.filter((r) => r !== old);
      if (!stops('clear')) for (const e of this.episodes) if (e.episodeFileId === old.id) e.episodeFileId = 0;
      if (this.down) return;
    }
    if (stops('insert')) return;
    const content = this.disk.get(path)!;
    const r: Record_ = { id: this.ids++, path, size: content.size, seasonNumber: this.ep(ids[0]!).seasonNumber, what: content, quality: quality ?? this.named(path) ?? Q('WEBDL-1080p') };
    this.records.push(r);
    for (const [i, id] of ids.entries()) {
      if (i < 2 && stops(i === 0 ? 'link' : 'link2')) return;
      this.ep(id).episodeFileId = r.id;
    }
  }
  private deleteFilesOf(ids: number[]): void {
    for (const fileId of new Set(ids.map((id) => this.ep(id).episodeFileId))) {
      const r = this.records.find((x) => x.id === fileId);
      if (!r) continue;
      this.disk.delete(r.path);
      this.unlink(r.id);
    }
  }
  private importDownload(job: Job, ids: number[], quality = this.readsAs(job)): void {
    this.deleteFilesOf(ids);
    const to = this.nameFor(ids, quality);
    if (this.crash === 'cut') {
      this.crash = null;
      this.disk.set(to, { ...job.file.content, size: Math.floor(job.file.content.size / 3), partOf: job.file.content.size });
      this.down = true;
      return;
    }
    if (this.crash === 'unrecorded') {
      this.crash = null;
      this.disk.set(to, job.file.content);
      this.jobs = this.jobs.filter((j) => j !== job);
      this.down = true;
      return;
    }
    if (this.refuse.has('copy')) return;
    if (!this.disk.has(to)) {
      this.disk.set(to, job.file.content);
      const r = this.link(to, ids, quality);
      for (const id of ids) this.event('downloadFolderImported', job.title, job.downloadId, id, { fileId: String(r.id) });
    } else {
      // The target name is taken. The import counts as done, the job stays, and Sonarr queues a scan of its own, which
      // links whatever lies there. Until that scan ends the episode reads empty (probe of run 013).
      this.commands.push({ id: this.ids++, name: 'RescanSeries', status: 'queued', body: { seriesId: 77 } });
      return;
    }
    this.archive(job);
    if (!this.keepsImported) this.jobs = this.jobs.filter((j) => j !== job);
  }
  /** A file out of another show's folder: a new download to Sonarr (UpgradeMediaFileService). */
  private importFromShow(path: string, ids: number[], mode: string | undefined, quality?: Quality): void {
    const file = this.disk.get(path);
    if (!file) return;
    if (this.stopsEmptied === 'disk') for (const r of this.records) if (this.episodes.some((e) => ids.includes(e.id) && e.episodeFileId === r.id)) this.disk.delete(r.path);
    if (this.stopsEmptied !== 'disk') this.deleteFilesOf(ids);
    const [crash, emptied] = [this.crash, this.stopsEmptied];
    this.stopsEmptied = false;
    if (crash === 'cut' || crash === 'unrecorded') this.crash = null;
    if (emptied) this.down = true;
    if (emptied || this.refuse.has('copy')) return;
    const to = this.nameFor(ids, quality);
    if (this.disk.has(to)) {
      this.commands.push({ id: this.ids++, name: 'RescanSeries', status: 'queued', body: { seriesId: this.ep(ids[0]!).seriesId } });
      return;
    }
    if (crash === 'cut') {
      this.disk.set(to, { ...file, size: Math.floor(file.size / 3), partOf: file.size });
      this.down = true;
      return;
    }
    this.disk.set(to, file);
    // Sonarr keeps the record of a file that it has moved out of the other show, until the next scan of that one.
    if (mode === 'move') this.disk.delete(path);
    if (crash === 'unrecorded') {
      this.down = true;
      return;
    }
    const r = this.link(to, ids, quality);
    for (const id of ids) this.event('downloadFolderImported', path, null, id, { fileId: String(r.id) });
  }
  private manualImport(entries: Entry[], mode?: string): void {
    for (const e of entries) {
      if (this.down) return;
      const from = this.showOf(e.path);
      if (from !== null && from !== (e.seriesId ?? 77)) this.importFromShow(e.path, e.episodeIds, mode, e.quality);
      else if (e.path.startsWith(`${ROOT}/`)) {
        if (this.disk.has(e.path) && !this.refuse.has(`link:${e.episodeIds[0]!}`)) {
          if (this.crash === 'inside') {
            this.crash = null;
            this.stopAt = { write: 'insert', dies: true };
          }
          if (e.downloadId) this.deleteFilesOf(e.episodeIds);
          this.relink(e.path, e.episodeIds, e.quality);
          if (this.crash === 'between') {
            this.crash = null;
            this.down = true;
          }
          const f = this.between;
          this.between = null;
          f?.();
        }
      } else {
        const job = this.jobs.find((j) => j.file.path === e.path);
        if (job) this.importDownload(job, e.episodeIds, e.quality);
      }
    }
  }
  rescan(seriesId = 77): void {
    if (this.refuse.has('scan')) return; // The root folder is not there: Sonarr skips the scan and reports success.
    const ours = (r: { path: string }) => this.showOf(r.path) === seriesId;
    if (this.folderGone && seriesId === 77) {
      for (const r of this.records.filter(ours)) this.unlink(r.id);
      return;
    }
    for (const r of this.records.filter(ours)) {
      const c = this.disk.get(r.path);
      if (!c) this.unlink(r.id);
      else Object.assign(r, { size: c.size, what: c });
    }
    for (const e of this.episodes) if (e.seriesId === seriesId && !this.records.some((r) => r.id === e.episodeFileId)) e.episodeFileId = 0;
    for (const path of this.disk.keys()) {
      if (this.showOf(path) !== seriesId) continue;
      const r = this.records.find((x) => x.path === path);
      if (r && this.episodes.some((e) => e.episodeFileId === r.id)) continue;
      // Its record goes, and it is judged like any other file: not linked where it is no upgrade (UpgradeSpecification).
      if (r) this.unlink(r.id);
      const ids = this.namedBy(path, seriesId);
      if (ids && !this.isWorse(this.named(path) ?? Q('WEBDL-1080p'), ids)) this.link(path, ids);
    }
  }
  /** The daily housekeeping drops every record without an episode (CleanupOrphanedEpisodeFiles). It runs beside any other command. */
  housekeeping(): void {
    this.records = this.records.filter((r) => this.episodes.some((e) => e.episodeFileId === r.id));
  }
  private proper(r: Record_): string {
    const ids = this.episodes.filter((e) => e.episodeFileId === r.id).map((e) => e.id);
    return ids.length === 0 ? r.path : this.nameFor(ids, r.quality);
  }
  rename(ids: number[]): void {
    if (this.refuse.has('rename')) return;
    for (const r of this.records.filter((x) => ids.includes(x.id))) {
      const to = this.proper(r);
      if (this.disk.has(to)) continue; // Never overwrites.
      this.disk.set(to, this.disk.get(r.path)!);
      this.disk.delete(r.path);
      r.path = to;
    }
  }

  // ---- HTTP -----------------------------------------------------------------------------------------------------------

  fetch = (async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const path = url.pathname.replace(/^\/api(\/v3)?/, '');
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const k = this.killAt;
    const kill = k?.match(method, path, body) ? k : null;
    const dead = () => {
      this.killAt = null;
      kill!.hit();
      return new Promise<Response>(() => {});
    };
    if (kill && !kill.after) return dead();
    if (this.down) return new Response('starting', { status: 503 });
    const answer = this.answer(method, path, url.searchParams, body);
    if (kill) return dead();
    return answer;
  }) as typeof fetch;

  private answer(method: string, path: string, q: URLSearchParams, body: Record<string, unknown>): Response {
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
    const page = (records: unknown[]) => json({ page: 1, pageSize: 1000, totalRecords: records.length, records });
    if (this.showGone && /^\/(series|episode|episodefile|history\/series|rename|manualimport|release)(\/|$)/.test(path) && (method === 'GET' || path.startsWith('/episodefile'))) return json({ message: 'NotFound' }, 404);
    const other = this.namesake;
    if (method === 'GET' && other && q.get('seriesId') === String(other.id)) {
      if (other.gone) return json({ message: 'NotFound' }, 404);
      if (path === '/episode') return json(other.files.map(([s, n], i) => ({ id: 9000 + i, seriesId: other.id, seasonNumber: s, episodeNumber: n, title: `Other ${n}`, monitored: true, hasFile: true, episodeFileId: 9500 + i })));
      if (path === '/episodefile') return json(other.files.map(([s, n, runTime], i) => ({ id: 9500 + i, seriesId: other.id, seasonNumber: s, relativePath: `x${n}.mkv`, size: 1, quality: Q('WEBDL-1080p'), mediaInfo: { runTime } })));
    }
    // What belongs to one show. Without an id, or with that of a third one, it is the library's.
    const about = Number(q.get('seriesId') ?? /^\/series\/(\d+)$/.exec(path)?.[1] ?? 77) === STAGING.id ? STAGING.id : 77;
    const inShow = (r: Record_) => this.showOf(r.path) === about;
    if (method === 'GET' && about === STAGING.id && !this.staging) return json({ message: 'NotFound' }, 404);
    if (method === 'GET') {
      const show = { id: 77, title: 'Some Show', sortTitle: 'some show', year: 2020, tvdbId: 1, monitored: true, monitorNewItems: 'all', qualityProfileId: 1, rootFolderPath: '/tv', path: ROOT, tags: this.showTags, seriesType: this.seriesType, seasonFolder: true, status: 'ended', ended: true, added: '2020-01-01T00:00:00Z', runtime: this.minutes, originalLanguage: { id: 1, name: this.originalLanguage } };
      if (path === '/rootfolder') return json([{ id: 1, path: '/tv', accessible: true, freeSpace: 1, unmappedFolders: [] }]);
      const hot = this.staging && { ...show, id: STAGING.id, title: STAGING.title, sortTitle: 'hot show', rootFolderPath: '/', tags: [], runtime: 22, ...this.staging };
      if (path === `/series/${STAGING.id}`) return json(hot);
      if (path === '/series/77') return json(show);
      if (path === '/series') return json([...(hot ? [hot] : []), { ...show, statistics: { seasonCount: 1, episodeFileCount: this.records.length, episodeCount: this.episodes.length, totalEpisodeCount: this.episodes.length, sizeOnDisk: 0 } }]);
      if (path === '/episode') return json(this.episodes.filter((e) => e.seriesId === about).map((e) => ({ ...e, hasFile: e.episodeFileId !== 0 })));
      if (path === '/episodefile') return json(this.records.filter(inShow).map((r) => this.file(r)));
      if (path.startsWith('/episodefile/')) {
        const r = this.records.find((x) => x.id === Number(path.split('/')[2]));
        return r ? json({ ...this.file(r), path: r.path }) : json({ message: 'NotFound' }, 404);
      }
      if (path === '/qualityprofile/1') {
        const item = (x: string | string[]): object => (typeof x === 'string' ? { quality: Q(x).quality, items: [], allowed: true } : { id: 1001, name: x.join('/'), items: x.map(item), allowed: true });
        return json({ id: 1, name: 'FHD-UHD', upgradeAllowed: true, items: this.profile.map(item) });
      }
      if (path === '/system/task' && this.refuse.has('tasks')) return json({ message: 'no' }, 500);
      if (path === '/system/task') return new Response(JSON.stringify(this.scheduled().map((t, i) => ({ id: i + 1, name: t.taskName, interval: 1440, ...t }))), { headers: { 'content-type': 'application/json', ...(this.ahead === null ? {} : { date: new Date(this.now().getTime() + this.ahead).toUTCString() }) } });
      if (path === '/parse') {
        // Sonarr finds the show by the title in the name, and lists the episodes of the numbers it reads there.
        if (!q.get('title')) return new Response(null, { status: 200 });
        const name = q.get('path')!;
        const as = this.reads.get(name)?.map((id) => this.ep(id));
        if (as) return json({ title: name, parsedEpisodeInfo: { seriesTitle: 'Some Show', seasonNumber: as[0]!.seasonNumber, episodeNumbers: as.map((e) => e.episodeNumber), absoluteEpisodeNumbers: [], fullSeason: false, special: false }, series: show, episodes: as });
        const m = /S(\d+)((?:E\d+)+)/i.exec(name.split('/').at(-1) ?? '');
        const parsed = m && { seriesTitle: 'Some Show', seasonNumber: Number(m[1]), episodeNumbers: [...m[2]!.matchAll(/E(\d+)/gi)].map((x) => Number(x[1])), absoluteEpisodeNumbers: [], fullSeason: false, special: false };
        return json({ title: name, ...(parsed ? { parsedEpisodeInfo: parsed, series: show, episodes: (this.namedBy(name) ?? []).map((id) => this.ep(id)) } : {}) });
      }
      if (path === '/history/series') return json(this.history.filter((h) => (this.ep(h.episodeId)?.seriesId ?? 77) === about).map((h) => ({ ...h, quality: Q('WEBDL-1080p') })));
      if (path === '/history') return page(this.history.filter((h) => h.eventType === 'grabbed' && h.episodeId === Number(q.get('episodeId'))).reverse().map((h) => ({ ...h, seriesId: 77, quality: Q('WEBDL-1080p') })));
      if (path === '/command') return json(this.commands);
      if (path.startsWith('/command/')) {
        const c = this.commands.find((x) => x.id === Number(path.split('/')[2]));
        return c ? json({ ...c, result: c.status === 'completed' ? 'successful' : 'unknown' }) : json({}, 404);
      }
      if (path === '/config/mediamanagement') return json({ recycleBin: '', enableMediaInfo: this.mediaInfoOn, autoUnmonitorPreviouslyDownloadedEpisodes: false, copyUsingHardlinks: true, downloadPropersAndRepacks: this.propers });
      if (path === '/system/status') return json({ appName: 'Sonarr', version: '4.0.19.2979', startTime: this.startedAt });
      if (path === '/downloadclient') {
        return json(this.clients.map(({ host, port, category, ...c }) => ({ ...c, fields: [{ name: 'tvCategory', value: category }, { name: 'host', value: host }, { name: 'port', value: port }, { name: 'apiKey', value: 'a secret' }] })));
      }
      if (path === '/filesystem') {
        const at = q.get('path')!;
        const away = (p: string) => this.folderGone && (p.startsWith(`${ROOT}/`) || p.startsWith(`${STAGING.path}/`));
        const below = [...this.disk].filter(([p]) => p.startsWith(at) && !away(p));
        const here = below.filter(([p]) => !p.slice(at.length).includes('/'));
        const folders = new Set(below.filter((f) => !here.includes(f)).map(([p]) => `${at}${p.slice(at.length).split('/')[0]}/`));
        return json({ parent: '/', directories: [...folders].map((p) => ({ type: 'folder', path: p })), files: here.map(([p, c]) => ({ type: 'file', path: p, size: c.size })) });
      }
      if (path.startsWith('/indexer/')) return json({ id: Number(path.slice(9)), name: 'Indexer', downloadClientId: this.indexerClient, fields: [{ name: 'apiKey', value: 'a secret' }] });
      if (path === '/health') return json(this.avoidsAClient ? [{ source: 'DownloadClientStatusCheck', type: 'warning', message: 'Download clients unavailable due to failures: SABnzbd' }] : []);
      if (path === '/config/downloadclient') return json({ autoRedownloadFailed: this.redownloadFailed });
      if (path === '/queue') return page([...this.jobs, ...this.stale].filter((j) => this.lists(j)).flatMap((j) => this.queueRecords(j)).filter((r) => !q.get('seriesIds') || q.getAll('seriesIds').map(Number).includes(r.seriesId)));
      if (path === '/release') {
        for (const r of this.releases) this.found.set(r.guid, this.now().getTime());
        return json(this.releases.map((r) => this.release(r)));
      }
      if (path === '/rename') {
        return json(this.records.filter((r) => inShow(r) && r.seasonNumber === Number(q.get('seasonNumber')) && this.proper(r) !== r.path).map((r) => ({ seriesId: 77, seasonNumber: r.seasonNumber, episodeNumbers: [], episodeFileId: r.id, existingPath: r.path, newPath: this.proper(r) })));
      }
      if (path === '/manualimport' && q.get('downloadId')) {
        const j = this.jobs.find((x) => x.downloadId === q.get('downloadId') && x.state === 'done' && this.lists(x));
        return json(j ? [{ id: 1, path: j.file.path, name: j.title, folderName: j.title, size: j.file.content.size, quality: this.readsAs(j), languages: EN, releaseGroup: 'NEW', downloadId: j.downloadId, rejections: [{ reason: 'Episode was not found in the grabbed release', type: 'permanent' }] }] : []);
      }
      if (path === '/manualimport') {
        return json(this.records.filter((r) => inShow(r) && r.seasonNumber === Number(q.get('seasonNumber'))).map((r) => ({ id: r.id, path: r.path, size: r.size, quality: r.quality, languages: EN, releaseGroup: 'GRP', episodeFileId: r.id })));
      }
    }
    if (method === 'PATCH') {
      this.bazarr += 1;
      return new Response(null, { status: 204 });
    }
    const label = `${method} ${path}${body.name ? ` ${String(body.name)}` : ''}`;
    this.sent.push({ what: label, body: method === 'DELETE' ? Object.fromEntries(q) : body });
    if (method === 'POST' && path === '/release') this.markedAtGrab.push(this.episodes.filter((e) => this.qualityOf(e.id)?.endsWith('v99 r99')).map((e) => e.id));
    if (method === 'POST' && path === '/release') {
      if (this.now().getTime() - (this.found.get(String(body.guid)) ?? -Infinity) >= 30 * 60_000) {
        // System.Text.Json writes the apostrophe as an escape.
        return new Response('{\n  "message": "Couldn\\u0027t find requested release in cache, try searching again"\n}', { status: 404, headers: { 'content-type': 'application/json' } });
      }
      if (this.refuse.has('grab')) return json({ message: 'Getting release from indexer failed' }, 409);
      const r = this.releases.find((x) => x.guid === body.guid)!;
      const told = (body.downloadClientId as number | null) ?? (this.showTags.includes(5) ? 2 : 1);
      this.grab(r.title, r.content, this.recordGrabOn ?? (body.episodeIds as number[]), this.idOf(r.guid), r.inner, this.ignoresClient ? 3 - told : told);
      this.jobs.at(-1)!.unlisted = true;
      if (this.crash === 'unwritten') {
        // Stopped after the client took it and before the grab was written down: nothing holds this download.
        this.crash = null;
        this.history = this.history.filter((h) => h.downloadId !== this.idOf(r.guid));
        this.down = true;
        return json({}, 503);
      }
      return json({});
    }
    if (method === 'POST' && path === '/command') {
      const files = body.files as Entry[] | undefined;
      const paths = (f: Entry[]) => f.map((x) => x.path).sort().join('|');
      const joined = body.name === 'ManualImport' && this.commands.find((c) => c.status !== 'completed' && c.name === 'ManualImport' && paths(c.body.files ?? []) === paths(files ?? []));
      if (joined) return json({ id: joined.id, name: joined.name }, 201);
      const c: Command = { id: this.ids++, name: String(body.name), status: 'queued', body: body as Command['body'] };
      this.commands.push(c);
      return json({ id: c.id, name: c.name }, 201);
    }
    if (method === 'POST' && path.startsWith('/history/failed/')) {
      const h = this.history.find((x) => x.id === Number(path.split('/')[3]))!;
      this.blocked.push(h.sourceTitle);
      this.event('downloadFailed', h.sourceTitle, h.downloadId, h.episodeId, { message: 'Manually marked as failed' });
      return json({});
    }
    if (method === 'PUT' && path === '/episodefile/bulk') {
      const text = (q: Quality) => `${q.quality.name} v${q.revision.version} r${q.revision.real}`;
      for (const f of body as unknown as Array<{ id: number; quality: Quality }>) {
        const r = this.records.find((x) => x.id === f.id);
        this.qualityWrites.push({ from: r ? text(r.quality) : 'no file', to: text(f.quality), jobs: this.jobs.filter((j) => (j.client ?? OURS) === OURS && !this.history.some((h) => h.eventType === 'downloadFolderImported' && h.downloadId === j.downloadId)).filter((j) => !(j.agedOut && r && r.what.what !== 'OLD')).map((j) => j.title) });
      }
      if (this.refuse.has('quality')) return json({ message: 'database is locked' }, 500);
      for (const f of body as unknown as Array<{ id: number; quality: Quality }>) {
        const r = this.records.find((x) => x.id === f.id);
        if (r && !this.keepsQuality) r.quality = f.quality;
      }
      return json([], 202);
    }
    if (method === 'DELETE' && path.startsWith('/episodefile/')) {
      const r = this.records.find((x) => x.id === Number(path.split('/')[2]));
      if (!r) return json({}, 404);
      if (this.refuse.has('delete')) return json({ message: 'in use' }, 500);
      this.disk.delete(r.path);
      this.unlink(r.id);
      return json({});
    }
    if (method === 'DELETE' && path.startsWith('/queue/')) {
      const j = this.jobs.find((x) => x.queueId === Number(path.split('/')[2]) && this.lists(x));
      if (!j) return json({}, 404);
      // Sonarr passes the delete on, believes the answer, and drops its own record until its next round.
      if (this.busy(j)) j.unlisted = true;
      else if (!this.refuse.has('remove')) {
        this.archive(j);
        this.jobs = this.jobs.filter((x) => x !== j);
      }
      if (q.get('blocklist') === 'true') this.blocked.push(j.title);
      return json({});
    }
    throw new Error(`the stub has no ${label}`);
  }

  private file(r: Record_) {
    const c = r.what;
    return {
      id: r.id,
      seriesId: this.showOf(r.path) ?? 77,
      seasonNumber: r.seasonNumber,
      relativePath: r.path.slice(this.rootOf(this.showOf(r.path) ?? 77).length + 1),
      size: r.size,
      quality: r.quality,
      releaseGroup: 'GRP',
      mediaInfo: c.runTime === null ? null : { runTime: c.runTime, audioLanguages: c.audio ?? 'eng', subtitles: '', audioStreamCount: c.audioStreams ?? 1, resolution: c.resolution ?? '1920x1080', videoDynamicRangeType: c.range === undefined ? '' : c.range },
    };
  }
  /** Listed under the episode its name says, whatever the grab named. */
  private queueRecords(j: Job) {
    const ids = this.namedBy(j.title) ?? [undefined];
    const moving = j.state === 'downloading' || j.state === 'paused';
    const records = [
      ...ids.map((id) => ({ seriesId: 77, episodeId: id, seasonNumber: id === undefined ? undefined : this.ep(id).seasonNumber })),
      ...this.alsoQueued.filter((x) => x.downloadId === j.downloadId).map((x) => ({ seriesId: x.seriesId ?? 77, episodeId: x.episodeId, seasonNumber: x.seasonNumber })),
    ];
    return records.map((r, i) => ({
      ...r,
      id: i === 0 ? j.queueId : 900_000 + j.queueId * 10 + i,
      downloadId: j.downloadId,
      downloadClient: this.clientOf(j.client).name,
      title: j.title,
      size: j.file.content.size,
      sizeleft: j.sizeLeft,
      ...(j.added ? { added: j.added } : {}),
      status: j.state === 'done' ? 'completed' : j.state,
      trackedDownloadStatus: moving ? 'ok' : 'warning',
      trackedDownloadState: moving ? 'downloading' : j.state === 'done' ? 'importPending' : 'failed',
      ...(j.state === 'failed' ? { errorMessage: whyFailed(j) } : {}),
    }));
  }
  private release(r: Release) {
    const ids = this.namedBy(r.title)!;
    return {
      guid: r.guid,
      indexerId: 1,
      indexer: 'I',
      title: r.title,
      size: r.content.size,
      quality: Q(r.quality ?? 'WEBDL-1080p'),
      releaseGroup: r.group ?? 'NEW',
      approved: true,
      rejected: false,
      rejections: [],
      languages: r.languages?.map((name, id) => ({ id, name })) ?? EN,
      protocol: 'usenet',
      ageHours: 1,
      seasonNumber: this.ep(ids[0]!).seasonNumber,
      episodeNumbers: ids.map((id) => this.ep(id).episodeNumber),
      fullSeason: false,
      downloadAllowed: true,
    };
  }
}
