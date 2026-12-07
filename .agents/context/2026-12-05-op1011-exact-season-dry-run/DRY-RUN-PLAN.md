# OP1011 staff dry run for Pokémon Horizons

After deploying the change, run both commands in the web pod's staff shell with its Sonarr read
configuration (`SONARR_API_KEY` and optional `SONARR_URL`). The command exits with 0 when every
requested season is `block` and 1 when any season is `no_action`. A parse 404 is an unmapped answer
(`unknown_mapping`) and exits 1 if nothing else failed. Argument errors, inventory conflicts and other
read failures exit 2. An inventory conflict leaves every season without a candidate.

```sh
tsx /sync/src/scripts/mislabel-block.ts off-season-check --series 549 \
  --alias 'Pokemon Horizons The Series' --seasons 3 \
  --home-s01 'Pokemon.Horizons.The.Series.S01E01.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid' \
  --home-scene 'Pokemon.Horizons.The.Series.S25E01.1080p.WEB-DL-GRP' \
  --observed 'Pokemon.Horizons.The.Series.S03E32.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid' \
  --observed 'Pokemon.Horizons.The.Series.S03E33.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid' \
  --observed 'Pokemon.Horizons.The.Series.S03E34.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid' \
  --control 'Pokemon.S03E34.Hour.of.the.Houndour.DUBBED.480p.WEBRip.AAC.2.0.x264-SRS'

tsx /sync/src/scripts/mislabel-block.ts off-season-check --series 549 \
  --alias 'Pokemon Horizons' --seasons 3 \
  --home-s01 'Pokemon.Horizons.S01E16.Quaxly.We.Can.Do.It.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor' \
  --home-scene 'Pokemon.Horizons.S25E01.1080p.WEB-DL-GRP' \
  --observed 'Pokemon.Horizons.S03E16.Riding.the.Waves.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor' \
  --control 'Pokemon.S03E34.Hour.of.the.Houndour.DUBBED.480p.WEBRip.AAC.2.0.x264-SRS'
```

The short spelling's S25 control is synthesized. Its live destination still needs a read.
`--control` protects a raw name from candidate matches and adds it to the match table without a
parse request. Both home controls are also protected. A candidate that matches any protected title
is omitted with `control_matched`.

For each alias, expect scene season 25 and look for Home Season 20. The season is `block` and
prints a CANDIDATE only if it has at least one exact observed title and all its observed and
synthesized titles resolve to series 549 outside S20 with episode IDs and slots that agree with
the inventory. The term only includes episode numbers from the synthesized probes. It uses one or
two season digits and two or three episode digits, following the numeric forms in Sonarr's standard
parser pattern. A season above 99 or a library episode above 999 leaves the season without a
candidate. Check the term against the observed names for its alias, both home controls and the
original S03 release.
With `no_action`, read the reason and the probe table. A listed season without an exact observed
name reports `missing_probe`. An unmapped answer or a failed parse read has an `unknown_mapping`
row. A season above the 100-episode probe cap has no term.

Sonarr mapping is known only for the resolved probe strings. Raw candidate matching was checked in
JavaScript only. An observed name whose posted episode is absent from that library season can pass
its mapping check. The candidate leaves that name unmatched and the dry run prints a WARNING.
Native .NET evaluation (DESIGN-055 Q-14) and Sonarr parser behaviour with trailing text remain
unresolved. Collision checks and native Sonarr evaluation are required before any apply.

## Native evaluation before a later apply

`GET /api/v3/parse?title=` shows Sonarr's mapping. This dry run checks term matches in JavaScript.
The [v4.0.20.3012 source reading](sonarr-source-reading.md) found no no-write endpoint. `GET /api/v3/parse` returns no rejection and `POST /api/v3/release/push` processes the decision and may download, so it must not be used. Use an offline harness.

Confirm the deployed Sonarr version, then run its native release restriction code in an offline
fixture harness with an in-memory profile and the posted titles above. Check the native rejection
reason on the four observed names and acceptance by this term on the home and original controls.
Also test Unicode case folding and separator boundaries. This requires no search, grab or
production profile write. Record what method and version actually ran before considering apply.
