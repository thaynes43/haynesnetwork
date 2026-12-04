# OpenProject 1002 · Pokémon S03E34 read-only verification

**The current file is the wrong episode.** The picture at 00:01:38.400 displays **“RESPECTIVE DEPARTURES.”** PlexOps lists it as “Hour of the Houndour” and points to the same 921,307,807-byte file. Plex has no matching episode or part in its library database. The October proof for Sonarr file 80065 does not describe the current file.

## Commands run

All command times below are UTC on 2026-12-04.

| Time | Read-only operation |
| --- | --- |
| By 22:39:10 | `kubectl get pods -n media` identified the running Sonarr, Bazarr, Plex, and PlexOps pods. `gh issue view 992 -R thaynes43/haynesnetwork` retrieved the saved evidence. |
| 22:39:10 | On Sonarr, `stat` inventoried E30–E38 and a recursive filename/size enumeration checked the series tree. `ffprobe` failed with `sh: ffprobe: not found`. Listed the retained logs, checked timestamp bounds, and grepped for the requested strings. Located the Plex library DB and bundled SQLite binary on both pods. |
| 22:39:39 | On both Plex pods, bundled `Plex SQLite -readonly` ran SELECTs for the schema. On Sonarr, identified the sole grep hit and checked log offsets. On Bazarr, extracted the first 150 seconds of English subtitles to local storage. |
| 22:40:12–22:40:47 | On both Plex pods, SELECTs checked the episode, part, streams, aggregate views, alternate exact lookups, and the TV library inventory. On Bazarr, extracted two further subtitle ranges to local storage. The first of these commands also reported the input container, chapters, and stream headers. |
| 22:40:59–22:41:30 | On Bazarr, eight sequential low-priority FFmpeg invocations each wrote one 640-pixel-wide PNG to stdout. Locally, computed SHA-256 and opened each image. At 22:41:20, checked local subtitle cues for character names. |
| 22:41:52 | On Sonarr, rechecked E32–E34 mtime, ctime and birth fields, searched adjacent episode labels in the logs, and rechecked exact log bounds. |

## Facts observed

### Physical file and nearby inventory

**PROVED by Sonarr `stat`.** The series root is `/data/haynestower/Media/TV Shows/Pokémon`. The following files are under `Season 3`. Timestamps were converted to UTC. Filenames share the prefix `Pokémon (1997) - ` and suffix `.mkv`.

| Filename between prefix and suffix | Bytes | mtime (UTC) |
| --- | ---: | --- |
| S03E30 - Tricks of the Trade [WEBDL-1080p][AAC 2.0][x264]-T0Bi | 1,501,485,589 | 2026-10-14 11:19:38.078 |
| S03E31 - The Fire-ring Squad [WEBDL-1080p][AAC 2.0][x264]-Emmid | 920,982,569 | 2026-03-22 18:07:29.296 |
| S03E32 - No Big Woop [NF WEBDL-1080p][AAC 2.0][x264]-Emmid | 920,642,151 | 2026-11-04 21:25:26 |
| S03E33 - Tunnel Vision [NF WEBDL-1080p][AAC 2.0][x264]-Emmid | 920,035,680 | 2026-11-04 21:29:15 |
| S03E34 - Hour of the Houndour [NF WEBDL-1080p][AAC 2.0][x264]-Emmid | 921,307,807 | 2026-11-04 21:31:54 |
| S03E35 - The Totodile Duel [WEBDL-1080p][AAC 2.0][x264]-NINJACENTRAL | 174,244,980 | 2024-11-06 15:46:42.319 |
| S03E36 - Hot Matches! [WEBDL-1080p][AAC 2.0][h264]-SHIRT | 1,157,254,475 | 2026-06-29 00:11:05 |
| S03E37 - Love Totodile Style [WEBDL-1080p][AAC 2.0][x264]-NINJACENTRAL | 186,411,294 | 2024-11-06 15:47:28.633 |
| S03E38 - Fowl Play [WEBDL-1080p][AAC 2.0][h264]-SHIRT | 1,094,807,805 | 2026-06-29 00:31:10 |

**PROVED for the series inventory searched.** There were no exact-size matches for 839,928,932 bytes. The search also used `S03E34`, `S3E34`, `3x34`, and `Houndour` across the series. It found only the current file, whose video is 1920×1080. A differently named, differently sized 640×480 copy remains **UNPROVED**.

**PROVED by the input headers emitted during the authorized Bazarr subtitle extraction.** The file is Matroska with duration 1,316.480 seconds (00:21:56.480). Video stream 0 is H.264 Main, 1920×1080 progressive, 23.98 fps, square pixels, default. The audio streams are all stereo HE-AAC at 48 kHz. The subtitles are all SubRip.

| Stream | Type | Language | Default | Forced |
| ---: | --- | --- | --- | --- |
| 1 | Audio | German (`ger`) | Yes | No |
| 2 | Audio | English (`eng`) | No | No |
| 3 | Audio | Latin American Spanish (`spa`) | No | No |
| 4 | Audio | French (`fre`) | No | No |
| 5 | Audio | Brazilian Portuguese (`por`) | No | No |
| 6 | Subtitle (SDH) | English (`eng`) | No | No |
| 7 | Subtitle | German (`ger`) | Yes | Yes |
| 8 | Subtitle | German (`ger`) | No | No |
| 9 | Subtitle | Latin American Spanish (`spa`) | No | Yes |
| 10 | Subtitle | Latin American Spanish (`spa`) | No | No |
| 11 | Subtitle | French (`fre`) | No | Yes |
| 12 | Subtitle | French (`fre`) | No | No |
| 13 | Subtitle | Brazilian Portuguese (`por`) | No | Yes |
| 14 | Subtitle | Brazilian Portuguese (`por`) | No | No |

### Content and English

**PROVED by the decoded picture at 00:01:38.400.** The visible English episode title is “RESPECTIVE DEPARTURES,” above three characters on an airship deck. The chapter labels are generic (`Part 01`, `Intro`, `Part 02`, `Credits`). The English SDH captions include Liko, Diana, Friede, Terapagos, Arcanine, and the Rising Volt Tacklers. The title and story evidence establish that the file labeled “Hour of the Houndour” contains “Respective Departures.” The cast and story are **CONSISTENT-ONLY** evidence for the series identification as *Pokémon Horizons*. The eight pictures did not show a Houndour pack or Onix. Their absolute absence from the full video is **UNPROVED**. The English audio tag is **PROVED** by the container headers. I could not listen, so the spoken language is **UNPROVED**.

| Seek time | SHA-256 of viewed PNG | Observed picture |
| --- | --- | --- |
| 00:01:03.200 | `101bdea1045c8c8f572c9296a85678c0c1ca50a69c6a0a64f78f23ea5a604fbd` | Opening credits over a luminous object between two hands. |
| 00:01:38.400 | `1259ba2d17ebb44bf8eb7496233cc0e26d04351f1c0c3ac45b685fb1cbf1a7c5` | “RESPECTIVE DEPARTURES” title on an airship deck with Quaxly, Fuecoco, and Sprigatito. |
| 00:01:41.800 | `565fcb428d47eb14959dca9f32955f86badd877c1851badf41fb459e995199da` | Orange-striped canine beside a table with a bag and a seated person. |
| 00:01:46.000 | `50758b523aa0b997d8bd9c82a4c56045710353df828ecd1818cced6b1f29e3d9` | Woman in a pink coat holding a blue book. |
| 00:12:02.500 | `f8482d162a243a2319d2c9f5a0a972480193ff85b57194843042171c76be3af4` | Woman and orange-striped canine on a deck at sunset. |
| 00:18:55.500 | `e0ac8081101d1ec7d1f80c7c7632a2dfd9706ca41f3b4fedfe13ca3e2f78c1e6` | Close-up of the same woman smiling indoors. |
| 00:19:50.400 | `2bb6ad0eaf0254289c7e7ae232135c284405cc3511ba1fd835f8ebfd6afc7af2` | Woman, Arcanine, and a small yellow bird outdoors. |
| 00:21:07.000 | `c0972c68e5356141d5d0648df034caec2caabfe6a3f74e98333a7c181acf38d4` | End credits over illustrations of characters and Pokémon. |

### Replacement timing and attribution

**PROVED by Sonarr `stat`.** E32–E34 share the NF/Emmid naming pattern. Their November 4 mtimes span 6 minutes 28 seconds. Their inode-change times are all within 23 seconds on November 5 at 07:45 UTC.

| Episode | ctime (UTC) |
| --- | --- |
| E32 | 2026-11-05 07:45:21.260 |
| E33 | 2026-11-05 07:45:31.313 |
| E34 | 2026-11-05 07:45:43.818 |

**CONSISTENT-ONLY with a batch operation.** The same-minute ctimes support a common processing window. The mtimes, ctimes and filenames cannot distinguish a season-pack import, separate automatic upgrades processed together, or a manual/agent operation. The birth fields report Unix epoch values and provide no usable creation time.

**PROVED by timestamped lines in the 51 retained Sonarr text logs.** Coverage was November 19 16:22:29.8Z through December 4 22:41:02.9Z at the final read. The logged wall times were UTC−05:00. The case-insensitive search for “Hour of the Houndour,” “S03E34,” and “Emmid” had one unrelated hit, a November 30 recycle-bin line for a Mickey Mouse Clubhouse file. There were zero hits for adjacent Pokémon episodes in the targeted follow-up. The November 4–5 window falls outside retention, so the import trigger, actor and exact replacement time are **UNPROVED**.

### Plex databases

Both checks used the bundled `/usr/lib/plexmediaserver/Plex SQLite -readonly` with SELECTs against the native Plex library DB in each pod.

| Server | Episode / timestamps (UTC) | Parts and streams | Accounts with a view |
| --- | --- | --- | --- |
| Plex (`plex-6d6c9d6568-zlmbh`) | **PROVED** no matching item by title, known Plex GUID, series hierarchy, or part. Its two type-2 sections are HOps YT and HOps Peloton. | Zero paths under the Pokémon Season 3 folder in this database. Zero parts matching either exact byte size or the E34 path. Episode dates and streams are unavailable. | No matching item to count. The exact Plex GUID also has zero distinct accounts with a positive view count and zero distinct accounts in recorded view history. |
| PlexOps (`plexops-58c6d7c4cc-lwpns`) | **PROVED** “Hour of the Houndour,” item 67881, `plex://episode/5d9c0f2a08fddd001f2ee192` in HOps TV Shows. Added 2026-06-29 00:52:08Z, item updated 2026-11-05 09:18:04Z. | Exactly one attached and active part, 166658, at the current absolute path below. 921,307,807 bytes, 1,316,480 ms, 1920×1080 H.264, MKV. Part creation is NULL. Part and media-row update are 2026-11-04 21:31:54Z, exactly the file mtime. Audio index 1 German (default), 2 English, 3 Spanish, 4 French, 5 Brazilian Portuguese, all stereo AAC. Zero attached parts at the old size, including rows marked deleted. | Zero distinct accounts with `view_count > 0` for the item GUID, and zero distinct accounts in recorded view history for the GUID, both within its section and across all sections. |

PlexOps part path: `/data/haynestower/Media/TV Shows/Pokémon/Season 3/Pokémon (1997) - S03E34 - Hour of the Houndour [NF WEBDL-1080p][AAC 2.0][x264]-Emmid.mkv`

## Claims table

| Claim | Status | Evidence | Confidence |
| --- | --- | --- | --- |
| The current E34 pathname points to a 921,307,807-byte 1080p file with five audio streams and nine subtitle streams. | PROVED | Sonarr stat, Bazarr input headers, and matching PlexOps part. | high |
| No 839,928,932-byte file or second recognizable E34 filename was found in the series tree. | PROVED | Recursive exact-size and E34 filename enumeration. The sole filename match is 1920×1080. | high |
| The content of the current file is “Respective Departures,” mislabeled as “Hour of the Houndour.” | PROVED | Literal alternate title in viewed frame at 00:01:38.400, corroborated by scenes and subtitle cues. | high |
| The story belongs to *Pokémon Horizons*. | CONSISTENT-ONLY | Picture, title, and English subtitle names and locations. | high |
| English subtitles and an English-tagged audio stream are present. The audio default is German. | PROVED | Decoded English captions and input stream language/disposition flags. | high |
| Spoken audio is English when track 2 is selected. Houndour and Onix are absent throughout. | UNPROVED | No listening. The video review used eight sampled pictures. | low |
| E32–E34 may have been processed together. | CONSISTENT-ONLY | Matching release naming and ctimes in the same 23-second window. | med |
| An RSS upgrade, a season-pack import, or a manual or agent action caused the change at a specific time. | UNPROVED | The retained logs start after the relevant filesystem timestamps. | low |
| PlexOps has one active E34 part pointing to the current wrong copy, no attached old-size part, and zero accounts with recorded views. Plex has no matching item or part. | PROVED | Native read-only Plex episode, part, stream, and aggregate view SELECTs. | high |
| Saved Sonarr file 80065 is a different file from the one currently at the E34 pathname. | PROVED | October checkpoint versus size, video, streams, and decoded title observed now. | high |

## Differences from saved evidence in GH #992

The October 14 record ties Sonarr file **80065**, import **67058**, GUID `ba7f6d04-f0a5-47c5-a148-46e9ba314dd1`, and whole episode **49232** to an 839,928,932-byte 640×480 file with a sole English AAC stream at index 1. Its story identification used Houndour/Onix pictures. The live pathname instead has a 921,307,807-byte 1920×1080 file with a literal “Respective Departures” card and German-default audio plus a nondefault English-tagged stream at index 2. **No, the saved proof for file 80065 does not describe the live file.** [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992)

The saved strict check passed on both Plex servers at 12:35:53Z. The current DB evidence shows one live PlexOps part for the wrong copy and no matching item or part on Plex. The aggregate counts above describe the current DB records. [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992)

## Gaps (exact)

- Sonarr `ffprobe` failed with `sh: ffprobe: not found`. That sub-check ended there. The physical stream metadata above comes from the Bazarr FFmpeg input headers emitted during the independently authorized subtitle check.
- Sonarr logs begin at 2026-11-19 16:22:29.8Z and do not capture the November 4–5 filesystem window. The new Sonarr file/import IDs, who or what initiated the change, and the actual replacement time remain unknown.
- The series scan matched the exact old size and recognizable E34 filenames. A 640×480 copy with both a different filename and a different size was outside the proof.
- Spoken audio was unavailable to verify by listening. Eight viewed frames established the alternate title and representative scenes. They cannot establish absence of Houndour or Onix for every instant of the file.
- Plex has no E34 episode row in its current database, so that server has no item dates or streams to report. PlexOps part creation time is NULL, and its part update equals the filesystem mtime, so it provides no independent ingestion time.

## No-write statement

All operations in other pods were read-only. FFmpeg wrote only to stdout. No media files, service state, watch state, repair records, or tracker data were changed. Local writes were limited to the result and temporary frames/subtitles under `$XDG_RUNTIME_DIR/op1002-w2-pokemon/`. That temporary directory was deleted.
