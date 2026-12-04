# ADR-125: Season-qualified aliases in the Mislabel Block

- **Status:** Accepted for implementation (OpenProject 1002, Fable coordinator decision in note 11154)
- **Date:** 2026-12-04
- **Deciders:** Tom Haynes, with the implementation decision delegated to the Fable coordinator
- **Extends:** [ADR-113](113-mislabelled-name-terms-in-the-mislabel-block.md)
- **Design:** [DESIGN-055](../designs/055-self-service-media-repair.md) D-05 and Q-14

## Context and problem statement

Sonarr series 549, Pokémon (TVDB 76703), includes Pokémon Horizons from library season 20 onward. On 2026-11-05
Sonarr filed Horizons releases named S03E32, S03E33 and S03E34 on the original show's season 3. Horizons releases named
S01E01 and onward also legitimately map to library season 20. With the hypothesized alternate title
“Pokémon Horizons: The Series,” ADR-113's alias term matches all four Horizons examples, including the valid S01E01.

Tom, 2026-12-04, relayed by Meatball on OpenProject 1002 notes 11149 and 11152: “Fable needs to be making these calls” and
“The answer here is obvious. Make it objectively correct.” The Fable coordinator selected the season-qualified alias in note 11154.

## Decision drivers

- Block the three Horizons S03 releases regardless of episode number or release group.
- Keep Horizons releases labelled with other seasons eligible, including S01E01, and keep original Pokémon releases eligible.
- Use the existing validated profile, staff entry point, lifecycle and read-back.

## Considered options

1. Add a season-qualified alias to the existing Mislabel Block.
2. Add a plain alias covering the whole alternate title.
3. Add a separate term for each of the three observed postings.

## Decision outcome

Use a **season-qualified alias**, a fourth mislabelled-name kind (`alias_season`). Its term starts with the alternate
title Sonarr lists, followed by a separator and the selected posted season token. A compact episode suffix can
contain one or more positive episode numbers. A standalone season token also covers season packs.

### Consequences

| ID | Consequence |
|----|-------------|
| C-01 | The grammar anchors the title at the start, requires separators between title words and before the token, and requires a boundary after the complete token. This covers dotted and spaced names, compact multi-episode tokens and standalone season packs. A later mention of the alias, an intervening title word or a different season does not qualify. |
| C-02 | Existing alias validation applies. Positive raw and dotted probes must pass. The original title, other seasons and other known library series are checked before any write. The exact alternate-title spelling listed for series 549 remains an operational verification in DESIGN-055 Q-14. |
| C-03 | The staff tool writes through the existing single writer and read-back. The row stores `alias_season` and the listed title followed by the canonical season label. The existing idempotency, cap, expiry, drift repair and audited removal apply. |
| C-04 | A release named Horizons season 3 remains blocked for the term’s 365 days even if Sonarr's scene mapping later learns to file it correctly. Staff can roll back through the audited `removeMislabelTerm` action. Remove active terms of this kind before reverting to an app version whose Mislabel Block validator predates them. |

## More information

- PRD-001 R-268 and AC-45 cover the Mislabel Block.
- [OpenProject 1002 read-only evidence](../../.agents/context/2026-12-04-op1002-readonly-verification/README.md)
