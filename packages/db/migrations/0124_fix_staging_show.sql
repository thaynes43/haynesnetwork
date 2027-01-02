-- OpenProject #1646 (DESIGN-055 D-16 decision 16) - the Staging Show. Journal idx 117. ADDITIVE: the setting key `fix_staging_show`, and on
-- episode_fix_runs which show a run uses and its folder, where the safe copy of the old file lies, and when that show was empty again.
-- (1) One run at a time uses the Staging Show, and none after one that left its safe copy there: the unique index.
-- (2) An older image does not know these runs, so it must not take one. It sets `lease_owner` and leaves `lease_knows` as it was: the CHECK
--     refuses that, and its whole job fails. No rollback with such a run open (docs/ops/004).
-- Rows from before have no Staging Show, so neither touches them.
ALTER TABLE "app_settings" DROP CONSTRAINT "app_settings_key_enum";--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_key_enum" CHECK ("app_settings"."key" = ANY (ARRAY['trash_skip_admin_gate','trash_default_window_days','trash_relink_enabled','motd','space_targets','space_policy','notify_window','pool_refresh_after_save','final_warning','upload_capacity_mbps','download_capacity_mbps','authentik_owned_groups','authentik_group_map','collection_size_cap','mam_governor_config','arr_queue_cleanup_config','seerr_watchlist_enroll','repair_guide_remedies','playback_known_issue_servers','seerr_issue_bridge','seerr_issue_bridge_smoke','age_guard_ignore_library_fill','episode_fix_engine','one_press_fix','fix_staging_show']));--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD COLUMN "staging_series_id" integer;--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD COLUMN "staging_folder" text;--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD COLUMN "safe_episode_ids" integer[] DEFAULT '{}'::integer[] NOT NULL;--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD COLUMN "safe_copy" jsonb;--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD COLUMN "staging_cleared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD COLUMN "lease_knows" text;--> statement-breakpoint
ALTER TABLE "episode_fix_runs" ADD CONSTRAINT "episode_fix_runs_lease_knows" CHECK ("episode_fix_runs"."staging_series_id" IS NULL OR "episode_fix_runs"."lease_owner" IS NULL OR "episode_fix_runs"."lease_knows" IS NOT DISTINCT FROM "episode_fix_runs"."lease_owner");--> statement-breakpoint
CREATE UNIQUE INDEX "episode_fix_runs_staging_show_uq" ON "episode_fix_runs" USING btree (("episode_fix_runs"."staging_series_id" IS NOT NULL)) WHERE "episode_fix_runs"."staging_series_id" IS NOT NULL AND "episode_fix_runs"."staging_cleared_at" IS NULL;
