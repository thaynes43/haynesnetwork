# ADR-126: Guard Sonarr downloads after episode mapping

- **Status:** Proposed
- **Date:** 2026-12-05
- **Deciders:** Tom Haynes

## Context and problem statement

Sonarr lists Pokémon Horizons under Pokémon (series 549, TVDB 76703), in Season 20. It also maps some Horizons releases to original Pokémon episodes. Four such imports since 2026-10-15 replaced correct repaired WEBRip-480p SRS files in Season 3. The fastest took 50 seconds from grab to import.

The same Emmid release belongs in Season 20 and is wrong in Season 3. Emmid uses a running episode count. AndreMor uses Horizons' own season numbering. The correct original Pokémon release must stay eligible. Sonarr has no recycle bin configured, per OpenProject 993.

## Decision drivers

- Use the destination Sonarr resolved for this download.
- Keep the same release eligible at its correct destination and keep correctly labelled originals eligible.
- Act before import when possible. Record misses and keep a rollback path.
- Scope the first rollout to Sonarr series 549. Audit every setting change and removal.

## Considered options

| Option | Benefit | Limitation |
|---|---|---|
| Raw-name release-profile term | Sonarr rejects the release before it grabs or downloads it. | The same raw name can map correctly. A term can only see the posted name. The season-qualified term in draft PR #1090 stays held. |
| Upstream scene mapping | A correct upstream mapping fixes routing before the grab and can help other Sonarr users. | One fixed mapping for the alias and posted season cannot handle both numbering schemes. Mapping coverage and timing depend on upstream. |
| Unmonitor the four exposed slots | Stops automatic grabs for those slots while they stay unmonitored. | Stops automatic acceptance of correct originals too. Keep it as a separately approved fallback. |
| App guard on the mapped queue item | Reads the destination and can distinguish the same name at two destinations. Reuses the janitor's audited removal surface. | Acts after the grab and races Sonarr's import. Requires fresh queue evidence and timely delivery. |
| Sonarr recycle bin and Title Check | Title Check can flag an import that slipped through. A retained copy can make recovery possible. | Recovery happens after replacement and depends on retained bytes. The owner decides on the recycle bin. The protected-backup writer remains held under DESIGN-055 Q-13 and OpenProject 993. |

## Decision outcome

Choose the **Destination Guard** on Sonarr's mapped queue item. Evaluate the posted alias and the resolved episodes together. Keep Horizons at its Home Season. Remove a download that maps a Horizons alias to original Pokémon, subject to the evidence and rollout gates in DESIGN-046 D-28. Sonarr still decides quality and all other eligibility.

### Consequences

| ID | Consequence |
|----|-------------|
| C-01 | Scope rules by Sonarr instance and series. The first rule covers series 549 only. Staff changes are audited. |
| C-02 | Ship in census mode. Require a read-only replay, live census timing evidence and a rollback drill before promoting the single Sonarr cell. |
| C-03 | Removal requests delete from the download client, skip redownload and leave the release eligible for later grabs. There is no search. RSS can re-grab it. A removal budget bounds repeated writes, and once it is spent a later grab of the same release can import. Enforcement is blocked until DESIGN-046 Q-14 settles what stops that. |
| C-04 | An On-Grab notification can shorten the race. Sonarr can still import first. Title Check flags a verified alias and destination mismatch after the import. |
| C-05 | On implementation, add the hard rule 4 clause below to `CLAUDE.md`. The queue removal remains domain-confined. |

Draft hard rule 4 clause for implementation.

> **ADR-126 adds the Destination Guard** (DESIGN-046 D-28): for a download whose posted alias and live Sonarr episode mapping prove a Misfiled Alias on a configured series, the janitor may remove that one download from the queue and its download client. The single Sonarr cell ships in census. Enforced removals use `removeFromClient: true`, `blocklist: false` and `skipRedownload: true`, with no search, library delete, release-profile or Sonarr settings write. A durable intent precedes the call and the result and read-back are audited. The only writer is in `packages/domain` through `@hnet/arr/write`.

## More information

- [DESIGN-046 D-28](../designs/046-arr-queue-janitor.md#d-28--destination-guard-2026-12-05-proposed) and [ADR-083](083-arr-queue-janitor-census-first.md).
- OP1008 is under epic 815. Acceptance is recorded in OP1002 notes 11152 and 11172. [OP1002 read-only evidence](../../.agents/context/2026-12-04-op1002-readonly-verification/README.md) and [PR #1090 hold comment](https://github.com/thaynes43/haynesnetwork/pull/1090#issuecomment-7427385650).
