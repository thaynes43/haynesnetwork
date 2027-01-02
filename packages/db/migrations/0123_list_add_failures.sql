-- OpenProject #1648 (DESIGN-056 D-11). Journal idx 116. ADDITIVE: how many adds in a row LazyLibrarian did not take for a list
-- request's chosen book, so a failed add is tried again at the next run, then after 6 and 24 hours, before the Mint Backoff's days.
-- It defaults to 0, so every existing row starts at 0. Single writer packages/domain/src/book-list-requests.ts (and the
-- English-edition switch, which sets it to 0). The previous image never names it: a further failed add then waits as it did before.
-- A down-migration drops the column.
ALTER TABLE "book_requests" ADD COLUMN "list_add_failures" integer DEFAULT 0 NOT NULL;
