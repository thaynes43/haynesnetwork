# DESIGN-056: Native book lists and requests

- **Status:** Accepted
- **Last updated:** 2026-12-28
- **Satisfies:** PRD-001 R-273; governed by ADR-127, ADR-055, ADR-101

## Overview

Find a book, save it to a personal list, and separately ask for its ebook or audiobook. The app keeps the lists. The existing LazyLibrarian path does the looking.

## Detailed design

### D-01 Search (`@hnet/openlibrary`, `packages/domain/src/book-search.ts`)

`GET https://openlibrary.org/search.json` with `fields=` naming only what is used, `limit=20`. Three modes: any words (`q`), title and author (`title`, `author`), ISBN (`q=isbn:<13>`; a valid ISBN-10 is converted, a bad check digit is refused before any call). The search runs on submit, never per keystroke.

- **Editions:** `editions` and its subfields are asked for only with an author or an ISBN. They more than double the time of a broad search (measured from the live pods, 2026-12-28: median 6.2 s with them, 2.7 s without). A book found without them is saved with no edition, and its request is resolved by title and author.
- **Client:** 15 s timeout, one attempt, zod-validated, no key. Open Library ends a slow search itself, with a 503 after 10 to 12 s, so the timeout sits just past that. `User-Agent: book-list-app/1.0`. It carries no name, address or project name, so the anonymous limit of 1 request a second applies.
- **Limit:** one call a second across all replicas, through `consumeRateLimit` (`openlibrary:search`, 1 s, max 1). A caller that misses waits for the next window, at most 3 times, then gets `unavailable`.
- **Slow or failed words:** Open Library cannot answer some broad words at all ("educated", "war", "the secret"), but finds them as titles. A word search that has not answered in 4 s, or has failed, gets a title search beside it, in its own one-second slot. The words decide whenever they answer, because as titles an author's name finds only the books about them. The title's books are used only when the words fail, and count as fresh for one hour, not 24. An empty title search leaves the failure standing. After a 429 no second call goes out.
- **Cache:** `book_search_cache` (key = mode and normalised query, payload, `fetched_at`). Under 24 hours old it answers with no call. After a failure, an entry up to 30 days old answers with `stale: true`. Rows over 30 days old are deleted when a search writes.
- **Result:** `{ outcome: 'ok', stale, books }` or `{ outcome: 'unavailable', retryAfterSeconds }`. An empty `books` means Open Library answered and had nothing. A malformed body is `unavailable`. Failures are never cached.
- **Log:** each search that reaches Open Library writes one line, `book search answered` or `book search failed`, with the mode, the time taken, and which search answered or the reason (`timeout`, `http_503`, `network`, `bad_answer`, `rate_limited`).
- **Privacy:** query text is not logged and is not stored with a user id.

### D-02 Work and edition

`BookCandidate`: `workKey` (`OL…W`), `title`, `authors[]`, `firstPublishYear`, `coverId`, `languages[]`, and `edition` (`key`, `title`, `isbn13`, `language`), which is the edition Open Library matched, or null. Results are one per work. An ISBN search keeps the edition with that ISBN. Open Library does not reliably say whether an edition is audio, so format is the person's choice at request time and never inferred.

### D-03 Lists (`packages/domain/src/book-lists.ts`, the single writer)

- `book_lists`: `id`, `user_id` (cascade), `name` (1 to 80 characters, unique per user ignoring case), timestamps.
- `book_list_items`: `id`, `list_id` (cascade), `work_key`, the D-02 snapshot, `added_at`; unique (`list_id`, `work_key`).

Create, rename and delete a list; add and remove a book. Adding with no list creates "Want to read". Adding twice returns the existing item. Every call takes the acting user's id, and another person's list or item answers `NOT_FOUND`. An admin has no special access to lists.

### D-04 Requests (origin `list`)

Migration 0117 adds `list_user_id` (cascade), `list_work_key`, `list_format` (`ebook` or `audiobook`) and `list_isbn13` to `book_requests`, adds `list` to the origin enum and coherence checks, and adds a partial unique index on the first three. As with pairing and collection wants, the format that was not asked for sits `landed` in its status column. No reader may show that as held: a list request's state comes only from `list_format`.

`requestListBook` inserts, or returns the existing row. It needs the book on one of the caller's lists. It refuses a work whose known languages do not include English (the F10 rule), with the reason in words. It makes no outside call, so an outage cannot lose or double a request.

Every place that branches on origin is reviewed for `list`: LazyLibrarian Release (`llAcquiredFormats` returns the one format), the gone rule, the English-edition pass, wrong-volume repair, format pairing, the Wanted wall and detail, and Request Events. **A list request never asks LazyLibrarian for the other format.**

### D-05 The hand-off pass (`packages/domain/src/book-list-requests.ts`)

Hosted in the hourly `goodreads-sync` run, after the integrations and before the Release drain, whether or not any integration exists. For each open list request:

1. **Library first.** A live `books_items` row of the wanted media kind, matched by full title key and agreeing authors, lands it. The other kind never does. A Kavita row is a series: each book it holds is matched by its own title and Writers, never by the series title (so a series called “… Trilogy” still answers for its books), and a later volume that carries only the series name does not stand for the first book (added 2026-12-28; before, a series of two or more books never matched).
2. **Resolve.** With no `ll_book_id`: `guardedGbResolve` by ISBN then title and author, on the `goodreads` budget slice. The volume must be English, not a comic, not an omnibus, and pass `llBookMismatch` and `llBookAuthorMismatch`. A miss uses the existing Mint Backoff (1, 3, 7, 30 days). A quota or network failure is not a miss and leaves the request as it was.
3. **Push** the one format: `addBook` only when LazyLibrarian lacks the book, then `queueBook`, then one `searchBook`, with the existing held, downloading, language and mismatch guards and the recent-search rule. The run's `searchCoverage` map is shared.
4. **Reconcile** from one `getAllBooks` snapshot, with the existing helpers.

One failing request never stops the rest.

### D-06 What a person sees, per format

| Label | When |
|---|---|
| In your library | the mirror holds this work in this format (links to it) |
| Arriving | LazyLibrarian holds it and the mirror does not yet |
| Downloading | `grabbed` |
| Looking for it | `requested` or `wanted` |
| Not found yet | `missing`, or the last lookup found no match |
| (Request button) | none of these |

"Not found yet" is a statement about a request. "Search is unavailable" is a statement about Open Library. They never share wording.

My requests reads the same label for each request. Its title, full credits and cover come from the request and its mint event, so it does not need the book to be on a list.

### D-07 API (`bookLists` router, every procedure `integrationsProcedure`)

`search`, `lists`, `list`, `createList`, `renameList`, `deleteList`, `addItem`, `removeItem`, `request`, `requests`. The user id always comes from the session.

- `search` is a mutation: the words travel in the request body, never in a logged URL, and nothing repeats the call by itself.
- `lists` carries the work keys on each list, so a search result can say it is saved.
- A library link is sent only to a person who has the `books` section.
- A refusal (`BOOK_LIST_REFUSED`, such as a list name already in use) and a mistyped ISBN come back in words.

### D-08 Pages

`/integrations/book-lists`, reached from the first card on the Integrations hub: **Find**, **My lists** and **My requests** (`?tab=`, with `?list=` for the open list).

- **Find** has one box for a title, an ISBN or any words, and an optional author. An ISBN is recognised by its shape. With an author it is a title search; without one, a search of any words, or of titles when fewer than three characters are given. The results stay while the person looks at the other tabs.
- **Save** and **Request ebook** / **Request audiobook** are separate buttons. Saving never requests. Requesting a book that is on no list saves it first, to the list chosen under "Save books to", because D-04 needs a saved book; the page says so.
- A request button and the state that replaces it share one box. After any press, an error included, the page reads the person's requests again, so a reply lost on the way back still shows the request it made.
- If the book was taken off its list in another tab, a request from Find saves it again and asks once more. The row says what happened (“Ebook requested.”), and the keyboard's place moves to the new state.
- **My requests** shows every list request, newest first, including those whose book left the list.
- Remove and Delete use `ConfirmButton`. Buttons reserve their width and each row reserves one line for its message (hard rule 9).
- Covers come from `covers.openlibrary.org` by cover id with no referrer, and fall back to the existing placeholder. "Find it elsewhere" links to Open Library, WorldCat, OverDrive and Bookshop.org searches, in a new tab with `rel="noopener noreferrer"`.

### D-09 Tests

Fixtures only in CI; no CI test calls Open Library, Google Books or LazyLibrarian. Required: two users cannot see or change each other's lists or requests; lists read and edit during an outage; 429, timeout and a malformed body read `unavailable` and are not cached; two concurrent presses and a retry leave one request; book one or an ebook in the library or in LazyLibrarian never satisfies book two's audiobook; an ebook-only request never queues audio; removing the item or list keeps the request; existing Goodreads, pairing and collection rows are unchanged by the migration.

### D-10 The live check

Passing CI does not accept a release of search: the stub answers at once, and a search too slow for real people was released on 2026-12-28 with every check green. The owner that day: "Why wouldn't you test against the live feed? Mock data never ever enough."

Before a change to search merges, `HNET_LIVE_OPENLIBRARY=1 pnpm --filter web e2e book-lists-live.spec.ts` opens the page from a link, signs in a stub person and searches the real Open Library in a browser. CI skips it.

After each release that touches search, `packages/sync/src/scripts/book-search-live.ts` runs in **every** web pod (OPS-004 §3). It runs the released search code with the app's database and limit against the real Open Library, past the cache, for "Foundation", "Educated", "Stephen King", a title with its author, and an ISBN, and each must return its known work. It signs nobody in and saves and requests nothing. What it cannot cover, the signed-in page, is for a person to try.

## Not in this version

CSV import, provider sync, shared lists, comics, non-English requests, cancelling a request, and opening the page to roles without the `integrations` section.
