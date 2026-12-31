// PLAN-015 / DESIGN-005 D-20 — the Action Feedback projection (ADR-028). A READ-ONLY,
// derive-on-demand view of a downstream *arr action's live progress: given a Fix row (or the
// latest Force-Search `search_requested` event) + a LIVE read of the owning *arr's download
// queue + the sync-ingested ledger milestones, it computes a user-facing Action Progress Phase.
//
// NOTHING here writes. No new table, no migration, no enum growth (ADR-028): the phase is a
// projection recomputed per poll. Most actions use the live queue and ledger milestones.
// A Sonarr episode Other Fix also reads its exact command and bound download evidence until
// sync records the outcome. All *arr calls here use the read side of the bundle.
import {
  fixRequests,
  ledgerEvents,
  mediaItems,
  repairRequests,
  type ArrKind,
  type DbClient,
} from '@hnet/db';
import { redactSecrets } from '@hnet/arr';
import { and, desc, eq, gte, inArray, ne } from 'drizzle-orm';
import { resolveDb } from './db-client';
import { NotFoundError } from './errors';
import { guardArrCall, listMediaChildren, type MediaChildTarget } from './media-children';
import { onePressFixProgress } from './one-press-fix';
import { resolveSearchTarget, type SearchScope } from './action-scope';
import type { ArrClientBundle } from './arr-clients';
import { OPEN_FIX_STATUSES } from './fix-requests';
import { leftOutEpisodeIds, seasonFixLeftOut } from './fix-guards';
import type { SearchLeftOutEpisode } from './rollup-search';
import { OPEN_REPAIR_STATUSES } from './repair-requests';
import { getRepairGuideRemedies } from './repair-guide-settings';
import {
  episodeFixSearchEnd,
  isObservedEpisodeFix,
  observeEpisodeFixSearch,
  savedEpisodeFixSearchEnd,
  savedEpisodeSearchGrab,
} from './episode-fix-search';

// ---------------------------------------------------------------------------
// The phase model — the WIRE CONTRACT the Fable progress-UI agent consumes (DESIGN-005 D-20).
// ---------------------------------------------------------------------------

/**
 * DDD-001 T-90 — the derived, user-facing status of a downstream *arr action between trigger
 * and terminal. NEVER stored; recomputed per poll from (fix row | search event) + live Queue
 * (T-91) + recent ledger history.
 *
 *   non-terminal:  searching → queued → grabbed → downloading → importing
 *   terminal:      completed | nothing_found | stalled | failed
 */
export type ActionPhase =
  | 'checking'
  | 'queued'
  | 'searching'
  | 'grabbed'
  | 'downloading'
  | 'importing'
  | 'completed'
  | 'nothing_found'
  | 'stalled'
  | 'failed';

export interface ActionProgressChild {
  /** The *arr child id this row targets (sonarr episodeId / lidarr albumId). */
  childId: number;
  /** Display-durable label ('S06E02 · Rich' / album title). */
  label: string;
  phase: ActionPhase;
  /** 0–100 download percent (from size/sizeleft), when the child is in the queue. */
  progressPct?: number;
}

export interface ActionProgress {
  /** The headline phase (for a roll-up: the least-advanced non-terminal child). */
  phase: ActionPhase;
  /** 0–100 download percent (from size/sizeleft; summed across a roll-up's queue records). */
  progressPct?: number;
  /** Seconds until the *arr's estimatedCompletionTime (downloading only), floored at 0. */
  etaSeconds?: number;
  /** Per-child phases for a season/artist roll-up (T-89); absent for single targets. */
  perChild?: ActionProgressChild[];
  /** A short human note for the terminal/stalled cases (the stall reason). */
  message?: string;
  /** When a terminal search outcome has its own short label and plain-language reason. */
  label?: string;
  /** Continue polling until sync closes the Fix and releases the per-target lock. */
  awaitingSync?: boolean;
  retryAllowed?: boolean;
  /** The request is still open and holds the target, so a retry could only be refused: staff are the way on (OP1559). */
  askStaff?: true;
  /** Open, and nothing works on it right now: the chip and the bar hold still (DESIGN-055 D-16). */
  still?: true;
}

// ---------------------------------------------------------------------------
// Never-stuck windows (ADR-028 D2/D3; constants, not settings v1).
// ---------------------------------------------------------------------------

/** Test hook (e2e/dev-local only): the windows are constants in prod (ADR-028 C-06),
 *  but a 15-min found-nothing window is untestable in Playwright — the harness
 *  shortens it via env. Unset/invalid ⇒ the documented default. */
function windowMsFromEnv(name: string, fallbackMs: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallbackMs;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallbackMs;
}

/** No grab within this window after a search ⇒ the terminal `nothing_found` (ADR-028 D2). */
export const FOUND_NOTHING_WINDOW_MS = windowMsFromEnv(
  'ACTION_FOUND_NOTHING_WINDOW_MS',
  15 * 60 * 1000, // 15 min
);

/**
 * A non-terminal action older than this with no queue/import activity ⇒ `stalled` (ADR-028
 * D3). `trackedDownloadStatus:'error'` on a live queue record is `stalled` immediately.
 */
export const STALLED_THRESHOLD_MS = windowMsFromEnv(
  'ACTION_STALLED_THRESHOLD_MS',
  45 * 60 * 1000, // 45 min
);

const TERMINAL_PHASES: ReadonlySet<ActionPhase> = new Set([
  'completed',
  'nothing_found',
  'stalled',
  'failed',
]);

export function isTerminalPhase(phase: ActionPhase): boolean {
  return TERMINAL_PHASES.has(phase);
}

/** Advancement order among the NON-terminal phases (roll-up picks the least-advanced). */
const ADVANCEMENT: Record<ActionPhase, number> = {
  checking: 0,
  searching: 0,
  queued: 1,
  grabbed: 2,
  downloading: 3,
  importing: 4,
  completed: 5,
  nothing_found: 5,
  stalled: 5,
  failed: 5,
};

// ---------------------------------------------------------------------------
// A kind-agnostic queue record — the normalized subset the derivation reasons over.
// ---------------------------------------------------------------------------

/** The kind-agnostic queue record the derivation reasons over (exported for the phase-matrix tests). */
export interface NormalizedQueueRecord {
  status: string;
  trackedDownloadStatus: string;
  trackedDownloadState: string;
  size: number;
  sizeleft: number;
  estimatedCompletionTime: string | null;
  message: string | null;
  /** sonarr episodeId / lidarr albumId; null for radarr (the movie is the target). */
  childId: number | null;
  /** sonarr season number; null otherwise. */
  seasonNumber: number | null;
  downloadId?: string | null;
}

/** The *arr's own text for a queue row, shown to people: a download address it quotes loses its key (DESIGN-049 D-01). */
function queueMessage(rec: {
  errorMessage?: string | null;
  statusMessages?: { title?: string | null; messages?: string[] | null }[] | null;
}): string | null {
  if (rec.errorMessage) return redactSecrets(rec.errorMessage);
  const first = rec.statusMessages?.find((m) => (m.messages?.length ?? 0) > 0 || m.title);
  if (!first) return null;
  const text = first.messages?.[0] ?? first.title ?? null;
  return text === null ? null : redactSecrets(text);
}

/** Read the owning *arr's live queue for a parent id and normalize to the kind-agnostic shape. */
async function readNormalizedQueue(
  arr: Pick<ArrClientBundle, 'read'>,
  kind: ArrKind,
  parentArrItemId: number,
): Promise<NormalizedQueueRecord[]> {
  const norm = (rec: {
    status: string;
    trackedDownloadStatus?: string | null;
    trackedDownloadState?: string | null;
    size?: number | null;
    sizeleft?: number | null;
    estimatedCompletionTime?: string | null;
    errorMessage?: string | null;
    statusMessages?: { title?: string | null; messages?: string[] | null }[] | null;
    downloadId?: string | null;
    childId: number | null;
    seasonNumber: number | null;
  }): NormalizedQueueRecord => ({
    status: rec.status ?? '',
    trackedDownloadStatus: rec.trackedDownloadStatus ?? '',
    trackedDownloadState: rec.trackedDownloadState ?? '',
    size: rec.size ?? 0,
    sizeleft: rec.sizeleft ?? 0,
    estimatedCompletionTime: rec.estimatedCompletionTime ?? null,
    message: queueMessage(rec),
    childId: rec.childId,
    seasonNumber: rec.seasonNumber,
    downloadId: rec.downloadId,
  });

  if (kind === 'sonarr') {
    const records = await guardArrCall('sonarr GET /queue', () =>
      arr.read.sonarr.getQueue(parentArrItemId),
    );
    return records.map((r) =>
      norm({ ...r, childId: r.episodeId ?? null, seasonNumber: r.seasonNumber ?? null }),
    );
  }
  if (kind === 'lidarr') {
    const records = await guardArrCall('lidarr GET /queue', () =>
      arr.read.lidarr.getQueue(parentArrItemId),
    );
    return records.map((r) => norm({ ...r, childId: r.albumId ?? null, seasonNumber: null }));
  }
  const records = await guardArrCall('radarr GET /queue', () =>
    arr.read.radarr.getQueue(parentArrItemId),
  );
  return records.map((r) => norm({ ...r, childId: null, seasonNumber: null }));
}

// ---------------------------------------------------------------------------
// Pure derivation — exported for the phase-matrix unit tests (no DB, no *arr).
// ---------------------------------------------------------------------------

const clampPct = (n: number): number => Math.max(0, Math.min(100, Math.round(n)));

/**
 * Map ONE live queue record to a phase, ignoring the time windows (those apply only when a
 * target is ABSENT from the queue). Precedence: definitive failure → hard error (stalled,
 * ADR-028 D3) → import lifecycle → active download → client wait state.
 */
export function phaseFromQueueRecord(rec: {
  status: string;
  trackedDownloadStatus: string;
  trackedDownloadState: string;
  message?: string | null;
}): { phase: ActionPhase; message?: string } {
  const state = rec.trackedDownloadState.toLowerCase();
  const tds = rec.trackedDownloadStatus.toLowerCase();
  const status = rec.status.toLowerCase();
  const message = rec.message ?? undefined;

  if (state === 'failed' || state === 'failedpending' || status === 'failed') {
    return { phase: 'failed', message };
  }
  // A hard tracked-download error is stalled immediately (recoverable — retry affordance).
  if (tds === 'error') return { phase: 'stalled', message };
  if (state === 'imported') return { phase: 'completed' };
  if (state === 'importing' || state === 'importpending') return { phase: 'importing' };
  // Import needs manual attention (blocked/failed-to-import/ignored) — stalled, not failed.
  if (state === 'importblocked' || state === 'importfailed' || state === 'ignored') {
    return { phase: 'stalled', message };
  }
  // Client wait states — NOT actively pulling bytes even when the tracked state is 'downloading'
  // (a paused/delayed grab sits at 0% progress) → queued, checked before the downloading catch.
  if (status === 'queued' || status === 'delay' || status === 'paused') {
    return { phase: 'queued', message };
  }
  if (state === 'downloading' || status === 'downloading') return { phase: 'downloading' };
  if (status === 'completed') return { phase: 'importing' }; // download done, import imminent
  // A transient client warning with no download/import signal keeps moving (queued), not stalled:
  // warnings resolve on their own (verified live 2026-07-07); the 45-min window catches the rest.
  if (status === 'downloadclientunavailable' || status === 'warning' || tds === 'warning') {
    return { phase: 'queued', message };
  }
  return { phase: 'downloading', message };
}

function etaSecondsFrom(records: NormalizedQueueRecord[], now: Date): number | undefined {
  let latest: number | undefined;
  for (const r of records) {
    if (!r.estimatedCompletionTime) continue;
    const t = Date.parse(r.estimatedCompletionTime);
    if (Number.isNaN(t)) continue;
    latest = latest === undefined ? t : Math.max(latest, t);
  }
  if (latest === undefined) return undefined;
  return Math.max(0, Math.round((latest - now.getTime()) / 1000));
}

/** Aggregate the queue records that back ONE target into a single phase + percent + eta. */
function aggregateQueuePhase(
  records: NormalizedQueueRecord[],
  now: Date,
): { phase: ActionPhase; progressPct?: number; etaSeconds?: number; message?: string } {
  const perRec = records.map((r) => ({ ...phaseFromQueueRecord(r), rec: r }));
  const nonTerminal = perRec.filter((p) => !isTerminalPhase(p.phase));

  let phase: ActionPhase;
  let message: string | undefined;
  if (nonTerminal.length > 0) {
    // Least-advanced non-terminal record leads (mirrors the roll-up rule).
    const min = nonTerminal.reduce((a, b) =>
      ADVANCEMENT[a.phase] <= ADVANCEMENT[b.phase] ? a : b,
    );
    phase = min.phase;
    message = min.message;
  } else {
    const pick =
      perRec.find((p) => p.phase === 'completed') ??
      perRec.find((p) => p.phase === 'stalled') ??
      perRec.find((p) => p.phase === 'failed') ??
      perRec[0]!;
    phase = pick.phase;
    message = pick.message;
  }

  const sized = records.filter((r) => r.size > 0);
  const sumSize = sized.reduce((s, r) => s + r.size, 0);
  const sumLeft = sized.reduce((s, r) => s + Math.min(r.sizeleft, r.size), 0);
  const progressPct = sumSize > 0 ? clampPct(((sumSize - sumLeft) / sumSize) * 100) : undefined;
  const etaSeconds = phase === 'downloading' ? etaSecondsFrom(records, now) : undefined;
  return { phase, progressPct, etaSeconds, message };
}

export interface DeriveTargetInput {
  now: Date;
  /** The window anchor — fix.created_at OR the search_requested event's occurred_at. */
  anchorAt: Date;
  /** A hard terminal already stamped on the durable fix row (authority beats the projection). */
  rowTerminal?: 'completed' | 'failed';
  /** A bazarr_subtitle fix has no *arr queue/import — it rests at `searching` (never stalls). */
  isSubtitle?: boolean;
  /** The live queue records matching THIS target (already filtered). */
  queueRecords: NormalizedQueueRecord[];
  /** A matching `imported` ledger milestone landed since the anchor (⇒ completed). */
  hasImported?: boolean;
  /** A `grabbed` milestone landed since the anchor. */
  hasGrabbed?: boolean;
  /** A `download_failed` milestone landed since the anchor. */
  hasDownloadFailed?: boolean;
  /** The most recent matching ledger milestone time (staleness reference after a grab). */
  lastActivityAt?: Date;
}

/**
 * The heart of ADR-028 — derive ONE target's phase from (row terminal | live queue | ledger
 * milestones | the two windows). Pure; the DB/*arr I/O lives in compute{Fix,Search}Progress.
 */
export function derivePhaseForTarget(
  input: DeriveTargetInput,
): { phase: ActionPhase; progressPct?: number; etaSeconds?: number; message?: string } {
  // 1. The durable fix row is authority for its terminals (the projection never overrides it).
  if (input.rowTerminal === 'failed') return { phase: 'failed' };
  if (input.rowTerminal === 'completed' || input.hasImported) {
    return { phase: 'completed', progressPct: 100 };
  }

  // 2. Subtitle fixes never touch the *arr queue — fire-and-forget at `searching`.
  if (input.isSubtitle) return { phase: 'searching', message: 'subtitles requested' };

  // 3. A download_failed with nothing live in the queue is a hard failure.
  if (input.hasDownloadFailed && input.queueRecords.length === 0) return { phase: 'failed' };

  // 4. Live in the queue → download/import phase (the authoritative in-flight signal).
  if (input.queueRecords.length > 0) return aggregateQueuePhase(input.queueRecords, input.now);

  // 5. Grabbed but not (yet) in the queue and not imported → grabbed, unless it went stale.
  if (input.hasGrabbed) {
    const since = (input.lastActivityAt ?? input.anchorAt).getTime();
    if (input.now.getTime() - since >= STALLED_THRESHOLD_MS) {
      return { phase: 'stalled', message: 'the download stopped before importing' };
    }
    return { phase: 'grabbed' };
  }

  // 6. No queue, no grab: still searching inside the window, else the never-stuck nothing_found.
  const age = input.now.getTime() - input.anchorAt.getTime();
  return age >= FOUND_NOTHING_WINDOW_MS ? { phase: 'nothing_found' } : { phase: 'searching' };
}

/** Roll-up headline: the least-advanced NON-terminal child, else the best terminal. */
export function rollupHeadlinePhase(childPhases: ActionPhase[]): ActionPhase {
  if (childPhases.length === 0) return 'nothing_found';
  const nonTerminal = childPhases.filter((p) => !isTerminalPhase(p));
  if (nonTerminal.length > 0) {
    return nonTerminal.reduce((a, b) => (ADVANCEMENT[a] <= ADVANCEMENT[b] ? a : b));
  }
  if (childPhases.includes('completed')) return 'completed';
  if (childPhases.includes('stalled')) return 'stalled';
  if (childPhases.includes('failed')) return 'failed';
  return 'nothing_found';
}

// ---------------------------------------------------------------------------
// Ledger-milestone flags (the sync-ingested grabbed/imported/download_failed events).
// ---------------------------------------------------------------------------

interface MilestoneEvent {
  eventType: string;
  occurredAt: Date;
  childId: number | null; // payload.episodeId / payload.albumId
}

const MILESTONE_TYPES = ['grabbed', 'imported', 'download_failed'] as const;

async function loadMilestones(
  db: ReturnType<typeof resolveDb>,
  mediaItemId: string,
  since: Date,
): Promise<MilestoneEvent[]> {
  const rows = await db
    .select({
      eventType: ledgerEvents.eventType,
      occurredAt: ledgerEvents.occurredAt,
      payload: ledgerEvents.payload,
    })
    .from(ledgerEvents)
    .where(
      and(
        eq(ledgerEvents.mediaItemId, mediaItemId),
        inArray(ledgerEvents.eventType, [...MILESTONE_TYPES]),
        gte(ledgerEvents.occurredAt, since),
      ),
    )
    .orderBy(desc(ledgerEvents.occurredAt));
  return rows.map((r) => {
    const payload = (r.payload ?? {}) as Record<string, unknown>;
    const raw = payload.episodeId ?? payload.albumId ?? null;
    const childId = typeof raw === 'number' ? raw : raw != null ? Number(raw) : null;
    return {
      eventType: r.eventType,
      occurredAt: r.occurredAt,
      childId: childId != null && Number.isFinite(childId) ? childId : null,
    };
  });
}

interface TargetFlags {
  hasImported: boolean;
  hasGrabbed: boolean;
  hasDownloadFailed: boolean;
  lastActivityAt?: Date;
}

/**
 * Reduce the milestone events to per-target flags. `childId === null` (radarr / show / artist /
 * item) matches ANY milestone for the media item (mirrors completeFixRequests' radarr rule);
 * a specific child matches events whose payload episode/album id equals it.
 */
function flagsForTarget(events: MilestoneEvent[], childId: number | null): TargetFlags {
  const flags: TargetFlags = { hasImported: false, hasGrabbed: false, hasDownloadFailed: false };
  for (const e of events) {
    if (childId !== null && e.childId !== childId) continue;
    if (e.eventType === 'imported') flags.hasImported = true;
    else if (e.eventType === 'grabbed') flags.hasGrabbed = true;
    else if (e.eventType === 'download_failed') flags.hasDownloadFailed = true;
    if (!flags.lastActivityAt || e.occurredAt > flags.lastActivityAt) {
      flags.lastActivityAt = e.occurredAt;
    }
  }
  return flags;
}

/** One target's flags from several episodes': imported only when every one imported, the rest when any did. */
function combinedFlags(all: TargetFlags[]): TargetFlags {
  if (all.length === 1) return all[0]!;
  const latest = all.map((f) => f.lastActivityAt).filter((d): d is Date => d !== undefined);
  return {
    hasImported: all.every((f) => f.hasImported),
    hasGrabbed: all.some((f) => f.hasGrabbed),
    hasDownloadFailed: all.some((f) => f.hasDownloadFailed),
    ...(latest.length > 0 ? { lastActivityAt: new Date(Math.max(...latest.map((d) => d.getTime()))) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Roll-up projection (season episodes / artist albums).
// ---------------------------------------------------------------------------

function projectRollup(
  children: MediaChildTarget[],
  queue: NormalizedQueueRecord[],
  events: MilestoneEvent[],
  now: Date,
  anchorAt: Date,
): ActionProgress {
  const perChild: ActionProgressChild[] = children.map((child) => {
    const records = queue.filter((r) => r.childId === child.arrChildId);
    const flags = flagsForTarget(events, child.arrChildId);
    const derived = derivePhaseForTarget({
      now,
      anchorAt,
      queueRecords: records,
      hasImported: flags.hasImported,
      hasGrabbed: flags.hasGrabbed,
      hasDownloadFailed: flags.hasDownloadFailed,
      lastActivityAt: flags.lastActivityAt,
    });
    return {
      childId: child.arrChildId,
      label: child.label,
      phase: derived.phase,
      ...(derived.progressPct !== undefined ? { progressPct: derived.progressPct } : {}),
    };
  });

  const phase = rollupHeadlinePhase(perChild.map((c) => c.phase));
  // Overall percent across every child's queue records (household "42% overall").
  const sized = queue.filter((r) => r.size > 0);
  const sumSize = sized.reduce((s, r) => s + r.size, 0);
  const sumLeft = sized.reduce((s, r) => s + Math.min(r.sizeleft, r.size), 0);
  const progressPct = sumSize > 0 ? clampPct(((sumSize - sumLeft) / sumSize) * 100) : undefined;

  return {
    phase,
    ...(progressPct !== undefined ? { progressPct } : {}),
    perChild,
  };
}

/**
 * Best-effort supplemental read for the close-on-import lag (the 300: Rise of an Empire hole):
 * the newest LIVE *arr grab dated at/after the anchor, or null. Used ONLY when the queue is empty
 * and no grabbed/imported ledger milestone has been ingested yet — i.e. exactly the window where a
 * completed-but-not-yet-synced import would otherwise regress the phase to `searching`/`nothing_found`.
 * The grab-history endpoints are already filtered to `grabbed`; an old bad grab we blocklisted sits
 * BEFORE the anchor, so the `>= anchor` filter isolates the replacement pull. Never throws — a read
 * failure just leaves the ledger-only phase in place.
 */
async function liveReplacementGrabSinceAnchor(
  arr: Pick<ArrClientBundle, 'read'>,
  kind: ArrKind,
  parentArrItemId: number,
  childId: number | null,
  anchorAt: Date,
): Promise<Date | null> {
  try {
    let dates: string[];
    if (kind === 'radarr') {
      const records = await arr.read.radarr.getMovieGrabHistory(parentArrItemId);
      dates = records.map((r) => r.date);
    } else if (kind === 'sonarr') {
      if (childId === null) return null; // whole-series has no single grab target
      const page = await arr.read.sonarr.getEpisodeGrabHistory(childId);
      dates = page.records.map((r) => r.date);
    } else {
      if (childId === null) return null;
      const page = await arr.read.lidarr.getAlbumGrabHistory(childId);
      dates = page.records.map((r) => r.date);
    }
    let latest: number | null = null;
    for (const d of dates) {
      const t = Date.parse(d);
      if (!Number.isNaN(t) && t >= anchorAt.getTime()) {
        latest = latest === null ? t : Math.max(latest, t);
      }
    }
    return latest === null ? null : new Date(latest);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The two projectors — the tRPC procedures call these (queries, never mutations).
// ---------------------------------------------------------------------------

export interface ComputeFixProgressInput {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  fixRequestId: string;
  /** The caller — own-fix (requester) or admin may read; anyone else sees NOT_FOUND (no leak). */
  requesterId: string;
  requesterIsAdmin?: boolean;
  asOf?: Date;
}

const ENDED_WITHOUT_A_COPY: readonly ActionPhase[] = ['nothing_found', 'stalled', 'failed'];

/**
 * OP1559 — an action on one Sonarr episode that ended without a new copy, while an open Fix or Repair Request still
 * holds the episode: a queue-aware Force Search (DESIGN-055 D-07) starts nothing then, so the retry is not offered and
 * staff are. A Release Pick or a staff replacement keeps its button: Force Search can still add their finished download.
 * Without the `import_check` remedy Force Search takes no lock, and the retry works.
 */
async function withoutRefusedRetry(
  db: ReturnType<typeof resolveDb>,
  arr: Pick<ArrClientBundle, 'read'>,
  progress: ActionProgress,
  target: { arrKind: ArrKind; arrItemId: number; mediaItemId: string; episodeId: number | null },
): Promise<ActionProgress> {
  const { episodeId } = target;
  if (target.arrKind !== 'sonarr' || episodeId === null || !ENDED_WITHOUT_A_COPY.includes(progress.phase)) return progress;
  if (!(await getRepairGuideRemedies(db)).import_check) return progress;
  const fixes = await db
    .select({
      scope: fixRequests.targetScope,
      childId: fixRequests.targetArrChildId,
      season: fixRequests.targetSeason,
      actions: fixRequests.actionsTaken,
    })
    .from(fixRequests)
    .where(
      and(
        eq(fixRequests.mediaItemId, target.mediaItemId),
        inArray(fixRequests.status, [...OPEN_FIX_STATUSES]),
        ne(fixRequests.reason, 'missing_subtitles'),
      ),
    );
  const repairs = await db
    .select({
      kind: repairRequests.kind,
      scope: repairRequests.scope,
      childIds: repairRequests.targetChildIds,
      season: repairRequests.seasonNumber,
    })
    .from(repairRequests)
    .where(
      and(eq(repairRequests.mediaItemId, target.mediaItemId), inArray(repairRequests.status, [...OPEN_REPAIR_STATUSES])),
    );
  // `continues`: Force Search may still add this request's own finished download (owned-sonarr-import.ts).
  const open = [
    ...fixes.map((f) => ({
      whole: f.scope === 'item',
      episodes: f.scope === 'episode' ? [f.childId] : [],
      season: f.scope === 'season' && !seasonFixLeftOut({ targetScope: f.scope, actionsTaken: f.actions }, [episodeId]) ? f.season : null,
      continues: f.actions.some((a) => a.step === 'wrong_content_replace'),
    })),
    ...repairs.map((r) => ({
      whole: false,
      episodes: r.scope === 'episode' ? r.childIds : [],
      season: r.scope === 'episode' ? null : r.season,
      continues: r.kind === 'release_pick' && r.scope === 'episode',
    })),
  ];
  // Only a season's own request, which holds every episode in it that it did not leave out, needs the episode's season.
  let season: number | null = null;
  if (open.some((o) => o.season !== null)) {
    const episodes = await guardArrCall(`sonarr GET /episode?seriesId=${target.arrItemId}`, () =>
      arr.read.sonarr.listEpisodes(target.arrItemId),
    );
    season = episodes.find((e) => e.id === episodeId)?.seasonNumber ?? null;
  }
  const holding = open.filter(
    (o) => o.whole || o.episodes.includes(episodeId) || (o.season !== null && o.season === season),
  );
  if (holding.length === 0 || (holding.length === 1 && holding[0]!.continues)) return progress;
  return { ...progress, retryAllowed: false, askStaff: true };
}

/**
 * ADR-028 — the live Action Progress Phase for a Fix. Reads the fix row (authority for its own
 * terminals), live Sonarr command evidence where needed, the queue and sync-ingested milestones.
 * Own-fix or admin only. A season fix reports per-child episode phases + the roll-up headline.
 */
export async function computeFixProgress(input: ComputeFixProgressInput): Promise<ActionProgress> {
  const db = resolveDb(input.db);
  const [fix] = await db
    .select({
      id: fixRequests.id,
      requesterId: fixRequests.requesterId,
      status: fixRequests.status,
      targetScope: fixRequests.targetScope,
      targetArrChildId: fixRequests.targetArrChildId,
      targetSeason: fixRequests.targetSeason,
      pathTaken: fixRequests.pathTaken,
      reason: fixRequests.reason,
      actionsTaken: fixRequests.actionsTaken,
      createdAt: fixRequests.createdAt,
      mediaItemId: fixRequests.mediaItemId,
      arrKind: mediaItems.arrKind,
      arrItemId: mediaItems.arrItemId,
    })
    .from(fixRequests)
    .innerJoin(mediaItems, eq(mediaItems.id, fixRequests.mediaItemId))
    .where(eq(fixRequests.id, input.fixRequestId));
  if (!fix) throw new NotFoundError(`Fix request ${input.fixRequestId} not found`);
  // Own-fix or admin. Non-owners get NOT_FOUND (never reveal another member's fix exists).
  if (fix.requesterId !== input.requesterId && !input.requesterIsAdmin) {
    throw new NotFoundError(`Fix request ${input.fixRequestId} not found`);
  }

  // DESIGN-055 D-16 step 3: a one-press Fix's run says where it is itself.
  if (fix.pathTaken === 'checked_swap') {
    const run = await onePressFixProgress({ db, arr: input.arr, fixRequestId: fix.id, userId: input.requesterId, userIsAdmin: input.requesterIsAdmin, now: input.asOf });
    if (run) return run;
  }

  // A fix closed to a non-open terminal the projection has no live phase for (timed_out /
  // closed_manually) reports a terminal phase so the client stops polling — no *arr read needed.
  if (fix.status === 'timed_out' || fix.status === 'closed_manually') {
    const settled = savedEpisodeFixSearchEnd(fix.actionsTaken, fix.status);
    if (settled) return settled;
    return {
      phase: 'nothing_found',
      message:
        fix.status === 'closed_manually'
          ? 'this fix was closed manually'
          : 'this fix was closed automatically (timed out)',
    };
  }

  const now = input.asOf ?? new Date();
  const anchorAt = fix.createdAt;
  const kind = fix.arrKind;
  const rowTerminal =
    fix.status === 'completed' ? 'completed' : fix.status === 'failed' ? 'failed' : undefined;
  const isSubtitle = fix.pathTaken === 'bazarr_subtitle';

  if (isObservedEpisodeFix(fix)) {
    if (rowTerminal === 'completed') return { phase: 'completed', progressPct: 100 };
    if (rowTerminal === 'failed') return savedEpisodeFixSearchEnd(fix.actionsTaken, fix.status) ?? { phase: 'failed' };
    const ended = savedEpisodeFixSearchEnd(fix.actionsTaken, fix.status);
    // An end that proves nothing leaves the row open, and holds the episode until the sweep or staff close it.
    if (ended) return ended.retryAllowed ? ended : { ...ended, askStaff: true };
    let grab = savedEpisodeSearchGrab(fix.actionsTaken);
    if (!grab) {
      const observation = await observeEpisodeFixSearch(fix, input.arr.read.sonarr, now);
      if (observation.outcome === 'checking' || observation.outcome === 'searching') return { phase: observation.outcome };
      if (observation.outcome === 'delegated') {
        return { phase: 'checking', label: 'Search left to Sonarr', message: 'The Fix left the search to Sonarr’s Redownload Failed setting.' };
      }
      if (observation.outcome !== 'grabbed') {
        // The row is still open, so a retry would only meet its lock: offer it once the end is saved.
        return { ...episodeFixSearchEnd(observation.outcome, fix.actionsTaken), awaitingSync: true, retryAllowed: false };
      }
      grab = observation;
    }

    const queue = await readNormalizedQueue(input.arr, kind, fix.arrItemId);
    const progress = derivePhaseForTarget({
      now,
      anchorAt,
      queueRecords: queue.filter((record) => record.childId === fix.targetArrChildId && record.downloadId === grab.downloadId),
      hasGrabbed: true,
      lastActivityAt: grab.grabbedAt,
    });
    // Queue state can say imported even when its history links an old file. Sync alone closes the Fix.
    if (progress.phase === 'completed') return { ...progress, phase: 'importing' };
    if (progress.phase === 'failed' || progress.phase === 'stalled') {
      // A failed download is settled by the next sync; one that is stuck can hold the episode for the 48 hours.
      const stuck = progress.phase === 'stalled' ? { askStaff: true as const } : {};
      return { ...progress, awaitingSync: true, retryAllowed: false, ...stuck };
    }
    return progress;
  }

  const queue = await readNormalizedQueue(input.arr, kind, fix.arrItemId);
  const events = await loadMilestones(db, fix.mediaItemId, anchorAt);

  // Season roll-up — per-episode phases + the least-advanced headline.
  if (fix.targetScope === 'season' && fix.targetSeason !== null) {
    const children = await listMediaChildren({
      db: input.db,
      arr: input.arr,
      mediaItemId: fix.mediaItemId,
    });
    const leftOut = leftOutEpisodeIds(fix.actionsTaken);
    const seasonChildren = children.filter((c) => c.seasonNumber === fix.targetSeason && !leftOut.includes(c.arrChildId));
    if (seasonChildren.length > 0) {
      return projectRollup(seasonChildren, queue, events, now, anchorAt);
    }
    // Fall through to a headline over the whole-series queue if no children resolve.
  }

  const childId = fix.targetArrChildId; // null for radarr / item / season-fallback
  const records = childId === null ? queue : queue.filter((r) => r.childId === childId);
  const flags = flagsForTarget(events, childId);
  let hasGrabbed = flags.hasGrabbed;
  let lastActivityAt = flags.lastActivityAt;

  // Close-on-import correctness (the 300: Rise of an Empire hole): once an import completes, the
  // *arr clears the queue record, but the grabbed/imported ledger milestones lag by up to one sync
  // interval. With an empty queue and no in-window milestone, the derivation would REGRESS to
  // `searching` (then the false terminal `nothing_found`) even though a real grab+import happened.
  // Only in that ambiguous window, consult the live *arr grab history: a grab at/after the anchor
  // means a replacement WAS pulled → feed it as `hasGrabbed` so the phase stays forward (grabbed, or
  // stalled if genuinely old), never regressing. completeFixRequests still closes the row to
  // `completed` once the import event is ingested.
  if (
    !isSubtitle &&
    rowTerminal === undefined &&
    records.length === 0 &&
    !flags.hasGrabbed &&
    !flags.hasImported &&
    !flags.hasDownloadFailed
  ) {
    const grabAt = await liveReplacementGrabSinceAnchor(
      input.arr,
      kind,
      fix.arrItemId,
      childId,
      anchorAt,
    );
    if (grabAt !== null) {
      hasGrabbed = true;
      lastActivityAt = grabAt;
    }
  }

  const progress = derivePhaseForTarget({
    now,
    anchorAt,
    rowTerminal,
    isSubtitle,
    queueRecords: records,
    hasImported: flags.hasImported,
    hasGrabbed,
    hasDownloadFailed: flags.hasDownloadFailed,
    lastActivityAt,
  });
  return withoutRefusedRetry(db, input.arr, progress, {
    arrKind: kind,
    arrItemId: fix.arrItemId,
    mediaItemId: fix.mediaItemId,
    episodeId: fix.targetScope === 'episode' ? childId : null,
  });
}

export interface ComputeSearchProgressInput {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  mediaItemId: string;
  scope?: SearchScope;
  targetChildId?: number;
  seasonNumber?: number;
  /** The caller — own-search (the event's requester) or admin; else NOT_FOUND. */
  requesterId: string;
  requesterIsAdmin?: boolean;
}

/**
 * ADR-028 — the live Action Progress Phase for a Force Search. Force Search leaves no
 * fix_requests row, so this keys off the MOST RECENT `search_requested` ledger event for the
 * grain (its occurred_at is the window/staleness anchor). Own-search or admin only. Season/artist
 * scopes report per-child phases; whole-show is a headline over the series queue.
 */
export async function computeSearchProgress(
  input: ComputeSearchProgressInput,
): Promise<ActionProgress> {
  const db = resolveDb(input.db);
  const [item] = await db
    .select({ id: mediaItems.id, arrKind: mediaItems.arrKind, arrItemId: mediaItems.arrItemId })
    .from(mediaItems)
    .where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);

  const kind = item.arrKind;
  // Resolve the grain exactly as recordSearchRequest did, so we match the stored event.
  const resolved = resolveSearchTarget(kind, {
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });

  const searchEvents = await db
    .select({
      occurredAt: ledgerEvents.occurredAt,
      requestedByUserId: ledgerEvents.requestedByUserId,
      payload: ledgerEvents.payload,
    })
    .from(ledgerEvents)
    .where(
      and(
        eq(ledgerEvents.mediaItemId, input.mediaItemId),
        eq(ledgerEvents.eventType, 'search_requested'),
      ),
    )
    .orderBy(desc(ledgerEvents.occurredAt));

  const match = searchEvents.find((e) => {
    const p = (e.payload ?? {}) as Record<string, unknown>;
    const childRaw = p.targetArrChildId;
    const child = typeof childRaw === 'number' ? childRaw : childRaw != null ? Number(childRaw) : null;
    const seasonRaw = p.seasonNumber;
    const season = typeof seasonRaw === 'number' ? seasonRaw : seasonRaw != null ? Number(seasonRaw) : null;
    return p.scope === resolved.scope && child === resolved.targetChildId && season === resolved.seasonNumber;
  });
  if (!match) {
    throw new NotFoundError(`No force-search on record for this target`);
  }
  // Own-search or admin. Non-owners get NOT_FOUND (no leak).
  if (match.requestedByUserId !== input.requesterId && !input.requesterIsAdmin) {
    throw new NotFoundError(`No force-search on record for this target`);
  }

  const now = new Date();
  const anchorAt = match.occurredAt;
  // OP1563: a season or show search that left episodes out follows only what it searched, not the copies it found there.
  const part = (match.payload ?? {}) as {
    leftOut?: SearchLeftOutEpisode[];
    plannedEpisodeIds?: number[];
  };
  const mine = (childId: number | null) => !part.leftOut || (childId !== null && !part.leftOut.some((e) => e.episodeId === childId));
  const queue = (await readNormalizedQueue(input.arr, kind, item.arrItemId)).filter((r) => mine(r.childId));
  const events = (await loadMilestones(db, input.mediaItemId, anchorAt)).filter((e) => mine(e.childId));

  // Season / artist roll-up — per-child phases (episodes of the season / the artist's albums).
  if (resolved.scope === 'season' && resolved.seasonNumber !== null) {
    const children = await listMediaChildren({
      db: input.db,
      arr: input.arr,
      mediaItemId: input.mediaItemId,
    });
    const planned = part.plannedEpisodeIds;
    const seasonChildren = children.filter(
      (c) => c.seasonNumber === resolved.seasonNumber && (!planned || planned.includes(c.arrChildId)),
    );
    if (seasonChildren.length > 0) return projectRollup(seasonChildren, queue, events, now, anchorAt);
  }
  if (resolved.scope === 'artist') {
    const children = await listMediaChildren({
      db: input.db,
      arr: input.arr,
      mediaItemId: input.mediaItemId,
    });
    if (children.length > 0) return projectRollup(children, queue, events, now, anchorAt);
  }

  // Single target (episode / album / movie) or a whole-show headline over the series queue.
  const childId = resolved.targetChildId; // null for item / show
  const records = childId === null ? queue : queue.filter((r) => r.childId === childId);
  // A whole-show search has no single completion — don't let one episode's import read as complete.
  const treatImportAsComplete = resolved.scope !== 'show';
  const flags = flagsForTarget(events, childId);
  let hasGrabbed = flags.hasGrabbed;
  let lastActivityAt = flags.lastActivityAt;

  // Same close-on-import lag guard as computeFixProgress: in the empty-queue / no-milestone window,
  // consult the live grab history so a completed-but-unsynced grab doesn't regress the phase.
  // (whole-show has no single grab target, so the helper returns null and we fall through.)
  if (
    records.length === 0 &&
    !flags.hasGrabbed &&
    !flags.hasImported &&
    !flags.hasDownloadFailed
  ) {
    const grabAt = await liveReplacementGrabSinceAnchor(
      input.arr,
      kind,
      item.arrItemId,
      childId,
      anchorAt,
    );
    if (grabAt !== null) {
      hasGrabbed = true;
      lastActivityAt = grabAt;
    }
  }

  const progress = derivePhaseForTarget({
    now,
    anchorAt,
    queueRecords: records,
    hasImported: treatImportAsComplete && flags.hasImported,
    hasGrabbed,
    hasDownloadFailed: flags.hasDownloadFailed,
    lastActivityAt,
  });
  return withoutRefusedRetry(db, input.arr, progress, {
    arrKind: kind,
    arrItemId: item.arrItemId,
    mediaItemId: item.id,
    episodeId: resolved.scope === 'episode' ? childId : null,
  });
}

export interface ComputeRepairProgressInput {
  db?: DbClient;
  arr: Pick<ArrClientBundle, 'read'>;
  repairRequestId: string;
  /** The caller — the person who asked for the repair, or an admin; anyone else sees NOT_FOUND (no leak). */
  requesterId: string;
  requesterIsAdmin?: boolean;
}

/**
 * ADR-028 / DESIGN-055 D-06 (PLAN-077 P5) — the live Action Progress Phase for a Repair Request that grabbed a release
 * (the Release Pick): the row is authority for its own terminals (completed, failed), then the live queue and the
 * ledger milestones for its one episode (or the movie) since the row was opened, exactly as for a Fix. A pick whose
 * download failed reads `failed`, so the guide offers another pick.
 */
export async function computeRepairProgress(input: ComputeRepairProgressInput): Promise<ActionProgress> {
  const db = resolveDb(input.db);
  const [row] = await db
    .select({
      id: repairRequests.id,
      requesterId: repairRequests.requesterId,
      status: repairRequests.status,
      kind: repairRequests.kind,
      targetChildIds: repairRequests.targetChildIds,
      createdAt: repairRequests.createdAt,
      mediaItemId: repairRequests.mediaItemId,
      arrKind: mediaItems.arrKind,
      arrItemId: mediaItems.arrItemId,
    })
    .from(repairRequests)
    .innerJoin(mediaItems, eq(mediaItems.id, repairRequests.mediaItemId))
    .where(eq(repairRequests.id, input.repairRequestId));
  if (!row || (row.requesterId !== input.requesterId && !input.requesterIsAdmin)) {
    throw new NotFoundError(`Repair request ${input.repairRequestId} not found`);
  }
  if (row.status === 'timed_out' || row.status === 'refused') {
    return { phase: 'nothing_found', message: 'this repair was closed automatically (timed out)' };
  }
  const now = new Date();
  const anchorAt = row.createdAt;
  const rowTerminal =
    row.status === 'completed' ? 'completed' : row.status === 'failed' ? 'failed' : undefined;
  if (rowTerminal !== undefined) return derivePhaseForTarget({ now, anchorAt, rowTerminal, queueRecords: [] });

  const childId = row.arrKind === 'radarr' ? null : (row.targetChildIds[0] ?? null);
  const queue = await readNormalizedQueue(input.arr, row.arrKind, row.arrItemId);
  const events = await loadMilestones(db, row.mediaItemId, anchorAt);
  // DESIGN-055 P5 decision 17: a multi-episode Release Pick holds several episodes. Its download is any of theirs, and
  // it is added only once every one of them has imported.
  const children = row.arrKind === 'radarr' || row.targetChildIds.length <= 1 ? [childId] : row.targetChildIds;
  const records = childId === null ? queue : queue.filter((r) => r.childId !== null && children.includes(r.childId));
  const flags = combinedFlags(children.map((c) => flagsForTarget(events, c)));
  let hasGrabbed = flags.hasGrabbed;
  let lastActivityAt = flags.lastActivityAt;
  // The grab was sent before the row moved to `actioned`, so an empty queue right after it is the lag between the *arr
  // and the sync: the live grab history keeps the phase at `grabbed` instead of `searching`.
  if (records.length === 0 && !flags.hasGrabbed && !flags.hasImported && !flags.hasDownloadFailed) {
    const grabAt = await liveReplacementGrabSinceAnchor(input.arr, row.arrKind, row.arrItemId, childId, anchorAt);
    if (grabAt !== null) {
      hasGrabbed = true;
      lastActivityAt = grabAt;
    }
  }
  return derivePhaseForTarget({
    now,
    anchorAt,
    queueRecords: records,
    hasImported: flags.hasImported,
    hasGrabbed,
    hasDownloadFailed: flags.hasDownloadFailed,
    lastActivityAt,
  });
}
