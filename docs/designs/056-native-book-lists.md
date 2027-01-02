# DESIGN-056: Native book lists and requests

- **Status:** Accepted
- **Last updated:** 2027-01-02 (OP1649: a lost book's add back that throws counts and waits; D-06, D-11). Prior: 2027-01-02 (OP1648: a failed add is tried again sooner; D-11, D-05, D-06), 2026-12-30 (OP1593: a failed LazyLibrarian add is recorded and shown as one; D-05, D-06, D-09, D-11), 2026-12-29 (ADR-128, owner ruling of 2026-12-29: a request looks for both formats; D-04 to D-06, D-08, D-09), 2026-12-28
- **Satisfies:** PRD-001 R-273; governed by ADR-127 (C-04 in part superseded by ADR-128), ADR-128, ADR-055, ADR-101

## Overview

Find a book, save it to a personal list, and separately request it. A request looks for both the ebook and the audiobook (ADR-128), and each format shows its own state. The app keeps the lists. The existing LazyLibrarian path does the looking.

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

`BookCandidate`: `workKey` (`OL…W`), `title`, `authors[]`, `firstPublishYear`, `coverId`, `languages[]`, and `edition` (`key`, `title`, `isbn13`, `language`), which is the edition Open Library matched, or null. Results are one per work. An ISBN search keeps the edition with that ISBN. Open Library does not reliably say whether an edition is audio, so a format is never inferred from it; a request asks for both (D-04).

### D-03 Lists (`packages/domain/src/book-lists.ts`, the single writer)

- `book_lists`: `id`, `user_id` (cascade), `name` (1 to 80 characters, unique per user ignoring case), timestamps.
- `book_list_items`: `id`, `list_id` (cascade), `work_key`, the D-02 snapshot, `added_at`; unique (`list_id`, `work_key`).

Create, rename and delete a list; add and remove a book. Adding with no list creates "Want to read". Adding twice returns the existing item. Every call takes the acting user's id, and another person's list or item answers `NOT_FOUND`. An admin has no special access to lists.

### D-04 Requests (origin `list`)

Migration 0117 adds `list_user_id` (cascade), `list_work_key`, `list_format` (`ebook` or `audiobook`) and `list_isbn13` to `book_requests`, adds `list` to the origin enum and coherence checks, and adds a partial unique index on the first three. Each row owns one format; the other format's status column holds the `landed` sentinel, as with pairing and collection wants. No reader may show that as held: a row's state comes only from its `list_format`.

**One press asks for both formats (ADR-128, owner ruling 2026-12-29: "We should always look for both regardless of what is requested that's how we built haynetwork already").** `requestListBook({ userId, workKey })` takes no format. In one transaction it inserts the ebook row and the audiobook row for this person and work (`list_want_minted`, actor `user`), adds whichever is missing when one exists, and returns both. A repeat returns the existing rows with no write; two concurrent presses meet at the partial unique index (`ON CONFLICT DO NOTHING`) and both read back the same two rows. A format already in the library still gets its row; the next pass lands it with no LazyLibrarian call (D-05 step 1).

A press that has a missing format to add needs the book on one of the caller's lists, and refuses a work whose known languages do not include English (the F10 rule), with the reason in words. A press on a work whose two rows both exist answers with them, list or no list. No outside call is made, so an outage cannot lose or double a request.

Every place that branches on origin is reviewed for `list`: LazyLibrarian Release (`llAcquiredFormats` returns the row's own format), the gone rule, the English-edition pass, wrong-volume repair, format pairing, the Wanted wall and detail, and Request Events. Each row asks LazyLibrarian for its own format only; the person's request is the pair.

### D-05 The hand-off pass (`packages/domain/src/book-list-requests.ts`)

Hosted in the hourly `goodreads-sync` run, after the integrations and before the Release drain, whether or not any integration exists.

0. **Twins (ADR-128 C-02).** A person and work with only one list row (made before ADR-128, or by an older pod during the rollout) gets the other format's row first, through `fillListRequestTwins`: title, author and ISBN copied from the row, full credits and cover id from its mint event, reason `list_twin_minted`, actor `sync`, `detail.twinOf` naming the row it copied. It uses the same conflict clause, so a second run adds nothing, and it never changes the existing row. A parked row (`unroutable_reason` set) gets no twin. The report counts them as `twins`.

Then, for each open list request:

1. **Library first.** A live `books_items` row of the wanted media kind, matched by full title key and agreeing authors, lands it. The other kind never does. A Kavita row is a series: each book it holds is matched by its own title and Writers, never by the series title (so a series called “… Trilogy” still answers for its books), and a later volume that carries only the series name does not stand for the first book (added 2026-12-28; before, a series of two or more books never matched).
2. **Resolve.** With no `ll_book_id`, a row first reuses its twin's: the same person's other format of the same work, not parked, whose LazyLibrarian book is in this run's snapshot and still passes `listBookIdentityMatches` (`list_want_resolved`). That makes one LazyLibrarian book per work and person and no second Google Books lookup. Otherwise `guardedGbResolve` by ISBN then title and author, on the `goodreads` budget slice. The volume must be English, not a comic, not an omnibus, and pass `listBookIdentityMatches` (the strict title and credit check, with `llBookMismatch` and `llBookAuthorMismatch` inside it). The English lookup makes at most two searches of up to five results each and takes the first result that passes that check, so a special edition listed first (“Dune (Movie Tie-In)”) no longer hides the exact book below it (OP1567, 2026-12-29; before, only the first loosely matching result was checked). Two cases fail closed on the way down: a split edition is skipped unless the wanted title names the same part (“Part 1”, “Vol. 1”, “Volume 1 of 2”, “1/2”; a series position such as “Book 2” is not a part), which also applies to the first, plain lookup's result; and once a skipped result looks like a comic, a later one is taken only if its full record has categories and none is a comic. The first result that reaches that full-record check ends the lookup, so there is at most one. In the shared English-edition pass, a list row whose results were all skipped is refused and tried again the next quota day, as before, not parked as having no English edition. The check itself did not change. A miss uses the existing Mint Backoff (1, 3, 7, 30 days). A quota or network failure is not a miss and leaves the request as it was.
3. **Push** each row's own format: `addBook` only when LazyLibrarian lacks the book, then `queueBook`, with the existing held, downloading, language and mismatch guards and the recent-search rule. Every format is queued before any search, and one `searchBook` per LazyLibrarian book covers every format queued for it, so a press that needs both formats costs one add, two queues and one search. The run's `searchCoverage` map is shared.

   **The add's answer (OP1593, 2026-12-30).** `addBook&wait=1` answers the text `true` or `false`, read by `readLlAddAnswer` (`ll-add-answer.ts`, shared with the re-request in `ll-gone.ts`, which still holds back only `false`): `added`, `refused`, or `unknown` for any other text. LazyLibrarian answers `false`, silently, when Google Books gave it no usable reply for the volume, and for 30 seconds after any Google error but a 404 it does not ask Google at all. The snapshot read after the add decides: a book it lists goes on as before, whatever the answer. A book it does not list is a failed add (D-11), noted `ll_add_refused` after `false` and `ll_add_not_listed` after anything else; an unusable read after the add is still `ll_add_unacknowledged_snapshot`. Those held-back log lines carry the request id, the volume id (`llBookId`) and the coded answer (`llAnswer`), and since D-11 the failed-add count (`listAddFailures`) and the next try (`nextTryAt`), never a title, an author or the answer's own text. A miss or a failed add changes only the Mint Backoff columns and `list_add_failures`, which a Request Event does not record, so it writes no event; the History's words for `list_lookup_missed` ("Lookup or add missed, will try again later") are true for a lookup miss and a failed add alike, should one be written. OP1593 kept the retries as they were; D-11 (OP1648) then made a failed add try again sooner.
4. **Reconcile** from one `getAllBooks` snapshot, with the existing helpers.

The two formats of one person's work make at most one lookup and one `addBook` per run (review of #1106, 2026-12-29). A row that still has no usable book, and has either no book id or the same one as its twin, makes no lookup and no add when that twin (same lookup key, not parked, also without a usable book) missed this run (no matching volume, a comic, an unclassified volume, an add LazyLibrarian never listed or did not acknowledge, a book LazyLibrarian names as another work) or had its `addBook` throw, or is in Mint Backoff under that key. That includes a book found to be another work at the search, after the loop. It takes on the twin's backoff (count, until and key, `list_lookup_missed`) when that ends later than its own, so both formats read alike ("Not found yet", or "Found, trying again" after a failed add, D-06) and try again together, once, when it ends. After a failed add (D-11) it takes on the twin's failed-add count, wait and key at once, in the same run, whichever format the pass reaches first; when the wait ends, a format with no book id of its own takes the twin's chosen book instead of making a lookup, and a book whose add failed in this run is not added again in it for another person's request that never had it listed. When the LazyLibrarian read is unusable, a row with no book id whose twin has one makes no lookup and waits for the next run with no backoff. Library first, budget, quota and network outcomes (which are not misses), a twin with a usable book and a row with its own different book id are unchanged.

One failing request never stops the rest, its own twin included: a failed queue for one format leaves the other's push and search in place, and the failed row is retried by the next run.

### D-06 What a person sees, per format

| Label | When |
|---|---|
| In your library | the mirror holds this work in this format (links to it) |
| Arriving | LazyLibrarian holds it and the mirror does not yet |
| Downloading | `grabbed` |
| Found, trying again | the pass chose the book but LazyLibrarian has not listed it after the add (OP1593): a book id; `requested`, or `missing` from an earlier book named as another work; never reconciled since (`last_reconciled_at` empty); not parked; in Mint Backoff (its lookup count or, since D-11, its failed-add count above 0). Also the twin with no book id of its own that waits on that add: `requested` or `missing`, not parked, in Mint Backoff under the same key (one asked for again after its library copy went away included) |
| Not found yet | `missing`, or in Mint Backoff otherwise (the last lookup found no usable match, or LazyLibrarian named the book as another work) |
| Looking for it | `requested` or `wanted` |
| (Request book) | none of these, for either format |

The first that applies wins, in the table's order. "Found, trying again" comes from columns the pass writes; since D-11 a failed add has its own count, `list_add_failures` (migration 0123), and keeps the lookup count as it was. `missing` with a book id and no `last_reconciled_at` arises only one way: a book named as another work clears the book id and leaves the format `missing`, and the next resolve sets a book id again without changing the status; if that add fails, both formats read "Found, trying again". A lost book is settled only after LazyLibrarian once listed it (`last_reconciled_at` is set), so a book LazyLibrarian once listed and later lost keeps "Not found yet" when its add back fails, as do a format already `wanted`, a format with a book id left `missing` when its library copy went away, and a parked row. One edge reads "Found, trying again" where it read "Not found yet": a book whose add later went through but that LazyLibrarian lists as non-English. The format whose add failed keeps its old backoff and failed-add count (the pass clears neither for a non-English book) and reads "Found, trying again", while its twin, which reuses the listed book with no backoff, reads "Looking for it", so the two formats read differently. The list pass itself does not try that row again (the book is listed, so there is no add to make); only the English-edition pass changes it, by switching it to another book, still to be added, or parking it. For a book never listed, an add that throws is a failed add like the others (D-11) and reads "Found, trying again". The line above My requests (`REQUEST_WORDS.checking`) explains both: "Not found yet" means we'll keep checking, and "Found, trying again" means we found the book but couldn't start the download, so we'll try again later. Both are muted; neither changes the row's layout.

"Not found yet" is a statement about a request. "Search is unavailable" is a statement about Open Library. They never share wording.

My requests (`getListRequestViews`) shows one entry per work, with the ebook and the audiobook side by side, ordered by when the book was first requested, newest first. Its title, full credits and cover come from the work's first request and its mint event, so it does not need the book to be on a list, and a twin added later changes neither its words nor its place. Each format reads the same label from its own row. A format with no row (a one-format request before the next pass adds it, or beside a parked request, which gets none) reads "In your library" when the mirror holds it, and otherwise "not requested yet"; it has no button there, though Find and My lists offer one. An entry without `formats`, which an older server sends during a rollout, counts as no entry wherever the page reads it.

### D-07 API (`bookLists` router, every procedure `integrationsProcedure`)

`search`, `lists`, `list`, `createList`, `renameList`, `deleteList`, `addItem`, `removeItem`, `request`, `requests`. The user id always comes from the session.

- `search` is a mutation: the words travel in the request body, never in a logged URL, and nothing repeats the call by itself.
- `lists` carries the work keys on each list, so a search result can say it is saved.
- A library link is sent only to a person who has the `books` section.
- A refusal (`BOOK_LIST_REFUSED`, such as a list name already in use) and a mistyped ISBN come back in words.

### D-08 Pages

`/integrations/book-lists`, reached from the first card on the Integrations hub: **Find**, **My lists** and **My requests** (`?tab=`, with `?list=` for the open list).

- **Find** has one box for a title, an ISBN or any words, and an optional author. An ISBN is recognised by its shape. With an author it is a title search; without one, a search of any words, or of titles when fewer than three characters are given. The results stay while the person looks at the other tabs.
- **Save** and **Request book** are separate buttons. Saving never requests. There is one Request book per book, in Find and in My lists, and no ebook-only or audiobook-only choice (ADR-128). It shows while either format is neither in the library nor requested, and is gone once both are. Requesting a book that is on no list saves it first, to the list chosen under "Save books to", because D-04 needs a saved book; the page says so.
- The page says, under its intro: “Request book looks for both the ebook and the audiobook, and each shows its own progress. If one is already in your library, it looks for the other only.” When one format is already covered, the row's message line says which: “Your library has the audiobook, so Request book looks for the ebook only.”, or “The ebook is already requested, so Request book adds the audiobook.”
- The two formats sit side by side. With both open, the button spans both of their boxes; with one open, it takes that format's box. A press fills the same space with the states (hard rule 9). After any press, an error included, the page reads the person's requests again, so a reply lost on the way back still shows the request it made.
- If the book was taken off its list in another tab, a request from Find saves it again and asks once more. The row says what happened (“Requested. We’ll look for the ebook and the audiobook.”, or the one format it added), and the keyboard's place moves to the first new state.
- **My requests** shows one row per book (D-06), newest first, including books that left every list. It has no buttons; the byline says when the book was first requested.
- With one format left, the button's `aria-describedby` names the row's message line, which then says which format it looks for; while another message stands there, a hidden copy of that line describes it instead.
- Remove and Delete use `ConfirmButton`. Buttons reserve their width and each row reserves one line for its message, two on a phone, where the one-format message wraps (hard rule 9). Measured 2026-12-29: at 561, 700 and 860 px in Find and My lists every message, the longest being the English refusal, fits one line.
- Covers come from `covers.openlibrary.org` by cover id with no referrer, and fall back to the existing placeholder. "Find it elsewhere" links to Open Library, WorldCat, OverDrive and Bookshop.org searches, in a new tab with `rel="noopener noreferrer"`.

### D-09 Tests

Fixtures only in CI; no CI test calls Open Library, Google Books or LazyLibrarian. Required: two users cannot see or change each other's lists or requests; lists read and edit during an outage; 429, timeout and a malformed body read `unavailable` and are not cached; one press makes exactly two rows, and a repeat, a retry and two concurrent presses still leave two; an old page that sends a format still gets both; a one-format request gets its twin once over two runs, copied from it, and a parked one gets none; one press costs one Google Books lookup, one `addBook`, one `queueBook` per format and exactly one `searchBook`; with no match, a throwing `addBook` or an add never listed, the two formats make one attempt per run and share one backoff; with one format in the library only the other is queued and searched; a failure on one format does not lose the other; two people asking for the same work keep separate rows and never see each other's; book one or an ebook in the library or in LazyLibrarian never satisfies book two's audiobook; each row's push queues only its own format; removing the item or list keeps the request; My requests shows one entry per work; existing Goodreads, pairing and collection rows are unchanged by the migration. OP1593: an add answered `false` and not listed is noted `ll_add_refused`, any other unlisted add `ll_add_not_listed`, and an answer of `false` for a listed book changes nothing; in each case, an add that throws and an unusable read after the add included, the waits and counts follow D-11; both formats read "Found, trying again" after a failed add, "Looking for it" after a later success, and "Not found yet" after a real miss; a lost book whose add back fails keeps its label; a book named as another work, chosen again and refused reads "Found, trying again" on both formats; an add that throws counts as a failed add; the non-English edge reads differently per format and adds nothing more; the state rule's edges (a twin under another key, parked, with its own book, wanted or downloading, `missing` after a mismatch or settled; a request parked, once listed, wanted or settled) and another person's failed add for the same work are a table; `readLlAddAnswer` has unit tests.

### D-10 The live check

Passing CI does not accept a release of search: the stub answers at once, and a search too slow for real people was released on 2026-12-28 with every check green. The owner that day: "Why wouldn't you test against the live feed? Mock data never ever enough."

Before a change to search merges, `HNET_LIVE_OPENLIBRARY=1 pnpm --filter web e2e book-lists-live.spec.ts` opens the page from a link, signs in a stub person and searches the real Open Library in a browser. CI skips it.

After each release that touches search, `packages/sync/src/scripts/book-search-live.ts` runs in **every** web pod (OPS-004 §3). It runs the released search code with the app's database and limit against the real Open Library, past the cache, for "Foundation", "Educated", "Stephen King", a title with its author, and an ISBN, and each must return its known work. It signs nobody in and saves and requests nothing. What it cannot cover, the signed-in page, is for a person to try.

### D-11 A failed add is tried again sooner (OP1648)

Before, a failed add waited like a lookup miss: 1, 3, 7, then 30 days, counted on from the work's earlier misses. The one real case (OP1593) was a passing fault: the first retry worked on 2027-01-02, after the book had waited three days.

**What counts as a failed add.** The pass has chosen a book that LazyLibrarian has never listed for this request (`last_reconciled_at` is empty), calls `addBook`, and the book is still not there: refused, not listed, an unusable read after the add, or an `addBook` that throws. A quota stop, an unusable read before the add and a lookup that found nothing are not failed adds.

**The count.** `book_requests.list_add_failures` (integer, not null, default 0) counts failed adds in a row for the chosen book. A failed add never raises `mint_backoff_count`, which counts lookups that found no usable book and keeps the value it holds when the add is made.

**The waits**, kept in `mint_backoff_until`, where `n` is the count after this failure and `m` is `mint_backoff_count`, the lookup misses it still holds:

| n | Next try |
|---|---|
| 1 | the next run, whenever it starts |
| 2 | 6 hours later |
| 3 | 24 hours later |
| 4 and on | the Mint Backoff step for `m + n - 3`: with no earlier miss 1, 3, 7, then 30 days |

Choosing a book sets `mint_backoff_count` to 0, and only an add that fails in that same run puts the earlier misses back. If the first add comes in a later run (the quota gate was open, or LazyLibrarian could not be read), `m` is 0 from then on and the later waits are shorter. That was so before this change.

So a book that keeps failing gets three tries more than before, over about 31 hours, and then the waits it had before. For the first wait the run's own start time is stored, which every later run is past. The 6 and 24 hour waits are stored 10 minutes short (`PAIRING_MINT_BACKOFF_GRACE_MS`): each run starts a little earlier or later, and without the slack a run that starts a fraction of a second early would put the try off by an hour (seen on 2027-01-02, 0.2 s).

**One add for both formats.** The format that made no add takes on the count, the wait and the key in the same run, whichever of the two comes first. When the wait ends and one format has no book id of its own, it takes its twin's chosen book instead of making a lookup: the same lookup key chose that book through the strict check, and the check runs again once LazyLibrarian lists it. A retry is therefore one `addBook` and no Google Books call by the app. A book whose add failed in this run is not added again in the same run for another person's request that never had it listed; that request counts the same failure. The re-request of a book LazyLibrarian once listed and lost stands outside this, as before: it makes its own add, before or after.

**Back to zero.** The count goes back to 0 when LazyLibrarian lists the book, and whenever the request's book id is cleared or changes to another book. A book LazyLibrarian lists as non-English keeps the count, as it keeps its backoff (D-06), until the English-edition pass switches it, which sets 0, or parks it.

**An add that throws** used to leave no wait, so it was tried every hour without end. For a book never listed it counts like the others. For a lost book in this list pass it now counts like a refused or unlisted add back (OP1649): `ll_rerequest_failures` rises, `ll_rerequest_failed_at` is stamped, and the Mint Backoff sets the wait. The third failure ends the re-request (`ll_rerequested_at`). It leaves `list_add_failures` alone. Only the `addBook` call's own throw counts. The run still reports the request as failed and logs the original error, even if recording fails. It adds no held-back log line for that throw. If a later snapshot lists the book, the request goes on without another add.

**What a person sees** does not change: a book never listed reads "Found, trying again" from the first failed add on (D-06), now also while the count alone is above 0. A lost book keeps "Not found yet".

**Cost.** At most three more `addBook` calls, so three Google Books calls by LazyLibrarian on the shared key, per failed book and person. Ten failed books a day would be 30 of its 1,000 calls. The quota gate still stops adds first, and no budget changes.

**Not changed.** Lookup-miss waits, the strict check, quota and budgets, and the lost book's limit of three failures. Answered failures keep their behavior, including an unusable snapshot after the add. The separate re-request runner in `ll-gone.ts` is unchanged. Existing rows start with `list_add_failures` at 0. These callers also make an `addBook` and drop its answer, going on from their own reads as before: `goodreads-sync.ts` (the shelf push and a person's Search again), `format-pairing.ts`, `book-fix.ts` (both adds), `book-force-search.ts` and `collection-force-search.ts`.

**Rollback.** An older image does not read the column. It reads a waiting request as "Looking for it" or "Not found yet", and a further failed add waits as it did before. It does not reset the count either. After going back to this version, a book that the older image got listed can read "Not found yet" until the next hourly run sets its count to 0, and a book it chose anew can start with the old count and so get fewer quick tries.

**Tests.** Next run, 6 hours, 24 hours, then the old waits, with and without earlier misses; `mint_backoff_count` unchanged by a failed add; each of the four kinds of failure; a run that starts a second early still tries; both formats share one add and one wait in either order, with no lookup on a retry; two people whose requests never had the same book listed make one add per run; a listed book is never added again; the quota gate stops an add without counting it; the count returns to 0 on success and on another book; a lost book's re-request is unchanged; a lookup miss is unchanged.

## Not in this version

CSV import, provider sync, shared lists, comics, non-English requests, cancelling a request, asking for one format only, and opening the page to roles without the `integrations` section.
