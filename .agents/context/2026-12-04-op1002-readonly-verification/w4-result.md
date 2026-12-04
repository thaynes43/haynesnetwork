# OpenProject 1002 · Read-only verification · Worker w4

Observed on 2026-12-04, 22:46–22:51 UTC. All database timestamps below are UTC.

## A. Pokémon (1997) S03E31–E33

**PROVED by direct inspection of single frames from the three `-Emmid.mkv` files.** All three title cards identify Pokémon Horizons episodes. The library filenames label them as three different Pokémon (1997) episodes. The cards use the same image of three Pokémon beside stairs on an airship deck.

| Library filename label | Bytes from Sonarr `stat` | Frame offset | Literal on-screen title | PNG SHA-256 |
|---|---:|---:|---|---|
| S03E31 · The Fire-ring Squad | 920982569 | 165.5 s | SONG WITHIN THE MIST | `6b43e16d684ab9c0a373e8fbedc05168cc1ce0316cdd2473dd6b1f2d33337a24` |
| S03E32 · No Big Woop | 920642151 | 143.5 s | LAPRAS’S FEELINGS FOR ITS FRIENDS | `4fe6e28ebfc7605bfa9da5ff3fc1ff5d564f2dd59c9b37e21a3acc30883faa4b` |
| S03E33 · Tunnel Vision | 920035680 | 89.5 s | ROAR OF THE BLACK RAYQUAZA | `91e6ad9ab95f8445a38ffeaab0a3a6cda0aee64606102cad4850bd1c3b805e09` |

**PROVED by `stat` and the October checkpoint.** E31 has the same filename and byte count as the wrong copy documented in the October mapping. Its file mtime is 2026-03-22 18:07:29.296148918 UTC. Issue #992 records E31 as held. Part B places E32 and E33 in the November import batch. [October Pokémon mapping](https://github.com/thaynes43/haynesnetwork/blob/b3b6959ff4875e9beb9b3ccda244f5a7ed6c3a05/.agents/context/2026-10-13-pokemon-wrong-content-copy-mappings.md), [pause checkpoint #992](https://github.com/thaynes43/haynesnetwork/issues/992)

**PROVED by direct image view.** These are the other sampled PNGs and what each frame shows.

| Episode | Offset | Frame description | PNG SHA-256 |
|---|---:|---|---|
| E31 | 9 s | “A NETFLIX SERIES” over ocean and airship | `3cf0fb6bf7c74866250b6887ec60a816582a647a6317cbf62292080f34a901d1` |
| E31 | 13.5 s | Distant cargo ship on a blue sea | `e71e12a071099621fbc6c0ca7d4f3a3b60b00e094fffebbabd60c40fd7ff516e` |
| E31 | 105 s | Three people looking out from a ship bridge | `34c8cd0c668a70a065cce83a4689b9926fd9f0c0f903a91e4f1d9a29d9e84287` |
| E31 | 126 s | Sun flare and clouds | `446b1c086fa12a0ba614469f8ca19700aed66146c24753fdee56614f6ff714e1` |
| E31 | 169 s | Airship against blue sky and clouds | `595eb70a0c35c76d87ed6ea3a8f92d7bd4ae52306d82260d9b3f5d85b7202a0f` |
| E31 | 171.5 s | Close view of the airship bridge from outside | `25945bcdba5a6d1c2965f193fed82a445ad847be6c2b4fcb42dd37f4220027b4` |
| E31 | 175 s | Small crystalline creature atop a gray, red-nosed creature | `62ac4f079a570907ff511042ae481d651b51e902c16ea7d636ec4b9727990e23` |
| E32 | 9 s | “A NETFLIX SERIES” over ocean and airship | `d8d889be30df9e4cbb304063cf1d098f13b19aabe5b36bfb4404717cbc89fbcd` |
| E32 | 13.5 s | Cargo ship approaching bow-first | `5acde8bab5d2810ef71242f36f998efd931e7a9da6ab0c309d7a8747d67a9a66` |
| E32 | 149.5 s | Airship beside a blue Pokémon in the water | `8227ea4aa1d99d18832ceda069773fe8578690d2083c5b174819e5df308e62e9` |
| E32 | 153 s | Several Pokémon on a wooden deck, one holding a crate overhead | `427d89d4dccf16792de9ca4b13ea883633145b2cb45e5db76236868f289cd916` |
| E32 | 165 s | Pokémon carrying crates beside an orange fireball | `5cf89c10f230416c501d051738668bf21a69e176ae785f2ac71ab1c2e1b8d1da` |
| E33 | 9 s | “A NETFLIX SERIES” over ocean and airship | `d48f80feb6a493af96eaeb337188eae17483ac64d12827fb929f6888e93ef091` |
| E33 | 13.5 s | Submersible surrounded by underwater creatures | `a02868473d5c8482bfec25943c14c20bc51d5752e258957a0c5c3a7c1f26cfcd` |
| E33 | 95.5 s | Figures looking through a window toward the sea | `68d466092ae84ec48c116b52b29ef6aaeb741cb0ebceedcea1057ee55e45006a` |
| E33 | 99 s | People and Pokémon gathered indoors, including Pikachu in a cap | `07982b9157927dc8847762b5d2e84fa3b38f2d2ca010e7eaafbe1678e19cf962` |
| E33 | 165 s | Dark-haired girl with hands clasped against an orange background | `b2651850aa7ba4064fc98ac770db1dfed594edc30465a126ec11c38dc5eab1ee` |

## B. Pokémon Horizons Emmid history for Sonarr series 549

**PROVED by `ledger_events` on replica `postgres16-7`.** PostgreSQL reported `pg_is_in_recovery() = true` and `default_transaction_read_only = on`. The history contains 15 grabs and 15 later imports for **15 distinct Sonarr episode IDs**. Each grab pairs with a later import by episode ID and download ID. **Zero matching grabs lack a recorded import.** The latest replica replay observed was 2026-12-04 22:51:08.950920 UTC.

**PROVED by the same ledger and the October checkpoint.** The affected S03E1–E34 slots were **E32, E33 and E34**. Issue #992 records accepted finishes for E32 and E33 and a verified replacement for E34 with its final controller finish undelivered. All three October Fix rows are `completed` on the replica. E31 was already wrong in October and has no matching grab or import in this batch. The other 12 affected slots are library S20E01–E12. The replacement history links each import to the immediately preceding Sonarr deletion for the same episode ID, whose library filename supplies the slot shown below. The S01 numbers in those release names are the release numbering. [Pause checkpoint #992](https://github.com/thaynes43/haynesnetwork/issues/992)

All event times in the following table are on **2026-11-05 UTC**. History IDs come from `source_event_id`.

| Library slot | Sonarr episode ID | Grab history ID | Grab time | Import history ID | Import time | Replaced file history ID | Release name for both events |
|---|---:|---:|---|---:|---|---:|---|
| S03E32 | 49230 | 69721 | 00:12:18 | 70067 | 04:49:00 | 70066 | `Pokemon.Horizons.The.Series.S03E32.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S03E33 | 49231 | 69722 | 00:12:20 | 70069 | 04:49:01 | 70068 | `Pokemon.Horizons.The.Series.S03E33.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S03E34 | 49232 | 69723 | 00:12:22 | 70071 | 04:51:00 | 70070 | `Pokemon.Horizons.The.Series.S03E34.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E01 | 50301 | 69724 | 00:43:16 | 70077 | 04:52:01 | 70076 | `Pokemon.Horizons.The.Series.S01E01.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E02 | 50302 | 69725 | 00:43:18 | 70079 | 04:52:02 | 70078 | `Pokemon.Horizons.The.Series.S01E02.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E03 | 50303 | 69726 | 00:43:20 | 70075 | 04:52:00 | 70074 | `Pokemon.Horizons.The.Series.S01E03.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E04 | 50304 | 69727 | 00:43:22 | 70081 | 04:52:03 | 70080 | `Pokemon.Horizons.The.Series.S01E04.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E05 | 50305 | 69728 | 00:43:24 | 70073 | 04:52:00 | 70072 | `Pokemon.Horizons.The.Series.S01E05.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E06 | 50306 | 69729 | 00:43:26 | 70083 | 04:52:03 | 70082 | `Pokemon.Horizons.The.Series.S01E06.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E07 | 50307 | 69730 | 00:43:28 | 70085 | 04:52:06 | 70084 | `Pokemon.Horizons.The.Series.S01E07.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E08 | 50308 | 69731 | 00:43:30 | 70089 | 04:53:00 | 70088 | `Pokemon.Horizons.The.Series.S01E08.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E09 | 50309 | 69732 | 00:43:32 | 70095 | 04:53:02 | 70094 | `Pokemon.Horizons.The.Series.S01E09.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E10 | 50310 | 69733 | 00:43:34 | 70087 | 04:53:00 | 70086 | `Pokemon.Horizons.The.Series.S01E10.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E11 | 50311 | 69734 | 00:43:36 | 70093 | 04:53:01 | 70092 | `Pokemon.Horizons.The.Series.S01E11.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |
| S20E12 | 50312 | 69735 | 00:43:38 | 70091 | 04:53:00 | 70090 | `Pokemon.Horizons.The.Series.S01E12.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |

## C. Plexops Mickey Mouse: Mixed-Up Adventures S01E45/E46

**PROVED by the Plexops library DB opened with bundled `Plex SQLite -readonly`.** Show item `58491`, season item `58492`, library section `2` (`HOps TV Shows`). Season 1 has E45 item `58517` (“Happy Hot Diggity Dog Holiday!”) and zero separate E46 rows. E45 was added **2023-02-13 16:14:33 UTC** and updated **2026-11-13 15:52:04 UTC**. It has one media item `164766` and one live part `164766`, **1455149536 bytes** and **1351253 ms** (22:31.253). The exact path recorded by Plex is:

`/data/haynestower/Media/TV Shows/Mickey Mouse - Mixed-Up Adventures/Season 1/Mickey Mouse - Mixed-Up Adventures (2017) - S01E45-46 - Happy Hot Diggity Dog Holiday and Happy Holiday Helpers [DSNP WEBDL-1080p][AAC 2.0][x264]-AndreMor.mkv`

**PROVED by `media_parts`.** The single current part is the AndreMor file. The DB has zero part rows matching the old S01E45-46 CRFW path and size **1557287518 bytes**, including deleted rows in the count.

**PROVED by `media_streams` and `media_part_settings`.** The part has 24 stereo AAC audio streams. **Stream index 1 (`en`, stream ID `977231`) is the sole default.** The part has zero saved setting rows, so no explicit per-account audio selection is recorded. The numbers below are Plex stream indices.

| Stream indices | Language tags in order |
|---|---|
| 1–6 | **`en` (default)**, `en` (title `Taiwan`), `cs`, `da`, `de`, `el` |
| 7–12 | `en`, `es` (Latin American), `es` (European), `fi`, `fr` (European), `hu` |
| 13–18 | `it`, `ja`, `ko`, `nl`, `no`, `pl` |
| 19–24 | `pt-BR` (Brazilian), `pt` (European), `ro`, `sv`, `tr`, `en` |

**PROVED by aggregate view queries and item fields.** E45 has **0 distinct accounts with a positive view count** and **0 distinct accounts with a view-history row** for its Plex GUID. Show item `58491` has `extra_data.pr:audioLanguage = en`. The library section has `language = en-US`. Its `user_fields` has no audio-language preference key and its `query_xml` is empty. E45 has no audio-language preference key in the checked item fields.

**GAP.** Haynestower Plex is outside the reachable routes. Its item, parts, stream selections and views remain unverified. Plexops evidence establishes the recorded part and its preferences. The present check sampled Pokémon frames only, so it provides no new Mickey second-story content evidence.
