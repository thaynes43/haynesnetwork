import { sql } from 'drizzle-orm';
import {
  check,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './users';

/** DESIGN-056 D-02. Stored in full so list reads never depend on a metadata service. */
export interface BookListCandidate {
  workKey: string;
  title: string;
  authors: string[];
  firstPublishYear: number | null;
  coverId: number | null;
  languages: string[];
  edition: { key: string; title: string; isbn13: string | null; language: string | null } | null;
}

export const bookLists = pgTable(
  'book_lists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('book_lists_name_length', sql`char_length(btrim(${t.name})) BETWEEN 1 AND 80`),
    uniqueIndex('book_lists_user_name_unique').on(t.userId, sql`lower(${t.name})`),
  ],
);

export const bookListItems = pgTable(
  'book_list_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    listId: uuid('list_id')
      .notNull()
      .references(() => bookLists.id, { onDelete: 'cascade' }),
    workKey: text('work_key').notNull(),
    snapshot: jsonb('snapshot').$type<BookListCandidate>().notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('book_list_items_list_work_unique').on(t.listId, t.workKey)],
);
