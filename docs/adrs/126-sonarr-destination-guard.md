# ADR-126: Check Sonarr's episode mapping before proposing an off-season release term

- **Status:** Proposed
- **Date:** 2026-12-05
- **Deciders:** Tom Haynes

## Context and problem statement

Sonarr lists Pokémon Horizons in Season 20 of Pokémon (series 549, TVDB 76703). It maps some
Horizons releases to original Pokémon episodes in Season 3. Four such imports since 2026-10-15
replaced correct repaired WEBRip-480p SRS files. The fastest took 50 seconds from grab to import.
Emmid uses a running episode count, while AndreMor uses Horizons' own season numbering.

## Decision drivers

- Protect correct originals before a grab. Preserve releases that Sonarr maps to Horizons.
- Derive eligible posted seasons from current Sonarr mapping evidence.
- Start with series 549. Require a separate decision and evidence before applying a term.

## Considered options

| Option | Benefit | Limitation |
|---|---|---|
| Release-profile candidate based on mapping probes | Sonarr can reject matching posted titles before the grab. | The profile reads the raw name. Each season needs fresh evidence and must be retired when the mapping changes. |
| Post-grab queue guard | Can inspect the destination of a specific download. | Races import. An On-Grab webhook can shorten the race but adds a delivery dependency. RSS can re-grab a removed release unless it is blocklisted, which can also block it at its correct destination. |
| Upstream scene mapping | Can fix routing before the grab for other Sonarr users too. | A fixed mapping for one alias and posted season may fail across the two numbering schemes. |
| Unmonitor exposed slots or recover files after import | Unmonitoring protects the affected slots. A recycle bin could retain files for recovery. | Unmonitoring also stops automatic grabs of correct originals. Recovery requires retained bytes, and Sonarr has no recycle bin configured (OP993). |

## Decision outcome

Use the Off-Season Check (T-346) to evaluate a pre-grab term for a specific alternate title.
Evaluate each listed Posted Season (T-345) independently using Sonarr's read-only parse. Each
season requires at least one exact observed release name and a synthesized probe for every
episode number in that library season. Prove the Home Season (T-347) with both the alias's
posted S01 and its listed scene season. Verify that every mapped episode belongs to the series
and that its ID and slot agree with the episode inventory. Identical ID and slot pairs are
collapsed. A conflicting ID or multiple IDs for one slot invalidate the inventory and stop
the entire check. A season is eligible only when every required season probe maps exclusively
outside the Home Season.

An Off-Season Term (T-348) is a CANDIDATE bounded to the synthesized probe episode numbers.
It uses one or two season digits and two or three episode digits, following the numeric forms in
Sonarr's standard parser pattern. A season above 99 or a library episode above 999 precludes a
candidate for that season. Both home controls and all supplied `--control` titles must be unmatched.

Sonarr mapping is known only for the resolved probe strings. Raw candidate matching was checked in
JavaScript only. An observed name whose posted episode is absent from that library season can pass
its mapping check. The candidate leaves that name unmatched and the dry run warns. Native .NET
evaluation (DESIGN-055 Q-14) and Sonarr parser behaviour with trailing text remain unresolved.
Collision checks and native Sonarr evaluation are required before any apply.

| ID | Consequence |
|----|-------------|
| C-01 | OP1011 delivers the pure verdict and staff dry run. It prints CANDIDATE terms and mapping evidence. It stores and writes nothing. |
| C-02 | A later story must provide storage, single-writer apply, native Sonarr release-profile evaluation, and per-season revalidation and retirement. A change in mapping can make the same raw name eligible. |
| C-03 | The queue guard stays a considered option. This decision adds no janitor cell, queue action or webhook. |

## More information

- [DESIGN-055 D-05](../designs/055-self-service-media-repair.md#d-05-title-evidence-the-title-check-and-the-mislabel-block-adr-110) has the evidence and verdict rules.
- [OP1002 read-only evidence](../../.agents/context/2026-12-04-op1002-readonly-verification/README.md) and [held draft review context](https://github.com/thaynes43/haynesnetwork/pull/1090#issuecomment-7427385650).
