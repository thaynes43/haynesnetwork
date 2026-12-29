// ADR-127 / DESIGN-056 D-07 (PLAN-092 S3) — native book lists: search, personal lists, and requests. A request asks
// for both formats, one row each (ADR-128).
// Every procedure sits behind the `integrations` section, and the acting user id is always the session's: another
// person's list, item or request answers NOT_FOUND, for an admin too. Only `search` calls outside this app.
import { z } from 'zod';
import {
  addBookListItem,
  createBookList,
  deleteBookList,
  getBookList,
  getBookListMembership,
  getBookLists,
  getListBookStates,
  getListRequestViews,
  listBookRequestable,
  openLibraryCoverUrl,
  removeBookListItem,
  renameBookList,
  requestListBook,
  searchBooks,
  type ListBookState,
  type ListRequestFormatView,
} from '@hnet/domain';
import { bookCandidateSchema, type BookCandidate } from '@hnet/openlibrary';
import { mapDomainErrors, resolveOpenLibraryClient, router, type SessionUser } from '../trpc';
import { effectiveSectionLevel, integrationsProcedure } from '../middleware/role';

// Postgres text cannot hold NUL, and a snapshot is stored whole, so bound what a caller may send.
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !value.includes('\0'), 'Unsupported character');
const workKey = z.string().regex(/^OL\d{1,18}W$/);
const format = z.enum(['ebook', 'audiobook']);
const id = z.string().uuid();

const searchInput = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('any'), text: text(300) }),
  z.object({ mode: z.literal('title'), title: text(300), author: text(300).optional() }),
  z.object({ mode: z.literal('isbn'), isbn: text(40) }),
]);

const bookInput = bookCandidateSchema.extend({
  workKey,
  title: text(1_000),
  authors: z.array(text(500)).max(500),
  languages: z.array(text(40)).max(500),
  edition: z
    .object({
      key: z.string().regex(/^OL\d{1,18}M$/),
      title: text(1_000),
      isbn13: z
        .string()
        .regex(/^97[89]\d{10}$/)
        .nullable(),
      language: text(40).nullable(),
    })
    .nullable(),
});

const coverUrl = (coverId: number | null) => (coverId ? openLibraryCoverUrl(coverId) : null);

/** The library page belongs to the `books` section: only a person who can open it gets a link. */
function stateFor(user: SessionUser) {
  const canOpen = effectiveSectionLevel(user.role, 'books') !== 'disabled';
  return (state: ListBookState) => ({
    label: state.label,
    libraryItemId: canOpen ? state.libraryItemId : null,
  });
}

function bookWire(
  book: BookCandidate,
  states: Awaited<ReturnType<typeof getListBookStates>>,
  user: SessionUser,
) {
  const state = stateFor(user);
  return {
    book,
    coverUrl: coverUrl(book.coverId),
    requestable: listBookRequestable(book),
    states: {
      ebook: state(states[book.workKey]!.ebook),
      audiobook: state(states[book.workKey]!.audiobook),
    },
  };
}

export const bookListsRouter = router({
  /** A mutation so the words travel in a POST body (never an access-logged URL) and run only on submit. */
  search: integrationsProcedure.input(searchInput).mutation(({ ctx, input }) =>
    mapDomainErrors(async () => {
      const found = await searchBooks({
        db: ctx.db,
        client: resolveOpenLibraryClient(ctx),
        query: input,
      });
      if (found.outcome === 'unavailable') return found;
      const states = await getListBookStates({
        db: ctx.db,
        userId: ctx.user.id,
        works: found.books,
      });
      return {
        outcome: 'ok' as const,
        stale: found.stale,
        books: found.books.map((book) => bookWire(book, states, ctx.user)),
      };
    }),
  ),

  lists: integrationsProcedure.query(async ({ ctx }) => {
    const [lists, items] = await Promise.all([
      getBookLists({ db: ctx.db, userId: ctx.user.id }),
      getBookListMembership({ db: ctx.db, userId: ctx.user.id }),
    ]);
    return lists.map((list) => ({
      id: list.id,
      name: list.name,
      workKeys: items.filter((item) => item.listId === list.id).map((item) => item.workKey),
    }));
  }),

  list: integrationsProcedure.input(z.object({ listId: id })).query(({ ctx, input }) =>
    mapDomainErrors(async () => {
      const list = await getBookList({ db: ctx.db, userId: ctx.user.id, listId: input.listId });
      const works = list.items.map((item) => item.snapshot);
      const states = await getListBookStates({ db: ctx.db, userId: ctx.user.id, works });
      return {
        id: list.id,
        name: list.name,
        items: list.items.map((item) => ({
          itemId: item.id,
          ...bookWire(item.snapshot, states, ctx.user),
        })),
      };
    }),
  ),

  createList: integrationsProcedure
    .input(z.object({ name: text(400) }))
    .mutation(({ ctx, input }) =>
      mapDomainErrors(async () => {
        const list = await createBookList({ db: ctx.db, userId: ctx.user.id, name: input.name });
        return { id: list.id, name: list.name };
      }),
    ),

  renameList: integrationsProcedure
    .input(z.object({ listId: id, name: text(400) }))
    .mutation(({ ctx, input }) =>
      mapDomainErrors(async () => {
        const list = await renameBookList({ db: ctx.db, userId: ctx.user.id, ...input });
        return { id: list.id, name: list.name };
      }),
    ),

  deleteList: integrationsProcedure.input(z.object({ listId: id })).mutation(({ ctx, input }) =>
    mapDomainErrors(async () => {
      await deleteBookList({ db: ctx.db, userId: ctx.user.id, listId: input.listId });
      return { ok: true };
    }),
  ),

  /** No `listId` saves to "Want to read", created on the first save. Saving twice keeps the one item. */
  addItem: integrationsProcedure
    .input(z.object({ listId: id.nullish(), book: bookInput }))
    .mutation(({ ctx, input }) =>
      mapDomainErrors(async () => {
        const item = await addBookListItem({ db: ctx.db, userId: ctx.user.id, ...input });
        return { itemId: item.id, listId: item.listId };
      }),
    ),

  removeItem: integrationsProcedure.input(z.object({ itemId: id })).mutation(({ ctx, input }) =>
    mapDomainErrors(async () => {
      await removeBookListItem({ db: ctx.db, userId: ctx.user.id, itemId: input.itemId });
      return { ok: true };
    }),
  ),

  /**
   * ADR-128: one press asks for the book, so both formats, one row each (D-04); a second press or a retry returns the
   * same two. `format` is what a page from before ADR-128 still sends: it is accepted and ignored.
   */
  request: integrationsProcedure
    .input(z.object({ workKey, format: format.optional() }))
    .mutation(({ ctx, input }) =>
      mapDomainErrors(async () => {
        const rows = await requestListBook({
          db: ctx.db,
          userId: ctx.user.id,
          workKey: input.workKey,
        });
        return { requestIds: { ebook: rows.ebook.id, audiobook: rows.audiobook.id } };
      }),
    ),

  /** One entry per work, newest request first, its ebook and audiobook side by side (D-08). */
  requests: integrationsProcedure.query(async ({ ctx }) => {
    const state = stateFor(ctx.user);
    const views = await getListRequestViews({ db: ctx.db, userId: ctx.user.id });
    const slot = (format: ListRequestFormatView) => ({
      /** False while this format has no row: a request from before ADR-128, until the next pass adds it (never beside
       *  a parked row). */
      requested: format.requestId !== null,
      ...state(format.state),
    });
    return views.map((view) => ({
      workKey: view.workKey,
      title: view.title,
      authors: view.authors,
      coverUrl: coverUrl(view.coverId),
      requestedAt: view.requestedAt.toISOString(),
      formats: { ebook: slot(view.formats.ebook), audiobook: slot(view.formats.audiobook) },
    }));
  }),
});
