-- DESIGN-055 D-16 decision 14 (OpenProject #1562). Journal idx 113. ADDITIVE: the Keep Mark of a Fix Run (T-358), the quality of the
-- file being replaced, the mark written over it, and the intent and result of every such write. Null: no mark was ever set.
-- Single writer packages/domain/src/episode-fix-run.ts. The previous image neither reads nor writes the column. It does not take
-- a mark off either, so no rollback with an open run, as for 0119 (docs/ops/020). A down-migration drops the column: read the
-- files that still have a mark first.
ALTER TABLE "episode_fix_runs" ADD COLUMN "keep_mark" jsonb;
