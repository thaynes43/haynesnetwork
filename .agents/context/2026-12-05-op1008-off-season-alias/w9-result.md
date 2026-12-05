# OP1008 / OP1002 Off-Season Alias implementation

The branch merges local `origin/main` at `f1ca92c0` in `6d4f6080`. The design commit is `eb4b53d9` and the implementation commit is `7054a4a0`. The worktree is clean. All commits are local. ADR-126 stays Proposed and selects the pre-grab Mislabel Block. The CLI uses Sonarr's listed binding and read-only parse evidence. The existing profile writer saves and reads back the term before committing its receipt. Hourly Title Check rechecks that receipt, retires contradicted terms with an audit row, and reads back the updated profile. The existing 365-day expiry remains an upper bound, including if upkeep stays inconclusive.

## Exact series 549 terms

`Pokemon Horizons The Series`, scene season 25, Home Season 20

```text
/^pokemon[^a-z0-9\u0080-\uFFFF]+horizons[^a-z0-9\u0080-\uFFFF]+the[^a-z0-9\u0080-\uFFFF]+series[^a-z0-9\u0080-\uFFFF]+s(?!0*(?:1|25)(?![0-9]))[0-9]+(?:e0*[1-9][0-9]{0,3})*(?![a-z0-9\u0080-\uFFFF])/i
```

`Pokemon Horizons`, scene season 25, Home Season 20

```text
/^pokemon[^a-z0-9\u0080-\uFFFF]+horizons[^a-z0-9\u0080-\uFFFF]+s(?!0*(?:1|25)(?![0-9]))[0-9]+(?:e0*[1-9][0-9]{0,3})*(?![a-z0-9\u0080-\uFFFF])/i
```

Each distinct alias needs a row. The short term needs its season token immediately after `Horizons`, so it misses the long spelling. Folded-equivalent listed spellings share one term and each spelling gets its own parse probes.

## Match table

The supplied parse evidence lists six wrong destinations and four right destinations. The abbreviated long-alias controls use the supplied `1080p.WEB-DL-GRP` probe suffix. Match results below are from JavaScript fixtures. Eligibility is relative to these two terms.

| Posted title | Sonarr parse destination | Long alias | Short alias |
|---|---|---|---|
| `Pokemon.Horizons.The.Series.S03E34.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` | S03E34, episode 49232 | Block | Pass |
| `Pokemon.Horizons.S03E16.Riding.the.Waves.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor` | S03E16, episode 49214 | Pass | Block |
| `Pokemon.Horizons.The.Series.S01E01.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` | S20E01, episode 50301 | Pass | Pass |
| `Pokemon.Horizons.S01E16.Quaxly.We.Can.Do.It.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor` | S20E16, episode 50316 | Pass | Pass |
| `Pokemon.S03E34.Hour.of.the.Houndour.DUBBED.480p.WEBRip.AAC.2.0.x264-SRS` | S03E34, episode 49232 | Pass | Pass |
| `Pokemon.Horizons.The.Series.S25E01.1080p.WEB-DL-GRP` | S20E01 | Pass | Pass |
| `Pokemon.Horizons.The.Series.S20E34.1080p.WEB-DL-GRP` | S18E34 | Block | Pass |
| `Pokemon.Horizons.The.Series.S04E01.1080p.WEB-DL-GRP` | S04E01 | Block | Pass |
| `Pokemon.Horizons.S02E05.1080p.WEB-DL-GRP` | S02E05 | Pass | Block |
| `Pokemon.Horizons.The.Series.S02E01.1080p.WEB-DL-GRP` | S02E01 | Block | Pass |

Fixtures also block the historical Emmid E32 and E33 names, and leave padded controls such as S001 and S025 eligible. The term blocks S10–S19, S250, S251 and S1000, subject to the episode-token boundary.

## Changed files

- Docs: `.agents/HANDOFF.md`, `CLAUDE.md`, `docs/adrs/126-sonarr-destination-guard.md`, `docs/designs/046-arr-queue-janitor.md`, `docs/designs/055-self-service-media-repair.md`, and `docs/domain-driven-design/001-ubiquitous-language.md`. Removed the branch-local `docs/adrs/125-season-qualified-mislabel-aliases.md`.
- Arr: `packages/arr/src/read.ts`, `packages/arr/src/schemas/sonarr.ts`, and `packages/arr/__tests__/read-clients.test.ts`.
- DB: `packages/db/migrations/0116_mislabel_off_season_alias.sql` replaces the parked migration, with `packages/db/migrations/meta/_journal.json`, `packages/db/src/schema/enums.ts`, `packages/db/src/schema/mislabel-block-terms.ts`, and `packages/db/__tests__/migrations.test.ts`.
- Domain: `packages/domain/src/release-terms.ts`, `packages/domain/src/mislabel-block.ts`, and `packages/domain/__tests__/mislabel-block.test.ts`.
- Sync: `packages/sync/src/scripts/mislabel-block.ts`, `packages/sync/src/orchestrator.ts`, `packages/sync/__tests__/mislabel-block-script.test.ts`, and `packages/sync/__tests__/title-check-sync.test.ts`.
- Web: `apps/web/app/(app)/admin/fixes/title-check-cards.tsx`.

## Fixture verification

Each suite ran from its package directory as `nice -n 19 pnpm exec vitest run __tests__/<file> --maxWorkers=2`, one file at a time.

| Package | Test file | Passed |
|---|---|---:|
| domain | mislabel-block.test.ts | 61 |
| domain | release-terms.test.ts | 81 |
| domain | release-block.test.ts | 54 |
| arr | read-clients.test.ts | 36 |
| sync | mislabel-block-script.test.ts | 3 |
| sync | title-check-sync.test.ts | 4 |
| db | migrations.test.ts | 160 |
| | **Total** | **399** |

`nice -n 19 pnpm run typecheck` and `nice -n 19 pnpm run lint` ran in `packages/arr`, `packages/db`, `packages/domain`, `packages/sync` and `apps/web`. Domain lint reports three warnings on unused imports in the unchanged `book-fix.test.ts` and `pool-refresh.test.ts`. `git diff --check` passed.

## Staff commands after deploy

After migration 0116 and upgrade of every Mislabel Block writer, run the following in the authorized deployed app context. Check each dry run for scene season 25, Home Season 20, S01/S25 mapping to S20, all off-season probes outside S20 and the exact terms above.

```sh
tsx /sync/src/scripts/mislabel-block.ts add-name --series 549 --alias-off-season "Pokemon Horizons The Series" --dry-run
tsx /sync/src/scripts/mislabel-block.ts add-name --series 549 --alias-off-season "Pokemon Horizons" --dry-run
```

A failed parse or a season without an E01 match prevents enrollment. The CLI supports an explicit `--probe-seasons 2,3,4,20` scope for a staff-approved narrower proof. Use the same scope for dry run and apply if selected. The default probes each numbered season Sonarr lists plus the controls, up to 52 total requests per alias term.

With staff authorization and passing dry runs, apply and verify both profile writes.

```sh
tsx /sync/src/scripts/mislabel-block.ts add-name --series 549 --alias-off-season "Pokemon Horizons The Series"
tsx /sync/src/scripts/mislabel-block.ts add-name --series 549 --alias-off-season "Pokemon Horizons"
tsx /sync/src/scripts/mislabel-block.ts list --state active
tsx /sync/src/scripts/mislabel-block.ts reconcile --dry-run
```

Expect two active rows with parse receipts and a reconcile report with zero additions/removals, no drift and no `mapping_recheck_incomplete` warning. Record native candidate evaluation from Sonarr Interactive Search or the approved read route: the wrong Emmid and AndreMor candidates rejected by the managed term, the SRS original and Horizons S01/S25 candidates passing it. For a later Sonarr mapping change, capture parse proof, the hourly retirement audit and profile read-back, and native eligibility of the newly corrected candidate. Roll back by removing both rows under `/admin/fixes` through the audited action, then run `list --state all` and `reconcile --dry-run` to verify removal before any writer image downgrade.

## Unverified and held

- Production migration, install, authorized term apply and native profile evaluation are pending. The .NET engine, Sonarr's blocklist/profile evaluation order, and live results for generated default-scope probes were outside fixture verification.
- A correct candidate can be rejected until the next successful hourly recheck that sees the changed mapping. The receipts sample E01 for each season. A change isolated to other episode numbers or release-name variants may need staff to verify and remove the term. Emmid running-count releases S03E32–34 stay blocked while Sonarr files them on original Pokémon. Recovery of overwritten files is outside this story.
- DESIGN-046 Q-10 (recycle bin) and DESIGN-055 Q-13 (reversible preservation) stay held for the owner. DESIGN-046 Q-09 and Q-14 closed with the pre-grab choice. DESIGN-055 Q-14 tracks the post-deploy native validation.
