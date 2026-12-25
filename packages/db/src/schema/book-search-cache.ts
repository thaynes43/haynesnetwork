import { pgTable, text, jsonb, timestamp, index } from 'drizzle-orm/pg-core';

/** ADR-127 / DESIGN-056 D-01 — shared anonymous search snapshots, written by book-search.ts. */
export const bookSearchCache = pgTable(
  'book_search_cache',
  {
    key: text('key').primaryKey(),
    payload: jsonb('payload').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
  },
  (table) => [index('book_search_cache_fetched_at_idx').on(table.fetchedAt)],
);
