# @hnet/openlibrary

Read-only Open Library search for [DESIGN-056 D-01/D-02](../../docs/designs/056-native-book-lists.md)
and ADR-127. `OpenLibraryClient` uses one anonymous request, selected search fields, a 20-work limit
and an 8-second deadline. It validates responses, keeps the matched edition, and validates/converts
ISBNs. Free-text searches need at least three characters; title mode accepts shorter titles.
An upstream 422 is an input error with guidance. The envelope must contain a docs array; invalid
individual works/editions are skipped and optional nulls treated as absent. A nonempty answer with no
usable works is malformed. Errors contain neither queries nor upstream bodies. It never calls Google Books or an
acquisition service.

Call `searchBooks` from `@hnet/domain` for app searches: that entry point owns the shared PostgreSQL
rate limit and cache. The raw client intentionally has no database dependency. The domain result is
`ok` (including successful empty results) or `unavailable`; stale cache fallback is explicit.

`OPENLIBRARY_BASE_URL` overrides the default `https://openlibrary.org`. The shared local/e2e stack
always supplies its fixture server's URL. Tests inject fetch responses; they never call Open Library.
The fixture supports `POST /_stub/state` with `mode` (`ok`, `empty`, `429`, `timeout`, `malformed`)
and optional replacement `docs`. `POST /_stub/reset` restores defaults; `GET /_stub/calls` reports
fixture search calls. Its default titles are `The Paper Moon` and the distinct box-set work `A / B / C`.

`openLibraryCoverUrl(id, size?)` returns the public cover URL; it performs no request.
