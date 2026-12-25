# PLAN-092: Native book lists (OP1504)

- **Status:** In progress
- **Design:** ADR-127, DESIGN-056. Coordinator: `haynesnetwork-1225-134723`. The tracker item is OP1504; progress and evidence live there.

| Slice | Scope | Depends on |
|---|---|---|
| S1 | D-01, D-02: `@hnet/openlibrary`, search cache, limiter, stub for `dev:local` and e2e. Migration 0118 (`book_search_cache`) | contract |
| S2 | D-03 to D-05: lists, list requests, origin audit, hand-off pass. Migration 0117 | contract |
| S3 | D-06 to D-08: router, pages, hub card, e2e | S1, S2 merged |
| S4 | Independent review of S1 to S3, release, GitOps image bump, live read-only check | S3 |

S1 and S2 merge dark: nothing reaches the new code until S3. Open PRs hold migrations 0112, 0115 and 0116; Drizzle skips an entry whose `when` is older than the last one applied, so any PR with a migration, S1 and S2 included, must rebase and set its journal `when` later than every entry on main just before it merges. The coordinator merges S1 and S2 one at a time and checks this on the second.
