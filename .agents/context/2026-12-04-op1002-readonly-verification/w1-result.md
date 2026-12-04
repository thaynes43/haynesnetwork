# OpenProject 1002 · Mickey S01E45–46 verification

Worker w1-mickey · 2026-12-04 UTC · Sonarr episodes 37225 and 37226

## Commands run

| UTC on 2026-12-04 | Read or local operation |
| --- | --- |
| 22:38:50, 22:39:02 | Checked local tool availability and read [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992) with `gh issue view 992 -R thaynes43/haynesnetwork`. The second read selected the Mickey section. |
| 22:39:02 | `kubectl get pods -n media -l app.kubernetes.io/name=bazarr` returned Running pod `bazarr-6b9dbbb95-sjvjq`. On `media/sonarr-79fff59f97-2fq8p`, container `app`, ran `stat` on the two exact paths and attempted `ffprobe` for each. |
| 22:39:16–22:39:26 | In Bazarr `app`, ran `nice -n 19 ffmpeg -nostdin` to extract the first embedded S1 subtitle stream (#25, forced French) through SRT stdout. Read the input duration, chapters and stream inventory from FFmpeg diagnostics. |
| 22:39:30 | Read the saved local diagnostics and checked three named repo docs with `rg` for the replacement GUID and story titles. The doc search returned no matches. |
| 22:39:51–22:39:52 | Extracted S1 English SDH #28 through SRT stdout at source windows 45–115 s and 625–775 s. Read selected cues locally. |
| 22:40:02–22:40:04 | Extracted one PNG at a time from both files at 63.5 s and 692.5 s, with `-frames:v 1 -vf scale=640:-2 -f image2pipe -`. Read S3 input metadata from the accompanying FFmpeg diagnostics. Hashed and viewed the local frames. |
| 22:40:25–22:40:27 | Extracted S3 English SDH #24 through SRT stdout at source windows 57–110 s and 675–830 s. Read selected cues locally. |
| 22:40:47–22:40:48 | Extracted one PNG each from S1 and S3 at 65.6 s and S3 at 734.3 s. Hashed and viewed the frames. |
| 22:41:05–22:41:07 | Extracted individual S3 PNGs at 64.4, 64.95, 732.6 and 735.2 s. Hashed and viewed the frames. |
| 2026-12-04T22:42:44Z | Recomputed local PNG SHA-256 digests for this report, wrote the Markdown report and removed the worker’s local temporary directory. |

Every remote FFmpeg invocation used the Bazarr container `app`, `nice -n 19 ffmpeg -nostdin`, and one active FFmpeg process at a time. Media outputs went through stdout into the worker’s local runtime directory.

## Facts observed

### Containers and chapters

**PROVED** by Sonarr-mount `stat` and the FFmpeg input diagnostics accompanying subtitle and frame extraction. The paths were the specified AndreMor MKVs in the Season 1 and Season 3 directories.

| File | Bytes | mtime UTC | Container duration | Video |
| --- | ---: | --- | --- | --- |
| S01E45–46 | 1,455,149,536 | 2026-02-15 22:09:34Z | 00:22:31.25 | H.264 High, 1920×1080, 23.98 fps |
| S03E45–46 | 1,462,476,307 | 2026-04-01 12:27:33Z | 00:24:11.58 | H.264 High, 1920×1080, 23.98 fps |

S3 runs 1:40.33 longer at the displayed precision. S1 chapter titles and ranges are `Intro` (0.040–55.170 s), `Scene 1` (55.170–1328.540 s) and `Credits` (1328.540–1351.253 s). S3 has the same three labels at 0.040–60.852 s, 60.852–1429.803 s and 1429.803–1451.584 s. These generic chapter labels identify no story by title.

### Story and frame evidence

**PROVED** by viewing the frames. S1’s English title cards read **Happy Hot Diggity Dog Holiday!** near 01:03.500 and **Happy Holiday Helpers!** near 11:32.500. Embedded English SDH #28 places title-reading cues across both frame offsets, at 01:02.270–01:05.148 and 11:31.483–11:33.610. Later SDH explicitly includes the first title at 01:35.011–01:38.347 and the second title in a lyric at 12:22.242–12:25.411. The SDH also contains character-attributed English dialogue and sound cues.

**PROVED** by direct comparison. The images differ at all three common seek offsets, 01:03.500, 01:05.600 and 11:32.500. At 01:05.600, S1 shows the first holiday title over a snowy town and S3 shows a green residential scene. At 11:32.500, S1 shows its second holiday title and S3 shows a hot-dog-themed interior.

**PROVED** by S3’s embedded English SDH #24. The first on-screen story sequence has the caption “Enough Stuff” at 01:04.856–01:06.316. The later ranch sequence has “The Hippity Hop Horse Show” at 12:13.316–12:15.527. No S3 title lettering appeared in the sampled frames around either cue. S3 identification comes from the caption text and the sampled visuals.

| File | Input seek offset | What the viewed frame shows | Local PNG SHA-256 |
| --- | --- | --- | --- |
| S1 | 01:03.500 | First holiday title over a snow-covered town and decorated tree. | `55857ff09f2365fec614704c61e1d99b509b47384f32715720ac39d1f2ded0f0` |
| S3 | 01:03.500 | Black frame. | `54941db28b8ad431959399489189d88ca804fa8eac6bcace8c699448e27b27b7` |
| S1 | 01:05.600 | First holiday title over the same town, with cars in different positions. | `e2abdbb5dafb030e6a5d980544970f206221a7c8b057eb72de884434010a1fad` |
| S3 | 01:05.600 | Yellow house, tree, white fence and Minnie on the driveway. | `1a17b8c3cc78a7ba4ba10adec75b644d660156f5495f8c9537e0f344e8e24894` |
| S1 | 11:32.500 | Second holiday title over a snowy shop with a pink bow and gift boxes. | `a3455a7f4d3fe9b584878f2d79d0abe34f88a2208fdb9172863e58fbf5a0f6a0` |
| S3 | 11:32.500 | Hot-dog-themed room with a chair, ceiling decoration and large wall screen. | `2a4847126eaba7ccf9a70273ddec09941f603ebb9caacb4fbed64812647d2ebc` |
| S3 | 01:04.400 | Darkening overlay on the yellow-house scene, with a figure at the driveway. | `6a27bee3578361bfd1741a7ed29d54c00952114f1e9b2d07a7241f6d196cc390` |
| S3 | 01:04.950 | Bright yellow-house scene with Minnie near the driveway. | `e1f45a72fad8a2ce5a30baa23364c8a304ac8188f0f2762bde69a31240b66299` |
| S3 | 12:12.600 | Striped character holding a bucket in front of a ranch gate. | `39f4f6d302ac58f871f225aa177af7b1c1afaf9d1a640377e5f1a6137241eeb8` |
| S3 | 12:14.300 | Ranch, windmill, fenced ring and a character on a white horse. | `a516914a02b05466db62753292661cb8fbeeaed0f7a51fb91c35d49d54ddb14d` |
| S3 | 12:15.200 | Ranch ring beside a rock face, with the horse and rider at right. | `be448dad0bc64f2f5806cd9499961e50dcdbb41cd3aa8f5f18e1b49fb1b35a37` |

### Audio and subtitles

**PROVED** by the FFmpeg input stream inventory. Indices are zero-based file stream ids (`0:<index>`). A dash means the field was undisplayed in FFmpeg. Language codes are reproduced as displayed. AAC LC tracks are 48 kHz stereo. The S1 file contains 24 audio and 10 subtitle streams.

The Season 1 container default is **audio #1**, with no displayed language or title. A client honoring the default flag selects #1. The only English-tagged audio is **#7** (`eng`, non-default), so a client prioritizing the English language tag has #7 as its match. Actual Plex selection for a particular user or client is **UNPROVED**. The MULTI release label describes the presence of multiple languages and assigns no playback priority.

Spoken English on #7 is **CONSISTENT-ONLY**. The English track tag, English title cards and timing-aligned English SDH support it. I did not listen to the audio and cannot verify the spoken language by ear in this check. Spoken language on the default #1 is **UNPROVED**.

#### Season 1

| Index | Type | Codec | Language tag | Title | Default | Forced |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | Audio | AAC LC | — | — | Yes | No |
| 2 | Audio | AAC LC | — | Taiwan | No | No |
| 3 | Audio | AAC LC | cze | — | No | No |
| 4 | Audio | AAC LC | dan | — | No | No |
| 5 | Audio | AAC LC | ger | — | No | No |
| 6 | Audio | AAC LC | gre | — | No | No |
| 7 | Audio | AAC LC | eng | — | No | No |
| 8 | Audio | AAC LC | spa | Latin American | No | No |
| 9 | Audio | AAC LC | spa | European | No | No |
| 10 | Audio | AAC LC | fin | — | No | No |
| 11 | Audio | AAC LC | fre | European | No | No |
| 12 | Audio | AAC LC | hun | — | No | No |
| 13 | Audio | AAC LC | ita | — | No | No |
| 14 | Audio | AAC LC | jpn | — | No | No |
| 15 | Audio | AAC LC | kor | — | No | No |
| 16 | Audio | AAC LC | dut | — | No | No |
| 17 | Audio | AAC LC | nor | — | No | No |
| 18 | Audio | AAC LC | pol | — | No | No |
| 19 | Audio | AAC LC | por | Brazilian | No | No |
| 20 | Audio | AAC LC | por | European | No | No |
| 21 | Audio | AAC LC | rum | — | No | No |
| 22 | Audio | AAC LC | swe | — | No | No |
| 23 | Audio | AAC LC | tur | — | No | No |
| 24 | Audio | AAC LC | — | — | No | No |
| 25 | Subtitle | SubRip (SRT) | fre | European (Forced) | No | Yes |
| 26 | Subtitle | SubRip (SRT) | por | European (Forced) | No | Yes |
| 27 | Subtitle | SubRip (SRT) | gre | — | No | No |
| 28 | Subtitle | SubRip (SRT) | eng | SDH | No | No |
| 29 | Subtitle | SubRip (SRT) | kor | SDH | No | No |
| 30 | Subtitle | SubRip (SRT) | pol | — | No | No |
| 31 | Subtitle | SubRip (SRT) | rum | — | No | No |
| 32 | Subtitle | SubRip (SRT) | tur | — | No | No |
| 33 | Subtitle | SubRip (SRT) | chi | Hong Kong | No | No |
| 34 | Subtitle | SubRip (SRT) | chi | Traditional | No | No |

#### Season 3 comparison file

| Index | Type | Codec | Language tag | Title | Default | Forced |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | Audio | AAC LC | — | Taiwan | Yes | No |
| 2 | Audio | AAC LC | dan | — | No | No |
| 3 | Audio | AAC LC | ger | — | No | No |
| 4 | Audio | AAC LC | gre | — | No | No |
| 5 | Audio | AAC LC | eng | — | No | No |
| 6 | Audio | AAC LC | spa | Latin American | No | No |
| 7 | Audio | AAC LC | spa | European | No | No |
| 8 | Audio | AAC LC | fin | — | No | No |
| 9 | Audio | AAC LC | fre | European | No | No |
| 10 | Audio | AAC LC | ita | — | No | No |
| 11 | Audio | AAC LC | jpn | — | No | No |
| 12 | Audio | AAC LC | kor | — | No | No |
| 13 | Audio | AAC LC | dut | — | No | No |
| 14 | Audio | AAC LC | nor | — | No | No |
| 15 | Audio | AAC LC | pol | — | No | No |
| 16 | Audio | AAC LC | por | Brazilian | No | No |
| 17 | Audio | AAC LC | por | European | No | No |
| 18 | Audio | AAC LC | rum | — | No | No |
| 19 | Audio | AAC LC | swe | — | No | No |
| 20 | Audio | AAC LC | tur | — | No | No |
| 21 | Audio | AAC LC | — | — | No | No |
| 22 | Subtitle | SubRip (SRT) | cze | — | No | No |
| 23 | Subtitle | SubRip (SRT) | gre | — | No | No |
| 24 | Subtitle | SubRip (SRT) | eng | SDH | No | No |
| 25 | Subtitle | SubRip (SRT) | hun | — | No | No |
| 26 | Subtitle | SubRip (SRT) | kor | SDH | No | No |
| 27 | Subtitle | SubRip (SRT) | pol | — | No | No |
| 28 | Subtitle | SubRip (SRT) | rum | — | No | No |
| 29 | Subtitle | SubRip (SRT) | tur | — | No | No |
| 30 | Subtitle | SubRip (SRT) | chi | Hong Kong | No | No |
| 31 | Subtitle | SubRip (SRT) | chi | Traditional | No | No |

## Claims table

| Claim | Status | Evidence | Confidence |
| --- | --- | --- | --- |
| 1. S1 contains Happy Hot Diggity Dog Holiday followed by Happy Holiday Helpers. | PROVED | Viewed English title cards at 01:03.500 and 11:32.500, with timing-aligned English SDH on #28. | high |
| 2. The S1 pair differs from the S3 pair, Enough Stuff followed by The Hippity Hop Horse Show. | PROVED | Different story names in the S1 cards and S3 SDH, distinct images at three matched offsets, and a 1:40.33 duration difference. | high |
| S3 has visible title cards for both stories. | UNPROVED | Six frames sampled near the captioned S3 story introductions showed scenes without title lettering. | low |
| 3. S1 audio #1 is flagged default, audio #7 is tagged English, and subtitle #28 is English SDH. | PROVED | FFmpeg input stream dispositions, language tags and titles, plus sampled SDH text. | high |
| S1 audio #7 contains spoken English. | CONSISTENT-ONLY | English audio tag, English title cards and SDH timed to those cards. Audio was not listened to. | med |
| S1 default audio #1 contains spoken English. | UNPROVED | FFmpeg surfaced no language tag or title for #1. Audio was not listened to. | low |
| A player honoring the container default selects S1 #1. | PROVED | #1 is the sole audio track carrying the default disposition. | high |
| A specific Plex user or client selects S1 #1 or #7 automatically. | UNPROVED | Playback and user/client language preference were outside this check. | low |
| 4. File sizes, UTC mtimes, container durations and video properties are as listed above. | PROVED | Sonarr-mount `stat` and FFmpeg input diagnostics. | high |

## Differences from saved evidence in GH #992

- The 2026-10-14 checkpoint records one already-issued replacement, GUID `0994b439-5ecf-4f6c-940b-c3f28772f863`, Sonarr file `80066` and import rows `67063` and `67064`. Those IDs are historical issue evidence. The present check inspected the two specified mounted files. [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992)
- The checkpoint left content and audio verification open. The current S1 file now has direct proof of the two correct stories in order and a complete stream inventory. Spoken English on #7 remains **CONSISTENT-ONLY**. The current S3 comparison has both other story titles in embedded SDH. Its size and the S1 size agree with the supplied listings.
- Source SHA and final Plex verification remain **UNPROVED**. The hashes in this report identify extracted PNGs. The prior wrong CRFW file `24865` itself was outside the present comparison.

## Gaps (exact)

- Both requested Sonarr-container `ffprobe` invocations failed with `exec: "ffprobe": executable file not found in $PATH`. That sub-check stopped. Container and stream facts come from diagnostics printed during independently authorized Bazarr subtitle/frame extraction.
- For S1 audio #1, #2 and #24, FFmpeg displayed no language tag. The exact underlying language values and the spoken content of those tracks remain **UNPROVED**. No playback selection or Plex library/account verification was performed.
- S3 exact on-screen title cards remain **UNPROVED**. Both names occur in the source-time English SDH cues above. Six sampled S3 introduction frames show the corresponding scene transitions and settings, with no title lettering.
- No first-64-KiB or whole-media SHA-256 was calculated. Current import lineage, repair state and identity of the historical wrong file were outside this check.

## No-write statement

No writes were made in another pod, on a media/NFS path, or to any service, database, tracker or repository. No service HTTP, credential inspection, repair or download was performed. The local report is the sole retained artifact. Temporary frames, subtitles and diagnostics were removed from the worker’s runtime directory.
