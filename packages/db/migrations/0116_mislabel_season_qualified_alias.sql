-- ADR-125 / DESIGN-055 D-05: extend the Mislabel Block name kinds with a season-qualified alias.
ALTER TABLE "mislabel_block_terms" DROP CONSTRAINT "mislabel_block_terms_kind_enum";--> statement-breakpoint
ALTER TABLE "mislabel_block_terms" ADD CONSTRAINT "mislabel_block_terms_kind_enum" CHECK ("mislabel_block_terms"."kind" = ANY (ARRAY['group','pair','double','alias','alias_season']));
