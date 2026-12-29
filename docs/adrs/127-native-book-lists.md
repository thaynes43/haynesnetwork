# ADR-127: Book lists live in this app, and a request is a separate act

- **Status:** Accepted
- **Superseded in part by:** [ADR-128](128-book-list-requests-look-for-both-formats.md) (2026-12-29) — C-04's one-format part: a
  request is still one row per person, work and format, but one press, and the hourly pass for an older request, makes
  both formats' rows (owner ruling 2026-12-29). Everything else stands.
- **Date:** 2026-12-25
- **Deciders:** the owner (direction of 2026-12-24, OP1504: "a way people can make their own lists from some metadata source ... and then we do our best to find what they added. Like Seer for books")
- **Relates to:** [ADR-055](055-integration-linking-and-app-side-shelf-requests.md) (the request pipeline, reused), ADR-101 (Request Events, unchanged). Neither is edited.
- **Design:** [DESIGN-056](../designs/056-native-book-lists.md). Plan: PLAN-092. Glossary T-349 to T-351.

## Context and problem statement

Goodreads retired its RSS feeds in October 2026, so shelves can no longer feed book requests. People need a way to find a book, keep it on a list and ask for it that does not depend on another company's account.

## Decision drivers

- A list must stay readable and editable when any outside service is down.
- Saving a book must never start a download. Asking for an ebook or an audiobook is its own press.
- Another volume, or the other format, must never satisfy a request (issue #693).
- No new credential, account, paid service or permission grant.

## Considered options

- **A.** Follow another provider's shelves (Hardcover, StoryGraph).
- **B.** Lists owned by this app, Open Library for search, and the existing LazyLibrarian request path.
- **C.** As B, with Google Books for search.

## Decision outcome

Chosen option: **B**. A keeps the dependency that just failed. C spends the app's Google Books quota (about 1,000 calls a day, shared with pairing and Fix) on browsing, and Google Books has no work-level record that groups editions.

### Consequences

| ID | Consequence |
|----|-------------|
| C-01 | Lists and their items are rows in this app's database with a full snapshot of the book. Reading or changing a list calls nothing outside. |
| C-02 | Search uses the Open Library search API only when a person submits a search. It is cached, limited to one call a second for the whole app, and never used for bulk work or HTML scraping. |
| C-03 | An outage, timeout or 429 reads "search is unavailable right now". It is never shown as "no results". |
| C-04 | A request is one row per person, work and format in `book_requests` (origin `list`), written only through `book-request-events.ts`. Pressing twice, or retrying, returns the same request. |
| C-05 | Removing a book from a list, or deleting a list, never changes a request. |
| C-06 | Google Books is used only to find the id LazyLibrarian needs for a request, on the existing key, breaker and budget. |
| C-07 | The feature sits behind the existing `integrations` section. Who has that section does not change. |
| C-08 | Library and shop links are plain links to public search pages. The app buys and borrows nothing. |
