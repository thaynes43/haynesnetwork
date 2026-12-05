# OP1011 follow-up to the five accepted findings

Local commit: 1b2d6fd4a036843517dffd160bec87039c88e784 on agent/op1008-exact-season, parent 9d0a6a78. The worktree is clean. The coordinator owns the push.

## Findings

1. **Episode identity.** The parse schema preserves per-episode ID and series ID and accepts a missing ID for the verdict to reject. The CLI passes the series episode inventory keyed by ID. The same check handles both home controls and season probes. A foreign series ID yields different_series, even with envelope series 549. Missing or unknown IDs and season or episode slot discrepancies yield unknown_mapping. A home-control failure keeps the Home Season unproved. See packages/arr/src/schemas/sonarr.ts:93, packages/sync/src/scripts/mislabel-off-season-check.ts:117 and packages/domain/src/mislabel-off-season.ts:199 and :217. Regressions are in packages/arr/__tests__/read-clients.test.ts:101 and :122 and packages/domain/__tests__/mislabel-off-season.test.ts:302, :316 and :354.

2. **Candidate match set and controls.** The term uses an explicit, zero-pad-tolerant alternation of the synthesized probe episode numbers after the whole season has passed mapping checks. The digit boundary prevents a proved E3 from matching E34. Dashed ranges match when the first number is in the set. A candidate match on either home control or any supplied control suppresses the term with control_matched. The CLI labels the column CANDIDATE and prints its evidence limit. See packages/domain/src/release-terms.ts:626, packages/domain/src/mislabel-off-season.ts:268 and :300 and packages/sync/src/scripts/mislabel-off-season-check.ts:170. Match and collision regressions are in packages/domain/__tests__/mislabel-off-season.test.ts:135 and :211 and packages/sync/__tests__/mislabel-block-script.test.ts:219 and :230. The limit is also in docs/adrs/126-sonarr-destination-guard.md:39, docs/designs/055-self-service-media-repair.md:298 and .agents/context/2026-12-05-op1011-exact-season-dry-run/DRY-RUN-PLAN.md:40.

3. **Unobserved season.** A listed season with no exact observed name gets no_action / missing_probe with detail “no observed release name for this season.” The CLI skips synthesized reads for that season. With seasons 3,4 and only an S03 observation, S03 prints its candidate, S04 prints the refusal and the CLI exits 1. See packages/domain/src/mislabel-off-season.ts:167 and :280 and packages/sync/__tests__/mislabel-block-script.test.ts:244. ADR-126 and DESIGN-055 D-05 require both evidence types per season at docs/adrs/126-sonarr-destination-guard.md:31 and docs/designs/055-self-service-media-repair.md:290.

4. **Glossary.** Restored T-342, T-343 and T-344 from local origin/main and appended the glossary's existing SUPERSEDED notation. T-345 stays Posted Season. T-346 is Off-Season Check, T-347 is the proved Home Season and T-348 is Off-Season Term. Updated the change log and references at docs/domain-driven-design/001-ubiquitous-language.md:378 and :500, docs/adrs/126-sonarr-destination-guard.md:31, docs/designs/055-self-service-media-repair.md:270, docs/designs/046-arr-queue-janitor.md:603 and .agents/HANDOFF.md:5.

5. **Dry-run and handoff text.** A parse 404 gives an unmapped answer and exit 1 when nothing else fails. Other read failures exit 2. The CLI fixture covers both paths. The OP1002 note points to OP1011 and ADR-126. D-05 describes the first-number rule for dashed ranges. See .agents/context/2026-12-05-op1011-exact-season-dry-run/DRY-RUN-PLAN.md:3, packages/sync/__tests__/mislabel-block-script.test.ts:303 and :319, .agents/HANDOFF.md:23 and docs/designs/055-self-service-media-repair.md:298.

## Series 549 fixture CANDIDATE terms

Both aliases prove Home Season 20 from S01 and S25 in the fixtures. The S03 synthesized episode set for both is 1, 16, 32, 33 and 34. The terms below are the JavaScript-checked candidates from that set.

Pokemon Horizons The Series

    /^Pokemon[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Horizons[^a-z0-9\x00-\x1f\x7f-\uFFFF]+The[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Series[^a-z0-9\x00-\x1f\x7f-\uFFFF]+s0*3e0*(?:1|16|32|33|34)(?![a-z0-9\u0080-\uFFFF])/i

Pokemon Horizons

    /^Pokemon[^a-z0-9\x00-\x1f\x7f-\uFFFF]+Horizons[^a-z0-9\x00-\x1f\x7f-\uFFFF]+s0*3e0*(?:1|16|32|33|34)(?![a-z0-9\u0080-\uFFFF])/i

| Raw title | Long candidate | Short candidate |
|---|---|---|
| Pokemon.Horizons.The.Series.S03E32.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid | Match | No match |
| Pokemon.Horizons.The.Series.S03E33.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid | Match | No match |
| Pokemon.Horizons.The.Series.S03E34.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid | Match | No match |
| Pokemon.Horizons.S03E16.Riding.the.Waves.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor | No match | Match |
| Pokemon.Horizons.The.Series.S01E01.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid | No match | No match |
| Pokemon.Horizons.S01E16.Quaxly.We.Can.Do.It.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor | No match | No match |
| Pokemon.Horizons.The.Series.S25E01.1080p.WEB-DL-GRP | No match | No match |
| Pokemon.Horizons.S25E01.1080p.WEB-DL-GRP | No match | No match |
| Pokemon.S03E34.Hour.of.the.Houndour.DUBBED.480p.WEBRip.AAC.2.0.x264-SRS | No match | No match |
| Pokemon.Horizons.The.Series.S3E00034 | Match | No match |
| Pokemon.Horizons.The.Series.S003E34 | Match | No match |
| Pokemon.Horizons.The.Series.S13E34 | No match | No match |
| Pokemon.Horizons.The.Series.S20E34 | No match | No match |
| Pokemon.Horizons.The.Series.S30E34 | No match | No match |
| Pokemon.Horizons.The.Series.S03E34-E35 | Match | No match |
| Pokemon.Horizons.The.Series.S03E34-35 | Match | No match |
| Pokemon.Horizons.The.Series.S03E35-E34 | No match | No match |
| Pokemon.Horizons.The.Series.S03E34E35 | No match | No match |
| Pokemon.Horizons.The.Series.S03 | No match | No match |
| Prefix.Pokemon.Horizons.The.Series.S03E34 | No match | No match |
| Pokemon.Horizons—The.Series.S03E34 | No match | No match |
| Pokemon.Horizons—S03E16 | No match | No match |
| Pokemon.Horizons.S03E16—WEB | No match | No match |
| Pokemon.Horizons.The.Series.S03E999999 | No match | No match |
| Pokemon.Horizons.S03E999999 | No match | No match |
| Pokemon.Horizons.The.Series.S03E35 | No match | No match |
| Pokemon.Horizons.S03E35 | No match | No match |
| Pokemon.Horizons.S03E34.Adventures.S01E01 | No match | Match |

The short candidate still matches the Adventures suffix case because the dot after the proved E34 token satisfies the boundary. Its mapping is unproved. Supplying that name as a short-alias protected control would suppress the candidate. The CLI prints this sentence before the verdict table.

> A CANDIDATE is proved only for the probe table's titles, with any other names it matches (including different suffixes or release naming) still unproved, so collision checks and native Sonarr evaluation are required before any apply.

## Verification

Vitest ran serially from the listed package directories. The final runs passed 179 tests in four files.

| Package directory | Command | Passed |
|---|---|---:|
| packages/arr | nice -n 19 pnpm exec vitest run __tests__/read-clients.test.ts --maxWorkers=2 | 40 |
| packages/domain | nice -n 19 pnpm exec vitest run __tests__/mislabel-off-season.test.ts --maxWorkers=2 | 32 |
| packages/domain | nice -n 19 pnpm exec vitest run __tests__/release-terms.test.ts --maxWorkers=2 | 81 |
| packages/sync | nice -n 19 pnpm exec vitest run __tests__/mislabel-block-script.test.ts --maxWorkers=2 | 26 |

- nice -n 19 pnpm typecheck and nice -n 19 pnpm lint passed in each of arr, domain and sync. Domain lint reported the three pre-existing unused-import warnings in book-fix.test.ts and pool-refresh.test.ts. The initial sync typecheck caught the fixture's inferred non-null parse type. The fixture was corrected and sync Vitest, typecheck and lint passed on the rerun.
- node --import tsx --input-type=module invoked renderOffSeasonTerm and termMatchesRaw offline for the two candidates across the 28 titles above.
- A local origin/main comparison confirmed all three historical glossary rows retain their text and that T-345 through T-348 each occur once as definitions. git diff --check and git diff --cached --check passed.

## Pending outside the offline fix

Live Sonarr mapping evidence for the full probe table, including the short alias's S25 control, remains unverified because this worker ran offline. Collision checks against actual release names and native Sonarr evaluation remain prerequisites to any apply. Storage, apply, scheduling and deployment are outside this story.
