# OP1011 exact posted-season dry run

Implemented and verified with fixtures. The branch is clean and two commits ahead of
`origin/main`. The coordinator owns push and deployment.

| Commit | Contents |
|---|---|
| `54e2c97aa2276cef49af4019b9e8c64df4bcba89` | Proposed ADR, design, glossary, handoff and staff plan |
| `6ebb434f0791fbff1a04947b8aba4d220b83f819` | Sonarr read, pure verdict, CLI and fixtures |

## Series 549 candidate terms

With the all-outside fixture both aliases prove Home Season 20 from posted S01 and S25.
The printed candidates are separate. The short alias requires the season token immediately
after Horizons and therefore leaves the long alias to its own term.

`Pokemon Horizons The Series`

```text
/^Pokemon[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Horizons[^a-z0-9\x00-\x1f\x7f-\uFFFF]+The[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Series[^a-z0-9\x00-\x1f\x7f-\uFFFF]+s0*3e[0-9]+(?![a-z0-9\u0080-\uFFFF])/i
```

`Pokemon Horizons`

```text
/^Pokemon[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Horizons[^a-z0-9\x00-\x1f\x7f-\uFFFF]+s0*3e[0-9]+(?![a-z0-9\u0080-\uFFFF])/i
```

## Raw match results

| Title or control | Long term | Short term |
|---|---|---|
| `Pokemon.Horizons.The.Series.S03E32.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` | Match | No match |
| `Pokemon.Horizons.The.Series.S03E33.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` | Match | No match |
| `Pokemon.Horizons.The.Series.S03E34.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` | Match | No match |
| `Pokemon.Horizons.S03E16.Riding.the.Waves.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor` | No match | Match |
| `Pokemon.Horizons.The.Series.S01E01.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` | No match | No match |
| `Pokemon.Horizons.S01E16.Quaxly.We.Can.Do.It.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor` | No match | No match |
| `Pokemon.Horizons.The.Series.S25E01.1080p.WEB-DL-GRP` | No match | No match |
| `Pokemon.Horizons.S25E01.1080p.WEB-DL-GRP` | No match | No match |
| `Pokemon.S03E34.Hour.of.the.Houndour.DUBBED.480p.WEBRip.AAC.2.0.x264-SRS` | No match | No match |
| Long Emmid name with S3 or S003 | Match | No match |
| Long Emmid name with S13, S20 or S30 | No match | No match |
| Long Emmid name with an em dash between alias words | No match | No match |
| Short AndreMor name with a non-ASCII separator next to the alias or token | No match | No match |
| Long name with a bare S03 pack, compact S03E34E35, or a prefix before the alias | No match | No match |

## Verdict evidence

| Fixture condition | Season verdict | Reason |
|---|---|---|
| Both controls agree on S20, and every requested S03 probe maps outside S20 on 549 | `block` | `all_outside_home` |
| Exact observed Emmid title moves to S20 while the other probes stay outside | `no_action` | `partial_correction` |
| Only synthesized E01 moves to S20 | `no_action` | `partial_correction` |
| Every S03 probe moves to S20 | `no_action` | `fully_corrected` |
| Expected exact answer absent while the synthesized equivalent is present | `no_action` | `missing_probe` |
| Episode list empty or above the 100-probe cap | `no_action` | `missing_probe` plus coverage detail |
| Answer has no series, no episodes, or a null mapping | `no_action` | `unknown_mapping` |
| Parse response malformed for one of the season probes | `no_action` | `unknown_mapping`, CLI exit 2 |
| Observed title resolves to series 9000 | `no_action` | `different_series` |
| Alias absent from the series resource | `no_action` | `alias_not_listed` |
| Alias listed with a null scene season | `no_action` | `alias_without_scene_season` |
| Home controls S01 and S25 disagree, or a home control is incomplete or ambiguous | `no_action` | `home_season_unproved` |
| Alias scene season 1 would reuse the S01 control | `no_action` | `home_season_unproved` |
| One answer contains episodes both inside and outside S20 | `no_action` | `contradictory` |
| S03 remains wrong and the separately listed S30 is fully corrected | S03 `block`, S30 `no_action` | Only the S03 term prints. CLI exit 1. |

The CLI reads series detail, reads the series episode list and uses the listed seasons from it, then
sends GET parse requests for the exact observed titles, home controls and generated probes. Each
generated episode number is covered once. For an alias or season with unusable evidence the CLI
prints the reason and no candidate for that season. The exit codes are 0 for all seasons proved,
1 for at least one no-action season, and 2 on error. Both `--apply` and `--apply=true` are refused
before client construction. Existing write commands load their dependencies through their own
dispatch path.

## Files changed

- `docs/adrs/126-sonarr-destination-guard.md`, `docs/designs/055-self-service-media-repair.md`,
  `docs/designs/046-arr-queue-janitor.md`, `docs/domain-driven-design/001-ubiquitous-language.md`
- `.agents/HANDOFF.md`, `.agents/context/2026-12-05-op1011-exact-season-dry-run/DRY-RUN-PLAN.md`
- `packages/arr/src/read.ts`, `packages/arr/src/schemas/sonarr.ts`, `packages/arr/__tests__/read-clients.test.ts`
- `packages/domain/package.json`, `packages/domain/src/release-terms.ts`,
  `packages/domain/src/mislabel-off-season.ts`, `packages/domain/__tests__/mislabel-off-season.test.ts`
- `packages/sync/src/scripts/mislabel-block.ts`, `packages/sync/src/scripts/mislabel-off-season-check.ts`,
  `packages/sync/__tests__/mislabel-block-script.test.ts`

## Verification

`pnpm install --frozen-lockfile --prefer-offline` ran once. Vitest files ran serially from their packages.

| Package | Command | Passed |
|---|---|---:|
| `packages/arr` | `nice -n 19 pnpm exec vitest run __tests__/read-clients.test.ts --maxWorkers=2` | 39 |
| `packages/domain` | `nice -n 19 pnpm exec vitest run __tests__/mislabel-off-season.test.ts --maxWorkers=2` | 23 |
| `packages/domain` | `nice -n 19 pnpm exec vitest run __tests__/release-terms.test.ts --maxWorkers=2` | 81 |
| `packages/sync` | `nice -n 19 pnpm exec vitest run __tests__/mislabel-block-script.test.ts --maxWorkers=2` | 23 |

`nice -n 19 pnpm typecheck` and `nice -n 19 pnpm lint` passed in all three packages. Domain lint reports
three existing unused-import warnings in `book-fix.test.ts` and `pool-refresh.test.ts`.
`git diff --check` and the staged equivalent passed.

## Unverified and open

- The coordinator's supplied parse results and import evidence anchor the fixtures. The full set
  of live synthesized names and the short alias's synthesized S25 control still need the staff
  dry run in `DRY-RUN-PLAN.md`. No Sonarr, database or cluster access was used by this worker.
- DESIGN-055 Q-14 remains open. There is no verified no-write release-profile evaluation route.
  The known parse route proves mapping only. Verify the exact Sonarr release and evaluate the
  candidates through its native restriction code before any apply. The offline fixture harness
  approach in the plan can do this if the deployed version has no read-only route.
- Storage and single-writer apply, per-season revalidation and retirement, and migration ordering
  are future work. PRs #1079, #1084 and #1086 have pending migrations. A future migration needs the
  next timestamp and journal index after main at merge, with older-stamped entries landing first.
