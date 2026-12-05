# OP1011 staff dry run for Pokémon Horizons

After deploying the change, run both commands in the web pod's staff shell with its Sonarr read
configuration (`SONARR_API_KEY` and optional `SONARR_URL`). The command exits with 0 when every
requested season is `block`, 1 when any season is `no_action`, and 2 for argument or read errors.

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
`--control` adds a name to the raw regex match table. It does not send a parse request.

For each alias, expect scene season 25 and look for Home Season 20. The season is `block` and
prints a candidate only if each observed title and the synthesized titles for every listed S03
episode resolve to series 549 outside S20. Check that the term matches the observed names for its
alias and leaves both home controls and the original S03 release unmatched. With `no_action`,
read the reason and the probe table. A failed read gives exit 2, with an `unknown_mapping` row
for a failed parse. A season above the 100-episode probe cap has no term.

## Native evaluation before a later apply

`GET /api/v3/parse?title=` shows Sonarr's mapping. This dry run checks term matches in JavaScript.
We have no verified endpoint that evaluates an unsaved release-profile term. Inspect the exact
deployed Sonarr version's routes and the native release restriction implementation first. If
there is no read-only route, run the same version's release restriction code in an offline
fixture harness with an in-memory profile and the posted titles above. Check the native rejection
reason on the four observed names and acceptance by this term on the home and original controls.
Also test Unicode case folding and separator boundaries. This requires no search, grab or
production profile write. Record what method and version actually ran before considering apply.
