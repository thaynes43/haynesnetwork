-- ADR-127 / DESIGN-056 D-01 — anonymous work/edition search snapshots; no user attribution.
CREATE TABLE "book_search_cache" (
  "key" text PRIMARY KEY NOT NULL,
  "payload" jsonb NOT NULL,
  "fetched_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "book_search_cache_fetched_at_idx" ON "book_search_cache" ("fetched_at");
