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
| C-01 | The grammar anchors the title at the start and accepts only ASCII non-alphanumerics as separators between title words and before the season token. After the complete token it requires one of those separators or the end of the name. This covers dotted and spaced names, compact multi-episode tokens and standalone season packs. Leading tags, a year or other token between the alias and season, and other seasons leave the release eligible under this term. |
| C-02 | Positive raw and dotted probes must pass. The writer checks ordinary forms of the original title, including title plus year or a release tag before the season, and checks other seasons. It checks canonical ledger titles and reads the live Sonarr series list for canonical and alternate titles of other series. A folded alias shared with another Sonarr series is refused. The exact alternate-title spelling for series 549 and native matching remain open in DESIGN-055 Q-14. JavaScript `/i` and .NET `IgnoreCase` can differ on exotic case folds such as the Kelvin sign (`K`). |
| C-03 | The row stores `alias_season` and the listed title followed by the canonical season label. An active row with the same folded key is idempotent only when the derived term text is identical. For different text, staff must remove the active term first. The single writer inserts the uncommitted ledger row before the profile write and commits it after read-back. If the transaction fails after read-back and no active row owns the term, the writer restores the profile from the committed ledger and reads it back. The cap, expiry, drift repair and audited removal apply. |
| C-04 | A matching Horizons season 3 release remains blocked for the term’s 365 days even if Sonarr's scene mapping later learns to file it correctly. Install migration 0116 and ensure every image that writes the profile, including upkeep, knows this kind before saving any term of it. Remove all active terms of this kind through the audited `removeMislabelTerm` action and verify the profile before downgrading any writer. |

## More information

- PRD-001 R-268 and AC-45 cover the Mislabel Block.
- [OpenProject 1002 read-only evidence](../../.agents/context/2026-12-04-op1002-readonly-verification/README.md)
