# OP1002: read-only check of the paused Mickey and Pokémon repairs (2026-12-04)

Story: OpenProject 1002 under epic 815. Coordinator: session `haynesnetwork-1204-223103` (claude-fable-5-2).
Workers: four native `codex exec` runs in the coordinator's pod, header `model: gpt-6.2-sol`, effort high.
Nothing was written to any media file, *arr, Plex, Seerr, the app or its database. GH #992 and #991 stay paused;
OP993's Q-13 stays held.

| Worker | Native session | Tokens | Check |
| --- | --- | ---: | --- |
| w1-mickey | `01a24335-b924-7a03-b621-04ee2ed080d0` | 51,686 | Mickey S01E45-46 content, pair, language |
| w2-pokemon | `01a24335-c22f-74c0-9108-11eb61e63df9` | 52,697 | Pokémon S03E34 file, content, Plex |
| w3-records | `01a24335-cb2e-7c72-95f3-07cd87072f03` | 137,391 | Fix, Carry and ledger rows (Postgres replica) |
| w4-followup | `01a2433c-c5ee-7a03-9011-fdace3b10804` | 89,760 | Pokémon E31-E33, batch extent, Mickey on HaynesOps Plex |

Each worker's order and result are beside this file; `worker-rules.md` is the shared rule block. A one-line model
probe printed header `gpt-6.2-sol` while the model described itself as "gpt-6-astra": the header is the receipt.

## Read routes used

`kubectl get`; exec in the Sonarr pod for `ls`/`stat`/text logs; ffmpeg to stdout in the Bazarr pod (single
frames, subtitle text); the HaynesOps Plex library DB opened read-only; psql on replica `postgres16-7` in read-only
transactions. No Sonarr, Plex, Seerr, SABnzbd or app HTTP call and no API key or token.

## Findings

**Mickey Mouse: Mixed-Up Adventures S01E45-46**

- Proved: the imported file (1,455,149,536 bytes) holds "Happy Hot Diggity Dog Holiday!" then "Happy Holiday
  Helpers!", by both title cards and timed English SDH. It is not the Season 3 "Enough Stuff" content.
- Proved: Fix `37685a87` is `completed` (normal sync matched imports 67063/67064 at 2026-10-14T12:45:04Z, after
  the Job stop request, so #992's `search_triggered` was already stale). Carry `435140f6` is `verified`.
- Proved: HaynesOps Plex has one part, this file, no old CRFW part, zero accounts with a view.
- Not proved: spoken language. The container default is audio stream 1, which has no language tag; the
  English-tagged stream is 7. Plex shows the untagged stream 1 as `en` and default, so Plex will play stream 1.
  Nobody has listened to it.

**Pokémon (1997) S03E34**

- Proved: the file #992 verified (Sonarr file 80065, 839,928,932 bytes, 480p) is gone. On 2026-11-05 Sonarr
  grabbed `Pokemon.Horizons.The.Series.S03E34...MULTi-Emmid` (history 69723), deleted the verified file (70070)
  and imported the new one (70071, file 81098). Its title card reads "RESPECTIVE DEPARTURES" (Pokémon Horizons);
  default audio is German.
- Proved: the same batch replaced S03E32 and S03E33, both accepted finishes in #992. Their title cards now read
  "LAPRAS'S FEELINGS FOR ITS FRIENDS" and "ROAR OF THE BLACK RAYQUAZA". E31 is still the wrong file held in
  October ("SONG WITHIN THE MIST").
- Proved: the batch was 15 episodes: S03E32-E34 and library slots S20E01-E12 (releases named Horizons S01E01-E12).
  Every grab imported. Whether the S20 slots now hold wrong content was not checked.
- Proved: Fix `62c5935f` `completed`, Carry `72b80e16` `verified`, nothing open app-side. The janitor only
  observed (census).
- Finish 64: not outstanding and must not be delivered. Its app-side conditions were met on 2026-10-14 and the
  file it would certify no longer exists.
- Not proved: who or what started the November grabs (Sonarr's logs start 2026-11-19; no Sonarr API read). The
  grabs are two seconds apart in two runs (Season 3 at 00:12Z, the Horizons S01 set at 00:43Z), which fits two
  search commands, not RSS.

## Gaps

- The PVC checkpoints named in #992 (`/home/dev/.local/state/selfserve-plan077/...`, commands 63/64, 112/113, stop
  receipts) are not on this pod's volume and were not re-read.
- HaynesTower Plex is not reachable from this profile; only HaynesOps was read.
- Sonarr-native rows (current episode file, history, the command that started the November searches).
- No listening check of any audio stream.

The next safe queue is on OP1002. Owner ruling 2026-12-04, by phone question: "Find the cause first" (no block
term and no re-repair yet); that read-only work is story OP1005.
