import { and, asc, eq, sql } from 'drizzle-orm';
import { bookListItems, bookLists, type BookListCandidate, type DbClient } from '@hnet/db';
import { resolveDb } from './db-client';
import { BookListRefusedError, isPostgresUniqueViolation, NotFoundError } from './errors';

export type { BookListCandidate } from '@hnet/db';
type Owner = { db?: DbClient; userId: string };

function listName(name: string): string {
  const value = name.trim();
  if (!value || [...value].length > 80)
    throw new BookListRefusedError('List names must be 1 to 80 characters.');
  return value;
}

/** Names are unique per person, ignoring case; say so instead of failing on the index. */
async function uniqueName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (isPostgresUniqueViolation(error))
      throw new BookListRefusedError('You already have a list with that name.');
    throw error;
  }
}

export async function getBookLists(input: Owner) {
  return resolveDb(input.db)
    .select()
    .from(bookLists)
    .where(eq(bookLists.userId, input.userId))
    .orderBy(asc(bookLists.createdAt), asc(bookLists.id));
}

/** Which works sit on which of the person's lists: membership and counts in one read. */
export async function getBookListMembership(input: Owner) {
  return resolveDb(input.db)
    .select({
      itemId: bookListItems.id,
      listId: bookListItems.listId,
      workKey: bookListItems.workKey,
    })
    .from(bookListItems)
    .innerJoin(bookLists, eq(bookLists.id, bookListItems.listId))
    .where(eq(bookLists.userId, input.userId));
}

export async function getBookList(input: Owner & { listId: string }) {
  const db = resolveDb(input.db);
  const [list] = await db
    .select()
    .from(bookLists)
    .where(and(eq(bookLists.id, input.listId), eq(bookLists.userId, input.userId)));
  if (!list) throw new NotFoundError('List not found');
  const items = await db
    .select()
    .from(bookListItems)
    .where(eq(bookListItems.listId, list.id))
    .orderBy(asc(bookListItems.addedAt), asc(bookListItems.id));
  return { ...list, items };
}

export async function createBookList(input: Owner & { name: string }) {
  const name = listName(input.name);
  const [list] = await uniqueName(() =>
    resolveDb(input.db).insert(bookLists).values({ userId: input.userId, name }).returning(),
  );
  return list!;
}

export async function renameBookList(input: Owner & { listId: string; name: string }) {
  const name = listName(input.name);
  const [list] = await uniqueName(() =>
    resolveDb(input.db)
      .update(bookLists)
      .set({ name, updatedAt: new Date() })
      .where(and(eq(bookLists.id, input.listId), eq(bookLists.userId, input.userId)))
      .returning(),
  );
  if (!list) throw new NotFoundError('List not found');
  return list;
}

export async function deleteBookList(input: Owner & { listId: string }): Promise<void> {
  const rows = await resolveDb(input.db)
    .delete(bookLists)
    .where(and(eq(bookLists.id, input.listId), eq(bookLists.userId, input.userId)))
    .returning();
  if (!rows.length) throw new NotFoundError('List not found');
}

export async function addBookListItem(
  input: Owner & { listId?: string | null; book: BookListCandidate },
) {
  if (!/^OL\d+W$/.test(input.book.workKey) || !input.book.title.trim())
    throw new BookListRefusedError('Invalid book');
  const db = resolveDb(input.db);
  return db.transaction(async (tx) => {
    let listId = input.listId;
    if (!listId) {
      // The unique index serializes simultaneous first saves without changing an existing list's name.
      await tx
        .insert(bookLists)
        .values({ userId: input.userId, name: 'Want to read' })
        .onConflictDoNothing();
      const [list] = await tx
        .select()
        .from(bookLists)
        .where(
          and(eq(bookLists.userId, input.userId), sql`lower(${bookLists.name}) = 'want to read'`),
        );
      listId = list!.id;
    }
    const [list] = await tx
      .select()
      .from(bookLists)
      .where(and(eq(bookLists.id, listId), eq(bookLists.userId, input.userId)))
      .for('update');
    if (!list) throw new NotFoundError('List not found');
    const [item] = await tx
      .insert(bookListItems)
      .values({ listId, workKey: input.book.workKey, snapshot: input.book })
      .onConflictDoUpdate({
        target: [bookListItems.listId, bookListItems.workKey],
        set: { workKey: sql`${bookListItems.workKey}` },
      })
      .returning();
    return item!;
  });
}

export async function removeBookListItem(input: Owner & { itemId: string }): Promise<void> {
  const db = resolveDb(input.db);
  await db.transaction(async (tx) => {
    const [item] = await tx
      .select({ id: bookListItems.id })
      .from(bookListItems)
      .innerJoin(bookLists, eq(bookLists.id, bookListItems.listId))
      .where(and(eq(bookListItems.id, input.itemId), eq(bookLists.userId, input.userId)))
      .for('update');
    if (!item) throw new NotFoundError('List item not found');
    await tx.delete(bookListItems).where(eq(bookListItems.id, item.id));
  });
}
