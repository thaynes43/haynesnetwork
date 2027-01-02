// ADR-083 / DESIGN-046 (PLAN-065 — *arr queue janitor). The classifier (pure, versioned patterns — D-03),
// the single-writer evaluator (census rows ALWAYS; enforce actions only where the class×instance cell is
// switched to `enforce`, behind the safety rails — D-04), the DB-backed audited config (D-05), the confined
// *arr client bundle (built INSIDE this package so @hnet/arr/write stays domain-only — the arr-write import
// guard), the /admin status read + promotion-ladder derivation (D-08), and the nightly digest section (D-07).
// D-13 gives Lidarr's `manual_match` an enforce cell, with a loop guard and a loop signal in the log and digest.
// D-23 extends the loop guard to every janitor search; ADR-098 (D-24) makes the janitor the one retrier of a failed
// Sonarr or Radarr download, once per failure, within the same budget.
// D-27 (ADR-109 C-05, DESIGN-055 D-07, PLAN-077 P2) runs the Import Check on a Sonarr or Radarr download blocked only by
// an identity rejection: `importable` (one census-default enforce cell per *arr, acting through the *arr's ManualImport)
// or the report-only `title_mismatch`.
// ADR-095 (D-15..D-20) extends it to the download suite: LazyLibrarian and Kapowarr through the source adapter seam
// (./queue-cleanup-sources), the same rails and rows, a config that stays valid without them, and a ladder per family.
//
// The *arrs are the source of truth (hard rule 4, amended by ADR-083 C-04): the janitor only removes FAILED
// TRANSFER STATE (a stuck queue item + a blocklist entry), never library files. Its whole trail is the
// append-only arr_queue_cleanup_actions table (D-06) — no permission_audit / ledger_events coupling (the
// mam_gate_state / smart_drive_state derived-operational-state class). Ships ALL-CENSUS (T-238, observe-only);
// enforcement arrives through the Promotion Ladder (T-240) as audited config flips, not releases.
import {
  ARR_KINDS,
  QUEUE_CLEANUP_INSTANCES,
  QUEUE_CLEANUP_MODES,
  QUEUE_CLEANUP_SOURCE_INSTANCES,
  appSettings,
  arrQueueCleanupActions,
  permissionAudit,
  type ArrKind,
  type ArrQueueCleanupActionInsert,
  type DbClient,
  type QueueCleanupAction,
  type QueueCleanupActionClass,
  type QueueCleanupInstance,
  type QueueCleanupMode,
  type QueueCleanupOutcome,
  type QueueCleanupSourceInstance,
} from '@hnet/db';
import { LidarrClient, RadarrClient, SonarrClient } from '@hnet/arr/read';
import { LidarrWriteClient, RadarrWriteClient, SonarrWriteClient } from '@hnet/arr/write';
import {
  ARR_CLUSTER_URL_DEFAULTS,
  ArrConfigError,
  ArrHttpError,
  type LidarrQueueRecord,
  type RadarrQueueRecord,
  type SonarrQueueRecord,
  redactSecrets,
} from '@hnet/arr';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import { setAppSetting } from './app-settings';
import { resolveDb } from './db-client';
import { deferredWrongContentFailures, WRONG_CONTENT_RETRY_HOLD } from './wrong-content-retry';
import { selectedWrongContentQueueHolds } from './wrong-content-parts';
import {
  FIX_RUN_HOLD_REASON,
  FIX_RUN_DONE_REASON,
  FIX_RUN_KEPT_REASON,
  endedOnSince,
  FIX_RUN_WAIT_REASON,
  isFixRunFailure,
  isHeldByFixRun,
  readFixRunDownloads,
  readFixRunHolds,
  showsHeldByFixRuns,
  type FixRunDownload,
  type FixRunHold,
  type HeldShow,
} from './episode-fix-holds';
import { leaveOutStagingShow } from './fix-staging-show';
import { planShowBesideFixRuns } from './rollup-search';
import { QueueCleanupConfigInvalidError } from './errors';
import {
  JANITOR_BLOCK_KINDS,
  deriveJanitorBlockTerm,
  janitorBlockDigest,
  reconcileJanitorReleaseBlock,
  reconcileJanitorReleaseBlockIfDue,
  type JanitorBlockTerm,
  type JanitorReleaseProfileClient,
} from './janitor-release-block';
import {
  QueueCleanupItemGoneError,
  queueCleanupSourceAdaptersFromEnv,
  type QueueCleanupSourceAdapter,
  type QueueCleanupSourceItem,
} from './queue-cleanup-sources';
import {
  checkRadarrImport,
  checkSonarrImport,
  hasIdentityRejection,
  importCheckReasonText,
  queueTexts,
  type RadarrImportCheck,
  type SonarrImportCheck,
} from './import-check';

// ---------------------------------------------------------------------------
// Classifier (D-03) — pure, exhaustively tested; patterns in versioned code.
// ---------------------------------------------------------------------------

/** The minimal queue-record shape the classifier reads (SonarrQueueRecord/… all satisfy it structurally). */
export interface ClassifiableQueueItem {
  /** The queue record's own title — the download's release name. The *arr titles a release-level statusMessage
   *  with it, which tells that entry apart from per-file ones (D-10). Optional: absent ⇒ a file-name check. */
  title?: string | null;
  status?: string | null;
  trackedDownloadStatus?: string | null;
  trackedDownloadState?: string | null;
  errorMessage?: string | null;
  statusMessages?: Array<{ title?: string | null; messages?: (string | null)[] | null }> | null;
}

/**
 * The classifier's verdict classes: the Action Classes the ledger stores, plus `waiting` (D-25), which is not one.
 * A `waiting` item is never acted on, never reported as `unknown` and never gets a ledger row.
 */
export type QueueCleanupVerdictClass = QueueCleanupActionClass | 'waiting';

export interface QueueCleanupClassification {
  class: QueueCleanupVerdictClass;
  /** The MESSAGE that drove the class (≤500 chars), or the most informative message for the unknown fallback.
   *  Never a statusMessage title that only names the release or a file (D-10). */
  reason: string | null;
  confidence: 'high' | 'low';
}

/** The *arr's own already-satisfied rejections (D-03 have_better) — the *arr already compared against the
 *  library; the janitor trusts its verdict rather than re-deriving (the *arrs are the source of truth). */
const HAVE_BETTER_PATTERNS = [
  /not an upgrade for existing/i,
  /not a custom format upgrade/i,
  /cutoff has already been met/i,
  /cutoff.*already.*met/i,
];

/**
 * Identity-mismatch signals (D-10): the *arr is not sure this grab IS the item it was grabbed for, so an
 * "already have it" verdict in the same item may be about the wrong target. A have_better match that also
 * carries one of these goes to `unknown` (report only). Upstream strings at the running tags (Sonarr
 * v4.0.20.3014 / Radarr v6.4.4.10685 / Lidarr v3.1.6.5078): MatchesGrabSpecification "Episode(s) … was/were
 * not found in the grabbed release: …"; CompletedDownloadService "Found matching series|movie via grab
 * history, but release was matched to series|movie by ID. …"; MatchesFolderSpecification "Episode(s) … was/
 * were unexpected considering the … folder name"; and, defensively, CompletedDownloadService's "Series title
 * mismatch" / "Movie title mismatch" / "Artist name mismatch".
 */
const IDENTITY_MISMATCH_PATTERNS = [
  /not found in the grabbed release/i,
  /matched to (?:series|movie|artist|album) by id/i,
  /unexpected considering the\b.*\bfolder name/i,
  /\b(?:series|movie) title mismatch\b/i,
  /\bartist name mismatch\b/i,
];

/**
 * Release-defect signals (D-03 bad_release), matched against RELEASE-LEVEL messages only (D-10): never a
 * release or file name, and never a per-file rejection among real files (a `-sample.mkv` or an unparseable
 * featurette beside the episodes condemns that file, not the release). "Sample" is the upstream
 * NotSampleSpecification rejection verbatim; "Unable to determine if file is a sample" (SampleIndeterminate) is
 * not a verdict and does not match. The upstream "Found archive file, might need to be extracted" is NOT a release
 * defect (D-26): see ARCHIVE_LEFT_UNPACKED_PATTERN.
 */
const BAD_RELEASE_PATTERNS = [
  /unable to parse/i,
  /password/i,
  /executable/i,
  /^sample\.?$/i,
];

/**
 * D-26 (issue #887, DESIGN-055 D-14): the *arr's import rejection "Found archive file, might need to be extracted" is
 * report only. It says the download client left an archive unextracted (SABnzbd adds the `.7z` extension to an
 * obfuscated post only after its unpack step, haynes-ops#3834), not that the release is bad: blocklisting it removed 82
 * working Sonarr releases. Matched verbatim, never a bare "archive" (release names and paths carry that word, D-10
 * rule 4). It classifies `unknown` with its own reason, after `bad_release`, so a failed download or a real
 * release-level defect beside it keeps its class, and before `retry_import` and `manual_match`, so neither acts on it.
 */
const ARCHIVE_LEFT_UNPACKED_PATTERN = /found archive file/i;

/** The reason prefix an archive-left-unpacked item carries (D-26); the upstream message follows it. */
export const ARCHIVE_LEFT_UNPACKED_REASON = 'Archive left unpacked';

/** The header the *arrs put first in a multi-file statusMessage set ("One or more episodes|movies|tracks
 *  expected in this release were not imported or missing…"); every titled entry after it names a FILE. */
const MULTI_FILE_HEADER = /^one or more \w+ expected in this release were not imported or missing/i;

/** A statusMessage title that is a file name (per-file entries are titled with the file's name). */
const MEDIA_FILE_NAME =
  /\.(?:mkv|mp4|m4v|avi|wmv|mov|mpe?g|ts|m2ts|webm|iso|img|vob|flac|mp3|m4a|m4b|aac|ogg|opus|wav|wv|ape|alac)$/i;

/** The empty/transient set the stuck-import class ProcessMonitoredDownloads exists for (D-03 retry_import). */
const RETRY_TRANSIENT_PATTERNS = [/waiting to import/i];

/**
 * Lidarr's match rejections (D-12, Q-01): the downloaded files could not be matched to an album with confidence.
 * D-12 left the choice to a person; D-13 (owner ruling 2026-09-29) lets the janitor remove, blocklist and search the
 * album again where Lidarr's cell is enforced, behind a loop guard. Upstream strings at the
 * running tag (Lidarr v3.1.6.5078): CloseAlbumMatchSpecification "Album match is not close enough: …", "Worst
 * track match: …", "No tracks matched"; CloseTrackMatchSpecification "Track match is not close enough: …";
 * NoMissingOrUnmatchedTracksSpecification "Has missing tracks" / "Has unmatched tracks"; ImportDecisionMaker
 * "Couldn't find similar album for …"; TrackedDownloadService "Unable to import automatically, found multiple
 * artists: …". Ordered by how much each says, so the stored reason is the most informative one (a release's
 * files usually carry an album-match message AND "Has missing tracks").
 */
const MANUAL_MATCH_PATTERNS = [
  /\balbum match is not close enough\b/i,
  /\bworst track match:/i,
  /\btrack match is not close enough\b/i,
  /\bcouldn['\u2019]t find similar album\b/i,
  /\bunable to import automatically, found multiple artists\b/i,
  /^no tracks matched\.?$/i,
  /^has missing tracks\.?$/i,
  /^has unmatched tracks\.?$/i,
];

const truncate = (s: string): string => (s.length > 500 ? s.slice(0, 500) : s);

const nonEmpty = (s: unknown): string | null => (typeof s === 'string' && s.trim() !== '' ? s.trim() : null);

interface QueueItemMessages {
  /** Reason-bearing texts, most informative first: `errorMessage`, every statusMessage `messages[]` entry,
   *  then titles that ARE the message (an entry with no messages, e.g. Lidarr's single-result shape), the
   *  generic multi-file header last. A title with messages under it only NAMES the release or a file and is
   *  left out (the release name is already the row's `title` column). */
  messages: string[];
  /** The subset that speaks for the WHOLE release: `errorMessage`, the messages of a release-level entry, and
   *  title-borne messages outside a multi-file set. Never a per-file entry's rejections. */
  releaseLevel: string[];
}

/**
 * Split a queue record's texts into reasons vs. names (D-10). The upstream shapes (Sonarr/Radarr/Lidarr
 * `TrackedDownload.Warn` + `CompletedDownloadService`): a single-result or plain warning is ONE entry titled
 * with the download's own title, its messages the reasons; a multi-file result is the header entry (no
 * messages) followed by one entry per unimported file, titled with the FILE name, its messages that file's
 * rejections. So a title with messages under it is a name, never a reason.
 */
function collectMessages(item: ClassifiableQueueItem): QueueItemMessages {
  const itemTitle = nonEmpty(item.title);
  const entries = (item.statusMessages ?? []).filter((sm) => sm != null);
  const multiFile = entries.some((sm) => MULTI_FILE_HEADER.test(nonEmpty(sm.title) ?? ''));
  // A per-file entry: anything in a multi-file set, or a title that is a file name other than the download's.
  const isPerFile = (title: string | null): boolean =>
    multiFile || (title !== null && title !== itemTitle && MEDIA_FILE_NAME.test(title));

  const primary: string[] = [];
  const titleBorne: string[] = [];
  const headers: string[] = [];
  const releaseLevel: string[] = [];

  const error = nonEmpty(item.errorMessage);
  if (error) {
    primary.push(error);
    releaseLevel.push(error);
  }
  for (const sm of entries) {
    const title = nonEmpty(sm.title);
    const messages = (sm.messages ?? []).map(nonEmpty).filter((m): m is string => m !== null);
    if (messages.length === 0) {
      if (title === null) continue;
      if (MULTI_FILE_HEADER.test(title)) {
        headers.push(title);
      } else {
        titleBorne.push(title);
        if (!multiFile) releaseLevel.push(title);
      }
      continue;
    }
    primary.push(...messages);
    if (!isPerFile(title)) releaseLevel.push(...messages);
  }
  return { messages: [...primary, ...titleBorne, ...headers], releaseLevel };
}

/**
 * Classify one queue item into exactly one Action Class (D-03, FIRST-MATCH order: have_better → bad_release →
 * archive left unpacked (D-26, `unknown`) → retry_import → manual_match → waiting (D-25, not a ledger class) → unknown). Pure. Patterns read MESSAGES, never a statusMessage title that names
 * the release or a file; release-defect patterns read only the release-level ones; a have_better match that
 * also carries an identity mismatch goes to `unknown` (all D-10). Lidarr's match rejections ("Album match is not
 * close enough…", "Has missing tracks", "Couldn't find similar album…") are `manual_match` (D-12, Q-01), which
 * acts only where Lidarr's manual_match cell is enforced (D-13). A have_better match that also carries one goes to
 * `manual_match` too,
 * because its "already have it" may be about a different album. Lidarr's `importFailed` is deliberately NOT a
 * stuck import here: Lidarr sets it when any file of the release was rejected and never retries it, and its
 * "Not an upgrade for existing track file(s)" has been seen about another album's files (D-12).
 */
export function classifyQueueItem(item: ClassifiableQueueItem): QueueCleanupClassification {
  const { messages, releaseLevel } = collectMessages(item);
  const state = (item.trackedDownloadState ?? '').toLowerCase();
  const status = (item.status ?? '').toLowerCase();
  const trackedStatus = (item.trackedDownloadStatus ?? '').toLowerCase();
  const isImportStuck = state === 'importblocked' || state === 'importpending';
  const bestMessage = messages[0] ?? null;
  const matchIn = (patterns: RegExp[], texts: string[] = messages): string | null =>
    texts.find((m) => patterns.some((p) => p.test(m))) ?? null;

  // Lidarr's match rejections, the most informative first (D-12). Report only.
  let manualMatch: string | null = null;
  for (const p of MANUAL_MATCH_PATTERNS) {
    manualMatch = messages.find((m) => p.test(m)) ?? null;
    if (manualMatch) break;
  }

  // 1. have_better — import blocked/pending + an already-satisfied rejection, UNLESS the *arr also doubts the
  //    grab's identity (D-10) or could not match it to the album (D-12): then its "have better" may be about the
  //    wrong target, so report only.
  if (isImportStuck) {
    const hb = matchIn(HAVE_BETTER_PATTERNS);
    if (hb) {
      const mismatch = matchIn(IDENTITY_MISMATCH_PATTERNS);
      if (mismatch) return { class: 'unknown', reason: truncate(mismatch), confidence: 'low' };
      if (manualMatch) return { class: 'manual_match', reason: truncate(manualMatch), confidence: 'high' };
      return { class: 'have_better', reason: truncate(hb), confidence: 'high' };
    }
  }

  // 2. bad_release — errored transfer, a failed download, or a release-level release-defect message.
  const badMsg = matchIn(BAD_RELEASE_PATTERNS, releaseLevel);
  if (trackedStatus === 'error' || status === 'failed' || state === 'failed' || badMsg) {
    const r = badMsg ?? bestMessage;
    return { class: 'bad_release', reason: r ? truncate(r) : null, confidence: 'high' };
  }

  // 2b. D-26 — an archive the download client left unextracted. Not a release defect: report only (`unknown`), with
  //     its own reason, so it is never removed, blocklisted, retried or searched again by the janitor.
  const archiveMsg = matchIn([ARCHIVE_LEFT_UNPACKED_PATTERN]);
  if (archiveMsg) {
    return {
      class: 'unknown',
      reason: truncate(`${ARCHIVE_LEFT_UNPACKED_REASON}: ${archiveMsg}`),
      confidence: 'low',
    };
  }

  // 3. retry_import — a stuck import with an empty/transient message set.
  if (isImportStuck) {
    const transient = matchIn(RETRY_TRANSIENT_PATTERNS);
    if (transient || messages.length === 0) {
      return { class: 'retry_import', reason: transient ? truncate(transient) : null, confidence: 'high' };
    }
  }

  // 4. manual_match — Lidarr could not match the files to an album with confidence (D-12). Acted on only where
  //    Lidarr's manual_match cell is enforced (D-13).
  if (manualMatch) return { class: 'manual_match', reason: truncate(manualMatch), confidence: 'high' };

  // 5. waiting (D-25) — a release the *arr is holding back on purpose: its delay profile has not run out, so
  //    it sits in the queue as `status: delay` with nothing downloaded and nothing wrong. Benign, so it is
  //    neither acted on nor counted as unknown. Checked LAST, so it can never mask an actionable class.
  if (status === 'delay') return { class: 'waiting', reason: null, confidence: 'high' };

  // 6. unknown — everything else. Reported, never acted on.
  return { class: 'unknown', reason: bestMessage ? truncate(bestMessage) : null, confidence: 'low' };
}

// ---------------------------------------------------------------------------
// Config (D-05) — the audited app_settings key `arr_queue_cleanup_config`.
// ---------------------------------------------------------------------------

/** The classes every instance has an enforce cell for (D-05). */
export const QUEUE_CLEANUP_SHARED_CLASSES = ['have_better', 'retry_import', 'bad_release'] as const;
export type QueueCleanupSharedClass = (typeof QUEUE_CLEANUP_SHARED_CLASSES)[number];

/** The classes that have an enforce cell on SOME instance. `unknown` never does (ADR-083 normative), nor do
 *  `fail_loop` (D-18) and `title_mismatch` (D-27), both report only. `manual_match` was report only (D-12) and since
 *  D-13 has one cell, on Lidarr only; `leftover` has one, on LazyLibrarian only (D-18); `importable` one on Sonarr and
 *  one on Radarr (D-27). */
export const QUEUE_CLEANUP_ENFORCEABLE_CLASSES = [
  ...QUEUE_CLEANUP_SHARED_CLASSES,
  'manual_match',
  'leftover',
  'importable',
] as const;
export type QueueCleanupEnforceableClass = (typeof QUEUE_CLEANUP_ENFORCEABLE_CLASSES)[number];

/** D-27 — the *arrs whose blocked downloads get the Import Check, each with an `importable` cell (census by default). */
export const QUEUE_CLEANUP_IMPORT_INSTANCES = ['sonarr', 'radarr'] as const;
export type QueueCleanupImportInstance = (typeof QUEUE_CLEANUP_IMPORT_INSTANCES)[number];

/** D-27 — Sonarr's and Radarr's cells: the shared three plus `importable`. */
export const QUEUE_CLEANUP_IMPORT_ARR_CLASSES = [...QUEUE_CLEANUP_SHARED_CLASSES, 'importable'] as const;

/** LazyLibrarian's cells (D-18): retry (forceProcess), bad_release (the SABnzbd job delete), leftover (the folder). */
export const QUEUE_CLEANUP_LAZYLIBRARIAN_CLASSES = ['retry_import', 'bad_release', 'leftover'] as const;
/** Kapowarr's one cell (D-19): bad_release (the queue removal with blocklist, then the volume search). */
export const QUEUE_CLEANUP_KAPOWARR_CLASSES = ['bad_release'] as const;

/**
 * The cells each instance has (D-05, D-13, D-16, D-27): the shared three on every *arr, plus `importable` on Sonarr and
 * Radarr and `manual_match` on Lidarr; LazyLibrarian's three and Kapowarr's one (D-18, D-19). A class an instance has no
 * cell for is refused in its stored modes (a `modes.sonarr.manual_match` is an unknown class) and always reads census.
 */
export const QUEUE_CLEANUP_INSTANCE_CLASSES: {
  readonly [K in QueueCleanupInstance]: readonly QueueCleanupEnforceableClass[];
} = {
  sonarr: QUEUE_CLEANUP_IMPORT_ARR_CLASSES,
  radarr: QUEUE_CLEANUP_IMPORT_ARR_CLASSES,
  lidarr: [...QUEUE_CLEANUP_SHARED_CLASSES, 'manual_match'],
  lazylibrarian: QUEUE_CLEANUP_LAZYLIBRARIAN_CLASSES,
  kapowarr: QUEUE_CLEANUP_KAPOWARR_CLASSES,
};

const SOURCE_INSTANCE_SET: ReadonlySet<string> = new Set(QUEUE_CLEANUP_SOURCE_INSTANCES);

/** True for a suite source (D-16), false for a *arr. */
export function isQueueCleanupSourceInstance(instance: string): instance is QueueCleanupSourceInstance {
  return SOURCE_INSTANCE_SET.has(instance);
}

/**
 * D-13 / D-16 / D-27 — a cell a stored config may lack: added after its instance was first stored, so an absent value
 * reads as census and never invalidates the rest. Lidarr's `manual_match` (D-13), Sonarr's and Radarr's `importable`
 * (D-27) and every suite-source cell (D-16); a missing suite instance reads as census on all its cells. The nine shared
 * *arr cells stay required.
 */
function isOptionalCell(instance: QueueCleanupInstance, klass: QueueCleanupEnforceableClass): boolean {
  return (
    (instance === 'lidarr' && klass === 'manual_match') ||
    klass === 'importable' ||
    isQueueCleanupSourceInstance(instance)
  );
}

const ENFORCEABLE_CLASS_SET: ReadonlySet<string> = new Set(QUEUE_CLEANUP_ENFORCEABLE_CLASSES);

/** True for a class that has an enforce cell on some instance; false for the report-only class `unknown`. Which
 *  instance has the cell is `QUEUE_CLEANUP_INSTANCE_CLASSES`. */
export function isEnforceableQueueCleanupClass(
  actionClass: QueueCleanupActionClass,
): actionClass is QueueCleanupEnforceableClass {
  return ENFORCEABLE_CLASS_SET.has(actionClass);
}

/** The 3 shared mode cells for one instance (class → 'census'|'enforce'). */
export type QueueCleanupModeCells = Record<QueueCleanupSharedClass, QueueCleanupMode>;

/** Lidarr's cells: the shared three plus `manual_match` (D-13). */
export type LidarrQueueCleanupModeCells = QueueCleanupModeCells & { manual_match: QueueCleanupMode };

/** Sonarr's and Radarr's cells: the shared three plus `importable` (D-27). */
export type ImportArrQueueCleanupModeCells = QueueCleanupModeCells & { importable: QueueCleanupMode };

/** LazyLibrarian's cells (D-18). */
export type LazyLibrarianQueueCleanupModeCells = Record<
  (typeof QUEUE_CLEANUP_LAZYLIBRARIAN_CLASSES)[number],
  QueueCleanupMode
>;

/** Kapowarr's cells (D-19). */
export type KapowarrQueueCleanupModeCells = Record<(typeof QUEUE_CLEANUP_KAPOWARR_CLASSES)[number], QueueCleanupMode>;

export interface ArrQueueCleanupConfig {
  /** T-240 cells: per instance × the classes that instance has a cell for (QUEUE_CLEANUP_INSTANCE_CLASSES). The
   *  resolved config always carries all five instances; a STORED config may lack the suite sources (D-16). */
  modes: {
    sonarr: ImportArrQueueCleanupModeCells;
    radarr: ImportArrQueueCleanupModeCells;
    lidarr: LidarrQueueCleanupModeCells;
    lazylibrarian: LazyLibrarianQueueCleanupModeCells;
    kapowarr: KapowarrQueueCleanupModeCells;
  };
  /** Per-instance per-run mutation cap (1..100), each suite source included. */
  maxActionsPerRun: number;
  /** Minimum item age before any action (0..168 hours) — the organic-import window. */
  minItemAgeHours: number;
  /** Consecutive retry_import runs before an item escalates to bad_release handling (1..48). */
  retryEscalateRuns: number;
}

function allCensusCells(): QueueCleanupModeCells {
  return { have_better: 'census', retry_import: 'census', bad_release: 'census' };
}

/** The code default — ALL-CENSUS (observe-only), caps 10 / 2h / 6-run (DESIGN-046 D-05). Lidarr's `manual_match`
 *  cell is census too (D-13), and so are Sonarr's and Radarr's `importable` (D-27) and every suite-source cell (D-16),
 *  so a deploy that adds a cell is inert until the cell is flipped. */
export const ARR_QUEUE_CLEANUP_CONFIG_DEFAULT: ArrQueueCleanupConfig = {
  modes: {
    sonarr: { ...allCensusCells(), importable: 'census' },
    radarr: { ...allCensusCells(), importable: 'census' },
    lidarr: { ...allCensusCells(), manual_match: 'census' },
    lazylibrarian: { retry_import: 'census', bad_release: 'census', leftover: 'census' },
    kapowarr: { bad_release: 'census' },
  },
  maxActionsPerRun: 10,
  minItemAgeHours: 2,
  retryEscalateRuns: 6,
};

/**
 * The mode of one class×instance cell. `census` for a class the instance has no cell for (`unknown`, `fail_loop` and
 * `title_mismatch` anywhere, `manual_match` off Lidarr, `leftover` off LazyLibrarian, `importable` off Sonarr and
 * Radarr) and for a cell or instance a config lacks: a config stored before D-13 has no `manual_match` cell, one stored
 * before D-16 no suite source and one stored before D-27 no `importable` cell, and they read as census (fail safe, never
 * enforce by omission).
 */
export function queueCleanupCellMode(
  config: ArrQueueCleanupConfig,
  instance: QueueCleanupInstance,
  actionClass: QueueCleanupActionClass,
): QueueCleanupMode {
  if (!isEnforceableQueueCleanupClass(actionClass)) return 'census';
  if (!QUEUE_CLEANUP_INSTANCE_CLASSES[instance].includes(actionClass)) return 'census';
  const modes = config.modes as Partial<Record<QueueCleanupInstance, unknown>> | undefined;
  const cells = modes?.[instance] as Partial<Record<QueueCleanupEnforceableClass, unknown>> | undefined;
  return cells?.[actionClass] === 'enforce' ? 'enforce' : 'census';
}

/**
 * ADR-083 C-04 analog — validate a janitor config. Returns a human-readable message for the FIRST violated
 * invariant, or null when valid. Enforced at BOTH the API zod edge and the domain writer (defense in depth):
 * unknown instance/class keys, a non-'census'/'enforce' mode, or a knob out of range (caps 1..100, age 0..168,
 * escalate 1..48) can never be stored.
 */
export function queueCleanupConfigError(cfg: unknown): string | null {
  if (typeof cfg !== 'object' || cfg === null) return 'Config must be an object.';
  const c = cfg as Record<string, unknown>;
  const modes = c.modes;
  if (typeof modes !== 'object' || modes === null) return 'modes must be an object.';
  const m = modes as Record<string, unknown>;
  const allowedInstances = new Set<string>(QUEUE_CLEANUP_INSTANCES);
  for (const key of Object.keys(m)) {
    if (!allowedInstances.has(key)) return `Unknown instance '${key}' in modes.`;
  }
  const allowedModes = new Set<string>(QUEUE_CLEANUP_MODES);
  for (const instance of QUEUE_CLEANUP_INSTANCES) {
    const cell = m[instance];
    // D-16: a config stored before the suite sources existed lacks them; an absent source reads as census on every
    // cell and never invalidates the rest. The three *arrs stay required.
    if (cell === undefined && isQueueCleanupSourceInstance(instance)) continue;
    if (typeof cell !== 'object' || cell === null) return `modes.${instance} must be an object.`;
    const cc = cell as Record<string, unknown>;
    const allowedClasses = new Set<string>(QUEUE_CLEANUP_INSTANCE_CLASSES[instance]);
    for (const key of Object.keys(cc)) {
      if (!allowedClasses.has(key)) return `Unknown class '${key}' in modes.${instance}.`;
    }
    for (const klass of QUEUE_CLEANUP_INSTANCE_CLASSES[instance]) {
      // D-13 / D-16: a cell added after its instance was first stored may be absent; absent reads as census.
      if (cc[klass] === undefined && isOptionalCell(instance, klass)) continue;
      if (!allowedModes.has(cc[klass] as string)) {
        return `modes.${instance}.${klass} must be 'census' or 'enforce'.`;
      }
    }
  }
  const cap = c.maxActionsPerRun;
  if (!Number.isInteger(cap) || (cap as number) < 1 || (cap as number) > 100) {
    return 'maxActionsPerRun must be a whole number 1..100.';
  }
  const age = c.minItemAgeHours;
  if (!Number.isInteger(age) || (age as number) < 0 || (age as number) > 168) {
    return 'minItemAgeHours must be a whole number 0..168.';
  }
  const esc = c.retryEscalateRuns;
  if (!Number.isInteger(esc) || (esc as number) < 1 || (esc as number) > 48) {
    return 'retryEscalateRuns must be a whole number 1..48.';
  }
  return null;
}

/** The canonical shape of a validated config: every instance and cell present (Lidarr's `manual_match`, Sonarr's and
 *  Radarr's `importable` and every suite-source cell filled as census when an older config lacks them, D-13 / D-16 /
 *  D-27), stray keys dropped. Used for storing AND for reading back. */
function canonicalConfig(config: ArrQueueCleanupConfig): ArrQueueCleanupConfig {
  const cell = (c: QueueCleanupModeCells): QueueCleanupModeCells => ({
    have_better: c.have_better,
    retry_import: c.retry_import,
    bad_release: c.bad_release,
  });
  const mode = (instance: QueueCleanupInstance, klass: QueueCleanupEnforceableClass) =>
    queueCleanupCellMode(config, instance, klass);
  return {
    modes: {
      sonarr: { ...cell(config.modes.sonarr), importable: mode('sonarr', 'importable') },
      radarr: { ...cell(config.modes.radarr), importable: mode('radarr', 'importable') },
      lidarr: {
        ...cell(config.modes.lidarr),
        manual_match: mode('lidarr', 'manual_match'),
      },
      lazylibrarian: {
        retry_import: mode('lazylibrarian', 'retry_import'),
        bad_release: mode('lazylibrarian', 'bad_release'),
        leftover: mode('lazylibrarian', 'leftover'),
      },
      kapowarr: { bad_release: mode('kapowarr', 'bad_release') },
    },
    maxActionsPerRun: config.maxActionsPerRun,
    minItemAgeHours: config.minItemAgeHours,
    retryEscalateRuns: config.retryEscalateRuns,
  };
}

/**
 * ADR-095 / DESIGN-046 D-16 rule 4 — the shape the writer STORES: the canonical config without a suite instance whose
 * cells are all census (absent reads as census, so nothing changes on read). Until a books or comics cell is enforced,
 * the stored row is exactly what the image before ADR-095 accepts, so a rollback keeps the *arr cells enforcing. D-27
 * applies the same rule to Sonarr's and Radarr's `importable`: a census `importable` cell is left out, so the row stays
 * one the image before D-27 accepts until the coordinator enforces it.
 */
function storableConfig(config: ArrQueueCleanupConfig): Omit<ArrQueueCleanupConfig, 'modes'> & {
  modes: Record<string, Record<string, QueueCleanupMode>>;
} {
  const canonical = canonicalConfig(config);
  const modes: Record<string, Record<string, QueueCleanupMode>> = { ...canonical.modes };
  for (const instance of QUEUE_CLEANUP_SOURCE_INSTANCES) {
    if (Object.values(canonical.modes[instance]).every((m) => m === 'census')) delete modes[instance];
  }
  for (const instance of QUEUE_CLEANUP_IMPORT_INSTANCES) {
    const { importable, ...rest } = canonical.modes[instance];
    modes[instance] = importable === 'census' ? rest : { ...rest, importable };
  }
  return { ...canonical, modes };
}

/**
 * Read the stored janitor config, or null when no row exists OR a stored row fails validation (a hand-edit).
 * A garbage row reads as null so `resolveArrQueueCleanupConfig` falls back to ALL-CENSUS (fail-safe: a
 * malformed cell can never accidentally enforce).
 */
export async function getArrQueueCleanupConfig(db?: DbClient): Promise<ArrQueueCleanupConfig | null> {
  const [row] = await resolveDb(db)
    .select({ value: appSettings.value })
    .from(appSettings)
    .where(eq(appSettings.key, 'arr_queue_cleanup_config'));
  if (!row) return null;
  if (queueCleanupConfigError(row.value) !== null) return null;
  return canonicalConfig(row.value as ArrQueueCleanupConfig);
}

/** Resolution DB row → code default (all-census). The evaluator + status read call this each run. */
export async function resolveArrQueueCleanupConfig(db?: DbClient): Promise<ArrQueueCleanupConfig> {
  return (await getArrQueueCleanupConfig(db)) ?? ARR_QUEUE_CLEANUP_CONFIG_DEFAULT;
}

/**
 * The single writer for the janitor config: VALIDATE the invariants (throwing QueueCleanupConfigInvalidError
 * so a bad config is unstorable), then upsert via the audited setAppSetting single-writer (an
 * `update_app_setting` permission_audit row in the SAME transaction — hard rule 6).
 */
export async function setArrQueueCleanupConfig(input: {
  db?: DbClient;
  config: ArrQueueCleanupConfig;
  actorId: string | null;
}): Promise<{ changed: boolean }> {
  const message = queueCleanupConfigError(input.config);
  if (message !== null) throw new QueueCleanupConfigInvalidError(message);
  const res = await setAppSetting({
    db: input.db,
    key: 'arr_queue_cleanup_config',
    value: storableConfig(input.config),
    actorId: input.actorId,
  });
  return { changed: res.changed };
}

// ---------------------------------------------------------------------------
// Client bundle (D-04 write confinement) — built INSIDE @hnet/domain, injected opaque.
// ---------------------------------------------------------------------------

/** The normalized queue item the evaluator + real client operate on. */
export interface QueueCleanupQueueItem {
  queueItemId: number;
  downloadId: string | null;
  title: string | null;
  addedAt: Date | null;
  status: string | null;
  trackedDownloadStatus: string | null;
  trackedDownloadState: string | null;
  errorMessage: string | null;
  statusMessages: Array<{ title?: string | null; messages?: (string | null)[] | null }> | null;
  /** The record's search target (D-13): Sonarr the episodeId, Radarr the movieId, Lidarr the albumId. Null or
   *  absent when the record carries none (an unknown-artist Lidarr record). Persisted as the row's `targetId`;
   *  keys the manual_match loop guard and the digest's repeat-search list. */
  targetId?: number | null;
  /** Native Sonarr series identity, used only for exact selected-part queue ownership. */
  parentId?: number | null;
}

/** The per-instance surface the evaluator drives. Tests inject a stub; prod wires the real *arr clients. */
export interface QueueCleanupInstanceClient {
  /** The WHOLE instance queue (paged read; read-only). */
  getQueueAll(): Promise<QueueCleanupQueueItem[]>;
  /** DELETE /queue/{id}?removeFromClient=&blocklist=&skipRedownload= — remove the stuck grab + blocklist the
   *  release. The janitor always passes `skipRedownload: true` (D-10): the *arr must not re-search on its own. */
  deleteQueueItem(
    item: QueueCleanupQueueItem,
    opts: { removeFromClient: boolean; blocklist: boolean; skipRedownload: boolean },
  ): Promise<void>;
  /** POST /command ProcessMonitoredDownloads — estate-wide (at most once per instance per run). */
  processMonitoredDownloads(): Promise<void>;
  /** The given records (one download's) whose re-search target is still monitored, so a re-search goes only
   *  where it is genuinely wanted. Batched (D-11): a season pack reads its series' episode list once. */
  monitoredTargets(items: QueueCleanupQueueItem[]): Promise<QueueCleanupQueueItem[]>;
  /** Trigger the owning *arr's search for the given records' targets, one command per download where the *arr
   *  takes an id list (EpisodeSearch / MoviesSearch / AlbumSearch — D-11). `beside` (Sonarr, DESIGN-055 D-16): the shows
   *  open Fix Runs are at work on, given only when one of them would be searched as a whole; the episodes they hold are
   *  left out then. False: nothing was left to search for, so nothing was sent. */
  searchTargets(items: QueueCleanupQueueItem[], beside?: { db: DbClient; shows: ReadonlyMap<number, HeldShow> }): Promise<boolean | void>;
  /**
   * D-13 (manual_match): the given records whose album is monitored AND still missing tracks, so an album search
   * can only go where it is wanted and not yet satisfied. A record with no album, an album the read cannot find,
   * and an album whose track counts Lidarr does not report are left out (no search). Lidarr only: an instance
   * without it never searches for manual_match.
   */
  missingMonitoredTargets?(items: QueueCleanupQueueItem[]): Promise<QueueCleanupQueueItem[]>;
  /**
   * D-14 (ADR-094): what the janitor release block needs to name a download's release: the grab's raw indexer title
   * (Lidarr: the newest grab of the download in its history, else the queue title) and the artist's name. Lidarr only.
   */
  releaseIdentity?(
    item: QueueCleanupQueueItem,
  ): Promise<{ releaseTitle: string | null; artistName: string | null }>;
  /** D-14 (ADR-094): the *arr's release-profile surface for the janitor release block. Lidarr only. */
  releaseProfiles?: JanitorReleaseProfileClient;
  /** D-24 (ADR-098): the *arr's failed downloads, for the failed-download retry. Sonarr and Radarr only. */
  failedDownloads?: QueueCleanupFailedDownloadSource;
  /** DESIGN-055 D-16 — the episodes of a show that have a file, monitored or not (Sonarr). */
  episodesWithFile?(seriesId: number): Promise<ReadonlySet<number>>;
  /**
   * D-27 (DESIGN-055 D-07): the Import Check of ONE download, given all of its queue records. It reads the *arr's
   * manual-import view of the download (`GET /manualimport?downloadId=`) and what Title Evidence needs (Sonarr the
   * series' episode list and its year, Radarr the movie and its titles), then judges it in `download` mode. Null when
   * the records cannot be checked (no download id, no parent, records of more than one parent); a throw is a failed
   * read. Read-only. Sonarr and Radarr only.
   */
  importCheck?(items: QueueCleanupQueueItem[]): Promise<SonarrImportCheck | RadarrImportCheck | null>;
  /**
   * D-27: import an `importable` download through the *arr's own `ManualImport` command (`importMode: 'auto'`), with
   * exactly the check's files. Nothing is removed, blocklisted or searched. Sonarr and Radarr only.
   */
  manualImport?(check: SonarrImportCheck | RadarrImportCheck): Promise<void>;
}

/**
 * D-24 (ADR-098) — one failed download as the *arr's history records it (`downloadFailed`), one entry per target: Sonarr
 * writes one record per episode of the download. Data only; the evaluator decides what to do with it.
 */
export interface QueueCleanupFailedDownload {
  /** The *arr history record id. */
  historyId: number;
  downloadId: string | null;
  /** The release title (`sourceTitle`), display only. */
  title: string | null;
  failedAt: Date;
  /** The *arr's failure message (`data.message`): the download client's own ("Aborted, cannot be completed …"), or
   *  `Manually marked as failed` for a removal through the queue or history API (the janitor's, a Fix, a person's). */
  message: string | null;
  /** The search target: Sonarr the episodeId, Radarr the movieId. */
  targetId: number;
  /** The target's parent, which the monitored check reads: Sonarr the seriesId, Radarr the movieId. */
  parentId: number;
  /** The *arr grabbed the same target again after this failure (any search, RSS, or a person). */
  regrabbed: boolean;
  /** Not a failure of this target, but a search that left it out while a Fix Run held it: only a target without a file is searched. */
  onlyIfMissing?: true;
  /** Actual same-download GRAB already read with failures; no ledger-sync timing dependency. */
  grabbedHistory?: { id: number; downloadId: string; title: string; date: string };
}

/** D-24 (ADR-098) — the failed-download surface of one *arr. Read-only, except `search`. */
export interface QueueCleanupFailedDownloadSource {
  /** `GET /config/downloadclient` → `autoRedownloadFailed`: true while the *arr searches again after a failure itself. */
  redownloadFailed(): Promise<boolean>;
  /**
   * The `downloadFailed` history since `since`, with `regrabbed` from the `grabbed` history since then. The grabs of
   * `fixRunDownloads` do not count for it: a Fix Run's own download says nothing about the episode it was parked on.
   */
  failedSince(since: Date, fixRunDownloads?: ReadonlySet<string>): Promise<QueueCleanupFailedDownload[]>;
  /** The given failures whose target the *arr still monitors, and still misses where the failure says so. */
  monitored(failures: QueueCleanupFailedDownload[]): Promise<QueueCleanupFailedDownload[]>;
  /** ONE search command for the given failures' targets (EpisodeSearch / MoviesSearch take id lists). */
  search(failures: QueueCleanupFailedDownload[]): Promise<void>;
}

/**
 * D-13: true only when Lidarr's own counts say the album still lacks files: fewer track files than tracks in
 * its selected release. An album without statistics, or with no tracks, cannot be told apart from a complete one,
 * so it is not "missing" (fail safe: no search). Pure.
 */
export function isLidarrAlbumMissing(album: {
  statistics?: { trackFileCount: number; trackCount: number } | null;
}): boolean {
  const stats = album.statistics;
  if (!stats) return false;
  return stats.trackCount > 0 && stats.trackFileCount < stats.trackCount;
}

/**
 * The janitor's client bundle: the three *arr clients (their own path, D-02..D-14) and, since ADR-095, the suite
 * source adapters (D-15). A source left out is not read at all (tests that predate D-15 pass the *arrs only).
 */
export type QueueCleanupClients = Record<ArrKind, QueueCleanupInstanceClient> &
  Partial<Record<QueueCleanupSourceInstance, QueueCleanupSourceAdapter>>;

interface QueueTargetIds {
  parentId: number | null;
  childId: number | null;
}

/** Memoize an async lookup for the length of one call, so a download's records share one read per parent. */
function memoized<K, V>(load: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const cache = new Map<K, Promise<V>>();
  return (key) => {
    let hit = cache.get(key);
    if (!hit) {
      hit = load(key);
      cache.set(key, hit);
    }
    return hit;
  };
}

/** The distinct non-null ids, in first-seen order. */
const distinctIds = (ids: Array<number | null | undefined>): number[] => [
  ...new Set(ids.filter((id): id is number => id != null)),
];

/** Map a raw Sonarr/Radarr/Lidarr queue record to the normalized item (parent/child kept internal below). */
function normalizeItem(raw: {
  id: number;
  downloadId?: string | null;
  title?: string | null;
  added?: string | null;
  status?: string | null;
  trackedDownloadStatus?: string | null;
  trackedDownloadState?: string | null;
  errorMessage?: string | null;
  statusMessages?: Array<{ title?: string | null; messages?: (string | null)[] | null }> | null;
}, targetId: number | null): QueueCleanupQueueItem {
  const added = typeof raw.added === 'string' ? new Date(raw.added) : null;
  return {
    queueItemId: raw.id,
    downloadId: raw.downloadId ?? null,
    title: raw.title ?? null,
    addedAt: added && !Number.isNaN(added.getTime()) ? added : null,
    status: raw.status ?? null,
    trackedDownloadStatus: raw.trackedDownloadStatus ?? null,
    trackedDownloadState: raw.trackedDownloadState ?? null,
    errorMessage: raw.errorMessage ?? null,
    statusMessages: raw.statusMessages ?? null,
    targetId,
  };
}

/**
 * D-27 — what the Import Check of one download is about: its download id, its one parent (Sonarr the series, Radarr the
 * movie) and, where `needsChild`, every record's episode. Null when a record lacks any of them or the records disagree
 * (another download, another parent): such a download cannot be checked and stays `unknown`.
 */
function importCheckTarget(
  items: readonly QueueCleanupQueueItem[],
  targets: WeakMap<QueueCleanupQueueItem, QueueTargetIds>,
  needsChild: boolean,
): { downloadId: string; parentId: number; childIds: number[] } | null {
  const downloadId = nonEmpty(items[0]?.downloadId);
  if (downloadId === null) return null;
  let parentId: number | null = null;
  const childIds: number[] = [];
  for (const item of items) {
    if (nonEmpty(item.downloadId) !== downloadId) return null;
    const t = targets.get(item);
    if (t?.parentId == null || (parentId !== null && t.parentId !== parentId)) return null;
    parentId = t.parentId;
    if (needsChild) {
      if (t.childId == null) return null;
      childIds.push(t.childId);
    }
  }
  if (parentId === null) return null;
  return { downloadId, parentId, childIds: distinctIds(childIds) };
}

/** D-24 — the newest grab time per target, from the *arr's `grabbed` history. */
function latestGrabByTarget(grabs: Array<{ targetId: number; date: string }>): Map<number, number> {
  const out = new Map<number, number>();
  for (const g of grabs) {
    const at = Date.parse(g.date);
    if (Number.isNaN(at)) continue;
    if (at > (out.get(g.targetId) ?? Number.NEGATIVE_INFINITY)) out.set(g.targetId, at);
  }
  return out;
}

/** D-24 — one `downloadFailed` history record as a failed download (null when its date does not parse). */
function toFailedDownload(
  record: {
    id: number;
    date: string;
    sourceTitle?: string | null;
    downloadId?: string | null;
    data?: Record<string, unknown>;
  },
  targetId: number,
  parentId: number,
  lastGrab: Map<number, number>,
): QueueCleanupFailedDownload | null {
  const failedAt = Date.parse(record.date);
  if (Number.isNaN(failedAt)) return null;
  return {
    historyId: record.id,
    downloadId: nonEmpty(record.downloadId),
    title: nonEmpty(record.sourceTitle),
    failedAt: new Date(failedAt),
    message: nonEmpty(record.data?.message),
    targetId,
    parentId,
    regrabbed: (lastGrab.get(targetId) ?? Number.NEGATIVE_INFINITY) > failedAt,
  };
}

/**
 * Wire the real *arr read + write clients into the three per-instance surfaces. The monitored-check uses the
 * finest cheap granularity the read client exposes: Radarr the movie; Sonarr the episode (via listEpisodes,
 * else the series); Lidarr the album (via listAlbums, else the artist). Re-search targets the same level. Both
 * take a download's records together (D-11): one list read per parent, and one search command for every
 * monitored episode / movie / album (the series / artist search only for a record with no child id). Lidarr also
 * answers which albums are monitored and still missing tracks (D-13, manual_match), from the same album list. Sonarr
 * and Radarr also run the Import Check (D-27) and its ManualImport; its parent reads (Sonarr's episode list and series,
 * Radarr's movie) are memoized for one janitor pass, from one queue read to the next.
 */
export function buildQueueCleanupClients(clients: {
  read: { sonarr: SonarrClient; radarr: RadarrClient; lidarr: LidarrClient };
  write: { sonarr: SonarrWriteClient; radarr: RadarrWriteClient; lidarr: LidarrWriteClient };
}): QueueCleanupClients {
  const targetsByItem = new WeakMap<QueueCleanupQueueItem, QueueTargetIds>();
  const remember = (item: QueueCleanupQueueItem, ids: QueueTargetIds): QueueCleanupQueueItem => {
    targetsByItem.set(item, ids);
    return item;
  };
  // D-27: the Import Check's parent reads, one per parent per pass (a season's single-episode downloads share one
  // episode list and one series read). Reset at each queue read, so a reused bundle never serves an earlier pass.
  const sonarrImportReads = () => ({
    episodes: memoized((seriesId: number) => clients.read.sonarr.listEpisodes(seriesId)),
    series: memoized((seriesId: number) => clients.read.sonarr.getSeriesById(seriesId)),
  });
  const radarrImportReads = () => ({
    movie: memoized((movieId: number) => clients.read.radarr.getMovieById(movieId)),
  });
  let sonarrPass = sonarrImportReads();
  let radarrPass = radarrImportReads();

  return {
    sonarr: {
      async getQueueAll() {
        sonarrPass = sonarrImportReads();
        const records = await clients.read.sonarr.getQueueAll();
        return records.map((r: SonarrQueueRecord) =>
          remember({ ...normalizeItem(r, r.episodeId ?? null), parentId: r.seriesId ?? null }, {
            parentId: r.seriesId ?? null,
            childId: r.episodeId ?? null,
          }),
        );
      },
      deleteQueueItem: (item, opts) => clients.write.sonarr.deleteQueueItem(item.queueItemId, opts),
      processMonitoredDownloads: async () => {
        await clients.write.sonarr.processMonitoredDownloads();
      },
      async monitoredTargets(items) {
        const episodesOf = memoized((seriesId: number) =>
          clients.read.sonarr.listEpisodes(seriesId),
        );
        const seriesOf = memoized((seriesId: number) =>
          clients.read.sonarr.getSeriesById(seriesId),
        );
        const monitored: QueueCleanupQueueItem[] = [];
        for (const item of items) {
          const t = targetsByItem.get(item);
          let isMonitored = false;
          if (t?.childId != null && t.parentId != null) {
            const childId = t.childId;
            isMonitored =
              (await episodesOf(t.parentId)).find((e) => e.id === childId)?.monitored ?? false;
          } else if (t?.parentId != null) {
            isMonitored = (await seriesOf(t.parentId)).monitored;
          }
          if (isMonitored) monitored.push(item);
        }
        return monitored;
      },
      async searchTargets(items, beside) {
        const targets = items.map((item) => targetsByItem.get(item));
        const episodeIds = distinctIds(targets.map((t) => t?.childId));
        if (episodeIds.length > 0) await clients.write.sonarr.searchEpisodes(episodeIds);
        let sent = episodeIds.length > 0;
        for (const seriesId of distinctIds(
          targets.filter((t) => t?.childId == null).map((t) => t?.parentId),
        )) {
          const held = beside?.shows.get(seriesId);
          if (beside && held) {
            const { send } = await planShowBesideFixRuns({ db: beside.db, arr: clients, seriesId, held });
            await send?.();
            sent ||= send !== null;
            continue;
          }
          await clients.write.sonarr.searchSeries(seriesId);
          sent = true;
        }
        return sent;
      },
      episodesWithFile: async (seriesId) => new Set((await clients.read.sonarr.listEpisodes(seriesId)).filter((e) => e.hasFile).map((e) => e.id)),
      // D-24 (ADR-098): the failed-download retry's reads, and its one EpisodeSearch per download.
      failedDownloads: {
        redownloadFailed: async () => (await clients.read.sonarr.getDownloadClientConfig()).autoRedownloadFailed,
        async failedSince(since, fixRunDownloads) {
          const [failed, grabbed] = await Promise.all([
            clients.read.sonarr.getHistorySince(since, 'downloadFailed'),
            clients.read.sonarr.getHistorySince(since, 'grabbed'),
          ]);
          const lastGrab = latestGrabByTarget(
            grabbed.filter((g) => g.eventType === 'grabbed' && !(g.downloadId && fixRunDownloads?.has(g.downloadId))).map((g) => ({ targetId: g.episodeId, date: g.date })),
          );
          return failed
            .filter((r) => r.eventType === 'downloadFailed')
            .map((r) => {
              const f = toFailedDownload(r, r.episodeId, r.seriesId, lastGrab);
              if (!f) return null;
              const bound = grabbed
                .filter(
                  (g) =>
                    g.eventType === 'grabbed' &&
                    g.seriesId === r.seriesId &&
                    g.downloadId === r.downloadId &&
                    g.sourceTitle === r.sourceTitle &&
                    Date.parse(g.date) <= Date.parse(r.date),
                )
                .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))[0];
              return bound && bound.downloadId && bound.sourceTitle
                ? {
                    ...f,
                    grabbedHistory: {
                      id: bound.id,
                      downloadId: bound.downloadId,
                      title: bound.sourceTitle,
                      date: bound.date,
                    },
                  }
                : f;
            })
            .filter((f): f is QueueCleanupFailedDownload => f !== null);
        },
        async monitored(failures) {
          const episodesOf = memoized((seriesId: number) => clients.read.sonarr.listEpisodes(seriesId));
          const out: QueueCleanupFailedDownload[] = [];
          for (const f of failures) {
            const episode = (await episodesOf(f.parentId)).find((e) => e.id === f.targetId);
            if (episode?.monitored && !(f.onlyIfMissing && episode.hasFile)) out.push(f);
          }
          return out;
        },
        async search(failures) {
          const episodeIds = distinctIds(failures.map((f) => f.targetId));
          if (episodeIds.length > 0) await clients.write.sonarr.searchEpisodes(episodeIds);
        },
      },
      // D-27: the Import Check of one download (every episode its records track), and its ManualImport.
      async importCheck(items) {
        const target = importCheckTarget(items, targetsByItem, true);
        if (target === null) return null;
        const [candidates, episodes, series] = await Promise.all([
          clients.read.sonarr.getManualImport(target.downloadId),
          sonarrPass.episodes(target.parentId),
          sonarrPass.series(target.parentId),
        ]);
        return checkSonarrImport({
          downloadId: target.downloadId,
          seriesId: target.parentId,
          seriesYear: series.year ?? null,
          targetEpisodeIds: target.childIds,
          mode: 'download',
          recordEpisodeIds: target.childIds,
          releaseTitle: nonEmpty(items[0]!.title),
          queueMessages: queueTexts(items),
          candidates,
          episodes: episodes.map((e) => ({
            id: e.id,
            seasonNumber: e.seasonNumber,
            episodeNumber: e.episodeNumber,
            title: e.title,
          })),
        });
      },
      async manualImport(check) {
        if (check.kind !== 'sonarr' || check.verdict !== 'importable' || check.files.length === 0) {
          throw new Error('not an importable Sonarr check');
        }
        await clients.write.sonarr.manualImport(check.files, 'auto');
      },
    },
    radarr: {
      async getQueueAll() {
        radarrPass = radarrImportReads();
        const records = await clients.read.radarr.getQueueAll();
        return records.map((r: RadarrQueueRecord) =>
          remember(normalizeItem(r, r.movieId ?? null), {
            parentId: r.movieId ?? null,
            childId: r.movieId ?? null,
          }),
        );
      },
      deleteQueueItem: (item, opts) => clients.write.radarr.deleteQueueItem(item.queueItemId, opts),
      processMonitoredDownloads: async () => {
        await clients.write.radarr.processMonitoredDownloads();
      },
      async monitoredTargets(items) {
        const movieOf = memoized((movieId: number) => clients.read.radarr.getMovieById(movieId));
        const monitored: QueueCleanupQueueItem[] = [];
        for (const item of items) {
          const t = targetsByItem.get(item);
          if (t?.parentId != null && (await movieOf(t.parentId)).monitored) monitored.push(item);
        }
        return monitored;
      },
      async searchTargets(items) {
        const movieIds = distinctIds(items.map((item) => targetsByItem.get(item)?.parentId));
        if (movieIds.length > 0) await clients.write.radarr.searchMovies(movieIds);
      },
      // D-24 (ADR-098): the failed-download retry's reads, and its one MoviesSearch per download.
      failedDownloads: {
        redownloadFailed: async () => (await clients.read.radarr.getDownloadClientConfig()).autoRedownloadFailed,
        async failedSince(since) {
          const [failed, grabbed] = await Promise.all([
            clients.read.radarr.getHistorySince(since, 'downloadFailed'),
            clients.read.radarr.getHistorySince(since, 'grabbed'),
          ]);
          const lastGrab = latestGrabByTarget(
            grabbed.filter((g) => g.eventType === 'grabbed').map((g) => ({ targetId: g.movieId, date: g.date })),
          );
          return failed
            .filter((r) => r.eventType === 'downloadFailed')
            .map((r) => toFailedDownload(r, r.movieId, r.movieId, lastGrab))
            .filter((f): f is QueueCleanupFailedDownload => f !== null);
        },
        async monitored(failures) {
          const movieOf = memoized((movieId: number) => clients.read.radarr.getMovieById(movieId));
          const out: QueueCleanupFailedDownload[] = [];
          for (const f of failures) if ((await movieOf(f.parentId)).monitored) out.push(f);
          return out;
        },
        async search(failures) {
          const movieIds = distinctIds(failures.map((f) => f.targetId));
          if (movieIds.length > 0) await clients.write.radarr.searchMovies(movieIds);
        },
      },
      // D-27: the Import Check of one download (its movie), and its ManualImport.
      async importCheck(items) {
        const target = importCheckTarget(items, targetsByItem, false);
        if (target === null) return null;
        const [candidates, movie] = await Promise.all([
          clients.read.radarr.getManualImport(target.downloadId),
          radarrPass.movie(target.parentId),
        ]);
        return checkRadarrImport({
          downloadId: target.downloadId,
          movie: {
            id: movie.id,
            title: movie.title,
            originalTitle: movie.originalTitle ?? null,
            alternateTitles: movie.alternateTitles ?? [],
            year: movie.year ?? null,
          },
          releaseTitle: nonEmpty(items[0]!.title),
          queueMessages: queueTexts(items),
          candidates,
        });
      },
      async manualImport(check) {
        if (check.kind !== 'radarr' || check.verdict !== 'importable' || check.files.length === 0) {
          throw new Error('not an importable Radarr check');
        }
        await clients.write.radarr.manualImport(check.files, 'auto');
      },
    },
    lidarr: {
      async getQueueAll() {
        const records = await clients.read.lidarr.getQueueAll();
        return records.map((r: LidarrQueueRecord) =>
          remember(normalizeItem(r, r.albumId ?? null), {
            parentId: r.artistId ?? null,
            childId: r.albumId ?? null,
          }),
        );
      },
      deleteQueueItem: (item, opts) => clients.write.lidarr.deleteQueueItem(item.queueItemId, opts),
      processMonitoredDownloads: async () => {
        await clients.write.lidarr.processMonitoredDownloads();
      },
      async monitoredTargets(items) {
        const albumsOf = memoized((artistId: number) => clients.read.lidarr.listAlbums(artistId));
        const artistOf = memoized((artistId: number) =>
          clients.read.lidarr.getArtistById(artistId),
        );
        const monitored: QueueCleanupQueueItem[] = [];
        for (const item of items) {
          const t = targetsByItem.get(item);
          let isMonitored = false;
          if (t?.childId != null && t.parentId != null) {
            const childId = t.childId;
            isMonitored =
              (await albumsOf(t.parentId)).find((a) => a.id === childId)?.monitored ?? false;
          } else if (t?.parentId != null) {
            isMonitored = (await artistOf(t.parentId)).monitored;
          }
          if (isMonitored) monitored.push(item);
        }
        return monitored;
      },
      async searchTargets(items) {
        const targets = items.map((item) => targetsByItem.get(item));
        const albumIds = distinctIds(targets.map((t) => t?.childId));
        if (albumIds.length > 0) await clients.write.lidarr.searchAlbums(albumIds);
        for (const artistId of distinctIds(
          targets.filter((t) => t?.childId == null).map((t) => t?.parentId),
        )) {
          await clients.write.lidarr.searchArtist(artistId);
        }
      },
      // D-14: the grab's own title (what a release-profile term is tested against), else the queue title; and the
      // artist's name, which the term must contain so it never blocks another artist's release.
      async releaseIdentity(item) {
        const t = targetsByItem.get(item);
        const downloadId = nonEmpty(item.downloadId);
        let releaseTitle: string | null = null;
        if (downloadId !== null) {
          const grabs = await clients.read.lidarr.getDownloadGrabs(downloadId);
          releaseTitle = grabs.records.map((r) => nonEmpty(r.sourceTitle)).find((x) => x !== null) ?? null;
        }
        releaseTitle ??= nonEmpty(item.title);
        const artistName =
          t?.parentId != null
            ? nonEmpty((await clients.read.lidarr.getArtistById(t.parentId)).artistName)
            : null;
        return { releaseTitle, artistName };
      },
      releaseProfiles: {
        listReleaseProfiles: () => clients.write.lidarr.listReleaseProfiles(),
        createReleaseProfile: (body) => clients.write.lidarr.createReleaseProfile(body),
        updateReleaseProfile: (body) => clients.write.lidarr.updateReleaseProfile(body),
      },
      // D-13: only records WITH an album qualify, so the searchTargets call that follows never falls back to an
      // artist-wide search for manual_match.
      async missingMonitoredTargets(items) {
        const albumsOf = memoized((artistId: number) => clients.read.lidarr.listAlbums(artistId));
        const missing: QueueCleanupQueueItem[] = [];
        for (const item of items) {
          const t = targetsByItem.get(item);
          if (t?.childId == null || t.parentId == null) continue;
          const albumId = t.childId;
          const album = (await albumsOf(t.parentId)).find((a) => a.id === albumId);
          if (album?.monitored && isLidarrAlbumMissing(album)) missing.push(item);
        }
        return missing;
      },
    },
  };
}

/**
 * Build the janitor's confined client bundle from the D-18 env contract (`SONARR_URL`/`SONARR_API_KEY` +
 * RADARR_/LIDARR_; URLs default to the in-cluster service DNS). Missing *arr keys throw one ArrConfigError naming
 * every absent variable (values are never echoed). Since ADR-095 the bundle also carries the suite source adapters
 * (LazyLibrarian with SABnzbd, Kapowarr; `queueCleanupSourceAdaptersFromEnv`): a source whose key is missing reads as
 * a failed read, never as the run's failure. Bazarr/Seerr/Prowlarr are NOT part of the bundle. The write clients
 * are constructed HERE (inside @hnet/domain), so @hnet/sync never imports a `/write` entry (the ADR-008 guard).
 */
export function arrQueueCleanupClientsFromEnv(
  env: Record<string, string | undefined> = process.env,
): QueueCleanupClients {
  const missing: string[] = [];
  const opts = {} as Record<ArrKind, { baseUrl: string; apiKey: string }>;
  for (const kind of ARR_KINDS) {
    const prefix = kind.toUpperCase();
    const baseUrl = env[`${prefix}_URL`]?.trim() || ARR_CLUSTER_URL_DEFAULTS[kind];
    const apiKey = env[`${prefix}_API_KEY`]?.trim() ?? '';
    if (!apiKey) missing.push(`${prefix}_API_KEY`);
    opts[kind] = { baseUrl, apiKey };
  }
  if (missing.length > 0) throw new ArrConfigError(missing);
  const arrs = buildQueueCleanupClients({
    read: {
      sonarr: new SonarrClient({ ...opts.sonarr, leaveOut: leaveOutStagingShow() }),
      radarr: new RadarrClient(opts.radarr),
      lidarr: new LidarrClient(opts.lidarr),
    },
    write: {
      sonarr: new SonarrWriteClient(opts.sonarr),
      radarr: new RadarrWriteClient(opts.radarr),
      lidarr: new LidarrWriteClient(opts.lidarr),
    },
  });
  return { ...arrs, ...queueCleanupSourceAdaptersFromEnv(env) };
}

// ---------------------------------------------------------------------------
// evaluateQueueCleanup (D-04/D-06) — the single writer.
// ---------------------------------------------------------------------------

export interface QueueCleanupInstanceReport {
  instance: QueueCleanupInstance;
  /** Whether the instance queue was read this run (false ⇒ a read failure, no rows written). */
  read: boolean;
  /** Census rows written for this instance (= queue size read). */
  itemsObserved: number;
  /** Enforce actions attempted this run (each counts against maxActionsPerRun). One per download (D-11). */
  actionsTaken: number;
  /** Records handled by a call made for another record: the rest of a download's records (D-11), and
   *  retry_import records covered by the run's one ProcessMonitoredDownloads. */
  covered: number;
  /** *arr write failures (outcome:'error'), one per failed call, not per record. */
  errors: number;
  /** D-25: queue records held by the *arr's delay profile (`status: delay`), left out of the census: no row, no
   *  class, not unknown. Absent on a suite source. */
  waiting?: number;
  byClass: Record<QueueCleanupActionClass, { observed: number; enforced: number }>;
  readError?: string;
}

export interface QueueCleanupReport {
  instances: QueueCleanupInstanceReport[];
  rowsWritten: number;
  /** True when EVERY instance failed to read — the CLI's nonzero-exit signal. */
  totalFailure: boolean;
}

interface QueueCleanupLogger {
  info?: (msg: string, meta?: Record<string, unknown>) => void;
  warn?: (msg: string, meta?: Record<string, unknown>) => void;
  error?: (msg: string, meta?: Record<string, unknown>) => void;
}

/**
 * DESIGN-049 D-01 — a row as it is stored: what a service said, and a title that is an address, without the key of an
 * indexer. Every row passes here on its way to the table, and nowhere else, so the classes, the decisions and the
 * searches work on the texts as they came.
 */
export function readableRow(row: ArrQueueCleanupActionInsert): ArrQueueCleanupActionInsert {
  const clean = <T extends string | null | undefined>(text: T) => (text ? redactSecrets(text) : text);
  return { ...row, title: clean(row.title), reason: row.reason ? truncate(redactSecrets(row.reason)) : row.reason, error: clean(row.error) };
}

/** The same for the lines of the log, which carry titles and reasons too. */
function readableLogger(logger: QueueCleanupLogger): QueueCleanupLogger {
  const clean = (meta?: Record<string, unknown>) =>
    meta && Object.fromEntries(Object.entries(meta).map(([key, value]) => [key, typeof value === 'string' ? redactSecrets(value) : value]));
  return {
    info: (msg, meta) => logger.info?.(msg, clean(meta)),
    warn: (msg, meta) => logger.warn?.(msg, clean(meta)),
    error: (msg, meta) => logger.error?.(msg, clean(meta)),
  };
}

function emptyByClass(): Record<QueueCleanupActionClass, { observed: number; enforced: number }> {
  return {
    have_better: { observed: 0, enforced: 0 },
    retry_import: { observed: 0, enforced: 0 },
    bad_release: { observed: 0, enforced: 0 },
    manual_match: { observed: 0, enforced: 0 },
    leftover: { observed: 0, enforced: 0 },
    fail_loop: { observed: 0, enforced: 0 },
    importable: { observed: 0, enforced: 0 },
    title_mismatch: { observed: 0, enforced: 0 },
    unknown: { observed: 0, enforced: 0 },
  };
}

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The one removal shape the janitor sends (D-04 / D-10): out of the download client, blocklisted, and NO
 *  automatic re-search by the *arr. */
const JANITOR_REMOVAL = { removeFromClient: true, blocklist: true, skipRedownload: true } as const;

/**
 * Group one instance's queue records by download (DESIGN-046 D-11). Records that share a non-empty `downloadId`
 * form one group, in first-seen queue order (Sonarr lists a season pack as one record per episode; Lidarr a
 * multi-album download as one per album). A record with a null, empty or blank `downloadId` is never grouped:
 * it stands alone. Pure.
 */
export function groupQueueRecordsByDownload<T extends { downloadId: string | null }>(
  items: readonly T[],
): T[][] {
  const groups: T[][] = [];
  const byDownload = new Map<string, T[]>();
  for (const item of items) {
    const key = nonEmpty(item.downloadId);
    if (key === null) {
      groups.push([item]);
      continue;
    }
    let group = byDownload.get(key);
    if (!group) {
      group = [];
      byDownload.set(key, group);
      groups.push(group);
    }
    group.push(item);
  }
  return groups;
}

/** A row other than one of a download that waited for a Fix Run (DESIGN-055 D-16): that one judged nothing. */
const notWaitingForFixRun = () => or(isNull(arrQueueCleanupActions.reason), ne(arrQueueCleanupActions.reason, FIX_RUN_WAIT_REASON));
/** Nor, among the tries to import one, a row for what an ended run has put or left on that episode: nothing was tried in it. */
const importWasTried = () => or(isNull(arrQueueCleanupActions.reason), notInArray(arrQueueCleanupActions.reason, [FIX_RUN_WAIT_REASON, FIX_RUN_DONE_REASON, FIX_RUN_KEPT_REASON]));

/**
 * Count the download's prior retry_import RUNS (the escalation lookback via the (instance, downloadId) index).
 * Every row of one run carries that run's `createdAt`, so distinct timestamps are runs; counting rows would let a
 * season pack (one row per episode per run) escalate after a single run (D-11).
 */
async function priorRetryImportRuns(
  db: ReturnType<typeof resolveDb>,
  instance: QueueCleanupInstance,
  downloadId: string | null,
): Promise<number> {
  if (!downloadId) return 0;
  const [row] = await db
    .select({ n: sql<number>`count(distinct ${arrQueueCleanupActions.createdAt})` })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        eq(arrQueueCleanupActions.downloadId, downloadId),
        eq(arrQueueCleanupActions.actionClass, 'retry_import'),
        importWasTried(),
      ),
    );
  return Number(row?.n ?? 0);
}

/**
 * D-13, D-23 — the loop guard's K, one budget for every janitor search of a target: a record whose target (Sonarr the
 * episode, Radarr the movie, Lidarr the album) the janitor already tried on this many EARLIER downloads within
 * QUEUE_CLEANUP_LOOP_WINDOW_MS is `skipped_loop`, and so is a failed download (D-24) whose target it already tried that
 * often. A try is a removal in a searching class that landed, or a failed-download retry that searched; each was
 * followed by another failure of the target (the next download, and for the last one this record), so the janitor has
 * failed K times in a row and a person should decide. Versioned code, not config: the owner approved the actions with
 * this bound.
 */
export const QUEUE_CLEANUP_LOOP_LIMIT = 2;

/**
 * D-23 rule 7 (owner ruling 2026-10-03, Q-08, "Reset after 30 days") — the loop guard's window: at most
 * QUEUE_CLEANUP_LOOP_LIMIT automatic janitor tries per title in any rolling 30 days. A try older than this no longer
 * counts, so a held title is tried again once its oldest counted try is 30 days old. Every guard shares it: the *arrs'
 * searching classes, the failed-download retry and the suite sources (D-20). Supersedes D-13 rule 4's "does not expire".
 */
export const QUEUE_CLEANUP_LOOP_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** The D-13 name of QUEUE_CLEANUP_LOOP_LIMIT (Lidarr's `manual_match`), kept for its readers. */
export const MANUAL_MATCH_LOOP_LIMIT = QUEUE_CLEANUP_LOOP_LIMIT;

/** D-23 — the *arr classes whose action ends in a janitor search, so the loop guard covers them: `bad_release` on all
 *  three *arrs (and the failed-download retry, which records its rows in that class, D-24) and Lidarr's `manual_match`.
 *  `have_better` never searches and `retry_import` never removes. */
const ARR_SEARCHING_CLASSES: readonly QueueCleanupActionClass[] = ['bad_release', 'manual_match'];

/** D-13 — the window of the repeat-search signal: a target the janitor searched on 2+ runs within it is reported
 *  (the digest) and logged (`[queue-cleanup] loop_detected`). */
const REPEAT_SEARCH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** The stable message of the loop log line (D-13). One JSON line per event; alert on it in Loki. */
export const QUEUE_CLEANUP_LOOP_LOG = '[queue-cleanup] loop_detected';

/**
 * D-27 — the most downloads one janitor pass runs the Import Check on, per instance. Each check costs one manual-import
 * read (the parent reads are shared per series or movie), so the bound keeps a queue of hundreds of blocked downloads
 * from turning one hourly run into hundreds of reads. When more qualify, the run checks a window of this many in queue
 * order, starting this many further on each hour (`importCheckWindow`), so every download is checked in turn; the rest
 * stay `unknown` for that run.
 */
export const IMPORT_CHECK_MAX_PER_RUN = 100;

const HOUR_MS = 60 * 60 * 1000;

/**
 * D-27 — which of `count` qualifying downloads (queue order) this run checks: all of them when they fit the cap, else
 * a window of `cap` that starts `cap` further on every hour, wrapping, so a download left out this hour is in the next
 * hour's window and none waits behind a standing pile. Pure.
 */
export function importCheckWindow(count: number, now: Date, cap: number = IMPORT_CHECK_MAX_PER_RUN): number[] {
  if (count <= cap) return Array.from({ length: count }, (_, k) => k);
  const start = (Math.floor(now.getTime() / HOUR_MS) * cap) % count;
  return Array.from({ length: cap }, (_, k) => (start + k) % count);
}

/** D-27 — a record the *arr is holding short of its import (the states the Import Check exists for). */
function isStuckImport(item: { trackedDownloadState: string | null }): boolean {
  const state = (item.trackedDownloadState ?? '').toLowerCase();
  return state === 'importblocked' || state === 'importpending';
}

/**
 * D-27 — the loop guard of `importable`: for each download, the earlier runs (distinct run times, before `now`, since
 * `since`) on which the janitor imported it (`imported`, outcome `done`). A download still blocked after the janitor
 * imported it QUEUE_CLEANUP_LOOP_LIMIT times is held for a person. Keyed by download id.
 */
async function priorImportRuns(
  db: ReturnType<typeof resolveDb>,
  instance: ArrKind,
  downloadIds: string[],
  since: Date,
  now: Date,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (downloadIds.length === 0) return out;
  const rows = await db
    .select({
      downloadId: arrQueueCleanupActions.downloadId,
      runs: sql<number>`count(distinct ${arrQueueCleanupActions.createdAt})`,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        eq(arrQueueCleanupActions.actionClass, 'importable'),
        eq(arrQueueCleanupActions.action, 'imported'),
        eq(arrQueueCleanupActions.outcome, 'done'),
        inArray(arrQueueCleanupActions.downloadId, downloadIds),
        gte(arrQueueCleanupActions.createdAt, since),
        lt(arrQueueCleanupActions.createdAt, now),
      ),
    )
    .groupBy(arrQueueCleanupActions.downloadId);
  for (const r of rows) if (r.downloadId !== null) out.set(r.downloadId, Number(r.runs));
  return out;
}

/**
 * D-13, D-23 — for each target, the earlier downloads the janitor tried since `since` (now minus
 * QUEUE_CLEANUP_LOOP_WINDOW_MS, D-23 rule 7): rows in a searching class that landed (`outcome: 'done'`,
 * `removed_blocklisted` or `blocklisted_searched`). Any class counts toward the one budget, so an album removed once as
 * `bad_release` and once as `manual_match` has had two tries. Keyed by download; a row with no downloadId counts once
 * per run.
 */
async function priorJanitorTries(
  db: ReturnType<typeof resolveDb>,
  instance: ArrKind,
  targetIds: number[],
  since: Date,
): Promise<Map<number, Set<string>>> {
  const out = new Map<number, Set<string>>();
  if (targetIds.length === 0) return out;
  const rows = await db
    .select({
      targetId: arrQueueCleanupActions.targetId,
      downloadId: arrQueueCleanupActions.downloadId,
      createdAt: arrQueueCleanupActions.createdAt,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        inArray(arrQueueCleanupActions.actionClass, [...ARR_SEARCHING_CLASSES]),
        eq(arrQueueCleanupActions.outcome, 'done'),
        inArray(arrQueueCleanupActions.action, ['removed_blocklisted', 'blocklisted_searched']),
        inArray(arrQueueCleanupActions.targetId, targetIds),
        gte(arrQueueCleanupActions.createdAt, since),
      ),
    );
  for (const r of rows) {
    if (r.targetId == null) continue;
    let downloads = out.get(r.targetId);
    if (!downloads) {
      downloads = new Set();
      out.set(r.targetId, downloads);
    }
    downloads.add(nonEmpty(r.downloadId) ?? `run:${r.createdAt.toISOString()}`);
  }
  return out;
}

/** D-13 — how many of a target's earlier tries were on another download than `ownDownloadId`. */
function earlierTries(prior: Map<number, Set<string>>, targetId: number, ownDownloadId: string | null): number {
  const own = nonEmpty(ownDownloadId);
  return [...(prior.get(targetId) ?? [])].filter((d) => d !== own).length;
}

/**
 * D-23 — the *arr has taken the download's failure itself: its failed-download handling marked it failed (Sonarr and
 * Radarr `failed`, Lidarr `downloadFailed`), or is about to (`failedPending`, `downloadFailedPending`). That handling
 * has already blocklisted it and, with the *arr's Redownload Failed on, searched again; with it off, the failed-download
 * retry (D-24) searches once. Either way the queue path never searches for it, so a failure is searched exactly once.
 */
function arrFailureState(item: { trackedDownloadState: string | null }): 'failed' | 'pending' | null {
  const state = (item.trackedDownloadState ?? '').toLowerCase();
  if (state === 'failedpending' || state === 'downloadfailedpending') return 'pending';
  if (state === 'failed' || state === 'downloadfailed') return 'failed';
  return null;
}

/** D-13 — the runs on which the janitor searched each target within the repeat-search window, before this run. */
async function priorSearchRuns(
  db: ReturnType<typeof resolveDb>,
  instance: QueueCleanupInstance,
  targetIds: number[],
  since: Date,
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (targetIds.length === 0) return out;
  const rows = await db
    .select({
      targetId: arrQueueCleanupActions.targetId,
      runs: sql<number>`count(distinct ${arrQueueCleanupActions.createdAt})`,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        eq(arrQueueCleanupActions.action, 'blocklisted_searched'),
        eq(arrQueueCleanupActions.outcome, 'done'),
        inArray(arrQueueCleanupActions.targetId, targetIds),
        gte(arrQueueCleanupActions.createdAt, since),
      ),
    )
    .groupBy(arrQueueCleanupActions.targetId);
  for (const r of rows) if (r.targetId != null) out.set(r.targetId, Number(r.runs));
  return out;
}

/** One record's own verdict, before its download is considered (D-11). */
interface RecordVerdict {
  item: QueueCleanupQueueItem;
  actionClass: QueueCleanupActionClass;
  mode: QueueCleanupMode;
  reason: string | null;
  young: boolean;
  /** The class this record would enforce if it stood alone; null when it would only be observed (census cell,
   *  a report-only class, too young, or held by the loop guard). */
  wants: QueueCleanupEnforceableClass | null;
  /** D-13: the loop guard holds this record (`skipped_loop`); `priorRemovals` is how many earlier downloads of
   *  its target the janitor tried (D-23), or, for `importable` (D-27), on how many earlier runs it imported this one. */
  loop: boolean;
  priorRemovals: number;
}

/** What one record's row says happened (action + outcome + the *arr error, if any). */
interface RecordResult {
  action: QueueCleanupAction;
  outcome: QueueCleanupOutcome;
  error: string | null;
}

const result = (
  action: QueueCleanupAction,
  outcome: QueueCleanupOutcome = 'observed',
  error: string | null = null,
): RecordResult => ({ action, outcome, error });

/**
 * D-27 (DESIGN-055 D-07) — the Import Check pass over one Sonarr or Radarr queue, after every record has its own verdict.
 * A download qualifies when it has a download id and every one of its records is `unknown`, stuck short of importing
 * (`importBlocked` / `importPending`) and, in the download's queue texts, blocked by an identity rejection ("matched to
 * series|movie by ID", "unexpected considering the … folder name", "not found in the grabbed release"). Each qualifying
 * download gets ONE check (the download is the group, so the check is once per download id in the run), at most
 * IMPORT_CHECK_MAX_PER_RUN per run (`importCheckWindow`). The verdict `importable` or `title_mismatch` becomes the class
 * of every record of the download, with the check's reason (never a file name, D-10 rule 3); every other verdict, a
 * download the client cannot check (null) and a failed read leave it `unknown` with its own reason, and a failed read
 * never fails the run. Returns the `importable` checks by download id, for the enforce step.
 */
async function applyImportChecks(ctx: {
  instance: ArrKind;
  client: QueueCleanupInstanceClient;
  items: QueueCleanupQueueItem[];
  verdicts: Map<QueueCleanupQueueItem, RecordVerdict>;
  config: ArrQueueCleanupConfig;
  now: Date;
  logger?: QueueCleanupLogger;
}): Promise<Map<string, SonarrImportCheck | RadarrImportCheck>> {
  const { instance, client, verdicts, config, now, logger } = ctx;
  const checks = new Map<string, SonarrImportCheck | RadarrImportCheck>();
  if (!client.importCheck || !QUEUE_CLEANUP_INSTANCE_CLASSES[instance].includes('importable')) return checks;
  const qualifying = groupQueueRecordsByDownload(ctx.items).filter(
    (group) =>
      nonEmpty(group[0]!.downloadId) !== null &&
      group.every((item) => verdicts.get(item)!.actionClass === 'unknown' && isStuckImport(item)) &&
      hasIdentityRejection(queueTexts(group)),
  );
  if (qualifying.length === 0) return checks;

  const window = importCheckWindow(qualifying.length, now);
  if (window.length < qualifying.length) {
    logger?.warn?.('queue-cleanup: import check cap reached, the rest stay unknown this run', {
      instance,
      qualifying: qualifying.length,
      checked: window.length,
    });
  }
  const tally = { checked: 0, importable: 0, titleMismatch: 0, unchanged: 0, failed: 0 };
  for (const index of window) {
    const group = qualifying[index]!;
    const downloadId = nonEmpty(group[0]!.downloadId)!;
    tally.checked += 1;
    let check: SonarrImportCheck | RadarrImportCheck | null;
    try {
      check = await client.importCheck(group);
    } catch (err) {
      tally.failed += 1;
      logger?.warn?.('queue-cleanup: import check read failed, download stays unknown', {
        instance,
        downloadId,
        error: errMsg(err),
      });
      continue;
    }
    if (check === null || (check.verdict !== 'importable' && check.verdict !== 'title_mismatch')) {
      tally.unchanged += 1;
      continue;
    }
    const actionClass: QueueCleanupActionClass = check.verdict;
    // D-10 rule 3: the reason is a message, never a name, so the judged file's name is left out (the release name is
    // already the row's title, and the digest's top reasons must group).
    const reason = truncate(importCheckReasonText({ ...check, file: null }));
    const mode = queueCleanupCellMode(config, instance, actionClass);
    for (const item of group) {
      const v = verdicts.get(item)!;
      v.actionClass = actionClass;
      v.reason = reason;
      v.mode = mode;
      v.wants = actionClass === 'importable' && mode === 'enforce' && !v.young ? 'importable' : null;
    }
    if (actionClass === 'importable') {
      checks.set(downloadId, check);
      tally.importable += 1;
    } else {
      tally.titleMismatch += 1;
    }
  }
  logger?.info?.('queue-cleanup import checks', { instance, qualifying: qualifying.length, ...tally });
  return checks;
}

/**
 * D-13 — the records of a removed manual_match download to search again: those with an album (a record without
 * one is removed and blocklisted only) whose album the *arr reports monitored and still missing tracks. An
 * instance without the check never searches.
 */
async function manualMatchSearchTargets(
  client: QueueCleanupInstanceClient,
  items: QueueCleanupQueueItem[],
): Promise<QueueCleanupQueueItem[]> {
  const withAlbum = items.filter((i) => i.targetId != null);
  if (withAlbum.length === 0 || !client.missingMonitoredTargets) return [];
  return (await client.missingMonitoredTargets(withAlbum)).filter((i) => i.targetId != null);
}

/**
 * D-23 — the records of a removed `bad_release` download to search again: those whose target the *arr still monitors,
 * leaving out a failure the *arr has taken itself (`arrFailureState`), which its own handling or the failed-download
 * retry searches (D-24). With no record left there is no monitored read.
 */
async function badReleaseSearchTargets(
  client: QueueCleanupInstanceClient,
  items: QueueCleanupQueueItem[],
): Promise<QueueCleanupQueueItem[]> {
  const open = items.filter((i) => arrFailureState(i) === null);
  if (open.length === 0) return [];
  return client.monitoredTargets(open);
}

/**
 * DESIGN-055 D-16 — those of these records whose episode, a Fix Run's spare one, has a file. The old file can lie there for
 * staff, and a search that finds a better one would delete it.
 */
async function filledSpares(client: QueueCleanupInstanceClient, items: QueueCleanupQueueItem[]): Promise<QueueCleanupQueueItem[]> {
  if (items.length === 0 || !client.episodesWithFile) return items;
  const filled = new Set<number>();
  for (const seriesId of distinctIds(items.map((i) => i.parentId))) for (const id of await client.episodesWithFile(seriesId)) filled.add(id);
  return items.filter((i) => filled.has(i.targetId!));
}

/** The episodes of a show that have a file. Null: Sonarr did not say. */
async function filledIn(client: Pick<QueueCleanupInstanceClient, 'episodesWithFile'>, seriesId: number, logger?: QueueCleanupLogger): Promise<ReadonlySet<number> | null> {
  try {
    return (await client.episodesWithFile?.(seriesId)) ?? null;
  } catch (err) {
    logger?.warn?.('queue-cleanup: read of which episodes have a file failed', { seriesId, error: errMsg(err) });
    return null;
  }
}

/**
 * DESIGN-055 D-16 — an episode that an ended run `replaced`, or whose file it left for staff (`kept`), counts as that for the
 * queue only while it has a file. Not known: it has.
 */
async function endedWhileFilled(client: QueueCleanupInstanceClient, holds: readonly FixRunHold[], items: readonly QueueCleanupQueueItem[], logger?: QueueCleanupLogger): Promise<FixRunHold[]> {
  const filled = new Map<number, ReadonlySet<number> | null>();
  const asked = holds.filter((h) => h.replaced.size + h.kept.size > 0 && items.some((i) => i.parentId === h.seriesId)).map((h) => h.seriesId);
  for (const seriesId of distinctIds(asked)) filled.set(seriesId, await filledIn(client, seriesId, logger));
  return holds.map((h) => {
    const has = filled.get(h.seriesId);
    const still = (ids: ReadonlySet<number>) => new Set([...ids].filter((id) => has!.has(id)));
    return has ? { ...h, replaced: still(h.replaced), kept: still(h.kept) } : h;
  });
}

/** A removal the *arr answered with 404: it no longer tracks the download (D-11 rule 5). */
const isGone = (err: unknown): boolean => err instanceof ArrHttpError && err.status === 404;

// ---------------------------------------------------------------------------
// The suite sources (D-15..D-20, ADR-095) — one shared path for every source adapter.
// ---------------------------------------------------------------------------

/** D-15 — the source classes that remove a download from its client, so a non-removable item (a qBittorrent torrent,
 *  which keeps seeding) is `skipped_seeding` for them. */
const SOURCE_REMOVING_CLASSES: ReadonlySet<QueueCleanupActionClass> = new Set(['bad_release', 'leftover']);

/** D-20 — the source classes the loop guard covers: a removal after which the source searches again, so the same
 *  target can come back stuck. A leftover is never re-grabbed. */
const SOURCE_LOOP_GUARDED_CLASSES: ReadonlySet<QueueCleanupActionClass> = new Set(['bad_release']);

/** D-20 — the loop guard's K on the suite sources: a book format or volume the janitor already removed on this many
 *  earlier downloads is held (`skipped_loop`). The owner-approved budget of D-13, applied to every source. */
export const QUEUE_CLEANUP_SOURCE_LOOP_LIMIT = QUEUE_CLEANUP_LOOP_LIMIT;

/** D-20 — what the loop guard and the fail-loop signal key a source item on: its string reference (LazyLibrarian's
 *  book format), else its target (Kapowarr's volume). Null: the item cannot loop through the janitor. */
function sourceLoopKey(item: { itemRef: string | null; targetId: number | null }): string | null {
  if (item.itemRef !== null) return `ref:${item.itemRef}`;
  if (item.targetId !== null) return `target:${item.targetId}`;
  return null;
}

/** D-15 — the janitor's first sighting of each download IN EACH CLASS (its earliest row of that class), the age rail's
 *  fallback for a source that gives no timestamp (Kapowarr): how long the download has been stuck the way it is now,
 *  not how long it was in flight before. Keyed `<downloadId>\u0000<class>`. */
async function firstSightings(
  db: ReturnType<typeof resolveDb>,
  instance: QueueCleanupInstance,
  downloadIds: string[],
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (downloadIds.length === 0) return out;
  const rows = await db
    .select({
      downloadId: arrQueueCleanupActions.downloadId,
      actionClass: arrQueueCleanupActions.actionClass,
      first: sql<Date>`min(${arrQueueCleanupActions.createdAt})`,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(eq(arrQueueCleanupActions.instance, instance), inArray(arrQueueCleanupActions.downloadId, downloadIds)),
    )
    .groupBy(arrQueueCleanupActions.downloadId, arrQueueCleanupActions.actionClass);
  for (const r of rows) {
    if (r.downloadId !== null && r.first) out.set(`${r.downloadId}\u0000${r.actionClass}`, new Date(r.first));
  }
  return out;
}

/** D-20 — for each loop key, the earlier downloads the janitor removed since `since` (removals that landed, `outcome:
 *  'done'`; the window is QUEUE_CLEANUP_LOOP_WINDOW_MS, D-23 rule 7). */
async function priorSourceRemovals(
  db: ReturnType<typeof resolveDb>,
  instance: QueueCleanupInstance,
  keys: string[],
  since: Date,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const refs = keys.filter((k) => k.startsWith('ref:')).map((k) => k.slice(4));
  const targets = keys.filter((k) => k.startsWith('target:')).map((k) => Number(k.slice(7)));
  if (refs.length === 0 && targets.length === 0) return out;
  const match = [
    ...(refs.length > 0 ? [inArray(arrQueueCleanupActions.itemRef, refs)] : []),
    ...(targets.length > 0 ? [inArray(arrQueueCleanupActions.targetId, targets)] : []),
  ];
  const rows = await db
    .select({
      itemRef: arrQueueCleanupActions.itemRef,
      targetId: arrQueueCleanupActions.targetId,
      downloadId: arrQueueCleanupActions.downloadId,
      createdAt: arrQueueCleanupActions.createdAt,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        eq(arrQueueCleanupActions.outcome, 'done'),
        inArray(arrQueueCleanupActions.action, ['removed_blocklisted', 'blocklisted_searched']),
        or(...match),
        gte(arrQueueCleanupActions.createdAt, since),
      ),
    );
  for (const r of rows) {
    const key = sourceLoopKey({ itemRef: r.itemRef, targetId: r.targetId });
    if (key === null) continue;
    const downloads = out.get(key) ?? new Set<string>();
    downloads.add(nonEmpty(r.downloadId) ?? `run:${r.createdAt.toISOString()}`);
    out.set(key, downloads);
  }
  return out;
}

/** D-21 — how far back the loop signals look for the instance's previous run. A previous run older than this reads as
 *  none, so every loop then logs as new; the bound keeps the read on the newest rows. */
const LOOP_STATE_LOOKBACK_MS = 48 * 60 * 60 * 1000;

/** D-21 — the loops an instance was in on its previous run: the `fail_loop` item references, and the downloads held as
 *  `skipped_loop` (keyed by `heldLoopKey`). */
interface PreviousRunLoops {
  failLoops: Set<string>;
  held: Set<string>;
}

/** D-21 — what a held download is keyed on from run to run: its download id, else its item reference. Null: it cannot
 *  be matched to an earlier run, so it always logs. */
function heldLoopKey(item: { downloadId: string | null; itemRef: string | null }): string | null {
  return nonEmpty(item.downloadId) ?? nonEmpty(item.itemRef);
}

/**
 * D-21 — the loops the instance was already in on its previous run: its latest earlier rows (one run writes all of its
 * rows with the same `now`), looked for within LOOP_STATE_LOOKBACK_MS. A loop that is not in them is new (first seen,
 * or back after it cleared) and logs `[queue-cleanup] loop_detected`; a loop that is in them is standing, and only the
 * digest shows it. A run that could not read the instance wrote no rows for it, so it is not a state change either.
 */
async function previousRunLoops(
  db: ReturnType<typeof resolveDb>,
  instance: QueueCleanupInstance,
  now: Date,
): Promise<PreviousRunLoops> {
  const out: PreviousRunLoops = { failLoops: new Set(), held: new Set() };
  const [latest] = await db
    .select({ createdAt: arrQueueCleanupActions.createdAt })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        lt(arrQueueCleanupActions.createdAt, now),
        gte(arrQueueCleanupActions.createdAt, new Date(now.getTime() - LOOP_STATE_LOOKBACK_MS)),
      ),
    )
    .orderBy(desc(arrQueueCleanupActions.createdAt))
    .limit(1);
  if (!latest) return out;
  // The 1 ms window takes the whole run whatever precision the column keeps beyond the millisecond.
  const at = latest.createdAt;
  const rows = await db
    .select({
      itemRef: arrQueueCleanupActions.itemRef,
      downloadId: arrQueueCleanupActions.downloadId,
      actionClass: arrQueueCleanupActions.actionClass,
      action: arrQueueCleanupActions.action,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        gte(arrQueueCleanupActions.createdAt, at),
        lt(arrQueueCleanupActions.createdAt, new Date(at.getTime() + 1)),
        or(eq(arrQueueCleanupActions.actionClass, 'fail_loop'), eq(arrQueueCleanupActions.action, 'skipped_loop')),
      ),
    );
  for (const r of rows) {
    if (r.actionClass === 'fail_loop' && r.itemRef !== null) out.failLoops.add(r.itemRef);
    if (r.action === 'skipped_loop') {
      const key = heldLoopKey(r);
      if (key !== null) out.held.add(key);
    }
  }
  return out;
}

/** D-21 — `previousRunLoops`, read at most once per instance per run and only when there is a loop to log. A failed
 *  read logs every loop as new that run (an alert may repeat once; it is never lost). */
function previousRunLoopsOnce(
  db: ReturnType<typeof resolveDb>,
  instance: QueueCleanupInstance,
  now: Date,
  logger: QueueCleanupLogger | undefined,
): () => Promise<PreviousRunLoops> {
  let read: Promise<PreviousRunLoops> | null = null;
  return () =>
    (read ??= previousRunLoops(db, instance, now).catch((err: unknown) => {
      logger?.warn?.('queue-cleanup: loop-state read failed, every loop logs as new this run', {
        instance,
        error: errMsg(err),
      });
      return { failLoops: new Set<string>(), held: new Set<string>() };
    }));
}

/** One source item's own verdict, before its download is considered (D-15). */
interface SourceVerdict {
  item: QueueCleanupSourceItem;
  actionClass: QueueCleanupActionClass;
  mode: QueueCleanupMode;
  young: boolean;
  /** The class removes the download, but the download must keep seeding (D-15). */
  seeding: boolean;
  wants: QueueCleanupEnforceableClass | null;
  loop: boolean;
  priorRemovals: number;
}

/**
 * D-15 — one janitor pass over ONE suite source, through its adapter, with every ADR-083 rail: the class×instance
 * cells; the age rail (a class with a cell on the instance, census included, so the census shows what would happen;
 * the source's own time, else the janitor's first sighting); the per-run cap; one action per download (D-11: records
 * sharing a downloadId act once or not at all, `skipped_mixed`); retry escalation by prior runs; a removing class on a
 * download that must keep seeding is `skipped_seeding`; the loop guard (D-20) and the loop signals. Report-only
 * classes (`unknown`, `fail_loop`) are always `none`. Rows go to `rows`; the caller inserts them with the *arr rows.
 * Never throws for a source failure: an unreadable source reports `read: false`.
 */
async function evaluateSourceInstance(input: {
  db: ReturnType<typeof resolveDb>;
  adapter: QueueCleanupSourceAdapter;
  config: ArrQueueCleanupConfig;
  now: Date;
  logger?: QueueCleanupLogger;
  rows: ArrQueueCleanupActionInsert[];
}): Promise<QueueCleanupInstanceReport> {
  const { db, adapter, config, now, logger } = input;
  const instance = adapter.instance;
  const report: QueueCleanupInstanceReport = {
    instance,
    read: false,
    itemsObserved: 0,
    actionsTaken: 0,
    covered: 0,
    errors: 0,
    byClass: emptyByClass(),
  };
  let items: QueueCleanupSourceItem[];
  try {
    items = await adapter.observe({ logger });
  } catch (err) {
    report.readError = errMsg(err);
    logger?.warn?.('queue-cleanup: queue read failed', { instance, error: report.readError });
    return report;
  }
  report.read = true;

  const minAgeMs = config.minItemAgeHours * 60 * 60 * 1000;
  const cellClasses = QUEUE_CLEANUP_INSTANCE_CLASSES[instance];
  const hasCell = (c: QueueCleanupActionClass): c is QueueCleanupEnforceableClass =>
    isEnforceableQueueCleanupClass(c) && cellClasses.includes(c);

  // 1. Each item's own verdict. The first-sighting fallback is read only for items a cell could act on.
  const firstSeen = await firstSightings(db, instance, [
    ...new Set(
      items
        .filter((i) => i.addedAt === null && hasCell(i.actionClass))
        .map((i) => nonEmpty(i.downloadId))
        .filter((id): id is string => id !== null),
    ),
  ]);
  const verdicts = new Map<QueueCleanupSourceItem, SourceVerdict>();
  const priorRuns = new Map<string, Promise<number>>();
  for (const item of items) {
    let actionClass = item.actionClass;
    // Escalation: a download still retry_import after `retryEscalateRuns` prior runs is handled as bad_release.
    if (actionClass === 'retry_import' && nonEmpty(item.downloadId) !== null) {
      const id = nonEmpty(item.downloadId)!;
      let prior = priorRuns.get(id);
      if (!prior) {
        prior = priorRetryImportRuns(db, instance, id);
        priorRuns.set(id, prior);
      }
      if ((await prior) >= config.retryEscalateRuns && hasCell('bad_release')) actionClass = 'bad_release';
    }
    const mode = queueCleanupCellMode(config, instance, actionClass);
    const celled = hasCell(actionClass);
    const addedAt =
      item.addedAt ?? firstSeen.get(`${nonEmpty(item.downloadId) ?? ''}\u0000${item.actionClass}`) ?? null;
    const young =
      celled && config.minItemAgeHours > 0 && (addedAt === null || now.getTime() - addedAt.getTime() < minAgeMs);
    const seeding = celled && SOURCE_REMOVING_CLASSES.has(actionClass) && !item.removable;
    const wants = mode === 'enforce' && celled && !young && !seeding ? (actionClass as QueueCleanupEnforceableClass) : null;
    verdicts.set(item, { item, actionClass, mode, young, seeding, wants, loop: false, priorRemovals: 0 });
  }

  // 1b. The loop guard (D-20): a target the janitor already removed on QUEUE_CLEANUP_SOURCE_LOOP_LIMIT earlier
  //     downloads in the last 30 days (QUEUE_CLEANUP_LOOP_WINDOW_MS, D-23 rule 7) is held for a person. A failed read
  //     holds every candidate this run (fail safe).
  const loopCandidates = [...verdicts.values()].filter(
    (v) => v.wants !== null && SOURCE_LOOP_GUARDED_CLASSES.has(v.wants) && sourceLoopKey(v.item) !== null,
  );
  if (loopCandidates.length > 0) {
    try {
      const prior = await priorSourceRemovals(
        db,
        instance,
        [...new Set(loopCandidates.map((v) => sourceLoopKey(v.item)!))],
        new Date(now.getTime() - QUEUE_CLEANUP_LOOP_WINDOW_MS),
      );
      for (const v of loopCandidates) {
        const own = nonEmpty(v.item.downloadId);
        const earlier = [...(prior.get(sourceLoopKey(v.item)!) ?? [])].filter((d) => d !== own).length;
        if (earlier >= QUEUE_CLEANUP_SOURCE_LOOP_LIMIT) {
          v.loop = true;
          v.priorRemovals = earlier;
          v.wants = null;
        }
      }
    } catch (err) {
      for (const v of loopCandidates) v.wants = null;
      logger?.warn?.('queue-cleanup: loop-guard read failed, removals not acted on this run', {
        instance,
        error: errMsg(err),
      });
    }
  }

  // 2. One decision per download (D-11), in first-seen order — the cap is spent per download.
  const results = new Map<QueueCleanupSourceItem, RecordResult>();
  let actionsTaken = 0;
  let retryCommandRan = false;
  const searchedDownloads: QueueCleanupSourceItem[][] = [];
  /** The downloads the loop guard held this run, logged after the loop only when new (D-21). */
  const heldDownloads: Array<{ key: string | null; meta: Record<string, unknown> }> = [];
  const previousLoops = previousRunLoopsOnce(db, instance, now, logger);
  for (const group of groupQueueRecordsByDownload(items)) {
    const members = group.map((item) => verdicts.get(item)!);
    const wanted = members[0]!.wants;
    const setAll = (r: RecordResult) => {
      for (const m of members) results.set(m.item, r);
    };

    if (wanted === null || members.some((m) => m.wants !== wanted)) {
      const mixed = members.some((m) => m.wants !== null);
      for (const m of members) {
        results.set(
          m.item,
          m.young
            ? result('skipped_young')
            : m.loop
              ? result('skipped_loop')
              : m.seeding
                ? result('skipped_seeding')
                : m.wants
                  ? result('skipped_mixed')
                  : result('none'),
        );
      }
      const looping = members.filter((m) => m.loop);
      if (looping.length > 0) {
        heldDownloads.push({
          key: heldLoopKey(members[0]!.item),
          meta: {
            kind: 'skipped_loop',
            instance,
            downloadId: members[0]!.item.downloadId,
            title: members[0]!.item.title,
            itemRef: looping[0]!.item.itemRef,
            targetIds: distinctIds(looping.map((m) => m.item.targetId)),
            priorRemovals: Math.max(...looping.map((m) => m.priorRemovals)),
          },
        });
      }
      if (mixed) {
        logger?.warn?.('queue-cleanup: mixed download left alone', {
          instance,
          downloadId: members[0]!.item.downloadId,
          records: members.length,
          classes: [...new Set(members.map((m) => m.actionClass))],
        });
      }
      continue;
    }

    if (wanted === 'retry_import') {
      if (retryCommandRan) {
        setAll(result('retried_import', 'done'));
        report.covered += members.length;
      } else if (actionsTaken >= config.maxActionsPerRun) {
        setAll(result('skipped_cap'));
      } else {
        actionsTaken += 1;
        try {
          if (!adapter.retryImports) throw new Error(`${instance} has no retry verb`);
          await adapter.retryImports();
          retryCommandRan = true;
          setAll(result('retried_import', 'done'));
        } catch (err) {
          setAll(result('none', 'error', errMsg(err)));
          report.errors += 1;
        }
        report.covered += members.length - 1;
      }
      continue;
    }

    if (wanted !== 'bad_release' && wanted !== 'leftover') {
      // A class the source path does not carry out (never reached: the source cells are retry_import, bad_release
      // and leftover). Fail safe: observe only.
      setAll(result('none'));
      continue;
    }
    if (actionsTaken >= config.maxActionsPerRun) {
      setAll(result('skipped_cap'));
      continue;
    }
    actionsTaken += 1;
    report.covered += members.length - 1;
    const memberItems = members.map((m) => m.item);
    try {
      const done = await adapter.act(wanted, memberItems);
      if (wanted === 'leftover') {
        setAll(result('removed_leftover', 'done'));
        continue;
      }
      const searched = new Set(done.searched);
      if (searched.size > 0) searchedDownloads.push(memberItems.filter((i) => searched.has(i)));
      if (done.followUpError !== undefined) {
        setAll(result('removed_blocklisted', 'error', done.followUpError));
        report.errors += 1;
      } else {
        for (const m of members) {
          results.set(m.item, result(searched.has(m.item) ? 'blocklisted_searched' : 'removed_blocklisted', 'done'));
        }
      }
    } catch (err) {
      if (err instanceof QueueCleanupItemGoneError) {
        setAll(result('skipped_gone'));
        logger?.warn?.('queue-cleanup: removal found the download already gone', {
          instance,
          downloadId: members[0]!.item.downloadId,
        });
      } else {
        setAll(result('none', 'error', errMsg(err)));
        report.errors += 1;
      }
    }
  }

  // 2a. The held-download signal (D-13, D-20, D-21): a download the loop guard holds logs when it is new this run, not
  //     on every run it stays held (the digest lists the standing ones).
  if (heldDownloads.length > 0) {
    const previous = await previousLoops();
    for (const held of heldDownloads) {
      if (held.key !== null && previous.held.has(held.key)) continue;
      logger?.warn?.(QUEUE_CLEANUP_LOOP_LOG, held.meta);
    }
  }

  // 2b. The repeat-search signal (D-13, D-20): a target this run searched that the janitor also searched on an
  //     earlier run within 7 days. Read-only; a failed read never fails the run.
  if (searchedDownloads.length > 0) {
    try {
      const prior = await priorSearchRuns(
        db,
        instance,
        distinctIds(searchedDownloads.flat().map((i) => i.targetId)),
        new Date(now.getTime() - REPEAT_SEARCH_WINDOW_MS),
      );
      for (const searched of searchedDownloads) {
        const repeats = distinctIds(searched.map((i) => i.targetId))
          .filter((id) => (prior.get(id) ?? 0) >= 1)
          .map((targetId) => ({ targetId, searches7d: (prior.get(targetId) ?? 0) + 1 }));
        if (repeats.length === 0) continue;
        logger?.warn?.(QUEUE_CLEANUP_LOOP_LOG, {
          kind: 'repeat_search',
          instance,
          downloadId: searched[0]!.downloadId,
          title: searched[0]!.title,
          actionClass: verdicts.get(searched[0]!)!.actionClass,
          targets: repeats,
        });
      }
    } catch (err) {
      logger?.warn?.('queue-cleanup: repeat-search read failed', { instance, error: errMsg(err) });
    }
  }

  // 2c. The fail-loop signal (D-20, D-21): a source's own grab-fail loop (report only) logs when it is new: first seen,
  //     or back after a run without it. A standing loop does not log again, however its count grows; the digest
  //     lists it.
  const loops = items.filter((i) => i.actionClass === 'fail_loop' && i.itemRef !== null);
  if (loops.length > 0) {
    const previous = await previousLoops();
    for (const item of loops) {
      if (previous.failLoops.has(item.itemRef!)) continue;
      logger?.warn?.(QUEUE_CLEANUP_LOOP_LOG, {
        kind: 'fail_loop',
        instance,
        itemRef: item.itemRef,
        title: item.title,
        attempts: item.attempts,
        reason: item.reason,
      });
    }
  }

  // 3. One row per item, in observed order.
  for (const item of items) {
    const v = verdicts.get(item)!;
    const r = results.get(item)!;
    input.rows.push({
      instance,
      queueItemId: item.queueItemId,
      itemRef: item.itemRef,
      downloadId: item.downloadId,
      title: item.title,
      targetId: item.targetId,
      attempts: item.attempts,
      actionClass: v.actionClass,
      mode: v.mode,
      action: r.action,
      outcome: r.outcome,
      reason: item.reason,
      error: r.error,
      createdAt: now,
    });
    report.itemsObserved += 1;
    report.byClass[v.actionClass].observed += 1;
    if (r.outcome === 'done') report.byClass[v.actionClass].enforced += 1;
  }
  report.actionsTaken = actionsTaken;
  logger?.info?.('queue-cleanup evaluated', {
    instance,
    observed: report.itemsObserved,
    actionsTaken,
    covered: report.covered,
    errors: report.errors,
    byClass: report.byClass,
  });
  return report;
}

/** What one search command covered this run, per download (the repeat-search check, D-13). */
interface SearchedDownload {
  downloadId: string | null;
  title: string | null;
  actionClass: QueueCleanupActionClass;
  targetIds: number[];
}

/** A download the loop guard held this run, logged after the instance's pass only when it is new (D-21). */
interface HeldDownload {
  key: string | null;
  meta: Record<string, unknown>;
}

/** D-24 — how far back each run reads the *arr's failed downloads. Missed hourly runs are covered; a failure older than
 *  this is left alone. Each failure is recorded once, so overlapping reads never search twice. */
const FAILED_RETRY_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** D-24 — the failure message the *arr records for a removal through its queue or history API: the janitor's own
 *  removals, a Fix, a person's. Never a failure the janitor retries (upstream `FailedDownloadService.MarkAsFailed`, the
 *  same text on all three *arrs). */
export const ARR_MANUAL_FAILURE_MESSAGE = 'Manually marked as failed';

/** D-24 — a failed download's key: its download and its target. */
const failureKey = (f: { downloadId: string | null; targetId: number | null }): string =>
  `${f.downloadId ?? ''}\u0000${f.targetId ?? ''}`;

/**
 * D-24 — the failures the janitor has already recorded for good: its retry rows (an *arr row with no queue item id,
 * class `bad_release`), except `skipped_cap` and `error` rows and those of a failure that waits for a Fix Run, which the next
 * run tries again. Keyed by `failureKey`.
 */
async function recordedFailures(
  db: ReturnType<typeof resolveDb>,
  instance: ArrKind,
  downloadIds: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (downloadIds.length === 0) return out;
  const rows = await db
    .select({ downloadId: arrQueueCleanupActions.downloadId, targetId: arrQueueCleanupActions.targetId })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        isNull(arrQueueCleanupActions.queueItemId),
        eq(arrQueueCleanupActions.actionClass, 'bad_release'),
        inArray(arrQueueCleanupActions.downloadId, downloadIds),
        ne(arrQueueCleanupActions.action, 'skipped_cap'),
        ne(arrQueueCleanupActions.outcome, 'error'),
        notWaitingForFixRun(),
      ),
    );
  for (const r of rows) out.add(failureKey(r));
  return out;
}

/** The row for a failed download, or a left out episode, that is not searched for `reason`. With FIX_RUN_WAIT_REASON it is not recorded as handled. */
const notSearchedRow = (instance: ArrKind, mode: QueueCleanupMode, targetId: number, of: { downloadId: string | null; title: string | null }, reason: string): ArrQueueCleanupActionInsert => ({
  instance,
  queueItemId: null,
  downloadId: of.downloadId,
  title: of.title,
  targetId,
  actionClass: 'bad_release',
  mode,
  action: 'none',
  outcome: 'observed',
  reason,
});

/**
 * DESIGN-046 D-29 rule 4 — the episodes that a search of their whole show left out while a run held them, as failures of the
 * download it was for. Known by their waiting rows, once the run has ended. Not those that Sonarr itself recorded as failed;
 * the janitor's own removal of that download is no such record.
 */
async function leftOutForFixRuns(
  db: ReturnType<typeof resolveDb>,
  instance: ArrKind,
  ended: ReadonlyArray<Pick<FixRunHold, 'seriesId' | 'episodeIds' | 'openedAt' | 'endedAt'>>,
  known: readonly QueueCleanupFailedDownload[],
): Promise<QueueCleanupFailedDownload[]> {
  if (ended.length === 0) return [];
  const keys = new Set(known.filter((f) => f.message !== ARR_MANUAL_FAILURE_MESSAGE).map(failureKey));
  const rows = await db
    .select()
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.instance, instance),
        isNull(arrQueueCleanupActions.queueItemId),
        eq(arrQueueCleanupActions.reason, FIX_RUN_WAIT_REASON),
        inArray(arrQueueCleanupActions.targetId, [...new Set(ended.flatMap((h) => [...h.episodeIds]))]),
        gte(arrQueueCleanupActions.createdAt, new Date(Math.min(...ended.map((h) => h.openedAt.getTime())))),
      ),
    );
  return rows.flatMap((r) => {
    const hold = ended.find((h) => h.episodeIds.has(r.targetId!) && r.createdAt >= h.openedAt && r.createdAt <= h.endedAt!);
    if (!hold || r.downloadId === null || keys.has(failureKey(r))) return [];
    return [{ historyId: 0, downloadId: r.downloadId, title: r.title, failedAt: r.createdAt, message: null, targetId: r.targetId!, parentId: hold.seriesId, regrabbed: false, onlyIfMissing: true as const }];
  });
}

/** D-24 — what the failed-download retry did on one instance this run. */
interface FailedRetryOutcome {
  rows: ArrQueueCleanupActionInsert[];
  /** Search commands sent (each counts against maxActionsPerRun). */
  actionsTaken: number;
  errors: number;
  enforced: number;
  held: HeldDownload[];
  searched: SearchedDownload[];
}

/**
 * D-24 (ADR-098, owner ruling 2026-10-03) — the failed-download retry: the janitor, not the *arr, searches again after
 * a Sonarr or Radarr download fails, once per failure and within the loop guard's budget.
 *
 * It reads the *arr's `downloadFailed` history of the last FAILED_RETRY_LOOKBACK_MS and leaves out: a removal through
 * the *arr's API (`Manually marked as failed`: the janitor's own removals search by themselves, a Fix searches by
 * itself, and a person chose), a failure already recorded, and a failure whose download is still in the queue (the
 * queue path removes it first; the next run retries it). Each failure left gets one row in class `bad_release` (its
 * cell decides census or enforce) with no queue item id. Nothing is searched while the cell is census or while the
 * *arr's own Redownload Failed is on (the *arr searched already): `none`. Otherwise, per download (D-11), a target that
 * was grabbed again since, has another download in the queue, or was searched this run is `none`; an unmonitored one is
 * `none`; one the janitor already tried on QUEUE_CLEANUP_LOOP_LIMIT earlier downloads is `skipped_loop`; the rest get
 * ONE search command (`blocklisted_searched`: the *arr blocklisted the release when it failed), which costs the per-run
 * cap once (`skipped_cap` when it is spent). A failure of an episode that an open Fix Run holds waits (`none`, with the
 * reason, one row a run) and is retried after that run has ended, however old it is by then, unless the run has replaced that
 * file and it is still there (DESIGN-055 D-16); on the run's spare episode only while it has no file. So is an episode that a whole-show search left out for the run (`leftOutForFixRuns`). A failed read writes nothing and the next run tries again; a failed
 * monitored check or search is `none` with outcome `error`, also tried again.
 */
async function retryFailedDownloads(ctx: {
  db: ReturnType<typeof resolveDb>;
  instance: ArrKind;
  source: QueueCleanupFailedDownloadSource;
  mode: QueueCleanupMode;
  now: Date;
  /** Action slots left this run (maxActionsPerRun minus the queue path's). */
  slots: number;
  /** Queue records still in the queue after this run's removals. */
  queued: Array<{ downloadId: string | null; targetId: number | null }>;
  /** Targets searched this run (the queue path's, then this pass's): never searched twice in one run. */
  searchedTargets: Set<number>;
  /** The Fix Runs that are open or ended within the lookback (Sonarr). */
  holds: readonly FixRunHold[];
  /** The episodes of a show that have a file. Null: Sonarr did not say. */
  filledIn: (seriesId: number) => Promise<ReadonlySet<number> | null>;
  logger?: QueueCleanupLogger;
}): Promise<FailedRetryOutcome> {
  const { db, instance, source, mode, now } = ctx;
  const out: FailedRetryOutcome = { rows: [], actionsTaken: 0, errors: 0, enforced: 0, held: [], searched: [] };
  const warn = (msg: string, err: unknown) =>
    ctx.logger?.warn?.(`queue-cleanup: ${msg}, failed downloads not retried this run`, { instance, error: errMsg(err) });

  // A failure that waited for a Fix Run may be older than the lookback when that run ends.
  const since = now.getTime() - FAILED_RETRY_LOOKBACK_MS;
  const ended = ctx.holds.flatMap((h) => (h.endedAt === null ? [] : [{ ...h, from: h.openedAt.getTime() - FAILED_RETRY_LOOKBACK_MS, to: h.endedAt.getTime() }]));
  const mayHaveWaited = (f: QueueCleanupFailedDownload) =>
    ended.some((h) => h.seriesId === f.parentId && h.episodeIds.has(f.targetId) && f.failedAt.getTime() >= h.from && f.failedAt.getTime() <= h.to);
  let failures: QueueCleanupFailedDownload[];
  /** Ended runs, by the time a download was sent for: one that was still coming in at the end fails later. */
  let endedRuns: readonly FixRunHold[] = ctx.holds;
  const from = Math.min(since, ...ended.map((h) => h.from));
  // The history is read back to the end of every run that is asked about, so a grab that is not in it is from before that.
  const sentAt = (f: QueueCleanupFailedDownload) => (f.grabbedHistory ? new Date(Math.min(f.failedAt.getTime(), Date.parse(f.grabbedHistory.date))) : null);
  const sentBy = (f: QueueCleanupFailedDownload) => ({ seriesId: f.parentId, episodeId: f.targetId, at: sentAt(f) });
  const queuedDownloads = new Set(ctx.queued.map((q) => nonEmpty(q.downloadId)).filter((d) => d !== null));
  try {
    const own = new Set(ctx.holds.flatMap((h) => [...h.downloadIds]));
    failures = await source.failedSince(new Date(from), own);
    // Sent for more than a day ago. A run on that episode may have ended since, and longer ago than `holds` goes back.
    // Only for those that this pass has to decide on.
    let slow = instance === 'sonarr' ? failures.filter((f) => f.failedAt.getTime() >= since && (sentAt(f)?.getTime() ?? 0) <= since && f.downloadId !== null && f.message !== ARR_MANUAL_FAILURE_MESSAGE && !queuedDownloads.has(f.downloadId)) : [];
    if (slow.length > 0) {
      const closed = await recordedFailures(db, instance, [...new Set(slow.map((f) => f.downloadId!))]);
      slow = slow.filter((f) => !closed.has(failureKey(f)));
      const older = (await readFixRunHolds({ db, endedSince: new Date(now.getTime() - QUEUE_CLEANUP_LOOP_WINDOW_MS) })).filter(
        (h) => h.endedAt !== null && h.endedAt.getTime() <= since && slow.some((f) => f.parentId === h.seriesId && h.episodeIds.has(f.targetId)),
      );
      if (older.length > 0) {
        endedRuns = [...ctx.holds, ...older];
        const first = Math.min(...older.map((h) => h.endedAt!.getTime()));
        if (first < from) {
          failures = await source.failedSince(new Date(first), own).catch((err: unknown) => {
            // The others need no such old grab. One that is not found counts as sent for before the end.
            ctx.logger?.warn?.('queue-cleanup: longer history read failed, going on without it', { instance, error: errMsg(err) });
            return failures;
          });
        }
      }
    }
    failures = failures.filter((f) => f.failedAt.getTime() >= since || mayHaveWaited(f));
    // The old file can lie on the spare episode for staff, and the checked copy on the replaced one: a search that finds a better one would delete it.
    failures = failures.map((f) => (endedOnSince(endedRuns, 'staging', sentBy(f)) || endedOnSince(endedRuns, 'replaced', sentBy(f)) ? { ...f, onlyIfMissing: true as const } : f));
    // After those, so that a failure Sonarr has recorded itself is taken from there.
    failures.push(...(await leftOutForFixRuns(db, instance, ended, failures)));
  } catch (err) {
    warn('failed-download read failed', err);
    return out;
  }
  // One entry per (download, target), the newest record; removals through the *arr's API are not failures to retry.
  const byKey = new Map<string, QueueCleanupFailedDownload>();
  for (const f of failures) {
    if (f.downloadId === null || f.message === ARR_MANUAL_FAILURE_MESSAGE || f.failedAt > now) continue;
    const seen = byKey.get(failureKey(f));
    if (!seen || seen.failedAt < f.failedAt) byKey.set(failureKey(f), f);
  }
  if (byKey.size === 0) return out;

  const queuedTargets = new Set(distinctIds(ctx.queued.map((q) => q.targetId)));
  let recorded: Set<string>;
  try {
    recorded = await recordedFailures(db, instance, [...new Set([...byKey.values()].map((f) => f.downloadId!))]);
  } catch (err) {
    warn('failed-download record read failed', err);
    return out;
  }
  const fresh = [...byKey.values()]
    .filter((f) => !recorded.has(failureKey(f)) && !queuedDownloads.has(f.downloadId!))
    .sort((a, b) => a.failedAt.getTime() - b.failedAt.getTime() || a.historyId - b.historyId);
  if (fresh.length === 0) return out;

  // D-055 P4 decision 39: a verified replacement owns its actual GRAB download, even when Sonarr reparses
  // its failure onto other episode numbers. The hold records the configured mode and spends no search budget.
  // DESIGN-055 D-16: the same for a Fix Run's download, open or ended. Sonarr records the failure on the Staging
  // Episode, so a search here would fetch an episode nobody asked for.
  let ownedHolds: Map<string, string>;
  let fixRunDownloads: FixRunDownload[];
  try {
    fixRunDownloads =
      instance === 'sonarr' ? await readFixRunDownloads({ db, downloadIds: fresh.map((f) => f.downloadId) }) : [];
    ownedHolds =
      instance === 'sonarr'
        ? await deferredWrongContentFailures({ db, failures: fresh })
        : new Map();
  } catch (err) {
    warn('replacement ownership read failed', err);
    return out;
  }
  const heldShows = showsHeldByFixRuns(ctx.holds);
  // A run that ended as completed put a checked copy there after this was sent for. A search could replace it by an unchecked
  // one, for as long as the episode has a file.
  const replaced = fresh.filter((f) => endedOnSince(endedRuns, 'replaced', sentBy(f)));
  const filled = new Map<number, ReadonlySet<number> | null>();
  for (const seriesId of distinctIds(replaced.map((f) => f.parentId))) filled.set(seriesId, await ctx.filledIn(seriesId));
  const unsure = new Set(replaced.filter((f) => !filled.get(f.parentId)));
  const replacedSince = (f: QueueCleanupFailedDownload) => replaced.includes(f) && filled.get(f.parentId)?.has(f.targetId);
  const retryable = fresh.filter((f) => {
    const holdReason = isFixRunFailure(fixRunDownloads, { downloadId: f.downloadId, seriesId: f.parentId })
      ? FIX_RUN_HOLD_REASON
      : (ownedHolds.get(`${f.downloadId ?? ''}\u0000${f.parentId}`) ?? (heldShows.get(f.parentId)?.episodeIds.has(f.targetId) ? FIX_RUN_WAIT_REASON : replacedSince(f) ? FIX_RUN_DONE_REASON : undefined));
    // Not known whether it has a file: the next pass asks again.
    if (!holdReason) return !unsure.has(f);
    out.rows.push(notSearchedRow(instance, mode, f.targetId, f, holdReason));
    return false;
  });
  if (retryable.length === 0) return out;

  let arrRetries: boolean;
  try {
    arrRetries = await source.redownloadFailed();
  } catch (err) {
    warn('Redownload Failed read failed', err);
    return out;
  }
  const acting = mode === 'enforce' && !arrRetries;
  let prior = new Map<number, Set<string>>();
  if (acting) {
    try {
      prior = await priorJanitorTries(
        db,
        instance,
        distinctIds(retryable.map((f) => f.targetId)),
        new Date(now.getTime() - QUEUE_CLEANUP_LOOP_WINDOW_MS),
      );
    } catch (err) {
      warn('loop-guard read failed', err);
      return out;
    }
  }

  for (const group of groupQueueRecordsByDownload(retryable)) {
    const results = new Map<QueueCleanupFailedDownload, RecordResult>();
    for (const f of group) results.set(f, result('none'));
    let open = acting
      ? group.filter((f) => !f.regrabbed && !queuedTargets.has(f.targetId) && !ctx.searchedTargets.has(f.targetId))
      : [];
    if (open.length > 0) {
      try {
        const monitored = new Set(await source.monitored(open));
        open = open.filter((f) => monitored.has(f));
      } catch (err) {
        for (const f of open) results.set(f, result('none', 'error', errMsg(err)));
        out.errors += 1;
        open = [];
      }
    }
    const held = open.filter((f) => earlierTries(prior, f.targetId, f.downloadId) >= QUEUE_CLEANUP_LOOP_LIMIT);
    for (const f of held) results.set(f, result('skipped_loop'));
    if (held.length > 0) {
      out.held.push({
        key: heldLoopKey({ downloadId: group[0]!.downloadId, itemRef: null }),
        meta: {
          kind: 'skipped_loop',
          instance,
          downloadId: group[0]!.downloadId,
          title: group[0]!.title,
          targetIds: distinctIds(held.map((f) => f.targetId)),
          priorRemovals: Math.max(...held.map((f) => earlierTries(prior, f.targetId, f.downloadId))),
        },
      });
    }
    const toSearch = open.filter((f) => !held.includes(f));
    if (toSearch.length > 0) {
      if (out.actionsTaken >= ctx.slots) {
        for (const f of toSearch) results.set(f, result('skipped_cap'));
      } else {
        out.actionsTaken += 1;
        try {
          await source.search(toSearch);
          for (const f of toSearch) {
            results.set(f, result('blocklisted_searched', 'done'));
            ctx.searchedTargets.add(f.targetId);
          }
          out.searched.push({
            downloadId: toSearch[0]!.downloadId,
            title: toSearch[0]!.title,
            actionClass: 'bad_release',
            targetIds: distinctIds(toSearch.map((f) => f.targetId)),
          });
        } catch (err) {
          for (const f of toSearch) results.set(f, result('none', 'error', errMsg(err)));
          out.errors += 1;
        }
      }
    }
    for (const f of group) {
      const r = results.get(f)!;
      if (r.outcome === 'done') out.enforced += 1;
      out.rows.push({
        instance,
        queueItemId: null,
        downloadId: f.downloadId,
        title: f.title,
        targetId: f.targetId,
        actionClass: 'bad_release',
        mode,
        action: r.action,
        outcome: r.outcome,
        reason: f.message ? truncate(f.message) : null,
        error: r.error,
        createdAt: now,
      });
    }
  }
  ctx.logger?.info?.('queue-cleanup failed downloads', {
    instance,
    failures: fresh.length,
    arrRetries,
    searched: out.searched.length,
    held: out.held.length,
    errors: out.errors,
  });
  return out;
}

/**
 * Run one janitor pass over Sonarr/Radarr/Lidarr, then (ADR-095, D-15) over every suite source the bundle carries
 * (LazyLibrarian, Kapowarr) through its adapter, with the same rails. Census rows are written ALWAYS (one per queue record — the
 * observation of record); enforce actions fire ONLY where the class×instance cell is `enforce`, behind the
 * rails (D-04): per-instance per-run cap `maxActionsPerRun`; `minItemAgeHours` before any action; a monitored
 * target check before a bad_release re-search; retry escalation via the persisted action-row lookback (counted
 * in runs); ProcessMonitoredDownloads at most once per instance per run; a failed *arr write → outcome 'error'
 * (logged, counts against the cap) + continue. `unknown` is NEVER acted on. `manual_match` acts only on Lidarr,
 * where its cell is enforced (D-13): remove + blocklist, then an album search only for a monitored album still
 * missing tracks. The loop guard (D-13, D-23) holds a target the janitor already tried on QUEUE_CLEANUP_LOOP_LIMIT
 * earlier downloads in any searching class (`skipped_loop`), and every loop event is one `[queue-cleanup] loop_detected`
 * log line. A target is searched at most once per run, and never for a failure the *arr took itself (D-23). Then, on
 * Sonarr and Radarr, the failed-download retry (ADR-098, D-24) searches once after each failed download the *arr
 * recorded, under the instance's bad_release cell, within the same budget. On Sonarr and Radarr a download blocked only
 * by an identity rejection gets the Import Check (D-27, at most IMPORT_CHECK_MAX_PER_RUN per run): `importable` is
 * imported through ONE ManualImport where its cell is enforced (age rail, cap, a loop guard on its own imports), and
 * `title_mismatch` is report only.
 *
 * The janitor acts once per DOWNLOAD, not once per record (D-11): records sharing a downloadId (a season pack's
 * episodes) get one call, which costs the cap once, and every one of them records that call's result; a
 * download whose records do not all qualify for the same action is left alone (`skipped_mixed`); a removal
 * the *arr answers with 404 is `skipped_gone`, not an error. The table is the single writer's whole audit
 * trail — no permission_audit / ledger coupling (append-only). Never throws for a per-instance failure.
 */
export async function evaluateQueueCleanup(given: {
  db?: DbClient;
  clients: QueueCleanupClients;
  config: ArrQueueCleanupConfig;
  now?: Date;
  logger?: QueueCleanupLogger;
}): Promise<QueueCleanupReport> {
  const input = { ...given, logger: given.logger && readableLogger(given.logger) };
  const db = resolveDb(input.db);
  const now = input.now ?? new Date();
  const { config } = input;
  const minAgeMs = config.minItemAgeHours * 60 * 60 * 1000;
  const rows: ArrQueueCleanupActionInsert[] = [];
  const instances: QueueCleanupInstanceReport[] = [];
  let anyRead = false;

  for (const instance of ARR_KINDS) {
    const client = input.clients[instance];
    const report: QueueCleanupInstanceReport = {
      instance,
      read: false,
      itemsObserved: 0,
      actionsTaken: 0,
      covered: 0,
      errors: 0,
      waiting: 0,
      byClass: emptyByClass(),
    };

    // D-14 — the janitor release block's upkeep (drift, expiry), whatever the cells say; never fails the run.
    if (JANITOR_BLOCK_KINDS.includes(instance) && client.releaseProfiles) {
      await reconcileJanitorReleaseBlockIfDue({
        db: input.db,
        instance,
        profiles: client.releaseProfiles,
        now,
        logger: input.logger,
      });
    }

    let items: QueueCleanupQueueItem[];
    // D-25: the records the *arr holds on its delay profile. Out of the census, but still IN the queue: the
    // failed-download retry must see them (a held replacement means the title is already being re-grabbed).
    let waiting: QueueCleanupQueueItem[] = [];
    try {
      const queue = await client.getQueueAll();
      // D-25: a record the *arr is holding on its delay profile is benign, so it leaves the census whole: no verdict,
      // no row, no group, no count under any class (and so never `unknown`). Only its count survives, below.
      waiting = queue.filter((qi) => classifyQueueItem(qi).class === 'waiting');
      items = queue.filter((qi) => !waiting.includes(qi));
      report.waiting = waiting.length;
    } catch (err) {
      report.readError = errMsg(err);
      input.logger?.warn?.('queue-cleanup: queue read failed', { instance, error: report.readError });
      instances.push(report);
      continue;
    }
    report.read = true;
    anyRead = true;

    // DESIGN-055 D-16: an open Fix Run's download is that run's to import or remove. No action, no Import Check, and no
    // search, whatever its class. Read after the queue, so a run that grabbed just now is seen.
    const fixRunDownloads = instance === 'sonarr' && items.length > 0 ? await readFixRunDownloads({ db }) : [];
    const heldByFixRun = new Set(
      items.filter((i) => isHeldByFixRun(fixRunDownloads, { ...i, seriesId: i.parentId })),
    );
    // Somebody else's download that names an episode a run holds waits whole until that run has ended: a removal would be
    // followed by a search for that episode, and an import would put an unchecked file on it.
    // Those that ended while a download was in the queue count for that download, however long ago that is.
    const lookback = now.getTime() - FAILED_RETRY_LOOKBACK_MS;
    const oldest = items.reduce((at, i) => Math.min(at, i.addedAt?.getTime() ?? at), lookback);
    const holds = instance === 'sonarr' ? await readFixRunHolds({ db, endedSince: new Date(oldest) }) : [];
    const filledHolds = await endedWhileFilled(client, holds, items, input.logger);
    /** From before the end of a run that replaced this episode's file, or that left one there for staff. Null: neither. */
    const settled = (i: QueueCleanupQueueItem, episodeId: number | null | undefined): string | null => {
      const of = { seriesId: i.parentId, episodeId, at: i.addedAt };
      return endedOnSince(filledHolds, 'replaced', of) ? FIX_RUN_DONE_REASON : endedOnSince(filledHolds, 'kept', of) ? FIX_RUN_KEPT_REASON : null;
    };
    /** The same for a whole download, by any of its records: Sonarr imports it whole. */
    const settledWhole = new Map<QueueCleanupQueueItem, string>();
    for (const group of filledHolds.length > 0 ? groupQueueRecordsByDownload(items) : []) {
      const reason = group.map((i) => settled(i, i.targetId)).find((x) => x !== null);
      if (reason) for (const i of group) settledWhole.set(i, reason);
    }
    const heldShows = showsHeldByFixRuns(holds);
    const heldIn = (i: QueueCleanupQueueItem): ReadonlySet<number> | undefined => (i.parentId == null ? undefined : heldShows.get(i.parentId)?.episodeIds);
    const waitsForFixRun = new Set(
      heldShows.size === 0
        ? []
        : groupQueueRecordsByDownload(items)
            .filter((g) => g.some((i) => i.targetId != null && heldIn(i)?.has(i.targetId)))
            .flat()
            .filter((i) => !heldByFixRun.has(i)),
    );

    // 1. Each record's own verdict: class (with escalation), the mode in effect, the age rail, and what it wants.
    const verdicts = new Map<QueueCleanupQueueItem, RecordVerdict>();
    const priorRuns = new Map<string, Promise<number>>();
    for (const item of items) {
      const classified = classifyQueueItem(item);
      if (classified.class === 'waiting') continue; // already left out at the read (D-25); narrows the type
      let actionClass: QueueCleanupActionClass = classified.class;

      // Escalation: a download still retry_import after `retryEscalateRuns` prior runs → bad_release handling.
      if (actionClass === 'retry_import' && item.downloadId) {
        let prior = priorRuns.get(item.downloadId);
        if (!prior) {
          prior = priorRetryImportRuns(db, instance, item.downloadId);
          priorRuns.set(item.downloadId, prior);
        }
        if ((await prior) >= config.retryEscalateRuns) actionClass = 'bad_release';
      }

      // `unknown` has no config cell and is never enforced; `manual_match` has a cell on Lidarr only (D-13); every
      // other class reads its instance cell. A missing cell reads as census.
      const mode = queueCleanupCellMode(config, instance, actionClass);
      const cellClass = mode === 'enforce' && isEnforceableQueueCleanupClass(actionClass) ? actionClass : null;
      // Conservative age rail: unknown age (no `added`) is treated as YOUNG so a possibly-fresh item is never
      // acted on. minItemAgeHours=0 disables the rail entirely. Real *arr records always carry `added`.
      const young =
        config.minItemAgeHours > 0 &&
        (item.addedAt === null || now.getTime() - item.addedAt.getTime() < minAgeMs);
      // D-23: a bad release the *arr is failing right now (`failedPending`) is its own handling's this run; the next
      // run sees it failed (removed without a search, the failed-download retry searches once) or gone.
      const pending = actionClass === 'bad_release' && arrFailureState(item) === 'pending';
      const held = heldByFixRun.has(item);
      const waits = waitsForFixRun.has(item);
      // Sonarr's import, started again, would put this copy over what a run has put or left there.
      const over = actionClass === 'retry_import' ? (settledWhole.get(item) ?? null) : null;
      const wants = !young && !pending && !held && !waits && !over ? cellClass : null;
      verdicts.set(item, {
        item,
        actionClass,
        mode,
        reason: held ? FIX_RUN_HOLD_REASON : waits ? FIX_RUN_WAIT_REASON : (over ?? classified.reason),
        young,
        wants,
        loop: false,
        priorRemovals: 0,
      });
    }

    // 1a. The Import Check (D-27, DESIGN-055 D-07), Sonarr and Radarr: a download blocked only by an identity rejection
    //     is checked once; `importable` or `title_mismatch` replaces `unknown` for all of its records.
    let importChecks = new Map<string, SonarrImportCheck | RadarrImportCheck>();
    try {
      const checkable = items.filter((i) => !heldByFixRun.has(i) && !waitsForFixRun.has(i));
      importChecks = await applyImportChecks({ instance, client, items: checkable, verdicts, config, now, logger: input.logger });
      // What the queue calls a download of a neighbour can hold a file for a held episode too.
      for (const item of holds.length > 0 ? checkable : []) {
        const check = importChecks.get(nonEmpty(item.downloadId) ?? '');
        if (!check || check.kind === 'radarr') continue;
        const files = check.files.flatMap((f) => f.episodeIds ?? []);
        const waits = files.some((id) => heldIn(item)?.has(id));
        const records = checkable.filter((i) => i.downloadId === item.downloadId).map((i) => i.targetId);
        const over = [...files, ...records].map((id) => settled(item, id)).find((r) => r !== null);
        if (!waits && !over) continue;
        const v = verdicts.get(item)!;
        if (waits) waitsForFixRun.add(item);
        v.wants = null;
        v.reason = waits ? FIX_RUN_WAIT_REASON : over!;
      }
    } catch (err) {
      // Never the run's failure: each read already fails soft; this catches the unexpected. A download left `importable`
      // without its check is never imported (the enforce step finds no check and records an error).
      input.logger?.warn?.('queue-cleanup: import checks failed, blocked downloads stay as they are this run', {
        instance,
        error: errMsg(err),
      });
    }

    // 1b. The loop guard (D-13, D-23): a record whose target the janitor already tried on QUEUE_CLEANUP_LOOP_LIMIT
    //     earlier downloads in the last 30 days (QUEUE_CLEANUP_LOOP_WINDOW_MS), in any searching class, is held (`skipped_loop`), never removed or searched again, while
    //     the janitor would search it again: a manual_match album still monitored and missing tracks, a bad_release
    //     target still monitored. A target that would not be searched (imported since, unmonitored, a failure the
    //     *arr took itself) gets the removal and no search, so it cannot loop. A record with no target cannot loop
    //     through the janitor's guard: manual_match never searches it; bad_release falls back to the parent's search
    //     (D-11 rule 4), which no live record has needed since target_id landed.
    const loopCandidates = [...verdicts.values()].filter(
      (v) =>
        v.wants !== null &&
        ARR_SEARCHING_CLASSES.includes(v.wants) &&
        v.item.targetId != null &&
        !(v.wants === 'bad_release' && (arrFailureState(v.item) !== null || settled(v.item, v.item.targetId) === FIX_RUN_DONE_REASON)),
    );
    if (loopCandidates.length > 0) {
      try {
        const prior = await priorJanitorTries(
          db,
          instance,
          distinctIds(loopCandidates.map((v) => v.item.targetId)),
          new Date(now.getTime() - QUEUE_CLEANUP_LOOP_WINDOW_MS),
        );
        const over = loopCandidates
          .map((v) => ({ v, earlier: earlierTries(prior, v.item.targetId!, v.item.downloadId) }))
          .filter((x) => x.earlier >= QUEUE_CLEANUP_LOOP_LIMIT);
        if (over.length > 0) {
          // Which of these targets would be searched again? manual_match: monitored and still missing tracks (no
          // check on the instance ⇒ hold all); bad_release: monitored.
          const mm = over.filter((x) => x.v.wants === 'manual_match').map((x) => x.v.item);
          const br = over.filter((x) => x.v.wants === 'bad_release').map((x) => x.v.item);
          const searchable = new Set<QueueCleanupQueueItem>([
            ...(mm.length === 0 ? [] : client.missingMonitoredTargets ? await client.missingMonitoredTargets(mm) : mm),
            ...(br.length === 0 ? [] : await client.monitoredTargets(br)),
          ]);
          for (const { v, earlier } of over) {
            if (!searchable.has(v.item)) continue;
            v.loop = true;
            v.priorRemovals = earlier;
            v.wants = null;
          }
        }
      } catch (err) {
        // The guard cannot tell which targets loop (a failed history, album or episode read), so no download of a
        // searching class is acted on this run (fail safe); the census rows are still written.
        for (const v of loopCandidates) v.wants = null;
        input.logger?.warn?.('queue-cleanup: loop-guard read failed, searching classes not acted on this run', {
          instance,
          error: errMsg(err),
        });
      }
    }

    // 1c. The import loop guard (D-27): a download the janitor already imported on QUEUE_CLEANUP_LOOP_LIMIT earlier runs
    //     in the last 30 days and that is blocked again is held (`skipped_loop`), never imported again by the janitor
    //     until the oldest of those runs is 30 days old. A failed read imports nothing this run (fail safe).
    const importCandidates = [...verdicts.values()].filter((v) => v.wants === 'importable');
    if (importCandidates.length > 0) {
      try {
        const prior = await priorImportRuns(
          db,
          instance,
          [...new Set(importCandidates.map((v) => nonEmpty(v.item.downloadId)!))],
          new Date(now.getTime() - QUEUE_CLEANUP_LOOP_WINDOW_MS),
          now,
        );
        for (const v of importCandidates) {
          const runs = prior.get(nonEmpty(v.item.downloadId)!) ?? 0;
          if (runs < QUEUE_CLEANUP_LOOP_LIMIT) continue;
          v.loop = true;
          v.priorRemovals = runs;
          v.wants = null;
        }
      } catch (err) {
        for (const v of importCandidates) v.wants = null;
        input.logger?.warn?.('queue-cleanup: import loop-guard read failed, nothing imported this run', {
          instance,
          error: errMsg(err),
        });
      }
    }

    const selectedPartHolds =
      instance === 'sonarr' ? await selectedWrongContentQueueHolds({ db: input.db, items }) : new Set<string>();

    // 2. One decision per download (D-11), in first-seen queue order — the cap is spent per download.
    const results = new Map<QueueCleanupQueueItem, RecordResult>();
    /** The episodes that a search of their show leaves out for a Fix Run, one row each. */
    const leftOut: ArrQueueCleanupActionInsert[] = [];
    let actionsTaken = 0;
    let retryCommandRan = false;
    /** What each search command covered this run, per download (the repeat-search check, D-13). */
    const searchedDownloads: SearchedDownload[] = [];
    /** D-23: the targets searched this run. A target is searched at most once per run, whichever download asks. */
    const searchedTargets = new Set<number>();
    /** The downloads the loop guard held this run, logged after the loop only when new (D-21). */
    const heldDownloads: HeldDownload[] = [];

    for (const group of groupQueueRecordsByDownload(items)) {
      const members = group.map((item) => verdicts.get(item)!);
      const wanted = members[0]!.wants;
      const setAll = (r: RecordResult) => {
        for (const m of members) results.set(m.item, r);
      };
      if (members.some((m) => heldByFixRun.has(m.item) || waitsForFixRun.has(m.item))) {
        setAll(result('none'));
        continue;
      }
      if (
        members.some((m) => selectedPartHolds.has(`${m.item.downloadId}\u0000${m.item.parentId}\u0000${m.item.title}`))
      ) {
        for (const m of members) m.reason = WRONG_CONTENT_RETRY_HOLD;
        setAll(result('none'));
        continue;
      }

      // Nothing to enforce, or a mixed download: no call. A record that would have acted on its own records
      // `skipped_mixed`; the rest keep their own verdict (rule 3). A record held by the loop guard is
      // `skipped_loop`, and it holds the whole download like any other record the janitor would not touch (D-13).
      if (wanted === null || members.some((m) => m.wants !== wanted)) {
        const mixed = members.some((m) => m.wants !== null);
        for (const m of members) {
          results.set(
            m.item,
            m.young
              ? result('skipped_young')
              : m.loop
                ? result('skipped_loop')
                : m.wants
                  ? result('skipped_mixed')
                  : result('none'),
          );
        }
        const looping = members.filter((m) => m.loop);
        if (looping.length > 0) {
          const prior = Math.max(...looping.map((m) => m.priorRemovals));
          heldDownloads.push({
            key: heldLoopKey({ downloadId: members[0]!.item.downloadId, itemRef: null }),
            meta: {
              kind: 'skipped_loop',
              instance,
              downloadId: members[0]!.item.downloadId,
              title: members[0]!.item.title,
              targetIds: distinctIds(looping.map((m) => m.item.targetId)),
              // D-27: an import loop counts the runs that imported this download, not removals of the target.
              ...(looping[0]!.actionClass === 'importable'
                ? { actionClass: 'importable', priorImports: prior }
                : { priorRemovals: prior }),
            },
          });
        }
        if (mixed) {
          input.logger?.warn?.('queue-cleanup: mixed download left alone', {
            instance,
            downloadId: members[0]!.item.downloadId,
            records: members.length,
            classes: [...new Set(members.map((m) => m.actionClass))],
          });
        }
        continue;
      }

      const primary = members[0]!.item;
      if (wanted === 'retry_import') {
        if (retryCommandRan) {
          // The estate-wide command already ran this instance — the whole download is covered, no cap cost.
          setAll(result('retried_import', 'done'));
          report.covered += members.length;
        } else if (actionsTaken >= config.maxActionsPerRun) {
          setAll(result('skipped_cap'));
        } else {
          actionsTaken += 1;
          try {
            await client.processMonitoredDownloads();
            retryCommandRan = true;
            setAll(result('retried_import', 'done'));
          } catch (err) {
            setAll(result('none', 'error', errMsg(err)));
            report.errors += 1;
          }
          report.covered += members.length - 1;
        }
        continue;
      }

      if (actionsTaken >= config.maxActionsPerRun) {
        setAll(result('skipped_cap'));
        continue;
      }

      // importable (D-27) — ONE ManualImport for the whole download, with exactly the Import Check's files. Nothing is
      // removed, blocklisted or searched. A failure is an error row, and it costs the cap slot like any write call.
      if (wanted === 'importable') {
        actionsTaken += 1;
        report.covered += members.length - 1;
        const check = importChecks.get(nonEmpty(primary.downloadId) ?? '');
        try {
          if (!check || !client.manualImport) throw new Error(`no Import Check to import on ${instance}`);
          await client.manualImport(check);
          setAll(result('imported', 'done'));
        } catch (err) {
          setAll(result('none', 'error', errMsg(err)));
          report.errors += 1;
        }
        continue;
      }

      // manual_match (D-14, ADR-094) — the release NAME is blocked first: a whole-name term in the janitor's release
      // profile, written and read back. A name that cannot be blocked safely leaves the download alone.
      if (wanted === 'manual_match') {
        let term: JanitorBlockTerm;
        let releaseTitle: string | null = null;
        try {
          if (!client.releaseIdentity || !client.releaseProfiles) {
            throw new Error(`no janitor release block on ${instance}`);
          }
          const identity = await client.releaseIdentity(primary);
          releaseTitle = identity.releaseTitle;
          term = deriveJanitorBlockTerm(identity);
        } catch (err) {
          // A read failed: nothing was written, so it costs no cap slot; the next run tries again.
          setAll(result('none', 'error', `release identity: ${errMsg(err)}`));
          report.errors += 1;
          continue;
        }
        if ('refused' in term) {
          setAll(result('skipped_unblockable'));
          input.logger?.warn?.('queue-cleanup: release name cannot be blocked, download left alone', {
            instance,
            downloadId: primary.downloadId,
            reason: term.refused,
          });
          continue;
        }
        actionsTaken += 1;
        try {
          await reconcileJanitorReleaseBlock({
            db: input.db,
            instance,
            profiles: client.releaseProfiles,
            add: [
              {
                term: term.term,
                releaseTitle,
                downloadId: primary.downloadId,
                targetId: primary.targetId ?? null,
              },
            ],
            now,
            logger: input.logger,
          });
        } catch (err) {
          // Not blocked, so not removed (ADR-094): the next run tries again.
          setAll(result('none', 'error', errMsg(err)));
          report.errors += 1;
          report.covered += members.length - 1;
          continue;
        }
      } else {
        actionsTaken += 1;
      }

      // have_better / bad_release / manual_match: ONE removal for the whole download, through its first record —
      // the *arr removes and blocklists the download, so a second DELETE could only answer 404 (rule 2). Every
      // janitor removal passes skipRedownload (D-10): with the *arr's "Redownload Failed" on, a blocklisting
      // removal would otherwise re-search by itself — have_better must never re-search, and bad_release and
      // manual_match re-search only through their own checked search below.
      report.covered += members.length - 1;
      try {
        await client.deleteQueueItem(primary, JANITOR_REMOVAL);
      } catch (err) {
        if (isGone(err)) {
          // Rule 5: the *arr no longer tracks the download — nothing removed or blocklisted, and not an error.
          setAll(result('skipped_gone'));
          input.logger?.warn?.('queue-cleanup: removal answered 404, download already gone', {
            instance,
            queueItemId: primary.queueItemId,
            downloadId: primary.downloadId,
          });
        } else {
          setAll(result('none', 'error', errMsg(err)));
          report.errors += 1;
        }
        continue;
      }

      if (wanted === 'have_better') {
        setAll(result('removed_blocklisted', 'done'));
        continue;
      }

      // bad_release — re-search every record whose target is still monitored, in one command (rule 4), except a
      // failure the *arr took itself (D-23: its own handling or the failed-download retry searches it, once).
      // manual_match (D-13) — search only the albums that are monitored AND still missing tracks, in one
      // AlbumSearch; a record with no album is removed and blocklisted, never searched (no artist-wide search).
      // Either way a target this run already searched is not searched again (D-23).
      try {
        const searchable = new Set(
          wanted === 'manual_match'
            ? await manualMatchSearchTargets(client, members.map((m) => m.item))
            : await badReleaseSearchTargets(client, members.map((m) => m.item)),
        );
        // DESIGN-055 D-16: from before the end of a run. What it replaced is not searched, its spare episode only while empty.
        for (const m of members) {
          if (searchable.has(m.item) && settled(m.item, m.item.targetId) === FIX_RUN_DONE_REASON) {
            searchable.delete(m.item);
            m.reason = FIX_RUN_DONE_REASON;
          }
        }
        for (const i of await filledSpares(client, [...searchable].filter((i) => endedOnSince(holds, 'staging', { seriesId: i.parentId, episodeId: i.targetId, at: i.addedAt })))) searchable.delete(i);
        const toSearch = members
          .map((m) => m.item)
          .filter((i) => searchable.has(i) && !(i.targetId != null && searchedTargets.has(i.targetId)));
        // A record that names no episode falls back to its whole show, what a run holds, has replaced or has left there included.
        const apart = new Map(heldShows);
        for (const i of toSearch) {
          if (i.targetId != null) continue;
          for (const h of filledHolds) {
            const ids = [...h.replaced, ...h.kept].filter((id) => h.seriesId === i.parentId && settled(i, id));
            if (ids.length > 0) apart.set(h.seriesId, { mediaItemId: h.mediaItemId, episodeIds: new Set([...(apart.get(h.seriesId)?.episodeIds ?? []), ...ids]) });
          }
        }
        const beside = toSearch.some((i) => i.targetId == null && i.parentId != null && apart.has(i.parentId));
        // Written down whether the search works or not: the held ones are searched after the run, if they are still missing.
        for (const i of toSearch) {
          if (i.targetId == null) for (const id of heldIn(i) ?? []) leftOut.push({ ...notSearchedRow(instance, members[0]!.mode, id, i, FIX_RUN_WAIT_REASON), createdAt: now });
        }
        const sent = toSearch.length > 0 && (await (beside ? client.searchTargets(toSearch, { db, shows: apart }) : client.searchTargets(toSearch))) !== false;
        if (sent) {
          for (const i of toSearch) if (i.targetId != null) searchedTargets.add(i.targetId);
          searchedDownloads.push({
            downloadId: toSearch[0]!.downloadId,
            title: toSearch[0]!.title,
            actionClass: members[0]!.actionClass,
            targetIds: distinctIds(toSearch.map((i) => i.targetId)),
          });
        }
        const searched = new Set(sent ? toSearch : []);
        for (const m of members) {
          results.set(m.item, result(searched.has(m.item) ? 'blocklisted_searched' : 'removed_blocklisted', 'done'));
        }
      } catch (err) {
        // The removal landed; only the check or the search failed — the row must not hide the removal.
        setAll(result('removed_blocklisted', 'error', errMsg(err)));
        report.errors += 1;
      }
    }

    // 2c. The failed-download retry (ADR-098, D-24): Sonarr's and Radarr's failed downloads, searched once each by the
    //     janitor within the loop guard's budget, under the instance's bad_release cell. Its rows follow the queue's.
    const retry = client.failedDownloads
      ? await retryFailedDownloads({
          db,
          instance,
          source: client.failedDownloads,
          mode: queueCleanupCellMode(config, instance, 'bad_release'),
          now,
          slots: Math.max(0, config.maxActionsPerRun - actionsTaken),
          queued: items
            .filter((i) => {
              const r = results.get(i);
              const removed =
                r !== undefined &&
                (r.action === 'skipped_gone' ||
                  ((r.action === 'removed_blocklisted' || r.action === 'blocklisted_searched') &&
                    (r.outcome === 'done' || r.outcome === 'error')));
              return !removed;
            })
            .concat(waiting)
            .map((i) => ({ downloadId: i.downloadId, targetId: i.targetId ?? null })),
          searchedTargets,
          holds: holds.filter((h) => h.endedAt === null || h.endedAt.getTime() > lookback),
          filledIn: (seriesId) => filledIn(client, seriesId, input.logger),
          logger: input.logger,
        })
      : null;
    if (retry) {
      actionsTaken += retry.actionsTaken;
      report.errors += retry.errors;
      heldDownloads.push(...retry.held);
      searchedDownloads.push(...retry.searched);
    }

    // 2a. The held-download signal (D-13, D-21): a download the loop guard holds logs when it is new this run, not on
    //     every run it stays held (the digest lists the standing ones).
    if (heldDownloads.length > 0) {
      const previous = await previousRunLoopsOnce(db, instance, now, input.logger)();
      for (const held of heldDownloads) {
        if (held.key !== null && previous.held.has(held.key)) continue;
        input.logger?.warn?.(QUEUE_CLEANUP_LOOP_LOG, held.meta);
      }
    }

    // 2b. The repeat-search signal (D-13): a target this run searched that the janitor also searched on an earlier
    //     run within 7 days is logged, whatever the class. Read-only; a failed read never fails the run.
    if (searchedDownloads.length > 0) {
      try {
        const prior = await priorSearchRuns(
          db,
          instance,
          distinctIds(searchedDownloads.flatMap((d) => d.targetIds)),
          new Date(now.getTime() - REPEAT_SEARCH_WINDOW_MS),
        );
        for (const searched of searchedDownloads) {
          const repeats = searched.targetIds
            .filter((id) => (prior.get(id) ?? 0) >= 1)
            .map((targetId) => ({ targetId, searches7d: (prior.get(targetId) ?? 0) + 1 }));
          if (repeats.length === 0) continue;
          input.logger?.warn?.(QUEUE_CLEANUP_LOOP_LOG, {
            kind: 'repeat_search',
            instance,
            downloadId: searched.downloadId,
            title: searched.title,
            actionClass: searched.actionClass,
            targets: repeats,
          });
        }
      } catch (err) {
        input.logger?.warn?.('queue-cleanup: repeat-search read failed', { instance, error: errMsg(err) });
      }
    }

    // 3. One row per record, in queue order.
    for (const item of items) {
      const v = verdicts.get(item)!;
      const r = results.get(item)!;
      rows.push({
        instance,
        queueItemId: item.queueItemId,
        downloadId: item.downloadId,
        title: item.title,
        targetId: item.targetId ?? null,
        actionClass: v.actionClass,
        mode: v.mode,
        action: r.action,
        outcome: r.outcome,
        reason: v.reason,
        error: r.error,
        createdAt: now,
      });
      report.itemsObserved += 1;
      report.byClass[v.actionClass].observed += 1;
      if (r.outcome === 'done') report.byClass[v.actionClass].enforced += 1;
    }
    rows.push(...leftOut);
    // 3a. One row per failed download the retry recorded (D-24), after the queue's.
    if (retry) {
      rows.push(...retry.rows);
      report.itemsObserved += retry.rows.length;
      report.byClass.bad_release.observed += retry.rows.length;
      report.byClass.bad_release.enforced += retry.enforced;
    }

    report.actionsTaken = actionsTaken;
    input.logger?.info?.('queue-cleanup evaluated', {
      instance,
      observed: report.itemsObserved,
      waiting: report.waiting,
      actionsTaken,
      covered: report.covered,
      errors: report.errors,
      byClass: report.byClass,
    });
    instances.push(report);
  }

  // Append the *arr census + action rows — the single writer's whole trail (append-only, no audit coupling). Written
  // BEFORE the suite sources run, so nothing a source does can cost the *arrs their trail (D-15 rule 4).
  let rowsWritten = rows.length;
  if (rows.length > 0) await db.insert(arrQueueCleanupActions).values(rows.map(readableRow));
  // `totalFailure` (the CLI's nonzero exit) keeps its pre-ADR-095 meaning: every *arr failed to read. A suite source
  // that cannot be read reports `read: false` and never fails the job on its own (D-15 rule 4).
  const totalFailure = instances.length > 0 && !anyRead;

  // The suite sources (D-15, ADR-095): the same rails through each source adapter the bundle carries, each with its
  // own rows. A source that throws is reported and logged; the run goes on.
  for (const instance of QUEUE_CLEANUP_SOURCE_INSTANCES) {
    const adapter = input.clients[instance];
    if (!adapter) continue;
    const sourceRows: ArrQueueCleanupActionInsert[] = [];
    try {
      const report = await evaluateSourceInstance({ db, adapter, config, now, logger: input.logger, rows: sourceRows });
      instances.push(report);
      if (sourceRows.length > 0) await db.insert(arrQueueCleanupActions).values(sourceRows.map(readableRow));
      rowsWritten += sourceRows.length;
    } catch (err) {
      input.logger?.error?.('queue-cleanup: source evaluation failed', { instance, error: errMsg(err) });
      instances.push({
        instance,
        read: false,
        itemsObserved: 0,
        actionsTaken: 0,
        covered: 0,
        errors: 1,
        byClass: emptyByClass(),
        readError: errMsg(err),
      });
    }
  }

  return { instances, rowsWritten, totalFailure };
}

// ---------------------------------------------------------------------------
// Promotion ladder (D-05/D-07, one per family since D-17) + /admin status read (D-08) + digest section (D-07).
// ---------------------------------------------------------------------------

/**
 * D-17 (ADR-095 C-05) — the ladder families. Each family has its own level, age, criteria and nag, derived from its
 * own cells only: `arr` is PLAN-065's ladder (Sonarr, Radarr, Lidarr), unchanged; `books` is LazyLibrarian; `comics`
 * is Kapowarr. A new cell in one family never moves another family's level.
 */
export const QUEUE_CLEANUP_FAMILIES = ['arr', 'books', 'comics'] as const;
export type QueueCleanupFamily = (typeof QUEUE_CLEANUP_FAMILIES)[number];

export const QUEUE_CLEANUP_FAMILY_INSTANCES: { readonly [F in QueueCleanupFamily]: readonly QueueCleanupInstance[] } = {
  arr: ARR_KINDS,
  books: ['lazylibrarian'],
  comics: ['kapowarr'],
};

/**
 * Derive a family's ladder level from its cells (D-05, D-17). L0 = all census; L2 = every cell of the family enforced
 * (for `arr`, Lidarr's `manual_match` included since D-13); L1 = any partial enforcement. L3 is human-only, set via
 * the plan — never derived above L2. The family defaults to `arr`, PLAN-065's ladder.
 */
export function deriveQueueCleanupLadderLevel(
  config: ArrQueueCleanupConfig,
  family: QueueCleanupFamily = 'arr',
): number {
  let anyEnforce = false;
  let allEnforce = true;
  for (const instance of QUEUE_CLEANUP_FAMILY_INSTANCES[family]) {
    for (const klass of QUEUE_CLEANUP_INSTANCE_CLASSES[instance]) {
      if (queueCleanupCellMode(config, instance, klass) === 'enforce') anyEnforce = true;
      else allEnforce = false;
    }
  }
  if (!anyEnforce) return 0;
  if (allEnforce) return 2;
  return 1;
}

const LADDER_NEXT_CRITERIA: Record<number, string> = {
  0: 'L0→L1: enforce have_better on Sonarr + Radarr after ≥3 digests of census data and a spot-check (≥90% correct, zero false deletions).',
  1: 'L1→L2: enforce everywhere after ≥7 days at L1 with zero bad deletions and the Q-01 Lidarr classification decision recorded.',
  2: 'L2→L3 (steady state): ≥14 days at L2 with the queues near zero and the unknown residue characterized — humans set L3 via the plan.',
};

/** D-17 — the books and comics ladders wait on evidence, never on a calendar (owner direction 2026-09-29). */
const SOURCE_LADDER_NEXT_CRITERIA: Record<number, string> = {
  0: 'L0→L1: enforce a cell as soon as the coordinator has spot-checked its census rows (≥90% judged correct, zero would-be bad removals). No calendar wait.',
  1: 'L1→L2: enforce the remaining cells once the enforced cells’ first actions are audited clean (nothing wanted removed, no library file touched, loops watched).',
  2: 'L2→L3 (steady state): the source holds near zero stuck items and its loops are characterized — humans set L3 via the plan.',
};

export interface QueueCleanupLadder {
  level: number;
  /** Days since the family's cells (or a shared knob) last changed (the audited writes of the key), or null. */
  ageDays: number | null;
  nextCriteria: string;
  /** The stagnation nag. `arr`: age > 14 days, OR (at L0) census data spanning ≥3 distinct days. `books`/`comics`
   *  (D-17): below L2 with census evidence for one of the family's cells in the last 24h, OR age > 14 days. */
  promotionDue: boolean;
}

/** One family's ladder (D-17), as the /admin page and the digest show it. */
export interface QueueCleanupFamilyLadder extends QueueCleanupLadder {
  family: QueueCleanupFamily;
  instances: QueueCleanupInstance[];
}

/** A config value from an audit row's before/after, resolved the way the evaluator reads it (garbage ⇒ default). */
function auditedConfig(value: unknown): ArrQueueCleanupConfig {
  if (value == null || queueCleanupConfigError(value) !== null) return ARR_QUEUE_CLEANUP_CONFIG_DEFAULT;
  return canonicalConfig(value as ArrQueueCleanupConfig);
}

/** Whether a config write changed a family: one of its cells, or a knob every family shares (D-17). */
function familyChanged(before: unknown, after: unknown, family: QueueCleanupFamily): boolean {
  const b = auditedConfig(before);
  const a = auditedConfig(after);
  if (
    b.maxActionsPerRun !== a.maxActionsPerRun ||
    b.minItemAgeHours !== a.minItemAgeHours ||
    b.retryEscalateRuns !== a.retryEscalateRuns
  ) {
    return true;
  }
  return QUEUE_CLEANUP_FAMILY_INSTANCES[family].some((instance) =>
    QUEUE_CLEANUP_INSTANCE_CLASSES[instance].some(
      (klass) => queueCleanupCellMode(b, instance, klass) !== queueCleanupCellMode(a, instance, klass),
    ),
  );
}

/**
 * Days since the family last changed (D-17): the newest audited write of the key that changed one of the family's
 * cells or a shared knob. Null when no write ever did. A write that changes only another family's cells does not
 * reset this family's age, so enabling a books cell cannot hide the *arr ladder's stagnation.
 */
async function queueCleanupConfigAgeDays(
  db: ReturnType<typeof resolveDb>,
  now: Date,
  family: QueueCleanupFamily,
): Promise<number | null> {
  const rows = await db
    .select({ at: permissionAudit.createdAt, detail: permissionAudit.detail })
    .from(permissionAudit)
    .where(
      and(
        eq(permissionAudit.action, 'update_app_setting'),
        sql`(${permissionAudit.detail} ->> 'key') = 'arr_queue_cleanup_config'`,
      ),
    )
    .orderBy(desc(permissionAudit.createdAt))
    .limit(500);
  for (const row of rows) {
    const detail = (row.detail ?? {}) as { before?: unknown; after?: unknown };
    if (!familyChanged(detail.before, detail.after, family)) continue;
    if (!row.at) return null;
    return Math.max(0, Math.floor((now.getTime() - row.at.getTime()) / (24 * 60 * 60 * 1000)));
  }
  return null;
}

/** Count distinct calendar days that carry census rows of the family's instances (the "≥3 digests" proxy, L0→L1). */
async function distinctCensusDays(
  db: ReturnType<typeof resolveDb>,
  family: QueueCleanupFamily,
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(distinct (${arrQueueCleanupActions.createdAt})::date)` })
    .from(arrQueueCleanupActions)
    .where(inArray(arrQueueCleanupActions.instance, [...QUEUE_CLEANUP_FAMILY_INSTANCES[family]]));
  return Number(row?.n ?? 0);
}

/** D-17 — whether the family's census holds evidence to promote on: a census row in the last 24h for a class that has
 *  a cell on its instance. */
async function hasCensusEvidence(
  db: ReturnType<typeof resolveDb>,
  family: QueueCleanupFamily,
  now: Date,
): Promise<boolean> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  for (const instance of QUEUE_CLEANUP_FAMILY_INSTANCES[family]) {
    const [row] = await db
      .select({ n: sql<number>`count(*)` })
      .from(arrQueueCleanupActions)
      .where(
        and(
          eq(arrQueueCleanupActions.instance, instance),
          eq(arrQueueCleanupActions.mode, 'census'),
          inArray(arrQueueCleanupActions.actionClass, [...QUEUE_CLEANUP_INSTANCE_CLASSES[instance]]),
          gte(arrQueueCleanupActions.createdAt, since),
        ),
      );
    if (Number(row?.n ?? 0) > 0) return true;
  }
  return false;
}

/** Resolve one family's promotion ladder (level + age + next criteria + the stagnation nag). Default family `arr`. */
export async function getQueueCleanupLadder(input: {
  db?: DbClient;
  config: ArrQueueCleanupConfig;
  now?: Date;
  family?: QueueCleanupFamily;
}): Promise<QueueCleanupLadder> {
  const db = resolveDb(input.db);
  const now = input.now ?? new Date();
  const family = input.family ?? 'arr';
  const level = deriveQueueCleanupLadderLevel(input.config, family);
  const ageDays = await queueCleanupConfigAgeDays(db, now, family);
  const stale = ageDays !== null && ageDays > 14;
  if (family === 'arr') {
    const days = level === 0 ? await distinctCensusDays(db, family) : 0;
    return {
      level,
      ageDays,
      nextCriteria: LADDER_NEXT_CRITERIA[level] ?? '',
      promotionDue: stale || (level === 0 && days >= 3),
    };
  }
  const evidence = level < 2 ? await hasCensusEvidence(db, family, now) : false;
  return {
    level,
    ageDays,
    nextCriteria: SOURCE_LADDER_NEXT_CRITERIA[level] ?? '',
    promotionDue: stale || evidence,
  };
}

/** Every family's ladder (D-17), in QUEUE_CLEANUP_FAMILIES order. */
export async function getQueueCleanupLadders(input: {
  db?: DbClient;
  config: ArrQueueCleanupConfig;
  now?: Date;
}): Promise<QueueCleanupFamilyLadder[]> {
  const out: QueueCleanupFamilyLadder[] = [];
  for (const family of QUEUE_CLEANUP_FAMILIES) {
    const ladder = await getQueueCleanupLadder({ ...input, family });
    out.push({ family, instances: [...QUEUE_CLEANUP_FAMILY_INSTANCES[family]], ...ladder });
  }
  return out;
}

export interface QueueCleanupSummaryCell {
  instance: QueueCleanupInstance;
  actionClass: QueueCleanupActionClass;
  /** Rows observed (any outcome) in the window. */
  observed: number;
  /** Rows the janitor actually enforced (outcome 'done'). */
  enforced: number;
}

export interface ArrQueueCleanupStatus {
  config: ArrQueueCleanupConfig;
  /** Where the resolved config came from (a stored row vs the all-census default). */
  source: 'db' | 'default';
  /** The `arr` family's ladder (PLAN-065), as before D-17. */
  ladder: QueueCleanupLadder;
  /** Every family's ladder (D-17): arr, books, comics. */
  ladders: QueueCleanupFamilyLadder[];
  /** The last-7-days census/action summary (D-08 table). */
  summary: QueueCleanupSummaryCell[];
}

/** The /admin/janitor read (D-08): resolved config + ladder readouts + a last-7-days census/action summary. */
export async function getArrQueueCleanupStatus(input?: {
  db?: DbClient;
  now?: Date;
}): Promise<ArrQueueCleanupStatus> {
  const db = resolveDb(input?.db);
  const now = input?.now ?? new Date();
  const stored = await getArrQueueCleanupConfig(db);
  const config = stored ?? ARR_QUEUE_CLEANUP_CONFIG_DEFAULT;
  const ladders = await getQueueCleanupLadders({ db, config, now });
  const arr = ladders.find((l) => l.family === 'arr')!;

  // Counted in SQL: the suite census alone is hundreds of rows an hour (ADR-095), too many to sum in JS per read.
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const recent = await db
    .select({
      instance: arrQueueCleanupActions.instance,
      actionClass: arrQueueCleanupActions.actionClass,
      observed: sql<number>`count(*)::int`,
      enforced: sql<number>`(count(*) filter (where ${arrQueueCleanupActions.outcome} = 'done'))::int`,
    })
    .from(arrQueueCleanupActions)
    .where(gte(arrQueueCleanupActions.createdAt, since))
    .groupBy(arrQueueCleanupActions.instance, arrQueueCleanupActions.actionClass);

  const byCell = new Map<string, QueueCleanupSummaryCell>();
  for (const r of recent) {
    byCell.set(`${r.instance}:${r.actionClass}`, {
      instance: r.instance,
      actionClass: r.actionClass,
      observed: Number(r.observed),
      enforced: Number(r.enforced),
    });
  }

  return {
    config,
    source: stored ? 'db' : 'default',
    ladder: { level: arr.level, ageDays: arr.ageDays, nextCriteria: arr.nextCriteria, promotionDue: arr.promotionDue },
    ladders,
    summary: [...byCell.values()],
  };
}

// ---------------------------------------------------------------------------
// Digest section (D-07) — the nightly failure-digest janitor rollup.
// ---------------------------------------------------------------------------

export interface QueueCleanupDigestClass {
  actionClass: QueueCleanupActionClass;
  /** Rows observed in census mode. */
  census: number;
  /** Rows the janitor enforced (outcome 'done'). */
  enforced: number;
  /** The top-3 distinct reasons with counts. */
  topReasons: Array<{ reason: string; count: number }>;
}

export interface QueueCleanupDigestInstance {
  instance: QueueCleanupInstance;
  classes: QueueCleanupDigestClass[];
}

/** One loop the digest names (D-13, D-20): a download the loop guard held, or a target searched again and again. */
export interface QueueCleanupDigestLoop {
  instance: QueueCleanupInstance;
  /** The search target (Lidarr album id, Sonarr episode id, Radarr movie id, Kapowarr volume id), or null. */
  targetId: number | null;
  /** The source's string reference (LazyLibrarian `<bookId>/<format>`), or null (D-15). */
  itemRef?: string | null;
  downloadId: string | null;
  /** The release name of the latest row. */
  title: string | null;
  /** `skipped`: the runs in 24h the guard held it on. `repeatSearches`: the runs in 7 days it was searched on. */
  runs: number;
}

/** One source fail loop the digest lists (D-20): a book format failing again and again in its source's own searches. */
export interface QueueCleanupDigestFailLoop {
  instance: QueueCleanupInstance;
  itemRef: string | null;
  /** `<book> (<format>)`. */
  title: string | null;
  /** The failed grabs the source recorded, on the latest row. */
  attempts: number | null;
  /** The most frequent failure. */
  reason: string | null;
}

export interface QueueCleanupDigestLoops {
  /** Every download the loop guard held (`skipped_loop`) in the last 24h. */
  skipped: QueueCleanupDigestLoop[];
  /** Every target the janitor searched on 2+ runs in the last 7 days, any class (downloadId: the latest). */
  repeatSearches: QueueCleanupDigestLoop[];
  /** D-20: every source fail loop seen in the last 24h, most failures first. Report only: it does NOT set
   *  `loopDetected` (those are the source's own loops, not the janitor's). */
  failLoops?: QueueCleanupDigestFailLoop[];
}

export interface QueueCleanupDigestSection {
  /** Total rows observed in the last 24h. */
  observed: number;
  /** Total rows the janitor enforced (outcome 'done') in the last 24h. */
  actions: number;
  instances: QueueCleanupDigestInstance[];
  /** The `arr` family's ladder (as before D-17). */
  ladder: { level: number; ageDays: number | null; nextCriteria: string };
  /** The `arr` family's nag, as before D-17 (the subject's `[janitor: promotion due]`); each family's own is on
   *  `ladders` (the renderer adds `[janitor: books promotion due]` and `[janitor: comics promotion due]`). */
  /** D-17: every family's ladder line. */
  ladders: Array<{
    family: QueueCleanupFamily;
    level: number;
    ageDays: number | null;
    nextCriteria: string;
    promotionDue: boolean;
  }>;
  promotionDue: boolean;
  /** D-13 loop visibility: the subject gains `[janitor: loop detected]` when `skipped` or `repeatSearches` is
   *  non-empty. */
  loops: QueueCleanupDigestLoops;
  loopDetected: boolean;
  /** D-14: per *arr with a janitor release block, the names blocked in 24h and the live terms (empty: none). */
  releaseBlock: Array<{ instance: ArrKind; blocked24h: number; live: number }>;
}

/**
 * D-13 / D-20 — the digest's loop lists: every download the loop guard held in the last 24h (one entry per instance,
 * target or reference, and download, with the runs it was held on), every target the janitor searched on 2+ distinct
 * runs in the last 7 days (whatever the class), and every source fail loop seen in the last 24h.
 */
async function buildQueueCleanupDigestLoops(
  db: ReturnType<typeof resolveDb>,
  now: Date,
): Promise<QueueCleanupDigestLoops> {
  const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const heldRows = await db
    .select({
      instance: arrQueueCleanupActions.instance,
      targetId: arrQueueCleanupActions.targetId,
      itemRef: arrQueueCleanupActions.itemRef,
      downloadId: arrQueueCleanupActions.downloadId,
      title: arrQueueCleanupActions.title,
      createdAt: arrQueueCleanupActions.createdAt,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.action, 'skipped_loop'),
        gte(arrQueueCleanupActions.createdAt, since24h),
      ),
    )
    .orderBy(desc(arrQueueCleanupActions.createdAt));
  const held = new Map<string, { loop: QueueCleanupDigestLoop; runs: Set<number> }>();
  for (const r of heldRows) {
    const key = `${r.instance}:${r.targetId ?? ''}:${r.itemRef ?? ''}:${r.downloadId ?? ''}`;
    let acc = held.get(key);
    if (!acc) {
      // Rows come newest first, so the first one seen carries the latest title.
      acc = {
        loop: {
          instance: r.instance,
          targetId: r.targetId,
          itemRef: r.itemRef,
          downloadId: r.downloadId,
          title: r.title,
          runs: 0,
        },
        runs: new Set(),
      };
      held.set(key, acc);
    }
    acc.runs.add(r.createdAt.getTime());
  }
  const skipped = [...held.values()].map(({ loop, runs }) => ({ ...loop, runs: runs.size }));

  const since7d = new Date(now.getTime() - REPEAT_SEARCH_WINDOW_MS);
  const runs = sql<number>`count(distinct ${arrQueueCleanupActions.createdAt})`;
  const repeatRows = await db
    .select({
      instance: arrQueueCleanupActions.instance,
      targetId: arrQueueCleanupActions.targetId,
      runs,
      title: sql<
        string | null
      >`(array_agg(${arrQueueCleanupActions.title} ORDER BY ${arrQueueCleanupActions.createdAt} DESC))[1]`,
      downloadId: sql<
        string | null
      >`(array_agg(${arrQueueCleanupActions.downloadId} ORDER BY ${arrQueueCleanupActions.createdAt} DESC))[1]`,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.action, 'blocklisted_searched'),
        eq(arrQueueCleanupActions.outcome, 'done'),
        isNotNull(arrQueueCleanupActions.targetId),
        gte(arrQueueCleanupActions.createdAt, since7d),
      ),
    )
    .groupBy(arrQueueCleanupActions.instance, arrQueueCleanupActions.targetId)
    .having(sql`count(distinct ${arrQueueCleanupActions.createdAt}) >= 2`);
  const repeatSearches = repeatRows
    .map((r) => ({
      instance: r.instance,
      targetId: r.targetId,
      downloadId: r.downloadId,
      title: r.title,
      runs: Number(r.runs),
    }))
    .sort(
      (a, b) =>
        b.runs - a.runs || a.instance.localeCompare(b.instance) || (a.targetId ?? 0) - (b.targetId ?? 0),
    );

  // D-20 — the source fail loops of the last 24h, latest row per loop, most failures first.
  const failRows = await db
    .select({
      instance: arrQueueCleanupActions.instance,
      itemRef: arrQueueCleanupActions.itemRef,
      title: arrQueueCleanupActions.title,
      attempts: arrQueueCleanupActions.attempts,
      reason: arrQueueCleanupActions.reason,
    })
    .from(arrQueueCleanupActions)
    .where(
      and(
        eq(arrQueueCleanupActions.actionClass, 'fail_loop'),
        gte(arrQueueCleanupActions.createdAt, since24h),
      ),
    )
    .orderBy(desc(arrQueueCleanupActions.createdAt));
  const failLoops = new Map<string, QueueCleanupDigestFailLoop>();
  for (const r of failRows) {
    const key = `${r.instance}:${r.itemRef ?? ''}`;
    if (!failLoops.has(key)) failLoops.set(key, { ...r });
  }
  return {
    skipped,
    repeatSearches,
    failLoops: [...failLoops.values()].sort(
      (a, b) => (b.attempts ?? 0) - (a.attempts ?? 0) || (a.itemRef ?? '').localeCompare(b.itemRef ?? ''),
    ),
  };
}

/**
 * Build the nightly digest's janitor rollup (D-07) from the last-24h arr_queue_cleanup_actions rows: per
 * instance × class counts (census vs enforced), the top-3 distinct reasons per class with counts, every family's
 * ladder line (D-17) with the stagnation nag, and the loop lists (D-13, D-20). Returns null when the janitor observed
 * NOTHING in 24h (so a run that saw no queue items adds no section and does not force a digest).
 */
export async function buildQueueCleanupDigestSection(input: {
  db?: DbClient;
  now?: Date;
}): Promise<QueueCleanupDigestSection | null> {
  const db = resolveDb(input.db);
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  // Counted in SQL, one row per instance × class × mode × outcome × reason (ADR-095: the suite census is hundreds of
  // rows an hour, too many to pull row by row).
  const recent = await db
    .select({
      instance: arrQueueCleanupActions.instance,
      actionClass: arrQueueCleanupActions.actionClass,
      mode: arrQueueCleanupActions.mode,
      outcome: arrQueueCleanupActions.outcome,
      reason: arrQueueCleanupActions.reason,
      n: sql<number>`count(*)::int`,
    })
    .from(arrQueueCleanupActions)
    .where(gte(arrQueueCleanupActions.createdAt, since))
    .groupBy(
      arrQueueCleanupActions.instance,
      arrQueueCleanupActions.actionClass,
      arrQueueCleanupActions.mode,
      arrQueueCleanupActions.outcome,
      arrQueueCleanupActions.reason,
    );

  if (recent.length === 0) return null;

  interface Acc {
    census: number;
    enforced: number;
    reasons: Map<string, number>;
  }
  const byCell = new Map<string, Acc>();
  let actions = 0;
  let observed = 0;
  for (const r of recent) {
    const n = Number(r.n);
    observed += n;
    if (r.outcome === 'done') actions += n;
    const key = `${r.instance}:${r.actionClass}`;
    let acc = byCell.get(key);
    if (!acc) {
      acc = { census: 0, enforced: 0, reasons: new Map() };
      byCell.set(key, acc);
    }
    if (r.mode === 'census') acc.census += n;
    if (r.outcome === 'done') acc.enforced += n;
    if (r.reason && r.reason.trim() !== '') acc.reasons.set(r.reason, (acc.reasons.get(r.reason) ?? 0) + n);
  }

  const instances: QueueCleanupDigestInstance[] = [];
  for (const instance of QUEUE_CLEANUP_INSTANCES) {
    const classes: QueueCleanupDigestClass[] = [];
    for (const key of Object.keys(emptyByClass()) as QueueCleanupActionClass[]) {
      const acc = byCell.get(`${instance}:${key}`);
      if (!acc) continue;
      const topReasons = [...acc.reasons.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([reason, cnt]) => ({ reason, count: cnt }));
      classes.push({ actionClass: key, census: acc.census, enforced: acc.enforced, topReasons });
    }
    if (classes.length > 0) instances.push({ instance, classes });
  }

  const config = await resolveArrQueueCleanupConfig(db);
  const ladders = await getQueueCleanupLadders({ db, config, now });
  const arr = ladders.find((l) => l.family === 'arr')!;
  const loops = await buildQueueCleanupDigestLoops(db, now);
  const releaseBlock = await janitorBlockDigest({ db, now });

  return {
    observed,
    actions,
    instances,
    ladder: { level: arr.level, ageDays: arr.ageDays, nextCriteria: arr.nextCriteria },
    ladders: ladders.map((l) => ({
      family: l.family,
      level: l.level,
      ageDays: l.ageDays,
      nextCriteria: l.nextCriteria,
      promotionDue: l.promotionDue,
    })),
    promotionDue: arr.promotionDue,
    loops,
    loopDetected: loops.skipped.length > 0 || loops.repeatSearches.length > 0,
    releaseBlock,
  };
}
