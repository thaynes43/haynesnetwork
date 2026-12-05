# ADR-126: Verify Sonarr alias mappings before blocking releases

- **Status:** Proposed
- **Date:** 2026-12-05
- **Deciders:** Tom Haynes, with the implementation decision delegated to the Fable coordinator
- **Extends:** [ADR-113](113-mislabelled-name-terms-in-the-mislabel-block.md)
- **Design:** [DESIGN-055 D-05](../designs/055-self-service-media-repair.md#d-05-title-evidence-the-title-check-and-the-mislabel-block-adr-110)

## Context and problem statement

Sonarr series 549, Pokémon (TVDB 76703), includes Pokémon Horizons in library Season 20. Four Horizons imports since
2026-10-15 replaced correctly repaired original Pokémon files in Season 3. The fastest took 50 seconds from grab to
import. The 2026-12-05 00:41 UTC Sonarr reads show both Horizons alias spellings bound to scene season 25. Posted seasons
1 and 25 map to library Season 20. The other tested posted seasons map elsewhere. The short alias occurs on the
AndreMor release and the long alias on the Emmid release.

## Decision drivers

- Reject a Horizons name while Sonarr maps it to original Pokémon and restore eligibility when it maps to Horizons.
- Keep correct original releases and Horizons seasons 1 and 25 eligible under this term.
- Make the decision before grab and use the existing staff-only profile writer, audit and read-back.

## Considered options

| Option | Benefit | Limitation |
|---|---|---|
| Mapping-verified pre-grab term | Sonarr evaluates the term before download. The hourly job removes it when the mapping changes. | A correct release can be rejected until the next successful upkeep. |
| Raw-name term for 365 days | Rejects known names before download. | Can still reject a release after Sonarr maps it correctly. A plain alias would also catch working season 1 and 25 names. |
| Post-grab Destination Guard | Can see each queue item's resolved episodes. | Races the import. Sonarr Connect or fast polling adds a trigger dependency (DESIGN-046 Q-09). RSS can grab the release again, including after the guard spends its removal budget (Q-14). A Sonarr blocklist could also prevent later correct grabs. |
| Upstream scene mapping | Fixes routing for Sonarr users before grab. | Upstream coverage and timing vary. Emmid and AndreMor use different numbering schemes. |
| Unmonitor the affected slots | Prevents automatic grabs for those slots. | Also stops correct originals from being grabbed automatically. |
| Recycle bin and Title Check | Can expose a replacement and preserve bytes for recovery. | The owner still holds the recycle-bin setting and the protected-backup decision. Recovery is a separate operation. |

## Decision outcome

Add an **Off-Season Alias** (`alias_off_season`) to the existing Mislabel Block. Read the alias's scene season from
Sonarr. Use Sonarr's parse endpoint to verify that posted season 1 and the alias's scene season land in one Home Season,
and that the other probed seasons land outside it. Anchor the term at the alias and exclude season 1 and its scene
season, including their zero-padded forms. The hourly Title Check upkeep repeats the proof and removes the term when
Sonarr drops the binding or returns a conflicting mapping. Sonarr still decides quality and other eligibility.

### Consequences

| ID | Consequence |
|---|---|
| C-01 | Staff use the same Mislabel Block writer. One active term covers folded-equivalent spellings of a listed alias. Distinct short and long aliases each need a term. |
| C-02 | Store the listed alias, scene season, Home Season and parse receipt. Keep the existing 365-day expiry as an upper bound so an abandoned or persistently unreadable rule cannot remain indefinitely. Apply and removal use the existing profile and read-back. |
| C-03 | The first rollout is for series 549. Migration 0116 and all profile-writing images must support the new term before staff apply it. Use audited removal and check the profile before downgrading a writer. |
| C-04 | Emmid's running-count S03E32–34 releases stay blocked while Sonarr files those names on original Pokémon. Recovering files already overwritten is outside this change. |

## More information

- OP1008 note 11190 records the Sonarr readings. OP1002 notes 11152 and 11172 record the acceptance controls.
- [OP1002 read-only verification](../../.agents/context/2026-12-04-op1002-readonly-verification/README.md)
