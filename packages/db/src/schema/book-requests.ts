import {
  integer,
  pgTable,
  uuid,
  text,
  timestamp,
  check,
  unique,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './users';
import { userIntegrations } from './user-integrations';
import { integrationShelfItems } from './integration-shelf-items';
import { booksItems } from './books-items';
import { booksCollections } from './books-collections';
import { BOOK_REQUEST_ORIGINS, BOOK_REQUEST_STATUSES } from './enums';
import type { BookRequestOrigin, BookRequestStatus } from './enums';

const REQUEST_STATUS_SQL_LIST = BOOK_REQUEST_STATUSES.map((s) => `'${s}'`).join(',');
const REQUEST_ORIGIN_SQL_LIST = BOOK_REQUEST_ORIGINS.map((o) => `'${o}'`).join(',');

/**
 * ADR-055 / DESIGN-028 (PLAN-044 — Goodreads requests MVP) — the request / Missing LEDGER: one row per
 * shelf want that is NOT in the library, tracking BOTH formats (owner ruling — "we grab both so it's one
 * for all"). Each format carries its own lifecycle status (requested → wanted → grabbed → landed, or the
 * per-format `missing` — the *arr wanted/missing idiom, R3). `matched_books_item_id` links the library
 * mirror when the item is (or becomes) present; `ll_book_id` is the LazyLibrarian book id the pushes used.
 *
 * ADR-046 STANDS: books_items stays a pure mirror — request/Missing state lives HERE, never bolted onto
 * the mirror. Single-writer (@hnet/domain book-request-events.ts is the only write path, guard-listed). ADR-101
 * (issue #741, superseding ADR-055's "unaudited" for this table): every mint, change and delete records a Request
 * Event in `book_request_events`, in the same transaction; the bookkeeping stamps record none. The USER-initiated
 * manual "Search again" also writes a `permission_audit` row (request_book_search) — R3/AC-04.
 *
 * ADR-065 / DESIGN-036 (PLAN-050 — book ⇄ audiobook pairing) widens the ledger with the SYSTEM-WANT
 * seat: `origin` discriminates who minted the row ('goodreads' = a user's shelf want, the keys above
 * NOT NULL; 'pairing' = the estate's want for an unpaired library title's missing format — no user, no
 * shelf, `pairing_books_item_id` names the anchor). The origin↔keys coherence is CHECK-enforced and a
 * partial unique caps the ledger at ONE pairing want per anchor item for its LIFETIME (the missing
 * format is implied by the anchor's media_kind; the pair reconcile self-heals a both-landed want when
 * its pair breaks). On a pairing want the HELD format sits `landed`; only the missing format
 * runs the lifecycle. One ledger, one status machine, one reconcile path — never a parallel table.
 */
export const bookRequests = pgTable(
  'book_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The minting user's integration. NULL ⇔ a system want (origin='pairing') — ADR-065 C-03. */
    integrationId: uuid('integration_id').references(() => userIntegrations.id, {
      onDelete: 'cascade',
    }),
    /** The shelf want this request was minted from — one request per shelf item. NULL ⇔ origin='pairing'. */
    shelfItemId: uuid('shelf_item_id').references(() => integrationShelfItems.id, {
      onDelete: 'cascade',
    }),
    /** WHO minted the row: 'goodreads' (a user's shelf want) | 'pairing' (the estate's system want). */
    origin: text('origin').$type<BookRequestOrigin>().notNull().default('goodreads'),
    /**
     * ADR-065 — the ANCHOR library item whose MISSING format this pairing want fills (a `book` anchor
     * wants the audiobook; an `audiobook` anchor wants the ebook). NULL ⇔ origin='goodreads'. Distinct
     * from `matched_books_item_id` (which links the want's OWN format into the library and stays NULL
     * on a pairing want — the wanted composition excludes matched rows).
     */
    pairingBooksItemId: uuid('pairing_books_item_id').references(() => booksItems.id, {
      onDelete: 'cascade',
    }),
    /**
     * DESIGN-038 D-13 (migration 0068) — the COLLECTION this want belongs to (origin='collection'). A
     * books/audiobooks collection's MISSING member, minted from Libretto's `listMissingMembers(recipeId)`.
     * NULL ⇔ origin!='collection'. ON DELETE CASCADE: a vanished mirror collection cascade-drops its wants
     * (no orphans). Rebuildable derived cache of Libretto's current missing set (the plex_collection_members
     * wanted-row class) — the wanted pass reconcile-DELETES a want whose member is no longer missing.
     */
    collectionId: uuid('collection_id').references(() => booksCollections.id, {
      onDelete: 'cascade',
    }),
    /**
     * DESIGN-038 D-13 — the STABLE per-member key within the collection (ISBN-13 → identifier → normalized
     * title), the idempotency key: the mint upserts on (collection_id, collection_member_ref) so a re-run
     * never dupes a want. NULL ⇔ origin!='collection'.
     */
    collectionMemberRef: text('collection_member_ref'),
    listUserId: uuid('list_user_id').references(() => users.id, { onDelete: 'cascade' }),
    listWorkKey: text('list_work_key'),
    listFormat: text('list_format').$type<'ebook' | 'audiobook'>(),
    listIsbn13: text('list_isbn13'),
    /** The library mirror match, when present (ISBN → title/author). Null = not (yet) in the library. */
    matchedBooksItemId: uuid('matched_books_item_id').references(() => booksItems.id, {
      onDelete: 'set null',
    }),
    /** The LazyLibrarian book id the pushes used (the GB volume id resolved for addBook). Nullable. */
    llBookId: text('ll_book_id'),
    /** Denormalized title/author snapshot for the wall (survives a shelf-item edit). */
    title: text('title').notNull(),
    author: text('author'),
    /** Per-format lifecycle status. Books queue BOTH ebook+audio; a comic uses comic_status instead. */
    ebookStatus: text('ebook_status').$type<BookRequestStatus>().notNull().default('requested'),
    audioStatus: text('audio_status').$type<BookRequestStatus>().notNull().default('requested'),
    /**
     * ADR-056 / PLAN-046 — the COMIC format lifecycle. NULL ⇒ this request is NOT a comic (a book/audiobook
     * want — the ebook/audio path above). Non-null ⇒ a comic (Kapowarr's domain, never LazyLibrarian's):
     * `comic_status` IS the actionable state (requested → wanted → grabbed → landed / missing) and ebook/audio
     * stay 'missing' (N/A for a comic). The comic-ness discriminator the API/wall + force-search dispatch read.
     */
    comicStatus: text('comic_status').$type<BookRequestStatus>(),
    /** ADR-056 — the LOCAL Kapowarr volume id the routing added (the ll_book_id analog: reconcile + force-search key). */
    kapowarrVolumeId: text('kapowarr_volume_id'),
    /** ADR-056 — the resolved ComicVine volume id (audit/debug + dedupe against a search result's already_added). */
    comicvineId: text('comicvine_id'),
    /**
     * Why this request is NOT routed (null = routed / routable, the normal case). v1 value:
     * 'comic' — a comic-classified want that could NOT be routed to Kapowarr this run (Kapowarr unreachable /
     * blocked / no ComicVine match), so it stays PARKED in comic_status='requested'. Once Kapowarr routes it
     * (comic_status='wanted', kapowarr_volume_id set) this clears to NULL. `comic_status IS NOT NULL` — not
     * this column — is the durable "is a comic" signal (a parked comic still carries comic_status). (ADR-056.)
     * Pairing wants park with 'wrong_volume' (omnibus repair), 'multi_book' / 'no_book' (#661) and
     * 'foreign_language' (#700: the anchor or its LazyLibrarian book is not English — the F10 rule).
     * Any non-comic want (goodreads, pairing, collection) parks 'no_english_edition' (#719): its LazyLibrarian book is
     * not English and Google Books has no English edition of the same work to switch to.
     */
    unroutableReason: text('unroutable_reason'),
    /** When a manual "Search again" last fired a real LL searchBook (audited). Nullable. */
    lastSearchedAt: timestamp('last_searched_at', { withTimezone: true }),
    /** When the sync last reconciled LL statuses into this row. Nullable. */
    lastReconciledAt: timestamp('last_reconciled_at', { withTimezone: true }),
    /**
     * Issue #668 (owner ruling 2026-10-04) — when this want's ONE re-request ended: LazyLibrarian took the book back
     * (addBook + queueBook), or refused it on three separate days. NULL = not yet. Never cleared, so a want lost
     * again stays settled `missing`. Migration 0089.
     */
    llRerequestedAt: timestamp('ll_rerequested_at', { withTimezone: true }),
    /** Issue #668 — hand-offs LazyLibrarian refused (addBook answered false / the book never appeared). */
    llRerequestFailures: integer('ll_rerequest_failures').notNull().default(0),
    /** Issue #668 — the last refusal; a refused want is tried again on the next Google Books quota-day. */
    llRerequestFailedAt: timestamp('ll_rerequest_failed_at', { withTimezone: true }),
    /** Issue #668 — when the re-request's `addBook` went through (not set by a queue-only hand-back). Migration 0090. */
    llRerequestAddedAt: timestamp('ll_rerequest_added_at', { withTimezone: true }),
    /**
     * Issue #719 (migration 0091) — when the app last looked for an ENGLISH EDITION of this want's book (its
     * LazyLibrarian book was non-English, F10). At most one look per request per Google Books quota-day, whatever the
     * answer, so a lookup that found nothing is not repeated every run. NULL = never looked. Set by the single writers
     * `switchRequestToEnglishEdition` / `parkRequestNoEnglishEdition` / `stampEnglishEditionTried`.
     */
    englishEditionTriedAt: timestamp('english_edition_tried_at', { withTimezone: true }),
    /**
     * Issue #740 (migration 0094) — the Mint Backoff of a pairing want: how many Google Books lookups in a row found no
     * usable book for the identity in `mint_backoff_key`. Reset to 0 when a lookup resolves. Written by the pairing
     * mint's single writer (`upsertPairingWant`) and, for a list request, by `runListBookRequests` (DESIGN-056 D-05),
     * where a failed add keeps this count and adds to `list_add_failures` instead (D-11).
     */
    mintBackoffCount: integer('mint_backoff_count').notNull().default(0),
    /**
     * Issue #740 — no Google Books lookup for this want before this time (1, 3, 7, then 30 days after a miss). For a
     * list request whose add failed, also no add before it: the next run, then 6 and 24 hours, then those days
     * (DESIGN-056 D-11).
     */
    mintBackoffUntil: timestamp('mint_backoff_until', { withTimezone: true }),
    /**
     * Issue #740 — the identity the misses were counted for (title key, author, ISBN). A want whose anchor's identity no
     * longer matches it is looked up at once, whatever `mint_backoff_until` says.
     */
    mintBackoffKey: text('mint_backoff_key'),
    /**
     * OP1648 (DESIGN-056 D-11, migration 0123) — a list request's failed adds in a row for its chosen book: after
     * `addBook`, LazyLibrarian still does not list it (refused, not listed, an unusable read, or the call threw). The
     * wait is in `mint_backoff_until`. Back to 0 when LazyLibrarian lists the book, and when `ll_book_id` is cleared or
     * changes. Written by `runListBookRequests` and, to 0, `switchRequestToEnglishEdition`; 0 on every other row. Like
     * the Mint Backoff, a Request Event does not record it.
     */
    listAddFailures: integer('list_add_failures').notNull().default(0),
    /**
     * Issue #771 (migration 0095) — the LazyLibrarian book a collection want gave up because LazyLibrarian credits it to
     * another author than the member's (the Author Check, T-286). The wants pass then resolves the member again with
     * its author; if that resolve names this same book, the book is the member's after all (its author is written
     * another way) and the check no longer applies to it. Written only by `releaseWrongAuthorCollectionWant`.
     */
    wrongAuthorLlBookId: text('wrong_author_ll_book_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'book_requests_ebook_status_enum',
      sql`${t.ebookStatus} = ANY (ARRAY[${sql.raw(REQUEST_STATUS_SQL_LIST)}])`,
    ),
    check(
      'book_requests_audio_status_enum',
      sql`${t.audioStatus} = ANY (ARRAY[${sql.raw(REQUEST_STATUS_SQL_LIST)}])`,
    ),
    // ADR-056 / PLAN-046 — comic_status is nullable (NULL ⇒ not a comic); when set it is one of the five
    // BOOK_REQUEST_STATUSES (kept in lockstep with the const via REQUEST_STATUS_SQL_LIST).
    check(
      'book_requests_comic_status_enum',
      sql`${t.comicStatus} IS NULL OR ${t.comicStatus} = ANY (ARRAY[${sql.raw(REQUEST_STATUS_SQL_LIST)}])`,
    ),
    // ADR-065 — origin is one of the two known minters.
    check(
      'book_requests_origin_enum',
      sql`${t.origin} = ANY (ARRAY[${sql.raw(REQUEST_ORIGIN_SQL_LIST)}])`,
    ),
    // ADR-065 C-03 / DESIGN-038 D-13 — origin↔keys coherence: a goodreads want carries its
    // shelf+integration keys; a pairing want carries its library anchor; a collection want carries its
    // collection + member ref. No half-keyed row is representable.
    check(
      'book_requests_origin_keys',
      sql`(${t.origin} = 'goodreads' AND ${t.shelfItemId} IS NOT NULL AND ${t.integrationId} IS NOT NULL) OR (${t.origin} = 'pairing' AND ${t.pairingBooksItemId} IS NOT NULL) OR (${t.origin} = 'collection' AND ${t.collectionId} IS NOT NULL AND ${t.collectionMemberRef} IS NOT NULL) OR (${t.origin} = 'list' AND ${t.listUserId} IS NOT NULL AND ${t.listWorkKey} IS NOT NULL AND ${t.listFormat} IS NOT NULL)`,
    ),
    check(
      'book_requests_list_keys',
      sql`(${t.origin} = 'list' AND ${t.integrationId} IS NULL AND ${t.shelfItemId} IS NULL AND ${t.pairingBooksItemId} IS NULL AND ${t.collectionId} IS NULL AND ${t.collectionMemberRef} IS NULL AND ${t.comicStatus} IS NULL AND ${t.listFormat} IN ('ebook', 'audiobook') AND ((${t.listFormat} = 'ebook' AND ${t.audioStatus} = 'landed') OR (${t.listFormat} = 'audiobook' AND ${t.ebookStatus} = 'landed'))) OR (${t.origin} <> 'list' AND ${t.listUserId} IS NULL AND ${t.listWorkKey} IS NULL AND ${t.listFormat} IS NULL AND ${t.listIsbn13} IS NULL)`,
    ),
    uniqueIndex('book_requests_list_work_format_unique')
      .on(t.listUserId, t.listWorkKey, t.listFormat)
      .where(sql`${t.origin} = 'list'`),
    // One request per shelf item (the mint is upsert-on-conflict on this key; NULLs — the pairing
    // wants — are exempt by Postgres unique semantics).
    unique('book_requests_shelf_item_unique').on(t.shelfItemId),
    // ADR-065 C-03 — ONE pairing want per anchor item for its LIFETIME (the missing format is implied
    // by the anchor's media_kind, so the row IS the (item, format) want). Self-healing: the pair
    // reconcile resets a both-landed want's missing format to 'requested' when its pair breaks.
    uniqueIndex('book_requests_pairing_item_unique')
      .on(t.pairingBooksItemId)
      .where(sql`${t.pairingBooksItemId} IS NOT NULL`),
    // DESIGN-038 D-13 — ONE collection want per (collection, member) — the idempotency key the wanted
    // pass upserts on; goodreads/pairing rows (collection_id NULL) never collide (Postgres unique NULLs).
    uniqueIndex('book_requests_collection_member_unique')
      .on(t.collectionId, t.collectionMemberRef)
      .where(sql`${t.origin} = 'collection'`),
    // The requests/Missing wall reads one integration's requests.
    index('book_requests_integration_idx').on(t.integrationId),
    // DESIGN-038 D-13 — the collection drill's collection-scoped wanted read.
    index('book_requests_collection_idx').on(t.collectionId),
  ],
);

export type BookRequestRow = typeof bookRequests.$inferSelect;
export type BookRequestInsert = typeof bookRequests.$inferInsert;
