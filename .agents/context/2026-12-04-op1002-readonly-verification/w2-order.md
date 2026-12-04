WORKER ID: w2-pokemon. RESULT: /tmp/claude-1000/-home-dev-work-haynesnetwork-1204-223103/bf8c2f28-87a6-44f3-ac80-3f8728cf06a4/scratchpad/w2/result.md

CHECK: Pokémon (1997) S03E34 "Hour of the Houndour" (Sonarr whole episode 49232), physical and Plex facts.
Saved claim (GH #992, 2026-10-14): verified file = Sonarr file 80065, 839928932 bytes, 640x480, sole English AAC stream 1, import 67058, GUID ba7f6d04-f0a5-47c5-a148-46e9ba314dd1; content inferred correct from Houndour pack / rocky night clearing / Onix frames; both Plex servers passed a strict check at 12:35:53Z.
COORDINATOR OBSERVATION 2026-12-04: the file now on disk is
/data/haynestower/Media/TV Shows/Pokémon/Season 3/Pokémon (1997) - S03E34 - Hour of the Houndour [NF WEBDL-1080p][AAC 2.0][x264]-Emmid.mkv  = 921307807 bytes, mtime 2026-11-04 16:31:54 -0500. E32 and E33 beside it are also NF/Emmid files dated 2026-11-04. So the saved 80065 file appears to have been REPLACED after the pause.

ANSWER, each independently:
1. Physical: ffprobe the current E34 file (duration, video, every audio/subtitle stream with language/default). List Season 3 E30-E38 files with size and mtime. Is any 839928932-byte or 640x480 E34 file still anywhere in the series folder?
2. Content: does the current file actually contain "Hour of the Houndour" (title card text, Houndour pack, Onix), in English? Use chapters/subtitles first, then at most 8 frames. Say what is PROVED vs CONSISTENT-ONLY. You cannot listen; say so.
3. Who/what replaced it and when: grep Sonarr's text logs under /config/logs for "Hour of the Houndour", "S03E34", "Emmid" (they may not reach back to 2026-11-04; say what date range the logs cover). Report whether it looks like a normal Sonarr quality upgrade (RSS/automatic), a season-pack import (E32-E34 same minute?), or a manual/agent action. If logs do not cover it, name that exact gap.
4. Plex: on BOTH Plex servers (pods plex and plexops, ns media), via read-only library DB only: which media part(s) does the S03E34 item point to (path, size, duration, audio streams), is there exactly one part, when was it added/updated, and is any stale part for the old 839928932-byte file still attached? Report aggregate view counts for the item (number of accounts with a view, not who).
5. State whether the saved #992 proof (file 80065) still describes the live file: yes/no and why.
