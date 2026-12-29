# ADR-128: A Book List request always looks for both formats

- **Status:** Accepted
- **Date:** 2026-12-29
- **Deciders:** the owner (ruling of 2026-12-29, OP1504: "We should always look for both regardless of what is requested that's how we built haynetwork already")
- **Supersedes in part:** [ADR-127](127-native-book-lists.md) C-04, its one-format part only. Everything else in ADR-127 stands.
- **Relates to:** PRD-001 R-180 (every unmatched want queued in LazyLibrarian in both formats), R-273. ADR-101 (Request Events, unchanged).
- **Design:** [DESIGN-056](../designs/056-native-book-lists.md) D-04 to D-06, D-08, D-09. Plan: PLAN-092. Glossary T-351.

## Context and problem statement

ADR-127 C-04 made a Book List request one row per person, work and format, and the page offered "Request ebook" and "Request audiobook" as separate buttons. The first release (v0.129.0, 2026-12-28) showed each format as its own request, so a book asked for twice appeared twice in My requests, and a person had to decide which format to ask for.

Every other way a book reaches this app already asks for both: R-180 queues a Goodreads want "for ebook AND audiobook" (owner ruling R3 and "both formats always"). On 2026-12-29 the owner ruled that a Book List request does the same.

## Decision drivers

- One press asks for the book. The person does not choose a format, and the page shows the book once.
- Each format keeps its own state: one can be in the library while the other is still being looked for.
- Another volume, or the other format, still never satisfies a request (issue #693).
- No migration, no new outside call per press, no change to format pairing, Goodreads, collections, roles or egress.

## Considered options

- **A.** One row per person and work, asking for both formats in its two status columns, like a Goodreads want.
- **B.** Keep two rows per person and work, one per format, and make every press, and every older one-format request, have both.
- **C.** Keep one-format requests and add a third "Request both" button.

## Decision outcome

Chosen option: **B**. A needs a migration of the unique index, the coherence checks and every reader that keys a list request by `list_format`, and it would change the shape of rows already live. C keeps the choice the owner ruled out. B keeps the table, its partial unique index and its checks as they are, and gives each format its own state, backoff and history.

### Consequences

| ID | Consequence |
|----|-------------|
| C-01 | A press makes both rows for the person and work, ebook and audiobook, in one transaction, through `book-request-events.ts`. A repeat, a retry or a concurrent press returns the same two rows. A press on a work with one row adds the missing one. The API's `request` takes only the work key; an older open page that still sends a format gets both. |
| C-02 | The hourly pass adds the missing format to any list request that has only one row (one made before this decision, or by an older pod during the rollout), copied from it and its mint event, as a sync write (`list_twin_minted`). It runs before any row is handled, is idempotent through the unique index, never changes the existing row, and adds nothing beside a parked row. |
| C-03 | The two formats share one LazyLibrarian book: once one has an id that still matches the work, the other reuses it with no second Google Books lookup, and one `searchBook` covers both queued formats. |
| C-04 | Unchanged from ADR-127 and DESIGN-056 D-05: the library is checked first for each format, so a format already held is never queued or searched; the English rule, backoff, budget, the no-replay rule and per-person isolation apply to each row. |
| C-05 | The page has one "Request book" button per book, shown while a format is neither in the library nor requested, and the two formats' states side by side. When one format is already covered, the page says the press looks for the other only. My requests shows one row per book. |
| C-06 | Bad: a format already in the library still gets a row, which the next pass lands with no LazyLibrarian call. Format pairing is not changed by this decision; whether it can add its own want for a format a list request already owns is recorded in PLAN-092 as an open check. |

## More information

- ADR-127 C-04's other parts stand: a request is a row in `book_requests` with origin `list`, written only through `book-request-events.ts`, and pressing twice returns the same request (now the same two rows).
- PRD-001 R-180 (Goodreads wants, both formats) and R-273 (native book lists).
