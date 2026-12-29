# PLAN-092: Native book lists (OP1504)

- **Status:** Installed; v0.130.0 is live since 2026-12-29 03:09Z. The owner accepted search and sign-in on v0.129.1 (2026-12-28, 19:41 ET). The both-formats request is not accepted yet. Execution: `haynesnetwork-1229-004252`.
- **Design:** ADR-127, ADR-128 (a request looks for both formats, 2026-12-29), DESIGN-056. Coordinator: `haynesnetwork-1225-134723`. The tracker item is OP1504; progress and evidence live there.

| Slice | Scope | Depends on |
|---|---|---|
| S1 | D-01, D-02: `@hnet/openlibrary`, search cache, limiter, stub for `dev:local` and e2e. Migration 0118 (`book_search_cache`) | contract |
| S2 | D-03 to D-05: lists, list requests, origin audit, hand-off pass. Migration 0117 | contract |
| S3 | D-06 to D-08: router, pages, hub card, e2e | S1, S2 merged |
| S4 | Independent review of S1 to S3, release, GitOps image bump, live read-only check | S3 |

S1 and S2 merge dark: nothing reaches the new code until S3. Open PRs hold migrations 0112, 0115 and 0116; Drizzle skips an entry whose `when` is older than the last one applied, so any PR with a migration, S1 and S2 included, must rebase and set its journal `when` later than every entry on main just before it merges. The coordinator merges S1 and S2 one at a time and checks this on the second.

## Resumed rollout

Keep the two releases separate. Before the first, exercise rejected LazyLibrarian reads before and after adding a book. An unusable snapshot stops further writes and an unverified add gets Mint Backoff. A malformed full-volume classification also gets Mint Backoff on a list lookup. The shared English-edition pass keeps its quota-day retry stamp. Check both against fixtures. Preserve positive comic evidence from either response. Compare series positions before removing title annotations, including numbered prefixes. Only a first volume may match an unnumbered title (#693). Require the complete credits to agree when matching a candidate, so one shared author cannot override conflicting coauthors.

Verify the first image on all web replicas and sync jobs, including the absence of old active workers, before starting S3. Exercise writes only on isolated synthetic data. Record CI, published images, rollout and personal acceptance separately in OP1504.

## State, 2026-12-28

| Slice | Source | Released |
|---|---|---|
| S1 search | #1096 | v0.128.0 (#1098) |
| S2 lists, requests, hand-off | #1097 | v0.128.0 (#1098) |
| S3 router, pages, hub card, e2e | #1100 | v0.129.0 (#1101) |

v0.128.0 rolls out alone, and every old web pod and job is gone, before the S3 release: v0.127.2 mishandles `list` rows. Live state and acceptance evidence are in OP1504.

S3 also closes a gap found on 2026-12-28: a Kavita series holding several books never matched, so an owned ebook offered a Request button and a finished ebook request would have stayed on "Arriving".

### Live since 2026-12-28 18:46Z

- v0.129.0 at `sha256:9054f0a8dbc746c9abc714b1f44ef905a7678ff3b0dab1f21745011f36619e01`, signed by this repo's release workflow. Pins: haynes-ops #5532 (v0.128.0), #5534 (v0.129.0).
- Web 3/3 on that digest. All 24 frontend and both downloads CronJob templates are on v0.129.0, and no pod runs v0.128.0.
- Signed out, the page sends the visitor to `/login` and its API answers 401. On v0.128.0 both answered 404.
- The hourly pass ran at 18:41Z on v0.128.0 with no list requests and no failures. Its `english_edition_pairing_deferred` warning (223) was already there on v0.127.2.
- Do not roll back past v0.128.0 once a list request exists.

### Still open

- **Personal acceptance.** The owner accepted search and sign-in on v0.129.1 (2026-12-28, 19:41 ET: "Works but ...", which led to ADR-128). Still open for v0.130.0: My requests shows a book once with both formats, and one Request book press moves both on after the hourly run (:41).
- **Ebooks, OP1539.** The app has read nothing from Kavita since 2026-12-19, because Kavita 0.9.2.0 refuses the admin password. Ebooks added since then do not match, and an ebook request cannot turn to "In your library". Audiobooks are not affected. The sign-in choice is with the owner.
- **Who sees it.** The page sits behind the `integrations` section. Opening it to more roles is the owner's decision.

## Both formats, one row per book (ADR-128, 2026-12-29)

Owner ruling, 2026-12-29: "We should always look for both regardless of what is requested that's how we built haynetwork already". It supersedes ADR-127 C-04's one-format part and the S3 brief's "request the audiobook only" check below.

- **Server.** `requestListBook({ userId, workKey })` makes both rows in one transaction and returns them; the API's `request` takes `{ workKey }` and ignores a `format` an older open page still sends. The hourly pass first adds the missing format to any one-format list request (`fillListRequestTwins`, `list_twin_minted`, nothing beside a parked row), and a twin reuses its other format's LazyLibrarian book when it still matches the work, so a press costs one Google Books lookup, one `addBook`, a `queueBook` per format and one `searchBook`. No migration.
- **Page.** One "Request book" per book in Find and My lists, the two formats' states side by side, and the line on what a press does; My requests is one row per book, newest first request first, with no buttons. DESIGN-056 D-04 to D-06, D-08, D-09; PRD R-273; glossary T-351.
- **Rollout.** Old pages keep working (a `format` is accepted and ignored). A new page that gets an old pod's My requests answer (no `formats`) reads it as no requests rather than failing, until a new pod answers. An older pod during the rollout can still make one-format rows; the next pass adds their twins. Live rows from v0.129.x, if any, get their twins at the first run after release.
- **Open check, not changed here.** Format pairing is out of this change's scope. Its want check reads only `pairing` rows (and its id reuse only `goodreads` and `pairing`), so once a list request's ebook lands in the library, pairing may add its own audiobook want beside the list's open audiobook row. That was already possible for a one-format list request before ADR-128; whether it doubles a queue or a search should be checked before the next pairing change.

**Live as v0.130.0, 2026-12-29 03:09Z.** #1106 (`d1de4651`), release #1107 (`cf132991`), haynes-ops #5587 (`512605b4`),
digest `sha256:2e7bacc1…`. Web 3/3, all 26 CronJob templates on it, no older pod. No migration.

- `book-search-live.ts` in each web pod, real Open Library: 14 of 15 on the first run. "Educated" on one pod got no fresh
  answer in 14.2 s and fell back to an earlier saved one. The rerun on that pod passed 5 of 5 ("Educated" 8.2 s). The
  release changed no search code. The script does not print why a search failed, so the cause is not proved.
- Signed out: the page answers 307 to sign-in with its return address; `bookLists.requests` and `bookLists.request` answer 401.
- Independent review of three heads, final verdict merge on `f372e9e1`. The check that stops one format reusing another
  work's book is proved by mutation: "looks up its own book when its other format, handled later, points at another work"
  fails when only that check is removed.
- **Not tested live:** a signed-in press, and a real request going through both formats. None was made.

## State at the 2026-12-25 pause (historical)

| Slice | State |
|---|---|
| Contract | Merged, #1095 |
| S1 search | Merged, #1096 (`a2e6ed13`). Nothing calls it. The next release of main carries it and its empty cache table. |
| S2 lists, requests, hand-off | #1097, held draft, head `80a66a43`. An independent review at `0eea7ee3` asked for changes; the triage (items A to J) is on the PR, and the worker reports all fixed. That head has not been reviewed. |
| S3 pages | Not started. Brief below. |


## Live failure of v0.129.0 and its fix (2026-12-28)

The owner, signed in on a phone, opened the link, signed in and landed on Home; then searched "Foundation" with no
author and got "Search is unavailable right now".

- **Search.** The edge log has his request at 19:57:48Z: 200, 8.05 s, the "unavailable" answer. With no author the page
  sends a words search, and with editions that took a median of 6.2 s and up to 10.7 s from the live pods. The client
  gave up at 8 s, once, and logged nothing. DNS, egress and keys were never involved. Open Library also answers 503 to
  some broad words however long one waits. Fix: DESIGN-056 D-01.
- **Sign-in.** The page gate sent everyone to plain `/login`. Fix: DESIGN-004 D-11.
- **Why every check was green.** The stub answers at once. DESIGN-056 D-10 adds a live check for each release.

**Live as v0.129.1, 2026-12-28 21:08Z.** #1103 (`04003657`), release #1104 (`a0d9ef6d`), haynes-ops #5544 (`0332cd5c`),
digest `sha256:266b93c7…`. Web 3/3, all 26 CronJob templates on it, no older pod.

- `book-search-live.ts` in each of the three web pods, against the real Open Library: 15 of 15 passed. "Foundation" took
  7.9 to 9.0 s, "Educated" 11.1 to 12.1 s (by title), "Stephen King" 4.1 to 5.2 s, title with author 4.5 to 6.0 s, ISBN
  1.9 to 3.0 s. A repeat within a day comes from the cache; a title's answer is kept for an hour.
- Signed out, the page answers 307 to `/login?next=%2Fintegrations%2Fbook-lists`. A return address on another site becomes
  `/`, and Better Auth refuses it too (403).
- **Not accepted.** There is no test account on live, so no signed-in person has used it since the fix. The owner retries:
  open the link signed out, sign in, land on Book lists, search.

## To resume (historical)

1. On #1097: confirm the required checks, review `7d694b82..80a66a43`, rebase, refresh the journal `when`, merge.
2. Release and deploy #1097 alone. The version before it mishandles `list` rows (its Release drain can unqueue them and its detail page can show them), so it must be gone before a request can exist.
3. Build S3, review it, then release and deploy it.
4. Check live with a signed-in person: search, save, reload, request one format, and see it handed off after the hourly run.

Owner decision, not blocking: the pages sit behind the `integrations` section, so only roles that have it will see them.

## S3 brief (historical; ADR-128 replaced its one-format request)

Router, pages, hub card and e2e (D-06, D-07, D-08). Check their real signatures in @hnet/domain before you start. As announced:
- searchBooks({db,client,query,now?,sleep?}), openLibraryCoverUrl; client from @hnet/openlibrary, resolved in the tRPC context like the other clients.
- getBookLists, getBookList, createBookList, renameBookList, deleteBookList, addBookListItem, removeBookListItem, requestListBook({userId,workKey,format}), getListRequests, getListBookStates({userId,works}) -> per work {ebook,audiobook}, each {label,libraryItemId,requestId}.
- The e2e stack exposes openlibrary.baseUrl with POST /_stub/state (ok|empty|429|timeout|malformed, optional docs), /_stub/reset, /_stub/calls.
Points to get right:
- My requests must show the D-06 label for the requested format, including for a book that is no longer on any list. Never show the unasked format's status column. If the reads cannot do this, extend them in @hnet/domain with tests.
- Take the user id only from the session. Another person's list, item or request id answers NOT_FOUND, for an admin too.
- Add and request are separate controls with separate words. The search result and list rows show state per format. The page says that requests are picked up within about an hour.
- "Search is unavailable right now" and "No books found" are different states; saved lists stay usable in the first one. A stale answer says so.
- A double click, a retry after a lost response, and a slow network leave one request and a truthful button.
- Accessible names, keyboard use, phone width, light and dark. Tokens only, ConfirmButton for deletes, no layout shift on interaction. Plain, short copy; look at neighbouring pages for tone and components.
e2e (Playwright, against the local stack): search by title and by ISBN, add, reload and still there, request the audiobook only and see only that format change, double click makes one request, remove the item and the request stays, outage by 429 and by timeout with lists still working, a second user sees none of it, and a role without the integrations section is refused. Put phone and desktop screenshots, light and dark, in the PR for review.
