// ADR-109 C-03 / DESIGN-055 D-09 (PLAN-077 P1) — the Fix plan: what a guarded Fix will do, read from the live *arr and
// decided by the pure guards (fix-guards.ts). READ-ONLY: it never writes. The Repair Guide shows it as the preview
// (`fix.preview`), and runFixRequest computes it again just before acting, so the guards hold even for a caller that
// skipped the preview, and a plan that changed since the preview is refused rather than run (the digest).
//
// The plan covers Sonarr and Radarr only (ADR-109 C-11: Lidarr keeps today's Fix). It applies the remedies that are on:
// `replacement_preview` reads the release list before any delete; `season_guard` holds back packs and shows an
// episode Fix's pack cost. With both off there is no plan, and Fix runs exactly as before, but for one case: an episode
// whose download still has another one in the queue is planned here whichever are on (DESIGN-005 D-15 rule 5).
import { createHash } from 'node:crypto';
import { mediaItems, type ArrKind, type DbClient, type FixReason } from '@hnet/db';
import { eq } from 'drizzle-orm';
import { ArrError, type ArrRelease, type ArrReleaseHistoryRecord } from '@hnet/arr';
import { FixRateLimitError, FixRefusedError, FixTargetRequiredError, LedgerItemTombstonedError, NotFoundError } from './errors';
import { assertFixAllowed, openWorkWaitsFor } from './fix-requests';
import { resolveDb } from './db-client';
import type { ArrClientBundle } from './arr-clients';
import { guardArrCall, hasAired, listMediaChildren, type MediaChildTarget } from './media-children';
import { resolveFixTarget, type FixScope, type SearchScope } from './action-scope';
import { listTitleFlags } from './title-check';
import {
  arrSearchesAfterMarkFailed,
  checkReplacement,
  fileGrab,
  latestGrabsByEpisode,
  normalizeReleaseName,
  packCost,
  releaseCoversEpisode,
  splitSeasonByDownload,
  type CurrentFileIdentity,
  type EpisodeGrab,
  type FileGrab,
  type LeftOutEpisode,
  type ReplacementVerdict,
  type SameReleaseBasis,
} from './fix-guards';
import {
  episodesHeldBy,
  leftOutStates,
  needsRedownloadSetting,
  queuedLabels,
  readLeftOutCopies,
  readQueuedCopies,
  refuseUnplacedCopy,
  restOfDownload,
  seasonCopiesRefusal,
  withJustGrabbed,
  type PackStuck,
  type QueuedCopies,
} from './queued-copies';
import type { RepairGuideRemedies } from './repair-guide-settings';
import type { LanguagePlan } from './language-replace';

/** One episode, as the guide names it. */
export interface PlanEpisode {
  episodeId: number;
  label: string;
}

/** The file on disk, as the preview shows it. */
export interface PlanFile {
  fileId: number;
  name: string | null;
  releaseGroup: string | null;
  qualityName: string | null;
  size: number | null;
}

/** The release the *arr would take next, as the preview shows it (no URL, no guid). */
export interface PlanRelease {
  title: string;
  releaseGroup: string | null;
  qualityName: string | null;
  size: number | null;
  protocol: string | null;
  indexer: string | null;
  customFormatScore: number | null;
  fullSeason: boolean;
}

/** The Replacement Preview for one file. `unchecked` when the remedy is off, or when there is no file to delete. */
export interface PlanReplacement {
  verdict: ReplacementVerdict | 'unchecked';
  candidate: PlanRelease | null;
  basis: SameReleaseBasis | null;
}

/** The grab a blocklist path marks failed. */
export interface PlanGrab {
  grabId: number;
  sourceTitle: string | null;
  releaseSource: string | null;
  /** One episode only: its download, looked for in the queue once more right before the mark (OP1572). */
  downloadId?: string | null;
  /** Every episode it was grabbed for, which the *arr's own Redownload Failed searches after the mark (D-25). */
  grabbedEpisodeIds?: number[];
}

export interface BlocklistPlan {
  kind: 'blocklist';
  scope: 'item' | 'episode';
  targetLabel: string | null;
  /** The download to mark failed; null when there is none to mark (`grabState`), so the Fix only searches. */
  grab: PlanGrab | null;
  /** Episode scope only: how the download behind the current file was found (DESIGN-005 D-15). */
  grabState?: FileGrab['state'];
  /** The episode has a file, which this plan leaves in place (episode scope only). */
  hadFile?: boolean;
  /** Season guard: the other on-disk episodes this download also backs; blocking it costs them too. */
  packCost: PlanEpisode[];
  /** Missing episodes with a stuck copy in this download (DESIGN-005 D-15, OP1572), searched for too when `search`. Absent when none. */
  packStuck?: PackStuck[];
  digest: string;
}

export interface DeletePlan {
  kind: 'delete';
  scope: 'item' | 'episode';
  targetLabel: string | null;
  /** The file the Fix deletes; null when nothing is on disk (the Fix only searches). */
  file: PlanFile | null;
  replacement: PlanReplacement;
  /** The person chose to replace just this episode instead of blocking its pack (season guard). */
  insteadOfPack: boolean;
  /** Season guard: the other on-disk episodes the episode's pack backs (what blocking it instead would cost). */
  packCost: PlanEpisode[];
  /**
   * One episode only: what the file's own download still holds in the queue, so the download is not marked and only the
   * file is replaced (DESIGN-005 D-15, OP1572). Absent when there is no such download.
   */
  packQueued?: string[];
  /** With `packQueued`: the grab that is not marked, for the record. */
  grab?: PlanGrab;
  digest: string;
}

export interface SeasonMark extends PlanGrab {
  downloadKey: string;
  /** The on-disk episodes this download backs (all chosen). */
  episodes: PlanEpisode[];
  /**
   * Every episode with a grab record of this download, on disk or not: what the *arr's own Redownload Failed searches
   * after the mark (DESIGN-005 D-25), so the Fix does not search them a second time.
   */
  grabbedEpisodeIds: number[];
  /** Whether that search follows the mark, when it had to be read to decide this one (OP1563). */
  arrSearches?: boolean;
}

export interface SeasonDelete {
  episode: PlanEpisode;
  file: PlanFile;
  replacement: PlanReplacement;
}

export interface SeasonPlan {
  kind: 'season';
  seasonNumber: number;
  targetLabel: string;
  /** `blocklist` when any chosen episode has a download record; otherwise the guarded delete path. */
  mode: 'blocklist' | 'delete';
  /** The chosen episodes (every on-disk episode when the season guard is off or none were named). */
  chosen: PlanEpisode[];
  /** Downloads to mark failed: every on-disk episode they back was chosen. */
  marks: SeasonMark[];
  /** Packs left alone: they also back on-disk episodes the person marked fine. */
  heldBack: Array<{
    sourceTitle: string | null;
    chosen: PlanEpisode[];
    /** `state`: where the copy it is held for stands, also for an episode that was not chosen. */
    others: Array<PlanEpisode & { state?: LeftOutEpisode['state'] }>;
    /** Held for a copy of the others in the download queue: it is that copy, or marking it would search for it again (OP1563). */
    copyFound?: boolean;
  }>;
  /** Episodes with a copy in the download queue: nothing is marked, deleted or searched for them (OP1563). */
  leftOut: LeftOutEpisode[];
  /** Chosen episodes with no download record while others have one: left for an episode Fix. */
  noRecord: PlanEpisode[];
  /** Delete mode: the files the Fix deletes (each passed its Replacement Preview). */
  deletes: SeasonDelete[];
  /** Delete mode: the files left alone, with the preview that refused them. */
  refused: SeasonDelete[];
  /** The episodes the Fix searches after acting (before the D-25 Redownload Failed check). */
  searchEpisodeIds: number[];
  /** Missing episodes with a stuck copy in a marked download, which that search does not cover (OP1572). Absent when none. */
  packStuck?: PackStuck[];
  /** Every on-disk episode of the season was chosen: the search is today's SeasonSearch. */
  wholeSeason: boolean;
  /** Whether the plan does anything at all. */
  actionable: boolean;
  digest: string;
}

/** DESIGN-055 D-08 rule 4 (PLAN-077 P6): the Language Replace's plan lives in language-replace.ts. */
export type FixPlan = BlocklistPlan | DeletePlan | SeasonPlan | LanguagePlan;

export interface PlanFixInput {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  mediaItemId: string;
  scope?: SearchScope;
  targetChildId?: number;
  seasonNumber?: number;
  /** Season guard: the episodes the person marked wrong (absent ⇒ every on-disk episode). */
  episodeIds?: number[];
  /** Season guard: replace just this episode's file instead of blocking the pack that holds it. */
  replaceFile?: boolean;
  remedies: RepairGuideRemedies;
  /**
   * Who asked, for the release-search throttle (RELEASE_SEARCHES_PER_HOUR). Absent (the in-cluster tool) or an admin:
   * not throttled.
   */
  requesterId?: string | null;
  requesterIsAdmin?: boolean;
  /** Test clock for the release cache and throttle. */
  now?: () => number;
}

/**
 * DESIGN-055 D-09 — a release list is reused for this long, so a preview and the confirm's re-plan (and a person going
 * back and forth in the guide) cost one search of the indexers, not several.
 */
export const RELEASE_LIST_TTL_MS = 5 * 60_000;

/**
 * DESIGN-055 D-09 — a member's live release searches per hour (each one queries every indexer, whose API hits are
 * capped). A cached list costs nothing; admins and the in-cluster tool are not throttled. Kept per web pod, in memory.
 */
export const RELEASE_SEARCHES_PER_HOUR = 12;

const RELEASE_CACHE_MAX = 200;
const releaseCache = new Map<string, { at: number; releases: ArrRelease[] }>();
const searchesByRequester = new Map<string, number[]>();

/** Tests: forget every cached release list and every counted search. */
export function resetReleaseSearchState(): void {
  releaseCache.clear();
  searchesByRequester.clear();
}

/** One release list, from the cache when fresh, else a live search (throttled per member). */
async function releasesFor(
  input: PlanFixInput,
  key: string,
  read: () => Promise<ArrRelease[]>,
): Promise<ArrRelease[]> {
  return (await readReleaseListCached({ ...input, key, read })).releases;
}

/**
 * DESIGN-055 D-06, D-09 — one release list for `key` (`sonarr:season:<series>:<season>`, `sonarr:episode:<id>`,
 * `radarr:movie:<id>`), from the cache while it is younger than RELEASE_LIST_TTL_MS, else a live search, throttled to
 * RELEASE_SEARCHES_PER_HOUR for a member. `searchedAt` is when the *arr searched (the Release Pick's grab window counts
 * from it: the *arr keeps the rows it listed in its own cache for 30 minutes). Shared by the Fix plan and the Release
 * Pick, so a person who previews a season Fix and then opens the Release Pick costs the indexers one search.
 */
export async function readReleaseListCached(input: {
  key: string;
  read: () => Promise<ArrRelease[]>;
  requesterId?: string | null;
  requesterIsAdmin?: boolean;
  now?: () => number;
  /** The words a member sees at the throttle (the Fix's preview says "checked for replacements"). */
  throttleMessage?: string;
}): Promise<{ releases: ArrRelease[]; searchedAt: number; cached: boolean }> {
  const now = input.now ? input.now() : Date.now();
  const key = input.key;
  const hit = releaseCache.get(key);
  if (hit && now - hit.at < RELEASE_LIST_TTL_MS) return { releases: hit.releases, searchedAt: hit.at, cached: true };
  if (input.requesterId && !input.requesterIsAdmin) {
    const recent = (searchesByRequester.get(input.requesterId) ?? []).filter((at) => now - at < 3_600_000);
    if (recent.length >= RELEASE_SEARCHES_PER_HOUR) {
      throw new FixRateLimitError(
        input.throttleMessage ??
          'You have checked for replacements many times in a short while. Give it a little while and try again.',
      );
    }
    recent.push(now);
    searchesByRequester.set(input.requesterId, recent);
  }
  const releases = await input.read();
  releaseCache.set(key, { at: now, releases });
  if (releaseCache.size > RELEASE_CACHE_MAX) {
    let oldestKey: string | null = null;
    let oldestAt = Infinity;
    for (const [k, v] of releaseCache) {
      if (v.at < oldestAt) {
        oldestAt = v.at;
        oldestKey = k;
      }
    }
    if (oldestKey !== null) releaseCache.delete(oldestKey);
  }
  return { releases, searchedAt: now, cached: false };
}

/**
 * DESIGN-055 D-06 — forget the cached lists for these keys: after a grab the *arr's own decisions change (the release is
 * in the queue, a failed one is blocklisted), so the next list must be a fresh search.
 */
export function forgetReleaseLists(keys: readonly string[]): void {
  for (const key of keys) releaseCache.delete(key);
}

/** Whether a guarded plan applies at all: a Sonarr or Radarr Fix with a remedy that plans on. */
export function planApplies(kind: string, remedies: RepairGuideRemedies): boolean {
  return (kind === 'sonarr' || kind === 'radarr') && (remedies.replacement_preview || remedies.season_guard);
}

/** A stable digest of what a plan will DO (marks, deletes, searches), so a changed plan is refused, not run. */
export function planDigest(actions: unknown): string {
  return createHash('sha256').update(JSON.stringify(actions)).digest('hex').slice(0, 24);
}

const baseName = (path: string | null | undefined): string | null => {
  if (!path) return null;
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || null;
};

/** The *arr's file record, as the plan reads it (an episode file or a movie file). */
export interface FileRecord {
  id: number;
  relativePath?: string | null;
  sceneName?: string | null;
  releaseGroup?: string | null;
  quality?: {
    quality?: { name?: string | null; resolution?: number | null } | null;
    revision?: { version?: number | null } | null;
  } | null;
  size?: number | null;
  customFormatScore?: number | null;
  edition?: string | null;
}

export function planFile(file: FileRecord): PlanFile {
  return {
    fileId: file.id,
    name: baseName(file.relativePath),
    releaseGroup: file.releaseGroup ?? null,
    qualityName: file.quality?.quality?.name ?? null,
    size: file.size ?? null,
  };
}

/** The release name the file's last import (or, failing that, its grab) recorded. */
function recordedReleaseName(history: readonly ArrReleaseHistoryRecord[], fileId: number): string | null {
  const imports = history
    .filter((h) => h.fileId === fileId && /imported/i.test(h.eventType) && h.sourceTitle)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  return imports[0]?.sourceTitle ?? null;
}

/** The file as the Same Release test sees it (its own names, and the release name its history recorded). */
export function fileIdentity(file: FileRecord, history: readonly ArrReleaseHistoryRecord[]): CurrentFileIdentity {
  return {
    fileName: baseName(file.relativePath),
    sceneName: file.sceneName ?? null,
    releaseName: recordedReleaseName(history, file.id),
    releaseGroup: file.releaseGroup ?? null,
    qualityName: file.quality?.quality?.name ?? null,
    resolution: file.quality?.quality?.resolution ?? null,
    revision: file.quality?.revision?.version ?? null,
    edition: file.edition ?? null,
    size: file.size ?? null,
    customFormatScore: file.customFormatScore ?? null,
  };
}

export function planRelease(release: ArrRelease): PlanRelease {
  return {
    title: release.title,
    releaseGroup: release.releaseGroup,
    qualityName: release.qualityName,
    size: release.size,
    protocol: release.protocol,
    indexer: release.indexer,
    customFormatScore: release.customFormatScore,
    fullSeason: release.fullSeason,
  };
}

const UNCHECKED: PlanReplacement = { verdict: 'unchecked', candidate: null, basis: null };

/**
 * Build the plan for one guarded Fix. Throws NotFoundError / LedgerItemTombstonedError / FixTargetRequiredError like the
 * Fix itself, and ArrUpstreamError when a read fails (a Replacement Preview that cannot be read refuses the delete:
 * the caller never deletes on an unread preview).
 */
export async function planFix(input: PlanFixInput): Promise<FixPlan> {
  return (await planFixWithEpisodes(input)).plan;
}

/**
 * The plan with the live episode list it was made from (empty for a movie) and, for a season, the queued copies. `known`:
 * the copies an earlier reading for the same Fix saw, which stay left out even if they came in since.
 */
export async function planFixWithEpisodes(
  input: PlanFixInput,
  known?: QueuedCopies,
): Promise<{ plan: FixPlan; children: MediaChildTarget[]; copies?: QueuedCopies }> {
  const db = resolveDb(input.db);
  const [item] = await db
    .select({
      id: mediaItems.id,
      arrKind: mediaItems.arrKind,
      arrItemId: mediaItems.arrItemId,
      deletedFromArrAt: mediaItems.deletedFromArrAt,
    })
    .from(mediaItems)
    .where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (item.deletedFromArrAt !== null) {
    throw new LedgerItemTombstonedError(`Media item ${input.mediaItemId} is tombstoned — nothing to fix in the *arr`);
  }
  if (item.arrKind !== 'sonarr' && item.arrKind !== 'radarr') {
    throw new FixTargetRequiredError(`A guarded Fix plan covers Sonarr and Radarr only (not ${item.arrKind})`);
  }
  const resolved = resolveFixTarget(item.arrKind, {
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });

  if (item.arrKind === 'radarr') return { plan: await planMovie(input, item.arrItemId), children: [] };

  // Read before anything else: planning can take a minute, and a season with only copies on their way needs no more.
  // An episode that an open Fix Run holds is left out like one with a copy (DESIGN-055 D-16).
  const queued = resolved.scope === 'season' ? await readLeftOutCopies({ db, arr: input.arr, mediaItemId: item.id, seriesId: item.arrItemId }, known) : undefined;
  const children = await listMediaChildren({ db: input.db, arr: input.arr, mediaItemId: item.id });
  const history = await guardArrCall(`sonarr GET /history/series?seriesId=${item.arrItemId}`, () =>
    input.arr.read.sonarr.getSeriesReleaseHistory(item.arrItemId),
  );
  const latest = latestGrabsByEpisode(history);
  if (queued) {
    const copies = withJustGrabbed(queued, [...latest.values()]);
    const plan = await planSeason(input, item.arrItemId, resolved.seasonNumber!, children, history, latest, copies);
    return { plan, children, copies };
  }
  return { plan: await planEpisode(input, item.arrItemId, resolved.targetChildId!, children, history, latest, known), children };
}

async function planMovie(input: PlanFixInput, movieId: number): Promise<FixPlan> {
  const radarr = input.arr.read.radarr;
  const grabs = await guardArrCall(`radarr GET /history/movie?movieId=${movieId}&eventType=grabbed`, () =>
    radarr.getMovieGrabHistory(movieId),
  );
  const newest = grabs.slice().sort((a, b) => b.date.localeCompare(a.date))[0];
  if (newest) {
    const grab: PlanGrab = {
      grabId: newest.id,
      sourceTitle: newest.sourceTitle ?? null,
      releaseSource: typeof newest.data?.releaseSource === 'string' ? newest.data.releaseSource : null,
    };
    return {
      kind: 'blocklist',
      scope: 'item',
      targetLabel: null,
      grab,
      packCost: [],
      digest: planDigest({ kind: 'blocklist', grabId: grab.grabId }),
    };
  }
  const files = await guardArrCall(`radarr GET /moviefile?movieId=${movieId}`, () => radarr.listMovieFiles(movieId));
  const file = files[0] ?? null;
  let replacement = UNCHECKED;
  if (file && input.remedies.replacement_preview) {
    const [history, releases] = await Promise.all([
      guardArrCall(`radarr GET /history/movie?movieId=${movieId}`, () => radarr.getMovieReleaseHistory(movieId)),
      releasesFor(input, `radarr:movie:${movieId}`, () =>
        guardArrCall(`radarr GET /release?movieId=${movieId}`, () => radarr.listMovieReleases(movieId)),
      ),
    ]);
    const check = checkReplacement(fileIdentity(file, history), releases);
    replacement = {
      verdict: check.verdict,
      candidate: check.candidate ? planRelease(check.candidate) : null,
      basis: check.basis,
    };
  }
  return {
    kind: 'delete',
    scope: 'item',
    targetLabel: null,
    file: file ? planFile(file) : null,
    replacement,
    insteadOfPack: false,
    packCost: [],
    digest: planDigest({ kind: 'delete', fileId: file?.id ?? null, verdict: replacement.verdict }),
  };
}

function episodeRef(children: readonly MediaChildTarget[], episodeId: number): PlanEpisode {
  const child = children.find((c) => c.arrChildId === episodeId);
  return { episodeId, label: child?.label ?? `Episode ${episodeId}` };
}

/**
 * DESIGN-005 D-15 (OP1559) — an episode's Fix waits for a copy that is already in the download queue: another search, a
 * mark or a delete can only cost that copy. Refused before anything is written. A queue that cannot be read throws
 * ArrUpstreamError, so the Fix writes nothing then either. A failed or import-blocked download does not hold a Fix up; a
 * paused or stalled one does, but as its own answer, because waiting does not end it. A Fix asks twice: when it starts,
 * and right before its row is written, because planning can take a minute. Returns what it read, or null for a target
 * whose queue does not matter.
 */
export async function assertNoCopyOnItsWay(
  arr: Pick<ArrClientBundle, 'read'>,
  target: { arrKind: ArrKind; arrItemId: number; scope: FixScope; episodeId: number | null },
): Promise<QueuedCopies | null> {
  if (target.arrKind !== 'sonarr' || target.scope !== 'episode' || target.episodeId === null) return null;
  const copies = await readQueuedCopies(arr, target.arrItemId);
  const state = copies.episodes.get(target.episodeId);
  if (state === 'on_its_way') {
    throw new FixRefusedError(
      'on_its_way',
      'A new copy of this episode is already on its way, so nothing was changed. If it is still wrong once the new copy is in, use Fix again.',
    );
  }
  if (state === 'stopped') {
    throw new FixRefusedError(
      'download_stopped',
      'A new copy of this episode was found, but its download has stopped, so nothing was changed. Staff can get it going again.',
    );
  }
  return copies;
}

/**
 * D-15 (OP1572) — a download is left alone, for staff, while another open Fix or repair waits for a missing episode whose
 * stuck copy it holds. Read-only, and refused before anything is written.
 */
export async function refuseStuckForOthers(db: DbClient | undefined, mediaItemId: string, stuck: readonly PackStuck[] | undefined): Promise<void> {
  if (!stuck || stuck.length === 0) return;
  const waited = await openWorkWaitsFor({ db, mediaItemId, episodes: stuck });
  if (waited.size === 0) return;
  const labels = stuck.filter((e) => waited.has(e.episodeId)).map((e) => e.label);
  throw new FixRefusedError(
    'nothing_safe',
    `The download this came from also holds ${labels.join(', ')}, which ${labels.length === 1 ? 'is' : 'are'} being repaired, so nothing was changed. Staff can take a look.`,
  );
}

/** Whether a season plan would act on an episode whose copy turned up after the plan was read. */
export function seasonPlanTouches(plan: SeasonPlan, copies: QueuedCopies, children: readonly MediaChildTarget[]): boolean {
  const touched = new Set([
    ...plan.searchEpisodeIds,
    ...plan.deletes.map((d) => d.episode.episodeId),
    ...plan.marks.flatMap((m) => (m.arrSearches === false ? m.episodes.map((e) => e.episodeId) : m.grabbedEpisodeIds)),
    ...(plan.wholeSeason ? children.filter((c) => c.seasonNumber === plan.seasonNumber).map((c) => c.arrChildId) : []),
  ]);
  refuseUnplacedCopy(copies, plan.seasonNumber);
  return (
    [...leftOutStates(copies, children).keys()].some((id) => touched.has(id)) ||
    plan.marks.some((m) => [...copies.downloads.keys()].some((id) => m.downloadKey === `dl:${id}`))
  );
}

/**
 * The download behind each on-disk episode's file, for what a mark would cost. An episode whose own download cannot be
 * told counts for its latest grab, which is a guess: if its file really came from this pack and it was grabbed again
 * since, the pack is shown one episode cheaper than it is.
 */
export function grabsBehindFiles(
  history: readonly ArrReleaseHistoryRecord[],
  latest: ReadonlyMap<number, EpisodeGrab>,
  children: readonly MediaChildTarget[],
): Map<number, EpisodeGrab> {
  const out = new Map<number, EpisodeGrab>();
  for (const c of children) {
    if (!c.hasFile) continue;
    const grab = fileGrab(history, { episodeId: c.arrChildId, fileId: c.episodeFileId }).grab ?? latest.get(c.arrChildId);
    if (grab) out.set(c.arrChildId, grab);
  }
  return out;
}

async function readEpisodeFile(input: PlanFixInput, seriesId: number, target: MediaChildTarget): Promise<FileRecord | null> {
  if (target.episodeFileId === null || target.episodeFileId <= 0) return null;
  const files = await guardArrCall(`sonarr GET /episodefile?seriesId=${seriesId}`, () =>
    input.arr.read.sonarr.listEpisodeFileReleases(seriesId),
  );
  return files.find((f) => f.id === target.episodeFileId) ?? null;
}

/** The Replacement Preview for one episode's file: what the *arr would take once it is gone. */
async function episodeReplacement(input: PlanFixInput, target: MediaChildTarget, current: CurrentFileIdentity): Promise<PlanReplacement> {
  const releases = await releasesFor(input, `sonarr:episode:${target.arrChildId}`, () =>
    guardArrCall(`sonarr GET /release?episodeId=${target.arrChildId}`, () =>
      input.arr.read.sonarr.listEpisodeReleases(target.arrChildId),
    ),
  );
  const check = checkReplacement(current, releases, {
    covers: (r) =>
      target.seasonNumber === null || target.episodeNumber === null
        ? true
        : releaseCoversEpisode(r, { seasonNumber: target.seasonNumber, episodeNumber: target.episodeNumber }),
    episodeOfPack: true,
  });
  return {
    verdict: check.verdict,
    candidate: check.candidate ? planRelease(check.candidate) : null,
    basis: check.basis,
  };
}

/**
 * DESIGN-005 D-15 (OP1572) — the file's own download still has another episode's copy coming, so it is neither marked nor
 * removed: only the file goes, and the episode is searched by id. Nothing keeps the old release from that search then, so
 * the Replacement Preview always runs here, whichever guards are on: the file goes only when the *arr would take a
 * different release. Its own queue check is in that answer: it turns down whatever is no better than the queued download.
 */
async function planBesideQueuedPack(
  input: PlanFixInput,
  seriesId: number,
  target: MediaChildTarget,
  children: readonly MediaChildTarget[],
  history: readonly ArrReleaseHistoryRecord[],
  grab: PlanGrab,
  packQueued: string[],
): Promise<DeletePlan> {
  const file = await readEpisodeFile(input, seriesId, target);
  if (!file || children.some((c) => c.arrChildId !== target.arrChildId && c.episodeFileId === file.id)) {
    throw new FixRefusedError(
      'nothing_safe',
      `Its download still holds ${packQueued.join(', ')} in the download queue, and ${file ? 'its file holds another episode too' : 'its file could not be read'}, so nothing was changed. Staff can take a look.`,
    );
  }
  const replacement = await episodeReplacement(input, target, fileIdentity(file, history));
  // The download's own name too: a pack's files are often recorded under names of their own.
  if (replacement.verdict === 'ok' && sameReleaseName(grab.sourceTitle, replacement.candidate?.title)) {
    replacement.verdict = 'same_release';
    replacement.basis = 'name';
  }
  return {
    kind: 'delete',
    scope: 'episode',
    targetLabel: target.label,
    file: planFile(file),
    replacement,
    insteadOfPack: false,
    packCost: [],
    packQueued,
    grab,
    digest: planDigest({ kind: 'delete', fileId: file.id, verdict: replacement.verdict, packQueued: true }),
  };
}

const sameReleaseName = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && normalizeReleaseName(a) !== '' && normalizeReleaseName(a) === normalizeReleaseName(b);

/** Every episode a download was grabbed for. */
function grabbedFor(history: readonly ArrReleaseHistoryRecord[], downloadId: string): number[] {
  const ids = history.flatMap((h) => (h.eventType === 'grabbed' && h.downloadId === downloadId && h.episodeId !== null ? [h.episodeId] : []));
  return [...new Set(ids)].sort((a, b) => a - b);
}

/** The part of a digest for the other episodes a plan searches for. */
export const stuckDigest = (stuck: readonly PackStuck[]) =>
  stuck.length > 0 ? { others: stuck.filter((e) => e.search).map((e) => e.episodeId).sort((a, b) => a - b) } : {};

async function planEpisode(
  input: PlanFixInput,
  seriesId: number,
  episodeId: number,
  children: readonly MediaChildTarget[],
  history: readonly ArrReleaseHistoryRecord[],
  latest: ReadonlyMap<number, EpisodeGrab>,
  known: QueuedCopies | undefined,
): Promise<FixPlan> {
  const target = children.find((c) => c.arrChildId === episodeId);
  if (!target) throw new NotFoundError(`sonarr episode ${episodeId} not found on live series ${seriesId}`);
  const onDisk = children.filter((c) => c.hasFile).map((c) => c.arrChildId);
  const own = fileGrab(history, { episodeId, fileId: target.episodeFileId });
  const planGrab: PlanGrab | null =
    own.state === 'known'
      ? { grabId: own.grab.grabId, sourceTitle: own.grab.sourceTitle, releaseSource: own.grab.releaseSource, downloadId: own.grab.downloadId }
      : null;
  let packStuck: PackStuck[] = [];
  if (planGrab?.downloadId) {
    const { coming, stuck } = restOfDownload(await readQueuedCopies(input.arr, seriesId, known), planGrab.downloadId, [episodeId], children);
    if (coming.length > 0) return planBesideQueuedPack(input, seriesId, target, children, history, planGrab, queuedLabels(coming, children));
    packStuck = stuck;
    if (stuck.length > 0) planGrab.grabbedEpisodeIds = grabbedFor(history, planGrab.downloadId);
  }
  const shared =
    input.remedies.season_guard && own.grab ? packCost(grabsBehindFiles(history, latest, children), onDisk, episodeId) : [];
  const insteadOfPack = shared.length > 0 && input.replaceFile === true;
  // A pack that is already blocked costs nothing more, so blocking it is never offered.
  const cost = own.state === 'known' ? shared : [];

  if (own.state !== 'no_record' && !insteadOfPack) {
    // With other episodes on disk in it the person may still choose not to block the pack, so the Fix itself asks then.
    if (cost.length === 0) await refuseStuckForOthers(input.db, input.mediaItemId, packStuck);
    return {
      kind: 'blocklist',
      scope: 'episode',
      targetLabel: target.label,
      grab: planGrab,
      grabState: own.state,
      hadFile: target.hasFile,
      packCost: cost.map((id) => episodeRef(children, id)),
      ...(packStuck.length > 0 ? { packStuck } : {}),
      digest: planDigest({ kind: 'blocklist', grabId: planGrab?.grabId ?? null, packCost: cost, ...stuckDigest(packStuck) }),
    };
  }

  // The delete path: no grab history, or the person chose to replace just this episode instead of blocking its pack.
  const file = await readEpisodeFile(input, seriesId, target);
  const replacement =
    file && input.remedies.replacement_preview ? await episodeReplacement(input, target, fileIdentity(file, history)) : UNCHECKED;
  return {
    kind: 'delete',
    scope: 'episode',
    targetLabel: target.label,
    file: file ? planFile(file) : null,
    replacement,
    insteadOfPack,
    packCost: insteadOfPack ? cost.map((id) => episodeRef(children, id)) : [],
    digest: planDigest({ kind: 'delete', fileId: file?.id ?? null, verdict: replacement.verdict, insteadOfPack }),
  };
}

async function planSeason(
  input: PlanFixInput,
  seriesId: number,
  seasonNumber: number,
  children: readonly MediaChildTarget[],
  history: readonly ArrReleaseHistoryRecord[],
  latest: ReadonlyMap<number, EpisodeGrab>,
  queued: QueuedCopies,
): Promise<SeasonPlan> {
  const seasonEpisodes = children.filter((c) => c.seasonNumber === seasonNumber);
  if (seasonEpisodes.length === 0) {
    throw new NotFoundError(`Season ${seasonNumber} has no episodes on live series ${seriesId}`);
  }
  const onDisk = seasonEpisodes.filter((c) => c.hasFile).map((c) => c.arrChildId);
  // Without the season guard (or with no choice named) the Fix covers every on-disk episode, as today.
  const named = input.remedies.season_guard && input.episodeIds !== undefined;
  const wantedIds = named ? onDisk.filter((id) => input.episodeIds!.includes(id)) : onDisk;
  const wholeSeason = wantedIds.length === onDisk.length && onDisk.length > 0;
  // OP1563: an episode with a copy in the queue is left out, and so is one that shares its file.
  refuseUnplacedCopy(queued, seasonNumber);
  const copies = leftOutStates(queued, children);
  const chosenIds = wantedIds.filter((id) => !copies.has(id));
  // One that is being repaired is named even when it was not chosen: the Fix has to say it does not cover it.
  const leftOut = seasonEpisodes.flatMap((c) => {
    const state = copies.get(c.arrChildId);
    if (named && state !== 'being_repaired' && !wantedIds.includes(c.arrChildId)) return [];
    return state ? [{ episodeId: c.arrChildId, label: c.label, state }] : [];
  });
  // Every episode on disk has a copy: a Fix of the whole season still looks for the missing ones, as a season search does.
  const onlyMissing = wantedIds.length > 0 && chosenIds.length === 0;
  // What is on disk, and what is missing: monitored, and aired, or no copy of it can exist yet.
  const wanted = seasonEpisodes.filter((c) => (c.hasFile || (c.monitored && hasAired(c))) && !copies.has(c.arrChildId));
  const missing = wanted.some((c) => !c.hasFile);
  if (onlyMissing && !(wholeSeason && missing)) {
    throw seasonCopiesRefusal(named ? leftOut.filter((e) => wantedIds.includes(e.episodeId)) : leftOut);
  }
  // Guard off: every backing download is marked and episodes without a record are simply searched (today's Fix).
  // A left-out episode was not "marked fine", so its download is judged below and not by this split.
  const split = splitSeasonByDownload(latest, onDisk, wantedIds);
  const left = (ids: readonly number[]) => ids.filter((id) => !copies.has(id));
  const ref = (id: number) => episodeRef(children, id);
  const anyRecord = chosenIds.some((id) => latest.has(id));

  const marks: SeasonMark[] = [];
  const heldBack: SeasonPlan['heldBack'] = [];
  const noRecord: PlanEpisode[] = [];
  const deletes: SeasonDelete[] = [];
  const refused: SeasonDelete[] = [];
  const stuckIn = new Map<number, PackStuck>();
  let searchEpisodeIds: number[] = [];
  let mode: SeasonPlan['mode'];

  if (anyRecord || onlyMissing) {
    mode = 'blocklist';
    const candidates = split.markable.flatMap((d) => {
      const episodeIds = left(d.episodeIds);
      if (episodeIds.length === 0) return [];
      const grabbed = new Set<number>([...d.episodeIds, ...(d.downloadId ? grabbedFor(history, d.downloadId) : [])]);
      return [{ ...d, episodeIds, grabbedEpisodeIds: [...grabbed].sort((a, b) => a - b) }];
    });
    const config = candidates.some((d) => needsRedownloadSetting(d, copies))
      ? await guardArrCall('sonarr GET /config/downloadclient', () => input.arr.read.sonarr.getDownloadClientConfig())
      : null;
    for (const d of candidates) {
      const coming = episodesHeldBy(d, queued, copies, config);
      if (coming.length > 0) {
        heldBack.push({ sourceTitle: d.sourceTitle, chosen: d.episodeIds.map(ref), others: coming.map((id) => ({ ...ref(id), state: copies.get(id) })), copyFound: true });
        continue;
      }
      for (const e of restOfDownload(queued, d.downloadId, d.episodeIds, children).stuck) stuckIn.set(e.episodeId, e);
      marks.push({
        grabId: d.grabId,
        downloadKey: d.downloadKey,
        downloadId: d.downloadId,
        sourceTitle: d.sourceTitle,
        releaseSource: d.releaseSource,
        episodes: d.episodeIds.map(ref),
        grabbedEpisodeIds: d.grabbedEpisodeIds,
        ...(config ? { arrSearches: arrSearchesAfterMarkFailed(config, { data: { releaseSource: d.releaseSource } }) } : {}),
      });
    }
    for (const h of split.heldBack) {
      if (left(h.chosen).length === 0) continue;
      heldBack.push({ sourceTitle: h.sourceTitle, chosen: left(h.chosen).map(ref), others: h.others.map(ref) });
    }
    if (input.remedies.season_guard) for (const id of left(split.noRecord)) noRecord.push(ref(id));
    searchEpisodeIds = marks.flatMap((m) => m.episodes.map((e) => e.episodeId));
  } else {
    mode = 'delete';
    const files = chosenIds.length
      ? await guardArrCall(`sonarr GET /episodefile?seriesId=${seriesId}`, () =>
          input.arr.read.sonarr.listEpisodeFileReleases(seriesId),
        )
      : [];
    const releases =
      input.remedies.replacement_preview && chosenIds.length
        ? await releasesFor(input, `sonarr:season:${seriesId}:${seasonNumber}`, () =>
            guardArrCall(`sonarr GET /release?seriesId=${seriesId}&seasonNumber=${seasonNumber}`, () =>
              input.arr.read.sonarr.listSeasonReleases(seriesId, seasonNumber),
            ),
          )
        : null;
    for (const id of chosenIds) {
      const child = seasonEpisodes.find((c) => c.arrChildId === id)!;
      const file = files.find((f) => f.id === child.episodeFileId);
      if (!file) continue;
      let replacement = UNCHECKED;
      if (releases) {
        const check = checkReplacement(fileIdentity(file, history), releases, {
          covers: (r) =>
            child.episodeNumber === null
              ? false
              : releaseCoversEpisode(r, { seasonNumber, episodeNumber: child.episodeNumber }),
          episodeOfPack: true,
        });
        replacement = {
          verdict: check.verdict,
          candidate: check.candidate ? planRelease(check.candidate) : null,
          basis: check.basis,
        };
      }
      const entry = { episode: ref(id), file: planFile(file), replacement };
      if (replacement.verdict === 'same_release' || replacement.verdict === 'no_replacement') refused.push(entry);
      else deletes.push(entry);
    }
    searchEpisodeIds = deletes.map((d) => d.episode.episodeId);
  }

  // Today's season Fix searches the whole season when everything on disk was chosen and acted on.
  const heldForCopy = heldBack.filter((h) => h.copyFound);
  const actedOnRest =
    wholeSeason &&
    heldBack.length === heldForCopy.length &&
    noRecord.length === 0 &&
    refused.length === 0;
  const actedOnAll = actedOnRest && leftOut.length === 0 && heldForCopy.length === 0;
  if (actedOnRest && !actedOnAll) {
    // A season search would search the left-out episodes too, so the rest of the season is searched by id.
    const kept = new Set(heldForCopy.flatMap((h) => h.chosen.map((e) => e.episodeId)));
    searchEpisodeIds = wanted.map((c) => c.arrChildId).filter((id) => !kept.has(id));
  }
  await refuseStuckForOthers(input.db, input.mediaItemId, [...stuckIn.values()]);
  const packStuck = [...stuckIn.values()].filter((e) => (actedOnAll ? e.seasonNumber !== seasonNumber || !e.search : !searchEpisodeIds.includes(e.episodeId)));
  const actionable = onlyMissing || (mode === 'blocklist' ? marks.length > 0 : deletes.length > 0);
  return {
    kind: 'season',
    seasonNumber,
    targetLabel: `Season ${seasonNumber}`,
    mode,
    chosen: chosenIds.map(ref),
    marks,
    heldBack,
    leftOut,
    noRecord,
    deletes,
    refused,
    searchEpisodeIds,
    ...(packStuck.length > 0 ? { packStuck } : {}),
    wholeSeason: actedOnAll,
    actionable,
    digest: planDigest({
      kind: 'season',
      mode,
      marks: marks.map((m) => m.grabId).sort((a, b) => a - b),
      deletes: deletes.map((d) => d.file.fileId).sort((a, b) => a - b),
      search: actedOnAll ? 'season' : [...searchEpisodeIds].sort((a, b) => a - b),
      ...(leftOut.length > 0 ? { leftOut: leftOut.map((e) => e.episodeId) } : {}),
      ...stuckDigest(packStuck),
    }),
  };
}

/** One on-disk episode of a season, for the guide's "Which episodes are wrong?" list. */
export interface SeasonChoice {
  episodeId: number;
  label: string;
  /** The release its latest grab names, or null when it has no download record. */
  releaseName: string | null;
  /** Groups the episodes one download backs; null with no download record. */
  downloadKey: string | null;
  /** How many on-disk episodes of the season that download backs (2+ is a pack). */
  downloadEpisodes: number;
}

/**
 * DESIGN-055 D-09 — the season guard's list: every on-disk episode of the season with the download behind it, so the
 * guide can show which ones share a pack before anything is chosen. READ-ONLY, and no release search.
 */
export async function readSeasonChoices(input: {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  mediaItemId: string;
  seasonNumber: number;
}): Promise<SeasonChoice[]> {
  const db = resolveDb(input.db);
  const [item] = await db
    .select({ id: mediaItems.id, arrKind: mediaItems.arrKind, arrItemId: mediaItems.arrItemId })
    .from(mediaItems)
    .where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (item.arrKind !== 'sonarr') throw new FixTargetRequiredError('Only a TV season has episodes to choose');
  const children = await listMediaChildren({ db: input.db, arr: input.arr, mediaItemId: item.id });
  const onDisk = children.filter((c) => c.seasonNumber === input.seasonNumber && c.hasFile);
  if (onDisk.length === 0) return [];
  const history = await guardArrCall(`sonarr GET /history/series?seriesId=${item.arrItemId}`, () =>
    input.arr.read.sonarr.getSeriesReleaseHistory(item.arrItemId),
  );
  const latest = latestGrabsByEpisode(history);
  const counts = new Map<string, number>();
  for (const c of onDisk) {
    const key = latest.get(c.arrChildId)?.downloadKey;
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return onDisk.map((c) => {
    const grab = latest.get(c.arrChildId);
    return {
      episodeId: c.arrChildId,
      label: c.label,
      releaseName: grab?.sourceTitle ?? null,
      downloadKey: grab?.downloadKey ?? null,
      downloadEpisodes: grab ? (counts.get(grab.downloadKey) ?? 1) : 0,
    };
  });
}

/**
 * DESIGN-055 D-15 — an on-disk wrong-file episode has no safe replacement path. The same interlock
 * runs before both the legacy preview and its writer. Other has distinct uses, so it needs a live flag.
 */
export async function assertEpisodeFixSafe(input: {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  arrKind: ArrKind;
  arrItemId: number;
  mediaItemId: string;
  requesterId: string | null;
  requesterIsAdmin?: boolean;
  reason?: FixReason;
  scope: FixScope;
  episodeId: number | null;
  seasonNumber: number | null;
}): Promise<void> {
  const { arrKind, arrItemId, episodeId, reason, requesterId, scope } = input;
  if (arrKind !== 'sonarr' || scope !== 'episode' || episodeId === null || requesterId === null) return;
  if (reason !== 'wrong_content' && reason !== 'other') return;
  try {
    if (reason === 'wrong_content') {
      const episodes = await input.arr.read.sonarr.listEpisodes(arrItemId);
      const target = episodes.find((episode) => episode.id === episodeId && episode.seriesId === arrItemId);
      if (!target) throw new NotFoundError(`Sonarr episode ${episodeId} not found on series ${arrItemId}`);
      if (!target.hasFile || (target.episodeFileId ?? 0) <= 0) {
        throw new FixRefusedError('nothing_safe', "Couldn't fix this episode. There isn't a current file to replace.");
      }
    } else {
      const flags = await listTitleFlags({
        db: input.db,
        sonarr: input.arr.read.sonarr,
        mediaItemId: input.mediaItemId,
        episodeId,
      });
      if (flags.length === 0) return;
    }
  } catch (error) {
    if (error instanceof ArrError) {
      throw new FixRefusedError(
        'nothing_safe',
        "Couldn't fix this episode. The media manager didn't confirm which file is on it.",
      );
    }
    throw error;
  }

  await assertFixAllowed({
    ...input,
    requesterId,
    targetArrChildId: episodeId,
  });
  throw new FixRefusedError(
    'nothing_safe',
    "Couldn't fix this episode. Replacing it could remove the current file before the new one is in place.",
  );
}

/**
 * DESIGN-055 D-01, D-09 — the guide's preview for one person (`fix.preview`): null when no planning remedy is on or the
 * kind has none (Lidarr). It refuses early, like the Fix itself, when the person is over their hourly budget or a Fix is
 * already open on the grain, so a request that would be refused anyway never runs a release search.
 */
export async function previewFix(
  input: Omit<PlanFixInput, 'requesterId'> & { requesterId: string; reason?: FixReason },
): Promise<FixPlan | null> {
  const db = resolveDb(input.db);
  const [item] = await db
    .select({
      id: mediaItems.id,
      arrKind: mediaItems.arrKind,
      arrItemId: mediaItems.arrItemId,
      deletedFromArrAt: mediaItems.deletedFromArrAt,
    })
    .from(mediaItems)
    .where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (!planApplies(item.arrKind, input.remedies)) return null;
  if (item.deletedFromArrAt !== null) {
    throw new LedgerItemTombstonedError(`Media item ${input.mediaItemId} is tombstoned`);
  }
  const resolved = resolveFixTarget(item.arrKind, {
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });
  await assertNoCopyOnItsWay(input.arr, {
    arrKind: item.arrKind,
    arrItemId: item.arrItemId,
    scope: resolved.scope,
    episodeId: resolved.targetChildId,
  });
  await assertEpisodeFixSafe({
    ...input,
    arrKind: item.arrKind,
    arrItemId: item.arrItemId,
    scope: resolved.scope,
    episodeId: resolved.targetChildId,
    seasonNumber: resolved.seasonNumber,
  });
  await assertFixAllowed({
    db: input.db,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope: resolved.scope,
    targetArrChildId: resolved.targetChildId,
    seasonNumber: resolved.seasonNumber,
    arr: input.arr,
    arrItemId: item.arrItemId,
  });
  return planFix(input);
}
