-- ADR-126 / DESIGN-055 D-05: season-bound aliases with a verified Sonarr parse receipt.
ALTER TABLE "mislabel_block_terms" DROP CONSTRAINT "mislabel_block_terms_kind_enum";--> statement-breakpoint
ALTER TABLE "mislabel_block_terms" ADD CONSTRAINT "mislabel_block_terms_kind_enum" CHECK ("mislabel_block_terms"."kind" = ANY (ARRAY['group','pair','double','alias','alias_off_season']));--> statement-breakpoint
ALTER TABLE "mislabel_block_terms" ADD COLUMN "mapping_receipt" jsonb;--> statement-breakpoint
ALTER TABLE "mislabel_block_terms" ADD CONSTRAINT "mislabel_block_terms_mapping_iff_off_season" CHECK (
  ("kind" = 'alias_off_season') = ("mapping_receipt" IS NOT NULL)
  AND ("kind" <> 'alias_off_season' OR ("origin" = 'staff' AND jsonb_typeof("mapping_receipt") = 'object'))
);
