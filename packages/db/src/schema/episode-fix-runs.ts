import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  EPISODE_FIX_ATTEMPT_OUTCOMES,
  EPISODE_FIX_OPEN_STATES,
  EPISODE_FIX_STATES,
  type EpisodeFixAttemptOutcome,
  type EpisodeFixFinalState,
  type EpisodeFixState,
} from './enums';
import { fixRequests } from './fix-requests';
import { mediaItems } from './media-items';
import { tickets } from './tickets';

const sqlList = (values: readonly string[]) => values.map((v) => `'${v}'`).join(',');

/** One write to Sonarr (or Bazarr): the intent is saved before the call, the result after it is read back. */
export interface EpisodeFixCall {
  /** Unique in its run, e.g. `stage-2`. */
  id: string;
  kind: string;
  at: string;
  intent: Record<string, unknown>;
  /** Absent while the outcome is unknown: the next pass reads Sonarr, it never repeats the call blind. */
  result?: Record<string, unknown>;
  resultAt?: string;
}

/**
 * DESIGN-055 D-16 decision 14 — the Keep Mark (T-358): while the run may have a download of its own, Sonarr's record of the
 * file being replaced has the best quality of the show's profile. The qualities are Sonarr's own objects, every field of them.
 */
export interface EpisodeFixKeepMark {
  /** The file's own quality, which goes back. */
  original: Record<string, unknown>;
  /** Every mark this run has written, the newest last. The profile can change under an open run. */
  marks: Record<string, unknown>[];
  /** Sonarr's setting for propers and repacks when the newest one was written. */
  propers: string | null;
  /** Each `mark` and `unmark`, like the calls of an attempt. They belong to the run: a mark outlives a release. */
  calls: EpisodeFixCall[];
  /** Written when the run ends: does the file keep its mark? Then staff take it off. Absent: the run is open, or an older image ended it. */
  kept?: boolean;
  /**
   * The new file, which has the mark from the exchange until the old one is deleted. Saved before the exchange: a mark says nothing about
   * whose file it is, and nothing else tells the new file's own quality. `kept`: the run ended before its mark was off. `id`: Sonarr's id
   * for it after the exchange, which a rename keeps.
   */
  fresh?: { original: Record<string, unknown>; path: string; size: number; kept?: boolean; id?: number };
  /** The old file's id after the exchange. */
  oldId?: number;
}

/**
 * DESIGN-055 D-16 decision 16 — the safe copy of the file being replaced, on the Staging Show. It is made and read back before anything is
 * downloaded, and deleted only after the episode was read back with the new file, or with the old one at the end of the run.
 */
export interface EpisodeFixSafeCopy {
  /** Where the old file lay when the run started. `old_path` is another one once the safe copy was put back. */
  from: string;
  /** The copy as it was read back, complete. Null until then. */
  file: { id: number; path: string; size: number } | null;
  /** Each `save` and `delete_safe`, and each `look` at the Staging Show while the run has no release. They belong to the run: the copy outlives a release. */
  calls: EpisodeFixCall[];
}

/** How a run is going to end, once its own download and staged copy are gone. */
export interface EpisodeFixEnding {
  state: EpisodeFixFinalState;
  /** For staff. */
  reason: string;
  /** Staff should read about it: a ticket when a viewer pressed Fix, the run's own report either way. */
  tellStaff: boolean;
  at: string;
  /**
   * Written when the run ends: it had begun to act, and the old file was not found at its place, or nobody could look. Then a person
   * has to (`[episode-fix] needs_person`). Also written by `fix-unmark` when a file that had the Keep Mark is gone from the show.
   */
  oldFileInDoubt?: true;
  /**
   * Written when the run ends without a new copy: did the episode have a file then? Absent: nobody could look, or v0.136.0 or older
   * ended it. "Your current copy is still there" needs true.
   */
  hasFile?: boolean;
  /**
   * Written with it: another download of the episode was there when the run ended, or nobody could look, and nothing keeps it off the file any
   * more. So nobody is told that the current copy stays.
   */
  otherWaits?: true;
  /**
   * Decision 16: why the safe copy stays although the episode has its old file. Written while the mark is still on that file, or right before the
   * delete, and never taken back: what was seen can come again.
   */
  keepsSafeCopy?: string;
  /** The file was far too long, and another copy was so as well: it may be right. A new press ends the same way, so staff look first. */
  longAfterAll?: true;
  /** It found nothing, and at least one other copy was left out or turned away for its language. */
  otherLanguage?: true;
  /** When staff said that they had looked (`repair-guide.ts fix-close`). Nothing asks for a person about it from then on. */
  closedAt?: string;
}

/**
 * ADR-130 / DESIGN-055 D-16 (migrations 0119 to 0122, and 0124) — a FIX RUN (T-353): one one-press Fix of one episode file, one per Fix
 * Request. BC-03. Written only by packages/domain/src/episode-fix-run.ts (the no-direct-state-writes guard), each change
 * with its entry in the Fix Request's `actions_taken` in the same transaction.
 *
 * `lead_episode_id` is the lowest episode id of the file being fixed, so a press on either half of a two-episode file
 * finds the same open run. The `old_*` columns are the file as it was when the run started: no delete may name a file
 * these columns or an attempt's `staged_*` columns do not describe.
 */
export const episodeFixRuns = pgTable(
  'episode_fix_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fixRequestId: uuid('fix_request_id')
      .notNull()
      .references(() => fixRequests.id, { onDelete: 'restrict' }),
    mediaItemId: uuid('media_item_id')
      .notNull()
      .references(() => mediaItems.id, { onDelete: 'restrict' }),
    seriesId: integer('series_id').notNull(),
    seasonNumber: integer('season_number').notNull(),
    leadEpisodeId: integer('lead_episode_id').notNull(),
    /** Every episode of the file being fixed, in episode order. */
    episodeIds: integer('episode_ids').array().notNull(),
    state: text('state').$type<EpisodeFixState>().notNull().default('diagnosing'),
    /** When `state` last changed. */
    stateAt: timestamp('state_at', { withTimezone: true }).notNull().defaultNow(),
    oldFileId: integer('old_file_id'),
    oldPath: text('old_path'),
    oldSize: bigint('old_size', { mode: 'number' }),
    /** What the diagnosis found and the evidence it read. */
    diagnosis: jsonb('diagnosis').$type<Record<string, unknown>>().notNull().default({}),
    /** The Staging Episode(s), one per episode of the file. Empty until one is chosen. */
    stagingEpisodeIds: integer('staging_episode_ids').array().notNull().default(sql`'{}'::integer[]`),
    /** Their season: a repair of that season would move or delete what the run puts there. */
    stagingSeasonNumber: integer('staging_season_number'),
    /**
     * Decision 16: Sonarr's id of the Staging Show, for a run whose show has no episode without a file. Then the Staging Episodes are that
     * show's and the two columns below count. Null: the Staging Episodes are of the show itself.
     */
    stagingSeriesId: integer('staging_series_id'),
    /** The folder of that show when the run took it. Staff clear it by this once the show has left Sonarr. */
    stagingFolder: text('staging_folder'),
    /** The episodes of the Staging Show that take the safe copy, one per episode of the file. */
    safeEpisodeIds: integer('safe_episode_ids').array().notNull().default(sql`'{}'::integer[]`),
    safeCopy: jsonb('safe_copy').$type<EpisodeFixSafeCopy>(),
    /** When the Staging Show was read empty again after this run. Null: the run uses it, or left something there, and no other may start. */
    stagingClearedAt: timestamp('staging_cleared_at', { withTimezone: true }),
    stopRequestedAt: timestamp('stop_requested_at', { withTimezone: true }),
    /** Decided, and waiting until nothing of the run's own is left in Sonarr. A run never ends before that. */
    ending: jsonb('ending').$type<EpisodeFixEnding>(),
    keepMark: jsonb('keep_mark').$type<EpisodeFixKeepMark>(),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }).notNull(),
    /** Why the run ended, for staff. */
    outcomeReason: text('outcome_reason'),
    /**
     * What was tried and what is where, for staff. A viewer's run also files it as a ticket; a staff run files none. An open
     * run has one only when it is past its end and cannot end: staff are told of that once.
     */
    report: text('report'),
    ticketId: uuid('ticket_id').references(() => tickets.id, { onDelete: 'set null' }),
    leaseOwner: text('lease_owner'),
    /** The lease's owner once more, written only by an image that knows the Staging Show (`episode_fix_runs_lease_knows`). */
    leaseKnows: text('lease_knows'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    /** When a worker last held this run. It says that the schedule is alive (OpenProject #1615), and nothing about the run's progress. */
    seenAt: timestamp('seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    check('episode_fix_runs_state_enum', sql`${t.state} = ANY (ARRAY[${sql.raw(sqlList(EPISODE_FIX_STATES))}])`),
    check('episode_fix_runs_lead_in_set', sql`${t.leadEpisodeId} = ANY (${t.episodeIds})`),
    // All three describe one file, or there was none.
    check(
      'episode_fix_runs_old_file_whole',
      sql`(${t.oldFileId} IS NULL) = (${t.oldPath} IS NULL) AND (${t.oldFileId} IS NULL) = (${t.oldSize} IS NULL)`,
    ),
    check(
      'episode_fix_runs_finished_iff_final',
      sql`(${t.finishedAt} IS NULL) = (${t.state} = ANY (ARRAY[${sql.raw(sqlList(EPISODE_FIX_OPEN_STATES))}]))`,
    ),
    // An older image takes the lease without `lease_knows`. It would treat the Staging Show's episodes as the show's own, so it gets no such run.
    check(
      'episode_fix_runs_lease_knows',
      sql`${t.stagingSeriesId} IS NULL OR ${t.leaseOwner} IS NULL OR ${t.leaseKnows} IS NOT DISTINCT FROM ${t.leaseOwner}`,
    ),
    // One run at a time uses the Staging Show, and none after one that left its safe copy there, until staff have cleared it.
    uniqueIndex('episode_fix_runs_staging_show_uq')
      .on(sql`(${t.stagingSeriesId} IS NOT NULL)`)
      .where(sql`${t.stagingSeriesId} IS NOT NULL AND ${t.stagingClearedAt} IS NULL`),
    uniqueIndex('episode_fix_runs_fix_request_uq').on(t.fixRequestId),
    uniqueIndex('episode_fix_runs_open_uq')
      .on(t.seriesId, t.leadEpisodeId)
      .where(sql`${t.finishedAt} IS NULL`),
    index('episode_fix_runs_item_idx').on(t.mediaItemId, t.createdAt.desc()),
  ],
);

/**
 * ADR-130 / DESIGN-055 D-16 (migration 0119) — one release a Fix Run tried. The row is saved before the grab. `calls`
 * holds the intent and the result of every write made for it, the exchange and the old file's delete included.
 */
export const episodeFixAttempts = pgTable(
  'episode_fix_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => episodeFixRuns.id, { onDelete: 'restrict' }),
    attemptNo: integer('attempt_no').notNull(),
    guid: text('guid').notNull(),
    indexerId: integer('indexer_id').notNull(),
    releaseTitle: text('release_title').notNull(),
    /** The release title in lower case with every separator one space: "already tried" compares this. */
    normalizedTitle: text('normalized_title').notNull(),
    /** What the grab sends: quality and languages, as the release list gave them. */
    release: jsonb('release').$type<Record<string, unknown>>().notNull().default({}),
    /** Whether anything was sent to the download client: only those count toward the download bounds. */
    grabbed: boolean('grabbed').notNull().default(false),
    downloadId: text('download_id'),
    /** When the download finished; a held one is removed 30 minutes later. */
    downloadedAt: timestamp('downloaded_at', { withTimezone: true }),
    /** The last time the download moved, and how much was left then. */
    progressAt: timestamp('progress_at', { withTimezone: true }),
    progressLeft: bigint('progress_left', { mode: 'number' }),
    /** Since when neither Sonarr nor the download client has listed the download. */
    missingSince: timestamp('missing_since', { withTimezone: true }),
    /** Since when only the download client has listed it. Sonarr's list is empty for a while after a restart. */
    unlistedSince: timestamp('unlisted_since', { withTimezone: true }),
    /** The download's exact size from Sonarr's manual-import view. */
    downloadSize: bigint('download_size', { mode: 'number' }),
    stagedFileId: integer('staged_file_id'),
    stagedPath: text('staged_path'),
    stagedSize: bigint('staged_size', { mode: 'number' }),
    checks: jsonb('checks').$type<Record<string, unknown>>().notNull().default({}),
    calls: jsonb('calls').$type<EpisodeFixCall[]>().notNull().default([]),
    /** Null while the run is working on this release. */
    outcome: text('outcome').$type<EpisodeFixAttemptOutcome>(),
    outcomeReason: text('outcome_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'episode_fix_attempts_outcome_enum',
      sql`${t.outcome} IS NULL OR ${t.outcome} = ANY (ARRAY[${sql.raw(sqlList(EPISODE_FIX_ATTEMPT_OUTCOMES))}])`,
    ),
    uniqueIndex('episode_fix_attempts_no_uq').on(t.runId, t.attemptNo),
    // One release at a time.
    uniqueIndex('episode_fix_attempts_current_uq').on(t.runId).where(sql`${t.outcome} IS NULL`),
    index('episode_fix_attempts_download_idx').on(t.downloadId).where(sql`${t.downloadId} IS NOT NULL`),
  ],
);

export type EpisodeFixRunRow = typeof episodeFixRuns.$inferSelect;
export type EpisodeFixRunInsert = typeof episodeFixRuns.$inferInsert;
export type EpisodeFixAttemptRow = typeof episodeFixAttempts.$inferSelect;
export type EpisodeFixAttemptInsert = typeof episodeFixAttempts.$inferInsert;
