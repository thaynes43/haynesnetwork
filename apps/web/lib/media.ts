// Pure display helpers for the media ledger UI (DESIGN-005 D-17 surfaces). Kept
// framework-free for cheap unit tests (ADR-010 unit layer).

export type ArrKindName = 'sonarr' | 'radarr' | 'lidarr';

// media-hierarchy actions: the scope a Fix / Force Search targets. 'item' = the whole
// unit (radarr movie); 'episode'/'album' = a single child; 'season' = a sonarr season;
// 'show'/'artist' = the whole series / discography (Force-Search-only). Kept here so the
// detail view and both dialogs agree on the shape carried into the tRPC mutations.
export type ActionScope = 'item' | 'show' | 'season' | 'episode' | 'artist' | 'album';

/** Client mirror of @hnet/domain OPEN_FIX_STATUSES (this file never imports domain). */
export const OPEN_FIX_STATUSES: ReadonlySet<string> = new Set(['pending', 'actioned', 'search_triggered']);

export interface ActionTarget {
  scope: ActionScope;
  /** What the dialog names in its copy, e.g. 'S01E02 · Chapter 2' / 'Season 2' / a title. */
  label: string;
  /** Episode id (sonarr) / album id (lidarr) — for 'episode'/'album'. */
  childId?: number;
  /** Sonarr season number — for 'season'. */
  seasonNumber?: number;
  /** One episode: it has a file on disk (never sent; "See every release" is for a missing episode). */
  hasFile?: boolean;
}

/** The tRPC fix.create / fix.forceSearch scope fields for a chosen target (null ⇒ legacy default). */
export function targetToInput(target: ActionTarget | null): {
  scope?: ActionScope;
  targetChildId?: number;
  seasonNumber?: number;
} {
  if (target === null) return {};
  return {
    scope: target.scope,
    ...(target.childId !== undefined ? { targetChildId: target.childId } : {}),
    ...(target.seasonNumber !== undefined ? { seasonNumber: target.seasonNumber } : {}),
  };
}

/** Sonarr season display name — season 0 is Specials. */
export function seasonName(seasonNumber: number): string {
  return seasonNumber === 0 ? 'Specials' : `Season ${seasonNumber}`;
}

export interface SeasonGroup {
  seasonNumber: number;
  episodes: SeasonEpisode[];
  onDiskCount: number;
  total: number;
}
export interface SeasonEpisode {
  arrChildId: number;
  label: string;
  hasFile: boolean;
  /** PLAN-030 — the merge key for the Plex episode still (ledger.plexEpisodeArt); null pre-correlation. */
  episodeNumber: number | null;
}

/** Group the live sonarr episode list into season sections, ordered by season number. */
export function groupBySeason(
  children: {
    arrChildId: number;
    label: string;
    hasFile: boolean;
    seasonNumber: number | null;
    episodeNumber?: number | null;
  }[],
): SeasonGroup[] {
  const bySeason = new Map<number, SeasonEpisode[]>();
  for (const child of children) {
    const season = child.seasonNumber ?? 0;
    const list = bySeason.get(season) ?? [];
    list.push({
      arrChildId: child.arrChildId,
      label: child.label,
      hasFile: child.hasFile,
      episodeNumber: child.episodeNumber ?? null,
    });
    bySeason.set(season, list);
  }
  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNumber, episodes]) => ({
      seasonNumber,
      episodes,
      onDiskCount: episodes.filter((e) => e.hasFile).length,
      total: episodes.length,
    }));
}

/** User-facing kind labels (the *arr names are plumbing, not UI copy). */
export const ARR_KIND_LABELS: Record<ArrKindName, string> = {
  sonarr: 'TV',
  radarr: 'Movie',
  lidarr: 'Music',
};

/** R-45 reason taxonomy labels (DDD-001 T-30 wording). */
export const FIX_REASON_LABELS: Record<string, string> = {
  wont_play_corrupt: "Won't play / corrupt",
  wrong_language: 'Wrong language',
  wrong_version_quality: 'Wrong version or quality',
  missing_subtitles: 'Missing subtitles',
  wrong_content: 'Wrong content entirely',
  other: 'Other',
  auto: 'Not asked (one-press Fix)',
};

/** Where a one-press Fix's run stands (DESIGN-055 D-16; mirrors @hnet/db EPISODE_FIX_STATES), for staff. */
export const FIX_RUN_LABELS: Record<string, string> = {
  diagnosing: 'Finding out what is wrong',
  remedy: 'Trying another repair',
  choosing: 'Choosing a release',
  grabbing: 'Asking for the download',
  downloading: 'Downloading a new copy',
  staging: 'Putting the new copy on a spare episode',
  checking: 'Checking the new copy',
  rejecting: 'Removing a copy that failed a check',
  exchanging: 'Swapping it in',
  cleaning: 'Removing the old file',
  completed: 'Replaced',
  not_fixed: 'Not fixed',
  stopped: 'Stopped',
  superseded: 'Changed by someone else',
  needs_staff: 'Needs a person',
};

/** A run's state and its reason in one line. Some reasons say the state themselves: "Stopped by a person." */
export function fixRunLine(run: { state: string; reason: string | null }): string {
  const label = FIX_RUN_LABELS[run.state] ?? run.state;
  if (!run.reason) return label;
  return run.reason.startsWith(label) ? run.reason : `${label}: ${run.reason}`;
}

/** The full R-45 reason taxonomy, in display order (mirrors @hnet/db FIX_REASONS). */
export const FIX_REASONS = [
  'wont_play_corrupt',
  'wrong_language',
  'wrong_version_quality',
  'missing_subtitles',
  'wrong_content',
  'other',
] as const;
export type FixReasonName = (typeof FIX_REASONS)[number];

/**
 * ADR-016 / DESIGN-005 D-19 — the per-kind Fix Reason offer rule (a framework-free MIRROR
 * of @hnet/domain's fixReasonsForKind; lib/media.ts never imports @hnet/domain). Sonarr/
 * Radarr get all six reasons; Music (lidarr) excludes `missing_subtitles` — Bazarr covers
 * the Radarr/Sonarr estate only.
 */
export function fixReasonsForKind(kind: ArrKindName): readonly FixReasonName[] {
  if (kind === 'lidarr') {
    return FIX_REASONS.filter((r) => r !== 'missing_subtitles');
  }
  return FIX_REASONS;
}

/** Fix Lifecycle labels (DDD-001 T-43). */
export const FIX_STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  actioned: 'Actioned',
  search_triggered: 'Search triggered',
  failed: 'Failed',
  completed: 'Completed',
  timed_out: 'Timed out',
  closed_manually: 'Closed',
};

export type BadgeTone = 'info' | 'ok' | 'warn' | 'danger' | 'muted';

/**
 * DESIGN-005 D-15 (OP1559) — what a Fix did before it searched, for staff. The stored path has no value of its own for a
 * Fix that only searched, so a step recorded as skipped speaks for it.
 */
export function fixPathText(fix: { pathTaken: string; actionsTaken: ReadonlyArray<Record<string, unknown>> }): string {
  if (fix.pathTaken === 'bazarr_subtitle') return 'bazarr subtitles';
  if (fix.pathTaken === 'checked_swap') return 'new copy checked, then swapped in';
  const [step, text] = fix.pathTaken === 'blocklist_search' ? ['mark_failed', 'blocklist+search'] : ['delete_file', 'delete+search'];
  const taken = fix.actionsTaken.filter((a) => a.step === step);
  return taken.length > 0 && taken.every((a) => a.skipped === true) ? 'search only' : text;
}

/** Badge tone per fix status: terminal-good green, terminal-bad red, rest neutral. */
export function fixStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'completed':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'search_triggered':
      return 'info';
    default:
      return 'muted';
  }
}

// ---------------------------------------------------------------------------
// ADR-028 / DESIGN-005 D-20/D-21 — Action Progress Phase display vocabulary.
// A framework-free MIRROR of @hnet/domain's ActionPhase (same rule as
// fixReasonsForKind above: lib/media.ts never imports @hnet/domain).
// ---------------------------------------------------------------------------

/** The derived phases (DDD-001 T-90). */
export type ActionPhaseName =
  | 'checking'
  | 'searching'
  | 'queued'
  | 'grabbed'
  | 'downloading'
  | 'importing'
  | 'completed'
  | 'nothing_found'
  | 'stalled'
  | 'failed';

const TERMINAL_ACTION_PHASES: ReadonlySet<ActionPhaseName> = new Set([
  'completed',
  'nothing_found',
  'stalled',
  'failed',
]);

/** Terminal ⇒ the poll stops and the action button re-arms (D-20 poll contract). */
export function isTerminalActionPhase(phase: string): boolean {
  return TERMINAL_ACTION_PHASES.has(phase as ActionPhaseName);
}

/** Short chip labels (the compact in-row form; the dialogs use actionPhaseCopy). */
export const ACTION_PHASE_LABELS: Record<string, string> = {
  checking: 'Checking outcome…',
  searching: 'Searching…',
  queued: 'Queued',
  grabbed: 'Grabbed',
  downloading: 'Downloading',
  importing: 'Importing…',
  completed: 'Done',
  nothing_found: 'Nothing found',
  stalled: 'Stuck',
  failed: 'Failed',
};

/** The @hnet/ui PhaseTone union (mirrored — same framework-free rule). */
export type ActionPhaseTone =
  | 'neutral'
  | 'info'
  | 'progress'
  | 'success'
  | 'muted'
  | 'warning'
  | 'danger';

/**
 * Chip/meter tone per phase: searching/queued read as calm activity (info/neutral),
 * downloading/importing as motion (--color-progress), completed as success,
 * nothing_found as a quiet terminal, stalled/failed as warning/danger.
 */
export function actionPhaseTone(phase: string): ActionPhaseTone {
  switch (phase) {
    case 'searching':
      return 'info';
    case 'queued':
      return 'neutral';
    case 'grabbed':
    case 'downloading':
    case 'importing':
      return 'progress';
    case 'completed':
      return 'success';
    case 'nothing_found':
      return 'muted';
    case 'stalled':
      return 'warning';
    case 'failed':
      return 'danger';
    default:
      return 'neutral';
  }
}

/** The proper names for the queue owner (dialog copy: "Queued in Radarr…"). */
export const ARR_MANAGER_NAMES: Record<ArrKindName, string> = {
  sonarr: 'Sonarr',
  radarr: 'Radarr',
  lidarr: 'Lidarr',
};

/** "~4 min", "~1 h 20 m", "under a minute" — the humanized ETA for the meter. */
export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 90) return 'under a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `~${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `~${h} h ${m} m` : `~${h} h`;
}

/**
 * The plain-language dialog copy per phase (owner spec, PLAN-015): a wire-ack the
 * request landed, live download progress with an ETA, and an honest terminal for
 * the empty/stuck/failed cases — never a silent state.
 */
export function actionPhaseCopy(input: {
  phase: string;
  kind: ArrKindName;
  progressPct?: number;
  etaSeconds?: number;
  message?: string;
  /** A repair of this is still open, so nothing can be tried again from the app. */
  held?: boolean;
  /** The file it had is known to be there still, as this text is shown. */
  fileKept?: boolean;
}): string {
  const manager = ARR_MANAGER_NAMES[input.kind] ?? 'the manager';
  switch (input.phase) {
    case 'searching':
      return 'Searching for a release…';
    case 'queued':
      return `Queued in ${manager}, waiting for the download to start…`;
    case 'grabbed':
      return 'Release grabbed, handing it to the download client…';
    case 'downloading': {
      const pct = input.progressPct !== undefined ? `, ${Math.round(input.progressPct)}%` : '';
      const eta =
        input.etaSeconds !== undefined && formatEta(input.etaSeconds) !== ''
          ? ` (${formatEta(input.etaSeconds)} left)`
          : '';
      return `Downloading${pct}${eta}`;
    }
    case 'importing':
      return 'Downloaded, adding the new copy…';
    case 'completed':
      return 'Done. The new copy is in.';
    case 'nothing_found':
      return input.held
        ? `${input.fileKept ? 'No other copy was found. The current file is still there.' : 'No new copy was found.'} Staff can take it from here.`
        : 'No release found yet. You can try again later.';
    case 'stalled':
      return input.message
        ? `This seems stuck: ${input.message}`
        : 'This seems stuck: no progress for a while.';
    case 'failed':
      return input.message ? `The download failed: ${input.message}` : 'The download failed.';
    default:
      return 'Checking status…';
  }
}

/** OP1559 — the ticket for a request that ended without a new copy and still holds its episode. */
export function heldTicketText(input: { targetLabel: string; status: string | null }): { subject: string; note: string } {
  return {
    subject: `Repair still open: ${input.targetLabel}`,
    note: [
      `A repair of ${input.targetLabel} has not brought a new copy, and it is still open, so nothing else can be tried from the app.`,
      ...(input.status ? ['', `Status: ${input.status}`] : []),
    ].join('\n'),
  };
}

/** Ledger event type labels for the item timeline (D-07 normalized set). */
export const EVENT_TYPE_LABELS: Record<string, string> = {
  grabbed: 'Grabbed',
  imported: 'Imported',
  deleted: 'Deleted',
  download_failed: 'Download failed',
  requested: 'Requested',
  search_requested: 'Search requested',
  fix_requested: 'Fix requested',
  fix_actioned: 'Started fixing',
  fix_completed: 'Fixed',
  fix_failed: "Fix didn't work",
  restored: 'Restored',
  // ADR-109 C-04 / DESIGN-055 D-02 (PLAN-077 P2): the Repair Request lifecycle (an import from Force Search).
  repair_requested: 'Repair requested',
  repair_completed: 'Repaired',
  repair_failed: "Repair didn't work",
  // DESIGN-055 D-06 (PLAN-077 P5): someone opened the Release Pick's list for one missing episode or movie.
  release_list_requested: 'Releases listed',
};

/** Human-readable size; ledger sizes come as bytes. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export interface OnDiskSummary {
  label: string;
  tone: BadgeTone;
}

/**
 * One glanceable on-disk state per card: complete / partially on disk / missing —
 * with the wanted flag (T-27: monitored + nothing on disk) taking precedence for
 * the missing case.
 */
export function onDiskSummary(input: {
  onDiskFileCount: number;
  expectedFileCount: number;
  monitored: boolean;
}): OnDiskSummary {
  const { onDiskFileCount: onDisk, expectedFileCount: expected, monitored } = input;
  if (onDisk <= 0) {
    return monitored ? { label: 'Wanted', tone: 'warn' } : { label: 'Not on disk', tone: 'muted' };
  }
  if (expected > 0 && onDisk < expected) {
    return { label: `${onDisk}/${expected} on disk`, tone: 'info' };
  }
  return { label: expected > 1 ? `${onDisk}/${expected} on disk` : 'On disk', tone: 'ok' };
}

// ADR-018 / DESIGN-008 — metadata display helpers (D-01: the media noun is a display map,
// not a new enum; ARR_KIND_LABELS above already maps radarr/sonarr/lidarr → Movie/TV/Music).

/** The RESOLUTIONS enum in quality order — the ResolutionName union + the facet display order
 *  (filterFacets returns resolutions in this order server-side, so the client renders verbatim). */
export const RESOLUTION_ORDER = ['2160p', '1080p', '720p', '576p', '480p', 'sd', 'unknown'] as const;
export type ResolutionName = (typeof RESOLUTION_ORDER)[number];

/** Resolution tier display labels (RESOLUTIONS enum → user-facing). */
export const RESOLUTION_LABELS: Record<string, string> = {
  '2160p': '4K',
  '1080p': '1080p',
  '720p': '720p',
  '576p': '576p',
  '480p': '480p',
  sd: 'SD',
  unknown: 'Unknown',
};

/**
 * A rating/score is meaningful only when present AND positive. Upstream sources report an
 * absent rating as 0 (a genuine "unrated" — pervasive on Music and unrated movies), so a 0 (or
 * null) collapses to null: no ★/TMDb/RT badge or pill renders (DESIGN-008 live-validation fix,
 * 2026-07-06). Used for the 0-10 ratings AND the 0-100 RT percentages alike.
 */
export function ratingOrNull(value: number | null | undefined): number | null {
  return value !== null && value !== undefined && value > 0 ? value : null;
}

/** A 0-10 rating to one decimal (e.g. 8 → "8.0", 7.35 → "7.4"); null/0 (unrated) → null. */
export function formatRating(value: number | null): string | null {
  return ratingOrNull(value) === null ? null : (value as number).toFixed(1);
}

/** Minutes → "1h 46m" / "44m"; null/0 → null. */
export function formatRuntime(minutes: number | null): string | null {
  if (minutes === null || minutes <= 0) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h${m > 0 ? ` ${m}m` : ''}` : `${m}m`;
}

/** DESIGN-017 (T-111) — "4 seasons · 128 episodes": either half omitted when absent, null when both. */
export function formatSeasonEpisodeCounts(
  seasonCount: number | null,
  episodeCount: number | null,
): string | null {
  const parts: string[] = [];
  if (seasonCount !== null) parts.push(`${seasonCount} ${seasonCount === 1 ? 'season' : 'seasons'}`);
  if (episodeCount !== null) {
    parts.push(`${episodeCount} ${episodeCount === 1 ? 'episode' : 'episodes'}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** Day-precision local date for dense table cells (ISO in, "Jul 6, 2026" out); bad ISO → as-is. */
export function formatDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Compact local timestamp for timelines/tables (ISO in, locale out, minute precision). */
export function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
