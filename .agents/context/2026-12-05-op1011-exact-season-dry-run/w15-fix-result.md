# OP1011 exact-season dry-run fix

Local commit `eadf4d1ed7874c937a6f125c6692bf52f9351211` on `agent/op1008-exact-season`, with parent `b667fbc4`. The worktree is clean and the commit carries both requested trailers. The coordinator owns the push.

## Requested fixes

1. **Inventory identity.** The planner receives episode rows and validates the entire inventory before producing a plan. A repeated ID and slot pair collapses without changing the verdict. An ID in two slots or two IDs in one slot invalidates the inventory because either case makes the library identity ambiguous. The offline CLI regression feeds Sonarr's reader the exact rows `10 → S03E35`, `10 → S03E34`, `20 → S20E01`. It verifies an error naming ID 10, exit 2, no stdout candidate and zero parse requests. See `packages/domain/src/mislabel-off-season.ts:111`, `packages/sync/src/scripts/mislabel-off-season-check.ts:111`, `packages/sync/src/scripts/mislabel-block.ts:171`, `packages/domain/__tests__/mislabel-off-season.test.ts:258` and `:281`, and `packages/sync/__tests__/mislabel-block-script.test.ts:237`.
2. **Home-control veto.** Listed S01 and S25 use distinct observed E34 names and different inside home controls. Both the observed and synthesized title map outside and the home control maps inside. Both verdicts are `no_action / partial_correction` with no candidate. Temporarily removing home controls from the applicable probe set changed both verdicts to `block` and failed both regressions. The production veto was restored before the final runs. See `packages/domain/__tests__/mislabel-off-season.test.ts:448`.
3. **Glossary.** The header now reads `T-342..T-348`. See `docs/domain-driven-design/001-ubiquitous-language.md:4`.
4. **Candidate forms and evidence.** A candidate uses one or two season digits and two or three episode digits, with the existing ASCII separators, digit boundary and first-number rule for dashed ranges. A posted season above 99 or a library episode above 999 omits that season's term with a reason. An observed title can pass its mapping check while its posted episode is absent from the library season. An observed title can also pass while its numeric padding falls outside the candidate. Both cases now produce a visible `WARNING` for the unmatched title when its season prints a candidate. The CLI and docs distinguish the mapping evidence for the resolved Sonarr probe strings from raw matching checked in JavaScript only, and leave native .NET evaluation and trailing-text parser behaviour unresolved. See `packages/domain/src/release-terms.ts:603` and `:632`, `packages/domain/src/mislabel-off-season.ts:207` and `:222`, `packages/domain/__tests__/mislabel-off-season.test.ts:188` and `:409`, `packages/sync/src/scripts/mislabel-off-season-check.ts:166` and `:210`, `packages/sync/__tests__/mislabel-block-script.test.ts:295`, `docs/adrs/126-sonarr-destination-guard.md:41`, `docs/designs/055-self-service-media-repair.md:299`, and `.agents/context/2026-12-05-op1011-exact-season-dry-run/DRY-RUN-PLAN.md:32`.
5. **Native evaluation.** The v4.0.20.3012 source reading found no no-write evaluator endpoint. `GET /api/v3/parse` returns no rejection. `POST /api/v3/release/push` processes the decision and can initiate a download, so it must never be used for this check. The plan records the offline harness route. See `.agents/context/2026-12-05-op1011-exact-season-dry-run/DRY-RUN-PLAN.md:53`.

## Series 549 fixture candidates

Both domain fixtures use posted S03 with synthesized episodes 1, 16, 32, 33 and 34, and prove Home Season 20 from S01 and S25.

`Pokemon Horizons The Series`

```text
/^Pokemon[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Horizons[^a-z0-9\x00-\x1f\x7f-\uFFFF]+The[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Series[^a-z0-9\x00-\x1f\x7f-\uFFFF]+s0?3e(?:0?01|0?16|0?32|0?33|0?34)(?![a-z0-9\u0080-\uFFFF])/i
```

`Pokemon Horizons`

```text
/^Pokemon[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Horizons[^a-z0-9\x00-\x1f\x7f-\uFFFF]+s0?3e(?:0?01|0?16|0?32|0?33|0?34)(?![a-z0-9\u0080-\uFFFF])/i
```

The separate CLI fixture's S03 inventory contains E34 only. It prints this candidate for the long alias.

```text
/^Pokemon[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Horizons[^a-z0-9\x00-\x1f\x7f-\uFFFF]+The[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Series[^a-z0-9\x00-\x1f\x7f-\uFFFF]+s0?3e0?34(?![a-z0-9\u0080-\uFFFF])/i
```

### JavaScript match table for the domain fixtures

| Posted title | Long alias | Short alias |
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
| `Pokemon.Horizons.The.Series.S3E00034` | No match | No match |
| `Pokemon.Horizons.The.Series.S003E34` | No match | No match |
| `Pokemon.Horizons.The.Series.S13E34` | No match | No match |
| `Pokemon.Horizons.The.Series.S20E34` | No match | No match |
| `Pokemon.Horizons.The.Series.S30E34` | No match | No match |
| `Pokemon.Horizons.The.Series.S03E34-E35` | Match | No match |
| `Pokemon.Horizons.The.Series.S03E34-35` | Match | No match |
| `Pokemon.Horizons.The.Series.S03E35-E34` | No match | No match |
| `Pokemon.Horizons.The.Series.S03E34E35` | No match | No match |
| `Pokemon.Horizons.The.Series.S03` | No match | No match |
| `Prefix.Pokemon.Horizons.The.Series.S03E34` | No match | No match |
| `Pokemon.Horizons—The.Series.S03E34` | No match | No match |
| `Pokemon.Horizons—S03E16` | No match | No match |
| `Pokemon.Horizons.S03E16—WEB` | No match | No match |
| `Pokemon.Horizons.The.Series.S03E999999` | No match | No match |
| `Pokemon.Horizons.S03E999999` | No match | No match |
| `Pokemon.Horizons.The.Series.S03E35` | No match | No match |
| `Pokemon.Horizons.S03E35` | No match | No match |
| `Pokemon.Horizons.S03E34.Adventures.S01E01` | No match | Match |
| `Pokemon.Horizons.The.Series.S3E34` | Match | No match |
| `Pokemon.Horizons.The.Series.S03E034` | Match | No match |
| `Pokemon.Horizons.The.Series.S03E01` | Match | No match |
| `Pokemon.Horizons.The.Series.S3E001` | Match | No match |
| `Pokemon.Horizons.The.Series.S3E1` | No match | No match |
| `Pokemon.Horizons.The.Series.S03E340` | No match | No match |
| `Pokemon.Horizons.The.Series.S03E999` | No match | No match |

The Adventures suffix remains a JavaScript match for the short alias. Its native parser behaviour is unresolved. The CLI fixture separately verifies that `S03E999` and `S003E34` can map outside home and still trigger warnings because the printed S03 candidate leaves those names unmatched.

## Verification

The four Vitest files ran serially from the package directories and passed 193 tests.

| Package | Command | Passed |
|---|---|---:|
| `packages/arr` | `nice -n 19 pnpm exec vitest run __tests__/read-clients.test.ts --maxWorkers=2` | 40 |
| `packages/domain` | `nice -n 19 pnpm exec vitest run __tests__/mislabel-off-season.test.ts --maxWorkers=2` | 44 |
| `packages/domain` | `nice -n 19 pnpm exec vitest run __tests__/release-terms.test.ts --maxWorkers=2` | 81 |
| `packages/sync` | `nice -n 19 pnpm exec vitest run __tests__/mislabel-block-script.test.ts --maxWorkers=2` | 28 |

- `nice -n 19 pnpm typecheck` and `nice -n 19 pnpm lint` passed in each of `packages/arr`, `packages/domain` and `packages/sync`. Domain lint emitted three existing unused-import warnings in `book-fix.test.ts` and `pool-refresh.test.ts`.
- With only the home-control veto temporarily removed, the same `mislabel-off-season.test.ts` command produced the two expected failures and 42 passes. The final run with the veto restored passed all 44.
- `node --import tsx --input-type=module` invoked `renderOffSeasonTerm` and `termMatchesRaw` locally to generate the candidate text and 35 match rows above.
- `git diff --check`, `git diff --cached --check` and `git diff HEAD^ HEAD --check` passed. The branch is one local commit ahead of its tracked remote.

## Pending outside the offline fix

Live Sonarr mapping for the full probe set, collisions against actual releases, native .NET release-profile evaluation (DESIGN-055 Q-14) and native trailing-text parser behaviour remain unverified. The offline harness is a later step. Storage, migration, apply, scheduling, UI and deployment were outside this fix.
