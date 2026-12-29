-- ADR-130 / DESIGN-055 D-16 (OpenProject #1562). Journal idx 112. ADDITIVE, three parts:
-- (1) episode_fix_runs (the Fix Run: one one-press Fix of one Sonarr episode file) and episode_fix_attempts (the releases it
--     tried, with the intent and the result of every write). Single writer packages/domain/src/episode-fix-run.ts.
--     episode_fix_runs_open_uq: one open run per episode file. episode_fix_attempts_current_uq: one release at a time.
-- (2) fix_requests.reason admits 'auto' and fix_requests.path_taken admits 'checked_swap'.
-- (3) app_settings.key admits 'episode_fix_engine' (absent means off) and sync_runs.run_kind admits 'episode-fix'.
-- The previous image never writes the new values and never reads the new tables, so it runs unchanged against this
-- schema. BUT NOT WHILE A FIX RUN IS OPEN: its queue janitor does not know that the run holds a download and can import it over
-- the episode, which loses the old file. No rollout and no rollback with an open run (episode_fix_runs.finished_at IS NULL):
-- stop the run and let it end first (docs/ops/020). A down-migration drops both tables, deletes the fix_requests and app_settings rows with the new values and restores the old CHECKs.
CREATE TABLE "episode_fix_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fix_request_id" uuid NOT NULL,
	"media_item_id" uuid NOT NULL,
	"series_id" integer NOT NULL,
	"season_number" integer NOT NULL,
	"lead_episode_id" integer NOT NULL,
	"episode_ids" integer[] NOT NULL,
	"state" text DEFAULT 'diagnosing' NOT NULL,
	"state_at" timestamp with time zone DEFAULT now() NOT NULL,
	"old_file_id" integer,
	"old_path" text,
	"old_size" bigint,
	"diagnosis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"staging_episode_ids" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"staging_season_number" integer,
	"stop_requested_at" timestamp with time zone,
	"ending" jsonb,
	"deadline_at" timestamp with time zone NOT NULL,
	"outcome_reason" text,
	"report" text,
	"ticket_id" uuid,
	"lease_owner" text,
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "episode_fix_runs_state_enum" CHECK ("episode_fix_runs"."state" = ANY (ARRAY['diagnosing','remedy','choosing','grabbing','downloading','staging','checking','rejecting','exchanging','cleaning','completed','not_fixed','stopped','superseded','needs_staff'])),
	CONSTRAINT "episode_fix_runs_lead_in_set" CHECK ("episode_fix_runs"."lead_episode_id" = ANY ("episode_fix_runs"."episode_ids")),
	CONSTRAINT "episode_fix_runs_old_file_whole" CHECK (("episode_fix_runs"."old_file_id" IS NULL) = ("episode_fix_runs"."old_path" IS NULL) AND ("episode_fix_runs"."old_file_id" IS NULL) = ("episode_fix_runs"."old_size" IS NULL)),
	CONSTRAINT "episode_fix_runs_finished_iff_final" CHECK (("episode_fix_runs"."finished_at" IS NULL) = ("episode_fix_runs"."state" = ANY (ARRAY['diagnosing','remedy','choosing','grabbing','downloading','staging','checking','rejecting','exchanging','cleaning'])))
);--> statement-breakpoint
CREATE TABLE "episode_fix_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"attempt_no" integer NOT NULL,
	"guid" text NOT NULL,
	"indexer_id" integer NOT NULL,
	"release_title" text NOT NULL,
	"normalized_title" text NOT NULL,
	"release" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"grabbed" boolean DEFAULT false NOT NULL,
	"download_id" text,
	"downloaded_at" timestamp with time zone,
	"progress_at" timestamp with time zone,
	"progress_left" bigint,
	"missing_since" timestamp with time zone,
	"unlisted_since" timestamp with time zone,
	"download_size" bigint,
	"staged_file_id" integer,
	"staged_path" text,
	"staged_size" bigint,
	"checks" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"calls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"outcome" text,
	"outcome_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "episode_fix_attempts_outcome_enum" CHECK ("episode_fix_attempts"."outcome" IS NULL OR "episode_fix_attempts"."outcome" = ANY (ARRAY['used','rejected','failed','abandoned']))
);--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD CONSTRAINT "episode_fix_runs_fix_request_id_fix_requests_id_fk" FOREIGN KEY ("fix_request_id") REFERENCES "public"."fix_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD CONSTRAINT "episode_fix_runs_media_item_id_media_items_id_fk" FOREIGN KEY ("media_item_id") REFERENCES "public"."media_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD CONSTRAINT "episode_fix_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "episode_fix_attempts" ADD CONSTRAINT "episode_fix_attempts_run_id_episode_fix_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."episode_fix_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "episode_fix_runs_fix_request_uq" ON "episode_fix_runs" ("fix_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "episode_fix_runs_open_uq" ON "episode_fix_runs" ("series_id","lead_episode_id") WHERE "episode_fix_runs"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX "episode_fix_runs_item_idx" ON "episode_fix_runs" ("media_item_id","created_at" DESC);--> statement-breakpoint
CREATE UNIQUE INDEX "episode_fix_attempts_no_uq" ON "episode_fix_attempts" ("run_id","attempt_no");--> statement-breakpoint
CREATE UNIQUE INDEX "episode_fix_attempts_current_uq" ON "episode_fix_attempts" ("run_id") WHERE "episode_fix_attempts"."outcome" IS NULL;--> statement-breakpoint
CREATE INDEX "episode_fix_attempts_download_idx" ON "episode_fix_attempts" ("download_id") WHERE "episode_fix_attempts"."download_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "fix_requests" DROP CONSTRAINT "fix_requests_reason_enum";--> statement-breakpoint
ALTER TABLE "fix_requests" ADD CONSTRAINT "fix_requests_reason_enum" CHECK ("fix_requests"."reason" = ANY (ARRAY['wont_play_corrupt','wrong_language','wrong_version_quality','missing_subtitles','wrong_content','other','auto']));--> statement-breakpoint
ALTER TABLE "fix_requests" DROP CONSTRAINT "fix_requests_path_enum";--> statement-breakpoint
ALTER TABLE "fix_requests" ADD CONSTRAINT "fix_requests_path_enum" CHECK ("fix_requests"."path_taken" IS NULL OR "fix_requests"."path_taken" = ANY (ARRAY['blocklist_search','delete_search','bazarr_subtitle','checked_swap']));--> statement-breakpoint
ALTER TABLE "app_settings" DROP CONSTRAINT "app_settings_key_enum";--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_key_enum" CHECK ("app_settings"."key" = ANY (ARRAY['trash_skip_admin_gate','trash_default_window_days','trash_relink_enabled','motd','space_targets','space_policy','notify_window','pool_refresh_after_save','final_warning','upload_capacity_mbps','download_capacity_mbps','authentik_owned_groups','authentik_group_map','collection_size_cap','mam_governor_config','arr_queue_cleanup_config','seerr_watchlist_enroll','repair_guide_remedies','playback_known_issue_servers','seerr_issue_bridge','seerr_issue_bridge_smoke','age_guard_ignore_library_fill','episode_fix_engine']));--> statement-breakpoint
ALTER TABLE "sync_runs" DROP CONSTRAINT "sync_runs_run_kind_enum";--> statement-breakpoint
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_run_kind_enum" CHECK ("sync_runs"."run_kind" = ANY (ARRAY['full','incremental','metadata-refresh','trash-batch-sweep','space-policy','notify-outbox','smart-alerts','poster-guard','ai-usage-sync','authentik-users','books-sync','plex-match','mam-governor','goodreads-sync','activity-scan','failure-digest','collections-sync','format-pairing','books-collections-sync','queue-cleanup','watch','watchlist-registry','seerr-issues','title-check','episode-fix']));
