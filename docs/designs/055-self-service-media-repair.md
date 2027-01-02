# DESIGN-055: Self-service media repair: the Repair Guide, its remedies, and the Seerr issue bridge

- **Status:** Accepted (owner, 2026-10-12: ADR-109, ADR-110 and ADR-111 accepted; Q-01..Q-05 ruled below; P1..P8
  approved in PLAN-077's order, one phase per release, each verified live before the next)
- **Implementation amendment, 2026-10-14:** driving-agent design review authorized P4 decision 40 implementation
  at 09:36Z. This is not a new owner ADR ruling or approval for live execution. Accepted ADRs stay unchanged.
- **Last updated:** 2027-01-02 (OP1646, D-16: what another download for the episode does to a run: one question before every delete, decision 7, "A rival", also for a download that only a client knows, and decision 16's rule for the last delete). Before that: 2027-01-01 (OP1646, D-16: decision 16, the staging show, **approved, built and off**; Q-16 answered). Before that: 2027-01-01 (OP1629, D-16: decision 16 proposed; Q-16 asked anew). Before that: 2026-12-31 (OP1629, D-16: a file of another show of the same name, and a show that is itself filed wrong; after its review at least two files, and the rule for going back to an older image). Before that: 2026-12-31 (OP1615, D-16: which copy that is far too long ends a run, what staff's ticket then says, and what History gives a member). Before that: 2026-12-31 (OP1625, D-16: two causes the diagnosis missed, a file that is far too long and a picture with only Dolby Vision; what follows for the choice and for the Copy Check, decision 8). Before that: 2026-12-30 (OP1623, D-16: decision 11, the second SABnzbd; decision 15, which image may take over). Before that: 2026-12-30 (OP1614, D-16: decision 15, the schedule, who is told of a run that needs a person, and which image may take over an open run). Before that: 2026-12-30 (OP1562, D-16: decision 6, the exchange in two commands, both files with the mark, what the last look waits for, what stays open, and its results on the rig; decision 14, which file is whose). Before that: 2026-12-30 (OP1562, D-16: decision 14, the Keep Mark, built; what differs from the proposal, and its proof on the rig). Before that 2026-12-29 (OP1562, D-16: decision 14, the Keep Mark, proposed to close the gap while no pass runs, and its core tried by hand on the disposable Sonarr; Q-15 and Q-16 as one question each). Before that 2026-12-29 (OP1562, D-16: the proof with a real SABnzbd 5.2.0; a download that Sonarr recorded as failed is over at once; the app's own removal leaves no job in SABnzbd's archive). Before that 2026-12-29 (OP1562, D-16: the job ids of SABnzbd 5, and what the proof's stand-in for SABnzbd did not show). Before that 2026-12-29 (OP1562, D-09 and D-16: a season Fix and a search of a season, show or collection leave out the episodes an open Fix Run holds). Before that 2026-12-29 (OP1572, D-07: a download goes to staff while any open Fix waits for another episode that a removal or an import would touch, and an import counts only its own file, and a Fix is not waited for on a download it marked failed itself; D-08 and D-09: a Fix leaves a download alone while another episode's copy in it is still coming, searches for the missing episodes too when their copy in it is stuck, and gives the queued download as the reason when it is the reason). Before that 2026-12-29 (OP1571, D-02: a Repair Request and a Fix take the same title lock, and a season Fix does not hold up a repair of an episode it left out; D-07: a download that also holds an episode such a Fix still acts on goes to staff). Before that 2026-12-29 (OP1563, D-09 and D-15: a pack held for a copy says whether that copy is on its way or stopped, and Force Search on a season or a show leaves out the episodes with a copy, but searches the ones an open season Fix is for). Before that 2026-12-29 (OP1563, D-09 and D-15: a season Fix leaves out an episode whose new copy was already found, and file Fixes that overlap are refused). Before that 2026-12-29 (D-16 proposed: one-press Fix for one episode, ADR-130, OP1562). Before that 2026-12-29 (OP1559, the small dead ends: D-02, D-06, D-07, D-09 and D-15). Before that 2026-10-14 (P4 decision 39 failed-grab staff continuation). Before that 2026-10-14 (P6 decision 15 paired-file track hints). Before that 2026-10-14 (P4 decision 38 owned-import follow-through and D-12 staff guidance). Before that 2026-10-13 (P4 decision 38, the coordinator's ruling on #928: the staff Wrong-Content Replace). Before that 2026-10-13 (P7 decisions 1-10 after D-11: the Seerr Issue bridge as built, the bridge user, the `seerr_issue_bridge` setting, the comment's wording, one write per issue and kind, the exact link, when the resolve happens; Q-12 raised). Before that 2026-10-13 (P6 decision 14 scoped to the audit's flagged shows, ADR-115). Before that 2026-10-13 (P4 decisions 35 to 37, issue #928's evidence: a placement may change the episode count, a second parking episode for a second open cycle, the Second-Copy Fix takes a multi-episode copy). Before that 2026-10-13 (P6 decision 14 and Q-03 amended: the owner's ruling on #955, "English if present", for staff defaults). Before that 2026-10-13 (P6 decision 3: a server's item is the one in a library of the title's own kind, PR #954; P6's live status and sweep in PLAN-077). Before that 2026-10-13 (P6 decision 13: the Language Replace never takes another post of the file's own release; decision 2: Plex lists a show's own track languages first). Before that 2026-10-13 (P4 decisions 26 to 34, ADR-114, the owner's ruling on issue #928 "Carry marks, then move": the Watch Carry, the Plex ordering switch inside it, and a two-episode file through the parking episode; decisions 10, 20, 21 and 23 amended). Before that 2026-10-13 (P6 decisions 1-12 after D-08: the language-aware Wrong language as built, Q-08 answered (a show only), the Audio Preference write and read-back, the track advice, the Language Replace, no removal without a release in the language, a season one episode at a time, the staff scan). Before that 2026-10-13 (P5 decision 17, issue #936: a release that holds several episodes, every one of them
  missing, is a pick for all of them). Before that 2026-10-13 (P4 decision 25, issue #928: the staff Second-Copy Fix). Before that 2026-10-13 (P5 decision 15: another movie's release is refused; P5 decisions 1-14 after D-06: the Release Pick as built, the season list narrowed to the episode, Q-07's override half resolved, the Release List, the open check per episode, the follow-through). Before that 2026-10-13 (P4 decisions 18 to 24, the owner's ruling on Q-11: staff's Season Re-map puts every file of a season where its own name says, passing cycles through a parking episode, after a Plex check, a watch-state check and an evidence spot-check). Before that 2026-10-13 (Q-10 ruled A, ADR-113: the Mislabel Block's mislabelled-name terms, D-05 "Q-10 ruling decisions"). Before that 2026-10-13 (P4 decisions after D-05: the Episode Re-map as built, no discard, the Title Check and the Mislabel Block as built; decisions 15 to 17: a flag the person cannot act on goes to staff, a library's own names are no evidence, staff run the re-map from the cluster). Before that 2026-10-12 (P3 decisions after D-11: the Seerr Issue mirror, the title page reports, the `/r/seerr/<id>` link, the admin list and Activity's Import Check row; P2 decisions in D-02, D-05 and D-07; P1 decisions in D-08 and D-09; D-12 and Q-04 and Q-09 amended: the readiness gate is the owner's judgment, ADR-112)
- **Satisfies:** PRD-001 R-262..R-271, US-18, US-19, AC-40..AC-45; governed by ADR-109 (repair in place), ADR-110
  (episode-title evidence; amended by ADR-113, mislabelled-name terms), ADR-111 (Seerr issue bridge and readiness gate). Extends DESIGN-005 (Fix D-15, Force Search
  D-17, one search per Fix D-25), DESIGN-046 (the queue janitor), DESIGN-052 (term grammar and single-writer profiles),
  DESIGN-030 (Activity), DESIGN-012 (webhook ingestion), DESIGN-032 (ticket locator). Plan: PLAN-077.

## Overview

The owner wants Plex users to fix problems themselves on haynesnetwork.com instead of filing Seerr issues for staff.
That can become the rule only once the platform reliably fixes what people actually report. Three Seerr issues were
worked by hand on 2026-10-12, and none was self-serviceable:

| Case | The report | What it really was | What fixed it by hand | What today's tools would have done | Remedy here |
|---|---|---|---|---|---|
| A. Regular Show: The Lost Tapes S01 (Seerr 4) | "Missing episode 11 and all the episodes after 10 are slid up by 1" | A BiOMA pack numbered one behind TVDB from E12 on: 8 files one slot low, the real E11 "upgraded" away; a Disney+ E23 filed on E24; the only E11 and E13 releases rejected by the profile; Portuguese default audio | Manual import of the existing files, highest first, then rename; two override grabs plus manual imports; a hand unpack of a `.7z`; a per-series release profile; Plex show-level audio language | Episode Fix: blocklist, then a search that finds nothing acceptable. Season Fix: also blocklists the 10 good releases | D-04 Re-map, D-05 Mislabel Block, D-06 Release Pick, D-08 language check, D-09 season guard |
| B. The Paper (2025) S02E06 (Seerr 3) | "Missing episode 6" | A finished download whose inner file name Sonarr parsed as 2x06 to 2x125; import blocked 18 days; the janitor saw it 423 times as `unknown` | Admin manual import | Force Search: 81 releases, 0 grabbed (the stuck download held the episode). Activity Retry import: same failure, admins only | D-07 queue-aware Force Search and Import Check |
| C. GoodFellas (1990) (Seerr 2) | "Click play, it says I just watched it" | A healthy 87.6 GB DV remux; the play never reached our servers (most likely Plex's own free-catalogue copy) | Nothing to fix on the server | A Won't play Fix with no grab history deletes the 88 GB file and downloads an essentially identical release | D-09 playback triage and Replacement Preview |

The shape: Fix and Force Search stay the only buttons. Each opens the **Repair Guide**, which asks one question at a
time, reads the evidence, previews the remedy, and acts only after the person confirms. Every remedy is a **Repair
Request** with an audit trail, budgeted like Fix. Seerr issues are mirrored into the app and linked to the guide, and
every new report is worked through those tools first, and the owner decides when self-service becomes the default (D-12).

**Facts this design relies on (read-only, 2026-10-12).** Sonarr 4.0.20.3012 and Radarr 6.4.4.10685, both with no
recycle bin (`recycleBin: ""`): a deleted or replaced file is gone. Seerr 3.5.0: 4 issues ever, 18 users, 17 of them
on the default permissions that include `MANAGE_ISSUES`, 10 with an app account (by email); the webhook to the app is
on with types 204 (media events only); the API key acts as user 1 unless `X-API-User` names another. SABnzbd 5.1.3
leaves obfuscated `.7z` posts un-extracted (haynes-ops#3834); since 2026-09-29 the janitor's `bad_release` cell has
removed and blocklisted 82 Sonarr downloads carrying "Found archive file" (issue #887). The janitor's *arr family is
at L2. App usage: 2 Fix requests in 90 days (one person), 1 Helpdesk ticket ever.

## Detailed design

### D-01 The Repair Guide

> **Proposed change (D-16, ADR-130):** Fix on one Sonarr episode stops opening this guide. The section below applies until
> D-16's switch is on, and stays for movies and seasons.

- **Entry points.** The existing `<MediaAction action="fix">` and `<MediaAction action="forceSearch">` (ADR-071) open
  the guide instead of today's dialogs. No new head button. A verb shown inside the guide that is a media action
  ("Pick a release", "Import it") gets a `MEDIA_ACTIONS` registry row and the action-anatomy guard's token list.
- **Container.** A `Modal` (hard rule 8: an explanatory multi-step confirm). Steps replace each other in place inside
  the modal body, which reserves its height for the tallest step, so nothing outside it moves (hard rule 9).
- **Question tree.**

  | Entry | First question | Routes to |
  |---|---|---|
  | Fix on an episode or movie with a file | "What's wrong?" (the R-45 reasons, worded for people) | Won't play: D-09 triage, then Fix with the Replacement Preview. Wrong language: D-08. Wrong episode or wrong content on one TV episode opens D-15, with a move available only through the confirmed D-04 path. A wrong movie runs Fix with the Replacement Preview. Missing subtitles: the Bazarr path (ADR-016). Wrong version or quality: Fix, with "See every release" (D-06). Something else on one TV episode offers the replacement path or a separate description of a different issue (D-15). |
  | Fix on a season (`Fix · Season N`) | "Which episodes are wrong?" | D-09 season guard; "they're all shifted by one" opens D-04 |
  | Force Search on a missing episode or movie | none: it reads the queue first | D-07; when nothing is found, "See every release" opens D-06 |
  | A Seerr issue link (D-11) | preselected from the issue (D-10 routing table) | as above |

- **Preview contract.** Before any write the guide shows what it found (the evidence, each item with its source), what
  it will do, and what will be gone afterwards (any file, any blocklisted release). "Gone" lines are never pre-ticked.
  The confirm button names the action ("Move 8 files", "Import it", "Grab this release").
- **Outcome.** After the write the slot shows the ADR-028 live chip, and the final line says what happened in plain
  words. The same text becomes the Seerr resolve note (D-10).
- **Copy.** Owner copy rules: no em-dashes, no personal names, friendly and plain, "cluster" never "Kubernetes".

### D-02 Repair Requests

- **Table `repair_requests`** (BC-03), guard-listed in `no-direct-state-writes`:
  `id` uuid · `requester_id` FK users · `media_item_id` FK media_items · `kind` text CHECK (`remap`,
  `import_download`, `release_pick`, `audio_preference`, `language_search`) · `scope` text CHECK (`item`, `season`,
  `episode`) · `season_number` int null · `target_child_ids` int[] (episode ids) · `target_label` text · `reason` text
  null (a `FIX_REASONS` value when the guide started from Fix) · `preview` jsonb (exactly what was shown and confirmed)
  · `status` text CHECK (`pending`, `actioned`, `completed`, `refused`, `failed`, `timed_out`) · `actions_taken` jsonb
  (the `FixActionEntry[]` shape) · `seerr_issue_id` int null · `fix_request_id` uuid null (when the guide ended in a
  classic Fix) · `created_at`, `updated_at`, `completed_at`.
- **Single writer** `packages/domain/src/repair-requests.ts`: `createRepairRequest` (pending row plus a
  `repair_requested` ledger event in one transaction, before any mutating call, under the per-requester advisory lock
  and then the per-title one that `createFixRequest` takes, DESIGN-005 D-09, OP1571), `recordRepairAction`, `completeRepairRequest`, `refuseRepairRequest`. Ledger event
  types gain `repair_requested`, `repair_completed`, `repair_failed`, and `release_list_requested` (D-06).
- **Budget (ADR-080).** `countRecentFixBudget` also counts `repair_requests` and `release_list_requested` events, in
  the arr pool. Admins bypass as today. One press is one unit, however many calls it makes.
- **One open repair per grain.** At most one open Repair Request or Fix Request per (movie) or (series, season); the
  open check is shared both ways, so a re-map and a season Fix cannot run together, also when two people press at once.
  A season Fix does not hold the episodes it recorded as left out (their copy was already coming), so an import or a Release
  Pick on those alone may open beside it, and the other way round (DESIGN-005 D-09, OP1571).
- **Completion** is read, never assumed: a re-map completes when the episode-file read-back matches the plan; an
  import when the target episode or movie has the imported file; a grab when the ADR-028 phase reaches `complete`. Open
  rows time out at the existing 48-hour horizon (`FIX_TIMEOUT_HORIZON_MS`).
- **As built in P2 (2026-10-12, migration 0099).** The table, the `repair_requested` / `repair_completed` /
  `repair_failed` events and the writer (`createRepairRequest`, `recordRepairTransition`, `completeRepairRequests`,
  `expireStaleRepairRequests`) landed with kind `import_download`. `countRecentFixBudget` counts Repair Requests.
  The open check, both ways: a repair meets any open repair on the movie or on the same season; against a Fix, a season
  Fix matches by its season and an episode Fix by its episode. An import onto one episode is therefore not held up by a
  Fix on another episode of the same season, which touches a different file (seen in e2e: a Fix still waiting for its
  replacement on S01E02 would otherwise block importing S01E10 for up to 48 hours). The writer can also take the
  season's episode ids, for a remedy that moves files across the season (P4's re-map). `release_list_requested` arrives
  with P5 (P5 decision 8), and P5 narrows the open check for an episode remedy to its episode (P5 decision 6). The `refused` status exists but P2 never writes it: every refusal is thrown before the row, as in P1.
- **Amended 2026-12-29 (OP1559).** The open check ignores a `missing_subtitles` Fix, both ways: it touches no file
  (DESIGN-005 D-09). The staff continuations and the owned-import lookup (P4 decisions 38 to 40) ignore it too. The
  refusal names the target in plain words ("A repair for this season is already open."), never an id.

### D-03 The write surface (hard rule 4)

Every write goes through `@hnet/arr/write`, `@hnet/plex/write` or the Seerr write client, called only from
`packages/domain`, after its Repair Request row (or, for the bridge, its write row) is committed.

| Call | Where | Endpoint | Used by |
|---|---|---|---|
| `manualImport(files, importMode)` | Sonarr, Radarr | `POST /api/v3/command` `ManualImport` | D-04, D-06 follow-through, D-07 |
| `renameFiles(...)` | Sonarr (series + file ids), Radarr (movie ids) | `POST /api/v3/command` `RenameFiles` | D-04 |
| `grabRelease({guid, indexerId, override?})` | Sonarr, Radarr | `POST /api/v3/release` | D-06, D-08 |
| `deleteQueueItem(id, {removeFromClient, blocklist, skipRedownload: true})` | exists | `DELETE /api/v3/queue/{id}` | D-07 |
| Mislabel Block profile write | Sonarr | `/api/v3/releaseprofile` | D-05 |
| `setAudioLanguagePreference(ratingKey, locale)` (named `setItemPreference` before P6) | each Plex server that carries the show | `PUT /library/metadata/{ratingKey}/prefs?audioLanguage=<locale>` | D-08, a show's original language only (Q-03 ruling, Q-08: a show only; P6 decision 2) |
| `commentOnIssue`, `resolveIssue` | Seerr, with `X-API-User` | `POST /api/v1/issue/{id}/comment`, `POST /api/v1/issue/{id}/resolved` | D-10, as the bridge user (Q-02 ruling) |
| `scrobble`, `unscrobble`, `setProgress` as each account | each Plex server, with the account's own token (the owner's, or a friend's per-server token from plex.tv `shared_servers`) | `/:/scrobble`, `/:/unscrobble`, `/:/progress` | P4 decisions 26-34, the Watch Carry (ADR-114), staff moves only |
| `setShowOrdering`, `refreshMetadata` | each Plex server carrying the show | `PUT /library/metadata/{show}/prefs?showOrdering=`, `PUT /library/metadata/{show}/refresh` | P4 decision 31, inside a Watch Carry only |

New reads (`@hnet/arr/read` and the Plex and Seerr read clients): `getManualImport` by `downloadId` or by folder
(series, season), `listReleases` by episode or movie, queue records for a target, episode and movie files with
`mediaInfo`, Seerr `listIssues` and `getIssue`, Plex item streams and preferences.

**Contract rule.** Each new request body is pinned in a fixture taken from the UI's own request in the version
that ran at the time (Sonarr 4.0.20.3012, Radarr 6.4.4.10685, Seerr 3.5.0; on 2026-12-29 Radarr runs 7.1.2.11103) and
asserted in `write-clients.test.ts` (P2's `ManualImport` in `manual-import-clients.test.ts`, beside its reads); the app sends no field the UI does not send. The
`arr-write-import-guard` test stays green.

### D-04 Episode Re-map

The remedy for "this file is really episode N" and "every episode from N on is shifted by one". It moves existing
library files onto the right episodes with Sonarr's own manual import. Nothing is downloaded.

1. **Scope.** One season of one Sonarr series. Every source is an episode file of that season inside the series
   folder. Movies have no re-map; a wrong movie is a Fix.
2. **Claims.** A single move (the file on episode A belongs to episode B), or a shift (every file from episode N
   through M, default the last episode with a file, moves by k = +1 or -1). The guide pre-fills a shift when Title
   Evidence (D-05) or Title Check flags suggest one, and shows each file's verdict beside it.
3. **No implicit displacement.** Every target slot must be empty, or hold a file that the plan itself moves, or hold a
   file the person explicitly ticks "discard this file" for (shown with its name and size, never pre-ticked). With no
   recycle bin, an import onto an occupied slot deletes that slot's file for good, so the plan refuses every other case.
   *As built (P4 decisions 2 and 3): the discard tick is not offered, since a re-map never deletes a file (owner ruling,
   2026-10-12); for a library file, an import onto an occupied slot would leave that slot's file on disk but unmapped.*
4. **Order.** For k = +1, highest episode first; for k = -1, lowest first; a single move is one step. This is the order
   that fixed Case A by hand: each move lands on a slot whose file has already moved. A cycle (a swap) has no free slot
   to pass through and is refused with "ask staff".
   *Staff's Season Re-map (P4 decisions 18 to 24) orders swaps and rotations through a free parking episode; the
   person's re-map still refuses them.*
5. **Multi-episode files** move as a set (their episode ids shift together). A plan that would split one is refused.
6. **Freshness.** Just before executing, the season's episode files are read again; if any file id, size or mapping
   differs from the preview, nothing runs and the guide shows the new state.
7. **Execution.** For each step: read the file's manual-import candidate (`GET /manualimport` on the season folder with
   `filterExistingFiles=false`), send `ManualImport` with `importMode: 'move'`, the target episode ids, and the file's
   own quality, languages and release group; read the series' episode files back and check the file is on its target.
   The first mismatch stops the run; the steps done so far are each complete and lose nothing, by rule 4's order.
8. **Rename.** `RenameFiles` for the moved files, then a read-back of their names.
9. **Vacated slots.** Each episode left without a file is offered Force Search (D-07) or the Release Pick (D-06) in the
   same guide. Case A's Spice It Up is that step.
10. **Mislabel offer.** When the plan is a shift and two or more moved files came from one release group (from each
    file's grab or import history), the result step offers "Stop <group> from filing this show again", which writes a
    Mislabel Block term (D-05) on confirm.
11. **Limits.** At most 40 moves per request. Refused while any queue record targets that season (an import could race
    the moves) or another open repair or Fix holds it (D-02).
12. **Who.** Anyone who can use Fix, within the budget: no file is lost without an explicit discard tick, and a re-map
    can be reversed by another re-map.

### D-05 Title Evidence, the Title Check and the Mislabel Block (ADR-110)

**Title Evidence** (`packages/domain/src/title-evidence.ts`, pure):

1. Normalize: lowercase, fold accents, `&` to "and", drop punctuation, apostrophes and the quality, source, codec,
   audio, language and group tokens (`2160p`, `WEB-DL`, `AMZN`, `HMAX`, `DSNP`, `PCOK`, `DDP5.1`, `H.265`, `DUAL`,
   `MULTI` and the rest, a versioned list).
2. Extract the title segment: the tokens after the `SxxEyy` (or `NxNN`) token up to the first stripped token.
   `Regular.Show.The.Lost.Tapes.S01E10.Spice.It.Up.1080p...` gives "spice it up";
   `The_Paper_2025_S02E06_125_Years_Young_...` gives "125 years young"; a BiOMA name gives nothing.
3. Score the segment against every TVDB title of the season (from the *arr's episode list; two-part titles split on
   `/` or `;`), by token-set similarity.
4. Verdict against the numbered episode: `agrees` (the numbered episode is the best match and scores at least 0.8),
   `disagrees` (another episode scores at least 0.8 and beats the numbered one by at least 0.3; the best episode and
   score are kept), `silent` (an empty segment), otherwise `ambiguous`. The thresholds are starting values that the
   Title Check census tunes before anything relies on them (PLAN-077 P4).
5. A title that agrees outranks the number; silence and ambiguity are never evidence against an import.

**As built in P2 (2026-10-12, `title-evidence.ts`, TITLE_EVIDENCE_VERSION 1).** The rules above, with what the live
names forced (1,817 real release names from Sonarr's Lost Tapes search and grab history were parsed; only true
mismatches stay `ambiguous`):

- `agrees` needs the numbered (or mapped) episode to be the season's best match (rule 4), so a close call where another
  episode scores higher is `ambiguous`. Scoring is the Dice coefficient on token sets; a two-part title scores its whole
  and each part. Titles that are empty, "TBA" or "TBD" leave nothing to compare: `silent`.
- Two kinds of stop token: codes (`1080p`, `x264`, `AMZN`, ...) always end the title; words that are also tags (`red`,
  `french`, `proper`, `dual`, ...) end it only when another stop token follows ("Franklin and the Red Scooter").
- Multi-episode names are a range, as Sonarr reads them (`S01E01-E03`, `S01E55E56`); a file is judged against all the
  episodes it holds. Spelling variants match (hyphens joined, accented letters dropped, `12,000`, `2½`, `&amp;`).
- Two additions for the Import Check (D-07): **movie Title Evidence** (the release's title, before its year, must
  contain the movie's title, original title or an alternate title, at least 0.8 of its words, and name a year within one
  of the movie's; a TV-shaped name is `ambiguous`) and the **series year** (a release whose series part names a year more
  than one off the series' year names another show).
- Q-06 data: Dice marks down shortened titles (`Terror.Tales.of.the.Park.VII` for the Halloween special scores 0.71;
  a two-episode file named with both titles 0.67 to 0.75), so those stay `ambiguous` until the Title Check census tunes
  the thresholds (P4).

**Title Check** (census, ADR-110 C-03): sync mode `title-check`, hourly at :35 (after the janitor's :25). It reads
Sonarr history `downloadFolderImported` events since its cursor and writes one `title_checks` row per imported file:
`id`, `instance`, `series_id`, `episode_id`, `episode_file_id`, `source_title`, `verdict`, `best_episode_id`,
`score`, `created_at`. A `disagrees` row whose file is still on that episode puts a flag on the episode row of the
title page ("This file's name says it is E23, All You Can Fit") that opens D-04 pre-filled. It writes nothing to
Sonarr. The nightly digest gains one count line.

**Mislabel Block** (T-310, ADR-110 C-04): one Sonarr release profile, "haynesnetwork: mislabelled releases (managed,
do not edit)", "must not contain" terms only, no tags.

- **Term:** `/^(?=.*\b<series title words joined by \W*>\b)(?=.*\b<group>\b)/i`, built only from the DESIGN-052 D-12
  whitelist grammar (words, separators, the apostrophe and accent alternations) and a group token from
  `[A-Za-z0-9.-]`, then checked by the same compile validator before every write.
- **Table `mislabel_block_terms`:** `series_id`, `release_group`, `term`, `repair_request_id`, `state`
  (`active`, `expired`, `removed`), `created_at`, `expires_at` (365 days). At most 500 active terms.
- **Single writer** `reconcileMislabelBlock` (domain): writes and reads back the profile on a confirmed offer (D-04
  rule 10), and in the `title-check` run removes expired terms and repairs drift, the ADR-094 janitor release block
  pattern. A write that cannot be read back answers the person with "not saved" and leaves the term `removed`.
- **Adoption:** Case A's hand-made profile (tag `lost-tapes-release-block`, id 31 on series 1061) becomes the first
  term, after which the tag profile and the tag are removed by hand with a read-back (PLAN-077 P4).
- **Mislabelled names** (ADR-113, the owner's ruling on Q-10): the block also holds terms that name a mislabelled
  release name instead of a group: a `pair` (a number with another episode's title, `S01E11 Secret Menu`), a `double`
  (a double-episode token, `S01E13E14`) and an `alias` (an alternate title Sonarr lists for the series). Pair and double
  carry the series anchor; an alias names the series by itself. Staff add them, and the adoption moves Case A's five in,
  through the same single writer; no person is offered one.

**Q-10 ruling decisions (2026-10-13, ADR-113, built in PLAN-077 P4).** Kept apart from the numbered P4 decisions below.

- **The grammar** (`release-terms.ts` `renderMislabelNameTerm`, `mislabelNameKindOf`):
  `pair` `/^(?=.*(?<![a-z0-9]){series}(?![a-z0-9]))(?=.*(?<![a-z0-9])s0*{S}e0*{E}[^a-z0-9]*{title}(?![a-z0-9]))/i`,
  `double` the same series lookahead then `(?=.*(?<![a-z0-9])s0*{S}e0*{E}[^a-z0-9]*e0*{F}(?![a-z0-9]))` (F after E),
  `alias` `/^(?=.*(?<![a-z0-9]){alias}(?![a-z0-9]))/i`. The words are the exact form's, joined by `[^a-z0-9]*` (their
  apostrophes, accented letters and `&`, as the group term's series words). The episode token is the show template's
  `s0*` form, so `S01E11`, `S1E11` and `S01E011` match and `S01E110` and `S11E11` do not. The hand profile's `[ ._-]`
  and `\b` become `[^a-z0-9]*` and the lookaround boundaries, as in decision 13. A strict template check that also
  compiles the term runs before every write; the writer accepts a group term, a name term or the sentinel and nothing
  else (`isMislabelBlockTerm`).
- **Reading a name** (`parseMislabelName`): a pair is `SxxEyy` then title words (`S01E11 Secret Menu`, or
  `s1e11 secret menu`); a double is `SxxEyyEzz` with z after y (`S01E13E14`, `S01E13-E14`); an alias is a title. Its
  display text (`name_token`) is `S01E11 Secret Menu`, `S01E13E14`, or the alternate title as Sonarr spells it. Season
  0 to 999, episodes from 1. A title word the term cannot write (another script, a symbol) is refused
  (`name_unwritable`).
- **The checks** (`deriveMislabelNameTerm`, ADR-113 C-02): the term must match the mislabelled name in a release title
  of the series, raw and dotted. It must match no ordinary release name of the series (`name_too_broad`): the title
  with every ordinary tag; a pair's words under the next or previous episode or the next season, or an ordinary tag in
  place of its words (`S01E11 1080p` would block the whole episode); a double's two episodes alone and the doubles
  beside it; any release under the series' own title for an alias. A pair must not match a release that gives its
  number the title Sonarr has for it (`name_is_correct`: `S01E12 Secret Menu Item` would stop the right release; the
  titles come from `GET /episode?seriesId=`). An alias must be one of the series' `alternateTitles` (`alias_not_listed`,
  compared folded; the Sonarr series schema gains the field) and must differ from its title (`alias_is_title`). No
  kind may match another library series (`names_other_series`). The series title is the ledger's, else Sonarr's.
- **The writer** (`addMislabelNameTerm({ seriesId, kind, name, origin: 'staff' | 'adoption', dryRun })`): the term is
  derived before the lock (it needs Sonarr's reads), then the group term's `saveTerm` writes it under the same lock:
  idempotent per (series, kind, name), case-insensitive, and per identical term text; the 500 cap counts both kinds;
  expiry; the profile write and read-back; the row in the read-back's transaction; a `removed` row for a write that
  was sent but not confirmed. No Repair Request, no creator, no offer to a person. Removal, reconcile and the hourly
  upkeep handle both kinds unchanged; the removal's audit detail gains `kind` and `nameToken`.
- **Storage** (migration 0102): `kind` (`group`, `pair`, `double`, `alias`, default `group`), `name_token`,
  `release_group` nullable; a group term has its group and no name, a name term its name and no group; a group term's
  origin is `remap` or `adoption`, a name term's `staff` or `adoption`; one live term per (series, kind, lower(group or
  name)). The previous image runs unchanged until a name term exists. After that its writer refuses every profile write
  (its grammar check does not know a name term), which leaves the profile as it is, so a rollback removes the name
  terms first.
- **Staff tool:** `mislabel-block.ts add-name --series <id> (--pair "<SxxEyy title>" | --double <SxxEyyEzz> |
  --alias "<alternate title>") [--dry-run]` adds one as staff (origin `staff`); `adopt --series <id>` takes the same
  name flags for the adoption (origin `adoption`); `list` prints each term's `kind` and `nameToken`.
- **The admin card** (`/admin/fixes`): each term shows its group or its name, then what it blocks ("release group",
  "episode with the wrong title", "double episode", "other title of the show") and where it came from. Text only.
- **Retiring the hand profile** (PLAN-077 P4, owed after the deploy, by hand as ADR-110 C-05): adopt the five names
  (dry run first), read back the Mislabel profile (id 4), then delete profile 3, remove tag 31 from series 1061 and
  delete tag 31, reading back each step. No writer deletes a Sonarr profile or tag.

**P4 decisions (2026-10-13, PLAN-077 P4).** What the build of D-04 and D-05 settled, with the reads behind it:

1. **The kill switch.** One more remedy in `repair_guide_remedies`, `episode_remap`, ships off. It covers the re-map in the
   Fix guide, the Title Check flag on the title page that opens it, and the Mislabel offer after it. The Title Check
   census and the Mislabel Block's upkeep run whatever the switch says (neither moves a file).
2. **What a library-file import does** (Sonarr 4.0.20.3012's `ManualImportService` and `ImportApprovedEpisodes`, read at
   the tag, and Case A's hand fix of 2026-10-12): a `ManualImport` of a file already inside the series folder is not a
   new download. The file stays where it is; Sonarr deletes the episode-file record for that path (a database delete,
   `ManualOverride`), adds a new record on the chosen episodes (a new id, the scene name dropped) and writes no history
   row. An episode that still had another file keeps that file on disk but unmapped. So the plan never imports onto an
   episode whose file it does not move, and the order matters for a run that stops part way.
3. **No discard.** Owner ruling (2026-10-12, the P4 work order): a re-map never deletes a file. Rule 3's "discard this
   file" tick is not built; an episode that keeps a file the plan does not move refuses the plan ("Fix that episode
   first, or ask staff for help").
4. **Two-episode files.** A shift whose range cuts one refuses (rule 5). A single move of one moves the whole file by
   the offset chosen: "the file on S05E06 is really S05E07" moves S05E05-06 to S05E06-07.
5. **Order.** Each move waits for the moves that free its target episodes; among the moves that are ready, a +1 shift
   takes the highest episode first and a -1 shift the lowest. A cycle refuses (a single move or a shift by one cannot
   make one; the check stays as a guard). At most 40 moves.
6. **The run.** One `ManualImport` per move, `importMode: move`, with the fields Sonarr's own series-folder import sends
   (`path`, `folderName`, `seriesId`, `episodeIds`, `releaseGroup`, `quality`, `languages`, `indexerFlags`,
   `releaseType`, `episodeFileId`; no download id), taken from `GET /manualimport?seriesId=&seasonNumber=` for the file.
   Each command is awaited (up to 60 seconds), then read back: the file at that path holds exactly the target episodes.
   The first move that does not land stops the run; what moved is renamed, and the Repair Request closes `failed`, so
   the season's grain is free for the person to run the rest. Every move and read-back is in the request's trail
   (`appendRepairActions`).
7. **Refused while Sonarr is busy.** Besides a queued download for the season (rule 11), the plan refuses while a
   `ManualImport` or `RenameFiles` is still queued or running on Sonarr (`sonarr_busy`): a late command could land on a
   slot a new plan counts as free.
8. **Rename.** One `RenameFiles` with every moved file (`{seriesId, files}`, the body Sonarr's Organize sends), then
   Sonarr's own rename preview (`GET /rename?seriesId=&seasonNumber=`) as the read-back, up to three passes: Sonarr
   renames in its own order and skips a name another file still holds, never overwrites it. A file left with its old
   name is reported (`renamed: false`); it is still on the right episode.
9. **Evidence in the preview** is the file's scene name, else the name the Title Check judged; never the file's path,
   which Sonarr renamed after the episode it sits on.
10. **Plex watch state.** Plex keeps a watched mark on the episode (its metadata item), not on the file, and a re-map
    does not touch Plex: after it, the marks stay on the episode numbers, and the preview says so in one line. A Plex
    episode-ordering change (Case 3 of the P4 work order, The Loud House S10, fixed by hand by switching the show to TVDB
    ordering once nobody had watch state on it) moves watched marks; it is not built here. It would need its own ADR, a
    Plex write and a watch-state check first. **Amended (P4 decisions 26 to 34, ADR-114):** a staff move now carries
    every account's marks onto the content (the Watch Carry), and the ordering switch is built inside it (decision 31).
    The person's own re-map still does not touch Plex.
11. **What names can and cannot see.** LAZY's Amazon season packs of The Loud House S05 and S06 carry no episode titles
    (`The.Loud.House.S05E01.1080p.AMZN.WEBRip.DDP2.0.H.264-LAZY`), so Title Evidence is `silent` and the Title Check
    cannot flag them; subtitle and title-card evidence stay out of scope (Alternatives). A person who sees it can still
    fix S05 with a shift; a scrambled season (S06) is a series of single moves, and a swap needs staff.
12. **The Title Check as built** (`title-check.ts`, migration 0101). The cursor is the newest `history` row's import
    time less two hours of overlap (the first run reads 48 hours). A file's candidate names are the history record's
    `sourceTitle` and its `droppedPath` file name; the kept verdict is any `agrees`, else `disagrees`, else `ambiguous`,
    else `silent`. A series whose episode read fails for a reason that may pass holds the cursor: nothing imported at
    or after its oldest import is written that run, so the next run reads it all again. The hold lasts at most a day
    per import (then it is given up on and the library-wide read picks it up), and a series Sonarr answers 404 for is
    gone and is skipped. One row per file, with the episode numbers stored so a report reads without Sonarr. Every hour the
    open flags of up to 200 series are re-read and a flag whose file has left its episodes is cleared (a re-map, an
    upgrade, a delete); the title page's live read clears one too. The one-off library-wide read
    (`repair-guide.ts title-check --backfill`) judges every import record Sonarr kept, plus the scene name of a current
    file with no record, against the episodes holding the file now. The nightly failure digest gains the count line; a
    flag opened in the last 24 hours sends the digest on its own.
13. **The Mislabel term as built** (`release-terms.ts` `renderMislabelTerm`, `mislabel-block.ts`). D-05's `\b` and `\W*`
    are written `(?<![a-z0-9])`, `(?![a-z0-9])` and `[^a-z0-9]*`: the same in .NET and JavaScript, and `\b` misses an
    `_`-separated name. The group is written in lower case under `/i`. Beyond the grammar it refuses a group that is
    an ordinary tag or a title word (`group_too_broad`) and a series title that would also block another library show
    (`names_other_series`, "Regular Show" against "Regular Show: The Lost Tapes"). A write that cannot be read back
    leaves no active term (one `removed` row; the upkeep takes a stray term out of the profile). A second profile with
    the block's name is never repaired: every write refuses until staff delete the copy, as the Release Block does.
14. **The adoption** (ADR-110 C-05) moves the hand profile's group term (BiOMA on The Lost Tapes) into the Mislabel
    Block. The hand profile (`Regular Show: The Lost Tapes: block off-by-one numbered postings`, id 3, tag 31) also
    holds five terms that are not a series and a group: the German title "Die verlorenen Videos", the double-episode
    token `S01E13E14`, and three number-and-title pairs (`S01E11 Secret Menu`, `S01E13 Smoke Alarm`,
    `S01E24 All You Can Fit`). ADR-110 C-04 admits only series-and-group terms, so the hand profile stays in place until
    the owner rules on Q-10; removing it would drop those five blocks. **Ruled (owner, 2026-10-13): Q-10 option A**
    (ADR-113): the five become mislabelled-name terms of the Mislabel Block, then the hand profile and its tag are
    removed by hand ("Q-10 ruling decisions" above).
15. **A Title Check result belongs to the episode under which it appears.** The title page's flag describes which
    episode the release name points to. It offers "Move it" when that authorized single move can run
    (`TitleFlag.movable`: every destination is free or holds this same file). An occupied destination can already
    have its correct file. The reported episode's Fix opens with the wrong-file reason selected. D-15 describes
    its outcome when no safe replacement path is available. The title page revalidates cached flags when the
    window regains focus after the one-minute freshness window. A different current file ID on the reported
    episode retires the old flag, even when the episode named by the previous file still has its own file.
16. **A library's own file names are no evidence** (v0.115.1, found in the first hourly census): files re-imported from
    a folder of files a Sonarr had already renamed (the 2026-10-12 hand fix of The Loud House S05 re-imported from a hold
    folder) carry that library's earlier, wrong titles (`The Loud House (2016) - S05E46 - Appetite for Destruction
    [AMZN WEBDL-1080p]...`). A name in that shape (`<title> (<year>) - SxxEyy - <title> [`) is not judged: the Title
    Check records it `silent`, and the re-map never shows it as what the file's name says. 15 of the library's 692
    disagreements had such a name (The Loud House 12, Be Cool, Scooby-Doo! 3).
17. **Staff run the re-map from the cluster** (v0.116.0). `repair-guide.ts remap-run --tvdb <id> --season <n>
    (--shift ... | --move ...) --digest <digest>` runs the guide's own `runEpisodeRemap` for a plan staff checked with
    `remap-plan` (a changed plan is refused). Its Repair Request has no requester (`requester_id` null, the trail's
    first step names the staff tool), the "audited, actor null" pattern of the settings, and draws on no one's budget.
    This is how the live census's whole-season offsets that the re-map can fix are worked by staff (issue #916), since a
    person's sign-in cannot be driven from inside the cluster. A staff shift that offers the Mislabel Block (its result
    prints `mislabelGroups`) is accepted with `mislabel-block.ts offer --repair <repair id> --group <group>` (staff, no
    requester). The in-cluster tools now exit only once stdout has drained (a large report piped through `kubectl exec`
    was cut at 64 KiB); the sibling scripts under `packages/sync/src/scripts` got the same fix.
18. **The Season Re-map** (owner ruling on Q-11, 2026-10-13: option A; issue #916). Staff, never a person, from the
    in-cluster tool: `repair-guide.ts season-plan --tvdb <id> --season <n> [--place <from>:<to>,...] [--keep <n>,...]`
    reads and prints the plan; `season-run ... --digest <digest> [--ignore-plex]` runs it (requester null, decision 17;
    behind `episode_remap`). Every file of the season goes to the episode its own names say: the Title Check's precedence
    over its scene name and its judged import name (any `agrees`, else `disagrees`, else `ambiguous`, else `silent`;
    decisions 12 and 16), or where a staff placement says (`--place 21:28`, a two-episode file `--place 53-54:27-28`),
    which outranks a name. A file whose names say nothing stays unless staff place it; `--keep` holds a file in place.
    `season-remap-plan.ts` (pure) and `season-remap-flow.ts`.
19. **Nothing displaced, nothing deleted.** A move is held when an episode it needs keeps a file that does not move:
    `duplicate` (that file's own name agrees with the episode, so this one is a second copy), `collision` (two files
    name one episode), `blocked` (the file in the way stays: held itself, kept, or its name says nothing) and
    `multi_episode` (a two-segment file whose name disagrees; staff place it with a range). Holds cascade to a fixpoint:
    a held file's episodes stay occupied. The plan lists the files whose names say nothing but sit where a moving file
    belongs (`unplaced`), each with a suggestion (the one episode left over if every name-led move went ahead, or an
    ambiguous name's best guess among the leftovers), and those leftover (`open`) episodes. Staff confirm by evidence
    (decision 24) and place them. A second copy, or a file holding another season's or a special's episode, may be
    placed by staff on an open episode of its own chain so the rest of the chain lands: it stays wrong there, still
    flagged (its name still disagrees), and that episode's own file is missing from the library (Fix or Release Pick).
20. **Order and the parking episode.** A step is ready when the episodes it moves onto are free (no file, or left by an
    earlier step). When no step is ready the waits form a cycle (a swap or a rotation): its lowest single-episode file (in a cycle of
    two-episode files only, its lowest file, decision 34) moves first to the **Parking Episode** (an episode of the series with no file that no step targets and no queued
    download or season pack targets, since an import landing on a parked file would replace it; an unmonitored episode
    first, as Sonarr grabs nothing for it, then this season, then specials, then any other season), the rest of the
    cycle follows, and the parked file then moves to its own episode. One parking episode serves every cycle in turn. A series with no free episode at all refuses a cycle
    (`no_parking`): the files cannot pass each other through Sonarr, so the season is listed as a leftover. At most 120
    steps a run.
21. **The Plex check.** Plex reads the episode number from the renamed file and titles the item from its own agent (TMDB
    order on HaynesTower and HaynesOps, except shows switched to TVDB), so a Sonarr move only fixes what viewers see when
    Plex's title for the episode a file moves to is that episode's TVDB title. The plan reads every Plex server that
    carries the series (`media_plex_matches`, then `allLeaves`), counts the season's items whose Plex title is the TVDB
    title of the same number (folded words, Dice at least 0.8; "Episode 13" placeholders say nothing), and lists each
    move whose episode Plex titles differently (an episode with no Plex item yet passes only when the server follows
    TVDB for at least 90% of the season). Such a move makes Plex **worse** when Plex shows the file's own title where it
    sits today (its numbering follows the release, not TVDB); a move whose title is wrong in Plex before and after is
    no worse, and goes ahead with the rest. A run refuses any move that makes Plex worse, or a check that could not be
    done (the plan prints the server's error), unless staff pass `--ignore-plex` (recorded on the Repair Request). So a
    season whose Plex numbering follows the release is left alone: moving it in Sonarr would put the wrong title on it
    in Plex. Switching a show's Plex ordering is staff's `ordering-run` inside a Watch Carry (decision 31).
22. **The run renames as it goes.** Each step: the file's own manual-import candidate, read from the season it sits in
    now (a parked file sits in the parking season); one `ManualImport` (`move`, the decision 6 fields) onto the step's
    episodes; the read-back (the file at its path holds exactly those episodes, under its new id); one `RenameFiles` for
    that file; and the rename read-back (it is off Sonarr's rename preview for that season, under its new path).
    Renaming each step, not once at the end as the person's re-map does, is what lets a cycle pass: the parked file has
    given up its old name before the file taking its episode needs that name. The first step that does not land, or
    whose rename Sonarr skips (a name another file still holds; Sonarr never overwrites), stops the run. Every step
    before it is whole; a file left on the parking episode is reported with the episodes it belongs on (finish it with
    `--place`). Each landed file's names go with it (`carryTitleCheckForward`): a step re-links the file under a new id
    with no import record and no scene name, so the run writes its Title Check row for the new id, judged against its
    new episodes (keeping the old row's origin and import time) and clears the old flag. A second copy moved aside stays
    flagged where it lands. The run then checks that the series holds as many episode files as before. One Repair Request (`remap`,
    claim `names`, the steps, the files held and why, the Plex check) records every call; a season re-map offers no
    Mislabel Block (it is not a shift).
23. **Watch state first** (owner ruling, 2026-10-13). Plex keeps watched marks and resume points on the episode, not the
    file (decision 10), so a move changes what an existing mark means. Before a season runs, staff read every Plex
    server's database for that season, read only, for every account (`metadata_item_settings` view count and offset,
    and `metadata_item_views`). A season where any real person has watch state is not moved; it is listed for the owner
    with the counts. The app's Plex token sees only the owner's own state, so this is a staff step, not a code check.
    **Superseded by decisions 26 to 34 (owner ruling on #928, 2026-10-13: "Carry marks, then move"):** `season-run`
    now reads every account itself (the Carry Snapshot) and carries their state across the move, so a season with
    watch state is moved, and the database read is no longer needed.
24. **Evidence before each season** (owner ruling, 2026-10-13). Staff spot-check at least one swapped pair per season
    against the files' own subtitle streams (short reads, no full decodes; a title card frame when a file carries no
    text subtitles) and the TVDB overviews. A season where the evidence contradicts the names is skipped and reported.
    Every `--place` comes from such a read. Subtitle files beside a video are no evidence: they were fetched for the
    episode the file sat on.
25. **The Second-Copy Fix** (coordinator ruling on issue #928, 2026-10-13: a second copy is a bug, fix it). A **second
    copy** is an episode file that holds another episode of the season, one that has its own file: its slot plays the
    wrong episode, and the slot's own episode is missing from the library. Staff remove it with the app's Fix run as a
    no-person request: `repair-guide.ts copy-plan --tvdb <id> --episode S06E10 [--copy-of <n>]` reads;
    `copy-run ... --digest <digest> --evidence "<what was compared>"` runs (`second-copy-fix.ts`). The plan refuses
    when the slot has no single file of its own, when the file's names (or staff's `--copy-of`, from evidence) name no
    other episode, when that episode has no file of its own (`only_copy`: deleting would lose it, so a re-map or a
    report instead), when another file of the season says it is this slot's episode (`content_elsewhere`: the content
    is already in the library, so a re-map, not a search, fills the slot), or while a download for the season is
    queued. The run opens a Fix Request with no requester (`createFixRequest` takes `requesterId: null` for the staff
    tool, as decision 17 did for Repair Requests: no budget, the trail names the tool), reason `wrong_content`, path
    `delete_search`. It deletes the copy, reads back that the slot is empty and the original still holds its own file
    (else it stops before searching), and sends one EpisodeSearch for the slot. The person's Replacement Preview is not
    a gate here: the copy's content stays on its own episode, so nothing is lost if no release is found and the slot
    shows as missing. Staff confirm first, by subtitles or durations, that both files hold the same episode.

**The Watch Carry** (P4 decisions 26 to 34; ADR-114; owner ruling on issue #928, 2026-10-13: "Carry marks, then move").

26. **What it is.** Plex keeps a person's plays, watch date and resume point on the episode item (by its guid), not on
    the file. A staff move changes what those marks point at, so every staff move carries them: `season-run`,
    `copy-run` and `ordering-run` always run inside a **Watch Carry** (`watch-carry.ts`): (1) a stored **Carry
    Snapshot** of every account's state, refused when it cannot be read; (2) the items the move takes files away from
    are cleared; (3) the move; (4) once Plex shows each moved file on its new item, each account's state is written onto
    the item that plays the file they watched; (5) every account is read again and checked. The person's own re-map
    (D-04) does not carry, and does not need to: it never moves a season anyone has watched without staff (decision 15).
27. **Content is the file.** On each Plex server a file is known by its byte size (a move and a rename keep it; the
    item's file name is kept for reading the record). An account's state for a file is its state on the item that
    played it, summed over every item that played it (plays), with the latest resume point. Plex shows a two-episode file
    as **one** item, at its first episode's number (read live: Mickey Mouse: Mixed-Up Adventures S01, `S01E13-14-15-16`
    is item E13 alone), and plays the whole file from it, so a mark on that item means the person watched the whole
    file, both segments. A second copy's plays count for its original's file (decision 32).
28. **The snapshot.** For every Plex server that carries the series (`media_plex_matches`), the owner's token reads the
    show's library section and every item of the scope with its files (`allLeaves` with `Media[].Part[]`), and every
    account that can see that section is read with its own token: the owner, and each friend whose plex.tv
    `shared_servers` share includes the section (their per-server `accessToken`, read at run time, held only inside
    that friend's client, never stored, logged or printed). The scope is the season and the parking season (a re-map),
    the season (a second copy), or the whole show (an ordering switch). Rows: `watch_carries` (the item map per server,
    the scope, the counts by account index) and `watch_carry_states` (one per account and item with state: plays,
    resume point, last watch, the files). Any account that cannot be read refuses the move, writing nothing. A new
    snapshot of a series is refused while an earlier carry is `cleared`, `waiting` or `mismatch` (it would read the
    cleared or not yet carried items as unwatched, and those marks would be lost): `carry-finish` or `carry-revert`
    first. HaynesTower on 2026-10-13: the owner and 40 friends can see the
    TV library; 11 have state on the held seasons. Plex Home managed users have no token here and are not read.
29. **Clear what would be orphaned, before the move.** HaynesTower empties the trash after every scan, so an item whose
    file leaves disappears, and its guid's state outlives it: the next file to land on that episode would come back
    "watched". So the items holding a file the move takes away (a re-map's moving files; a second copy) are cleared for
    every account with state on them (`unscrobble`) before the move. An ordering switch clears the items whose Plex
    title differs from Sonarr's for the same number (the items it re-matches). The snapshot keeps what was cleared. The
    carry is marked `cleared` before the first clear, so a run that dies part-way blocks a new snapshot. Any failure (a
    write, a read, the audit) puts back every item already cleared, from its state now (a clear that landed but timed
    out is not doubled), and refuses the move (`refused`); an item that cannot be put back leaves the carry `cleared`
    and the error asks for `carry-revert`.
30. **The carry.** After the move, for each account and each item of the write scope (an item that holds a touched file
    now, or that held one before and still exists), the target is the state of the file it holds: **carried**, the plays
    (one `scrobble` each, at most 5) and the resume point when the person had watched the file; **partial**, only the
    resume point (above 60 s, the least Plex keeps on an unwatched item) when they had played part of it; **stale**,
    nothing, when they never played that file (its old mark is cleared). An item playing two files counts as watched
    only when both were (otherwise `partial`). Calls: nothing when the item already matches (plays equal, resume within
    5 s); a lone `progress` when only the resume point differs; otherwise `unscrobble` (when anything is set), the
    scrobbles, then `progress`. Items whose file did not change are never written. An item the account played after the
    snapshot that the carry did not write is left alone (a real new view). **Two-segment re-pairings:** the file is the
    unit, so a mark is carried only when the person watched the whole file that the new item plays; a resume point inside
    it is carried as a resume point, never as a mark, and recorded `partial`. Before writing, the carry waits (paced, up
    to 15 minutes) until every server shows each moved file on the item of its Sonarr season and first episode; Sonarr
    asks both servers to scan the folder after each rename, so this is usually immediate. A wait that runs out leaves the
    carry `waiting` for `carry-finish`.
31. **The Plex ordering switch** (decision 10's ADR is ADR-114). `repair-guide.ts ordering-plan --tvdb <id> --ordering
    tvdbAiring` reads each server's current ordering and how its titles agree with Sonarr's (the items that differ will
    re-match), with a digest. `ordering-run ... --digest <d>` re-plans, takes a whole-show snapshot, clears the
    differing items, then per server sets `showOrdering` (`PUT .../prefs`), reads it back and refreshes the show
    (`PUT .../refresh`). It then waits (paced, up to 20 minutes) until each server's listing is unchanged across two
    reads with 90% of the re-matched files on items titled as Sonarr titles them, or unchanged across five reads (Plex's
    own TVDB data can differ from Sonarr's, as The Thundermans S4 does), and carries and verifies over the whole show.
    The switch's before and after per server are on the carry. `''` (`--ordering default`) puts the library default
    back, inside a carry too.
32. **The Second-Copy Fix carries too** (the #928 case: The Simpsons S38E02 holds S38E01's content, and one person
    watched it). `copy-run` snapshots the season with the copy's file deleted and the same as the original's, clears the
    copy's item for everyone with state on it before the delete, and after the delete credits each person's plays of the
    copy to the original's item. Nobody keeps a mark on the emptied episode, so its real episode comes back unwatched for
    everyone who never saw it.
33. **Verification and records.** After the writes each account with state, or written, is read again: every watched
    file shows watched on the item that plays it, every resume point sits on the item holding its file, and no item in
    the write scope whose file the account never played shows a mark. The counts per server and account index (watched
    files carried, resume points, clean items, new views left alone, failed writes, mismatches) are on the carry and
    printed by the tool, never a name. Status `verified` or `mismatch`; the season re-map's Repair Request and the copy's
    Fix Request record the carry's id and status. Every mark written is one append-only `watch_carry_marks` row (the
    state found, the state written, the calls, the result, the phase), in the transaction of the carry's counters.
    `carry-status (--carry <id> | --tvdb <id>)` prints carries; `carry-finish --carry <id>` runs decision 30 again from
    the stored snapshot (writing only what still differs); `carry-revert --carry <id>` puts every item the carry wrote
    back to its state before the carry first wrote it, newest first. The watch date of a carried mark is the carry's time
    and plays above 5 are carried as 5 (the snapshot keeps both). Pacing: 200 ms between accounts' reads and between
    writes; one season at a time.
34. **A two-episode file passes through the parking episode** (found planning Daniel Tiger's Neighborhood S05, whose
    two-story files are paired against TVDB in two swaps). A cycle with no single-episode file used to refuse
    (`no_parking`); now its lowest two-episode file parks on the one parking episode (Sonarr maps a file to whatever
    episodes the import names) and its move back puts it on both its episodes again. Decision 20 is otherwise unchanged.
35. **A placement may change the number of episodes** (found in the evidence for #928: Spidey and His Amazing Friends
    S01, where the file Sonarr has on episode k holds TVDB's two segments 2k-1 and 2k; S05, where a file on E05-E08
    holds E03-E04). `--place 17:33-34` puts a one-episode file on two episodes, `--place 5-8:3-4` a four-episode file on
    two, and `--place 29-30:25+32` names episodes that are not next to each other (at most 10). The plan still checks
    that the left side names exactly the episodes one file sits on, and that no two placements share an episode.
36. **Two cycles open at once each get a parking episode** (Daniel Tiger's Neighborhood S05 E18-E25: the E18-19 file is
    in two cycles at once, so the plan used to park one file and then find no free episode for the second cycle). When
    no step is ready and a file is already parked, the next cycle parks one of its own files on the next free parking
    episode (same order as decision 20). A stop reports every file still parked. A series with no free episode at all
    still refuses (`no_parking`): Bubble Guppies S05 and Mecha Builders S01, where every episode of the series has a file.
37. **The Second-Copy Fix takes a multi-episode copy** (Paw Patrol S06E48-49 holds the same file content as E46-47;
    Spidey S05's E09-12 file is a copy of E05-06's). The slot is every episode of the season the copy sits on: all are
    emptied, read back and searched. The copy must sit in one season only. A multi-episode copy's names are no evidence
    of everything it holds, so staff name every episode it holds (`--copy-of 46-47` or `46+47`), and each must keep a
    file of its own (else `only_copy`, or `not_a_copy` for an episode of the slot itself); the read-back checks every one
    of them, and the carry credits the copy's plays to each. A stop of a season re-map reports every file still parked
    (`parkedAll`). A copy byte-identical to its original (The
    Simpsons S38E02 and E01: 719,258,375 bytes each) is one content already; the carry tells the copy's item apart by
    its file name, clears it, and credits its plays to the original's item. The carry's wait checks files of one size
    together (each must sit on its own Sonarr episode).
38. **The Wrong-Content Replace** (coordinator ruling on #928, 2026-10-13: wrong-content files are bugs; find a correct
    release first, then replace). A file that holds the wrong content (Mickey Mouse: Mixed-Up Adventures S01's files
    are Season 3 stories; Pokémon S03E01-E34 are Pokémon Horizons episodes; Ben 10 (2016) S01E10 and E12 are Ben 10
    (2005) episodes) is replaced only when a correct release exists. `repair-guide.ts replace-plan --tvdb <id> --episode
    S03E01` only reads: the Release Pick's season search, judged as if the file were already gone
    (`previewReplacementList`: the slot's episodes count as missing, and a rejection about that file alone, an
    Existing-File Rejection or "Episode file on disk contains more episodes", goes with it). It keeps the releases whose
    names agree with the slot's episode (Title Evidence `agrees`; a name without a title is no evidence here, since
    Pokémon Horizons' own `S03E01` releases are what put the wrong files there) and that cover exactly the slot's
    episodes, a plain grab first. With none, the plan refuses `no_release` and the wrong file stays, flagged, waiting for
    a release (an empty slot helps nobody). `replace-run ... --key <k> --digest <d> --evidence "<what was read>"
    [--same-as S03E07,S03E08]` re-plans (one fresh search), snapshots the watch state (Watch Carry kind `wrong_content`,
    migration 0106), opens a Fix Request (requester null, `wrong_content`), deletes the file, reads the slot back empty,
    and grabs the chosen release onto the slot's episodes with Sonarr's override body (`sendReleaseGrab`: the *arr judged
    it while the file was there). A mark on the wrong content never lands on the replacement: `--same-as` names the
    episodes of the show whose own file holds that story, and the carry credits the plays there; without it the marks are
    dropped, each recorded on the carry (`droppedDetail`: account index, file size, state) beside the pre-clear audit
    row. Each import is then checked by subtitles or a title card.

    **Deletion recovery:** before the first delete, the carry records every planned file as awaiting read-back. A
    failed delete stops the run before any grab. Sonarr's file list and every named episode distinguish removed files
    from retained files; missing episodes or failed reads leave the outcome unresolved. The carry's single writer
    stores that evidence and its resulting scope together. Retained files get their pre-clear restored, with each
    write audited; only confirmed removals can credit a copy or drop a mark. If the outcome remains unresolved,
    the carry stays open and neither `carry-finish` nor `carry-revert` may apply the planned deletion scope.
    `carry-finish --carry <id>` first repeats that bounded Sonarr read-back for a Wrong-Content Replace, then restores
    retained content and finishes confirmed removals. Restoration verifies the current file's name and size, so a
    new correct file cannot receive the wrong content's marks. A failed grab leaves its affected episodes missing;
    staff use `release-list` or Fix for a new pick, because deleting a file does not start a Sonarr search.
    Copy mappings remain keyed by the source file id. Equal-size source files with different copy mappings refuse
    before writes; a partial deletion that cannot distinguish a removed source's mapping from a retained equal-size
    source keeps those sources unresolved, rather than crediting another file's marks.
    The run requires a Plex adapter and a stored Watch Carry; an absent adapter refuses before any write. Read-only
    planning remains available without Plex.
    The Fix records successful delete attempts and the per-file/episode read-back before loading or settling the
    carry. A post-delete audit or recovery error stops every grab and attempts a failed transition with that evidence.
    If the audit cannot be saved, the error says so and points staff to `carry-status` and `carry-finish`; the stored
    carry remains the recovery source. Partial-delete errors name confirmed missing episodes and direct staff to
    `release-list` or Fix for a new pick.
    The Fix creation and its carry link commit together; a failed link rolls the Fix back before any delete. The
    stored deletion plan records its version and `grabStarted: false`, then commits `true` before the first release
    POST. Staff recovery keeps a durable no-grab closure marker before changing the scope, validates the linked
    staff Fix and media, and closes a pending/actioned parent through `recordFixAction` once recovery succeeds. A
    repeated recovery is idempotent. Recorded or possible grabs, search-triggered parents and completed parents keep
    their lifecycle. A failed pre-clear restoration names `carry-finish` for Wrong-Content Replace, because its
    pending deletion scope blocks a generic revert.

    The live plans (2026-10-13) added four things. **Several files:** `--also 34` replaces more files with the slot
    when one release holds all their episodes (Mickey's S01E33 and E34 files each sit on one episode, and the right
    release `S01E33E34` holds both); `--same-as 33:S03E65,34:S03E67` names which file each copy belongs to.
    **Parts:** a slot may be filled by several releases that together land on each of its episodes once (`--key a,b`;
    Mickey's S01E13-E16 file is refilled by `S01E13E14` and `S01E15E16`); any other set is refused before anything is
    written. **Renumbered releases:** Sonarr files Mickey's `S01E01E02.Mickeys.Wild.Tire..Sittin.Kitty` on E01 to E04
    (scene numbering, doubled); in replace mode the Release Pick judges such a row by its own name, holding the episodes
    its name numbers, as an override, and a pick only when its titles name them (`classifyReleases` with `replacing`;
    the person's Release Pick still refuses it). **One search:** each plan and run reads the season list once and the
    list is cached (five minutes); `replace-plan --season <n> --slots 1,3,33+34` plans many slots from it and
    `replace-batch --batch '<json>'` runs them in one process, keeping the list after each grab, pausing between slots
    and stopping at the first refusal. Indexer API hits are capped, and a season search per slot would spend hundreds.

    **Owned import recovery (2026-10-13, #928 live evidence).** A release override can record the intended episodes in
    Sonarr's `grabbed` history while its tracked queue reparses the original release numbers. Pokémon's named Johto
    E01 was grabbed for E01 but the queue tracked E12; Mickey's E01/E02 queue tracked E01-E04. Native import remained
    blocked and the unselected library files stayed intact. The queue guard and the janitor's class/mode remain
    unchanged: the real enforced Import Check refuses these downloads. Opening another `import_download` repair also
    refuses while the request that owns the grab is open. Completing that parent to bypass this guard is forbidden.
    An internal, parent-owned Sonarr Import Check therefore plans/runs the existing explicit import write-back under
    the original Fix or `release_pick` Repair Request. Its targets come from the stored parent intent and an exact
    matching `grabbed` history download/title, never episode IDs supplied by the caller. The parent must be open and
    belong to the caller (or an authenticated admin); actor-null staff is an explicit internal call, not public input.
    For a Wrong-Content Replace the linked carry, durable grab-start intent and verified deletion are required.
    Planning preserves every Import Check refusal and requires whole-file coverage to equal the intended episodes,
    all intended episodes to be empty, and fresh candidate/source/unchosen file identities in the confirmation digest.
    Ownership never strips a quality rule. Sonarr 4.0.20.3012's transient `POST /api/v3/manualimport` reprocess endpoint
    (not PUT) reruns its real import decisions against selected episode IDs without importing a file
    ([controller](https://github.com/Sonarr/Sonarr/blob/v4.0.20.3012/src/Sonarr.Api.V3/ManualImport/ManualImportController.cs),
    [service](https://github.com/Sonarr/Sonarr/blob/v4.0.20.3012/src/NzbDrone.Core/MediaFiles/EpisodeImport/Manual/ManualImportService.cs)).
    The parent audits that evaluation before the call and preserves every fresh rejection it returns. This can remove
    a comparison against an unselected existing file while keeping a genuine quality/title/other hard rejection.
    Before ManualImport the original parent records the intent through its audit writer. Its result, command read-back,
    target file identities and unchanged unselected files join that same trail. A claimed/uncertain attempt is observed,
    never replayed; a finished import is adopted without a second command. Completion remains the normal import-ledger
    matcher. This staff recovery adds no public parent-ID argument, parallel repair, implicit re-map or automatic batch
    replay. Staff finish one owned download and verify its physical story/language before a fresh remaining-slot plan.
    The same continuation belongs in a person's Import Check: Force Search derives the parent and download from its
    authenticated server context, target and grab history before native queue-number filtering. It exposes the existing
    Import Check shape with the entire intended file coverage, never public parent/actor arguments or a sliced import.
    Its confirmed run uses the same parent claim and preserves other requests' guards. Public audit evidence records
    confirmation of the shown plan, without inventing physical probes; staff's CLI evidence records actual story/audio
    checks. The GET-only preview retains the current refusal and marks a required selected-target check; it never
    claims that an unevaluated file is already importable. The driver-approved UI uses canonical
    `MEDIA_ACTIONS.checkImportDownload`, label **Check and import**, as the primary non-destructive action inside the
    existing explanatory Modal. Its heading is **Check this download for {targetLabel}** and its explanation is
    **This download was matched to different episode numbers. Check it against the episodes you requested before importing.**
    The raw rejection stays visible. Confirmation checks the whole intended set, then imports only when Sonarr's fresh
    selected-target decision approves. The action-anatomy mirror/parity checks cover the new registry action. An existing
    library-command claim is observed without another import command; transient evaluation is audited separately before
    the actual import claim, so a rejected evaluation never pretends a command is in flight.
    An exact owned grab that is still downloading returns `waiting` (the existing `on_its_way` UI), including when its
    native queue numbers differ from the intended episodes. It neither opens another request nor sends a search/import.
    Discovery distinguishes an executable owned import from read-only request status. An ordinary Fix/repair or another
    person's open parent still owns its matching episode/season: a positively associated downloading queue shows
    `on_its_way`; a blocked or unanchored request shows the existing staff state. A missing grab-history anchor never
    permits a new search or import. Only a fully validated owned parent and exact history can expose an import handle;
    read-only status does not grant ownership or bypass another open request.
    **Amended 2026-12-29 (OP1559).** This status reads the queue by D-07's table: a finished download about to be added is
    on its way, and a paused or stalled one is `stopped`. An open request with nothing in the queue still permits no
    search, but it is not called a stuck download: the step says **A repair is still open** and that no download for it
    is in the queue, with "Ask staff". An owned download that has left the queue reads the same way, and one that failed
    goes to staff with its name; both used to end in an error. When that owned download is gone or failed, or its import
    is refused for any reason but being stuck, the answer is what the queue holds for the episode as a whole: another
    copy that is moving is `on_its_way` and one that has stopped is `stopped`, each with that copy's name; anything else
    is staff. This is a reading only: it carries no import handle, offers no import and starts no search. Once the
    episode has a file, the state is `has_file`: **{targetLabel} has its file now**, with nothing to press but Done, also
    while Sonarr's queue still lists the finished download. An owned download that is finished, has nothing wrong with
    it and is queued on exactly the
    episodes it was grabbed for is left to Sonarr; on any other episode the owned import is offered as before.
    The public plan marks this read-only case `activeRequest: true`, retaining any native queue evidence. Waiting uses
    **A repair is already running** and **This episode already has a repair in progress. You can check it again in
    a little while.** Staff uses **This repair needs staff** and **A repair is already open for {targetLabel}.
    Staff can check its progress and the download.** These states expose no import/search action or executable parent ID.
    Sonarr's manual-import service marks a tracked download Imported only when the imported episode count reaches its
    parsed remote episode count. The queue service emits one row for each of those remote episodes. Mickey's parsed four
    episodes therefore cannot settle from the intended two-episode import alone. After exact owned download/time/import
    history file-ID/byte coverage and unchanged unselected files are verified, continuation forgets only still-present,
    completed, exact-title/series queue rows of that owned misnumbered download through the existing queue writer:
    `removeFromClient: false`, `blocklist: false`, `skipRedownload: true`; no client deletion or search. Original-parent
    intent/result/absence read-back audit that step; absent rows are adopted on retry and library import is never replayed.
    A verified completed parent's audit trail may append this bounded follow-through without changing its lifecycle.
    Import history's title is its scene name or physical basename (Sonarr `HistoryService`), so it is retained as evidence;
    immutable parent/download/time/episode/file IDs and bytes prove the import, rather than literal grab-title equality.
    A multipart Wrong-Content Replace keeps its Fix open until every intended deletion-slot episode in its linked
    verified versioned carry has a later actual import ledger event. The first part alone cannot close the parent and
    strand its remaining owned download. Missing, ambiguous or malformed slot metadata keeps that Fix open; ordinary
    episode/season Fix matching is unchanged. The normal matcher records all matched episode/event IDs in completion.

39. **Continue a failed staff replacement on its original repair (live finding, 2026-10-14).** Mickey's S1 E7/E8
    replacement was rejected by SABnzbd as Duplicate NZB after the original file had been removed and its Watch Carry
    verified. Automatic failed-download retry then grabbed another copy of the same wrong stories. Ordinary P5
    discovery omitted the correctly named multipart alternatives that P4's replacing mode can judge. A staff recovery
    must keep the original Fix and verified version-1 Carry, with no repeated deletion, new Carry or parallel request.
    Plan and run derive the complete intended slot from those stored records. They require a null-requester
    Wrong-Content Replace, its latest successful recorded grab followed by genuine failure history for that same
    download, no owned import claim or actual import, empty intended episodes and unchanged protected files. A raw
    numbering mismatch never changes the intended scope. The fresh digest binds those identities and the selected
    whole-slot release. Reuse P4's exact named-title classification and its narrowly defined renumbering override;
    every other hard refusal, source/group guard, quality rule and budget remains in force.

    A conflicting replacement download may be abandoned only when its exact live queue/source identity belongs to
    this media and slot and its titles/content are positively proved wrong. Record that single-download intent and
    result on the original Fix through the domain writer: blocklist it, skip redownload, leave the download-client
    files, and send no search. Re-read the queue, empty slot and protected files before the next grab. Record the new
    grab intent before calling the existing release writer, then its actual receipt. A claimed or uncertain removal
    or grab is observed or refused; it is never replayed. No caller-supplied episode IDs or public staff override
    grants authority. The normal parent-owned Import Check and whole-slot ledger completion handle the new download.
    Failure keeps truthful waiting evidence on that parent; it does not manufacture completion or resolve a report.

    The failed-download janitor must defer automatic re-search for a failed grab bound to an active, verified
    Wrong-Content Replace. Match the stored download and Carry scope rather than reparsed queue episode numbers.
    Record the hold without changing class enforcement settings or spending the loop guard's search budget.
    Unrelated downloads retain their normal policy. This avoids an automatic search racing the explicit recovery.
    Staff attribution stays null and explicit; a database role lookup never substitutes for authenticated user action.

    **Implementation:** `planWrongContentRetry` and `runWrongContentRetry` expose only the private staff
    `replace-retry-plan` / `replace-retry-run` CLI. A plan takes `--parent fix:<id>`, optional
    `--discard-download <id>`, and the selected `--key`; run also requires its fresh `--digest`, `--evidence`,
    and `--conflict-evidence` when discarding. The failure proof reads one history page of at most 200 rows;
    missing anchors refuse. Short database claims contain no HTTP calls. Each old or new recorded whole-slot
    grab retains its own bounded receipt binding for the janitor. A retry also records its actual HTTP call start
    and returned end separately from the canonical receipt audit, with the unique native download GUID when
    available. An uncertain retry is owned only inside that factual call window and actual GUID binding; intent
    alone never creates an indefinite title match. Retry GRAB time must fall from the floored second of actual
    call start through the exact returned end, with no future grace period. Both the janitor and owned-import helper consume this proof,
    keeping earlier and later same-title foreign grabs outside the continuation. If no post-call fact can save,
    staff must observe the unresolved command; no import handle or title-only ownership is manufactured.
    Hold rows keep the janitor's existing once-per-failure policy. The owned-import
    runner still requires actual new GRAB episode coverage to equal the stored intended slot; it refuses a newly
    reparsed grab rather than importing into protected episodes. Accepted commands whose response or audit is
    lost retain their durable intent and require observation, never a second release POST.

    **An intent is not a download receipt.** Save the actual release call's start and returned end separately
    from its accepted or uncertain canonical receipt. Bind at most one actual native download GUID, with full
    intended episode coverage and GRAB times inside that recorded call window. The janitor and owned-import
    continuation use the same binding. Neither the original Fix creation time nor an unbounded pending intent
    admits an earlier or later same-title foreign grab. A receipt-only audit failure may retain independently saved
    call facts. If a full database outage loses those facts, ownership remains unresolved: no import handle, claimed
    owned GUID or repeated release POST. The janitor must report that missing proof and fail closed for potentially
    affected retries, without calling an unrelated GUID owned or sealing a successful removal. Queue absence is a
    separate observation of an exact recorded discard attempt, not proof that its external command succeeded.
    Missing call proof holds only failure rows matching the validated parent's series and full-slot release intent,
    with available native GRAB identity and recorded time bounds checked. Record those rows as observations with
    an explicit unresolved-proof reason; this is not positive download ownership or permission to import or replay.
    Other series, release titles and downloads outside a known call window continue through their ordinary policy
    in the same run. One unresolved repair must not abort the entire Sonarr failed-download pass.
    If the native GRAB lookback omits an older download, check available ledger GRAB identity and time before
    treating its failure as potentially matching. Known evidence outside the intent/call window excludes that hold.
    Read old production intents from their recorded `release` or `title` field, including the single-release legacy
    Carry, so a newer receipt does not erase the original download's ownership.
    A fast native import may complete that same Fix before its HTTP response evidence is saved. Factual post-call
    audits may append to the completed parent under the existing claimed attempt; they preserve its lifecycle and
    cannot authorize another command. New claims still require the original open, verified repair. Test this race
    through actual native-history ingestion and normal whole-slot completion rather than forcing a database status.
    **Retry attempts follow actual failed downloads.** A durable claim is scoped to the positively identified
    failed GRAB attempt and download GUID, rather than to the first retry ever made on this parent. A later
    genuinely failed owned download may receive a fresh reviewed attempt on the same Fix and Carry. Its saved
    actual call/GUID window, unique whole-slot native GRAB and later genuine same-GUID failure must prove the
    exact attempt; all protected identities remain unchanged and no import, library claim or queue remains for
    that failed download. A truthful accepted-but-503 call can qualify through this native proof without inventing
    a canonical HTTP200 receipt. Missing or ambiguous call facts keep the existing attempt observe-only.
    Preserve every earlier claim and outcome; never replay their removal or grab. Read-back and source/conflict
    fingerprints belong to the selected attempt, and a newer attempt cannot silently reset the protected-file
    boundary. Repeated release titles require the actual GUID and call window to identify the owned continuation.
    Durable pre-command grab-intent order determines attempt succession. A delayed factual receipt from an older
    call must never outrank a newer verified actual GRAB; join call facts to that intent's attempt identity and
    exact scope, independent of their later append order. A newer unproved command remains observe-only.
    The janitor keeps its existing enforcement modes and search budgets throughout.

40. **Recover one selected part of a Wrong-Content Replace (implementation authorized, 2026-10-14).** Decision 38 already accepts
    several disjoint releases for one original file. Mickey's final S1 E13 to E16 file holds E7/E8 stories; two
    selected releases refill E13/E14 and E15/E16. Today decision 39 requires one failed grab to cover the entire
    original slot, and an initial release-call exception makes its parent terminal `failed`. A successful first
    part or an accepted call whose response is lost can then be stranded. The proposal extends the same staff
    repair, with one original deletion and one verified Carry; it never creates a second Fix or Carry.

    **Immutable selection.** Before the original deletion, store a versioned selection on the Carry beside the
    existing version-1 `wrongContentDeletion`: each part's stable identity, selected key, release GUID/indexer,
    exact release title and sorted episode IDs. Its canonical disjoint union must equal every original deletion-slot
    episode exactly once. Store the selection digest and the full series boundary outside that original slot. A malformed,
    overlapping, missing or ambiguous selection refuses before writes. Caller episode IDs never define a part.
    Preserve decision 38's snapshot, pre-clear, same-content mapping, deletion read-back and Carry verification.

    **Truthful open lifecycle.** Once deletion is confirmed, a release-call error appends its part/attempt evidence
    through the domain writer and stops further dispatch; it does not transition this incomplete repair to
    terminal `failed`. Keep `actioned` until an actual accepted receipt or positively bound native GRAB supports
    `recordFixAction(..., search_triggered)`. Save each part's factual receipt immediately, before the next part.
    If a prior part already established `search_triggered`, append the later error without regressing that state.
    No plain SQL status repair, reopened terminal parent or new lifecycle enum is proposed. Pre-delete failures
    retain their existing recovery rules. Completed parents accept factual follow-through only, never new claims.

    **Three distinct cases.** A genuinely failed selected download may receive one reviewed retry for its stored
    part. Its finite actual call window, unique native GUID, full-part GRAB coverage and later genuine same-GUID
    failure must be proved; no import or import claim may exist for that failed GUID. A release POST exception
    alone is not a failed download. Lost response/audit, missing native identity and uncertain cleanup remain
    observe-only; absence from a bounded history page never authorizes another POST. An original selected part
    with no durable dispatch claim may be resumed once from the immutable original selection after a fresh plan.
    A claimed part is never reclassified as unattempted. This resume requires a complete selection produced by
    the new writer contract that claims before every dispatch; missing intent in an older writer's audit is not
    proof of no dispatch. Unresolved transport on this parent blocks new dispatch
    until actual proof reconciles it, even if the next part is disjoint.

    **Private API.** Extend `replace-retry-plan/run` with an exact `--failed-download` selector for a multipart
    parent; derive its part from saved attempts and native history, not from input episode IDs or raw queue numbers.
    The existing one-part decision 39 interface and guards remain compatible. For an original never-claimed part,
    provide private `replace-part-plan/run --parent fix:<id> --part <stored-part-id>`; only its exact original
    selected offer may be dispatched, after fresh classification. Both runs require a fresh digest and staff
    evidence. The caller is explicitly staff and the original requester remains null. Public routes gain no
    parent, part, actor or override argument; reuse existing safe local refusal reasons.
    Persist this in existing Carry `detail` and Fix `actionsTaken` JSONB, using existing parent row locks and
    audit writers. No new table, column, status enum, DDL or migration is needed.

    **Other parts and protected files.** The retry target must still be empty. Every other selected part is either
    empty and positively unclaimed under the complete new writer contract or genuinely pending under its recorded
    attempts, or imported from its exact positively bound selected
    GUID with immutable parent-audited native import IDs, whole-part episode/file IDs, names and source bytes.
    A native auto-import may be adopted only after the same evidence is recorded, without replaying ManualImport.
    If both parts natively import before either factual adoption audit exists, read-only adoption may protect the
    other part from its fresh positive same-parent GUID, complete native episode/file coverage, name and bytes.
    An existing other-part audit must still match that exact boundary; adoption cannot excuse stale evidence or
    an unsettled owned-import claim. Retry, GRAB and import writes continue to require the completed-part audit.
    Staff ratifies actual English and all intended stories; a filename or HTTP receipt alone is not that proof.
    An unsettled import claim, foreign file or changed original/destination identity refuses. All episodes outside
    the retry target, including imported other parts and the completed prefix, are protected in the fresh digest
    and actual pre-command/read-back boundary. A pending part may advance the original boundary only through
    proved same-parent selected import evidence; never silently replace a protected fingerprint with current data.

    **Claims and transport.** Use the original Fix row lock and append-only actions for one positive pre-write
    claim per part/failed-GUID/attempt. Revalidate the canonical selection, part state, all protected identities,
    fresh allowed offer and parent fingerprint before claiming. Claims contain database work only. One claimed
    external command executes once, outside the transaction, with bounded transport and actual start/returned-end
    timestamps saved separately from its canonical receipt. Resolve and validate read-only target lookup before
    the positive dispatch claim, then revalidate the locked database fingerprint; a lookup failure cannot strand
    an unissued original part behind a transport claim. Every original and retry part saves its actual call
    completion before another call; never substitute the next part's end time or reconstruct a transport timestamp.
    Bind at most one native GUID whose complete part GRAB
    coverage is inside that factual window, from the floored start second through the exact returned end, with no
    future grace period. Missing actual call facts do not gain authority from the parent creation time or an open
    intent. Serialize new mutating commands on the same parent while a command remains unsettled, including owned
    imports. Join late factual receipts to their part and attempt; durable pre-command intent order determines the
    latest attempt for that part. Late A evidence never outranks B, and unproved B stays observe-only.

    **Failed queue cleanup.** A multipart retry may remove only its exact positively owned, genuinely failed
    native download, after checking the current queue identity and saved full-part GRAB binding. Audit intent,
    result and absence read-back on the same parent, using `removeFromClient: false`, `blocklist: false`,
    `skipRedownload: true` and no search. An uncertain removal is observed, never repeated. Re-read the empty retry
    targets and every protected file before the grab. No library delete occurs. This does not broaden decision
    39's existing whole-slot wrong-source discard or grant ownership of a foreign reparsed queue row.
    P0 classifies an unextracted archive as report-only, not a bad release. A genuinely failed selected download
    does not by itself prove physical wrong content or authorize blocklisting, so selected-part cleanup preserves
    the release. Decision 39's physically proved wrong-source discard retains its existing blocklist behavior.

    **Ownership and completion.** Owned import and failed-download janitor ownership consume the same canonical
    part/attempt/GUID binding, including all original and later owned attempts. Import targets equal that entire
    part, never the whole original slot or a sliced file. The queue janitor also holds an active verified selected
    download before queue enforcement when its saved actual GUID, native series and exact title all agree.
    While a dispatched attempt lacks its actual call/GUID proof, queue enforcement conservatively holds only
    records matching that active verified parent's native series and exact dispatched title. This uncertainty
    hold does not assign ownership to the queue GUID or authorize cleanup, import or another release POST;
    never-dispatched selections and other series/titles retain normal policy. These holds prevent the ordinary
    bad-release removal from bypassing selected-part neutral cleanup. The failed-history
    janitor defers only those active verified owned failures; unresolved proof holds remain narrowly scoped, and unrelated failures keep their current policy,
    enforcement modes and search budget. The original full-slot completion obligation stays in the verified Carry.
    Keep the normal generic episode/time ledger matcher; do not impose GUID matching on ordinary Fixes. Runtime
    finish still requires every original-slot episode's actual selected GUID/native import/file/bytes, physical
    English and story proof, normal ledger event and strict per-account Plex/Carry verification. One part, a grab
    or a prepared command cannot satisfy it. No synthetic history or forced completed state is introduced.

    **Review and validation hold.** Driving-agent design review authorized implementation at 09:36Z; no owner
    acceptance or new ADR ruling is implied. Test a single original four-episode file filled by two pair releases,
    one-pair failure with the other empty or genuinely imported, accepted-but-503 calls, lost audits, concurrent
    claims, unknown transport, never-claimed continuation, stale or foreign files/GUIDs, overlapping selections,
    raw numbering mismatches, native auto-import adoption, delayed A receipts after B, normal all-four completion
    and mixed janitor ownership. Preserve every decision 39 regression. Run only affected tests under nice 19 with
    one worker; no CPU burners, wide parallel suites or looped load reproduction on the shared production node.
    Root copy review, required PR checks, signed release and verified deployment precede any live multipart recovery.

### D-06 Release Pick

The remedy for "nothing acceptable was found": an interactive release list for one missing episode or movie.

- **Read.** `GET /api/v3/release?episodeId=` (Sonarr) or `?movieId=` (Radarr): a live indexer search. Opening the list
  records one `release_list_requested` event against the budget (D-02). The list stays in the dialog while it is open.
- **Each row:** release title, size, quality, languages, custom-format score, age, indexer and protocol; the *arr's
  rejection reasons in plain words (a versioned mapping, unknown reasons shown verbatim); the Title Evidence badge
  against the target; and one state:

  | State | When |
  |---|---|
  | Grab | the *arr approved it |
  | Override | rejected, every reason is on the overridable list, the target is a missing episode or movie, and the person can use Fix and has budget left (Q-01 ruling) |
  | Not allowed | any reason is on the hard-refusal list (the reason is shown) |

- **Overridable reasons:** quality not wanted by the profile, custom-format score below the minimum, language not
  wanted, and an episode number that differs from the target **only when** Title Evidence agrees with the target.
- **Hard-refusal reasons:** blocklisted; matches a "must not contain" term (Release Block, Mislabel Block or any other
  profile); CAM, TELESYNC, TS, WORKPRINT, sample or unknown quality; larger than the profile's size limit for its
  quality (or 15 GB for an episode and 100 GB for a movie when the profile sets none); already in the queue for the
  target; Title Evidence disagrees with the target.
- **Grab.** Approved: `POST /release {guid, indexerId}`. Override: the same call with the override fields carrying the
  target series, episode ids, quality and languages, pinned to the UI's request (D-03). The ADR-028 chip follows it.
  When the import blocks (a mis-numbered name), the Import Check (D-07) runs with the person's chosen episode as the
  expected mapping. That is Case A's "override grab, then manual import onto the right episode".
- **Who** may override (Q-01 ruling, owner, 2026-10-12): anyone who can use Fix, for a missing episode or movie only,
  within their hourly Fix budget, and only when every rejection reason is on the overridable list. The hard-refusal
  list applies to everyone, admins included. A Not allowed row offers "Ask staff", which opens a Helpdesk ticket
  prefilled with the target (ADR-061 locator) and the release title.

**P5 decisions (2026-10-13, PLAN-077 P5).** What the build settled, with the live reads behind it (Regular Show: The Lost
Tapes S01E11 and S01E13, Sonarr 4.0.20.3012, read 2026-10-13):

1. **The kill switch.** One more remedy in `repair_guide_remedies`, `release_pick`, ships off. It is not a Fix remedy
   (it never opens the Fix guide on its own): Force Search's guide offers "See every release" beside its search and when
   the ADR-028 window ends `nothing_found`, and the re-map result offers it for each emptied episode (D-04 rule 9). The
   server applies the switch to every caller.
2. **The read is Sonarr's season list, narrowed to the episode.** The rows kept are those numbered for the target (a
   pack is shown, Not allowed; a multi-episode file that holds it follows decision 17) and a one-episode row numbered for another episode of
   the season whose own title names the target (Title Evidence `agrees` against the target). Why not `?episodeId=`: Case
   A's hand pick, OldT's `S01E10.Spice.It.Up` that held E11, is numbered for E10, and an episode search never returns it
   (the live E11 search listed only rows numbered S01E11). One season search also serves every missing episode of the
   season (P1's cache key `sonarr:season:<series>:<season>`). What a season search adds that does not apply to one episode
   grabbed on its own ("season pack required", "Full season release rejected") is dropped, and so are a renumbered row's
   rejections about its own episode ("Episode wasn't requested", an Existing-File Rejection on that episode's file). Rows
   the *arr could not match to the title are dropped. Radarr reads the movie's list.
3. **Q-07, override half: resolved** from the source at the running tags. The plain grab is `{guid, indexerId}`
   (InteractiveSearchRow, a row with `downloadAllowed`); the override (OverrideMatchModalContent) is Sonarr's `{guid,
   indexerId, seriesId, episodeIds, quality, languages, downloadClientId, shouldOverride: true}` and Radarr's `{indexerId,
   guid, movieId, quality, languages, downloadClientId, shouldOverride: true}`, `downloadClientId` null, `quality` and
   `languages` the row's own objects echoed unchanged (pinned in `release-grab-clients.test.ts`). The app sends the plain
   body only for a row the *arr approved and mapped and that is numbered for the target; every other grab is the
   override, pinned to the target, so the queue record and the grab history name the person's chosen episode. The *arr
   finds the row in its own release cache (30 minutes after the search): a grab never searches again, and answers 404 when
   the row is gone, 409 when the site will not hand the file over.
4. **The reasons in plain words** (`RELEASE_REASONS_VERSION` 1): every rejection text of both *arrs' decision engines is
   mapped to plain words and a class, Overridable Reason (T-320), Hard Refusal (T-321) or neither; unknown words are shown
   verbatim and allow nothing. The *arr's own words sit under the plain ones ("What Sonarr says"). A row on neither list is
   Not allowed (Q-01: Override needs every reason overridable). Hard refusals the app adds to the *arr's: early copies
   (CAM, TELESYNC, and TELECINE, DVDSCR and REGIONAL as the same theatre-or-screener family), Unknown quality, the size caps,
   Title Evidence `disagrees` against the target and a series-year conflict (P2 decision 7). Hard refusals win over an
   approval.
5. **The size caps apply to every row.** The profile's own limit arrives as the *arr's rejection (hard). Whether a profile
   sets a limit for a quality is not on the release list, so the 15 GB (episode) and 100 GB (movie) caps apply to every
   row: a larger pick for one missing item is a staff call.
6. **The open check, per episode.** An episode remedy (`import_download`, `release_pick`) meets a season-wide repair on
   its season (a re-map) and any open repair holding its episode, but not one on another episode of the season, which
   touches a different file: Case A's two missing episodes are picked one after the other. A re-map still meets every open
   repair on its season. An import onto an episode is never held up by that episode's open pick: it is how the pick lands.
   This narrows P2's season grain for imports (D-02).
7. **The Release List (T-319).** The list a person saw is stored with its grab data, the guid and indexer id kept on the
   server; the grab names a row by an opaque key. A grab after 25 minutes is refused (`list_stale`), under the *arr's
   30-minute cache. The rows of one release found on several sites (the same title, protocol, state and reasons) are one row
   carrying every source's key: a site that refuses lets the person try the next. Lists are pruned after a week.
8. **Budget.** Opening a list writes the Release List and its `release_list_requested` event in one transaction under the
   requester's lock, after the budget check, and is refused before searching when the hourly budget is used up;
   `countRecentFixBudget` counts the event. Reopening the same target's list within 5 minutes returns the same list free. A
   target with a file or a download in the queue gets no list and costs nothing. The grab is a Repair Request (`release_pick`):
   another unit. P1's member throttle (12 live searches an hour per web pod) also covers the list's search.
9. **Missing items only (Q-01).** A target with a file answers `has_file`; a download on its way `on_its_way`, with its
   progress; a stopped one (paused or stalled, 2026-12-29, OP1559) `queue_stopped`, with "Ask staff", because Force
   Search does not add it; a stuck or failed one `queue_stuck`, for Force Search's Import Check. The states are D-07's
   (`queue-state.ts`). The grab reads the target and its queue
   again just before sending and refuses, sending nothing, when either changed.
10. **The follow-through is P2's.** The grab goes to the chosen episode; when the *arr cannot file the download (a
    renumbered name: "were not found in the grabbed release"), the Import Check imports it there, from the person's Force
    Search on that episode (the queue record names it) or the janitor's enforced `importable` cell. The result step offers
    Force Search when the live phase stalls. Nothing new acts on its own.
11. **Completion and failure are read.** `completeRepairRequests` completes an actioned pick once its target records an
    `imported` event; `settleReleasePicks` (after every sync run, and before every list and grab) closes a pick whose target
    recorded `download_failed` and no import as `failed`, with its `repair_failed` event, which frees the episode for another
    pick. Before a list or a grab for a target with an open pick and nothing in its queue, the *arr's own history settles
    it at once (the pick's grab, by its release title, and a `downloadFailed` or `downloadIgnored` record for the same
    download), so "Pick another release" never waits for the sync; a pick still open after that holds the target (no list,
    no cost). A list a grab went out from is spent: it is neither reused nor grabbed from again (what it offered may since
    have failed and been blocklisted); a grab the site refused leaves it usable for another site. Only a 4xx answer means
    nothing went out (404: the *arr's cache dropped the row; 409: the site refused; any other: the *arr refused the
    request). A timeout, a dropped connection or a 5xx may come after the *arr handed the release on, so the grab answers
    `unsure`: the pick stays open and the list spent (nothing is grabbed twice), the live chip shows what happened, and the
    history settles it, closing it as failed when no grab is recorded 10 minutes on (`UNSURE_GRAB_SETTLE_MS`). A grab also forgets the
    cached list, so the next list searches again and shows the failed release blocklisted. `fix.repairProgress` is the
    grab's live phase (ADR-028), the row authoritative for its terminals.
12. **The recommended pick:** the first Grab in the *arr's order; else the Override whose title names the target and whose
    number matches it, then one renumbered whose title names it, then the *arr's order. Case A, read on the live lists with
    the episodes missing: E11's pick is OldT's E10-numbered release (the hand fix); E13's the AndreMor 720p release. Every
    other row of both is refused (the hand profile's terms, a blocklisted posting, an H.265 release whose title is E12's or
    E14's).
13. **The in-cluster tool.** `tsx /sync/src/scripts/repair-guide.ts release-list (--tmdb <id> | --tvdb <id> --episode
    S01E05) [--json]` prints the list read-only, each row with its key: it searches the indexers, and records and grabs
    nothing.
14. **Staff's Release Pick** (the P4 decision 17 pattern): `repair-guide.ts release-grab (--tmdb <id> | --tvdb <id>
    --episode S01E05) --key <row key>` opens a fresh list as staff (requester null: no budget, no throttle) and grabs the
    row with that key exactly as the guide does: the same states and refusals (a Not allowed row is never grabbed, by
    anyone), one Repair Request with no requester, the plain or the override body. It is how staff work a Seerr issue
    through the self-service tools (D-12) from the cluster, where a person's sign-in cannot be driven.
15. **Another movie's release, and disc images (found in the live check of v0.118.0).** Zom 100: Bucket List of the
    Dead (2023)'s live list carried "The Convert" and "The List" (both 2023) as approved: an indexer tagged them with
    the movie's id, and Radarr trusts the id. The first approved row, and so the recommended pick, was "The Convert" in
    2160p. A movie's Title Evidence has no `disagrees`; `ambiguous` (the name carries none of the movie's titles, or
    names another year) is its mismatch, as for the Import Check (P2 decision 8). So an `ambiguous` movie row is a Hard
    Refusal ("Its name is for a different movie"), approved or not; `silent` (an obfuscated name) is not. A whole disc
    image (BR-DISK, Raw-HD) is not a file Plex can play: it is never a pick (neither list, Not allowed). The plain words
    are `RELEASE_REASONS_VERSION` 2, so a stored list of version 1 is never shown again nor grabbed from.
16. **The recommended override weighs the library's custom formats (found in the live check of v0.118.1).** SpongeBob
    SquarePants S17E18, missing, had only rejected releases. The *arr's order led with an x265 WEBRip the profile scores
    -9925, a format the owner refuses; an HDTV 1080p h264 release was only a quality the profile does not list. Among
    Overrides of the same title evidence, the one with the higher custom-format score is now recommended first, then the
    *arr's order. The list itself keeps the *arr's order.
17. **A release that holds several episodes, every one of them missing, is a pick for all of them (issue #936, ruled by
    the coordinator on its proposal, 2026-10-13).** Two-segment kids shows (TVDB numbers each 12-minute segment) often
    come as files that hold two episodes. Until now such a row was Not allowed ("Holds more than this one episode"), so
    the episodes could not be fixed from the app. The motivating case, Spidey and His Amazing Friends S05E19 and S05E20,
    turned out not to be one (the renumbered rule below).
    - **Which rows.** A row numbered for the target that holds more than one episode of the season (the *arr's mapped
      numbers), and is not a season pack, is judged on the episodes it holds. When every one of them is on the season's
      episode list and has no file, the row is a pick like any other: Grab, Override or Not allowed by its reasons. Title
      Evidence judges its name against all of them, so a name that says it is another episode is still a Hard Refusal.
    - **Not allowed when the *arr filed it on other episodes than its name numbers** (code `renumbered`, neither list:
      "It would be filed on other episodes than its name says"; `ArrRelease.renumbered`: the mapped season or episode
      numbers differ from the parsed ones). Found in the live check of v0.120.0, the first build of this decision. The
      only Spidey S5 releases were untitled `S05E09E10` files (RBB, JFF). Sonarr's scene mapping (one scene episode per
      broadcast of two segments) files them on TVDB E17 to E20, all four missing, so the row was a pick for all four.
      Staff picked RBB's: one 24-minute file, whose own subtitles open with "Aunt May's Flying House" and "Spiders
      Versus Flies", TVDB E09 and E10. The group numbered segments the TVDB way, and Sonarr read the numbers as scene
      numbers. The file was deleted by hand at 15:56Z, read back, and E17 to E20 are missing again. When the *arr
      renumbers a multi-episode release, which episodes the file holds cannot be told from the list, so it is never a
      pick; staff place such files by evidence (issue #928's two-segment files).
    - **Not allowed when it would replace a file.** When another episode it holds has a file, the row stays Not allowed,
      with the reason in plain words ("Also holds S01E14, which already has a file"; code `holds_episode_with_file`,
      neither list). Replacing a file is what Fix is for. An episode whose file state is unknown counts as having one. A
      season pack, and a row that holds an episode missing from the season's list, keep `pack`.
    - **The grab.** The offer carries every episode id. The override body lists all of them in `episodeIds`; an approved
      row keeps the plain body, which Sonarr maps onto all of them itself. Just before sending, every episode is read
      again: one that has a file now, or has a download in the queue, refuses the grab with nothing sent, and the answer
      names that episode.
    - **One Repair Request for all of them.** `targetChildIds` holds every episode, under decision 6's open check per
      episode: an open repair on any of them refuses the pick, and the pick holds each of them (its list answers
      `on_its_way`). The request's label names each episode ("S05E19 · ... and S05E20 · ..."), and its preview keeps them
      as `episodes`.
    - **The confirm names each episode** ("Download this release for both of the missing episodes it holds:", then one
      line per episode), and a row someone can pick says "Holds S05E19 and S05E20, both missing" where a one-episode row
      shows its Title Evidence (a Not allowed row does not, so the line never sits beside a Hard Refusal). An override
      is "an exception for these episodes".
    - **Completion waits for every import.** `completeRepairRequests` already completes only when every target episode
      has an `imported` event. The live chip (`fix.repairProgress`) follows the queue records of any of them, and reads
      `completed` only once all of them imported. A `download_failed` on any of them closes the pick as failed.
    - **The recommended pick.** Among Overrides, a release that holds several episodes ranks after every one that is the
      target alone (evidence rank 3), then the custom-format score, then the *arr's order. The first Grab still leads.
    - The plain words are `RELEASE_REASONS_VERSION` 4 (3 shipped in v0.120.0 without the renumbered rule). Pinned by `release-pick.test.ts` (the pure rows on the Lost Tapes
      S01E13E14 file, then the grab, the refusals, the open check, the live chip and completion over the embedded harness)
      and `release-pick-guide.test.ts` (the words).

### D-07 Queue-aware Force Search and the Import Check (issue #597 Part 1)

Force Search reads the queue for its target before it searches:

| Queue state for the target | What Force Search does | What it says |
|---|---|---|
| nothing | searches, as today; when the ADR-028 window ends `nothing_found`, offers "See every release" (D-06) | "Searching" |
| downloading, queued or held by a delay profile; finished and about to be added (`importPending`, status `ok`) | nothing | "Already on its way" with the progress |
| paused, or stalled or in error in the client (status `paused` or `warning`) | nothing | "A copy was found, but its download has stopped", with "Ask staff" |
| finished, import blocked, or pending with a warning | the **Import Check** below | per outcome |
| download failed | removes it with blocklist (`skipRedownload: true`) and searches once | "Removed a failed download and searched again" |

**Amended 2026-12-29 (OP1559).** "See every release" is not offered on an episode that has a file, where the list could
only answer that it has one; a movie is unchanged. When a press finds a download on its way, the answer carries that
download, and "Search again" on a finished Fix or Force Search shows it (name, state, progress) instead of following a
search that was never sent. It reads the queue again every 5 seconds, like the other live lines, and says when the
download stops, leaves the queue or needs Force Search's own step. An answer from before the press is never shown, and a
reading that fails keeps what was known and is tried again. The person's own Fix is usually still open then: its
download reads by the same table, and once nothing is in the queue it has left, which is not a stuck download. A stopped download (outcome `stopped`) is a prefilled
Helpdesk ticket away from staff, wherever a press meets it. The line above the live status says only what the press did, so it stays true once the
result is known. When the episode's file comes in while it is followed, the line says it has its file now. Errors are
plain sentences with no id and no API path, and "Try again" is offered only where it can
work: not while a repair is open, after a refusal, over the hourly limit, or for a title that is gone.

**Amended 2026-12-29 (OP1571, OP1572).** Before Force Search offers a removal or an import, it looks at the episodes
that either would touch. When an open file Fix of the title, anyone's, still waits for one of them, the answer is staff
and nothing is written. When the asked episode has no open Fix of its own that is `otherRepair`, and it reads "This
download also holds an episode that is being repaired, so staff need to look at it." `activeRequest` ("A repair is already
open for ...") is for the asked episode's own.

- **A removal takes the whole download**, and the one search after it looks for the asked episode only. It counts every
  episode in the download's queue records and every one its files map to. A record that names no episode counts as any
  episode of its season, or of the show when it names no season.
- **A Fix does not wait for a download it marked failed itself.** Sonarr leaves that download in its queue after the mark
  (DESIGN-005 D-15 rule 5), so another episode stuck in it can be freed while the Fix is open. This goes by the
  `downloadId` in the Fix's `mark_failed` step; without one the Fix is waited for as before. It holds for a removal only:
  importing that download onto the episode it was marked for would put the bad copy back, so that stays with staff. For a
  season Fix it also covers a missing episode of its own season. An episode on disk stays the Fix's own.
- **The removal then searches for what that Fix still waits for.** While the download was queued, Sonarr turned down
  anything no better for that episode too, and nothing else looks again. The file on disk still turns down what is no
  better than it, so this helps most when the file is gone (a Language Replace) or scores lower than the release did. The
  search is a command of its own after the asked episode's, planned in the `search_requested` event
  (`queueRemoval.alsoSearch`) and recorded on the Fix (`search_again`). It uses no budget, and its failure does not fail
  the press. It is not sent for an episode Sonarr has grabbed since the Fix was opened (unless that grab failed), for a
  Language Replace that sent its release (a plain search could bring one without the language), or while the result of an
  episode Fix's own search is still being read: a second search would blur that result, and a search that found nothing
  closes the Fix within minutes and offers another. The removal leaves the Fix open. An episode's Fix is then completed
  by the import of what that search grabs (`findHeldFixGrab`).
- **An import takes one file** and leaves the rest of the download where it is. It counts the episodes of that file, and
  "Import this download onto..." the episodes it offers too. So one file of a pack over two seasons can be imported beside
  a season Fix on the other season.
- **What a Fix waits for.** A season Fix: every episode of its season it did not leave out, the asked one included. An
  episode's Fix: that episode, and for a Wrong-Content Replace every episode whose file it removed. A subtitle request:
  none. A one-press Fix (D-16, while its run is open): every episode of its file and its Staging Episode, the asked one
  included, whichever download it is.
- **The asked episode's own Fix does not count for that episode.** A press by a person never gets this far with one: the
  Fix itself answers it (its status, or its own import, as before). Activity's row and the in-cluster `search-plan` ask
  for no person and show what the queue alone would give.

**Import Check** (T-306), shared by Force Search, the Release Pick's follow-through and the janitor:

1. Read the download's candidates: `GET /api/v3/manualimport?downloadId=<id>&seriesId=<id>` (or the movie's).
2. **Importable** when every rule holds: exactly one video candidate maps to the target (Sonarr's manual-import mapping,
   the queue record's own mapping, or, when those disagree, the episode that Title Evidence agrees with, which must be
   the target); no permanent rejection except the identity rejections this check exists to overrule ("matched to series
   by ID", "unexpected considering the ... folder name", "were not found in the grabbed release"); no sample, archive,
   password or unparseable rejection; Title Evidence `agrees` or `silent`; the target has no file, or the *arr does not
   say "not an upgrade"; the candidate's series is the target's series.
3. Importable: `ManualImport` with the target ids and `importMode: 'auto'`, read back the target's file: "Found a
   finished download and imported it."
4. `disagrees`: "Import this download onto..." lists the season's missing episodes with the agreeing one preselected.
   Allowed only for the agreeing episode or the grab's own target; anything else goes to staff.
5. A release defect: remove with blocklist, search once: "Removed a bad download and searched again."
6. "Found archive file": report only while haynes-ops#3834 is open: "This download has to be unpacked before it can
   be added, and that needs staff for now." The guide offers a prefilled Helpdesk ticket. Then the D-14 rule applies.

Each press is one Repair Request (`import_download`) or one search event. Activity keeps its admin Retry import; its
row shows the Import Check result to admins.

**Janitor tie-in** (DESIGN-046 amendment in PLAN-077 P2): a new class `importable` (a blocked item whose Import Check
passes) with one enforce cell per *arr instance, census by default, acting through the same writer when enforced, and
the report-only class `title_mismatch`. Promotion follows the PLAN-065 spot-check pattern; #597's T.O.T.S. ("matched by
ID", 61 records) and The Paper are the first evidence. #597 Part 2's library-state classes (records whose episode
already has a file) stay in #597 and PLAN-065.

**P2 decisions (2026-10-12, PLAN-077 P2).** What the build settled, with the live reads behind it (Sonarr's queue held
105 import-blocked records that day, almost all "matched to series by ID"):

1. **The kill switch.** One more remedy in `repair_guide_remedies`, `import_check`, ships off. It belongs to Force
   Search, so on its own it never opens the Fix guide. The server applies it to every caller; the bulk collection search
   stays search-only (it confirmed "search these", never an import or a removal it did not show).
2. **The read sends only the download id.** Sonarr 4.0.20.3012's `ManualImportController` takes the series-folder
   branch whenever `seriesId` is present (`if (seriesId.HasValue)`), so step 1's `&seriesId=` would list the series'
   library files (read live on A Woman of Substance). The queue's own "Manual Import" button sends only `downloadId`.
3. **The write and its read-back.** `POST /command {name: 'ManualImport', files, importMode: 'auto'}` with exactly the
   fields each UI sends (a field the candidate lacks is left out), quality and languages echoed verbatim. The guide waits
   up to 20 seconds for `GET /command/{id}`, then reads the target's file: `imported`; a command still running answers
   `importing`, and the sync completes the Repair Request from the ingested import (D-02); a failed command or no file
   after it is `failed`.
4. **Which download.** A target's queue records are grouped by download: one on its way wins (a search would only be
   refused), then one that has stopped (2026-12-29, OP1559: `paused` or `warning`; nothing is written beside it), then a
   stuck one (`importBlocked`, `importFailed`, `importPending` with a warning), then a failed one (`failed`,
   `failedPending`, status `failed`, tracked status `error`); the newest grab within a state.
5. **Files.** Force Search judges only the file that holds its target (a pack's other files are not imported); the janitor
   needs every file of the download to pass and every tracked episode covered once. A sample beside the real file is
   ignored; a sample alone is a release defect. A download with no candidate at all goes to staff, never to a removal:
   it may still be packed (P0's lesson; a live Butterbean's Cafe download read empty). A temporary rejection, a file of
   another series, two files for one episode, a not-an-upgrade rejection and any other rejection go to staff, with the
   *arr's words.
6. **`ambiguous` is not importable.** Rule 2 lists `agrees` or `silent`; D-05 rule 5 governs the Title Check's flag, not
   an import. Live: a Rugrats 2021 release that Sonarr's grab history put on the 1991 series mapped onto "Little Dude"
   with no rejection at all; its title (two segments of the 2021 show) is `ambiguous`, so it is never imported.
7. **The series year.** A release whose series part names a year more than one off the series' year is a
   `title_mismatch`, whatever its episode title says. Live: `Franklin.2025.S01E05` (no episode title) mapped onto the 1997
   Franklin's missing S01E05 with no rejection; without this rule it would have imported another show's episode. The cost
   is that a long-running show's release named with its airing year (`Gold.Rush.2026`, `Peppa.Pig.2022`) is reported, not
   imported; the census counts them.
8. **Movies.** Radarr has no episode titles, so the movie Title Evidence of D-05 applies. issue #597's `Alatriste` grabbed
   for A Movie of Eggs is a `title_mismatch`; TurkSeeD's Turkish-titled Spider-Man release agrees (its name carries the
   English title), and was refused anyway because the library already holds a better file.
9. **"Import this download onto..."** offers the episode the title names, when it has no file, and the grab's own target,
   when it has no file; otherwise the download goes to staff. The import onto the chosen episode re-applies every rule but
   the title (a release naming another year's show is never offered).
10. **Plan and confirm.** `fix.searchPlan` is read-only and costs nothing; its digest goes back with the press, which
    re-plans and refuses a changed plan (`FIX_PLAN_CHANGED`). A press without a digest (an older client) searches or
    reports "on its way"; an import or a removal needs the confirmed plan (`FIX_REFUSED`, reason `needs_guide`).
11. **The removal.** A failed or defective download is removed through its first queue record with
    `removeFromClient`, `blocklist` and `skipRedownload`, after the `search_requested` event that records it
    (`payload.queueRemoval`), then one `EpisodeSearch` or `MoviesSearch`.
12. **A packed download stays report only** although haynes-ops#3834 is closed: DESIGN-046 D-26 still classifies it
    `unknown`, and P0's census decides whether it ever acts.
13. **Activity's admin row** showing the Import Check result is not in P2; it moves to P3 with the other admin surfaces
    (PLAN-077 P3).
14. **The janitor** (DESIGN-046 D-27): the Import Check runs only on downloads whose records are all `unknown`, stuck,
    and carry an identity rejection, at most 100 downloads per instance per run; `importable` acts through the same
    ManualImport when its cell is enforced, loop-guarded; `title_mismatch` is report only.
15. **A file the import replaces is "gone afterwards"** (found in the live check of v0.113.0, fixed in v0.113.1). An import onto a target that
    already has a file is an upgrade the *arr accepted (no not-an-upgrade rejection), and the *arr deletes the old file
    (no recycle bin). The plan lists each such file (`replaces`: name, quality, size), the guide shows it as a "gone
    afterwards" line that must be ticked before "Import it" works, and the digest covers it, so a plan that starts
    replacing a file is refused if the person saw the earlier one. Live: The Naked Gun 2½'s stuck 2160p DV download would
    replace the movie's current file; A Woman of Substance's eight Blu-ray remuxes would replace its x265 files.

### D-08 Language-aware Wrong language

1. **Read the file's audio**: Sonarr `episodefile.mediaInfo.audioLanguages` or Radarr `movieFile.mediaInfo.audioLanguages`,
   and each matched Plex item's audio streams (`languageCode`, `default`) on every server (the ADR-047 match).
2. **Ask** "Which language did you want?", with English first and the languages found in the file listed.
3. **The language is in the file:** no blocklist and no delete. Under the Q-03 ruling (owner, 2026-10-12), when the
   wanted language is the title's original language (the *arr's `originalLanguage`), the app sets the title's
   preferred audio language for everyone on every server that has it and reads it back (Case A). Otherwise it changes
   nothing and shows how to choose the audio track in Plex and how to set a default audio language in the person's own
   Plex account. Until PLAN-077 P6 lands the write, every case gets that guidance. Whether Plex offers the same
   preference for a movie is checked in P6; where it does not, a movie gets guidance only.
4. **The language is not in the file:** the Fix runs as today (blocklist, or the D-09 guarded delete path), then
   instead of a blind search it reads the release list and grabs the best approved release whose languages include the
   wanted one. With none approved, it opens the Release Pick filtered to that language.

The one `wrong_language` Fix in the last 90 days took the delete path (read 2026-10-12): this check comes first.

**P1 (2026-10-12):** rules 1 to 3 read the *arr's own `mediaInfo.audioLanguages` (ISO 639-2 codes, `"por/eng"` on The
Lost Tapes S01E12); the Plex stream read moves to P6 with the preference write. "Present" means every file in scope
carries the language and every file's audio could be read; a file the *arr could not read is "unknown" and the Fix
runs as before. With the language present the Fix is refused (`language_present`) and the guide shows how to pick the
track and set a default audio language in the person's Plex account.

**P6 decisions (2026-10-13, PLAN-077 P6).** What the build settled, with the live reads behind it. ADR-109 C-02 and C-07
already carry the Plex write (a title-level preferred audio language through `@hnet/plex/write`, only under C-07), so P6
adds no ADR; CLAUDE.md hard rule 4 names the write.

1. **Q-08 answered: a show only.** Read live on HaynesTower and HaynesOps (`GET /library/metadata/{key}?includePreferences=1`):
   a show's own settings carry `audioLanguage` ("Preferred audio language", type text, value `en-US`, default `''` for
   "Account default", `enumValues` the Plex UI languages, about 45, in Plex's own order), beside `subtitleLanguage` and
   `subtitleMode`. GoodFellas' settings are only `languageOverride`, `useOriginalTitle` and
   `enableCreditsMarkerGeneration`. A movie therefore always gets the guidance (reason `movie`).
2. **The write and its read-back.** `setAudioLanguagePreference(ratingKey, locale)` on `@hnet/plex/write` sends
   `PUT /library/metadata/{key}/prefs?audioLanguage=<locale>` (the call Plex Web's Edit, Advanced makes; python-plexapi's
   `editAdvanced`). Only a locale or `''` passes its check, before the URL is built, and it is retried like a read on a
   timeout or a 502-504, since the stored value is idempotent. The value written is Plex's first locale for the language
   in the item's own list (`en-US`, not `en-AU`); a stored variant of the language (`en-GB`) already counts as set. Read
   live on v0.121.0: Plex lists the show's own track languages first, so the first match is the tag its files carry
   (`en-US` on The Lost Tapes, `en` on Boruto, `ja` on JUJUTSU KAISEN). Every
   written server is read back (`getAudioLanguagePreference`) before the request completes. The hand fix of 2026-10-12
   also refreshed the show; the setting does not need a refresh, and none is sent.
3. **The decision** (`decideAudioPreference`, pure). `set` when every file in scope has the wanted language (P1's verdict
   `present`), the title is a show, the *arr's `originalLanguage` (read from `GET /series/{id}` or `GET /movie/{id}`) is
   that language, and a server that carries the show (the ADR-047 match, `media_plex_matches`) prefers another;
   `already_set` when every server already prefers it (The Lost Tapes and Butterbean's Cafe after the hand fix); otherwise
   `guidance` with its reason: `not_original`, `movie`, `unknown_original`, `no_plex`, `no_plex_value`, `not_present`. A
   server that cannot be read is left out of the write and named in the result. A server's item is the one in a library
   of the title's own kind (`show`, `movie`), then the lowest key: 12 Sonarr titles also match a same-named movie, and
   Love, Death & Robots' movie 11764 on HaynesOps sorted before its show 55811 (v0.122.2, PR #954).
4. **The record.** A `set` is one Repair Request (`audio_preference`, one unit of the hourly budget, its
   `repair_requested` event in the same transaction), with a `plex_audio_preference` and a `plex_audio_readback` step per
   server. It is `completed` only when every written server reads back the language, else `failed`, and the person is
   told which server did not take it. `already_set` writes nothing and opens no row. Only another open Audio Preference
   on the title holds one up, and it holds up nothing else: it changes a title-wide Plex setting and no file.
5. **The track advice.** The guidance names the track as Plex lists it for the scope's own file (one episode or the
   movie, `getAudioTracks` on the first server that answers: `English (EAC3 5.1)`), its place among the file's audio
   tracks, and the track that plays first instead (the one the file flags as its default, else the first). Then where
   the audio menu is: a browser or the desktop app (the Audio menu under the summary, or the player's audio and subtitle
   settings), a phone or tablet, a TV or streaming box. A season, or a file Plex cannot read, gets "the audio track whose
   name starts with English". Every case links the person's Plex account settings and the About page's recommended
   settings (`/about#watching`).
6. **The remedies.** `audio_preference` (off: the P1 guidance only) and `language_search` (off: the Fix as before) each
   ship off and need `language_check`; neither opens the guide on its own.
7. **The Language Replace (D-08 rule 4)**, for one episode or a movie whose file lacks the wanted language (verdict
   `missing` or `unknown`). The file is deleted (ticked first), and the download it came from is marked failed so it is
   never taken again. It is not marked when it is a pack that also holds other on-disk episodes (the season guard), or
   when the *arr's own Redownload Failed would then search by itself (DESIGN-005 D-25, read in the plan): that blind
   search would race the language grab, so only the file is replaced (`redownloadKept`; ADR-098 keeps it off in Sonarr
   and Radarr, PR #942 review). For an episode it is not marked either when the download behind the file cannot be told
   or is already blocked; the file is still replaced (2026-12-29, OP1559: the exception in DESIGN-005 D-15 rule 3). Nor is
   one in which another episode's copy is still coming (OP1572, rule 5 there; the plan names those in `packQueued`). A
   missing episode whose copy in the marked download is stuck is searched for too (`packStuck`), after the grab or its
   fallback search; the grab stays the Fix's own. When the only thing that keeps a release in the language out is the
   download queue, the plan says so (`queueKeepsOut`) and the guide gives that as the reason. A
   step that fails after an earlier write records the whole trail. The replacement is
   grabbed with the plain body. It is the first release, in the *arr's own order, that:
   - the *arr would take once the file is gone (approved, or rejected only for the existing file, T-315);
   - the *arr parsed as carrying the wanted language;
   - is mapped onto this episode or movie alone (never a pack);
   - passes the Release Pick's hard refusals (P5 decision 15 included: Radarr approved another movie's releases for
     Zom 100);
   - for Sonarr, its named episode title agrees with the target. An ambiguous named title is not an automatic
     Language Replace candidate: an approved `Ben.10.S01E10.Lucky.Girl...playWEB` is still the 2005 story, not the
     2016 target Animo Farm (live P4 replacement follow-up, 2026-10-13). The existing Title Evidence verdict is
     reused; no change to its thresholds or to the Import Check's treatment of ambiguity. A silent title segment
     keeps the existing episode-number, language, Same Release and quality guards;
   - is not the Same Release.
   Sonarr's list is the season list narrowed to the episode, cached with the Release Pick's. A grab the *arr refuses falls
   back to the search the Fix made before, so the target never ends with neither. The record is the Fix Request (path
   `delete_search`, steps `guard_plan`, `mark_failed`, `delete_file`, `language_grab`), which already holds the mark and
   the delete and completes on the import; the reserved Repair Request kind `language_search` stays unused.
   Staff may invoke the same domain writer with requester null and the fresh confirmed language-plan digest;
   no separate arr writer or staff CLI is needed. A normal language replacement preserves correct-story watch state;
   it must not use the wrong-content carry/drop path merely because the file's audio is wrong.
8. **No release in the language: nothing is removed** (`no_language_release`). Rule 4 opened the Release Pick filtered to
   the language instead. The Release Pick is for missing items (Q-01 ruling), and deleting the only copy with nothing in
   the person's language to replace it is the harm P1's "nothing to replace it" refusal guards against. The guide says
   how many releases name the language but are turned down by the library's rules, and offers "Ask staff" (a prefilled
   Helpdesk ticket, category audio).
9. **A season is fixed one episode at a time.** A season whose files lack the language lists those episodes and sends
   the person to each episode's own Fix (`language_by_episode`). With every file carrying it, a season gets the advice
   and, for the show's original language, the same Audio Preference.
10. **A release's languages are the *arr's reading of its name.** Sonarr gives a release with no language token the
    series' original language, so BiOMA's "DUAL" posts read "English" (Case A's E11 list). The Language Replace trusts
    that reading as the *arr does, and the Same Release test keeps it from taking the file's own release again.
11. **The staff scan and sweep.** `repair-guide.ts audio-scan` reads every Sonarr series, one episode-file read each. It
    lists the files whose audio carries the original language behind another one, confirmed on one such file in Plex
    (the language a play starts in), with each server's stored preference. `--apply-original <code>` then sets the Audio
    Preference as staff (requester null, one Repair Request each, the same writer) on every finding with that original
    language whose Plex default is another one. Shows whose original language is not English are not swept: for them, a
    viewer chooses between the original and an English dub, and Q-03 keeps that to a person's own report.
12. **The scan's first read (2026-10-13, read-only).** 965 Sonarr series with files, 63,647 files: 181 series have files
    that carry the original language behind another one, 166 of them English originals (Star Trek: Voyager starts 107
    episodes in German on HaynesOps, Jessie 91 in Czech, Futurama 72 in German). The sweep and its result are in PLAN-077
    P6's status.
13. **Never another post of the file's own release** (found in the live check on v0.121.0). The Language Replace skips
    a release from the file's own release group at the file's quality: the file lacks the language, so that group's
    release of the episode at that quality most likely does too, whatever its name claims. JUJUTSU KAISEN S02E06's file
    is OLYMPUS WEBDL-2160p with Portuguese and Japanese only, and the plan's first pick was OLYMPUS's "MULTi"
    WEBDL-2160p post, which Sonarr reads as eight languages, English among them (`sameGroupAndQuality`).
14. **The household default for staff (owner ruling on #955, 2026-10-13: "English if present"; ADR-115 amends ADR-109
    C-07).** The Q-03 ruling stays the rule for a person's Wrong language report. For the shows the staff audit flags
    (files that start in a language other than the original one), the owner's ruling applies: English where the show's
    files carry an English track (dubs included), else the original language. A show whose files already start in their
    original language is not flagged and stays as it is (a dual-audio anime that starts in Japanese keeps Japanese). A
    show whose files with the chosen language already all start in it, with no server storing another language, is a
    no-op (Boruto: all 291 files start in English). The writer takes it
    as `rule: 'household'`, for staff only (requester null; a person's request with it is refused), and records the rule
    on the Repair Request. Staff apply it with `repair-guide.ts audio-scan --apply-household` (or one show with
    `audio-preference --household`); the scan now also counts each show's English files.

15. **Track names for a paired file (live finding, 2026-10-14).** Plex may list a two-story file as one metadata
    item under its first episode. A Wrong-language report for the second episode still needs that file's actual track
    names. Resolve track hints inside the already matched show using the requested Sonarr file's exact basename and
    bytes, with its full episode coverage. The exact episode remains the preferred match when its physical file agrees;
    a unique item carrying that same file may supply the paired episode's tracks. Never guess a neighbor by number,
    cross shows, accept a stale different file, or choose among conflicting physical matches. Missing/ambiguous proof
    keeps the generic guidance. Apply the same file-aware hint resolution to the ordinary read and scan paths so one
    cannot regress independently. This changes read-only hints only; original-language and staff household eligibility,
    budgets and all preference writers stay governed by decisions 1 to 14 and ADR-115. No unseen track is invented.

### D-09 Fix safety guards and playback triage

**Season Fix.** "Which episodes are wrong?" lists the season's episodes with files, their release and their Title
Check flag, nothing preselected except flagged ones. Only the downloads behind the chosen episodes are marked failed.
A download that also backs episodes the person did not choose (a pack) is not marked, because marking any of its
records fails the whole download (DESIGN-005 D-25). The guide says why ("This pack also holds 10 episodes you marked
fine") and offers those chosen episodes the guarded delete path below, a Re-map or the Release Pick instead. The same
check applies to an episode Fix whose grab is a pack: the person sees which other episodes the blocklist would cost
before anything is marked.

**Replacement Preview** (T-308) on every delete path (no grab history: episode, season fallback, movie). Before any
delete, the guide reads the release list and shows the release the *arr would take next (the first approved release
in the *arr's own order; PLAN-077 P1 verifies the API's order and otherwise ranks by the profile) beside the current
file: size, quality, group, source. The Fix refuses when:

- no approved release exists: "Deleting would leave nothing to replace it", with "See every release";
- the replacement is the **Same Release** (T-308): same group, quality and resolution with a size within 2 percent, or
  a normalized name equal to the current file's scene name: "That would download the same release again", followed by
  playback triage.

**Playback triage** (Won't play). The guide first reads **Playback Evidence** (T-309) for this person and title over
the last 48 hours: the Tautulli play and stop webhooks already stored as Feed notifications (sent at session start,
before Tautulli's 120-second history filter drops short sessions), matched by the person's email and the title's ids,
plus each Tautulli instance's history.

- No play reached our servers: "Your play didn't reach our servers." The guide shows the Watch-here links (ADR-047) for
  the servers this person can use, and explains that Plex also lists its own free copies of some titles, so the copy to
  pick is the one that names our server. The Fix stays available behind "I played our copy and it still won't play".
- Plays reached one server only, and that server is on the known-issues list (an app setting, T-314; written for
  HaynesOps' hardware-transcoding fault, haynes-ops#3833, which was fixed on 2026-10-12): the guide suggests the other
  server's link first.
- Plays reached and stopped quickly: the Fix continues with the Replacement Preview.

PLAN-077 P1 checks that all three Tautulli instances post play and stop to the webhook, and adds Tautulli's Playback
Error trigger.

**P1 decisions (2026-10-12, PLAN-077 P1).** What the build settled, with the live reads behind it:

1. **The kill switch.** One audited app setting, `repair_guide_remedies`, holds four P1 remedies: `replacement_preview`
   (the Replacement Preview and its refusals), `season_guard` (the season guard and an episode Fix's pack cost),
   `language_check` (D-08 rules 1-3) and `playback_triage` (Playback Evidence). Every remedy ships off; staff switch
   them on `/admin/fixes` (the Repair Guide card) or with the in-cluster tool (item 9). Fix opens the guide for a movie
   or a TV episode or season once any remedy is on, skips the steps of the remedies that are off, and opens today's
   dialog when all are off; Music always keeps today's dialog. The server applies the same switch, so a caller that
   skips the guide gets the same guards.
2. **Which release replaces the file (T-308).** With the file on disk the *arr rejects every release that is not an
   upgrade: all 635 GoodFellas releases carried "Existing file on disk has a equal or higher Custom Format score: 5950"
   or "is of equal or higher preference" (Radarr 6.4.4, read 2026-10-12). Those rejections vanish with the file, so
   the replacement is the first release, in the *arr's decision order, that is approved or whose every rejection is an
   **Existing-File Rejection** (T-315, any reason naming the existing file). Every other rejection (blocklisted, a
   must-not-contain term, a quality or size the profile refuses, a queue or delay rule) still stands after the delete.
3. **Q-07, order half: resolved.** `GET /api/v3/release` returns the *arr's own decision order: both ReleaseControllers
   run the decisions through `PrioritizeDecisions` before mapping them. GoodFellas' list leads with its custom-format
   5950 remuxes; a Sonarr season search groups by episode. The override fields stay open for P5.
4. **The Same Release, refined.** "A size within 2 percent" cannot hold for Usenet: a post's listed size includes its
   yEnc and par2 overhead. GoodFellas' own FraMeSToR remux (an 87.61 GB file) is listed at 89.38 to 99.48 GB by four
   indexers, 2 to 14 percent over. The rule is now: the same release group (case-insensitive), quality, resolution and
   edition, not a newer revision (a PROPER or REPACK is a different release), the same custom-format score when the
   *arr scored both (the score carries the DV, HDR, audio and tier features, so FraMeSToR's non-DV remux at 4950 is a
   different release), and a size that fits: a torrent within 2 percent, a Usenet post from 2 percent under to 20
   percent over. A normalized name equal to the file's scene name, or to the release name its last import recorded,
   is the Same Release too. A season pack offered for one episode skips the size test. GoodFellas' replacement is the
   Same Release on identity, so its Fix is refused.
5. **The season guard in practice.** Packs are read from `GET /history/series` (one read, no release search): an
   episode's latest grab names its download, and a download backs every on-disk episode whose latest grab it is. A
   season Fix marks a download only when every on-disk episode it backs was chosen; a pack that also backs an episode
   marked fine is held back and named. A chosen episode with no download record, while others have one, is left for an
   episode Fix (it would need its own Replacement Preview). The delete path, with a Replacement Preview per episode from
   one season release search, applies only when no chosen episode has a record. The search afterwards covers the marked
   or deleted episodes (`EpisodeSearch`); it is today's `SeasonSearch` only when every on-disk episode was chosen and
   acted on, and DESIGN-005 D-25 still decides whether the *arr's own Redownload Failed searches instead. A season Fix
   with nothing safe to do is refused.
6. **An episode Fix in a pack** is refused until the person chooses: "Replace just this episode" (the guarded delete
   path for its own file; the pack stays) or "Block the whole pack" (having seen the other episodes it costs).
7. **Refusals and the preview contract.** Every refusal is thrown before the pending Fix Request row
   (`FixRefusedError`, appCode `FIX_REFUSED`): nothing is written and no budget is used. The guide shows the plan first
   (`fix.preview`, read-only) and sends its digest with the confirm; the Fix reads the plan again just before acting and
   refuses a plan that changed (`FIX_PLAN_CHANGED`), so it never acts on something the person did not see. A Replacement
   Preview that cannot be read refuses the delete. Each "gone afterwards" line (a deleted file with its size, a blocked
   release, a blocked pack) must be ticked before the confirm works; none is pre-ticked.
   **The release search is spent sparingly** (it queries every indexer, whose API hits are capped): the preview and the
   Fix first refuse, read-only, what the Fix would refuse anyway (over the hourly budget, a Fix already open on the
   grain), so such a request runs no search; a release list is reused for 5 minutes, so a preview and its confirm cost
   one search; and a member may run at most 12 live searches an hour (per web pod; cached lists, admins and the
   in-cluster tool are not counted). The preview itself costs no budget unit, unlike P5's Release Pick list.
8. **Playback Evidence (T-309).** The stored Tautulli `play`, `stop` and Playback Error webhooks, matched by the
   person's app or Plex email, or their Plex username, and the title's ledger item or ids (a show at the show level),
   plus each Tautulli instance's history for the title's rating keys on that server, filtered to the person's plex.tv
   id or Plex username. Those come from the session's Plex identity (the sign-in claims) as well as the user row's
   admin overrides: on 2026-10-12 no user row carried a Plex username, so the row alone would match no history. The
   template gains `server` (DESIGN-012 D-02), so a webhook names the server too. Read 2026-10-12: the HaynesOps and
   HaynesKube instances posted `play` and `stop`, and HaynesTower's Tautulli posted nothing to the app. The same day
   all three gained the Playback Error trigger and `server`, and HaynesTower's (outside the cluster) now posts
   through the LAN route `https://haynesnetwork.haynesops.com/api/webhooks/tautulli`. The **Known-Issue Servers**
   (T-314) are the audited app setting
   `playback_known_issue_servers`; Won't play triage suggests another server first when every play reached only these.
   It ships empty: haynes-ops#3833 (HaynesOps never hardware-transcoded) was fixed the same day, before P1 shipped.
9. **The in-cluster tool.** `tsx /sync/src/scripts/repair-guide.ts` prints a title's plan (`preview`, with both planning
   remedies on whatever the switch says), a person's Playback Evidence (`evidence`) and a file's audio languages
   (`audio`), reading only; `settings` prints the switch and writes it, audited, with `--set` and `--known-issue`. It is
   how the live checks run: the app's sign-in cannot be driven from inside the cluster.

**Amended 2026-12-29 (OP1559), one episode only.** The plan reads the queue first and marks only the download the current
file came from, or none (DESIGN-005 D-15 has the rules). A plan with nothing to mark says so, asks for no tick and
confirms with "Search again". A pack's cost counts each on-disk episode by the download its own file came from, falling
back to its latest grab, which is a guess and can leave such an episode out of the count. A pack that is already blocked
is not offered for blocking again; replacing just this episode's file still is. The season guard's split is unchanged and still goes by the latest grab.

**Amended 2026-12-29 (OP1572), one episode only.** DESIGN-005 D-15 rule 5 says what another
episode in the current file's download means.

- **Its copy is still coming:** the plan is the guarded delete of that one file, whichever remedies are on and whatever was
  chosen about the pack. `packQueued` names the other episodes, and no choice to block the pack is offered. When nothing
  safe can replace the file, the guide gives the queued download as the reason, with "Ask staff". It does not say "the same
  one you have" or "no release": without that download the Fix would have blocked it and searched.
- **It has no file and its copy is stuck:** the plan blocks the download as usual, `packStuck` names the episode, and the
  preview and the result each say in one line that it is searched for too, and that this may find nothing while the old
  download is still in the queue. One that is not monitored or has not aired gets a line saying it is not searched for. A season's plan does the same, for the episodes
  its own search does not cover. They are part of the digest.

**Amended 2026-12-29 (OP1563), decisions 5 and 7.** A season's plan reads the queue first and leaves out every episode
with a new copy on its way or stopped (DESIGN-005 D-15 has the rules). The preview lists them under "Left alone: a new
copy was already found", with "Ask staff" on each stopped one, and the last step repeats it. A pack is held back
for such an episode only when it is the queued download itself, or when Redownload Failed would search for the episode
again; the guide gives that reason. `heldBack` carries where that copy stands (`state`), so the preview and the refusal
say whether it is on its way or has stopped, also when its episode was not chosen. When every episode on disk has a copy, a Fix of the whole season offers "Search for the
missing episodes". With none missing, or when only episodes with a copy were chosen, the guide shows the same note or
warning as an episode Fix, with "Done". Leaving episodes out changes the plan's digest. "A Fix already open on the grain" (decision 7) now includes a Fix of another scope that covers the same
episode (DESIGN-005 D-09).

**Amended 2026-12-29 (OP1562, Proposed with D-16).** The episodes that an open Fix Run holds are left out the same way, as
"being repaired", also when they were not chosen. With nothing else left the Fix is refused with `being_repaired`.

### D-10 The Seerr Issue mirror, its surfaces and its writes (ADR-111)

**Table `seerr_issues`** (BC-05), guard-listed: `seerr_issue_id` int PK · `issue_type` smallint (1 video, 2 audio, 3
subtitles, 4 other) · `status` (`open`, `resolved`) · `problem_season`, `problem_episode` (0 means the whole season or
title) · `media_type`, `tmdb_id`, `tvdb_id` · `media_item_id` null (the ledger item, by tmdb for movies and tvdb for
TV, the DESIGN-005 D-14 rule) · `target_child_id` null (the Sonarr episode) · `reporter_seerr_user_id` ·
`reporter_user_id` null (the app user by case-insensitive email) · `message` (the first comment) · `comment_count` ·
`seerr_created_at`, `seerr_updated_at`, `read_at` · `staff_handled_at` null · `staff_note` null (what staff did by
hand and which capability was missing; D-12).

**Sync.** Mode `seerr-issues` every 10 minutes reads `GET /api/v1/issue` (all statuses, newest first, until rows are
unchanged). The Seerr webhook gains the four issue types (types 204 to 4044, a one-off reversible change recorded in
PLAN-077 P3); an issue webhook only triggers a fresh `GET /api/v1/issue/{id}`, and it is not stored as a Feed
notification, so a report has one record in the app.

**Routing** (the guide entry a Seerr issue opens):

| Issue | Guide entry |
|---|---|
| video, episode or movie with no file | Force Search (D-07) |
| video, file present | Fix, "What's wrong?" |
| video, a whole season (episode 0) | the season view with Title Check flags; "Fix · Season" |
| audio | Fix, Wrong language (D-08) |
| subtitles | Fix, Missing subtitles |
| other | the guide's first question |

**Surfaces.** On the title page, an open report shows above the episode list: "Reported in Seerr: <message>" and the
guide button preselected. Admins also see who reported it. `/admin` gains a Seerr issues list: issue, title, age,
the linked repairs (which tool fixed it), and "Mark fixed by hand" with a note naming the missing capability (D-12).

**Writes** (Q-02 ruling, owner, 2026-10-12: comment and resolve, never as the owner's account): through a dedicated
Seerr user ("haynesnetwork.com", created once by staff with `MANAGE_ISSUES`; its id in the audited app setting
`seerr_issue_bridge`, P7 decision 2), every call sending `X-API-User`. Single writer
`packages/domain/src/seerr-issue-writes.ts`, table `seerr_issue_writes` (`seerr_issue_id`, `kind` `comment` or
`resolve`, `body`, `state` `intended`, `done`, `failed` or `skipped`, `created_at`, `done_at`; unique per issue and
kind; P7 decision 5 has the rest). The intended row commits before the call and is completed after it, so a crash never
posts twice.

- **Comment**, once per new issue, worded for the report (P7 decision 4): "Thanks for the report. You can try fixing
  this yourself on haynesnetwork.com:", the link with "sign in with your Plex account", the button to press, and "If that
  doesn't sort it out, reply here and staff will take a look."
- **Resolve**, when the linked Repair Request or Fix completes (P7 decision 7; never on a report about subtitles, which
  staff close): a comment "Fixed on haynesnetwork.com:
  <the outcome line>", then `POST /api/v1/issue/{id}/resolved`.
- Never: delete an issue, reopen one, edit any comment, or write without the bridge user.

### D-11 Reporter onboarding

- **The link** is `https://haynesnetwork.com/r/seerr/<issueId>`: a small route that looks up the mirror row and
  redirects to the title page with the guide preselected (or to a short explanation while the ledger has no item for
  it yet). A stable link survives a changed mapping.
- **Sign-in.** Signed out, the route sends the person through Authentik's "Log in with Plex" and back to the link.
  Their first sign-in creates the account in the Default role (R-03), which sees every library (ADR-081) and has the
  budget's fallback of 25 actions an hour. Nothing has to be granted. PLAN-077 P3 verifies the round trip keeps the
  link.
- **First visit.** The reporter sees "You reported this in Seerr. Here's what you can try first." above the guide.
- **Delivery** is Seerr's own comment notification (D-10), sent however the reporter set up Seerr. The app adds no
  channel.

**P3 decisions (2026-10-12, PLAN-077 P3).** What the build settled for D-10's read side, D-11 and D-12, with the live
reads behind it (Seerr 3.5.0, 4 issues, all resolved). Seerr is only read; the comment and resolve stay P7.

1. **The reads.** `GET /api/v1/issue?take=100&skip=&filter=all&sort=added`, paged to the end under a 50-page cap (a
   longer list fails the run rather than mirror part of it), and `GET /api/v1/issue/{id}`. Read live: `status` is 1 open
   or 2 resolved; the list carries every comment (without its author); an issue carries no title, only
   `media.tmdbId`/`tvdbId`. Strip-mode schemas (`packages/arr/src/schemas/seerr.ts`) keep only what the mirror reads.
2. **A full read every run**, not "until rows are unchanged": at today's rate the whole list is one page, and only a
   complete read can tell that Seerr deleted an issue. Such an issue gets `removed_at` (kept, with its staff note,
   cleared if it comes back). A failed list read writes nothing. Sync mode `seerr-issues`, CronJob
   `sync-seerr-issues` every 10 minutes; Sonarr is read only for an episode's id (kept while the title, season and
   episode are unchanged; unknown while Sonarr is down).
3. **Columns beyond the list above:** `reporter_name` (the name Seerr shows, for admins only, ADR-111 C-02),
   `removed_at`, `staff_handled_by`, `created_at` and `updated_at`. The reporter's email is read only to match the app
   account (`resolveUserIdByEmail`, the DESIGN-005 D-14 path) and is never stored; the ledger item comes from the
   shared `resolveMediaItemId`. A fixed-by-hand mark needs a note (a CHECK as well as the writer).
4. **The webhook.** An `ISSUE_*` notification (the default template's `{{issue}}.issue_id`) triggers one fresh read
   (`refreshSeerrIssueFromEnv`, 5-second timeout) and answers 202 without a Feed row; an unreachable Seerr still answers
   202 and the sync catches up. Media notifications keep the Feed path. The webhook types change (204 to 4044) is
   recorded in PLAN-077 P3.
5. **Routing** (`seerrGuideEntry`, the client): an episode or movie with no file opens Force Search on it; with a file,
   Fix on it, Audio preselecting Wrong language and Subtitles Missing subtitles (Video and Other ask "What's wrong?";
   the person always confirms); a season opens Fix · Season when anything in it is on disk, else Force Search on the
   season; the whole show opens Fix with the episode picker, or Force Search · Whole show when nothing is on disk; an
   episode Sonarr does not list falls back to its season. Title Check flags on the season view wait for P4.
6. **The title page** shows one banner per open report, plus the one a link arrived with whatever its status, right
   under the title header (above the episode list): "Reported in Seerr", the type and episode, the reporter's own
   words, the date, a link to the Seerr issue and the guide button (`MediaAction` Fix or Force Search with its grain).
   Admins also see the reporter's name. A resolved report says Seerr marked it resolved and that the person can try
   again.
7. **The link** is public. Signed out it shows an onboarding card and nothing about the report (issue ids are
   sequential): three steps, "Sign in with Plex" whose `callbackURL` is the link itself (Better Auth carries it through
   Authentik; the first sign-in creates the account, R-03), and a note that the report stays open in Seerr. Signed in,
   a missing row, a row with no title yet, or one with no app reporter yet is read fresh from Seerr first; then
   `/library/<id>?seerr=<issueId>` when the person can see the title (ADR-047), else a card: not in the Library yet,
   removed in Seerr, a library the account cannot see, or no such report.
8. **First visit.** The title page opens the routed guide once, with "You reported this in Seerr. Here's what you can
   try first." above its first step ("This was reported in Seerr..." for anyone else), then drops `?seerr=` from the
   address so a reload does not open it again.
9. **Linked repairs** (D-12) are the app's own Repair Requests, Fixes and Force Searches on the same title and grain
   (a movie: all of them; an episode: that episode by id or by its SxxEyy label, its season and the whole show; a
   season: the season and its episodes), made from the report until a day after Seerr last changed a resolved report
   (an open report has no end). A Repair Request whose `seerr_issue_id` names the issue is linked whatever its grain;
   the guide does not set that column yet, and P7 sets it when the resolve needs an exact link.
10. **The staff note** (`setSeerrIssueStaffNote`): "Mark fixed by hand" opens a Modal that needs a note naming the
    missing capability; editing keeps the first mark's time and person; "Clear the mark" is the ConfirmButton
    two-step. Each change writes `update_seerr_issue_note` (before and after) in the same transaction.
11. **`/admin/seerr`** (Open by default, All adds resolved and removed reports): one card per report with the title,
    type and episode, the reporter's words, the reporter (Seerr name, and the app account or "no haynesnetwork account
    yet"), the comment count, links to Seerr, the fix-it-yourself link with Copy (built from the public origin, so it
    reads `https://haynesnetwork.com/r/seerr/<id>` from the in-cluster route too), the linked repairs (what, target,
    status, by whom, staff marked) and the staff note.
12. **Activity's admin Import Check row** (D-07 P2 decision 13): `activity.importCheck` (admin only) runs
    `planForceSearch` read-only, as if `import_check` were on, for a stuck Sonarr episode or Radarr movie; the failure
    page shows what a Force Search press would do ("Ready to import", "Needs staff", ...) and the Import Check's own
    reason. Nothing is written.

**P7 decisions (2026-10-13, PLAN-077 P7).** What the build settled for D-10's writes (the owner's Q-02 ruling: comment
and resolve, as a dedicated Seerr user, never as the owner's account), with the live reads behind it (Seerr 3.5.0).

1. **The bridge user** is a staff one-off through Seerr's API (D-13), recorded in PLAN-077 P7: a local user
   (`POST /api/v1/user`, username "haynesnetwork.com", email `seerr-bridge@haynesnetwork.com`, a random password that was
   never stored; Seerr's local login is off, so nobody can sign in as it), then `POST /api/v1/user/19/settings/permissions`
   with `1048576` (MANAGE_ISSUES only), read back. It is Seerr user 19. Seerr creates a local user with the default
   permissions first; the permissions write follows in the same step. To undo: `DELETE /api/v1/user/19`. The
   watchlist registry and the enrollment skip local users (`userType` 2), so they never touch it.
2. **One audited setting, `seerr_issue_bridge`** (`{ comment, resolve, bridgeUserId, commentFrom }`), replaces the
   `seerr_bridge_user_id` named above: it holds the bridge user and switches each write on or off (the kill switch).
   Either switch on needs a bridge user above 1 (`SeerrBridgeConfigInvalidError`, BAD_REQUEST). Turning the comment on
   stamps `commentFrom`; turning it off clears it. Written through `setAppSetting` (`update_app_setting`, the row and
   its audit in one transaction) from the "Replies in Seerr" card on `/admin/seerr`, which also reads the bridge user
   from Seerr live and says when it cannot post. Absent, nothing is ever written to Seerr.
3. **Which issues get the comment:** open and not removed in the mirror, mapped to a ledger item that is not
   tombstoned (the link has a title to open), and filed in Seerr at or after `commentFrom`. Turning the switch on never
   reaches back: the four resolved issues of 2026-10-12, and any report filed while the switch was off, get nothing.
4. **The wording** follows the report (`seerrCommentKind`): an episode or movie with no file is `missing` whatever its
   type (the guide opens Force Search on it, P3 decision 5), then Audio is `wrong_language`, Subtitles `subtitles`,
   Video on an episode or movie with a file `wont_play`, and everything else (Other, a season, a whole show, a file
   nobody could read) `other`, which names both buttons. Whether the episode has a file is Sonarr's episode list; a
   movie's is the ledger's file count. Every comment opens "Thanks for the report. You can try fixing this yourself on
   haynesnetwork.com:", gives the `/r/seerr/<id>` link as step 1, the button and reason to press as steps 2 and 3, and
   ends "If that doesn't sort it out, reply here and staff will take a look." (ADR-112 C-04: filing stays open and staff
   still help). A Won't play comment adds the server tip from the hand reply on issue 2. The link is written out:
   Seerr renders a comment with only paragraphs, emphasis and lists, so a Markdown link would lose its address. The
   exact texts are `seerrIssueCommentText` in `packages/domain/src/seerr-issue-writes.ts`, pinned by its tests.
5. **One comment per issue, ever** (`seerr_issue_writes`, unique per issue and kind; the row is the audit, the
   repair_requests pattern). The single writer inserts the `intended` row and commits it before any call; whoever
   inserts it (or takes back a `failed` row under 5 attempts, or an `intended` row older than 5 minutes) owns the call,
   so the sync and a webhook arriving together never both post. Before posting it reads the issue fresh: a comment the
   bridge user already left with the same text is adopted (`done`, no post), which covers a crash after the post and a
   lost answer; an issue Seerr resolved or deleted first is `skipped`. A retry keeps the first body. A failed call
   records its error on the row, shown in `/admin/seerr` with the number of tries.
6. **The exact link P3 deferred** (P3 decision 9): `repair_requests.seerr_issue_id` is now set, and
   `fix_requests.seerr_issue_id` added (migration 0105), only when the guide was opened from that report (its banner,
   or the link's first visit; kept when the guide hands Fix over to Force Search) and the issue is open, mirrored and on
   the same title (`seerrIssueLinkFor`, read in the writer's transaction). Anything else links nothing and the repair
   goes ahead. The remedies send it (`seerrIssueId` on `fix.create`, `forceSearch`, `remap`, `setAudioPreference` and
   `releaseGrab`) from the guide's context; the staff tools never set it.
7. **When the resolve happens:** among the Repair Requests and Fixes that name the issue, nothing is still open
   (`pending`, `actioned`, `search_triggered`) and the newest has `completed`, which is read, never assumed (D-02). A
   failed, timed-out or closed newest record leaves the issue for staff. A Missing subtitles Fix that timed out
   is left out when a repair or another Fix names the issue too (2026-12-29, OP1559): nothing completes one, so it always
   times out and says nothing about the repair. One that failed or that staff closed still counts, until a later Missing
   subtitles Fix for the same target supersedes it; then only the later one is read. While one is open it
   still holds the resolve, and on its own it decides as before. **Staff close every report whose Seerr type is
   subtitles.** A repair of the file alone never resolves one, only a completed Missing subtitles Fix as the newest
   record would, and nothing completes a Missing subtitles Fix today. So the bridge never resolves such a report by
   itself. A Force Search on its own leaves no record with
   an end, so it never resolves anything; nor does a Missing subtitles Fix, which rests at `search_triggered`. One
   resolve per issue, ever: a report the reporter reopens stays with staff.
8. **The resolve** is the outcome note as a bridge comment, then `POST /api/v1/issue/{id}/resolved` (no body, as the
   UI sends), its answer read for status 2. The note names the tool that fixed it (ADR-112 C-02, the reply teaches the
   tool), for example "Fixed on haynesnetwork.com: Force Search found the stuck download for S02E06 and imported it.",
   and ends "If something still isn't right, use Reopen with Comment and staff will take a look." (Seerr's own button
   on a resolved issue). A note that posted before a failed resolve is found on the retry and not posted again.
9. **When the bridge runs:** after every `seerr-issues` sync (every 10 minutes, on a fresh mirror only), and after an
   issue webhook whose read changed the mirror, for that issue only, once the 202 is sent (Next.js `after`), so a new
   report gets its comment within seconds. The bridge's own comment comes back as a webhook and finds its row done.
   Each pass reads the bridge user first (`GET /api/v1/user/{id}`): missing, an admin, without MANAGE_ISSUES, or user 1,
   and nothing is written (`[seerr-bridge] bridge_user_invalid`). Every write sends `X-API-User`; the write client
   refuses user 1 before any call, and a CHECK refuses it in `seerr_issue_writes`.
10. **Delivery** (D-11): Seerr sends a comment to its reporter through its notification agents, and on 2026-10-13 only
    the webhook to this app is on (email and web push are off). A reporter sees the comment when they open the issue
    in Seerr. Q-12 asks whether to change that.
11. **Staff smoke test** (owner-authorized, 2026-10-13): `seerr-bridge.ts --smoke` creates one explicitly marked
    staff test on The Canterville Ghost (1986), Seerr media 10974 / TMDB 65465, as user 19. It checks exactly one
    bridge invitation, links a simulated Repair Request through the normal writer, checks that pending does not
    resolve and completed resolves once, then deletes only that fixture. It never changes a library file, download,
    Plex mark or notification setting. The initial marked report and the resolve note are distinct from the one
    invitation. Every test intent and result is kept through `setAppSetting` (actor null) in
    `seerr_issue_bridge_smoke`, with its permission audit in the same transaction; migration 0107 admits that key.
    A unique run marker, the stored issue id above 4, the matching media, reporter and creation time all guard
    cleanup. An ambiguous create is adopted by its marker, never blindly posted again. `--smoke-cleanup` resumes
    only the recorded fixture after an interruption. The normal bridge gains no general delete surface. The test
    mirror remains marked as removed and its audits survive; OC-052 excludes removed rows and this test marker,
    because a smoke test is not a real person's report.

### D-12 Working practice and the readiness judgment

**Admin guidance (2026-10-14, PLAN-077 P8 working practice).** The issues list links to Seerr, the Library and
PLAN-077. Staff open the report's self-service link and try the tools as a member would. If a tool fixes it, their
reply names that tool and links to the report. A hand fix records the missing capability and adds it to the plan.
The report URL can be opened directly or copied. This guidance adds no counters and does not declare readiness
or change the default; that remains the owner's judgment below.

**Owner clarification (2026-10-12), ADR-112:** "The gate is a judgment call, not a count. The intention is to keep building haynesnetwork.com until it can handle the kinds of problems people actually report, then steer users to fix things themselves instead of staff fixing them. Working practice: every new Seerr issue is worked through haynesnetwork.com's self-service tools first, as a user would. When a tool fixes it, the reply teaches the user that tool. When no tool can, staff fix it by hand and the missing capability is added to the plan. The owner decides when coverage is good enough to make self-service the default."

This replaces the counted gate of ADR-111 C-05 and the Q-04 ruling (a replay of Cases A, B and C, then 3 consecutive
Self-Served issues). Nothing in the app computes readiness.

- **Working practice.** Every new Seerr issue (and Helpdesk media ticket) is worked through haynesnetwork.com's
  self-service tools first, as a user would. The reply on the issue teaches the tool that fixed it (the D-10 comment and
  resolve line name it). When no tool can fix it, staff fix it by hand, mark the issue fixed by hand with a note, and add
  the missing capability to PLAN-077 (or a new plan) so the next report of that kind is self-serviceable.
- **What the app keeps** (lightweight, no scoring): the `/admin` Seerr issues list (issue, title, age, linked repairs,
  and the staff note), so an admin can see what is open and which tool fixed what. The linked repairs come from the app's
  own Repair Request, Fix and Force Search records, never from Seerr status (ADR-111 C-08).
- **What was dropped:** the nightly outcome classification (Self-Served, Staff-Assisted, Unfixable), the `outcome`
  column and `ticket_outcomes`, the streak, the digest line and the replay checklist. Q-09 (whether an Unfixable outcome
  restarts the count) is moot.
- **The rule.** The owner decides when coverage is good enough to make self-service the default. Until he says so, Seerr
  issue filing stays open and the comment offers the link as an invitation (D-10). When he decides, Q-05's ruling applies
  unchanged: filing stays open, every new issue gets the fix-it-yourself comment, and staff step in only after a
  self-service attempt has failed or when no remedy fits.

### D-13 Ops dependencies outside this repo

| Dependency | Where | Needed by |
|---|---|---|
| SABnzbd extracts obfuscated `.7z` posts | haynes-ops#3834 | D-07 rule 6, D-14 |
| All three Tautulli instances post play and stop to the webhook; the Playback Error trigger is added | Tautulli settings (each instance's API or UI) | D-09 (P1, 2026-10-12: all three post play, stop and Playback Error; HaynesTower through the LAN route) |
| The Seerr webhook sends issue types | Seerr settings (API) | D-10 (done 2026-10-13: types 204 to 4044, read back; PLAN-077 P3) |
| The Seerr bridge user exists | Seerr users (API or UI) | D-10 writes (done 2026-10-13: Seerr user 19, "haynesnetwork.com", MANAGE_ISSUES only; P7 decision 1) |
| Case A's hand-made release profile is retired | Sonarr | D-05 adoption |

### D-14 Phase 0: stop blocklisting releases SABnzbd failed to unpack (issue #887)

Sonarr's and Radarr's "Found archive file, might need to be extracted" leaves `bad_release` and becomes report-only,
with its own reason ("archive left unpacked"), in a DESIGN-046 amendment made with the fix. Like every D-10 ruling in
DESIGN-046, it moves items toward observation. After haynes-ops#3834 ships, a census of the message decides whether it
ever returns to an acting class. The 9 episodes still missing after the earlier removals are searched again by hand.
Shipped as DESIGN-046 D-26 (2026-10-12): the message classifies `unknown` with the reason "Archive left unpacked: …".

### D-15 Replacing a file on one episode (OpenProject #993)

> **Proposed replacement: D-16.** D-15 is the behavior until ADR-130 is Accepted and D-16's switch is on.

The target is the episode the viewer meant to watch. A Title Check flag can show a different episode that the
file's name points to. That episode supplies evidence and stays outside the replacement scope. The existing
Episode Re-map remains available when its destination is free and the viewer explicitly confirms the move.
Season Fix keeps its separate shift option on the season's first question.

For one on-disk Sonarr episode, "It's a different episode of this show" offers replacement or an intentional
move. When a current flag identifies a different file occupying the destination, it offers the same replacement
outcome as "Replace this episode's file" under "Something else". The viewer sees "Couldn't fix this episode"
and an explanation while no safe import is available. If a single move's destination is occupied when the
move is planned, the guide explains that the destination keeps its file. Title Check evidence is available independently of the
Episode Re-map switch. For generic "Something else", a separate issue is described only after the viewer chooses
to continue with a different issue. Both the preview and the legacy Fix writer refuse an explicit wrong-file
request and refuse "Something else" when a Title Check flag matches the file ID currently on the requested
episode. The wrong-file path validates the target belongs to the series and has a current file. A stale flag
is retired. The refused paths issue no new release search, Fix Request, blocklist, download or deletion. A
failure to check a known flag also refuses the legacy write.

Q-13 covers the held replacement. Sonarr's native upgrade deletes or recycles the old file and removes its
record before copying or moving the replacement. Its import handler can report failure after that point.
Both native upgrade and interactive ManualImport use this path. A plain approved release grab may therefore
leave a slot empty after import failure. See
[Sonarr's upgrade implementation](https://github.com/Sonarr/Sonarr/blob/v4.0.20.3012/src/NzbDrone.Core/MediaFiles/UpgradeMediaFileService.cs#L49-L73)
and [import handling](https://github.com/Sonarr/Sonarr/blob/v4.0.20.3012/src/NzbDrone.Core/MediaFiles/EpisodeImport/ImportApprovedEpisodes.cs#L139-L185).

A replacement path will need exact same-slot release and current-file evidence, the present download policy,
a verified way to retain or recover the current bytes if import fails, and completion tied to the actual
grab and the current on-disk file. A failed attempt must settle with the evidence that stopped it. No
library-file or downloader write, protocol change, extra retry, or janitor change is authorized by D-15.

**Amendment, 2026-12-29 (OpenProject #1559).** The observed search outcome of OP993 (DESIGN-005 D-09) covered only
"Something else". Ghosts (US) S06E03 was reported as the wrong version and then as not playing: Sonarr finished each
search without a download, the page kept saying "Searching", and the first Fix held the episode for 48 hours. The
same observation now covers every episode Fix that runs one EpisodeSearch: won't play, wrong version or quality,
wrong language and something else.

| How the search ended | What the viewer reads | Search again | The episode |
|---|---|---|---|
| Sonarr reported 0 downloads, or the search failed | The episode was not fixed, and what happened to the current file (nothing about a file when the episode had none) | Offered once the server has saved the end, because the Fix holds the episode until then | Free to report again at once |
| Sonarr did not confirm an outcome (no count and no grab found, no answer for 15 minutes, or a search left to Redownload Failed) | It is not confirmed; a new copy may still arrive, check back later | Not offered; "Ask staff" in its place | Held until its replacement arrives (below) or the 48-hour sweep. Staff can close it on `/admin/fixes`; the server also takes `fix.close` from the requester, but no page offers it to them |
| The row above, once the Fix is closed | After the sweep: nothing was confirmed in 48 hours. After a close by hand: it was closed before a new copy was confirmed. Both say to search or report again if the episode is still wrong | Offered | Free to report again |
| The search's own download failed | The replacement download failed | Not offered | Free to report again; the janitor may retry it once (DESIGN-046 D-24) |
| A download started, and no verified import in 48 hours | The new file could not be confirmed; check the episode first | Not offered | Free to report again (the sweep closed the Fix) |

**A held Fix still completes.** Sonarr's grab count can be lost (a web pod restart, a slow search, a stored command with
no message), so an unproved end says nothing about the download itself. On every sync a held Fix completes when all of
this is true: the episode's newest tracked download-folder import (a download client, file id and size on record) came
from a download that Sonarr's own grab history puts on this episode since the Fix was opened; a search made that grab
(`UserInvokedSearch`, or `Search` for the one Redownload Failed runs), not a person's interactive pick or the RSS feed;
and the imported file is the episode's current file, with the same size, added after the grab. Another search for the
same episode counts too, because its copy also replaced the reported file. Anything else leaves the Fix held, a file
already in the library included. The grab is not bound to the Fix when the count is missing: binding needs the check
that no other search ran in the same window, and Sonarr's live command list no longer shows that by then.

**A Language Replace whose grab got no clear answer** (a timeout, a dropped connection or a 5xx, as in P5) still sends
its fallback search, but "0 downloads" or a failed search then proves nothing: Sonarr may already hold the release. That
end is recorded as unproved, and the release the Fix tried to grab, matched by its name, may complete it.

**An ended action whose request is still open** (OP1559) never offers a button that can only be refused. With the
queue-aware Force Search on (`import_check`), "Search again" is refused while an open Fix or Repair Request holds the
episode, so the server answers `retryAllowed: false` with `askStaff: true` when an episode's Fix or Force Search ends
`nothing_found`, `stalled` or `failed` and such a request is open: on the episode, on its season or on the whole title.
A subtitle request holds nothing. The unproved ends in the table, and an observed download that is stuck, answer the
same. The sentence is "No new copy was found. Staff can take it from here.", or "No other copy was found. The current
file is still there. …" when that is known as the text is shown: the live episode list has the file, and the episode's
own open Fix holds it. A season or title request, or a Repair Request, leaves the file unmentioned. "Ask staff" opens a
prefilled ticket and looks like the small button it replaces. It stands in the place each surface already reserves for
the button (the live block's retry slot, the title page's action slot), so nothing moves (hard rule 9). A Release Pick
or a staff replacement that alone holds the episode keeps Force Search on the title page, because it can still add their
finished download (P4 decision 38). A search started from the title or by "Search again" in a Fix keeps its row while
the request holds the episode, for as long as the page is open; the row lets go when the request ends. A held answer is
read again about once a minute while the page is visible, so it lets go without a reload. When the search or Fix is not
known any more (`NOT_FOUND`) the row lets go too; on any other error it keeps its last answer and tries again a minute
later. An ended action that nothing holds is not read again. A search leaves no durable row (ADR-028), so after a reload
only an open Fix on that episode shows there. An end that is only waiting to be saved, a failed download the next sync
settles, seasons, movies and music are unchanged.

**On the title page** a held episode shows the sentence as text under its row, not only in the chip's tooltip. The line
comes with the page's load and keeps its space if the hold ends during the visit (hard rule 9).

The hold covers a second Fix. Force Search has no lock of its own (ADR-028: "Force Search stays lock-free"). With the
`import_check` remedy on, a Force Search on the held episode starts no second search: D-07 finds the open Fix and
answers "on its way" or sends the person to staff (P4 decision 38, `activeRequest`). With that remedy off, and for a
season or whole-show Force Search at any time, the search runs even though an episode in it is held. A season or show
search does leave out an episode with a copy in the queue (DESIGN-005 D-15, OP1563).

Two paths keep their own completion rules, because they do not end in the Fix's own search: a
Language Replace whose grab Sonarr accepted (D-08), and a wrong-content Fix (staff's Second-Copy Fix and Wrong-Content
Replace). A Fix is observed only when it recorded its search. As with "Something else", it completes only on a verified
import: its own search's download when that was recorded, otherwise the rule for a held Fix above. A copy a person grabs
by hand does not complete it. Season, movie and music Fixes are
unchanged. Nothing new is searched, downloaded or deleted, and Q-13 stays open.

**A copy already on its way (2026-12-29, OP1559).** Before any of the rules above, a Fix on one episode, whatever its
reason (subtitles aside), stops when a copy of that episode is in the download queue: nothing is written and the guide
says a new copy is on its way (DESIGN-005 D-15). A season Fix leaves such an episode out and fixes the rest (OP1563).

### D-16 One-press Fix for one episode: the Checked Swap (OpenProject #1562, Proposed)

**Status: Proposed.** Steps 1 (read-only), 2 (the engine), 3 (the button for an episode that has a file, off by its own setting `one_press_fix`)
and 8 (the Keep Mark) of the split are built, and decision 15 (the schedule and its alerts). The engine is staff only and off: the audited `episode_fix_engine` setting is off by default, and while it is off no run starts. No
write described here may run for a viewer until ADR-130 is Accepted, which waits for the owner's yes to the button. Until then
D-15 is the behavior. On 2026-12-30 the owner accepted the first supervised run and allowed a few staff-started repairs on the schedule (OP1562 note 16305).

**Off sends nothing forward:** no grab, no staging import, no exchange and no delete of an old file. An open run stays where it
is, both files stay, and it goes on when the switch is on again. Off does not stop what takes back or finishes a started step:

- a run with a Stop, or whose end is decided, takes its own download and copy out and ends;
- a grab that was sent is still looked for, because one recorded on the wrong episode would be imported by Sonarr;
- a half done exchange is completed or undone, and a run whose old file is deleted already is brought to its end.

A paused run's download stays hidden from Activity and the janitor. So nobody may forget it: turning the switch off prints the
paused runs with their download ids, `fix-show` marks them `PAUSED`, and the worker logs a warning for each on every pass. A
paused run does not end at its deadline; it does so once the switch is on again. A day after its deadline staff hear of it (`held`, decision 15).

**How staff run it.** `repair-guide.ts settings --fix-engine on`, then `fix-start --tvdb <id> --episode S06E03`. The sync mode
`episode-fix` does the work, one pass per call; `--max-steps=<n>` makes it a planned stop. `fix-show` prints a run, each call
it sent and its report, and `fix-stop` asks it to stop. Once the CronJob of decision 15 is installed, it takes every open run by itself, so `--max-steps` stops nothing unless the CronJob is suspended.

Owner ruling, direct to the coordinator, 2026-12-28 ET: "Users don't need choices they say fix and we need to figure it
out on the backed and fix the damn episode. If they want choices they can be things other than 'Fix'". This section
covers one Sonarr episode, on disk or missing. Movies, seasons, music and books keep the guide or dialog they have.

**The flow.**

1. The viewer presses Fix. The app records it and returns at once.
2. The server reads the evidence and names what is wrong (the diagnosis).
3. If another remedy fits better than a new file, it applies that. Otherwise it picks a release.
4. It downloads the release while the current file stays where it is. Sonarr is prevented from importing it.
5. It imports the download onto a spare episode of the same show, one with no file, and checks the file there. A show with
   no usable spare episode goes to staff before anything is downloaded, unless every episode of it has a file and the staging show is switched on (decision 16).
6. It exchanges the two files in Sonarr's records, has Sonarr look at the disk again, checks that the new one is in place,
   and only then deletes the old one.
7. If a check fails it deletes that copy, blocks it, and tries the next release, within the bound.
8. If nothing works, the current file is still there. Another download that somebody sent for can replace it, as on any day, and then the report says so. The viewer is told, and staff get a ticket. The evidence is in the run's report.

#### Decisions

**1. One tap, no confirm.** The press deletes nothing, and Fix is the green primary action, so hard rule 8's two-step
confirm (for destructive actions) does not fit. The row shows progress in the action slot's reserved space (hard rule
9). **Stop** is offered until the exchange starts; it removes our download without blocking it. A person who presses by
mistake loses nothing.

**2. The current file is the last thing touched.** After the exchange, and before the delete, the run does this in order:

1. It waits until no `ManualImport` is queued or running.
2. It sends `RescanSeries` for the show and waits until that has finished. Without it Sonarr answers from its records and
   does not see a file that someone replaced by hand.
3. It reads both sides in one step. The episode must hold the new file, with the exact size of the staged file. The Staging
   Episode must hold the old file, with the path and size the run recorded at the start.

Any difference means no delete. Re-linking gives a file a new id, so the id to delete is the one the Staging Episode holds
in that read. Comparing only the new file's path is not enough: in the proof another release had taken that path.

**3. The hold.** The release is grabbed with the same override body D-06 uses, but for the **Staging Episode** (P), not
for the episode being fixed (E). Sonarr records the grab against P. When the download finishes, its name still says E,
and Sonarr rejects it: "Episode was not found in the grabbed release". The rejection is worked out again from Sonarr's own
history every minute or so; it is not a stored state. It held through restarts, kills, disk scans, hidden file names and a
file named for P or for a third episode.

Right after the grab the run reads the history back. If the grab is not recorded on exactly P, it removes the download at
once, also when the call timed out and the grab turns up on E later. When Sonarr stopped between its download client and its
history, only the client and the queue show the download, under the release's name. Nothing holds such a download, so it is
removed as soon as it is seen. Two of them: neither is touched, and staff get both ids and read that either may still replace
the current file. Grabbing for E is never safe: Sonarr imports an equal release by itself and removes the old file first.

**The hold is not a lock.** It depends on the download id and on P's history, so some events get past it ("Bypasses that
remain", below). While a download is held, every pass of the worker checks:

- the same release name under another download id, in the queue or in the download client;
- any grab recorded on E or P, or anything new in the queue for either, a release of two episodes included;
- that P still exists in the series and still has no file;
- that E still holds the recorded file.

If one of these fails, the run ends without touching E. It removes only its own download, by its id. A second copy of the job
is left alone, because a person may have started it, and the ticket names it.

**When a download is gone.** An empty queue proves nothing: on the disposable Sonarr it was empty for 60 seconds after a start
and for 2 seconds after a grab. A download counts as gone only when the run's own removal was read back from Sonarr's queue
**and** the download client, or when neither of them listed it for 10 minutes. A read that fails starts the 10 minutes again.
**One that failed is gone at once:** when neither list has it and Sonarr's history has `downloadFailed` for exactly its id, from
after our grab, the next release is taken at that pass. Sonarr (Remove Failed is on for both SABnzbd clients) takes a failed job
out of the client within seconds, so the run almost never sees it in the queue. While either list still has the job, that record
counts for nothing, and so it does in a client this app cannot read.
The same rule holds for a grab whose outcome is unknown, with Sonarr's history as a third place to look. Until then the run
does not take the next release and does not end, also not after a Stop or its deadline. Sonarr takes a download out by itself
once it is staged, so a run that is stopped after that ends 10 minutes later. Its copy is removed from P first.

**Keep the hold short.** Staging starts on the first pass after the download has finished. A download still held 30 minutes
after it finished is removed and the run ends `not_fixed`.

**4. The Staging Episode.** P is an episode of the same series with no file. The choice follows the Season Re-map's
parking order (P4 decision 20): unmonitored first, then this season, specials, other seasons. Within each group an aired
episode comes before one with no date or a later date. Unmonitored first also matters because Sonarr can grab P's own
release for a monitored P. P is skipped when:

- it is in the queue or is used by another run, or an open Fix or repair covers it. One on a season covers every episode of the
  season, and one on the show every episode of the show. A Wrong-Content Replace covers every episode whose file it removes,
  not only the first, and a Fix that also searches for other missing episodes of the download it marked (DESIGN-005 D-15
  rule 5) covers those. Both are on the Fix's record from the start (`alsoReplaces`, `alsoSearches` on its `created` step),
  and such a Fix is refused in turn while a run holds one of them;
- it aired in the last day, or airs within 7 days;
- it is the episode the release or the file is named after;
- **someone is still waiting for its season in Seerr** (an unfinished request that includes the season; see Notifications);
- Sonarr's "unmonitor deleted episodes" setting is on and P is monitored.

A file that holds two episodes needs two spare episodes of one season, in the plan and in the census.

P is read again just before staging. One run per series is active at a time; others wait. With no usable P the run goes to
staff before anything is downloaded. It never borrows an episode of another real show (coordinator, 2026-12-29).

**5. Staging.** First the run records the download's exact size from Sonarr's manual-import view, and reads P again: it must
still have no file. Then one `ManualImport` with the download's id puts the file on P. Because P is empty, nothing is
replaced. The slow part, a copy that may cross file servers, happens here while E is untouched.

**The staged file must be exactly as large as the download.** If it is not, the run deletes it by the id read from P and
stages again. If the download is gone, it tries the next release. This check comes before every other one. A copy cut off by
a crash still reports the full runtime, the sound and the subtitles, because Sonarr reads them from the start of the file.
Running the import again does not repair it: Sonarr finds the target name taken, imports nothing and reports success. It then
queues a scan of its own, and that scan links the partial file. Until it has ended P reads empty, and the download stays in
the client (measured on the disposable Sonarr, run 013).

**An empty P proves nothing after an import of ours.** Whenever a staging import, an exchange or an undo was sent and P reads
empty while E has a file, the run has Sonarr scan the show, waits, and reads P again before it moves on or ends. It writes down what both sides
held after the scan, because the command reports success also when Sonarr skipped it.

After staging, Sonarr removes the job and its files from the download client, so P then holds the only copy of the new file.

**A command's status proves nothing.** Sonarr reported "completed, successful" for imports that failed. Every write in this
design is judged by reading the result back.

**6. The exchange. The episode has a file with the mark at every moment.** Two `ManualImport` commands, one file each (changed
2026-12-30, OP1562; it was one command with both files):

1. **the new file onto E**, with the Keep Mark (decision 14) as its quality. Its own quality is saved first;
2. **the old file onto P**, with its mark.

Both files are already in the series folder, so Sonarr only rewrites its records. No bytes move.

*Why this is safe wherever it stops.* Sonarr takes a command apart into single writes to its database. For a file it has already these are: delete its
record, take it off its episodes, write a new record, give each episode the new one. In command 1 that touches only the new file, until the last
write puts it on E **in place of** the old one. So, apart from the rest named below, E has the old file with its mark or the new file with its mark, and never none. Sonarr
imports nothing over either, and no scan puts another file on E. After command 1 the old file has no episode. It lies on the disk, a scan
or the housekeeping may drop its record, and nothing of Sonarr's deletes a file it has no record of. Command 2 needs no record: its entry was
saved before command 1.

*What was wrong before.* With both files in one command, one of them had no record in between, or the episode had no file. New file first: the rig lost
the old file (keep-013). Old file first: the same loss was left inside its first entry, and the rig showed it (keep-015).

**The order of what the run does,** after every wait and every restart:

| It finds | It does |
|---|---|
| E old, nothing sent | The last look below, then command 1 |
| E new, P empty | **Command 2, before anything else**, also after a stop, with the switch off, or after more than 24 hours. Command 1 is never sent again. Twice at most, then `needs_staff` |
| E new, P old | Decision 7 |
| E old, after command 1 was sent | It marks the old file again if it has no mark. Then command 1 once more, twice in all. Then it removes its own copy and takes the next release. Another download that may land there: `not_fixed` |
| E empty, or E has the id of a record that is gone | **A marked file goes there at once.** Command 1 once more. Then the way back: the old file onto E, with its mark, twice at most, **before** any scan of its own, which would put it there without the mark. After more than 24 hours only the way back. It waits only for what works on the show at that moment, not for Sonarr's schedule and not for downloads, and it does not read them. Then `needs_staff` |
| E empty, P old | The new file has gone. Command 1 once more, then `needs_staff`. The old file is the only one with a place, and moving it would take that away for a moment |
| Anything else, a half set pair of episodes included | `needs_staff`, and nothing more is sent. Every episode of such a pair has a file with the mark |

**The last look, right before command 1.** Everything is read in one go after the show is quiet, and any "no" sends nothing:

- E and P have the files the run recorded, by id, path and size;
- no scan, refresh, rename, import or housekeeping is queued or running for this show or for all shows;
- **Sonarr starts none of its own within 2 minutes, and none is overdue** (`GET /system/task`: `Housekeeping`, `RefreshSeries`, `RescanSeries`), by Sonarr's own clock (the
  `Date` of that answer), or ours when it gives none. 30 seconds after its own start Sonarr starts everything that is overdue, however late it is, so a look in those 30 seconds
  has to wait for it. A schedule that cannot be read sends nothing. Command 2 waits for this as well.
  **A list without `Housekeeping` or `RefreshSeries` counts as not read.** For a moment after its start Sonarr answers with an empty list, and then fills it task by task
  (rig, keep-021 and keep-024). **The commands are read after the schedule.** At its start Sonarr first puts the commands back that were queued when it stopped and then fills the schedule, both
  on one thread, so with a whole schedule such a scan is in the list. This was measured on 4.0.20.3012, in its trace log. It comes from the order in which Sonarr registers its
  classes, and its source does not fix that order, so **a new version of Sonarr needs that look again** (OPS-020 section 7). A slower rule that does not depend on it is not built: wait
  until `RefreshMonitoredDownloads`, which runs every minute, has run since Sonarr's start time (`GET /system/status`);
- **no download of a Fix for this file or episode is left**, in Sonarr's queue or in SABnzbd, by the rule for taking a mark off (decision 14). One that is
  there: `not_fixed`, the old file on E, and the mark stays. Left out are a job that Sonarr has imported, and one with that name from before every such grab;
- no other download in Sonarr's queue or history may land on E or P;
- **no download of this show is there that Sonarr may still import, for whatever episode.** When such an import finds its file name taken, Sonarr scans the show by itself, and it tries a
  blocked download again in every round. Left out are our own download, one that has failed or is ignored, and one that Sonarr has imported, for each episode of it. The run waits. When
  its 24 hours are over it ends `not_fixed`, names the download, and the old file is on E. One that has been stuck or stopped for more than a day already when the run chooses a release
  ends the run before anything is downloaded, by name. This rule holds only while E has the old file: never for command 2, the way back or a second send with E empty.

**Sonarr reads the name of each file as its own episodes** (`GET /parse`). A file without a record goes where its name says. On the rig an old file
that was named for episode X went to X in a scan when X had no file, a worse one or an equal one, and the next download for X deleted it. So
the run asks before the download, and again before command 1, for the new file too. When the name says another episode or none: `not_fixed`, and
staff rename the file first. Sonarr names its files itself, so this is for a file that was given to an episode by hand and never renamed.

**What a command did counts only when nothing works on the show any more,** and only by what both sides hold then. Sonarr reports success also when a
write failed.

**What is left open, and is a risk for the owner and the coordinator to judge.** Sonarr runs three commands beside an import: `RescanSeries`, `RefreshSeries` and
`Housekeeping`. Everything else that needs the disk waits (`CommandQueue`; tried on the rig). Each of the three drops a record without an episode, and
the new file's record is one for the moment between the last two writes of command 1. Then E has the id of nothing. The old file is lost when **all five** of
these come together:

1. one of the three does its clean-up in those few milliseconds of command 1. The run waits for those that run, are due or are overdue, and for every import that could start one. So it has to be
   one that is started after the last look by a person or by a tool with Sonarr's key (the list below);
2. **no command of ours follows.** That is the time from command 1 until the next command is sent, about 15 to 20 requests. The worker dies in it, or the pass ends in it.
   So the pass does not end there by itself: until E was read back with a file on it, neither the time limit nor `--max-steps` counts, and when Sonarr does not answer it asks again every
   9 seconds. It gives up 30 minutes after the last send, because the job has to end. In that time Sonarr has not answered or has not become quiet;
3. a finished copy that Sonarr can import onto E comes after the last look, and its name on the disk is the old file's;
4. Sonarr scans the show, which puts the old file back on E without its mark. It does that by itself when it finds that name taken;
5. no pass of the run comes before Sonarr's next round after that. It has a round every minute.

**Who can start one of the three in that moment** (read in the source, 4.0.20.3012). By itself Sonarr has its schedule and the scan after an import that finds a name taken, and the last look
waits for both. This app sends only `RescanSeries`, from this engine, one after the other. What is left is a person or a tool with the key: **Housekeeping or Update All, a refresh or a
scan of this show**, a change of **this show's series type** (that refreshes it), and System > Tasks. Adding a show, by a person, Seerr or an import list, and a refresh, a scan or an edit of another show do
no harm: the clean-up reads the records of its own show only. A refresh of all shows does. OPS-020 section 3 has the same list.

The rig showed all five together, without the engine (keep-017, "Inside the milliseconds") and with it (keep-020 and keep-025, `again_before`: the housekeeping forced into command 1, two workers killed, a
copy of the same name after it): the old file is gone. When Sonarr itself dies inside command 1 and then the worker, and no housekeeping comes, the file is kept (keep-019
`half_exchange_record_same`, keep-020 `half_exchange_episode_other`). No way was found to close it from outside. The new record always has a moment
without an episode, also when the command names a second episode, because Sonarr gives a record its episodes only after it is written. What limits
it: the last look, the worker's next read, and in a supervised run OPS-020 section 3.

**When a file is gone, the first line of the report says so.** At `needs_staff` and `superseded` the run reads the show's folder and the folders in it. When no file there has the old file's path and
size, the report begins with that: whether another file has its place, or where a file of exactly that size is, and that the way back is the safe copy. The same for the new file when the
run ends without it. When the folder cannot be read, or the file's own folder answers that it is empty, it says that nobody knows: a folder whose share is away looks empty.

**A scan that finds a file without a record makes the record anew, and the release group is lost** (rig, keep-020 `undo_killed`; the bytes are whole). The write that gives a file its own quality back could
set the group too, and the scene name, the indexer flags, the languages and the release type. Not built: nothing of the run depends on them.

**A file with two episodes** gets its two ids one after the other. Stopped in between, each episode has a file with the mark (rig, both commands). The run
leaves that to staff.

**What people see meanwhile.** Sonarr shows the mark's quality for both files, and Plex shows the new file under the spare episode's name, until the
delete and the rename. That is a few seconds when nothing holds the run up. A message of Sonarr about the import names the false quality too.

**For later, none of it loses a file or hides a loss:**

- a download that waits for weeks and does not count as stuck: each new press downloads again and waits its 24 hours again;
- the text about a file of unknown origin, when the old and the new file have the same size;
- "This run did not delete it", for a copy that an earlier attempt of the same run removed itself;
- the release group (above).

**A run that an older image has started** has both entries in one call. They are told apart by their episodes, and the run goes on by the table above.

The command **never carries a download id**: with one on the first entry, Sonarr treats the file as a new download and
deletes the old file. It names **every episode** of both files: with one of a pair left out, that episode ends with no file.
So the run reads first and never repeats a command blind.

**Before a repeat or an undo** the run waits until no `ManualImport` is queued or running. Sonarr compares these commands only
by file path, so an undo sent during the exchange is silently joined to it and never runs. A command that was queued when
Sonarr stopped runs after the restart.

**7. After the exchange,** in order: decision 2's wait, rescan and read; the last look for a download of a Fix, because the new file loses its
mark after the delete; delete the old file; give the new file its own quality back; rename it to E's
name, which is free only now; ask Bazarr for subtitles once; carry the release name into the Title Check and the run's record.
A failed rename loses nothing and is retried. The old release is then blocked, only when it was a single-episode grab
and only while Sonarr's own Redownload Failed is off (ADR-098). A pack is never blocked from here (D-09).

**What an ending says is read first.** `stopped` and `not_fixed` say that the current file is still there, so the run reads E
before it ends. Another file there, or none: it ends `superseded`, and staff are told. `completed` needs a last read that
shows the staged file's exact size on E; otherwise `needs_staff`. A download that Sonarr left in the client after the import
is removed before `completed`.

**A rival: another download for the episode** (OpenProject #1646). On a day without a Fix, Sonarr imports every finished download that it takes for an upgrade, and deletes the episode's file first. A Fix does not change that, except
while the Keep Mark is on. So the run looks for one in three places, because each has a gap: Sonarr's queue, its history, and **every download client this app reads**. A job that only a client knows is one that Sonarr has not
listed yet, for example right after Sonarr's start. It counts by its name: this show's title, and this episode, a range or a season with it, the whole show ("COMPLETE"), its date, its number through all seasons, or a part of a series without seasons ("Part 3", "3of8"), which Sonarr takes for season 1. What posters put in
front of the title does not matter. A year or a country in the name that is neither the show's nor, for a year, the episode's own makes it another show. A name that can be read both ways counts.
Sonarr's own word about a download comes before its name. Left out are our own downloads, failed ones, those that Sonarr has imported, those in its queue for another show, and jobs of a category that Sonarr does not take from that client.

- *Before the run does anything for the episode*, before each search, right before the mark and right before the grab: it waits, and ends after its 24 hours with what it waited for, as written down when the wait began. Before the
  diagnosis, and only there, one that Sonarr has had the time to list and does not list is left out: done for 10 minutes, all of them while Sonarr was up (its own start time; a Sonarr that gives none counts from the start of the run), or sent for by Sonarr 12 hours
  ago and still not done. Of the 2,053 grabs in Sonarr's history on 2027-01-02, 99 of 100 had ended after 6.6 hours and the longest normal one after 9.5 hours; three more stood still for 6 to 17 days. From the search on that one counts
  too: otherwise the run would load a whole copy, wait beside it until its time is over, and throw it away. A client that does not answer does not hold up a show that downloads with the other one, with one exception: the episode
  has an old grab without an end, a torrent for example, and Sonarr's health page says that it does not reach a client.
  **The cost:** the engine works on one run of a show at a time. So one stray job in SABnzbd with the name of an episode holds the whole show for 24 hours once somebody presses Fix on that episode, and a Fix of another episode that is
  pressed meanwhile can end as never begun. Staff take the job out (OPS-020 section 5).
- *Right before the exchange, and before the delete of the old file*, nothing is left out for its age either, and a client that does not answer counts like one that has something, unless Sonarr has switched it off. Before the exchange the
  run waits with the old file on the episode, and ends after its 24 hours. Before the delete it waits for at most 24 hours, and then staff have both files.

**It is asked by the episode, and only something that says so ends it.** A download counts until, for each episode of the file, one of these is there:

| What says that nothing of it can land on this episode any more | Example |
|---|---|
| Sonarr's history, in its last record of this download for this episode: imported | The other episodes of a season pack say nothing about this one. An end from before the same torrent was sent for again says nothing either |
| The same record says failed or ignored, **and** one of these: Sonarr's queue has the download as that too; or the record is 10 minutes old and the queue has not had the download since (`diagnosis.seen` keeps when it last did, and two minutes between the two do not count); or its job is gone from a client that has answered | Somebody took it out of the queue with the blocklist |
| Its job is gone from a client that this app reads and that has answered, 10 minutes after Sonarr sent for it at the earliest | SABnzbd after somebody removed the job there |
| This run took it out of the queue itself, and Sonarr said that it was done | A refused download that was in the way before the grab. Sonarr writes nothing in its history for that |

**"Failed" alone is not an end.** "Mark as failed" on Sonarr's *history* page writes that word for every episode of the download and adds it to the blocklist, and stops nothing: `FailedDownloadService.MarkAsFailed(historyId)` passes on no
tracked download, and without one `DownloadHistoryService` writes nothing. So Sonarr goes on with it, and imports it after its next start at the latest. The app's own callers of that endpoint (`fix-flow.ts`: the Fix of an episode or a
season, and the Language Replace) can do this to a pack that waits for an episode with an open Fix: another episode of the same pack is fixed, its file came from the pack, and the episode with the open Fix has a file, so it
is not counted as one that loses something. That a job still lies in the client is no sign either way: one that is blocked can lie there for good.

That Sonarr's queue does not list it says nothing. The queue is empty for about a minute after Sonarr's start, and loses a client's downloads after one read of that client that fails; its health page shows nothing of that for the first
five minutes. Nor does it say anything that the queue has a pack for its other episodes alone. Sonarr can hold a refused episode back for days and then import it.

Some downloads leave no such word: a torrent (this app cannot read qBittorrent) that somebody took out without the blocklist, or one that went to a client whose name has changed in Sonarr since. For those:

- what this run has seen waiting for the episode, in any of the three lists, is on its record (`diagnosis.seen`) and counts to the end of the run. After 24 hours staff have both files, and the report names it;
- one that the run has never seen counts for 12 hours after its grab. Without that limit one old grab would hold up every Fix of the episode for good. After that it counts for as long as Sonarr's health page says that Sonarr does not
  reach a client (`DownloadClientStatusCheck`, `DownloadClientCheck`), because then it could not list it either. That page can only hold a run up. It never ends a download.

An answer of SABnzbd counts only when it is one: it says 200 with a total of -1 and no jobs when it cannot read its own history. That is "no answer" for everything that reads it, the janitor included, which then does nothing in that run.

The engine asks this in one function (`whatMayLand`). What else it reads for other reasons, such as any download of the show whose import could start a scan, goes by the same last record by episode (`lastWords`). A test goes through every combination of
what the history says, what the queue lists and what the client answers, for files of one and of two episodes, against these sentences,
with where the word "failed" comes from and how old it is.

- *At the end of a run without a new copy* the mark comes off, and Sonarr can then import the rival. **The run does not prevent that, and says what it knows:**

| What is there | The report | "Still there" for staff and viewer |
|---|---|---|
| One on its way, or one that Sonarr refused while this run's mark was on the file | It names it: Sonarr will probably replace the current file with it | "For now"; the viewer reads only "We couldn't fix this one. We've told the staff." |
| One in Sonarr's queue that does not move: refused without this run's mark, paused, stalled, or matched to no episode | It names it: it is in the queue and does not move | Yes |
| One that Sonarr does not list, known by its name or by an old grab | It names it: it may be for this episode, and can replace the file if Sonarr takes it after all | Could not be told; the viewer as in the first line |
| One that no list has, and that nothing ends (above) | It names it: nobody can tell whether it is still there | Could not be told; the viewer as in the first line |
| A client that Sonarr uses did not answer, or Sonarr itself | It says so | Could not be told; the viewer as in the first line |

  Every report that says "still there" also names the clients nobody has looked into: silent ones, and those that Sonarr uses and this app has no key for (today qBittorrent). When the mark has to stay on, nothing can replace the
  file, and no rival is named.
- *A report says "did not delete it" only by the run's own record*, which has every delete before it is sent.
- *A run on the staging show* is stricter, because it deletes the last other copy: a job that was done long ago counts too, every client has to answer, and the safe copy stays (decision 16, "The rule for the last delete").

Sonarr was killed after every step of a run with a spare episode, and a finished rival that Sonarr did not know yet was put beside it (rig, 2027-01-01 and 02; a disposable Sonarr 4.0.20.3012, a real SABnzbd 5.2.0):

| Killed after step | With a rival, before this change | With a rival, now |
|---|---|---|
| 1. The diagnosis | Sonarr imports the rival at once, as without a Fix. The run ends `superseded`, with no ticket | The same |
| 2. The search, with the mark on | The current file stays. The run takes the refused rival out of the queue and completes | The same |
| 3 to 9. The grab, up to right before the exchange | The run ends, the mark comes off, and Sonarr imports the rival over the current file. **The report says "The current file is still there."** | The same end. **The report names the rival and says that Sonarr will probably replace the current file with it** |
| 10 to 12. The exchange, before the delete | Both files stay and the run waits. Staff remove the rival, and it completes | The same |
| 13 to 15. The delete | The rival comes after the delete and replaces the new file, as on any day after a Fix. The run ends with staff: the episode does not hold the new file | The same |

Without a rival all 15 stops ended as `completed`, with the new file as the only copy. Not run on the old code.

**What can still go wrong with a rival.** A further way is closed only if it needs no more than one unusual event beside the Fix itself (a restart, a client that does not answer, a download by somebody else, a person's click), or if the
episode can end **without a file**. What needs two or more at once and leaves the episode with the other download's copy is written down here and left as it is. That is where Sonarr leaves any episode on a day without a Fix, and the
recycle bin (Q-15) is the net for it.

| What it takes | What the viewer then has |
|---|---|
| A download that comes after the delete of the old file. Nothing unusual is needed | The other download's copy instead of the new one, as on any day after a Fix. The run ends with staff when it sees that, and as `completed` when it comes later |
| A torrent that Sonarr sent for more than 12 hours ago and that this run has never seen, **and** Sonarr does not list it at every look of the run, **and** Sonarr's health page is clean at every one. That page says nothing in the first minutes of an outage | The other copy |
| "Mark as failed" on the history page for a download that waits, **and** no look of the run while Sonarr's queue still has it after that, **and** more than 10 minutes in which Sonarr is away or cannot read that client | The other copy |
| Somebody adds a torrent by hand, so that Sonarr's history has no grab of it, **and** Sonarr cannot read its client at any look of the run. This app does not read qBittorrent, and nothing else knows of the torrent | The other copy |
| The run takes a refused download out of Sonarr's queue itself before the grab. Sonarr says that it is done, **and** its client, one that this app cannot read, keeps the job, **and** Sonarr lists it again only after the delete | The other copy |
| SABnzbd calls a job failed because the disk was full while it unpacked. Sonarr keeps that one in its queue as a warning. The run looks while Sonarr's queue is empty, so that only the client's "failed" is left to read, **and** after the delete somebody makes room and has SABnzbd try again | The other copy |

**8. What the check can and cannot say.** The Copy Check runs on P, before the exchange. It fails a copy when any of these is
true:

| Check | Fails when | What it proves |
|---|---|---|
| Whole copy | The size is not exactly the download's size (decision 5) | The copy is incomplete |
| Same file | Runtime equal to the second and **exactly** the same size as the current file, or as any other file of the show. In a show with many near-equal pairs, only the current file counts | It is very likely content we already have |
| Twin File, only when the current file's own name also says another episode | Runtime equal to the second and size within 4 KiB of the current file or of its Twin File | It is likely the same wrong content again |
| Runtime, only when the current file's own name also says another episode, or on a repeat press | Runtime within 1 second of the file being replaced or its Twin File. Skipped when 2 or more other files of the season, not counting the Twin File, are also within 1 second of it | Very likely the same content under a new name |
| Media | No audio, no video, or much shorter than the others. Specials have any length: they are not judged by it, and nothing is judged by theirs | It is broken, or not this episode |
| Length | It is far too long, by the rule under "Far too long" below; when the current file is a Namesake's, from 1.5 times the smaller of the two measures on. A hint, like the likeness checks: the release is not blocked in Sonarr for it | Another show of the same name, or several episodes in one file |
| Picture | Nothing but Dolby Vision is in it (Sonarr's `videoDynamicRangeType` is exactly `DV`). One exception, under "Dolby Vision only" below | Screens and players without Dolby Vision show it in green and purple, or not at all |
| Language | Every sound track has a language label and none is a language this file needs ("The language of a new copy" below). A track without a label (`und`, or a word that is no language code) means it could not be told: written down, not failed | People here could not follow it |
| Name | The release or file name names another episode (Title Evidence) | It is probably another episode |

A different size is not enough to pass a wrong-content case: Ghosts S06E03 and S06E01 had identical video and differed
by 2,408 bytes.

**A Twin File is a hint, never proof.** It is a pair of files of one show with the same runtime and sizes at most 4 KiB apart.
The first limit, 64 KiB, found 4,909 pairs and was far too loose. Even at 4 KiB, 506 pairs remain, and most are coincidence in
shows whose files have nearly one size. So the pair counts only when **each file has no other look-alike, and the show has at
most 5 such pairs** (a starting value; the three shows above have 32 or more). The app says "likely the same". Outside Cops, 97
of 103 pairs of exactly the same size also matched at two sampled points.

**A Twin File alone never rejects a new copy.** It needs the exact same size, or the diagnosis that the current file holds the
wrong content, which the file's own name has to say too. Any other look-alike is written in the run's record and the copy goes on.
So a twin starts a replacement and no more: a copy as long as the current file is turned away only when the name says so as well,
or on a repeat press. The cost is that the same wrong content at another size can pass the first time; the second press catches it.

**A release is blocked in Sonarr only on more than a likeness.** When the only failed checks are same file, Twin File, runtime or length,
the release is blocked only if the current file's own name says another episode. This app takes no release twice in 30 days either way.

**Runtime says nothing on many shows.** Sonarr gives a runtime in whole seconds, and a network show cuts every episode
to one length. Ghosts S06E01 to E04 are four files within 1.2 seconds of each other (about 1272.4, 1271.6, 1272.4 and
1271.2). Without the skip, the runtime test would reject every correct copy of that show. With it, only the same-file and Twin File
tests, the rule against the same group and quality, and the posted name protect such a show against the same wrong content
at another size. `fix-census` counts the files this is true for.

**No check here can prove that the picture is the right episode.** The app cannot see the video, and a posted name can
be wrong. If a mislabelled release is a different encode with a different runtime, it passes. So the final text asks the
viewer to play it, and a second press tries a different copy.

**9. The whole file is the unit.** A file that covers two episodes is replaced only by a release that covers exactly the
same episodes, with a P for the whole set. **The spare episodes for it have numbers that follow each other:** Sonarr names a file for
S00E03 and S00E08 "S00E03-E08", and reads that as six episodes (rig, keep-020). Without such spare ones the run ends with staff before anything is
downloaded. Season packs are never downloaded by a one-press Fix.

**10. A missing episode** uses the same path: stage on P, check, link to E, rename. There is no old file to exchange or
delete. The check for a changed E is then that E still has no file. With no other free episode in the series, it goes to
staff. (The direct import that loses the old file on an occupied episode has nothing to lose here, but it would also be
unchecked.)

**11. The client Sonarr chooses, and the job in it.** Sonarr has two SABnzbd clients: `SABnzbd`, with no tag, and `SABnzbd-Fast`,
with the tag `mediarequests`, which 502 of the 1,014 shows with files carry (2026-12-30). The app reads both: the owner allowed the
second key on 2026-12-30 ("Yes, add the key", OpenProject #1623). Until then a tagged show got no Fix.

*Sonarr's own choice, or no download* (coordinator, 2026-12-29). The tags on the shows are the owner's routing. So the engine
never moves a download to another client because it can read that one. It works out which client Sonarr itself would choose, as
Sonarr's source does (4.0.20.3012, `DownloadClientProvider`):

1. the clients that are switched on and take Usenet;
2. of those, the ones that share a tag with the show; when there are none, the ones with no tag;
3. of those, the lowest priority number. Two with the same number take turns. A client that Sonarr avoids after errors is
   passed over while another one is left;
4. an indexer can be set to a client of its own, which comes before 3.

A run goes on only when that gives **exactly one client, and it is one this app reads**: a SABnzbd at the host and port of
`SABNZBD_URL` or `SABNZBD_FAST_URL` (the cluster's short and long names count as the same host). Then the grab carries that client's id, which only
pins Sonarr's own choice. Otherwise nothing is sent, and staff read one plain reason. That is the case when:

- Sonarr would choose a client this app does not read, or has none for this show;
- two clients have the same priority;
- Sonarr is avoiding a client and there is more than one to choose from. Which one it avoids can be read only as text in its
  health check, so any such warning counts;
- the clients, the indexer or, with more than one to choose from, the health check cannot be read. When Sonarr does not answer
  at all, a run that has started waits, as everywhere else;
- the indexer of the release is set to another client.

*A client that is switched on but has invalid settings* (an empty host, a port of 0, a login with half its fields). Sonarr
skips it without a word when it chooses (`ProviderFactory`, `Settings.Validate()`), but still lists it as switched on, and
this app cannot run Sonarr's check. So here it counts as a client that Sonarr could choose. The error is always on the
careful side:

- the other client is the invalid one, and it would win by tag or priority: the run is refused, although Sonarr would have used
  ours. With the same priority the answer is "more than one client", so refused too. When ours wins anyway, nothing changes;
- ours is the invalid one: this app reads it with its own address and key, so it does not notice. The grab names it by id.
  Sonarr looks that id up among its valid clients only (`DownloadClientProvider.Get`), fails with an error and sends nothing,
  to no client. The run looks for the download for 10 minutes, calls the release never taken, tries the next one the same way,
  and in the end goes to staff. The current file is not touched.

Read in Sonarr's source, not tried.

The press, the plan (`fix-plan`), the start of a run and the last moment before the grab all ask this. A plan for such a show
runs no search and offers no release. `fix-census` counts the shows and files per answer.

*Which client a run looks in* (OpenProject #1623). The grab saves the client's address (`at`) with its id and name. From then on every
look and every removal goes to the client at that address:

- Whatever Sonarr's settings or the show's tags say by then. A run whose show lost its tag still finds its download.
- **Only there. The other client is never asked for this run's own download, so it can be down without any effect.** There is one
  exception: when Sonarr's own record names another client than the grab did, the download is taken back through Sonarr, as below.
- The next copy of the same run asks Sonarr again, and can go to the other client. The Keep Mark comes off only after every client that a
  grab of a run about this file named has answered.
- Without `SABNZBD_FAST_API_KEY` there is no second client, and everything is as before. A run that is open when the key is taken away
  waits, keeps both files and the mark, and says that the app has no key for that client, or that its address has changed. The app
  cannot tell the two apart: it only sees that none of its clients has the saved address.
- A grab without `at` is from an image before OP1623, which knew the first client only.

Before the grab, the client that is about to be named is asked for its jobs. When it does not answer, or its key is wrong, nothing is
sent, and the run waits. It ends at its deadline without needing that answer.

Someone else's download can be in either client. So right before the old file is deleted, a grab for this episode that neither Sonarr's
queue nor its last minutes explain is looked for in **both**. The delete waits when one of them does not answer.

`fix-plan` names the client and asks it once, so it shows whether the app's key works. Only the one-press Fix reads the second client: the
janitor, books and everything else keep the first.

Tests: describe `a show whose downloads go to the second SABnzbd`. With `FIX_TEST_CLIENTS=second` or `=first` every test of the engine runs with
both clients. The one that was not named then lists a job of the same name for each of ours, and fails the test when it is asked to remove one.

*The two installs* (both read live and read-only, 2026-12-30). They have the same version and the same settings in all that matters here:
the completed folder, which they share, the folder and script of `sonarrtv`, no duplicates (the second job fails), "abort" when it cannot be
completed, direct unpacking, and 150 GB that has to stay free. Each has its own incomplete folder, queue, history, and so its own duplicate check and ids.
In the shared completed folder a second job of the same name gets a folder with a number behind it. An episode is small beside the free space (92 TB for incomplete files, 71 TB for completed
ones). The nightly clean-up jobs of both only list (`DRY_RUN`), and switched on they would take failed jobs and folders without a job in the
incomplete folder, never a completed download.

*The grab itself* gets 30 seconds. Sonarr fetches the release from the indexer before it answers, and goes on with that when
nobody waits any more. Then the download is looked for, in the same pass until 2 minutes after the grab was sent, so one that
Sonarr passes on late is still found and held. It is not sent again meanwhile. With the 2 minutes that Sonarr's client gives a grab
elsewhere, a small download could be fetched and unpacked before anybody looked for it. A refusal that comes after the 30
seconds is not heard: the run goes on after the 10 minutes in which nothing showed the grab (**A refused grab** below).

*After the grab* Sonarr's record has to name that client, and that client has to list the job within 20 seconds. Otherwise
nothing we can watch holds the download, and it is taken back.

*Taking a download back.* Through Sonarr when Sonarr lists it. A download that nothing holds is looked for every 3 seconds
in the same pass, until 2 minutes after the client last listed it. A removal that took longer is followed by one more look, so
a job that Sonarr let go of is then removed in the client itself.

**A delete can be ignored.** SABnzbd does nothing with a delete while it verifies, repairs or unpacks a job, and answers with
success. Sonarr believes it and drops the job from its own list until its next round. So the answer counts for nothing. As
long as the client lists the job, the request is repeated to the end of the pass (30 minutes), and both lists are read after
each: every 15 seconds for a held download, every 6 for one that nothing holds. The second is a race. Sonarr imports such a
job in its first round after the unpacking, at most a minute later, and a round in those last seconds wins. A job that is
still there at the end of the pass is asked for again in the next one, a held one 10 minutes later. While Sonarr is away, one
that nothing holds is removed in the client.

The engine removes the job **in SABnzbd itself** when:

- **Sonarr answers, and neither its history has our grab nor its queue the job: at once.** The round that would list the job is
  the one that imports it, so nothing is gained by waiting for it. The job has to be proved ours as always: the only one of that
  name, and not there before the grab. When the history does not answer within 8 seconds, the next rule holds. Sonarr answers a
  grab only after it has written it down (0.01 seconds after SABnzbd took it, in 35 of 36 grabs on the rig; the other one was 4
  seconds late, right after a start, and was answered then). So only a grab that was never answered can be written down after we
  looked. Up to 3 seconds after SABnzbd listed it, it is still used. Later than that it is taken out: one download is lost, and the
  old file is not;
- nothing holds it, Sonarr wrote the grab down on the wrong episode, and has not listed it for 20 seconds;
- Sonarr is away after the grab. What it did not write down it imports the moment it is back, and SABnzbd obeys a delete only
  until it starts to unpack, so the job has to go before it is fetched. Sonarr is waited for **only while the job is certainly
  still downloading with a good part left, and for 10 minutes at most**: SABnzbd says `Downloading`, and what is left takes it
  at least another minute (plus the time Sonarr took to fail). For that a fifth of the whole job is taken off what is left,
  because repair blocks are counted and often never fetched, and the speed is what SABnzbd says or 25 MB a second, whichever is
  more. When any of it is unknown, or a stop was asked, the job goes after 10 seconds: a lost download is cheap, the old file
  is not. So a download of up to about 2 GB is never waited for. **Until the grab is proved
  to be held, one read of either is given up after 8 seconds, and all the reads of one look after 20**, second tries included:
  the usual three tries of 30 seconds are longer than that minute, and a small job is fetched in less. A look that is not done by
  then counts as no answer from Sonarr. A Sonarr that takes 5 seconds for each read stays within it. **The short limits end
  where there is nothing left to lose**, so that a Sonarr that is slow all the time does not keep a run open: when SABnzbd
  lists no single job that can be ours 2 minutes after the grab, a read gets 30 seconds, and when our removal was read back, as
  long as anywhere else. While SABnzbd does not
  answer either, both are asked on to the end of the pass, SABnzbd with twice the time after each failure, up to 30 seconds. Every
  look that fails starts the 10 minutes again after which a grab that nothing shows counts as never taken. **The same holds once
  the removal has begun:** a SABnzbd that restarts then is asked again every 3 seconds to the end of the pass. One refusal used to
  end the pass, and the job was left to a Sonarr that came back. **A download taken
  out because Sonarr did not answer is none of the three or the five, and the release may be taken again**: nothing is known
  against it. It is still one of the 8 releases of a press;
- it is held, the run is ending or taking another copy, and Sonarr has not listed it for 10 minutes. Sonarr reads only the 60
  newest finished jobs.

When a run ends and **neither** list shows its download, that counts as gone after one minute of looks a few seconds apart, if
Sonarr had recorded the grab, and the run ends in the same pass. SABnzbd is the client that would have to have the job, and it was
read each time. The minute starts with the first look of this ending, however long the download was missing before, and a read
that fails starts it again. Without a record of the grab it stays at 10 minutes, and so does a
download that vanishes while the run goes on.

Only a job proved to be ours is removed that way: Sonarr recorded its id for our grab, or it is **the only job with the exact
name of the release whose id was not in the list taken right before the grab**. Times do not count: the client has its own
clock, and whole seconds. More than one such job: not certain, so none is touched. Staff get both ids, and read that either may still replace the current
file when it finishes. The same list tells a
second copy of our release (decision 3) from a job that was there before. This is settled once, when the download is found, and
written down with the grab. The request names one id, never a list or a word such as `all`. Like every other write it
has an intent first (`remove_job`, with the proof), and both lists are read after it.

SABnzbd removes the files of an unfinished job, but **not the folder of a finished one**; Sonarr does that itself when the
removal goes through it. So a finished job removed directly leaves its folder on the downloads disk. The report and `fix-show`
name what SABnzbd names: the file itself when the folder holds one file, as for nearly every episode, else the folder.

**The app's own removal leaves nothing in SABnzbd's archive** (`archive=0`; coordinator, 2026-12-29). By default a delete in the
history only archives the job. With duplicate detection on (`no_dupes` 3, live), SABnzbd then fails the same release at once when
it is taken again, as "Duplicate NZB". Sonarr itself archives a completed job that it removes, and other
people's jobs stay too: such a release is refused when a run takes it, and the run goes to the next one. The reason then says that the
client refused it as a duplicate, that nothing is known against it, and that Sonarr put it on its blocklist, where staff can take
it off. The app does not write to the blocklist. **A release refused that way is no copy:** it counts for neither the three nor
the five, and not in "3 copies were tried". It is one of the 8, and stays out for 30 days, because the client would refuse it again.

**After such a removal the engine waits for the rounds of Sonarr's that can have seen the job**, and only then reads what the
episode holds: a round that read the client before the removal still imports it. Those are the `RefreshMonitoredDownloads` that
is running right after the removal, every import that is queued or running then (`ProcessMonitoredDownloads`, `ManualImport`,
`DownloadedEpisodesScan`), and the import that the refresh queues. A refresh queues it before it ends, or, when one is queued or
running already, leaves it to that one (`DownloadMonitoringService.Refresh`, `CommandQueueManager.Push`), so there is no moment
between them. A round that begins later does not find the job, so a Sonarr that is always busy does not keep the run waiting.
When the episode has the download by then, the run takes no other release. It ends `superseded` and says that it was this Fix's
own download. A stopped run waits the same way and says the same.

**A refused grab.** Sonarr answered with an error, and neither Sonarr nor the client shows a download. That says little about the
release: when an indexer is down or its limit is reached, it refuses every one. After a 4xx nothing was sent, so one look is
enough. After a 5xx something may have been, so it is looked for like a grab without an answer, for 10 minutes. What Sonarr
4.0.20.3012 answers (its source, and the rig, runs 035 to 039):

| At fault | Sonarr's answer | Counts as refused |
|---|---|---|
| The indexer: no longer has the release, is down, or its limit is reached | 409, "Getting release from indexer failed" | Yes |
| The indexer sends an error text, or nothing usable, in place of the .nzb | 500, "Invalid NZB: ...", or the error of the XML reader | Yes |
| The download client is away or answers with an error | 500. The message or the kind of the error names it ("Unable to connect to SABnzbd", `DownloadClientUnavailableException`) | No. The reason says so. The release stays out for 30 days, as before |
| The download client answers without an error, and gives no job id | 409, word for word as for the indexer | Yes: it cannot be told apart. Not seen with the live settings |

Of a 500 only the number and who was at fault are kept. Its text quotes the address of the download client with its API key.

What a run does then:

- a refused release stays out for the rest of the run, and not for a later press;
- after three refusals in a row the run waits an hour after the last one, tries one more, and waits an hour again after each
  further refusal. It searches nothing in that hour, and hears a stop. The 8 releases and the 24 hours stay, so a run that is
  refused each time ends after about 5 hours;
- **when a search finds nothing usable and the last grab was refused, the run waits until an hour after that refusal and searches
  once more** (coordinator, 2026-12-29). Sonarr leaves an indexer out of its searches after any failure but a 404: for 1 minute
  after the first, then 5, 15, 30 and 60 (`ProviderStatusServiceBase`, `EscalationBackOff`). With one usable indexer the first
  refusal used to end the run, "0 were found". This is done once in a run. The time is saved in the run's `diagnosis`
  (`searchAgainAt`) before the wait starts, so a lost worker neither forgets it nor searches again. A stop is heard at the next
  pass, and the 24 hours win. `fix-show` says until when. When the second search finds nothing either, the reason says that Sonarr
  or the indexer refused, and not that there is no other release;
- **Sonarr has forgotten the search** when it answers 404 with "Couldn't find requested release in cache, try searching again".
  It keeps what a search found in memory for 30 minutes, and not beyond a restart (`ReleaseController`). The indexer was not
  asked then. The run searches again at once and may take the same release. That is one of the 8, and neither counts as a refusal
  nor ends a row of them. Its other 404s are refusals;
- a grab without an answer keeps its rule: looked for, and never taken after 10 minutes. It ends a row of refusals;
- **the worker died with the grab**: it had written down that it would send it, and nothing after that, and nothing shows it for 10
  minutes. Then nothing is known against the release, so the run asks for it once more, and leaves it out after the second time. A
  later press may take it at once (2026-12-30, from rig case R8; before, it was out for 30 days). Each time is one of the 8. When the
  first download shows up after all beside the second, the run takes the second back, leaves the first to staff, and ends `not_fixed`.
  The old file stays, with its mark on.

When Sonarr imports our own download onto the episode before it could be removed, the run ends as `superseded`, and its reason
and report say that it was this Fix's own download, with its id. They never call it a change by someone else.

*A read that fails is never "gone".*

*What the engine sees in the client it did not name.* Someone else's jobs of the show can be there. The engine sees them through Sonarr's
queue, while that client is up and about a minute late, and once in the client itself, right before the old file is deleted. That covers a
download for the episode, a second copy of our release and a stuck download. It does not see a job there that Sonarr has imported or no
longer lists, or a Retry pressed there before Sonarr's next round (Sonarr may import it in that same round); the Keep Mark is what holds
those off. If our own download lands there all the same, it is removed through Sonarr. While Sonarr does not list it the run stays open,
because an empty queue can mean that the client is down.

**12. A run that does not end is named once.** A run that has not exchanged ends at its deadline also while the switch is off,
because what is left only takes things back. One that has exchanged finishes as before. When a run is still open an hour after
its deadline, its report says what it waits for, with the job's id, and staff are told once: a ticket for a viewer's run, the
sync job's log and `fix-show` for a run from the staff tool. That holds also for a run whose passes break off on an error of
this app: its report then names the error.

**13. No scan without the show's folder.** When Sonarr does not see the folder, its scan drops the record of every file of the
show. So the engine asks Sonarr what is in the folder right before every scan. Missing or empty: no scan, and the run waits.
A scan that takes longer than a pass stays open, and the next pass picks it up.
That pass knows the scan by Sonarr's end time against the worker's clock; when the two differ, the worst is one more scan.

**14. The Keep Mark (Proposed; built 2026-12-30, with the engine off).** Before the grab, the app sets the quality of E's file in Sonarr to the best entry of
that show's quality profile. Sonarr then refuses every automatic import onto E by itself, also of a download that nothing holds,
for as long as nobody looks. The mark comes off only when the run's download is proved gone. The run takes no release with "remux" in
its name, and none that Sonarr reads as that best entry. Comparison, steps, limits and proof:
"The gap while nobody looks". What the build does otherwise: "As built", there.

#### Measured live, 2026-12-29

Read-only, by the coordinator.

| Fact | Value |
|---|---|
| Series with files | 1,012 |
| With a spare episode (no file, did not air in the last day, does not air in the next 7) | 621, of which 546 have an unmonitored one |
| With none at all | 391 (103 of them continuing). Largest: Criminal Minds, 364 files |
| With a usable one, by decision 4's rules (Seerr was read) | 611 |
| With no usable one | 401, holding 7,894 of 66,728 episode files (12%). Under the first season rule it was 502 shows and 19% |
| Pairs of files with equal runtime and at most 64 KiB apart | 4,909. Outside Cops, 103 pairs have exactly the same size, and 97 of those also matched at two sampled points |
| Pairs with equal runtime and at most 4 KiB apart | 506. Cops has 157 of them, Diners, Drive-ins and Dives 52, Whose Line 32: coincidence in shows whose files have nearly one size |
| Ghosts (US) | 4 spare episodes, all monitored |
| Sonarr settings | Media info on. Recycle bin not set. Unmonitor deleted episodes off. Redownload Failed off |

#### A show with no usable spare episode

**Today** the run ends with staff **before anything is downloaded**. The viewer reads "We can't fix episodes of this show by
ourselves yet. Your current copy is still there. We've told the staff."

An earlier version of this design borrowed spare episodes from another show. That is **rejected** (coordinator, 2026-12-29):
it touches a show nobody complained about. It is out of the design, the planner and the census. Also rejected:

| Option | Why not |
|---|---|
| Import the download straight onto E | Proven to lose the old file. Sonarr deletes it first. A full disk, a stop during the copy, or a stray file at the target name then leaves E with nothing, a partial file or a stranger's file, and the old one is gone. The command still reports success |
| Grab for an episode of the same show that already has a file | The hold works, but the file still needs a place to be checked, and the only import left is the one above |
| Free a spare episode by re-linking another episode's file | A good episode loses its record, its side subtitles and its history for a repair of a different one |

**Decision 16: the staging show. APPROVED 2027-01-01 (Q-16), BUILT, OFF (OP1629, OP1646).** It has a switch of its own. While that is off the
rule above holds, as before. What was built, and where it differs from the proposal, is at the end of this decision ("As built").

*Who needs it.* On 2027-01-01 thirteen files with a picture in Dolby Vision only are left, in four shows: Our Flag Means Death S01E01, 2, 3, 5, 6, 7
and 9, Eyes of Wakanda S01E01, 3 and 4, Criminal Minds S16E01 and 3, and Parasyte: The Grey S01E01. In all four every episode that Sonarr knows has a
file, and none has a special. In the whole library about 7,963 files have no usable spare episode. The plain case, a show in which every episode
has a file, is 389 of 1,014 shows with 7,587 files; 288 of those shows with 5,158 files have ended, so most of them will never get a free episode
(library copy of 2026-12-30).

*Why it is hard.* Sonarr has two ways to put a file on an episode. A file that lies **inside the show's own folder** only changes records, and
nothing is deleted. A file from **anywhere else** counts as a new download: Sonarr deletes the episode's old file first and then moves the new one in
(`ManualImportService.cs` 495 and 548, `UpgradeMediaFileService.cs` 55-81). A spare episode brings the new copy into the folder without touching
E. Without one, either the old file is kept somewhere else first, or Sonarr deletes the only copy of it.

**The four ways compared.**

| | (a) A staging show in Sonarr (Q-16) | (b) Check the download in the client's folder | (c) Another episode of the same show | (d) Nothing, and a ticket |
|---|---|---|---|---|
| What Sonarr 4.0.20 does | A grab for an episode of **another** show holds like one for P: `MatchesGrabSpecification` compares episode ids, not shows. The old file is first **copied** to one episode of that show. The new copy is imported onto another one and read there, and only then put on E | Its list of a download's files has the size, quality, languages and objections, and **no length, sound tracks or kind of picture** (`ManualImportResource.cs` 17-38). Length counts only as "not a sample": over 10 minutes passes for a 50-minute episode (`DetectSample.cs` 101-145). So the app needs its own reader. Then only the import straight onto E is left | It cannot be given one. The API reads episodes and changes "monitored", nothing else (`EpisodeController.cs` 26-62). Episodes come from TheTVDB, and a refresh deletes what TheTVDB does not have (`RefreshEpisodeService.cs` 127). Somebody would have to add a false episode to TheTVDB, for everybody | Nothing |
| Can the old file be lost? | **No step loses it.** It is copied before anything is downloaded, and its bytes are on the staging show until the last step, whatever happens to E | **Yes, at the import.** It is deleted first, and the new file is then copied from the other file server. A stop or a full disk in those minutes: no old file (rig, 6b). Only Sonarr's recycle bin would keep it (Q-15), for some days | A real new episode is an ordinary spare one: no | No |
| What a viewer sees in Plex | The old file, then the new one. The episode has no file for the moment of a move on one server. The staging show is in no library. Nothing appears under another episode's name | The old file, then **no file for as long as the copy takes**, then the new one | As with any spare episode | The broken file |
| Left behind after a crash | The table below. At worst E is empty, with both files on the staging show | E empty or with a partial file, and the old one gone, or in the bin for staff | As today | Nothing |
| New write or setting | No Sonarr setting. One show, added once. The same calls as today, and two new uses: a file copied **out of** a show, and an import onto an episode that has a file. Hard rule 4 has to name both | The download folder mounted into the job, `ffprobe` in the image, the recycle bin switched on for all of Sonarr, and a way back from it | None | None |
| Size | Large: a second path through the engine, keeping one show out of the app's lists, the rig, one supervised run | Large, and it still deletes first | None. It happens by itself when a show gets a new episode: 101 of the 389 shows have not ended | None |

**Chosen: (a), and (d) until it is proven.** (b) answers the smaller question, whether the copy is good, and leaves the larger one open. (c) is
no choice that anybody can make. The 13 files wait meanwhile. Staff's `replace-run` is no way around it: it empties the episode before it downloads, and it drops watch marks (P4 decision 38).

**What changed since the candidate of 2026-12-29.** It asked for a hidden root folder on each of two file servers. Read on 2027-01-01: Sonarr has **one** root folder, on
`haynestower`, and all 1,014 shows with files are in it. The show also needs **no root folder**: Sonarr accepts a folder of its own for it, makes that folder at
the first import, and its health page says nothing about it (rig). A folder beside `TV Shows` is in none of Plex's libraries (all three servers read).

**What it is.** One real series from TheTVDB that nobody here has or wants, ended, with at least four episodes in a row in one season. Unmonitored, no
season folders, in a folder of its own beside `TV Shows`. Its S1 takes the new copy and its S2 the safe copy; a file with two episodes takes two of each. Its
episodes never hold anything but a run's own files. One run at a time uses it.

**The run, and a crash after each step.** "Nobody there" means that no worker comes for a long time.

| Step | Who has what then | Nobody there | The next pass |
|---|---|---|---|
| 1. **The safe copy, before anything is downloaded:** the old file onto S2, in Sonarr's copy mode. Read back: the exact size, and E unchanged | E: old. S2: old | E is an ordinary episode, and the old file stays on S2 whatever lands on E. A disk that is full here stops the run, and E is as it was | Goes on, or clears S2 |
| 2. Keep Mark on E. Grab for S1 | The same. The download is held | Held, and the mark refuses any other copy. What gets past both today (decision 3, "Bypasses that remain") replaces E, and no longer loses the old file | Goes on |
| 3. Import onto S1, exact size, the Copy Check. A bad copy is deleted from S1 | E: old. S2: old. S1: new | The same | Goes on, or takes the next release |
| 4. The last look (decision 6). Then S1's file onto E, in move mode | E: new. S2: old. **In between, E is empty for a moment** | An empty E stays empty, or Sonarr fills it with a copy of its own choice, unchecked. The old file is on S2, and the new one on S1 or on E | Reads E first. Empty: step 4 once more, then the way back: S2's file onto E, as a copy |
| 5. The Keep Mark on the new file, at once | E: new, with the mark. S2: old | Without the mark Sonarr can replace the new file by another equal copy (rig). The old one is still on S2 | Writes it |
| 6. A scan of both shows. One read: E has the new file, S2 the old one, S1 nothing, each with its size | The same | The same | Goes on. Another file on E: nothing is deleted, staff |
| 7. Delete the file on S2. The marks come off by decision 14 | E: new | As after any Fix | Done |

No step writes a watch mark, and nothing is asked of the viewer. A run that ends with E as it was clears S1 and S2. One that ends with anything else on E leaves the safe copy on S2, and its
report names it. No other such run starts until staff have cleared it. From step 1 on the old file
no longer depends on what happens to E, so the risk of decision 6, "What is left open", does not exist here.

**Tried on a throwaway Sonarr 4.0.20.3012, 2027-01-01** (the rig's Sonarr and stand-in SABnzbd, in a folder of its own; dummy files; the calls were sent by hand, not by
the engine):

| Tried | Seen |
|---|---|
| The hold for an episode of another show: two restarts, one of them a kill, each with 5 rounds, both scans and the housekeeping; a file inside named for nothing, for the staging show's episode or for another episode of E's show; a release name Sonarr cannot place | Held each time. E and every other episode untouched |
| The whole run | The copy's length and sound are read on S1. The safe copy changes nothing on E: same record, path and bytes. (Here it was made after step 3.) The new file is on E under its right name at once. After step 7 only the new file is left |
| Scans of both shows, the housekeeping and a refresh of the staging show right before step 4 | Nothing changes |
| Sonarr killed after each of the seven steps, then nobody there, and a finished copy of E that Sonarr has no record of | After steps 1 to 6 the old file is on S2 each time. The other copy got onto E where E had no mark (after steps 1 and 4), and was refused where it had one |
| No mark, and our download comes back in the client under a new id, which gets past the hold (1c) | Sonarr puts it on E unchecked. The old file is on S2 and goes back onto E |
| Sonarr killed inside step 4, 18 times | In 16 E had no file, in 2 the new one. Both files were there each time, and the old one went back onto E each time |
| A stranger's file at the new file's name | Sonarr deletes the old file and then refuses the new one. S1 and S2 are whole. The stranger is on E, and the same command once more puts the new file on |
| The staging show on another disk: full during the safe copy, full during step 4, killed in the middle of step 4 | E as before; E empty; E with a partial file, which Sonarr then replaced by the other copy. Both files on the staging show each time, and the next try works |
| A file with two episodes | Two episodes each on the staging show, and both episodes of E get the new file |

**What can still go wrong.**

- A copy that passes every check and is wrong: as with a spare episode (Q-15).
- Somebody deletes the staging show with its files while a run is between steps 4 and 7.
- Sonarr blocks a bad release for the show it was grabbed for, which is the staging show. Only the app's own record keeps the same release from being tried again for E.
- On one server the safe copy is a hard link, a second name for the same bytes. It survives every delete. It does not survive a tool that writes into the old file, or the loss of that server.
  Where no hard link can be made, Sonarr copies, which needs room for one more file and some minutes while E is untouched.
- Somebody asks for the staging show in Seerr, or TheTVDB removes it or its episodes. So a run first reads the show, its folder and its four episodes, and starts only when they are as set up and empty.

**What the app must leave out:** the show's events and files in the ledger, the library pages, Feed, Trash, the janitor, the Title Check and the census. Bazarr has to skip it. Sonarr's own
messages about it go to the same connections as today, for S1, S2 and E.

**Not checked by hand then:** the engine's own code on these steps and a real SABnzbd (both done since, below); hard links and the move on the live server over NFS, and with them how long E is empty;
what Plex does with Sonarr's request to scan a folder that no library has; what Seerr and Bazarr do with the show; whether someone who plays the episode is cut off. OPS-020 section 10 has the checks for these.

**Could it serve every show?** Yes, and nothing would then appear in Plex under a spare episode. But with a spare episode E always has a file. So it is
proposed only for shows without a usable one.

*Also tried, and not chosen: the staging show's folder **inside** the show's own folder.* Then the new file changes only records, and E always has a file. Sonarr allows it (rig). But that folder has to
be moved for every run, nobody can save the show in Sonarr meanwhile ("is an ancestor of an existing series"), and until the file is renamed one scan of the show undoes the exchange and puts the old file back
without its mark (rig). Three new dangers for one moment without a file.

##### Decision 16 as built (OP1646)

**When.** Only when **no episode of the show is without a file**, and the audited setting `fix_staging_show` is on. It names the show by its Sonarr id and its
TheTVDB id. Otherwise the plan and the run are those of a spare episode, or a ticket. The plan says it (`fix-plan`: "Every episode of this show has a file, so the copy would be checked on the staging
show"). A run keeps the kind of place it began with. It has no step of its own in the state machine: the show is taken when the diagnosis ends, the safe copy is made at the start of `choosing`, and the
exchange, the scan and the last delete are in `exchanging` and `cleaning`.

**Before each run** the show, its episodes, its records, its folder and the queue are read (`readStagingShow`). It has to be the named show, unmonitored, with no monitoring of
new seasons and no season folders, in a folder beside the library's and in none of Sonarr's root folders, with four episodes in a row, and empty in Sonarr and on the disk. If not, nothing is downloaded, and the
press is answered with "Try again later", as for a spare episode that is taken for now.

**One at a time.** An advisory lock, a check in the same transaction, and a unique index of the database on runs that use the show and have not
cleared it. A run that waits for another one has sent nothing. A run that ended and left something counts as using it, until staff have run `staging-clear`.

**Where it differs from the steps above, and why:**

| Step | As built | Why |
|---|---|---|
| Who gets it | Shows with no empty episode at all (389), not every show without a *usable* one (401) | It is what the owner was told. An empty episode that cannot be used now can be free later |
| 1. The safe copy | Read back twice: Sonarr's record and the file on the disk, each at the exact size. The disk is read again right before step 4 | Sonarr writes down the size it expects, also when the copy on the disk is short |
| 1. When it is made | **The first thing the run does after the diagnosis**, before the search for a release. The proposal had it right before the grab | The old file is not safe before it. Costs: below |
| 7. The delete | Only when nothing else waits for the episode ("The rule for the last delete", below). The same for the way back and for every run that ends without a new copy | Found on the rig: without it the old file was lost |
| 4. The exchange | Not sent when the old and the new file have exactly the same size. The run ends with E as it was | After it only the size tells them apart |
| 4. After a crash | The new file still on S1: sent once more. Not there: first a scan of E's show, because the file can lie at its place without a record. Then the way back. **While the disk cannot be read, nothing is sent and nothing counts** ("When the disk goes away", below). With both folders readable the way back is tried three times, 1 and 5 minutes apart. Then staff | A way back over a new file that is there would delete it |
| 4. E has part of a file, or somebody else's | Staff, with the safe copy kept. Nothing is sent over it | Nobody knows what it is |
| After the way back | The run ends as `not_fixed`. It does not try another release | One such moment is enough for one press |
| The end | S1 and S2 are read once more after the last delete. Anything left there is named, and holds the show back | So that the next run starts on an empty one |
| Three episodes or more in one file | The same, when the show has twice as many episodes in a row. If not, as without the staging show | The rule is one and the same for every count |

**The old file is safe from the safe copy on, not before.** Until that copy is read back, in Sonarr and on the disk, the old file is in the same place as on any day without a Fix: when Sonarr
has another download for the episode that it takes for an upgrade, it deletes the old file and imports that one. The run makes this window small and cannot close it. It reads Sonarr's queue and history and both
download clients before the diagnosis and once more right before it sends the copy, and waits while something is there for this show and this episode, for at most 24 hours. A client that does not answer counts as
something. What is left is a download that comes between that last read and the end of the copy. Then the run ends, and its report says that the old file is not on the episode any more.

*What the early copy costs.* A run that finds no release has made a copy and takes it away again. The show is taken from the end of the diagnosis, so also while the run waits in `choosing`: up to an hour after an
indexer refused releases, and at most its 24 hours. Other such runs wait for that long. On one server the copy is a hard link and takes no room.

**When the disk goes away at the exchange.** Sonarr deletes the old file on E and then cannot write the new one. Until 2027-01-02 the run sent two ways back within seconds, both failed, and it ended with staff and with E empty: 12 seconds
without the share were enough. Now, as long as E has no file:

- Before each try the run asks the disk, through Sonarr: can the folder of E's show be read, and does the safe copy lie in its folder? An empty answer counts only when the folder above it lists something, because a share that is away
  answers like an empty folder. While one of the two cannot be read, it sends nothing and waits. That is no try.
- Then the new file goes on once more, or, when that is gone, the old one from the safe copy. A way back that failed while a folder could not be read does not count. The pauses get longer: 1, 5, 15, 30, then 60 minutes.
- It goes on for **two days**, like every other wait of this step. Then it ends with staff.
- After **45 minutes** without a file staff hear of it, once, with the place of the safe copy: the run's report, one reply or ticket when a viewer pressed Fix, and the `overdue` line that the alert reads. The run goes on meanwhile.
- The safe copy is looked for on the disk, not in Sonarr's list. So the way back also works after somebody has removed the staging show from Sonarr and left its files.
- *The viewer reads* "Swapping it in.", and once nothing has happened for 10 minutes "This takes longer than usual. We're still on it." While Sonarr does not answer: "The library isn't answering right now. We'll finish this when it's back."
  None of them says that the current copy is still there: that sentence goes away with the exchange.

*With a spare episode this cannot happen.* Both files lie in the show's own folder there. For such a file Sonarr writes only its database (`ImportApprovedEpisodes`, 4.0.20.3012: no upgrade, no move and no delete for an existing file), and E changes
from one file to the other in that one write. A disk that goes away changes nothing on E: the new file does not get on, and the old one stays. Test: `never leaves the episode without a file when the disk goes away at the exchange`. Only a Sonarr that stops inside
that write can lose E's record there, and then both files are still in the show's folder, where Plex finds them. So that path keeps its two tries.

**What the run knows of the show's folder.** It writes the folder down when it takes the show (`staging_folder`). When the show has left Sonarr, `staging-clear` and the report look there, on the disk. A run that never asked for a copy
or a download has put nothing there, and frees the show by itself. An empty answer is taken for an empty folder only when the folder above it can be read.

**The rule for the last delete.** A run deletes the safe copy only when **E holds the file it should, and nothing else may still land on E**. The second half is the one question of decision 7 (`whatMayLand`), in its
strictest form, and there is no other version of it: the end of a run, the delete after the exchange and `staging-clear` all ask it. It is asked for each episode. First Sonarr's queue, its history and both download clients are read,
then E and the safe copy, in Sonarr **and on the disk**, and then the delete is sent. What was imported in between is on none of the lists and shows on E. In every other case, a client that does not answer included, **the safe copy
stays, the run ends with staff, and the report says why.** That covers another copy of the episode, the same release a second time, and a job that only the client knows.

- **What ends a download is written in decision 7:** for each episode, the last record in Sonarr's history, a job that is gone from a client that answered, or the run's own removal. An empty or shorter queue is no answer. Seen on the rig
  on 2027-01-02, with the code from before this rule: a pack with one episode imported and E refused, and then Sonarr started again, or SABnzbd silent for one round, or the same pack as a torrent and qBittorrent silent for one round. The
  run took the mark off and deleted the old file, and then Sonarr imported the pack over the new one. Neither file was left.
- *Right before the exchange* it is asked too, because that import makes Sonarr delete the old file on E. The run waits with the old file on E and on the staging show, and ends after its 24 hours.
- *At the end of a run without a new copy* it is asked twice: while the mark is still on the old file, and again after the mark is off, right before the delete. A yes is written down (`ending.keepsSafeCopy`) and is not taken back.
  The mark then comes off, so that the episode is not held for good. A client that does not answer is asked to the end of the pass, which is about a minute. While the run cannot even tell whether its own download is gone, it waits
  with the mark on, as with a spare episode.
- *After the exchange* the safe copy waits for at most 24 hours. Then the run ends with staff: the new, checked file is on E with its mark, and the safe copy is on the staging show.
- *`staging-clear`* asks the same, and names a download of a Fix that is there again. It refuses while something may land on E or a client does not answer, unless staff name the file they give up (`--give-up`), and then **every** file that it would delete has to be named.
  **When the show or the episode has left Sonarr,** nobody can say what E has. It then names the file and its size, and deletes it only when staff name it. When the staging show itself has left Sonarr, it names the run's own files in the folder, and a person removes them: without Sonarr's record it cannot. After that the staging show is free, and `--forget`, `--tvdb` and `fix-close` work again.
- A job in a client counts by its name when Sonarr does not list it: this show's title, and this episode, its season or a range with it. A name that says neither is no evidence, so a job like that is not seen.
- **After the delete** the Fix has nothing more to protect with. A download that comes later can replace the new file, as on any day.

**A file on S2 is the run's own** when it has the path and the size that were read back. Was it never read back, then only when it has exactly the size of the old file. A copy of ours that was cut off stays there for staff: nobody can
tell it from somebody else's file.

**A worker that stood still.** The lease is 5 minutes. The run reads its own clock right before every request that writes, and sends nothing when more than 4 minutes have gone by since it last had the lease confirmed: the pass ends,
and the next worker reads first. That leaves one case: a request that was already on its way, or a `ManualImport` that waits in Sonarr's own queue. The next worker sees the second and waits for it. What the first can do when it
arrives minutes late:

| Request | Late, after another worker has gone on |
|---|---|
| A delete (the new copy on S1, the safe copy, the old file on a spare episode) | It names one file by its id, which Sonarr does not use twice, so it can only take the file it was meant for. All that had to be true for that delete was read before it was sent. What came onto E since then, it does not know: the same as a download that comes right after the delete |
| The safe copy, `copy` onto S2 | A copy lies on the staging show. When the run is over, the show is not empty, no other run uses it, and staff clear it |
| The exchange, `move` from S1 onto E | The new file is not on S1 any more. Sonarr reads the file before it deletes anything, fails, and leaves E as it is (rig, 2027-01-02: sent once more after the end as `move`, `auto` and `copy`, three times `failed`, the file on E untouched) |
| The way back, `copy` from S2 onto E | It is only sent when the new file is gone, so E gets the old file again. After the safe copy is deleted it fails like the one above |

**The switch.** Off in the middle of a run, nothing goes forward: no copy, grab or exchange. Taking things back goes on, and the run ends at its 24 hours with E as it was. An exchange
that was sent is finished or taken back, with either switch off, because E can be empty. Only the delete of the safe copy waits for the switch.

**The show is no part of the library.** One place leaves it out: `SonarrClient` takes a `leaveOut` and drops the named show from its whole-library reads (shows, queue, history, wanted),
so the ledger, the library pages, Feed, Activity, Trash, the janitor, the Title Check and the census never get it. It does so from the moment it is named, before it is in Sonarr, and while the switch is off. Only the
engine's worker has the whole Sonarr. A test lists every other client, and why it may be without. It never was a choice for a spare episode: those come from the episode's own show.
A page of history can now be shorter than what was asked for, so the two loops that took a short page for the last one go by the total.

**Staff** have `staging-show` (reads; names it; the switch, which is refused while something is not right) and `staging-clear --run` (what it would delete, and with `--apply` the delete). That one takes only the files the run
put there, by path and exact size, and refuses while E has no file or something waits for it. Two calls are new uses of `ManualImport`; no new route of Sonarr's is used.

**An older image** does not know the path. For a run that uses the staging show the database refuses it the lease (`episode_fix_runs_lease_knows`), so that image never touches it. It may not take over any other run
either, because of decision 7, which comes in the same release: `fix-open --to` says no while a run is open or the engine is on (decision 15, `EPISODE_FIX_LAST_IMAGE_BEFORE`).

**If this happens:**

| What | Then. Tests in `episode-fix-staging-show.test.ts` |
|---|---|
| The worker stops before or after any write | The next pass reads and goes on. `of the worker before and after every write loses nothing, and the next pass finishes` |
| Sonarr stops inside step 4, and nobody comes | Both files are kept. `inside the exchange with nobody there leaves both files, ...` |
| Sonarr stops while the safe copy is made | E is as it was, and part of a copy is never taken for a whole one. `while the safe copy is made leaves the episode alone, ...` |
| The new file is gone while E is empty | The way back, also when Sonarr still lists the old file (it writes the delete down after it). Tests: describe `the way back from an empty episode` |
| The disk goes away while E is empty, for 12 seconds, 3 minutes, an hour or three days | "When the disk goes away at the exchange". Tests: describe `the disk goes away at the moment of the exchange` |
| The staging show leaves Sonarr before a safe copy is on record | The run ends as `not_fixed`. Nothing sent: the show is free. A copy asked for: staff look into the folder. Tests: describe `the staging show leaves Sonarr before a safe copy is on record` |
| Another download for the episode, at any moment | The rule above. Tests: describe `another download for the episode`; its first two stop the run after every step to the very end, with such a download and without |
| A size that is not the exact one, at any read | Nothing goes on from there. Tests: describe `a size that is not the exact one` |
| Somebody else's file on S1, S2, E or at the new file's name | It stays. Tests: describe `a file of somebody else` |
| The switch goes off in any state | As above. Tests: describe `the switch` |
| A second run, or one after a run that left something | Waits, or "Try again later". Tests: describe `one run at a time` |
| The show is not as set up, or leaves Sonarr | Tests: describe `the staging show is read before each run` |

**On the rig** (2027-01-01: the engine's own code and staff commands, a disposable Sonarr 4.0.20.3012, a real SABnzbd 5.2.0, generated files)**:**

- A whole run completes, for one episode and for two. Without a stop the episode had no file for 0.02 to 0.03 seconds on one disk.
- Sonarr killed inside step 4, 18 times, nine of them with the worker: both files were there at every kill. 15 runs completed. Three, each with another finished download for the
  episode beside it, ended with staff and with the safe copy kept.
- The new file gone while the episode is empty, a full disk, a stranger's file, the switch off in the middle, and the switch never on: each ended as the table above says.
- The first try of the way back found a fault, since fixed: Sonarr still listed a file that it had just deleted.
- All of it was run again on 2027-01-02 on the code with the early safe copy and the rule for the last delete, with the same results.

**Another download for the episode, on the rig** (2027-01-02, the engine's own code). Sonarr was killed after every single step of the run, 15 of them. Then nobody was there: Sonarr started again, looked at its queue, scanned both shows and did
its housekeeping. Then the worker went on to the end. Once with a finished download of somebody else for the same episode that Sonarr had no record of, put there after the kill, and once without.

| Killed after step | The old file, with such a download | Without |
|---|---|---|
| 1. The diagnosis | **Gone, the same as without a Fix.** Sonarr imported the other one before the run had sent anything. The report says that the old file is not on the episode any more | The Fix completes |
| 2, 3. The safe copy, sent and read back | On the staging show. Sonarr imported the other one onto the episode. Staff | Completes |
| 4. The search, with the mark on | Kept. Sonarr refuses the other one, the run takes it out of the queue and completes | Completes |
| 5 to 11. The grab, up to right before the exchange | On the staging show. The run ends with staff and names the other download, and after the mark is off Sonarr imports that one | Completes |
| 12, 13. The exchange, before the last delete | On the staging show, and the new one on the episode. The run waits. Once staff had removed the other download, it completed. The end of the 24 hours: a test with a clock of its own | Completes |
| 14, 15. The last delete | Deleted by the rule: the checked new file was on the episode and nothing waited. The other download came after that and replaced the new file, as on any day after a Fix. The run ended once as completed, and once with staff because the episode did not hold the new file | Completes |
| (No Fix at all, the same files) | Gone: Sonarr imports the other download and deletes the old file | |

The same rig had shown on 2027-01-01 that the first version lost the old file in steps 5 to 11: it took the mark off and deleted the safe copy, and then Sonarr imported the other download.

#### Notifications

What one run makes Sonarr send, read from `Notifications/NotificationService.cs`:

| Step | Event | About |
|---|---|---|
| Grab | On Grab | P |
| Download finished and held | Manual Interaction Required, if on | E |
| Staging | On Import, and On Import Complete | On Import names P. On Import Complete names E, because Sonarr names it by the download's title |
| Exchange | On Episode File Delete, twice, with reason "manual override". No import event, because nothing is a new download | P and E |
| Delete the old file, rename the new one | On Episode File Delete, On Rename | P, then E |

Sonarr's Plex connection turns these into a scan of the show's folder. So Plex can list P for as long as a file named for
P exists, Tautulli can post it as recently added, and the app's Feed can repeat that.

What the run does about it:

1. **P is never in a season that someone is still waiting for in Seerr.** This replaces "P never completes its season". The
   reason, from Seerr 3.5.0's source: Seerr scans Plex every 5 minutes. When a season's episodes are all there, it marks the
   season available, completes the request, and tells the requester "now available". That happens once and cannot be taken
   back. But it needs an unfinished request that includes that season.
   - With no such request, completing a season for a minute changes one thing: Seerr can go on showing "Available" for a season
     that misses an episode, because it never lowers that mark. Nobody loses the chance to ask for it: Seerr already refuses a
     new request for a season that is partly there. That is not worth sending a show to staff.
   - The rule looks at the request, not at how many episodes are missing, because Seerr counts by TMDB and Sonarr by TVDB.
   - Specials need no rule of their own. A request includes them only when Seerr's special-episodes setting is on.
   - Finished means declined or completed. If Seerr cannot be read, the old rule applies: P must not complete its season.
   - **It counts as not read for one show** when a request for it does not say which seasons, when a request has no TVDB number and
     may be for it, when someone asked for a season Sonarr does not have, and for an anime show with an open request (Seerr and
     Sonarr often number those seasons differently). The plan says which.
2. **Specials, unmonitored and already aired episodes first.** An episode that has not aired is the last choice.
3. **No waiting while P is filled.** Staging, check, exchange, delete and rename run in one pass of the worker. The time P
   is filled is then the copy itself plus seconds, not several worker intervals.
4. **The app's Feed drops** a Tautulli "recently added" event for an episode that is, or in the last hour was, a run's P.
   Tautulli's webhook has no season or episode numbers, only text, so this needs a change there or a rule on the text. It is part of step 3
   and **required before a viewer gets the button**.
5. Any other Sonarr connection that messages people directly cannot be filtered per episode from here. `fix-census` lists
   the connections and which events each one takes, without their settings. If one of them messages people, the
   coordinator decides before step 3 of the split.

What remains: for a minute or so Plex can show P as a new episode, and a Plex client may keep it in Recently Added until
the next scan.

#### Diagnosis

Evidence is read once per run, in this order. The first match picks the remedy.

| # | Evidence | What it proves | Remedy |
|---|---|---|---|
| 0 | The files of the whole show | Nearly all of them belong to another show ("Another show of the same name" below) | Staff. No single episode is replaced |
| 1 | Queue and import state, pending releases included | Something is already coming, or has finished and is stuck | Downloading, or accepted and held by Sonarr (`delay`, `downloadClientUnavailable`): wait for it, start nothing, then diagnose again. Found, and its download has stopped (paused, or stalled in the client): staff, and nothing is started or removed, because waiting does not end that. The states and which one wins are the shared list in `queue-state.ts`. Finished and stuck on a missing episode: the Import Check (D-07). Finished and stuck behind a file: remove it from the queue without blocking; it counts as tried, so it is not chosen again for 30 days. Only when **every** record of that download, in the whole queue, is an episode of this file. A record with no episode, or a download that also holds others: staff, and it is not touched |
| 2 | A running season, show or episode search | Sonarr may grab this episode any moment | Wait until it finishes, then row 1 again |
| 3 | Fixes in the last 30 days | What was tried, and that it did not satisfy | Exclude those releases. A repeat press skips rows 7 and 8 and replaces the file. A Fix that is still open is not an earlier try. A Fix of the whole season is listed, and does not make this a repeat press, because it may not have changed this file |
| 4 | No file | Missing | Get one |
| 5 | Twin File in the same show | Two episodes likely hold the same content. Not which one is wrong | The press and Title Evidence decide. This name agrees and the twin's disagrees: note the twin for staff and continue down the table. Every other case: replace, because the viewer pressed Fix on this one |
| 6 | Title Evidence (D-05), or no audio, no video, or an impossible runtime | The name points to another episode, or the file is broken | Replace. A new copy must be named for this episode when it was wrong content. A different episode number in the name is written down and decides nothing, because shows are posted under other numberings too. A file much shorter than the others of its season is called that, not broken; specials are not judged by length. One far longer than the show's others and than Sonarr's own minutes ("Far too long" below): replace, and the new copy must be named for this episode. The same, from 1.5 times on, for one that is as long as the same episode of a Namesake ("Another show of the same name" below) |
| 7 | Audio languages against the original language | The default track is a dub, or the wanted audio is absent | English (or else the original) is in the file: the Audio Preference, by the household rule (ADR-115). Not in the file: replace. Which language the new copy needs, here and in every other row that replaces, is under "The language of a new copy" below. A sound track without a language label (`und`): could not be told, so nothing is missing and nothing is said about which plays first |
| 7a | Sonarr's word for the picture is exactly `DV` | Dolby Vision with nothing to fall back on | Replace. It comes after missing audio, which the new copy needs as well, and before a sound track or subtitles that are only a guess |
| 8 | Subtitles | Foreign audio and no English subtitles, inside or beside the file | One Bazarr search, checked again after 15 minutes. Nothing found: replace |
| 9 | Playback errors | Someone's play failed. The stored events name the show, not the episode, and a failed play can be the device or the server | Never decides alone. Recorded, and shown to staff |
| 10 | Nothing found | Only that a person says it is wrong | Replace with a different release |

**Zero downloaded does not mean nothing is coming.** When the download client cannot be reached, Sonarr keeps an accepted
release as pending, reports 0 downloaded, and grabs it by itself later. It would then import it onto E without our check.
Pending releases are in the same `/queue` read, with that status and no tracked download. So the plan and the engine
read the queue before they start, and again before they call any search or grab empty.

**The cutoff is not a condition here.** Only 894 of 66,728 episode files (1.3%) meet both of Sonarr's cutoffs (live count,
2026-12-29), so "already as good as the library wants" explains almost nothing. A search over a file fails mainly because an
equal copy is not an upgrade, and "Propers and Repacks" is set to "Do not Prefer", so a repack is not one either. That
is why the release list is judged as if the current file were gone.

Row 10 is the coordinator's default, kept. A viewer who presses Fix knows something the server cannot read, such as wrong
pictures, bad sound or a cut ending. A different release is the only remedy that covers all of them, and the current
file is kept until the new one is in. The cost of a needless press is one download. Two limits stop it from churning: a
release that was downloaded is never tried twice in 30 days, and an episode gets at most 5 downloads in 30 days.

When row 6 names an episode that has no file, the old file may be the only copy of that episode. Step 5 of the split
moves it there instead of deleting it. Until then such a run ends with staff before anything is downloaded.

#### Choosing the release

The list is D-09's: Sonarr's own decisions with the current file ignored (P1 decision 2). A release is dropped when it is:

- the current release, or the same group and quality as it (D-09 decision 4). That includes that group's own repack, which could be the very
  correction the episode needs. Left as it is, because it costs a repair and no file;
- already tried for this episode in 30 days, by normalized name or guid. One that Sonarr or the indexer refused only for the rest
  of that run (decision 11);
- a season pack, or a release that covers other episodes;
- on D-06's hard-refusal list;
- a torrent, or without a stated protocol. **Usenet only for now**: a torrent keeps its id, goes on seeding, and may be linked
  instead of copied, and the proof covered none of that. `fix-plan` lists these as dropped, with this reason;
- one that says Dolby Vision only, when the current file is that already or may well be right ("Dolby Vision only" below);
- too big for an episode of this length ("Far too long" below). A year in the name that is not this show's is on D-06's hard-refusal list;
- named for another episode, or ambiguous (Title Evidence). For wrong content the name must agree, not just be silent;
- in another language only ("The language of a new copy" below).

The rest are ordered by: Dolby Vision only last; before it one that Sonarr lists only in the show's own language when that is not enough, and before that an
upscale (both under "The language of a new copy" below); a name that confirms the episode before one that is silent; one that clearly has the language before one
that does not say; another release group before one
without a group in its name (that one is not known, and not another), and that before the current file's own group; then Sonarr's own order. So first a
confirmed name of another group, then a confirmed name of the same group, then the silent names. The group counts since 2026-12-30: the file of
Daniel Tiger's Neighborhood S01E01-02 has exactly the right name and holds another show, so its group may have posted that wrongly again. It does not count
for a broken or much shorter file, Dolby Vision only and missing audio: those are faults of the encode or the sound, and say nothing about a group.

**What the run removes from the queue first does not count against a release.** Sonarr refuses everything that is no better than what
its queue holds, a failed download included. So with one failed download of the episode in the queue, all 225 listed releases of Harry
Potter S01E01 were refused and nothing could be chosen (2026-12-30). When the diagnosis says that the queue is cleared first, the
"release in queue" refusals are ignored.

When nothing is left, the end of the run says how many releases say remux or have the best quality, how many say Dolby Vision without HDR,
how many are too big for the length, how many are in another language only, and how many have this episode's title but a quality, score or number that Sonarr does not take by itself. The last
ones a person can use: change the show's quality profile, or take one by hand. An on-disk episode takes only releases Sonarr would take if the episode were empty. A missing episode may fall
back to D-06's overridable rows, under the owner's Q-01 limits, with the server choosing.

| Bound (starting values, revisited from the run records) | Value |
|---|---|
| Downloads per press | 3, without those the client refused as a duplicate |
| Downloads per episode in 30 days | 5, counted the same way |
| Releases per press, those that were never downloaded included | 8 |
| Refused grabs in a row | 3, then one an hour (decision 11) |
| A search that finds nothing after a refused grab | One more, an hour after the refusal, once in a run |
| Time per press | 24 hours |
| A download with no progress | 6 hours, then the next release |
| Hourly budget | One unit per press, as today; live release searches keep D-06's limit and wait for it |

A failed check blocks that release (its grab is marked failed), except when it only looks like a file we have (decision 8). The app does
not block a download that failed to unpack (D-14). Sonarr itself blocks every download that it records as failed.

#### Two causes that were missed (OP1625, 2026-12-30)

Three real reports about which `fix-plan` said "nothing found". All numbers are from the whole library that day: 1,014 shows, 66,754 files.

**Dolby Vision only.** Harry Potter (2026) S01E01, "File is unplayable". Sonarr says it itself: `DV`, where a file with a fallback is
`DV HDR10` or `DV HDR10Plus`. 30 files in 16 shows are like that, all WEBDL-2160p.

- *In a name.* From the web, with DV, DoVi or Dolby Vision and no HDR, PQ or HLG. All 28 of those files with a known release name read
  like that, and so do 11 files that have a fallback. Hulu is left out: its 90 files that say only DV all have HDR10+. A disc always has HDR10.
  Sonarr's own list does not help: its score prefers HDR a little and refuses nothing for this.
- *In place of a file that is so itself:* never chosen, and never let through.
- *In place of a file with nothing known to be wrong* ("nothing found"): neither. That file plays on every screen, and this one would not.
  The same when only a Twin File hints that it holds another episode: a hint is not enough for this.
- *In place of a broken file, another show or the wrong language:* last in the order. Its picture then passes the Copy Check only if its name
  said so, because such a release was asked for only when nothing else was left. One that did not say so is turned away.
- *A picture Sonarr could not read* is a note on the copy. For this cause it is a failed check: the copy may have the very same fault, and as all
  but one of the 66,754 files have the word, another release will too.

**Far too long.** Franklin (1997) S01E01, E02, E03 and E07, "Some episodes are not franklin": they are Apple's drama Franklin (2024), 49 to 60
minutes, where the cartoon has 12 to 23. A file is far too long when it is longer than **2.05 times both** Sonarr's minutes for its episodes
and the middle length of the show's other files, for each episode in the file. For the first and the last two episodes of a season, and where Sonarr names a finale,
it is 2.5 times. Never a special, never with fewer than 3 other files, never where Sonarr has no minutes.

| Rule | Files it names |
|---|---|
| Both, above 2 times | 218: many are ordinary double files |
| Both, above 2.05 | 157, of which 25 are Survivor finales |
| **Both, above 2.05, and 2.5 at the edges of a season** | **127 in 29 shows** |
| Both, above 2.5 | 91; misses Franklin E02 and E07 |
| Sonarr's minutes alone | Hundreds more, wrong: shows whose minutes in Sonarr are wrong |
| Both, with the length that a quarter of the show's files stay below in place of the middle one | 85 more, nearly all wrong |

Judged by name and length, not by watching: about 49 of the 127 hold another show (One Piece 13, Avatar: The Last Airbender 13, Wheel of
Fortune 14, Franklin 4, Ranma ½ (2024) 4, The Simpsons 1). About 60 hold several episodes or are broken (Peppa Pig 43, Skins 5, one Twin
Peaks file of 12 hours). **About 18 are likely right and only long** (Survivor 3, SpongeBob SquarePants, The Office S07E24, Phineas and Ferb S02E22).

- *What a wrong guess costs.* The diagnosis changes nothing by itself: a person pressed Fix, and the file would be replaced anyway. But for those
  18 the Copy Check turns every right copy away, and then a release with half of the episode in it would pass and take the place of the right file. So when a
  file is far too long, and a copy fails for its length too, the run ends there: the old file stays, and staff are told that the
  episode may really be that long, so they play the file before they look for another. That copy may have other faults too (OP1615, 2026-12-31): on a repeat press the right
  copy can also be as long as the last one, and a right copy can have a Dolby Vision picture only. It does not count when its name says another episode or it is exactly a file
  that the show has, because then it holds something else. The price is that a second copy of the wrong show ends a run
  that might have found the right one after it. A new press within 30 days ends the same way, without a download. Two gaps are left: when the first copy is the half one,
  nothing here can tell it from the cartoon in place of the drama, and it is taken; and a first copy that is the current file again proves nothing, so the
  run goes on after it. For Franklin the first release that is taken is the short cartoon, so its repair does not end early. The episode's own title
  in the name is no excuse for a length: 3 of the 127 have it, and none of those looks right.
- *Shows whose files are mostly wrong* cannot be told from shows whose minutes in Sonarr are wrong. The plan then says that it could not
  tell, from exactly half of the files on.
- *Sonarr's own parsing.* It reads "Franklin 2024" from the name, and still files the release under the cartoon, because the indexer sends the
  cartoon's TVDB number with it. It refuses none of them, and it has no largest size for any HD quality. So the year is checked here (D-06), and the size too.
- *A size that cannot be this length:* a release of more than 470 MB a minute at 2160p, 230 at 1080p and 175 below that. The minutes are the longer of Sonarr's
  and what the show's own files have. The indexer gives the size of the posting, which is larger than the file in it: 14% in the middle and 24% for nine in
  ten, over 16,273 of Sonarr's own grabs. So the line is drawn on postings: of 13,010 that Sonarr imported at 1080p and 2160p, away from the edges of a season, 18
  are above it, and 16 of those were posted at more than 1.3 times their file. Below 1080p there are few grabs (128, none above 82), so that line is
  the largest in the library, 140, and a quarter. The size is not judged where a long episode is ordinary (specials, the first
  and the last two episodes of a season, a finale), nor with fewer than 3 other files, where Sonarr's minutes may be wrong and nothing says so. Blu-rays are not
  judged. It misses small encodes: iVy's copy of the drama has 46 to 85. The name and the length after the download are the real checks; this one saves a download.

**Another show under the right name.** Daniel Tiger's Neighborhood S01E01-02 is Wild Kratts. Nothing that Sonarr knows shows it, so it stays
"nothing found". What helps is the choice: a confirmed name of another group first, never the same release, never that group's same quality.

**Going back to an older image.** v0.136.0 and v0.137.0 can take over a run of this one. If that happens while a copy that is far too long is being turned away,
they block that one release for the show in Sonarr, because they do not know this check as a hint, and they go on with the next release. Take the release
off Sonarr's blocklist if it was right. Better: let the open runs end first (`fix-open` lists them).

**Left as it was.** A release of a show with a similar name that the indexer files under this one ("Frankly" for Franklin) is only stopped by
the title when wrong content is known, and by its length after the download.

#### Another show of the same name (OP1629, 2026-12-31)

Are You Afraid of the Dark? (1992): eleven episodes, in ten files, are the series of 2019. S02E02 and S03E03 were seen, the others are known by length. The plan
said "nothing found". A file is far too long above 2.05 times this show's length, and these have 1.75 to 1.85: 44 minutes, where Sonarr says 25
and the other files have 24. The 1976 police series Bluey has the opposite problem: all its 39 files are the children's show of 2018.

**Namesake** (T-361): another show in Sonarr with the same title, but for a year or a country at its end and for the small words. 37 of 1,014 shows have one with files.

**The rule for one file.** It is `another_show_of_the_same_name`, and is replaced, when all three are true:

1. *It is as long as the Namesake's file with the same season and episode, to the second.* That is how such a file gets here: a release says
   "Some Show S02E01", and Sonarr files it under both shows. A length that two other files of either show have as well does not count.
2. *It is far too long here, and ordinary there:* at least 1.5 times both Sonarr's minutes and the middle length of the show's other files, for each episode in it, and less
   than 1.5 times Sonarr's minutes for the Namesake (the middle of its files, when Sonarr has none). The first and last episodes of a season are no exception, because of 1.
3. *At least two files of the show are so,* and at least a third of all its files that are too long and have a counterpart. One alone can be this show's own long pilot, which the
   other entry has by mistake: the lengths are the same then too. The plan only has a note for it, "play it". The third is for shows with
   many right double stories: of eight, two can have the length of their counterpart by chance.

Another file also counts whose length is within 2.5% of its counterpart, and for which 2 is true, when **more than half** of the too long files with a counterpart match to the second. It is
the same episode in another posting: 11 seconds apart for S01E01. In One Piece 7 of 15 match to the second, so the 8 files of season 1, about a minute apart, are not named by
this rule. "Far too long" names six of them; S01E07 and S01E08 are missed.

**The last ones need a person.** What is repaired no longer counts. The last file of a show, and sometimes the last few, are only noted, unless "far too long" names them. So repair first what only this rule
names: Avatar S01E02 and S01E07, and of Are You Afraid of the Dark? S01E01 and S02E02, which are some seconds apart. One file of that show will be left.
A memory of the runs that were completed with this cause was looked at and left out: such a run proves that a shorter copy was put in, not that the old file was wrong. After two
right pilots were replaced by mistake, the memory would name the next one by itself.

**Why not "about as long as the other show usually is".** That was the first idea. In this library it also names seven long episodes of The Office (US), because The Office
(UK) has 29 minutes, the pilot of Buccaneers (1995), two double episodes of Bob the Builder and fifteen double stories of Muppet Babies. All are right.

| Case | What the rule does |
|---|---|
| An ordinary double episode, a long pilot or finale | Nothing: the Namesake has no file of that length with those numbers |
| A Namesake with the same usual length (Wallander, Frasier) | No cause. When a file has its counterpart's length to the second, the plan says that one of the two shows very likely has the wrong file, and to play it |
| Shows whose files all have one length (Muppet Babies, Teletubbies) | Nothing: the length does not tell files apart |
| The Namesake's own, right files | No cause while they are ordinary there, or only one matches. The plan has the same note |
| A right, long pilot or finale that the Namesake has by mistake | No cause for one. No cause for two either when they are too long there as well. **Two that are ordinary there are named**, by mistake |
| Eight right double stories, two as long as their counterparts by chance | Nothing: two of eight are less than a third |
| A single file, some seconds apart from its counterpart (Goosebumps (1995) S02E01, 5 seconds) | Nothing. Missed on purpose |

On the library of 2026-12-30 it names 32 files in 3 shows: Avatar: The Last Airbender (2005) 15, One Piece 7, Are You Afraid of the Dark? 10. "Far too long" already named 20 of
them. By name and length none of the 32 looks right. Compared with the episode one, two or three numbers further on instead, it names none.

- *Order.* After a broken or a much shorter file, before "far too long", the sound and the picture. The sound of the wrong show does not matter. S01E01 starts in
  another language, so a press used to end there: a new file was not what it needed. Its posted name has this episode's title, which is no excuse, as under "Far too long".
- *What follows.* The new copy must be named for this episode. A copy that is again 1.5 times too long is turned away. Here the smaller of
  the two measures counts, Sonarr's minutes or the middle of the show's other files: when most files are the Namesake, that middle is the Namesake's length. For the same
  reason a right copy is not called much shorter than the others. As under "Far too long" the run then ends for a person, because the episode may really be that long.
- *What it costs.* A read of the Namesake's episodes and files from Sonarr, two calls, only when there is one with files, and only when the show's own names, the queue or a running search
  have not decided yet. So a run that waits does not read it every pass.
- *The plan that chooses the release is saved on the run,* when it differs from the one the run began with. The check of the copy and staff's ticket go by it.
  A run that has this cause keeps it while its file is the same, because the files that showed it may have been repaired by then, or have left the other show. It then counts for the choice
  of the release as well. It gives way only to a plan that waits or leaves the episode to a person: the queue, a show that is filed wrong, or a file that may be the only copy of another episode.

**When it is the whole show.** Then one new episode would only mix two shows. The cause is `show_filed_wrong`, read before everything else, and it goes to staff:
nothing is downloaded, the ticket says that the whole show has to be put right, and Fix is not offered on the show while it is open (T-360). It is so when at least 3 files and at least 80% of the
show's files, specials left out, are one of these:

- *By name.* Sonarr's own name of the file has a year in brackets that is two or more away from the show's, and that is no part of the show's title (Space: 1999). **And** one of these:
  - Both sides have an episode title, and the two have nothing to do with each other: `Bluey (2018) - S01E01 - Magic Xylophone` on "The First Bloody Day".
  - One side has only a number for a title ("TBA", "Episode 3", "Aflevering 3"), and the name begins with another show: `Grey's Anatomy (2005)` under Maritimes Erbe. It is another
    one when neither title is a part of the other, for the show's title and each alternate title in Sonarr, and both are in Latin letters.

  The year alone is common, and so is the title alone: shows are dated anew (DCI Banks) and renumbered. A Namesake in Sonarr is not needed; Bluey has none there.
- *By length.* As long as the same episode of one Namesake, to the second, and Sonarr's minutes are 1.5 times off for this show and fit the other one. Without the minutes the right show would be called wrong too:
  all 15 files of Avatar (2024) are also in the show of 2005. No show is so today. It can still take the right show for the wrong one, when Sonarr's minutes for it are that far off.

By name 8 shows are so: Black Gold (2025), Bluey (1976), Maritimes Erbe, Valley of the Boom, Weg Met Ons Ma, The Régi.G, Queens (2021) and Yellowstone (2009). Read from the names, not watched.
None of them has an alternate title in Sonarr. Dancing with the Stars (2012), Playmakers (2017), The Corner (2004) and TILT (2020) are very likely wrong too, and are not seen any more: their
files have the same show title and another year, and Sonarr has only numbers for titles. A show that was dated anew before its titles were known looks the same.

**What is left open.** When Sonarr renames the files of such a show, the names say nothing any more. A show without a year in Sonarr is not judged by name (Sugar, whose 11 files are the series of 2024). A Namesake that
Sonarr does not have, or that has no file for the episode, is not seen. Files that say another show **of the same year** are not counted either (Teenage Mutant Ninja Turtles (2003), all 72 of whose files say Battlestar Galactica (2003),
and Do It Yourself!! (2023), The Hunt (2019), Sunn Mere Dil, Dragon Ball Super Friends): Gu Family Book is so only because Sonarr once had another title for it. A new copy for any other cause is still judged by 2.05 times, so a remake of 1.8 times the length can still come in where nothing was known to be wrong;
its year in the name and its size are looked at. Two more, and both end with staff and the old file:

- A show that was renamed or dated anew, and whose episode titles in Sonarr are other ones now, can still be called filed wrong.
- The check of the copy takes the smaller of the two measures, so it can turn a good copy away when Sonarr's minutes are far too low.

**Going back to an older image.** v0.138.1 does not know the new cause. In a run that has it, it would take a copy whose name does not confirm the episode, and one of up to 2.05 times the length, so the other show
could come in again. So it cannot take a run over: `fix-open --to v0.138.1` asks for the engine to be off and no run to be open. Since OP1646 the same goes for v0.139.0 and everything before it (`EPISODE_FIX_LAST_IMAGE_BEFORE`): such an
image does not read what a run has seen waiting, and would delete the old file beside a pack that still waits. Advice in a document
would not do: whoever rolls back asks the command, and it said 0. The other way round nothing has to stop: jobs never overlap, and only a job of the new image writes the cause. A run that began in v0.138.1 gets
this image's diagnosis when its next release is chosen. A copy that was already on its way is checked by the old one.

#### The language of a new copy (OP1629, 2026-12-31)

Only a file without English and without the show's own language made the plan look at the language of the new one. For every other cause the only guard was
Sonarr's quality profile. Are You Afraid of the Dark? was moved to the profile "Any" that day, because its good copies are 480p, and the first choice for
S01E01 was then a Swedish dub, which Sonarr itself lists as Swedish. No run had started.

**The rule.** Every new copy needs sound that people here can follow. It is one rule for every cause, made of the two languages that row 7 and ADR-115 use:

1. The current file is this episode (nothing says it holds something else) and has English: **English**.
2. It is this episode and has the show's own language, but no English: **English or the show's own language**.
3. It holds something else, or has neither, or has no labels: **English** when more than half of the show's other files with labels have it, else **English or the
   show's own language**. Files that match another show of the same name ("Another show of the same name" above) do not count: they are that show's sound.
4. Nothing is asked when Sonarr does not know the show's own language, unless 1 or 3 say English.

**What rule 1 costs.** A dubbed file with a real fault, such as a picture in Dolby Vision only, keeps it when only the original is posted. The run ends for a person, after up to three
downloads. The other way round would take the English away from people who watch it.

For an English show all of this is "English". Sonarr has 51 other shows with files (4,022 files, read 2026-12-31). In 25 of them more than half have English (One Piece 834 of
1,136, Boruto all, and ten that Sonarr lists as German, Dutch, French, Spanish, Swedish or Arabic while all their files are English), so another dub or the original alone does not replace a wrong
file there. In 26 the original is as good (Dragon Ball 8 of 153, Attack on Titan 18 of 89, Frieren 4 of 36). ADR-115 takes English as soon as one file has it. That is right for
a setting, which costs nothing, and too strict for a download: it would refuse every Japanese copy of Frieren because of 4 files.

**What Sonarr says about a release.** Read from the records of the 51 releases that this engine has asked for: when the name says nothing, Sonarr
writes the show's own language, and for `DUAL` it does too. One Piece's `DUAL` releases are "Japanese" in its list, and the files have Japanese and English. So:

| The release | What the choice does |
|---|---|
| Sonarr lists a language the file needs | First, among names that confirm the episode equally well |
| `MULTI` or `DUAL` in the name (not `MULTI-SUBS`), or Sonarr lists no language | Kept, after those |
| Sonarr lists the show's own language, and English is needed | Kept, last, after upscales too: the name may only say nothing, but three such copies would use up the downloads of a press |
| Sonarr lists only other languages | Dropped |

The name of the episode comes before the language: the check of the copy turns a wrong language away, and it cannot see a wrong episode.

On the 3,439 releases that Sonarr had listed for three English shows (Franklin, Harry Potter and Daniel Tiger's Neighborhood, 2026-12-30) this drops 118. Each of them says German, French, Polish, Spanish or
Dutch in its name. `GERMAN.DL` stays, because Sonarr lists it as "German, Original".

**The Copy Check decides.** It reads the languages of the tracks in the file itself, so it is the one place that catches a wrong name. A copy with labels on every track and
none that is needed is turned away and removed, the old file stays, and the next release is tried. When no release is left, or three copies were turned away, the run
ends `not_fixed`. The ticket says that at least one copy was no use because of its language, and the report which ones. A label may have two letters or a region
(`en`, `en-US`), and `cmn` and `yue` are Chinese. `und`, `mul` and `mis` are no label. A name with `ENGLISH` right after the episode's number is
still dropped before all this, because Title Evidence reads it as an episode title that it does not know.

**The files of the runs before this** were read the same day: all 42 episodes that were repaired have the right sound. 38 have a label for English. The four of Franklin have no label at all; Sonarr
lists their releases as English.

**Going back to an older image.** Nothing has to stop for it. A copy that is already on its way is checked by the languages that this image saved on the run. When an older image
chooses the next release, it makes its own plan and saves that: it asks for a language only where the sound is missing, so the choice and the check of that copy are as they were before. (With the
cause "another show of the same name" it keeps what was saved, so only its choice is.) The other way round, a copy that is already on its way when this image starts is checked with what was saved then, so at most that one copy has no language check.

**An upscale is not better.** `1080p … UPSCALED … edge2020` is HDTV-1080p to Sonarr, so under "Any" it came before the genuine 480p copies. A name with `UPSCALE`, `UPSCALED`,
`Up-Scaled`, `UPSCALING`, `UPSCL` or `AI.Enhanced` now comes after every genuine copy that may have the language. Leaving it out altogether would end some repairs without a copy.

**Left as it was.** An upscale that does not say so. A track with a wrong label: 2 of about 2,455 files of a sample of 74 English shows have only another language on their label. Which track plays first
in a new copy: a file with Japanese first and English second passes, and the show's Audio Preference in Plex decides.

#### State table

Row "On disk" is about the episode being fixed. Copy is the exact viewer text.

| State | On disk | What the viewer sees | How it recovers after a restart |
|---|---|---|---|
| `diagnosing` | Current file | "Finding out what's wrong" | Reads again |
| `remedy` (audio, subtitles, stuck import) | Current file | "Fixing the sound", "Looking for subtitles" or "Adding the copy we already have" | Reads the setting, file or command back; repeats only when it is not there |
| `choosing` | Current file | "Looking for a better copy" | Reads again |
| `grabbing` | Current file | "Looking for a better copy" | The intent row is saved first. Looks for the grab on P in Sonarr's history. Found: continue. Not found: looks for the release's name in the queue, pending releases included, and in the download client. Found there: removed (decision 11), next release. Nowhere for 10 minutes: next release |
| `downloading`, held included | Current file | "Downloading a new copy", with a percentage | Reads the queue by download id, then decision 3's checks |
| `staging` | Current file. The new file is being copied to P | "Checking the new copy" | Waits until no `ManualImport` is queued or running, then reads P. A file of exactly the download's size: continue. A larger file, or a smaller one that is not proved to be ours: left alone, staff. A smaller one of ours: deletes it and stages again. None: has Sonarr scan the show once, because a copy that was cut off can lie there without a record, then stages again. A download that is not listed counts as lost only after 10 minutes, because Sonarr lists nothing until its first round after a start |
| `checking` | Current file. New file on P | "Checking the new copy" | Reads P, the exact size included, and checks again |
| `rejecting` | Current file | "That copy wasn't right. Trying another" | Deletes only our own file, by id, path and size, and only while it is on P and not on E |
| `exchanging` | Current file, then the new file | "Swapping it in" | Waits until nothing works on the show's files, then reads E and P and does what decision 6's table says |
| `cleaning` | New file. The old file is on P, then deleted | "Swapping it in" | Decision 2's wait, rescan and read, then delete, then rename |
| Any open state, when Sonarr has not answered for 10 minutes, or the end is decided and our own copy cannot be removed yet | Current file | "The library isn't answering right now. Your current copy is still there. We'll finish this when it's back." Never "Fixing" or a percentage | Reads again on every pass |
| `completed` | New file | "Replaced. Play it to make sure. If it still isn't right, press Fix again and we'll try a different copy." | Final |
| `completed` (audio or subtitles) | Current file | "We changed the sound for this show. Play it to make sure." or "We added subtitles. Play it to make sure." | Final |
| `not_fixed` | Current file | "We couldn't fix this one. Your current copy is still there. We've told the staff." Without the middle sentence when another download may replace it, or nobody can tell ("A rival", decision 7) | Final. Fix can be pressed again |
| `not_fixed`, missing episode | Nothing, as before | "We couldn't find a good copy of this episode. We've told the staff." | Final |
| `stopped` | Current file | "Stopped. Nothing was changed." | Final |
| `superseded` | A newer file that arrived another way | "A newer copy arrived while we were working. Play it to make sure." | Final. Our own copy is removed. When the old file is gone because the hold was bypassed, staff also get the ticket |
| `needs_staff` | Named in the ticket. The bytes of both files are kept | "This one needs a person to finish it. We've told the staff." | Staff only. Nothing is deleted |

While a run is open, Fix on that episode shows its progress to everyone. It is the same run, not a second one.

#### Failure table

| What happens | Result |
|---|---|
| Sonarr, the download client or an indexer is down | The run waits and retries reads until its 24 hours end, then `not_fixed`, once Sonarr answers again and shows that the current file is there. The current file is untouched. **A run with a download or a staged copy still in Sonarr does not end before that is removed**, however long Sonarr is down: once it ends, the janitor and Sonarr itself may import the download onto E, unchecked. Meanwhile the viewer sees the waiting text of the state table |
| One run is slow | Up to four runs, each of another show, are worked on side by side. While one pass goes on, the others are looked at again every minute, and a new run gets its first pass, for up to 30 minutes. An import that Sonarr is still carrying out holds every run's next file command back, as before. Tests: describe `one slow run beside the others` |
| Sonarr gives errors for minutes after a grab | Decision 11: the download is kept while the client certainly has a good part of it to fetch, for 10 minutes at most. Tests: `keeps a download that is still coming in when Sonarr is away for 5 minutes after the grab`; `never loses the old file, whenever Sonarr comes back`; `nor when Sonarr leaves requests open instead of refusing them` |
| Sonarr does not answer the grab, or passes it on late | Given up after 30 seconds and looked for until 2 minutes after it was sent. Tests: `nor when Sonarr never answers the grab itself`; `finds, holds and uses a grab that Sonarr passes on only after 45 seconds, and never sends it twice` |
| Sonarr needs more than 8 seconds for every read | The download is taken out, or found never taken, and the run ends. Test: `a Sonarr that needs 9 seconds for every read does not keep a run open` |
| The run ends and its download is in neither list | Gone after a minute of good reads when Sonarr had recorded the grab. Tests: describe `a held download that is gone from Sonarr and the client when the run has to end` |
| The app restarts, or two workers run | A lease on the run row lets one worker act. It lasts 5 minutes by the database's clock, whatever a worker's own clock says, and is renewed when a write's intent is saved; the longest of those writes, a delete in SABnzbd, gives up after a minute. A lapsed lease refuses every write. Every write has an intent row first. An unknown result is read back, never repeated blind |
| Another copy of the episode is in the queue, and its download has stopped (paused, or stalled in the client) | It is somebody's download. The run ends `not_fixed` for staff before anything is downloaded, also when it is seen only right before the grab. Nothing is started or removed. Our own download is different: the 6-hour rule below applies to it. Test: `downloads and removes nothing beside a copy whose download was paused` |
| Double press, or two people press | A unique open-run index per episode file. The second press joins the first. Another Fix, repair or re-map on any episode of the file or on the Staging Episode, or on the season of either, is refused while the run is open, and a Force Search on any of them never offers the held download |
| A Fix or a repair by someone else opens at the same moment | Each takes the title's lock before it looks (D-02, OP1571), and the run is saved with its request under that lock: whichever comes second is refused. That covers every episode of the file, and the import of a download too. A Staging Episode is taken under the same lock: when someone asked for it since the plan was made, nothing is sent and the next pass takes another |
| The grab is recorded on the wrong episode, or on none, also after a timeout | The download is removed at once. Next release. Tests: `removes a grab at once that timed out and was recorded on E`; `removes a download at once that Sonarr took but never wrote down, and takes the next release` |
| Stop, or the deadline, while the outcome of a grab is unknown | The run waits until the grab is found and removed, or until 10 minutes passed in which nothing showed it. Tests: `a stop during a grab waits until the grab is found, and removes it`; `does not end on an unknown grab before 10 minutes in which nothing showed it` |
| Stop, or the deadline, right after Sonarr started again | The run waits until Sonarr lists the download, and removes it. Tests: `does not end while the download is only out of the queue of a Sonarr that has just started`; `nor when its deadline passed while Sonarr was down` |
| Sonarr would use a client this app cannot read, or it is not certain which one | No run starts. A run that is open ends for staff with nothing sent (decision 11). Tests: describe `two download clients (N1)` |
| The download goes to another client than the one named, or that client does not list it | Nothing here can watch it. It is taken back. The same tests |
| Sonarr no longer lists a held download, and the client does | The run goes on while it only waits. When it has to go: removed in the client after 10 minutes, and named to staff once if that fails. Tests: describe `a held download that Sonarr does not list any more (N2)` |
| The client's answers come late, or an older one after a newer one | Nothing is concluded from one answer: a job is gone only when Sonarr and the client both say so, over time. Tests: describe `a download client that answers late` |
| A download that nothing holds, and Sonarr does not list it or does not answer | Decision 11, within the same pass. Tests: describe `a download that nothing holds (N3)` |
| The client's clock is wrong, or a job finishes in the second of the grab | No matter: a job is told by its name and by the ids that were there right before the grab, not by a time. Tests: `takes back only the job that was not there before the grab`; `leaves every job of that name alone when there are two new ones` |
| The client ignores a delete because it verifies, repairs or unpacks the job | Asked again every 15 seconds (6 when nothing holds it) while the client lists it, to the end of the pass. Tests: describe `a delete that the download client ignores while it unpacks (M4)` |
| Sonarr imports our own download onto E before it is removed | Ends as `superseded` for staff, named as this Fix's own download. Test: `says that it was the Fix's own download when Sonarr imported it after all` |
| Every pass breaks off on an error of this app | The next pass starts again. An hour after the deadline staff are told once, with the error. Test: `tells staff, once, of a run whose passes break off on an error of our own (M3)` |
| Another image runs while a run is open (rollout, rollback) | Between images that have OP1629, in either direction: the run is taken over, with the engine on (decision 15, "Which image may take over"). **By an older image it is not:** it does not know the cause of OP1629, and before OP1623 it would look for a download of the second SABnzbd in the first one. So no rollback to one with a run open. `repair-guide.ts fix-open --to <tag>` says which it is (OPS-004 section 2). Nothing calls it by itself |
| The deadline passes while the switch is off | Before the exchange the run ends. After it, it waits for the switch, and is named to staff once. Tests: describe `a run past its end (N4)` |
| The show's folder is missing | No scan (decision 13). Tests: describe `the low points of the second review` |
| A person puts the old file back after the exchange and stops the run | The run ends `stopped`, also while the switch is off, and removes its own copy. Test: `ends as stopped when a person put the old file back after the exchange and asked for a stop` |
| The download fails | Sonarr records it, blocks the release and removes the job, all in one round. The run takes the next release at its next pass (decision 3). Tests: describe `a download that Sonarr took out because it failed (decision 3)` |
| The client refuses the release because it has completed it before | A failed download with its own reason, and no copy that counts (decision 11). Tests: describe `a job that had finished and stays in the archive of the client` |
| Sonarr or the indexer refuses one grab after the other | An hour's wait after the third, then one an hour (decision 11). Tests: describe `grabs that Sonarr refuses (D-16, bounds)` |
| The only indexer refuses a grab, and Sonarr then leaves it out of the next search | One more search an hour after the refusal (decision 11). Tests: describe `when nothing is left after a refusal, as when Sonarr leaves the indexer out of its next search` |
| Sonarr is busy without a pause while the run waits for a round to end | It waits only for the rounds that can have seen its download (decision 11). Tests: `goes on while Sonarr is always busy with a new …`, `waits for the import that such a round queues at its end, also while later rounds come and go`, `a stop waits for such a round too, and says that the episode holds a copy that nobody has checked` |
| Sonarr's own Redownload Failed is on | A run does not start, and an open run takes no new copy: a copy that is marked failed would make Sonarr search for P. Tests: `does not start while Sonarr searches after a failure by itself, takes no new copy once that is on, and blocks nothing` |
| The stuck download of E also holds other episodes, or Sonarr does not say which | Staff, and it is not touched. Test: `never removes a stuck download that …` |
| The download client answers our grab with a download it already had (a torrent keeps its id) | It is not ours to remove. The run ends for staff and names it. Test: `never removes a download that was in the client before its own grab` |
| The staging import fails, or reports success and P has no file | A scan first: see "An empty P proves nothing". Then P is really empty, and E untouched. One retry when the download is still in the client, then the next release |
| A file lies at P's name that Sonarr has no record of | A scan right before the first staging import shows it. The run ends `not_fixed` for staff and leaves the file alone. Test: `leaves a partial file alone that lay at the spare episode's name before our copy, and tells staff` |
| P holds a smaller file than the download | It is deleted only when it is proved to be ours: Sonarr's history says that this very file came from our download, or a scan showed P empty right before our import and nothing else was imported there since. Otherwise it stays, and staff are told. Test: `leaves a smaller file alone that someone put there while our import ran` |
| The show leaves Sonarr | The run takes its own download out of the client, then ends for staff: `not_fixed` before the exchange, `needs_staff` after it. The report says that the files could not be read. Test: `ends when the show has left Sonarr at …` |
| Someone puts a file on P meanwhile | Staging stops before the import, because P is read just before. If it happens in the seconds between, Sonarr deletes that file, as the proof showed. Never E's. See the bypasses |
| Someone repairs E by hand, or Sonarr upgrades it, before the exchange | E's file id no longer matches. The run removes its own copy and ends `superseded` |
| The same, during the exchange | The read-back finds something else on E or P than the two files, and the run ends `needs_staff` with nothing deleted. The report says what each of the two episodes has |
| Somebody else's download for E or P appears, or a search that can take one runs | "So the run looks for itself before each write that counts", above. Tests: describe `another download that may land on the episode or the spare one (edge cases of #1562)` |
| Stop is pressed, or the switch goes off, after a step has begun | The grab, the staging import, the first exchange and the delete of the old file are checked against both in the transaction that saves their intent. Refused there, nothing is sent. What finishes or takes back a started exchange is never held back. Test: `… is not sent when … came after the step had begun` |
| The exchange stops between its two commands | E has the new file with the mark, and the old one lies on the disk without an episode (decision 6). The next step sends command 2. If that never works: `needs_staff`. Both files are kept, and **the mark of the new file cannot be taken off before the old one has a place or is deleted**. Tests: describe `the episode has a file with the mark at every moment of the exchange` |
| Sonarr stops inside a command, or one of its writes fails | Command 1: E keeps the old file with its mark. Command 2: E keeps the new one with its mark. The command is sent once more. Test: `… stops before its …`, each write of both, by a stop and by a failed write |
| Command 1 never works | E still has the old file with its mark. The run removes its own copy and takes the next release |
| E is empty in the middle of it, and the old file cannot be put back | Tried twice, then `needs_staff`, nothing deleted |
| The old file's delete fails | The new file is in place. The delete is retried after a fresh read, and only while no scan, refresh, rename or import works on the show's files. 24 hours after the first try, a ticket. A run that was paused gets a try first. When something holds up even the first try, such as a search that never ends, the 24 hours count from the exchange |
| The rename fails | The episode plays under a temporary name. Retried hourly; 24 hours after the first try, a ticket |
| The copy passes and is still wrong | The viewer presses Fix again. The first replacement is excluded, and the runtime check now applies |
| Every copy matches the current file | Evidence that the episode may be right already. `not_fixed`, and the ticket says so |
| Watch marks cannot be saved | The fix continues, and the ticket or run record says so |

**The engine on the disposable Sonarr (runs 015 and 016, 2026-12-29).** The app's own worker and staff tool, 17 scenarios, no
failure. In each, the files on disk at the end were read by name and exact size:

- the normal path; a scan at a chosen moment between the two entries; 27 scans at random moments in one pass;
- Sonarr killed in the staging copy, with and without a scan after it, and between the two entries, with and without scans;
- the worker killed between the two entries: the next one waited for the lease, then finished;
- a Stop during a grab that Sonarr answered late, gave up on after 100 seconds, or died in before writing it down;
- a Stop right after a restart, a deadline that passed while Sonarr was down, a partial file of someone else at P's name;
- the switch turned off before the exchange, then a Stop; a retried job, seen in time and not.

Only the retried job that was not seen in time cost the old file, which is the first bypass below. The download jobs of this
rig finish at once, and its download client is a stub: a real SABnzbd was not part of it.

**What that stub hid (first live run, 2026-12-29, v0.133.1).** Its job ids had the form from before SABnzbd 5,
`SABnzbd_nzo_...`. SABnzbd 5.2.0 gives `str(uuid.uuid4())`, and the app's own client refused those, so on the live system the
engine could not remove any job in the client itself. Every row here and below in which it did so shows the engine's
decisions, not that SABnzbd would have been asked. Rows in which Sonarr removed the job are not affected: Sonarr passes the id on
as SABnzbd wrote it. The app now takes one whole id of either form, and the engine's tests ask their stand-in through the app's
real SABnzbd client, with UUIDs. The janitor's own delete in SABnzbd's history takes one whole id only, too.

Compared with the source of 5.2.0, neither stand-in shows this:

| SABnzbd 5.2.0 | What it means for a run |
|---|---|
| When a repair needs more blocks, the job goes from the history back to the queue, with the same id | The app reads the queue, the history and the queue once more, so such a job is seen. Test: `finds a job that goes from the history back to the queue between two reads, and lists none twice` |
| A delete that arrives while a job goes from the queue to post-processing is answered with success, and the job can come back in the history as `Failed` | Its files are gone, so nothing can be imported. Sonarr can record a failed download |
| A job waiting for post-processing is deleted at once. One that has just ended is removed when its processing is over. Only in between is a delete ignored | As decision 11 assumes, or better |
| A delete in the queue answers `status: false` for an id that is not there, which Sonarr reports as an error. The proof's stub said `true` | The app reads the lists and not the answer. Sonarr's error is tried again |
| With duplicate detection on, deleting a job in the queue can start a paused duplicate of it, and a new one can arrive paused or failed | Another job of the same name, which decision 3 looks for. Live it is on (`no_dupes` 3): paused beside one in the queue, failed after a completed one, archived ones included (decision 11) |
| With "new NZB on failure" on, a failed job can bring another one from the indexer | Off on the live system |
| For a download of one file, the history names that file and not its folder | The report then names the file as left over |

**With a real SABnzbd 5.2.0 (runs 024 to 032, 2026-12-29).** SABnzbd itself, unmodified but for a gate that can hold its
verification, repair or unpacking. Its 66 Python source files are identical to those of the live pod. It has the live settings:
`no_dupes` 3, `backup_for_duplicates` on with no folder for saved .nzb files, direct unpack on, pre-check off, hopeless jobs
failed, history kept. It fetches generated videos, posted as RAR parts with par2, from a local news server stub. Sonarr is the
disposable 4.0.20.3012.

*What `removeJob` does in each state:*

| State of the job | Result | Left on the disk |
|---|---|---|
| In the queue: waiting, downloading (also while direct unpack runs), paused, back for more repair blocks | Gone at once | Nothing |
| Waiting for post-processing | Gone at once | Nothing |
| Verifying, repairing, unpacking | Answered with success and ignored. The job goes on to `Completed`, and the next request removes it | Its video |
| Completed | Gone at once | Its video |
| Failed | Gone at once | Nothing |

The queue answers `status: false` for a job that is in the history, and the history says `true` to everything. A cut, longer or
capital id, `%`, `*` and an empty value change nothing, also when sent past the app's own guard. The word `all` sent past it
emptied both lists, so that guard is needed. The jobs of other people, their rows and files were the same after every case.

*What the engine did:*

| Scenario | On the final code | Before it |
|---|---|---|
| Full replacement, a worker a minute, everything at its own pace | One download; the old file went last | The same |
| A failed download, then the next release | Failed at 15 seconds, next grab at 19 | Next grab at 623 seconds |
| Stopped while it downloads | Job and files gone, old file kept | The same |
| SABnzbd has completed the release before, for somebody else | Refused as "Duplicate NZB", the reason says so, the next release was used. The other job stayed as it was | Not run |
| The same release is another person's job, before or after our grab, with the grab recorded | Theirs was never asked for. Before: the run waits. After: only ours was removed | The same |
| The same, with a grab that Sonarr did not write down | Before: only ours was removed. After: two jobs that can be ours, so neither was touched, and staff get both ids | The same |
| Sonarr killed before it wrote the grab down, away until the app had removed the job | Removed in SABnzbd, nothing of it on the disk, the same release taken again | The same |
| The same, a small job, Sonarr back 0 to 20 seconds later | Removed 4 to 7 seconds after Sonarr's start. 5 runs, the old file never lost | Removed 25 to 28 seconds after Sonarr's start, 2 to 5 seconds before its first round. 12 runs, the old file never lost |
| Both away, SABnzbd back after 100 seconds and Sonarr after 140 | Removed 2.4 seconds after SABnzbd answered | Removed 68 seconds after it, when Sonarr was back |
| SABnzbd restarts during the removal, Sonarr is back a minute after it | Removed 9 seconds after SABnzbd answered | Not asked again until the next pass, 22 seconds after Sonarr was back |

- **Found: only Sonarr's timing kept the old file.** A finished job that nothing holds was removed 20 seconds after Sonarr answered
  again, because the app first waited for Sonarr to list it. That was 2 to 5 seconds before Sonarr's first round, which comes 30
  seconds after its start. Decision 11 has the rule now: the app asks Sonarr's history once more and removes the job at once.
  Sonarr also has a round 5 seconds after any grab. On the rig that was the run's own next one, 7 seconds after the removal.
- **Found: 10 minutes lost on every failed download, and a good release burnt after the app's own removal.** Decisions 3 and 11
  have the rules now.
- **Found: the app stopped hearing SABnzbd.** While both were away the time for one answer doubled with every refused connection.
  After about a minute it was more than a timer can hold, which ends at once, so the app gave up every later answer after a
  millisecond until its pass ended or Sonarr was back. It now ends at 30 seconds. Test: `is still heard when it answers again,
  however often it refused, and the job goes before Sonarr is back`.
- **Found: one refusal during a removal ended the pass.** The job then stayed until the next pass. SABnzbd is now asked again to the
  end of the pass. Test: `does not leave the job there when the client restarts during the removal`.
- **Seen, and left as it is.** SABnzbd was killed while it unpacked, and the app then removed that job. The same release, taken
  again, was unpacked into the folder where the first video still lay. Sonarr saw two videos, so the run turned it away ("The
  download holds 2 videos") and took the next release.

**With two download clients (runs 018 to 021, 2026-12-29).** A second client stub has the tag `mediarequests`. Both stubs now
keep the folder of a finished job, count whole seconds and answer Sonarr's page of 60, as SABnzbd's source does. The show has
no tag unless a row says so. In run 018 it still had the tag, under an earlier rule; what those rows show happens after the grab
and does not depend on it.

| Scenario | Run | Result |
|---|---|---|
| The show gets the tag right before the grab | 020 | The run ends for staff, a new one does not start, the plan names no release. Neither client was sent anything |
| No tag, both clients up | 019 | Without a client named, Sonarr picks the one the engine reads. The run completes and never uses the other |
| Our client is down for 11 minutes while the download is held, the other one the whole time | 018 | Never counted as lost. Completed 52 seconds after our client was back |
| 60 newer finished jobs push ours out of what Sonarr lists, then a Stop | 018 | Removed in the client after 10 minutes, by its id, on the proof of the grab. Its folder stays, as designed |
| Sonarr dies before it writes our grab down, and the download is finished at once. Away for 210 seconds | 018 | **Failed: the old file was lost.** The client counts whole seconds, so the job seemed to have finished before the grab, and the engine took it for someone else's |
| The same, with a minute of slack for the client's clock (since replaced: no time is compared) | 019 | The job was removed in the client while Sonarr was away. The next release replaced the file, checked |
| The same, with Sonarr back at once | 019 | The worker was first. With another timing Sonarr can be first, which is the first bypass below |
| A pass every 2 minutes, a download of 5 minutes, nothing refreshed by hand | 018 | Completed in the fourth pass |
| Every answer of the client arrives up to 8 seconds after it was taken, so its two lists do not match | 019 | Completed with one download. A pass took up to 87 seconds |
| Sonarr dies before it writes our grab down and is back at once. The client unpacks the job for 100 seconds and ignores every delete, by a clock two hours off | 021 | 12 deletes ignored, then the app's own delete worked before Sonarr's next round. The job's folder is named. The next release replaced the file, checked. **Found:** Sonarr still showed the removed job until its round, so the removal was written down as failed and the run waited 10 minutes longer. Fixed after the run: test `waits for the round of Sonarr that drops the job`, not repeated here |
| A Stop while the client unpacks the held job for 100 seconds | 021 | Asked again until Sonarr's own delete worked, folder included. One pass of 168 seconds, and the current file untouched |
| The old file put back by hand, before the delete and after it (OPS-020 section 4) | 019 | Both times back on the episode, at its old path, byte for byte |

**With two real SABnzbds (runs 077 to 079, 2026-12-30, OpenProject #1623).** Two of SABnzbd 5.2.0 and the disposable Sonarr 4.0.20.3012. As
live, the second one has the tag `mediarequests`, a key, a queue and a history of its own, and shares the completed folder with the first.
21 checks, all passed, on commit fd8d2d42. A guard read the mark on the old file every second: it was there at every grab and as long as a job of the run was.

| Case | Result |
|---|---|
| The show has the tag, and the first SABnzbd is down the whole time | The plan names the second one and says that it answers. Completed. Only the second one got a download, and its one job was removed by its id |
| No tag | Completed through the first one. The app sent the second one no request |
| The tag, and a job of the same name in the first one. Sonarr is killed before it writes our grab down | The app found and removed its own job in the second one. The other job stayed, and the app sent no removal to the first one. The old file stayed. The run ended for staff, because there was one release only |
| The second one goes down during the download, and the tag is taken off the show | The run waited, with the old file marked, and did not ask the first one. Completed when the second one was back |
| A wrong key for the second one, then no key | Wrong key: the plan says `HTTP 403`, nothing was sent, a Stop ended the run and took the mark off. No key: the plan and the start refuse, with the same words as before |

**Failures found on the disposable Sonarr (4.0.20.3012, run 009, 2026-12-29).** Each lost a file, or could have. Each has a
rule above and a test in `packages/domain/__tests__/episode-fix-engine.test.ts`, against a stub Sonarr (`stub-sonarr.ts`)
that behaves as the real one did. The number is the proof's scenario.

| What happened | Rule | What the run does now | Fixture test |
|---|---|---|---|
| The finished job came back in the client under a new id, as a Retry in SABnzbd does. Sonarr imported it onto E and the old file was gone (1c) | 3 | Seen while held: ends, E untouched, the second job stays in the client and is named in the ticket. When Sonarr removes the first job it deletes the download's folder, so a second job that uses the same folder has no files left (run 016). Not seen in time: a bypass | `ends without touching E when the same release appears under another download id` |
| Someone grabbed the same release for E (1c) | 3 | The same | `ends without touching E when anything is grabbed for E while a download is held` |
| P left the series, and Sonarr's clean-up removed its history. The next round imported onto E (1c) | 3 | P is read on every pass. Gone: the download is removed at once | `removes the held download when P is no longer in the series` |
| A `DownloadedEpisodesScan` with only the folder's path imported onto E (1c) | 3 | Cannot be stopped from here. The app sends none. E's changed file ends the run | `ends superseded, with a ticket, when E changed while a download was held` |
| A copy cut off by a stop reported its full runtime, sound and subtitles, passed every check and replaced the good file (5b) | 5 | Exact size, or delete and stage again | `deletes a staged file that is smaller than the download and stages again` |
| Staging again linked the partial file and reported success (5b) | 5 | The size is read after every staging, the repeated ones included | `does not trust a completed import: a partial file already at the target name is caught` |
| P got a file just before staging, and staging deleted it (5e) | 5 | P is read right before. Not empty: another P, or staff | `never stages onto an episode that has gained a file` |
| P's own release replaced our staged copy. The exchange put it on E, and the delete removed the old file (5e) | 6, 2 | P's id, path and size are compared before the exchange, and E's new size before the delete | `does not exchange when P holds another file than the staged one`; `does not delete when E's new file has another size than the staged one` |
| A download id on the first entry made Sonarr delete the old file (3b) | 6 | Never sent | `never sends a download id in the exchange` |
| A scan ran inside the exchange. E ended on the old file, or on nothing. 5 of 20 scans started at random moments ended wrong. No bytes were lost (5f) | 6 | Waits for scans before, also for those that are due. After, a wrong end is read back and the command sent once more | `waits while a scan, refresh or import of the series is queued or running`; `goes on from what it finds when the exchange was half done`; `… inside the first command empties the episode: the same pass puts that right` |
| A file put on E's old path by hand after the exchange was deleted, because Sonarr still reported the old size (5d) | 2 | `RescanSeries`, wait, then read | `rescans before the delete and keeps an old file whose size changed` |
| An undo sent during the exchange was joined to it and never ran (5c) | 6 | Waits until nothing is queued or running | `sends no repeat or undo while an import is queued or running` |
| A command queued when Sonarr was killed ran after the restart (5c) | 6 | The same wait before anything is read or sent | `waits for an import left over from before a restart` |
| The exchange named one of a pair. The other episode had no file (5g) | 6 | Every episode of both files is named | `names every episode of a two-episode file in the exchange` |
| Sonarr was killed in the staging copy and started again. It listed no download until its first round. The engine took the download for lost, asked for another release, and then ended because of its own first download. A partial file stayed at P's name (the engine's own run 011) | 5 | An empty queue counts as a lost download, or as a removed one, only after 10 minutes in which the download client did not have it either, or one minute when the run ends (decision 11). After a staging import with no file on P, one scan shows what lies there | `recovers from a Sonarr killed in the staging copy, with the job still in the client`; `leaves no partial file behind when it is stopped after a Sonarr killed in the staging copy`; `uses a copy that was whole on the disk before Sonarr was killed, and had no record` |
| Import straight onto E: a failed write, a kill in the copy and a stray file at the target name each lost the old file (6b) | No usable spare episode | Never done | `downloads nothing when the show has no usable spare episode` |

**Bypasses that remain, and what each can cost.** None of these is closed by what is built. All of them are shorter with a
shorter hold. Decision 14 would close the first six ("The gap while nobody looks").

| What | Why it stays | What it can cost |
|---|---|---|
| Sonarr stops, or gives up on a client that takes more than 100 seconds to answer, between its download client taking our grab and its history recording it | Nothing holds that download, and Sonarr's first round imports it. A live worker takes it out within the same pass, in the client itself when Sonarr is away and the client will soon have fetched it. **Known limit: that needs a pass that is running, and some seconds between Sonarr's start and its first round.** That round comes 30 seconds after the start, or 5 seconds after any other grab. When it comes within 6 seconds, a running pass can be too late too. When the worker dies as well, as when the node of both restarts, or when a pass ends after its 30 minutes with the job still there, the next pass can come too late. See "How long nobody looks" below | The old file, replaced by a copy no one checked. It is the release the run had chosen. The run ends `superseded` and staff are told |
| A download that nothing holds is being unpacked, also when Sonarr comes back just then, so the client ignores its delete until it is done, and Sonarr's round comes before the next request | The client has no other way to stop it | The same as above. The run then says that it was its own download |
| An image from before v0.134.0 runs while a run is open | It does not know the exchange and the mark as they are now | The old file. OPS-004 section 2 forbids that rollback with a run open |
| The finished job, or an older one of the episode, is retried in either SABnzbd, or the same release is grabbed for E, just before Sonarr's next round | Sonarr imports within about a minute, and the worker looks about every two | The old file, replaced by a copy no one checked. It is the same release the run had chosen |
| A script or a person sends a path-only `DownloadedEpisodesScan` | Sonarr then has no download id to compare | The same |
| Sonarr takes a better release for E by itself (RSS) while ours is held | Its own upgrades are outside this design | The old file, as with any upgrade today. E holds Sonarr's choice |
| Someone changes E's or P's file, or a download lands on E, in the seconds between the last read and the exchange, the way back or the delete | Reading and writing are two calls | The hand-placed file, or the old one |
| P gets a file in the seconds between the read and staging | The same | P's new file, never E's |
| A person or a tool starts a scan, refresh or housekeeping in the milliseconds of the exchange | Sonarr runs these beside imports | Nothing while the worker lives and Sonarr answers again within 30 minutes: the same pass repairs it. The old file only together with four other things (decision 6, "What is left open") |
| A copy passes every check and is still wrong | No check sees the picture | The old file. No recycle bin is set (Q-15) |

**How long nobody looks**, between two passes of one run. Sonarr needs 30 seconds after its start, and a job starts every minute at
the most often, so **no schedule closes this gap**:

| Situation | Longest gap, with a start of the job every N minutes |
|---|---|
| The run is the only one open | N |
| The worker's pod was lost in the middle of a pass | 5 minutes (the lease) + N |
| The worker's node was lost | No bound. The old pod can stay `Terminating`, and the job starts no other one until that is gone |
| Four other runs are slow at the same time | About 30 minutes + N, also when the pod was lost |

N is the time from one start to the next until the new pod is at work, so the pod's own start is part of it.

**A pass that is running is not always in time either.** Sonarr did not write the grab down and is back at once, and the small
job is finished. Against the test stand-in, 25 moments of Sonarr's return for each time between its start and its first round
(review, 2026-12-29):

| Seconds from Sonarr's start to its round | 1 to 3 | 4 | 5 | 6 | 7 and more |
|---|---|---|---|---|---|
| Old file lost, of 25 | 25 each | 17 | 9 | 1 | 0 |

By itself Sonarr has its first round after 30 seconds. An earlier one needs a grab or an import by somebody else right after the
start. And a job that is being unpacked when Sonarr returns cannot be taken out before that is done, because SABnzbd ignores the
delete. Then it is a race between the next request, 6 seconds at the most, and Sonarr's round. That one was read in the
sources and not run.

The gap between passes costs a file only when three things meet: Sonarr did not write the grab down, the job is not taken out in the pass that
sent it, and Sonarr has a round before the next pass. A download that Sonarr did write down is held by Sonarr itself, and no gap
matters to it. For a schedule the Keep Mark (decision 14) closes it, but for what decision 6 lists under "What is left open".

When a bypass has already replaced E's file, the run ends `superseded`, never `completed`, and staff get a ticket that says
the old file is gone.

#### Decision 15: the schedule, and who is told of a run that needs a person

Built 2026-12-30 (OP1614). The engine does nothing else to a file than before.

**The schedule** is the CronJob `sync-episode-fix` in haynes-ops: every 2 minutes, one job at a time. While the switch is off it reads
the database and ends or takes back what was started.

| Question | Answer |
|---|---|
| Two jobs at once, or one started by hand beside it | `concurrencyPolicy: Forbid` prevents the first. Both are harmless: one worker has a run, by its lease |
| How long can a job be? | **3.5 hours at the worst**, seconds when nothing is open. Runs that were taken up are looked at again for 30 minutes. A run that had no pass in this job yet gets its first within an hour of the start; until OP1614 that had no end, so new runs could keep one job going without limit. That pass takes 30 minutes, and in the exchange up to four times 30 more (decision 6) |
| Its time limit | `activeDeadlineSeconds` 4 hours. A shorter one kills the worker just while the exchange is half done |
| The slots a long job ran over | Skipped. `startingDeadlineSeconds` 300 lets the newest one start as soon as the job ends |
| A job that fails | `backoffLimit: 0`. A retry would find the lease taken; the next slot is the retry |
| The worker is killed: a node is drained, memory runs out, the time limit | It ends at once, without a clean-up, and none is needed: every write has its intent saved first. The next pass comes when the lease has run out: 5 minutes, plus up to 2, plus the pod's start. Meanwhile the Keep Mark holds the old file, but for what decision 6 lists under "What is left open" |
| The worker's node is lost | The old pod stays `Terminating` and Kubernetes starts no other job until it is gone. No bound. `EpisodeFixScheduleDead` fires after about an hour and a quarter |

**Who is told.** A viewer's failed run files a ticket (ADR-130 C-05). A run that staff started files none. For both, the worker writes one log line,
`[episode-fix] needs_person`, at level `error`, with `runId`, `show`, `episode`, `state`, `why` and `since`. Two rules in Loki
match it: `EpisodeFixNeedsPerson` reaches the phone at any hour, and `EpisodeFixToLookAt` from 9 to 21 o'clock New York time, for a run that only has
reasons that can wait. A reason that the rules do not know is not one of those. `why` has one or more of:

| `why` | When | What ends it | Hour |
|---|---|---|---|
| `overdue` | The run is still open an hour after its 24 hours. Also when every pass breaks off, or no pass takes it up | The run ends | any |
| `mark_left` | The run ended and one of its files still has the Keep Mark | `fix-unmark`. When the marked file is gone from the show, that closes the mark and the run becomes an `old_file` | day |
| `held` | The switch holds it, and its deadline was a day ago. That is always a run that has exchanged its files: any other one ends at its deadline and takes its mark off, also while the switch is off | The switch goes on and the run ends | day |
| `needs_staff` | It ended as `needs_staff` | `fix-close` | any |
| `old_file` | It ended, and the old file was not at its place, or nobody could look (`ending.oldFileInDoubt`), or `fix-unmark` found that a marked file is gone from the show. It has to have asked for something first: before that, a file that is replaced is an ordinary upgrade. A run whose show left Sonarr meanwhile counts too | `fix-close` | any |

None of these is written for a healthy run, one that waits within its time, or an open one that the switch holds for less than that. **An ended run is told
with the switch off as well:** the switch stops the engine, and it does not make a lost file less lost.

**Why no window can miss it, and how it stops.** The lines come from the database and not from what this pass did. Ended runs are told at
the start of every job, and an open one after its pass. So a run is told every 2 minutes until
its record is closed. The alert looks back an hour. A job can take 3.5, so inside a long job all of them are told again every 30 minutes, and the alert
does not end and page anew. It ends within about an hour of the closing. `fix-close --run <id>` prints what it would close, where the old file was, and that
it has looked at neither Sonarr nor the disk. With `--apply` it writes `ending.closedAt` and an entry in the Fix Request's trail, and nothing in Sonarr. It is refused while the run is open and while a mark is on, so that nobody closes over
one. Neither command needs an edit of the database.

**A worker that does not run writes no line.** Two rules on kube-state-metrics need nothing of it (haynes-ops
`prometheusrule.yaml`): `EpisodeFixScheduleDead`, when no job has succeeded for an hour or the CronJob is gone, unless one job's pod has
really been at work for that long; and `EpisodeFixJobStuck`, after 4 hours and a quarter whatever the pod says. Both reach the phone by day only, because the Keep Mark holds the old file
meanwhile. A job fails when a pass breaks
off on an error of the app, or when the runs that need a person cannot be read (the repairs go on then), so a run that fails every time is told this way within about an hour and a quarter, a day before it is overdue. The rules cannot know
whether a run is open, because only the database does. So they fire while none is, too.

**Which image may take over.** `fix-open` used to forbid every change of the image while a run is open or the engine is on. With a
schedule the engine is on all the time, so that would forbid every rollout. What is true:

- A job keeps the image it started with. The first job of the new image starts after it, and takes the run over as after a killed one.
  A migration runs while an old job works, so one on these two tables may only add.
- The older janitor beside a marked run imported nothing (R10), and an older image finished a marked run (R16).
- So the change is safe in both directions between images that save the same things on a run and know them. The first such image is the one with OP1629, whose new
  cause an older one does not know ("Another show of the same name", above). Before that it was the one with OP1623,
  which saves which SABnzbd a grab named (decision 11). One from before that looks for every download in the first SABnzbd, finds none of the
  second, and takes the mark off while that one still has it.
- Older jobs beside the new image for some minutes of that rollout are safe without the switch, because no download can go to the second
  SABnzbd before its key is installed. **The key is installed only when no job and no pod of an older image is left.**
- **The first Fix of a tagged show then waits for one more thing: every `sync-episode-fix` job that started before the key has ended.** A
  job has the keys it started with. One of this image without the key can take up such a run, and ends it as "this app cannot look
  into that client". Nothing is lost by that, but the Fix is.

**The rule: a rollout to a newer image needs nothing. Before a rollback, `fix-open --to <tag>`; 0 means go.** For an image that can take a run over it
always says 0. An older image needs the engine off and no run open. For a tag newer than the running
image it says 4: this image cannot know, and the release notes decide. The image knows its own release from `/sync/release.json`, which the
Dockerfile puts there. After a rollback to v0.135 or later the engine can be on again. Not with v0.134 or older: it has no end to its jobs, and says of no run
that it needs a person. `fix-open --to` says so for such a tag, also when it answers 0.

**How the image knows the number.** Which release a change gets is decided later, by what is merged first. So the code names the last release
*without* the change, which exists: `EPISODE_FIX_LAST_IMAGE_BEFORE` in `episode-fix-worker.ts`, with a part of the change's title. A test reads the
changelog: the first release after that one has to have that part. It is long enough that a line about something else, such as its documentation, does not pass. When another release comes first, the test fails in the branch as soon as `main` is merged into it,
which branch protection asks for. When the title lost that part, it fails in the release PR, before there is an image.

**A release that an older image cannot share a run with.** Whoever changes what is saved on a run so that an older image could not go on with it sets
that constant in the same change. When older jobs and pods beside the new worker can do harm, its notes say "one-press Fix: switch
off first". An image that exists can be installed by Renovate or by anyone, so **the engine is switched off, and no run is open, before the release PR of that version
is merged**, that is, before its image exists (OPS-004 section 2).

Tests: describe `a run that needs a person is told on every start, until staff close it (decision 15)`; `begins no first pass after
the time of two`; `tells again of each run that needs a person while one pass goes on for long`; `writes a line that an alert can match` (`@hnet/sync`). After every test of the engine, the ended runs that are told are exactly
those that need a person. The alert rules have their own in haynes-ops.

#### The gap while nobody looks: comparison and proposal

**Proposed, 2026-12-29. Read in the sources of Sonarr 4.0.20.3012 and SABnzbd 5.2.0. The core of B was also run by hand ("Tried by
hand", below). The coordinator takes B, with D beside it. B was built on 2026-12-30 ("As built", below).**

The test for each candidate: the app is dead for hours from any moment on, and Sonarr and SABnzbd restart at will. Are the old
file's bytes still there, without anybody acting?

| | A. Old file to P first, E empty | **B. The Keep Mark** | C. The app gives the job to SABnzbd itself | D. Sonarr's recycle bin | E. Grab paused, resume after the hold is read |
|---|---|---|---|---|---|
| Passes the test | **No.** On P, the old file can be replaced by P's own release. It passes only with B's mark on it | **Yes**, with one exception (below) | Yes | For 7 days, then no | Yes, for the unrecorded grab only, but there without B's exception: it does not matter what the file reads as |
| Why | Nothing is on E to delete | Sonarr runs its upgrade check on every automatic import, with or without a grab record | Sonarr never lists the job | The import still happens. The old file is moved, not deleted | A paused job never finishes, so there is nothing to import |
| New writes | None | One: a file's quality (`PUT /episodefile/bulk`) | A new job in SABnzbd, with the indexer's address and key | None by the app. One owner setting | Resume one job in SABnzbd. One owner setting: a second, paused client entry in Sonarr |
| A dead worker leaves | E empty. RSS or a search of missing episodes fills it with an unchecked copy | A file that reads as top quality, so no upgrades for it. A job Sonarr reports as blocked. The next pass, or staff, takes both back | A job nobody imports | An unchecked copy on E. Staff bring the old file back by hand | A paused job |
| Viewer and Plex meanwhile | Plex plays the old file as before, because its name does not change. Sonarr, Seerr and this site say "missing" | Nothing changes. No event is sent and no file is touched | Nothing changes | The unchecked copy plays | Nothing changes |
| Watch state | Unchanged | Unchanged | Unchanged | Unchanged | Unchanged |
| Two file servers | Records only | Records only | As today | Shows on the other server: a copy between servers for each deleted file | As today |
| Shows without a spare | No | Protected, but the new copy still has no place to be checked | Same | Opens a way (Q-16) | Same |
| New failure modes | The copy is checked on E, after the import. An import that fails leaves E empty | A mark left behind. A mark on while a person looks at Sonarr. A race with a scan that writes the same record | The owner's routing by tags is passed by. Sonarr's failed-download handling, blocklist, indexer limits and history do not see the job | A bin that is full or cannot be written to stops every upgrade and delete in Sonarr, and loses nothing | Someone who changes the job's priority starts it |
| Build and prove | Medium | Small: one write, two steps, one staff command. Rig cases below | Large | None. One rig case | Small, and an owner setting |
| Verdict | Dropped | **Recommended** | Dropped: it works, and breaks too much | **Recommended beside B**, for what B cannot see | Fallback if the rig refutes B |

Also read and dropped:

- **Pushing the release to Sonarr under a title that names P** (`release/push`). It needs the indexer's address with its key, and
  writes a false name into Sonarr's history and blocklist.
- **A client entry without a category.** Sonarr skips a job without history only when its category is blank, and SABnzbd reports such a
  job as `*`.
- **Turning off Sonarr's Completed Download Handling.** It stops every automatic import for everybody.

**How the mark works.** The mark is the last entry of the show's own quality profile, allowed or not, with version 99 and real 99.

**Live, read 2026-12-29:** all 1,106 shows use one profile, "FHD-UHD". Upgrades are allowed. Its last entry is **Bluray-2160p Remux**,
which is allowed and is also the cutoff. Propers and Repacks is on **Do Not Prefer**. 34 custom formats have a score; the cutoff score
is 500. Renaming episodes is on. So the mark is Bluray-2160p Remux, and the exception below is live.

- Sonarr compares by the place in the profile first. Whatever stands lower is "Not an upgrade for existing episode file(s)", whatever
  its score, and with every setting for propers and repacks.
- **The exception:** a copy that itself reads as that last entry. With Do Not Prefer the revision is not compared, so only the
  custom-format score is left, and **an equal score passes**. It is compared with the score of the marked file, which can differ from the
  file's real one when a format looks at quality or resolution.
- **So the run takes no release with "remux" in its name, at any resolution.** Sonarr takes the resolution from the picture, so a "1080p
  Remux" with a 2160p picture reads as the last entry. An episode for which only such releases exist goes to staff.
- **What is left of it:** a file inside whose own name, or whose MKV title, says Remux, while the release's name does not. The old file is
  lost only when all of this is true as well: the picture is 2160p or the name says so, the score is not lower than the marked file's,
  Sonarr did not write the grab down, and no pass takes the job out before Sonarr's round.
- **The profile is read again before every grab, with the propers setting.** recyclarr writes the profile every day. When the mark is no
  longer the last entry, nothing is grabbed: the run takes the mark off and sets the new one, and it has no download at that moment.
  When the last entry is a group, all its members compare as equal, so no run starts.
- A refused job without a grab record is blocked. Nothing is deleted, marked failed or searched. **Sonarr tries it again every
  round**, so the mark must outlive the job.
- RSS and automatic searches for E are refused by the same comparison. Their exception is narrower: a release of the last entry is taken
  only when its score is higher than the marked file's by the profile's increment, and the marked file is below the cutoff score.
- A search made while the mark is on lists every release as worse than the file. The run already ignores that reason
  (`chooseReplacement`). It must compare group and quality with the original quality it saved, not with the mark.
- ManualImport runs no checks, so staging, exchange and undo work as before. So do rename and delete by id.
- The exchange sends the mark with both files, so nothing can replace the old one on P or the new one on E. The new file gets its own quality back right
  after the delete.
- A rescan or a rename by somebody else keeps the mark. A rename while marked **writes the false quality into the file's name**. No bytes
  are lost, and the run ends because the path changed, as today. Its report names the false name. A rename after the mark is off puts
  the right name back.
- The mark is lost when Sonarr drops the record during a scan: the file or the show's folder is gone
  (decision 13), or no episode is linked to the file any more, as when TVDB removes or renumbers E. An import onto E can then go through.
  In the last case the old bytes stay on the disk without a record. A record that is made again takes its quality from the file's name
  and its picture: right when the name is right, false after a rename while marked.
- This app's own Import Check treats "not an upgrade" as a refusal, also in older images.
- **Who hears of a blocked job:** every Sonarr connection with "On Manual Interaction Required" on, once per job and again after each
  start of Sonarr, because it remembers this only in memory. `fix-census` lists those connections (A9). This app does nothing with that
  event. Sonarr's own queue shows the job as blocked.

**The steps.** The old file is marked from before the grab until it is deleted, or is on E with our download gone. The new file is marked from command 1 of the
exchange until the old one is deleted. When the run finds the old file on E without its mark after the exchange was sent, by somebody's hand or a scan, it marks it
again before it decides anything else: a retried copy can be in the queue.

| # | Saved first | Write | Read back | If the app dies right after |
|---|---|---|---|---|
| 1. Choose | | None. Reads the profile, the propers setting and E's file | | Starts again |
| 2. Mark | File id, path, size, original quality, the mark | Waits until no scan, refresh, rename or import of the show is queued or running. Then the quality of that one file id | Same id, path and size, and exactly the mark | E is marked or not, and there is no download. The next pass reads it, and marks again only when the original quality is still there |
| 3. Grab on P | As today | Only when reads right before it show the mark on E, the same last entry and the same propers setting | As today (decision 3). **After a 409 the run keeps looking for 20 seconds**, where one look was enough before: a job that shows up later would come after the mark is off | **Recorded:** held as today. **Not recorded:** Sonarr blocks it in every round. The next pass takes it out (decision 11) |
| 4. Stage, check | As today | As today. A copy that fails is removed, and step 3 follows with the next one. The mark stays on | As today | As today. E keeps the marked file |
| 5. Exchange | Both entries, and the new file's own quality | Decision 6 | Both sides, when nothing works on the show | E has one of the two files with the mark, wherever it stopped. The next step goes by what it finds. An undo sends the mark too |
| 6. Delete the old file | As today, and the new file's own quality | The delete, only when no download of a Fix is left. Then the new file's own quality, then the rename | As today. A scan can write the mark back, so it is read again when the show is quiet | As today. The next pass takes the mark off the new file. After 24 hours without success the run completes, and staff are told |
| 7. Any other end | The original quality | First the download is proved gone and Sonarr's rounds are waited for (decisions 3 and 11). Then the quality goes back, on the file with the saved id, or after an undo with the saved path and size, and only when it still has exactly the mark. It waits for a quiet show first, as in step 2 | The original quality. Then once more after the show is quiet again: a scan that read the record before can write the mark back | Read again. Sending it twice is harmless |

- **The run does not end before step 7 is read back.** Another quality than the mark means that somebody changed it: it is left alone.
- **Which file is whose.** Both have the same mark, so the run saves Sonarr's id of each after the exchange, which a rename keeps. A file is told by that id; by its path and size, which stay when a
  scan makes the record anew; and when both have changed, by its size together with the mark, on the file or in its name. When the two files have one size, that says nothing. **The one never
  gets the other's quality.** When nothing fits, the report and `fix-unmark` name "a marked file of unknown origin", nothing is written to it, and the run's record stays open. The report says that the mark keeps
  imports off the old file only when that file is on an episode. When it is on none, it says that nothing protects it.
- **An end that leaves the old file on P, or nowhere** (`needs_staff`) keeps both marks, and the report names each file with its own quality. `fix-unmark` takes them
  off one by one. **It refuses the new file while the old one is on the disk without an episode**, or while that folder cannot be read, and says what to do first.
- **A staff listing finds marks left behind:** every file in Sonarr with version 99 and real 99 that belongs to no open run. An older image
  that finishes a marked run leaves one, because it does not know step 7. A schedule needs this listing.
- **Off** (the switch) keeps the mark of an open run. `fix-open` and `fix-show` print it.
- **A missing episode** has no file to protect and gets no mark. **A two-episode file** is one record, so one mark.
- **This site** must not show a marked file's quality. The nightly metadata refresh reads a show's resolution from those records.
- **Bazarr** probably takes a file's quality from Sonarr for its subtitle score. That was not read. While a mark is on for hours, a
  subtitle search for E can score wrongly. It costs nothing else.
- The writer is `episode-fix-run.ts` through `@hnet/arr/write`. Hard rule 4 and ADR-130 name the write in the PR that builds it.

**As built, 2026-12-30.** The steps above hold, with these differences:

- **Step 2 happens at the end of "choose"**, once a release was found, so a run that finds nothing writes nothing. "Grab" then reads the
  profile, the propers setting and the file once more right before it sends. When the mark had to be written there, everything is read again first.
- **When the last entry of the profile changes, the new mark is written over the old one.** It does not come off in between. When it
  becomes a group, the run ends and downloads nothing.
- **Also refused: a release that Sonarr itself reads as the last entry**, whatever its name says. Only while there is a file to protect.
  When a run finds nothing else, its reason says how many it left out for this. `fix-plan --search` names them.
- **The writes belong to the run, not to a release:** `episode_fix_runs.keep_mark` (migration 0120) has the file's own quality, every mark
  written, and the intent and result of each write. A write counts only when the show is quiet afterwards and the read shows it.
- **A download with the name of a release the run sent for, which nothing proves to be its own** (a retry has a new id), is left alone, as
  before. If it is there when the run ends, the mark stays. The report names the ids and the command.
- **One rule for taking a mark off, for the engine and for `fix-unmark`** (`beforeUnmark`, after the review of 2026-12-30). It asks for the
  downloads of every run about this file or episode, not only of its own: a second run that takes the mark over and ends before its grab
  used to take it off while the first one's copy was there. The order: the downloads; when none is left, the end of the round of Sonarr's
  that is running; a quiet show; the file; and the downloads once more, right before the write. When Sonarr or the download client does
  not answer, the mark stays: the run stays open and says so in its report an hour after its deadline, and the staff command writes nothing.
- **At a takeover the later run answers for the mark.** The earlier run is closed for it (`kept: false`, with an audit entry), so
  `fix-open` names one run. The later one also knows the mark it found, in case the profile has changed since. When staff take a mark off,
  it is closed for every ended run about that file.
- **A mark that an earlier run left** is recognised by the next run, which takes the file's own quality from that run's record. Without such
  a record it downloads nothing. `fix-plan` compares group and quality with that own quality too.
- **When somebody has changed the old file during the run** (another size), the mark still comes off. The report says that the quality in
  Sonarr is the old file's and that nobody has read it from this one.
- **Staff:** `fix-open` and `fix-show` print the mark, also of ended runs that left one. `fix-marks` reads every show once and lists each
  marked file with its run. `fix-unmark --run <id>` says what it would write, and writes it with `--apply`. It refuses while the run or
  another Fix of the show is open, and while a download of any run about that file is left. With `--file` it takes only a file that has the
  mark, or the size of the run's old file. It is saved and audited like the run's own writes.
- **A failed delete at SABnzbd** (an error answer, or no connection) is asked again within the same pass, like one that SABnzbd ignored. It
  used to end the pass as an error of the app.
- **The nightly metadata refresh leaves a marked file out** of a show's resolution.
- **Off, with no open run, nothing is read or written that was not before.**

**A Remux that shows only inside the download, before the import.** Not built. Read in the sources and seen on the rig:

- SABnzbd's file list names only the posted files, so archive volumes, and only while the job is in its queue. It shows the video's
  name when that was posted without an archive. It never shows an MKV title.
- SABnzbd's history names the video itself when a finished job holds only that one file. The engine reads that list already.
- Sonarr's manual-import list for the finished job, and its record of the staged copy on P, show the quality it reads from name, title and picture.

So nothing sees it for certain before the job is finished. The last two are cheap, but they need a pass between that moment and Sonarr's next
round, about a minute. They help when a pass is at work, and not when nobody looks, which is what the mark is for.

**What stays open with the mark:**

- a person who imports by hand in Sonarr, or changes or deletes the file: no check runs for that;
- a file that reads as the last entry of the profile though its release name does not say so (the exception above);
- E is removed or renumbered at TVDB while marked, or its file or folder is away during a scan;
- the moments between a read and a write around the exchange;
- **a scan, refresh or housekeeping inside the milliseconds of the exchange, together with four other things** (decision 6, "What is left open"). Shown on the rig;
- **a marked file with a new path and a new size, while two runs of the show each miss their file.** All marks of a profile are equal, so nothing says
  whose it is. `fix-unmark` refuses until staff name the file. It never takes a file that another run started with, not even with `--file`, and it asks for
  the downloads of the episodes that the file is on now as well as for those of the run;
- a job that somebody retries after the mark is off;
- **a change of the show's quality profile while a download is out** (by hand, or by recyclarr's daily sync). When an entry comes to stand
  above the mark's, Sonarr takes a file of that entry over the marked one. The run sees a new profile only before its next grab;
- **a write that Sonarr carries out after the app has given up on it.** The run read the file before that and may have ended, so the
  mark is there and no run says so. Nothing is lost by it. `fix-marks` finds it, and `fix-unmark` takes it off. **The same with a write that
  takes a mark off:** it can come so late that a later run has marked the file again, and then that run's mark is gone. That run reads the
  mark once more right before its grab, so only a write that comes after that read does harm;
- a copy that passes every check and is wrong. Only the recycle bin helps there.

**A stronger form, for later, and the owner's choice:** put a quality that nobody gets, such as Raw-HD, in the last place of the profile,
not allowed. A Remux then stands lower than the mark and is refused like everything else, and the run could take Remux releases again.
Costs: a change to the one profile all shows use, through recyclarr's file in haynes-ops, which must keep that place at every sync; and a
file that really reads as Raw-HD would count as the best. It is an option and no condition.

**Tried by hand, 2026-12-29** (rig runs 041 to 043, `sab/scripts/mark.py`). The disposable Sonarr 4.0.20.3012 and the real SABnzbd 5.2.0, no
engine code, generated video. Profile, cutoff, propers setting and renaming as live; five scored formats, two of them by resolution. The
old file is WEBDL-1080p, score 30, and 70 while marked. "Not recorded" means that Sonarr was killed after SABnzbd had taken the job and
before Sonarr heard of it; its history then had nothing. Rounds are counted by Sonarr's own reads of SABnzbd's history: at least the first
of each case came by Sonarr's timer, and some of the later ones were asked for by command.

| Case | Result |
|---|---|
| 2, control: not recorded, no mark | **Lost in the first round**, 63 seconds after the start. Equal quality, score 310 |
| 1: the same with the mark. 3 rounds by its timer, then both restarted, then 6 more, 3 of them by its timer | **Kept:** same id, path, size and bytes. The queue says `importBlocked`, "Not an upgrade for existing episode file(s). Existing quality: Bluray-2160p Remux. New Quality WEBDL-1080p." Nothing was removed, blocklisted or marked failed |
| 3: recorded for E, WEBDL-2160p, score 950. A restart, 6 rounds | **Kept.** `importPending`, the same text |
| 3, control: the mark taken off while that job was still there | **Lost** in the next rounds. The mark must outlive the job |
| 4: rescan and rename while marked, then not recorded, 5 rounds | **Kept.** The name became "... Bluray-2160p Remux Proper REAL.mkv". After the mark was off and a second rename: the first name again, and every field as before |
| 4b: the record lost while marked, and made again | Not renamed: WEBDL-1080p from the name, right. Renamed: Bluray-1080p Remux, version 2, real 1, **false**, and no longer the mark |
| 5: release and file say 2160p Remux | **Lost** at a higher score (950) **and at an equal one** (70). Kept at a lower one (50) |
| 5: release and name say 1080p Remux, the picture is 2160p | **Lost** (950) |
| 5: the release says WEB-DL 1080p, and the file's name inside says 2160p Remux | **Lost** (950) |
| 5: release and file name say WEB-DL 1080p, and the MKV title says 2160p Remux | **Lost** at an equal score |
| 5: release and file name say WEB-DL 1080p, the picture is 2160p, no title | **Kept:** it reads as WEBDL-2160p |
| 6: the job removed, then the mark off | Every field of the record as before: quality, version 1, real 0, formats, score 30. Kept over 3 more rounds and a scan |

Not tried in those hand runs: a recorded job retried, RSS, a job being unpacked, the exchange, and anything of the engine. Those stay in the list below.

**Proof on the disposable Sonarr and SABnzbd.** Generated video only. Every case passes when E's old file is there with its exact path
and size, and nothing of ours is left behind at the end. It fails on any other end.

| Case | What is done | Passes when also |
|---|---|---|
| R1 | Sonarr is killed between client and history, is back at once, and no pass runs for 10 rounds. Both are restarted twice in that time | The job is blocked with "Not an upgrade", and the next pass removes it and then the mark |
| R2 | R1 with a release of a higher allowed quality, with a repack, and with a higher score; each with every propers setting | The same |
| R3 | R1 with a file that reads as the last entry of the profile | It is refused, but for Do Not Prefer with a score that is not lower. **There the loss is expected** (it was seen, above), and the run must not take a release that says "remux" |
| R4 | The finished job is retried under a new id; the same release is grabbed for E; a path-only scan is sent. No pass runs | The same as R1 |
| R5 | RSS and an automatic search for E offer a better release, and one of the last entry with a higher score | No grab, but for the last one. **There a grab is expected** when the marked file is below the cutoff score |
| R6 | The job is being unpacked when Sonarr returns | The same as R1 |
| R7 | A scan that has yet to read media info, a refresh and a rename run while the mark is set and taken off, and while it is on | The mark is there before every grab, and the original quality at the end |
| R8 | The worker is killed before and after each write of steps 2, 3, 5 and 7, and stays dead for 10 rounds | The next pass ends the run |
| R9 | A run ends while its job is still blocked, or the client is away | The mark stays until the job is gone |
| R10 | The previous image's janitor runs beside a marked run, with a recorded and an unrecorded download | It imports nothing |
| R11 | Exchange, undo, delete and rename with the mark on, and Sonarr killed inside the exchange. P's own release arrives between exchange and delete. Also a two-episode file | After a whole exchange the old file is marked on P, and the new one has its own quality |
| R12 | A recycle bin on another file system: an upgrade, a delete, a copy that fails halfway, and a restore by hand | The old file is in the bin or in its place, whole. After the restore it is on E |
| R13 | The engine is offered a 1080p Remux with a 2160p picture. By hand: the same, a Remux name inside, and a Remux MKV title, each at an exactly equal score | The engine does not take it, and says why. By hand **the loss is expected**, as above |
| R14 | Under an open mark the profile's last entry changes, becomes a group, or the propers setting changes | No grab with an old mark. With a group no run starts |
| R15 | A scan that reads media info begins before step 7 and writes after it | The original quality at the end |
| R16 | An older image finishes a marked run | The staff listing names the file, and the staff command takes the mark off |
| R17 | E is renumbered, and E is removed, while marked and with an unrecorded job | The old bytes are on the disk. The run ends for staff |
| R18 | A rename while marked, then the record is lost and made again | The report names the false name. After the staff command and a rename the first name and quality are back |
| R19 | A grab answers 409, and its job shows up in the client 1, 10 and 19 seconds later | The job is found and removed before the mark comes off |

**Results on the rig, with the engine itself** (2026-12-30, commit `8c20e891`, runs keep-005, keep-006 and full-keep-01). Every case ran to
its end on that commit. R12 was not asked for: no recycle bin is used.

| Case | Result |
|---|---|
| R1 | **Kept.** 10 rounds, all by Sonarr's own timer, in 9.1 minutes with no pass, both programs restarted twice. `importBlocked`, "Not an upgrade". The next pass took the job out, and then the mark. Every field of the record as before |
| R2 | **Kept**, all nine: 2160p WEB-DL, a PROPER of another group, and a higher score, each with every propers setting. A repack by the current file's own group never gets this far, because the run takes nothing of the same group and quality |
| R3 | Do Not Prefer and a higher score: **lost, as expected**. The run ends `superseded`, says so, and deletes nothing. The other two settings: **kept** |
| R4 | **Kept.** SABnzbd's own Retry finished the job under a new id. The run left it alone, ended with the mark on, and `fix-open` and `fix-marks` listed it. `fix-unmark` refused while that job was there, and worked once it was gone |
| R5 | A search and an RSS round grabbed nothing. A 2160p Remux of a higher score was grabbed, **as expected**. The control without a mark grabbed a normal release |
| R6 | **Kept**, over 4 rounds during the unpacking and 10 after it |
| R7 | The mark was on at every grab, and the first record was back at the end |
| R8 | **Before and after each write the next pass ended the run.** The grab: 10.5 minutes when the worker died before it, 0.3 minutes when it died after it. A worker that died before the grab ended the run without a repair until `8c20e891` |
| R9 | The run did not end, and the mark stayed, while SABnzbd did not answer or the job was still there |
| R10 | The janitor of the previous image imported nothing, with everything enforced and either kind of download |
| R11 | **Right in all four:** the exchange, Sonarr killed inside it, a two-episode file, and the way back. The way back was sent by hand (OPS-020 section 4). The engine's own undo is covered by unit tests only |
| R13 | The engine took no release that says "remux", and its reason and `fix-plan` say so. By hand, all three were **lost, as expected** |
| R14 | A new last entry and a new propers setting: the mark was written again before the grab. A group: nothing was downloaded |
| R15 | The scan wrote the mark back once. The run saw that and took it off again |
| R16 | The older image left the mark, `fix-marks` and `fix-open` listed it, and `fix-unmark` took it off. When the older image completed the run, no mark was left |
| R17 | The old bytes stayed on the disk. TVDB cannot be changed on the rig, so the episode's row in Sonarr's database was changed instead |
| R18 | The report names the false name and what to do. After `fix-unmark` and a rename the first name and quality were back |
| R19 | 1, 10 and 19 seconds: found and taken out before the mark came off |
| Before the mark: `due_0`, `unrecorded_removed`, `replace`, `failed_next` | **All right with the new order of steps.** In `due_0` and `unrecorded_removed` the app took out a job that Sonarr had not written down, and the next release replaced the file |

*Left behind.* When a finished download is taken out through Sonarr before one of Sonarr's rounds has seen it as finished, its folder stays on the
download disk and the report does not name it (R8 at the last write, R15). The same can hold for the folder of a failed job (R4). This was so before the
mark. It costs space, and no file is in danger.

*The rig's own waits.* In 4 of the 50 cases of keep-005 the case gave up while SABnzbd had no answer yet from the rig's news server. SABnzbd
starts such a connection again after its own 120 seconds, and the job is then done at 121. Without that a job took 1 to 4 seconds, but for the one whose unpacking was held.
Those 4 cases, and the 3 with a repack of the file's own group, ran again in keep-006 and passed.

**Two runs on one file, and a crash inside the exchange** (2026-12-30, commit `0b4195f4`, runs keep-012 and keep-013; the cases with two runs also at
`c1a4f669`, keep-007 to keep-011). The review of the build found that a second run could take
the mark off while the first one's copy was there. In each case below, a person presses Retry in SABnzbd on the first run's failed job, so a
finished copy is there under an id that no run knows. The first run ends with the mark on.

| Case | Result |
|---|---|
| C2: the second run takes the mark over and ends by itself before its own grab, because Sonarr cannot remove that copy | **Kept**, over 6 rounds. The mark stays, the report names the copy, and `fix-unmark` refuses for either run. It works once the copy is gone |
| C2, control: the first run by this engine, the second one by the engine as it was reviewed (`ce2bfc36`) | **Lost.** The second run took the mark off, and the next round imported the copy |
| C3: the second run has such a copy of its own, and staff name the first run | **Refused** for either run. Once the copy is gone it works by the first run's id as well, and `fix-open` lists neither |
| C4: a round of Sonarr has read the job, the job is removed, and staff take the mark off before Sonarr imports | The command waited for that round. Sonarr then refused the import, "Not an upgrade", and the command saw the job in its queue and refused. Asked again after the next round, it wrote |
| C4: a new copy arrives while the command waits for a scan | **Refused**, right before the write |
| D6: Sonarr is killed between the two entries of the exchange, and a copy of the release is finished when it is back. A pass runs after Sonarr's first round | **Kept.** The run marks the old file again under its new id, ends `not_fixed`, and names the copy. Six rounds later the file is there with the mark. `fix-unmark` refuses until the copy is gone |
| D6, control: the engine as it was reviewed (`ce2bfc36`) does that pass. This part of it is the same at `c1a4f669` | **Lost** |
| D6, and no pass runs (`D6 nobody looks`) | **Lost** in Sonarr's second round. The exchange was changed for it (decision 6) |

keep-012 has 114 checks that hold and one case that broke off, C4 with the round, because the rig's download did not finish in 40 seconds. That case
ran to its end in keep-013. `D6 nobody looks` is the one check there that does not hold.

At `0b4195f4` these passed as well: the exchange with the worker killed before and after it (R8), R11 (Sonarr killed inside, the way back by hand, a file with two
episodes), R15, a job that finishes at once, and a whole replacement.

**The bare proof of decision 6 (2026-12-30, keep-017 and keep-018).** Real Sonarr 4.0.20.3012 and SABnzbd, generated files, no engine. A database trigger refuses one write, then Sonarr is
killed. A finished copy is there each time, and "after it" means eight rounds, a scan and one more kill. Every file is told by its content.

| Case | Result |
|---|---|
| Sonarr stopped before, inside and after each command, both ways, with a copy of the same name (Do Not Prefer, Do Not Upgrade) and of another name (Prefer and Upgrade) | **Kept, every time**: E has the same file with its mark after it, and the library has the same bytes |
| Each single write of both commands and of the way back refused, then Sonarr killed | **Kept, every time.** The same command sent again finishes it |
| Command 2 with the old file's record there, and with it gone | The old bytes are on P with the mark, both times |
| Two episodes: stopped between the two ids, in each command | **Kept.** After command 1 one episode has the new file and the other the old one, both with the mark |
| Control: the old file first, stopped inside its first entry | **Lost** |
| Control: the new file on E without a mark | The new file is **lost** |
| The old file is named for another episode X | **Lost** when X has no file, a worse one or an equal one. Kept when X has a better one. X's own file only loses its record |
| An import is held, and the other commands are queued | `RescanSeries`, `RefreshSeries` and `Housekeeping` ran beside it. `ProcessMonitoredDownloads`, `RenameFiles` and `DownloadedEpisodesScan` waited |
| The housekeeping's own statement between the last two writes of command 1 | E has the id of nothing. Command 1 again puts it right. **With nobody there, a copy of the same name, eight rounds and a scan: lost** |
| The same in command 2 | E is untouched. Command 2 again puts it right |

**The engine of decision 6 on the rig (2026-12-30, keep-021 to keep-026 and two whole runs).** Real Sonarr 4.0.20.3012 and SABnzbd, generated files. Every file is told by its content.
Commit `a` is `a4d01d52`; `b` is `6bdefe64`, which changes only the look before a command and the first line of the report. "Nobody there" means eight rounds of Sonarr and a scan, in the
`half_` cases one more kill as well. **No check failed that was right, and one case lost the old file: the rest that decision 6 names.**

| Case | Result | Commit |
|---|---|---|
| Sonarr stopped inside or right after command 1, then nobody there, with a finished copy of the same name or of another one (`half_exchange_`, 4 cases) | **Kept, every time:** E has the old or the new file, with the mark. The next pass completes, or takes the exchange back and names the copy | record_same `a` and `b`, after_same `a`, the two of another name `b` |
| The same for command 2 (`half_park_`, 3 cases) | **Kept, every time.** Nothing is deleted while that copy is there. Then completed | record_same `a`, the others `b` |
| The housekeeping falls between the last two writes of command 1, and the worker lives (`gap_alive`) | Command 1 is sent again before any scan. Completed | `a` |
| The same, the worker is dead, and the schedule cannot be read when the next one comes (`schedule_unread`) | 1.1 seconds after its start a file with the mark is on E. Kept with nobody there. Completed | `a`, `b` |
| The same twice (`way_back`), and with the way back stopped inside as well (`undo_killed`) | The old file is on E again, with its own quality. In the second case its record has lost the release group | `a` |
| **The same, the worker is killed, a scan comes, and the next worker is killed at the write that marks the old file again. Then a finished copy of its name (`again_before`)** | **The old file is lost.** The run ends `needs_staff`, and its report begins with the loss. Killed after that write instead (`again_after`): kept | `b`; the control `a` |
| Half done for 25 and for 49 hours | At 25 hours the old file gets its place and the run completes. At 49 it ends as its deadline says, both files whole | `a` |
| The housekeeping is due in 2 minutes, or 3 hours overdue at Sonarr's start (`due_soon`, `overdue`) | Nothing is sent before it has ended, also by a pass 2 seconds after the start. Command 1 comes 2 to 3 seconds after it | `overdue` `a` and `b`, `due_soon` `b` |
| **A scan of the show was queued when Sonarr stopped, and the pass looks 0.85 seconds after Sonarr listens** (`queued_scan`; a lock on the database makes the start slower) | The schedule was empty, and **the list of commands was empty too**. Nothing was sent. Sonarr ran the scan, and the next pass completed | `b` |
| A download of another episode that Sonarr cannot import (`other_download`) | Nothing is sent until it is gone, then completed | `a`, `b` |
| Somebody lets Sonarr rename the marked files, after both commands and between them | Staff are told, and each file is named with its own quality. `fix-unmark` works for both, and refuses the new one while the old one has no place | `a` |
| A finished copy before command 1 (`copy_refuses`), or SABnzbd cannot be read (`client_away`) | Nothing of the exchange is sent. With the copy the run ends with the old file marked and names it. After SABnzbd is back it completes | `b` |
| Sonarr is asked for a release of E in the middle of the exchange (`fetched`) | It takes none. Completed | `b` |
| A run that the engine of `ce2bfc36` left half done (`older_run`) | Only the old file gets its place. Completed | `b` |
| The old file's name says another episode (`misnamed`) | Ends before any download, and asks for the rename | `b` |
| The worker killed right before and right after each command (`r8_`, 4 cases) | The next one goes on. Completed | `b` |
| Sonarr killed inside the exchange or inside the way back (`r11_exchange`, `r11_undo`) | Completed. After the way back, which a person asked for, the old file's record is as before the Fix | `b`; `a` |
| Two episodes in one file: a whole run (`r11_two`), and stopped between the two ids (`two_half`) | Completed. Stopped: each episode has a file with the mark, nothing is deleted, staff are told | `a` |
| A whole replacement (`replace`) | Completed. E went from the old file straight to the new one and never had none | `a`, `b` |
| Sonarr killed before it hears of our download, and its round is due at its first tick (`due_0`) | Completed, with a checked copy | `a` |

*What was wrong in the checks and not in the engine.* `replace` on `a` still expected the old order, the old file on P first. On `be72c1b0` (keep-020) `misnamed` and `client_away` broke off by
faults of the rig's own script. *What was a fault of the engine, found there and mended in `a`:* spare episodes with a gap between their numbers (decision 4), which stopped both cases with two episodes.

*Not on the rig:* a folder that is away. What the first line of the report then says is covered by tests only.

**The old file first in one command (2026-12-30, keep-014 to keep-016; `bd16014f`, never merged).** That version kept the old file when Sonarr was killed between the two entries and nobody
looked, where its control lost it. It lost it when Sonarr stopped inside the first entry, and its round came before the run's next step (keep-015, half a second). That is why
it was given up. Three checks of these runs were false, and not the engine: they counted a retried copy in the download folder as our own; they
expected that a scan puts the old file back over a better one; and one case ended because the rig's SABnzbd needed more than two minutes for a download.

*How the control loads the older engine.* `old-ce2bfc36` in the rig is that commit's source, and its `@hnet/domain` resolves inside that
folder. The engine file there has the hash that git has for the commit. The first control, in keep-010, kept the file and proves nothing:
it loaded the reviewer's worktree, which had moved to the new engine in the meantime. The results of keep-010 and keep-011 name only the
commit under test, for the control too. From keep-012 on they have the folder, the commit and the hash for each part.

*Why the second run did not end in keep-007 to keep-009.* In 007 Sonarr refused the second run's release, because it was no better than the
copy in its queue, so that run ended before it took the mark over. In 008 the rig gave up on a pass after 600 seconds. In 009 its passes of
one minute all fell inside the 10 minutes that the engine waits between two tries. In 010 the rig set the time of the refused removal back.
So the engine is not stuck there, but it is slow: a removal that is refused every time is repeated for up to 30 minutes, three times, with
10 minutes between, so such a run can stay in "grabbing" for about 1 hour 50 minutes. It then ends by itself with the mark on. OPS-020 says
what staff see meanwhile.

**The hold on real downloads touches none of these.** It touches only the live supervised runs.

**The build can start before the supervised run**, on a branch. The engine is off, the mark is an addition before the grab and at the
end, and R1 to R19 need no live system. The supervised run does not need the mark, because a person watches it and a safe copy
exists. Merging waits until the freeze is lifted. A schedule needs one more supervised run, with the mark.

**Not settled.** How often a release without "remux" in its name holds a file whose own name or title says so. How many episodes have
only Remux releases left to try. What Bazarr reads.

#### Recovery options compared

| Option | Protects | Does not protect | Needs |
|---|---|---|---|
| **Old file kept on P until the new one is in place (chosen)** | Every failure before the final delete | A wrong copy that passes the checks | A free episode. No setting change |
| Old file copied to an app-owned staging show (decision 16, approved 2027-01-01) | Every failure, with a moment when the episode is empty | The same | One series in Sonarr with a folder of its own |
| Sonarr's recycle bin | The old file after deletion, for a set number of days, for every delete Sonarr makes | Nothing brings it back by itself; staff must. It does not stop an unchecked import | An owner setting change and storage. The library is on two file servers, so one bin folder means a slow copy for one of them (Q-15). A bin that is full or cannot be written to stops upgrades and deletes and loses nothing |
| Download the old release again | A convenience | It may no longer be posted, or may differ | Nothing. Not relied on |
| Keep the old file on a second free episode for some days | A wrong copy that passes | Series with fewer than two free episodes. The old copy shows in Plex under the wrong name for days | More states. Not in the first version |

#### Fix and Force Search together

ADR-028 keeps Force Search lock-free, and D-15 records the gap: a season search runs even when one of its episodes is
being fixed. With a one-press Fix that is worse, because Sonarr's search could grab and natively import a file onto the
episode, unchecked, deleting the current one. The rule. The rows for a season, a show and a collection are built with the
engine; the first and the last are partly built, as written below the table:

| Force Search on | A Fix run is open on | What happens |
|---|---|---|
| One episode | That episode, or P | No search. With step 3 the press shows the Fix's progress |
| A season | One or more of its episodes, or P | One `EpisodeSearch` for the season's other missing episodes (monitored, aired, no file), as beside a copy in the queue (DESIGN-005 D-15). Every episode of the Fix's file and P are left out: "S01E03 is being repaired, so it was not searched." |
| A show, or a collection's Search Missing | Any | The same for each affected season; a normal season search for the others |
| Anything | None | As today |
| Staff's in-cluster tools | The run's episode or P | Refused until the run ends or staff stop it |

*As built (`episodesHeldByFixRuns`, `withHeldByRun`).* The held episodes join those with a copy in the queue, so everything
that leaves out one kind leaves out the other, whether or not the run's download is in the queue. A season Fix does too: it
deletes no file of theirs, marks no pack that Sonarr would answer with a search for one, and searches the others by id. Under
the title's lock it is refused when a run holds an episode it did not leave out. With no run open the same commands are sent
as before, after one more read of our own database. A Force Search on the held episode itself, or on P, sends nothing while
the `import_check` remedy is on: D-07 finds the open request and answers with staff. With that remedy off it is refused too
(`being_repaired`).

A season or show search is never refused. Two costs are accepted. A search by episode cannot take a season pack. And an episode
that has a file is not searched for a better one until the Fix is over. In the other direction, a Fix pressed during a running search
waits for it (diagnosis row 2).

Sonarr's own RSS grabs are not under this rule. They are mostly stopped already, because Sonarr maps the held download
to E by its name and refuses an equal or lower release while it is queued. A better one can still land. The failure
table covers it.

**A download that others share** (OP1571, OP1572; built with the engine). Nobody else's action may search for an episode a run
holds, or for its P, or remove or import a download that holds one:

- A removal or an import by Force Search on another episode goes to staff (D-07, `openFixWaitsFor`).
- A Fix, a season Fix or a Language Replace whose own download also holds one, stuck, is refused before it writes anything
  (`refuseStuckForOthers`), and once more under the title's lock.
- The search that Force Search makes up for after a removal (`search_again`) is only for episodes of a Fix that is still open.
  No run can start on such an episode or take it as P.
- The run's own download is never a stuck copy to any of them. Each looks only into the download its own file came from.

**Searches this app sends (built, second part).** None of them reaches an episode an open run holds, or its P. With no run open
each sends what it always sent, after one more read of our own database.

| Search or import | While a run is open |
|---|---|
| The janitor (`bad_release`, `manual_match`, `importable`, `retry_import`; DESIGN-046 D-29) | A download that names a held episode is left alone whole: not removed, imported or searched. Its row says why (`FIX_RUN_WAIT_REASON`). So is one whose Import Check would put a file on a held episode. When the run has ended it is handled as usual, but for one from before the end: **after `completed`** it is not imported onto E and E is not searched while E has a file, and P is searched only while it has none. After `needs_staff` nothing is imported onto P while it has a file. "Before the end" is when a download was sent for, not when it failed |
| The janitor's search of a whole show, after a download that names no episode | The download goes as before. The show is then searched without the held episodes: their seasons by episode, the others as seasons. With nothing left, no search is sent and the row does not claim one. The held episodes are searched after the run, if they are still missing and monitored |
| The janitor's failed-download retry (D-24) | A failure of a held episode waits, uses none of the loop guard's tries, and is retried after the run, also when the run took longer than the 24 hours the retry looks back. The run's own grab of P does not count as a new try for P. **When the run ended as `completed`, a failure of E from before that is closed without a search**: the search could replace the checked copy by an unchecked one. **A failure of P is searched only while P has no file**: after `needs_staff` the old file can lie there. The other episodes of that download are searched at once |
| Force Search on a failed import in Activity (DESIGN-030) | Refused for a held episode, with nothing written down. For a whole show the rest is searched and the page names what was left out; with nothing left it is refused |
| The ledger's Add and search (DESIGN-009 D-05) | The rest of the show is searched, and the report names what was left out |
| Force Search on that one episode | Refused, with `import_check` on (D-07) and off (`being_repaired`) |

**What can still reach a held episode.**

| What | Why |
|---|---|
| Seerr, Sonarr's own pages, Sonarr's RSS | They do not pass through this app |
| A search sent by one of the rows above, or by a person, in the moment a run starts | Its command reaches Sonarr after its own commit, so no lock of ours can order the two |
| A search for a neighbour of E or P, by anyone | An indexer's release of two episodes can hold both. Nobody can tell before Sonarr has taken it |
| "Retry import" in Activity | It asks Sonarr to look at every finished download again. It searches nothing, and the hold (decision 3) is made for exactly that |

**So the run looks for itself before each write that counts.** Before the grab, before the exchange and before the delete of the
old file it waits while a search is queued or running that can take a release for E or P (`searchReaches`: by episode, by
season, by show, or for everything missing). Then it reads Sonarr's queue and history. A search that found nothing holds
nobody up. What one took is handled like any other download of somebody else that names E or P, or that Sonarr matched to no
episode there:

| When it is seen | It names E, with or without others | It names P and not E |
|---|---|---|
| Before the grab | Nothing is sent. Moving: the run waits and plans again. Stopped: staff | The run takes another spare episode |
| Our download is held, or is about to be staged | Ends `not_fixed` for staff, named. Only our own download goes. The old file is on E | The same |
| Before the exchange | The same. Our staged copy goes too | The same |
| The exchange is half done | The old file is on E: it is not sent again, then as above. The new file is on E: the old one gets its place on P, then as in the next row | The same |
| Before the delete. The new file is on E, the old one on P | The old file stays for as long as that download is there, up to 24 hours, then `needs_staff`. **It names P as well: `needs_staff` at once**, because its import would replace both files | The delete goes on: the new file has passed its checks and is on E, and the old one is the next to go |

A download that has failed does not hold the delete up, because it lands nowhere. One that only Sonarr's history shows does so
for 10 minutes, or for as long as the download client lists it. Between the last read and the write there is still the moment
of two calls ("Bypasses that remain").

The site itself sends no request to Seerr. A title on a watchlist does become one there, for people whose watchlist sync is on.
For the first runs a person keeps these away (OPS-020 section 1).

#### Where the old choices go

Every choice stays, under its own name, in the row's "More" menu and the title page's. Each is a `MEDIA_ACTIONS` row
(ADR-071), and that registry is the only place its label is written; pages, tests' helpers and help text read it from
there, so the names can change later in one place. None starts from Fix.

| In the guide today | New home | Change |
|---|---|---|
| Won't play: triage and Watch-here links (D-09) | **Playback help** | Same content |
| Won't play, wrong version, something else: replace | **Fix** | The server decides |
| Wrong language: pick a language (D-08) | **Audio language**, on the episode, movie or season | Same rules and limits. It keeps the list of tracks in the file, how to pick one in Plex, setting the show's language for everyone, the season's list of episodes without it, and getting a release that has it (Language Replace) |
| Missing subtitles (ADR-016) | **Find subtitles** | Same Bazarr request |
| Different episode: move it (D-04) | **Move to another episode**. The Title Check flag keeps its "Move it" button | Same preview and confirm |
| Different episode, or a different show: replace it (D-15) | **Fix** | Now possible |
| Replace just this episode of a pack, or block the pack (D-09) | **Fix** for one episode | No question: only this episode is replaced, and the pack is never blocked |
| What would replace it, shown before confirming (D-09) | None for the viewer, by the ruling | Staff read it with `fix-plan` |
| "Ask staff", a prefilled ticket | **Fix** files its own ticket when it fails. **Report a problem** for the rest | The app files it, so the viewer's role needs no `post` grant (see Records) |
| See every release (D-06) | **Choose a copy** | Missing episodes only, as today, and an episode a move emptied. The same button stays in the row |
| Something else: describe it | **Report a problem** | Free text to a staff ticket, not to a search |
| "They're all shifted by one" (D-04) | **Shift episodes**, on the season | Same, with the offer to block the release group's mislabelled names afterwards (D-05) |
| Import a stuck download, import it onto another episode, or remove a failed one and search (D-07) | **Force Search** | Same |
| Only the episodes that are wrong; block a pack that also holds others (D-09) | Season Fix | Same |

A Seerr issue link (D-11) about one episode lands on the episode with Fix beside it, and nothing is preselected. The issue id travels with
whichever action the person takes there (Fix, Move to another episode, Audio language, Find subtitles), so the bridge can
still resolve the issue.

#### Records

- **`episode_fix_runs`**, one per Fix Request: state, episode ids, the current file's id, path and size, diagnosis and
  evidence, P, deadline, lease. **`episode_fix_attempts`**, one per release: guid, normalized name, download id, staged
  file, check results, each call's intent and result. One writer, `packages/domain/src/episode-fix-run.ts`.
- The Fix Request keeps R-45's required reason with a new value, `auto`; the diagnosis is stored on the run. A new path
  value, `checked_swap`.
- The hourly budget, the permission check and the one-open-request rule are unchanged.
- **A worker, not the web request,** drives the run: the press starts it, and a new sync mode `episode-fix` advances every
  open run about every two minutes. It is a CronJob in haynes-ops (ops dependency). A lost pod costs one interval.
- **A held download belongs to its run.** Sonarr lists it in the queue under **E**, as finished and waiting for import
  (`importPending`, not blocked). These must skip it, matched by download id: the janitor (its `importable`
  cell overrules "not found in the grabbed release" and would import it; also `have_better`, `bad_release` and the D-24
  retry, which would search for P), Activity and its alerts, and the ledger's import events, which must not announce P in
  the Feed or complete a request on P. The pattern is `deferredWrongContentFailures` (P4 decision 39). **The engine must
  not ship before these exclusions.**
- **Staff** get one Helpdesk ticket per episode (`createTicket`), written by the app for the requester, whose role may lack the
  `post` grant. It says in plain words what happened and what staff can do. The evidence, each copy
  tried and why it failed, and what is on E and P are in the run's report, on `/admin/fixes` and in the tool, because members read
  the Helpdesk too (coordinator, 2026-12-30). **Where this design says that a ticket names or says something technical, read: the report.** The ticket is saved before the run ends, so "We've told the staff" is
  never shown without one. A second failure adds to the open ticket. `/admin/fixes` shows the run.
- **A run started from the staff tool files no ticket** (coordinator, 2026-12-29). A ticket is never written under the account
  of a person who did not ask for it. The same report is saved on the run (`episode_fix_runs.report`), and the tool and
  `/admin/fixes` show it.

#### Side effects

- **Packs.** Replacing one episode of a pack leaves the pack's other episodes and its history alone.
- **Subtitles.** Re-linking a file deletes the subtitle files Sonarr tracks beside it. Command 1 costs the old file none. Command 2 does (rig, keep-017), and a way back does not bring them
  back. Subtitles inside the video are safe. A subtitle file Sonarr has not scanned yet stays, and ends beside the new video. The run
  asks Bazarr for new ones. If the search finds none, those side files are lost.
- **Watch history.** Plex keeps marks on the episode, not the file, so they stay. When the old content was really another
  episode, staff's Watch Carry rule for wrong content applies (P4 decision 38), in step 5. The spare episode gets no marks.
- **Plex** may show the new copy under P for some minutes.
- **Sonarr's record** of a re-linked file has no scene name, which can change its custom-format score, and no import event
  for E. Trash still treats its posted name as unverified (ADR-117). The run's own rows keep the names.
- **A later upgrade by Sonarr itself** is not checked or held. This design does not change that.

#### Source evidence

Sonarr `v4.0.20.3012`, under `src/NzbDrone.Core/` unless noted. Read from source; the proof then ran what the assumptions
below say.

| Claim | Source |
|---|---|
| Upgrade removes the old file and record, then moves the new one | `MediaFiles/UpgradeMediaFileService.cs` 55-81; caught failures `MediaFiles/EpisodeImport/ImportApprovedEpisodes.cs` 197-222 |
| Equal quality and score is accepted | `MediaFiles/EpisodeImport/Specifications/UpgradeSpecification.cs` 43-89 |
| A grab may name any episode | `src/Sonarr.Api.V3/Indexers/ReleaseController.cs` 84-112; history per episode `History/HistoryService.cs` 138-187 |
| The hold: a file for an episode the grab did not name is rejected | `MediaFiles/EpisodeImport/Specifications/MatchesGrabSpecification.cs` 27-46; blocked downloads are checked again `Download/CompletedDownloadService.cs` 75-79 |
| ManualImport runs no checks, uses the ids given, in the order given | `MediaFiles/EpisodeImport/Manual/ManualImportService.cs` 480-562 |
| A file already in the series folder only changes records | `ManualImportService.cs` 495, 548; `ImportApprovedEpisodes.cs` 161-174 |
| Linking overwrites the episode's file id; removing a record detaches only that id | `Tv/EpisodeRepository.cs` 190-207; `Tv/EpisodeService.cs` 257-302 |
| A scan may drop or re-link a file with no episode, records only | `MediaFiles/MediaFileTableCleanupService.cs` 52-57; `MediaFiles/DiskScanService.cs` 134-143 |
| Old file first (decision 6): its new record has the quality that was sent, so the mark. A scan asks the same upgrade rule as an import before it links a file with no record, and leaves a file with a record and an episode alone | `MediaFiles/EpisodeImport/ImportApprovedEpisodes.cs` 88-176; `MediaFiles/DiskScanService.cs` 134-143; `MediaFiles/EpisodeImport/Specifications/UpgradeSpecification.cs` 43-89 |
| Rename never overwrites | `MediaFiles/RenameEpisodeFileService.cs` 110-149 |
| Tracked side subtitles are deleted on a re-link | `Extras/Files/ExtraFileService.cs` 104-131 |
| Delete goes through the recycle bin when one is set | `MediaFiles/MediaFileDeletionService.cs`; `MediaFiles/RecycleBinProvider.cs` 69-136 |
| The queue maps a download by its name and refuses equal or lower | `Download/TrackedDownloads/TrackedDownloadService.cs` 118-157; `DecisionEngine/Specifications/QueueSpecification.cs` 39-111 |
| A search by episode refuses a season pack; one search per id | `DecisionEngine/Specifications/Search/SingleEpisodeSearchMatchSpecification.cs`; `IndexerSearch/EpisodeSearchService.cs` 110-119 |
| An accepted release is held as pending when the client is unreachable, and is listed in the queue | `Download/ProcessDownloadDecisions.cs` 67-71, 96-150; `Download/Pending/PendingReleaseService.cs` 349-397; `src/Sonarr.Api.V3/Queue/QueueController.cs` 178-185 |
| A grab by hand does not go to pending: it fails with an error | `src/Sonarr.Api.V3/Indexers/ReleaseController.cs` 160-165; `Download/DownloadService.cs` 53-77 |
| Connect events and what they name | `Notifications/NotificationService.cs` 138-254, 392-426; the Plex scan `Notifications/Plex/Server/PlexServerService.cs` 98-149 |
| Q-16: a file outside the target show's folder is a new download, and copy mode keeps the source | `ManualImportService.cs` 495, 548; `ImportApprovedEpisodes.cs` 139-159; `MediaFiles/EpisodeFileMovingService.cs` 94-108 |
| Decision 16: the grab check compares episode ids only, so a grab for another show's episode holds too | `MediaFiles/EpisodeImport/Specifications/MatchesGrabSpecification.cs` 27-50; the download is placed by its title first, `Download/TrackedDownloads/TrackedDownloadService.cs` 118-157 |
| Decision 16: a show may have a folder outside every root folder; its parent then counts as the root | `src/Sonarr.Api.V3/Series/SeriesController.cs` 76-95; `RootFolders/RootFolderService.cs` 214-226 |
| Decision 16: a folder may lie inside another show's, and that show can then not be saved | `Validation/Paths/SeriesAncestorValidator.cs`; `SeriesController.cs` 81 |
| Decision 16: a scan leaves out folders whose name starts with a dot, and then drops the record of a file in one | `MediaFiles/DiskScanService.cs` 73, 130; `MediaFiles/MediaFileTableCleanupService.cs` 45-50 |
| Decision 16: a taken name is found only after the old file is deleted | `MediaFiles/UpgradeMediaFileService.cs` 55-81; `src/NzbDrone.Common/Disk/DiskTransferService.cs` 394-406 |
| A failed copy or move leaves the source | `src/NzbDrone.Common/Disk/DiskTransferService.cs` 409-503 |
| An unreadable name falls back to the episode the grab named | `Download/TrackedDownloads/TrackedDownloadService.cs` 141-156; `MediaFiles/EpisodeImport/Aggregation/Aggregators/AggregateEpisodes.cs` 29-57 |
| Decision 14: a grab is recorded only after the client answered; a job without a record is matched by its title and imported | `Download/DownloadService.cs` 95-142; `Download/TrackedDownloads/TrackedDownloadService.cs` 118-123; `Download/CompletedDownloadService.cs` 81-88, 128-156 |
| Decision 14: the automatic import and a path-only scan run every import check, and only what passes is imported | `MediaFiles/DownloadedEpisodesImportService.cs` 201-202, 306-308; `MediaFiles/EpisodeImport/ImportDecisionMaker.cs` 109-115; `ImportApprovedEpisodes.cs` 60-66 |
| Decision 14: lower quality is refused first, then revision unless Do Not Prefer, then score; order is the place in the profile, and an unknown quality counts as the lowest | `UpgradeSpecification.cs` 43-80; `Profiles/Qualities/QualityProfile.cs` 58-89; `Qualities/QualityModelComparer.cs` 27-38; `Qualities/Revision.cs` 33-56 |
| Decision 14: media info can raise a file's quality over its release name | `MediaFiles/EpisodeImport/Aggregation/Aggregators/AggregateQuality.cs` 34-81 |
| Decision 14: a refused job without a grab record is blocked and tried again every round | `Download/RejectedImportService.cs` 27-30; `CompletedDownloadService.cs` 75-79, 158-197; `Download/TrackedDownloads/DownloadMonitoringService.cs` 125-129 |
| Decision 14: RSS and searches compare with the same quality | `DecisionEngine/Specifications/UpgradeDiskSpecification.cs` 31-74; `UpgradableSpecification.cs` 31-73 |
| Decision 14: the write changes only the fields given, and sends no event | `src/Sonarr.Api.V3/EpisodeFiles/EpisodeFileController.cs` 178-222; `MediaFiles/MediaFileService.cs` 49-57 |
| Decision 14: a re-link takes the quality of the entry, and the import list shows the quality on record | `ManualImportService.cs` 456-478, 534; `ImportApprovedEpisodes.cs` 88-100, 161-174 |
| Decision 14: with Do Not Prefer the revision is skipped and an equal score passes; RSS wants a higher score by the increment, and the file below the cutoff score | `UpgradeSpecification.cs` 53-66; `UpgradableSpecification.cs` 53-121, 150-168 |
| Decision 14: the resolution comes from the picture, the source also from the MKV title | `MediaFiles/EpisodeImport/Aggregation/Aggregators/Augmenters/Quality/AugmentQualityFromMediaInfo.cs` 29-58 |
| Decision 14: a scan drops the record of a file no episode is linked to; a refresh deletes an episode TVDB no longer has | `MediaFiles/MediaFileTableCleanupService.cs` 52-57; `Tv/RefreshEpisodeService.cs` 127 |
| Decision 14: "manual interaction required" is sent once per job, remembered in memory only | `CompletedDownloadService.cs` 273-288; `Download/TrackedDownloads/TrackedDownloadService.cs` 109; `Notifications/NotificationService.cs` 340-376 |
| Decision 14: a 409 is any failed fetch of the release | `src/Sonarr.Api.V3/Indexers/ReleaseController.cs` 160-166 |
| Decision 14: a scan writes back a record it read earlier only for a file without current media info, or of another size | `MediaFiles/MediaInfo/UpdateMediaInfoService.cs` 40-57, 87-88; `MediaFiles/DiskScanService.cs` 150-172 |
| Decision 14: quality tokens in file names | `Organizer/FileNameBuilder.cs` 635-641, 1091-1108 |
| Candidate C: Sonarr lists only its own category, and SABnzbd turns an unknown one into `*` | `Download/Clients/Sabnzbd/Sabnzbd.cs` 186-195; SABnzbd `misc.py` 278-292, `api.py` 366-384 |
| Candidate E: a job added as paused stays so over a restart and is not fetched, until that one job is resumed | SABnzbd `nzb/object.py` 538-540, 1182-1189; `nzbqueue.py` 640-649, 700-708; `api.py` 293-299 |
| Q-15: an upgrade moves the old file to the bin first; when that fails, the import fails and the old file and its record stay | `UpgradeMediaFileService.cs` 55-70; `RecycleBinProvider.cs` 69-136; `ImportApprovedEpisodes.cs` 211-217 |
| Q-15: a delete that cannot reach the bin fails, and the file stays; a deleted show's whole folder goes there too | `MediaFileDeletionService.cs` 51-89, 91-127 |
| Q-15: between file systems the file is copied, its size compared, and only then deleted | `src/NzbDrone.Common/Disk/DiskTransferService.cs` 333-392, 409-430 |
| Q-15: clean-up by the day the file came to the bin; a missing folder is made again; when it is set, the folder must exist and may be neither a root folder nor a show's folder | `RecycleBinProvider.cs` 94-103, 130, 161-193; `HealthCheck/Checks/RecyclingBinCheck.cs` 24-45; `src/Sonarr.Api.V3/Config/MediaManagementConfigController.cs` 24-35 |
| Blocking is recorded on the grab's show | `Blocklisting/BlocklistService.cs` 37 |
| Seerr 3.5.0: a season is available when all its episodes are there, and then stays so | `server/lib/scanners/baseScanner.ts` 353-361 |
| Seerr 3.5.0: an unfinished request completes when its seasons become available, and the requester is told | `server/subscriber/MediaSubscriber.ts` (`updateRelatedMediaRequest`), `server/subscriber/MediaRequestSubscriber.ts` 105-175 |
| Seerr 3.5.0: a season that is partly there is already left out of a new request; specials too, unless the setting is on | `server/entity/MediaRequest.ts` 364-411 |

**Assumptions.** A disposable Sonarr 4.0.20.3012 tested A1 to A4 on 2026-12-29. Its download client was a stub and its disks
were local, so the two file servers are still for step 2's live run. A real SABnzbd was added later (runs 024 on).

| # | Assumption | State |
|---|---|---|
| A1 | The hold: a finished download grabbed for P stays blocked | **Holds**, with the bypasses above |
| A2 | The two-entry command links both files, in order, and E is never empty | **Held** with the new file first, when no scan runs beside it. The exchange is two commands since 2026-12-30 (decision 6) |
| A3 | A staged file reports its runtime at once | **Holds**, and says nothing about whether the copy is whole |
| A4 | Rename works right after the delete, and an early rename never overwrites | **Holds** |
| A5, A6 | The guest path | Dropped with it. The same two proofs for a staging show: decision 16, by hand and then with the engine, 2027-01-01 |
| A7 | Bazarr's subtitle files are tracked by Sonarr, so a re-link deletes them | Tracked side files are deleted. Whether Bazarr's are tracked is not checked |
| A8 | Ghosts' search took none of 99 releases because none counted as an upgrade. Read live on 2026-12-29: none of its four season 6 files (WEBDL-2160p, score 1775) meets the quality cutoff, so the cutoff was not the reason. The 99 rejection texts were not read | Open. The Checked Swap does not depend on it |
| A9 | Which Sonarr connections are on, and which of them message people | `fix-census` lists them. Notifications, point 5 |
| A10 | A Retry in SABnzbd gives the job a new id | Yes: `retry_job` in 5.2.0 adds the job's folder again as a new job and removes the old one from the history |
| A11 | Decision 14: Sonarr refuses every automatic import onto a marked file, over restarts and for hours | **Holds** for an unrecorded and a recorded grab over restarts and up to 10 rounds in 9 minutes, with the exception. Also for a retry, RSS, a search and a job that is being unpacked (R4 to R6). Hours were not tried |
| A12 | Decision 14: nothing takes the mark off by itself while the file is there | **Holds** for a rescan and a rename. A scan that reads media info only writes back what it read before (R7, R15). When the episode is gone or renumbered, the bytes stay (R17) |
| A13 | Decision 14: with the live propers setting, no show's own releases stand on the last entry of its profile | **Refuted live:** Bluray-2160p Remux is allowed and is the cutoff. So the run takes no release that says "remux" |
| A14 | Bazarr takes a file's quality from Sonarr for its subtitle score | Not read |

#### As built: the button (step 3)

Built 2026-12-30 (OP1615), behind the audited setting `one_press_fix`, off by default. An admin switches it on `/admin/fixes`. The
engine has its own switch, and the button needs both. **The owner is asked before a viewer gets it.** ADR-130 stays Proposed and hard rule 8
stays as it is until his yes to the button, and the admin card says so beside the setting. With `one_press_fix` off, text and
behavior are what they were, but for the Feed rule, Close on an open run, and the wait for this setting (all below). Movies, seasons, music, books and episodes without a file keep their Fix or Force Search with it on too.

**The press** (`fix.onePressStart`, `pressOnePressFix`). It takes the show and the episode and nothing else, reads, and then starts the run,
joins the one that is there, or says why there is none. A second press or a second person always gets the first one's run: it is looked for
before anything else, so also while Sonarr is silent, and again under the title's lock. The answers that start nothing:

| Why | What the person reads | What is saved | Fix afterwards |
|---|---|---|---|
| The show cannot be repaired: it has no spare episode at all, or its downloads are in a client the app cannot read | "We can't fix episodes of this show by ourselves yet. Your current copy is still there. We've told the staff." | A run that ends `not_fixed` at once, with its ticket, in one transaction (`recordRefusedEpisodeFixRun`) | Gone from the whole show for as long as that ticket is open and that run is the show's newest |
| Something about this one episode: Sonarr does not know enough about its file, or no spare episode fits this file (a file with two episodes, and one spare) | "We couldn't fix this one. Your current copy is still there. We've told the staff." | The same | Gone from this episode while that ticket is open, and there on the others |
| The spare episode is only taken for now: something is in Sonarr's queue for it, a request works on it, it airs about now, somebody waits for its season in Seerr, or it would complete its season and Seerr's requests do not say clearly whether somebody does | "We can't fix this one right now. Your current copy is still there. Try again later." | An audit row with the cause, and after 24 hours of the same a ticket ("Try again later", below). No run | Stays |
| The staging show cannot be used just now: it is not as set up, or a run has left something on it (decision 16; only with its switch on) | The same | The same, with the cause `staging` | Stays |
| A setting is in the way for every show: Sonarr's "Redownload Failed" is on, it reads no media info, or it unmonitors a deleted episode and that leaves no spare one | "Fix isn't available right now." | One notice in the Helpdesk for all shows and people, while it is open. No run | For the first two, gone everywhere until the setting is changed. It comes back by itself |
| The episode needs a person: its last run ended `needs_staff`, or because the file may be fine and only long, and that ticket is open, or its five downloads in 30 days are used | "Only a person can help with this one now. ..." with **Report a problem** | Nothing | Gone from this episode |
| The engine is off, or the hourly budget is used | "Fix isn't available right now." / "You've used all your fixes for this hour." | Nothing | Gone until that changes |
| Sonarr, Seerr or the download client does not answer, or Sonarr avoids the client after errors | "The library isn't answering right now. Nothing was started." | Nothing | Stays |
| Another request works on the episode | "Something else is working on this episode right now." | Nothing | Stays |

Another open Fix of the same show is no reason to refuse, also when it has the only spare episode. The new run starts and waits for its turn
("Another episode of this show is being fixed first."). If the spare episode is still taken when its turn comes, because Sonarr and the queue need a moment
after the first run's end, it waits up to 30 minutes more before it gives up.

**The words** come from the server (`readOnePressStatus`), from the run's row, its last attempt and Sonarr's queue. The page adds none. They
name no release, no other episode and no part of Sonarr. A sentence says that the current copy is there only until the first command of the
exchange is written down, and that staff were told only with a saved ticket. Beyond the texts of the state table:

- "The library isn't answering right now" shows only when our own read fails now **and** the run has not been written for 10 minutes.
- A state that is normally over in minutes and is not after 10 says "This takes longer than usual."
- A run that waits for an older run of the show, and one that the engine's switch holds, have a line of their own. After Stop both say "Stopping".
- An open run says "This is not moving right now. ... It goes on by itself once repairs run again." when no worker has touched **any** run for 30
  minutes. A healthy job is never silent for that long, however long it works: it renews the lease of its run, which lasts 5 minutes,
  and the next job starts within 2 minutes of its end, or within 5 more on a slow cluster. That is 12 minutes at most. The rest is for a node that is being moved.
  It looks at the workers and not at this run, because a run behind four slow ones can rightly wait 3.5 hours. The time is
  `episode_fix_runs.seen_at`, written with each claim and each renewal of a lease.
- How a run ended says "Your current copy is still there" only when the engine saw a file on the episode at that end (`ending.hasFile`) and no other download that may replace it (`ending.otherWaits`). A run whose file
  went away says "The file changed while we were working."
- After "Replaced", "press Fix again" is a text of its own (`again`), and it is there only where Fix is offered. On an episode's row it turns invisible, and
  keeps its room, once Fix is gone from that show.

**What staff read** (`episode-fix-ticket.ts`). Everybody with the Helpdesk reads tickets, so a ticket says in plain words what happened to the episode and what
staff can do. For two causes it also says what was wrong with the file, because that helps the person who looks for a better copy: a picture in Dolby Vision only, and a file that
is far longer than usual for its show. When another copy was as far too long, it says that the file may be fine and only long, and asks for someone to play it
before anybody looks for a better one. It has no path, release name, spare episode, run id or name of a download client. The report with all of that, and the technical cause of
a refusal, are on `/admin/fixes` and in the staff tool. A member gets none of it through the tickets, My Fixes or
the Fix status. History gives a member the release's or file's
name of an event and our own words for a Fix that failed, for every title (DESIGN-005 D-26). What a run adds of its own is only `fixRequestId` and how it ended, and
neither reaches a member. The id of the run is no longer saved there. The notice about a setting does not name
the setting. The Repair Guide card on `/admin/fixes` does, read live, beside what else has to be on together: the engine, the
schedule with the time it last worked, and the keys of both SABnzbds. The card reads the keys of the web pod, because a press reads both clients from there. **So the web pod needs
`SABNZBD_FAST_API_KEY` as well as the schedule's job.**

**"Try again later"** (`one-press-obstacle.ts`). Each such answer is one log line, `[one-press-fix] "try again later" was the answer`, with the show, the cause and what stands behind it in staff's terms: for Seerr the reason and the
numbers of its requests, so staff find the request. There are three causes: something is using the spare episode (`busy`), it airs about now (`airs`), and somebody waits for more of the show, or nobody can tell
(`asked_for`). "The library isn't answering" is not one of them, also when it is Seerr: that is over in a moment, or an alert's business.

- When a show still gets it 24 hours later for the same cause, staff get **one ticket** about the show in plain words. Fix stays offered. The Repair Guide card on `/admin/fixes` lists these shows with
  the cause while their ticket is open.
- It is one per show and cause, also after staff have closed it. The count starts anew once a press on the show got past it, or when nobody met it for a week.
- **The first time is kept in the audit log** (`permission_audit`, action `one_press_fix_obstacle`), in the same transaction as the ticket. It is one fact and one ticket per show and cause, and nothing works on it, so
  it needs no table. The Ledger would not do, because members read it, and a setting has no room for a history. A row is written at the first answer, with the ticket, and at most every 12 hours in between.
- **The notice about a setting is found by such a row** and not by its title, which staff can change and anybody can write. No notice is older than that: the button was never on before.

**Seerr that is unclear never makes a Refused Show.** A request that does not say its seasons, one without a TVDB number, one for a season that Sonarr does not have and an open one for an anime show all mean that a spare
episode which would complete its season is left out. Requests end, so that is "try again later". When Seerr does not answer at all it is "the library isn't answering".

**A run that never began** (no attempt, no Keep Mark, no worker on it) ends in the same transaction as its Stop, also with the engine off. A run that waits
behind another one ends at its 24-hour deadline too, with a ticket, and with the engine off as well. Before, both waited for a pass that never came to them.

**Where it shows.** The row of the episode, or of each episode of the file, has a chip in place of its buttons, and the chip opens the dialog.
Both read the run every 5 seconds while it is open. While it is on hold, or no worker works on it, the bar and the chip hold still, in My Fixes as well. Closing the dialog or reloading changes nothing. After the end the chip stays until the
person has read it; after a reload one line under the row says how the last Fix of the past day ended. The buttons, the chip and each text
have their place reserved, so nothing moves (hard rule 9). The second click of a double press, which lands beside the new dialog, does not
close it. My Fixes and the title's "Fixes on this item" name a person's one-press Fix in the dialog's words (Replaced, Not fixed, Stopped, and in
My Fixes the progress), also when the setting went off meanwhile, and give no reason, because none was asked. `/admin/fixes` shows each run's
state, its reason and its report.

The page also asks every 5 seconds while the dialog waits for a run that the last answer did not have, so "Starting…" cannot stay for ever.

**While the page does not know** whether one-press Fix is on, no episode has a Fix button, because the old one would ask questions. Until the first
answer the page says that the episodes load, so no row is there to move. When that answer fails twice, the rows come without Fix and "More",
with "Fix for single episodes can't be loaded right now." and "Try again" above them. The room of both buttons, and of the line, is
kept, so the answer of a retry moves nothing. For the same reason the lines about earlier Fixes then wait for the next visit. A Seerr report whose button would be
Fix has none meanwhile, and its link opens no guide. Seasons keep their Fix, which is the same either way. "Move it" beside a Title Check flag
opens the move alone, so its way back does not lead to the old questions.

**Stop** is one plain press, for the person who pressed Fix and for admins. It is there until the first command of the exchange is written
down, and the server refuses it after that. Closing the Fix Request of an open run is the same Stop, also while the setting is off and for a run of
staff: the run ends the request itself, and the engine would go on under one that is closed. So Close does not always stop it: once the exchange was sent it is
refused as well (409), and the run finishes.

**Force Search** on an episode that the run keeps out of searches (its spare one) opens the run with one line of explanation. On the episode
itself the chip stands in its place.

**The Feed** (`isNewsOfAFixRun`). Tautulli sends no numbers, only text. So a "recently added" for the show is dropped from the first copy put on
the spare episode until an hour after the run has ended, whatever episode it was about. It can cost the Feed a real new episode of that show in that
time. It works with the switch off too, for runs that staff start.

**Seerr reports.** An action answers only a report about what it can settle: Fix, Force Search, Playback help and a move one about the video or something else, Audio
language one about the sound, Find subtitles one about subtitles. A finished action closes its report in Seerr, and a new copy proves nothing about the
sound or the subtitles. A person who came to Fix from the report itself is the exception. **The server checks it too** (`seerrIssueLinkFor`): a press is linked only to an open report about an episode of its file, or about the
whole show, and Audio language and Find subtitles only to one of their own kind. Whether a person came from a report only the page knows, so the server takes its word for that when a Fix names one about the sound or the subtitles. Anything else links nothing,
and the repair goes ahead. Force Search, Playback help and a move link what they always did, and with the setting off so does everything but the press. The button on such a report is Audio language (when that
remedy is on) or Find subtitles, not Fix. The bridge's comment on a report about one episode or a whole show (D-10) names the buttons as they are, and only
those whose remedy is on. For a whole show it says "Next to the episode, press ...". With the setting off, and for movies and seasons, each comment is what it was.

**Report a problem** is a dialog of its own. The app files the ticket, so the role needs no `post` grant. In an hour a person
can post here as often as their role can press Fix (25 for a member, admins without limit). An episode has one open ticket: a second report, or
a run's end, adds to it.

**What the plan had wrong, or left open:**

| Planned | Built | Why |
|---|---|---|
| "Choose a copy" for See every release | The label stays "See every release" | It is for missing episodes only, and those keep what they have until step 4 |
| "Shift episodes" on the season | The season's Fix still has "They're all off by one" | Seasons keep today's Fix |
| Audio language on the movie and the season too | On the episode only | The same |
| The names stand in the row's menu and in the title page's | In the row's only | They are all about one episode |
| A second failure adds to the open ticket | So does Report a problem | One ticket per episode |
| Nothing about an action whose remedy is off | It is not in the menu. A move is not there either for an episode the Title Check says cannot be moved | A name that leads to a refusal is no choice |
| Nothing about a report on a whole show | It opens the picker of an episode, whose button is then Fix | The report names no episode, so somebody has to |

**Rollback.** Two things that are saved are new: the column `seen_at`, which an older image neither reads nor writes, and `ending.hasFile`, written only as a run ends.
So for this step alone an older image could take over every open run (OP1629 changed that). But v0.136.0 and older do not know that a viewer waits for one: they write technical text into its ticket, which the whole Helpdesk reads, and end a run that waits for its turn as not fixed. **So before a
rollback to one of them the button goes off, and viewers' runs end or are stopped.** `fix-open --to` names the button for them, beside what it asks of every image before OP1629: the engine off and no run open (`ONE_PRESS_LAST_IMAGE_BEFORE`, OPS-004 section 2). Migration 0122 only adds an audit action and an index.

**Known, and left as it is:**

- **A setting that goes wrong during an open run** ("Redownload Failed" turned on, media info turned off) is looked at by a press, and by the engine before each download. A run that meets it there ends as not fixed, with a ticket of its own that does not name the setting; its report does. So several runs can give several tickets, where presses give one notice.
- **The admin card sees the keys of the web pod only.** A key that is missing in the schedule's own job does not show there. The first run of a show on that client then says it.
- **The deadline is looked at only when a job works.** With no job at all a run stays open past it. The page says "This is not moving right now", and the alert `EpisodeFixScheduleDead` tells staff.

**Tests.** `one-press-fix.test.ts` in domain (the press, two people, each answer above, Stop in each state, each end, the ticket, the words, the
Feed), in api (who may see, stop, close and switch it) and in web (`lib`: what a row shows). `one-press-fix.spec.ts` (Playwright, phone and
desktop) runs the real engine against the domain tests' stand-in for Sonarr (`e2e/support/one-press-show.ts`). OPS-003 says how to do that by hand.

#### What this overrides

ADR-130 lists the ADRs. In this design, for one episode, once the switch is on: D-01's question tree, preview contract
and container; D-08 rule 2 (who starts the audio change); D-09's Replacement Preview, refusals and playback triage inside
Fix, with P1 decisions 6 and 7; D-15 in whole, including its observation table and its Force Search paragraph; and P4's
rule that a move never displaces a file, for this exchange only. PRD R-43, R-44, R-45, R-262 and R-263 are narrowed by
R-274. With the switch off, all of them apply as written.

#### Q-13: what the ruling covers

The coordinator's reading of the owner's words is recorded in Q-13, so the owner can correct it. It covers a temporary
place on a spare episode, and removing the old file at the end without a separate confirmation. It does not cover any
Sonarr or storage setting. It does not cover a new series in Sonarr; the answer to Q-16 does, for one. No root folder is added.

#### Smallest sensible split

| Step | Ships | Proof before the next |
|---|---|---|
| 1. Read-only | `fix-plan` in the in-cluster tool: diagnosis, chosen release and P for one episode, plus `fix-census`: spare episodes, equal runtimes, size twins and Sonarr's connections. New fields on the file and config readers | The recorded facts of Ghosts S06E01 and S06E03 (repaired since) give the right plan as a fixture, and the plans for five live episodes read right. The bounds and the Twin File limit are set from the census (done for the limit) |
| 2. The engine, staff only | Tables, writer, worker, the audited switch (off), the CronJob (haynes-ops, built with decision 15), the exclusions for janitor, Activity and ledger. Started from the tool only. A show with no usable spare episode goes to staff | Every fixture test named in the failure table, then one owner-approved live episode, with a planned stop after each state |
| 3. One-press Fix, on disk | The press, progress, ticket, named actions and what is left of the Force Search rule (one episode shows the Fix's progress; the janitor, Activity), in one release behind the `one_press_fix` switch, with the Feed rule for P (Notifications, point 4). Replacement only. Fix is never offered again where it can only be refused (coordinator, 2026-12-29) | A viewer account repairs one real episode |
| 4. Missing episodes, audio and subtitles | Diagnosis rows 4, 7 and 8 | One live case of each |
| 5. Wrong-content extras | Watch Carry, and keeping the old file on the episode it belongs to | One live case |
| 6. Season and movie Fixes read the queue first | Today both still mark the newest grab as failed, which blocks it, without reading the queue. So they can block a good copy that is on its way. They get the same first look as an episode (D-07, D-15), and wait for what is coming | One season and one movie with a download on its way: nothing is blocked |
| 7. The staging show (decision 16) | The second path, its switch, the staff commands, and the show left out of the app's lists. **Built 2027-01-01, off** | The read-only checks of OPS-020 section 10 after the show is added, then one supervised run |
| 8. The Keep Mark (decision 14) | The quality write, steps 2 and 7, the refusal of "remux", the 20 seconds after a 409, the mark in `fix-open` and `fix-show`, the staff listing and command, the metadata refresh. Staff only, behind the same switch. **Built 2026-12-30** | Cases R1 to R11 and R13 to R19, then one supervised live run with the mark. Before any schedule, so before step 3 |

**Step 3 was built 2026-12-30** ("As built: the button"). Step 6 does not depend on the others and can go first. What a schedule needs first is in OPS-020 section 7. Step 3 is one release so that no choice disappears before its new place exists. Until step 4, a missing episode keeps
Force Search as its only action, and rows 7 and 8 go to replacement or to staff.

## Alternatives considered

- ADR-109, ADR-110 and ADR-111 record the option-level alternatives.
- **Extending `fix_requests`** instead of a new aggregate: a Fix has a required reason, a blocklist-or-delete path and
  its own statuses; a re-map or an import has none of them. One shared open-check and one budget keep them together.
- **Seerr issues as Feed notifications**: the Feed is a stream of events, not a record with a lifecycle and outcome.
- **A tag-scoped release profile per series** (Case A's hand fix): one tag and one profile per affected series grows
  without bound; title-anchored terms in one profile are the Release Block's proven pattern.
- **Subtitle-text and title-card evidence**: deferred. Plex can serve a file's text subtitles, but comparing them needs
  reference text per episode, and a title card needs OCR. The Title Check census shows whether names alone leave a gap
  worth that cost.
- **D-16, park the old file first, then import the download straight onto the episode**: Sonarr keeps the scene name,
  history and bundled subtitles, but the episode has no file during a copy that may take minutes, and the runtime is
  known only afterwards.
- **D-16, download outside Sonarr**: no hold is needed, but the app would talk to the download client and indexers itself,
  past Sonarr's policy and blocklist.
- **D-16, the gap while no pass runs**: the old file moved away first, the app talking to SABnzbd, a paused second client and the
  recycle bin alone. Compared in "The gap while nobody looks"; decision 14 is proposed instead.
- **D-16, stop on "nothing found"**: safer for bandwidth, but the viewer who saw the problem gets no repair, which is the
  complaint that led to the ruling.

## Test strategy

All unit and integration tests use the embedded Postgres harness (`@hnet/test-utils`) and in-memory or stub clients;
no Docker. The changes touch `packages/domain`, `packages/arr` and `packages/sync`, so `e2e-gate` runs the Playwright
suite on each PR.

| Area | Tests |
|---|---|
| D-02 | `repair-requests.test.ts`: pending row and event in one transaction before any call; budget shared with Fix and Force Search; one open repair per grain both ways; completion from the ingested import; timeout sweep |
| D-03 | `write-clients.test.ts`: each new body against the pinned fixture; the import guard |
| D-04 | `remap-plan.test.ts` (pure): shift +1/-1 order, refusals (occupied slot, cycle, split multi-episode file, more than 40 moves), discard only when ticked; `remap-flow.test.ts`: freshness abort, stop on first mismatch, rename, read-back |
| D-05 | `title-evidence.test.ts`: the three cases' real names (BiOMA silent, `S01E10.Spice.It.Up` agrees with E11, `The_Paper_2025_S02E06_125_Years_Young` agrees with 2x06, the Penguins Spanish titles disagree); `mislabel-block.test.ts`: grammar, compile check, read-back, expiry, cap; the ADR-113 name kinds against Case A's five hand-made blocks (each matches its mislabelled name and not the right release), their refusals, and the same writer (add, dry run, roll back, remove); `release-terms.test.ts`: the name templates |
| D-06 | `release-pick.test.ts`: state per row from rejection sets, hard refusals win, override body |
| D-07 | `import-check.test.ts`: The Paper importable, T.O.T.S. "matched by ID" importable, Penguins `title_mismatch`, archive report-only, the live Rugrats 2021 and Franklin 2025 mismatches, Aqua Teen's and Spider-Man's refusals, "Import this download onto..."; `queue-aware-search.test.ts`: Case B imports and sends no search, a failed download removed and searched once, nothing sent while a download is in progress, a changed plan refused; `manual-import-clients.test.ts` (arr): the reads and the pinned body |
| D-08 | P1: `fix-guards.test.ts` (the language check). P6: `language-aware.test.ts` (domain): the decision and its reasons, the write on the server that needs it with its read-back and audited Repair Request, `already_set` with no row, a read-back that fails, the remedy off, a stale digest, a movie; the Language Replace's pick (never a pack, a hard refusal or the Same Release), its mark, delete and plain grab in order, the search fallback, nothing removed without a release in the language, a season refused; `audio-language.test.ts` (plex): the prefs and track reads on live-shaped bodies, the pinned `PUT`, the value check, the retry |
| D-09 | `fix-guards.test.ts`: season guard refuses a pack backing unchosen episodes; Same Release refusal; no-approved-release refusal; Playback Evidence from stored Tautulli notifications; `season-fix-queue.test.ts` (api): a season Fix and the queue, guards on and off (OP1563); `season-search-queue.test.ts` (api) and `season-search-dialog.test.ts` (web): a season or show Force Search and the queue (OP1563); `fix-overlap.test.ts` (domain): file Fixes that overlap, two people at once |
| D-10 | `seerr-issues-sync.test.ts`: mirror upsert, mapping, webhook triggers a read only; `seerr-issue-writes.test.ts`: one comment per issue across a crash, `X-API-User` on every call, resolve only after completion. The browser fixture waits for each earlier open Fix to close before advancing the Seerr scenario. |
| D-12 | `seerr-issues-admin.test.ts`: the staff note and fixed-by-hand mark persist and the linked repairs come from the app's own records |
| D-15 | `fix.test.ts` verifies repeated wrong-file requests and the flagged Other preview refuse before an *arr write, with separate adjacent files. It also covers a missing or unknown episode and failed file verification. `remap-episodes.spec.ts` selects the wrong-episode and Something else reasons from the reported row and checks both files and the absence of writes, then verifies the separate season shift. Each staged re-map fixture gets fresh file identities, so the Title Check can distinguish a new scenario from an old flag that was cleared by a successful move. `library.spec.ts` checks that the classic textarea retains focus across keystrokes after a viewer chooses to describe a different issue. |
| D-16 (planned) | `episode-fix-plan.test.ts` (pure): each diagnosis row and their order, the Ghosts pair as a fixture, release drops and order, the Staging Episode's exclusions, no free episode. `episode-fix-checks.test.ts` (pure): each failing check, the runtime exception for shows of one length, a copy that passes but cannot be told apart. `episode-fix-run.test.ts`: the single writer, its lease and its audit entries. `episode-fix-engine.test.ts`: a stub Sonarr that keeps file ids, paths and history, with the worker killed before and after every write in every state; the invariant after each one is that the episode's original bytes exist until the new file is read back on it, and no delete names a file the run did not record. Every fixture test named in D-16's failure table. Also: grab recorded on the wrong episode, a Sonarr that imports by itself, each half of the exchange failing, a scan between read-backs, a changed file on E, a delete and a rename that fail, bounds, two presses, two workers, a two-episode file, a pack. The rules that the review of 2026-12-29 found untested are each tested, and each test fails when its rule is removed: a lapsed lease is refused, both sides are read again right before an exchange, a run waits until its download is removed, and P is read right before staging. `queue-cleanup`, Activity and ledger tests: a held download is skipped. `search-flow.test.ts`: the Force Search table. `one-press-fix.spec.ts` (e2e, phone and desktop): one tap to "Replaced", failure text with the ticket, Stop, every moved action reachable, no layout shift. No test proves real Sonarr behavior; step 2's live run does |
| e2e | `apps/web/e2e/support/stub-arr.ts` gains manual import (GET and command), release list and grab (with override), `RenameFiles`, staged queue states with status messages, file `mediaInfo`, Seerr issues with `X-API-User`, and Plex preferences. Journeys replay Cases A, B and C (AC-40..AC-42), the Seerr link and sign-in (AC-43), and the admin Seerr issues view (AC-44), at phone and desktop widths |

## Open questions

Owner decisions (asked one at a time; each answer is folded back here as a ruling). On 2026-10-12 the owner chose the
recommended option on Q-01..Q-05 and approved P1..P8 in PLAN-077's order, one phase per release, each verified live
before the next. Q-09 came up in review afterwards; the owner's clarification of 2026-10-12 (D-12, ADR-112) amended Q-04 and closed Q-09 as moot:

| ID | Question | Resolution |
|----|----------|------------|
| Q-01 | Who may grab a release the quality profile rejected (Release Pick override, D-06)? Options: **A** anyone who can use Fix, within their hourly budget, for a missing episode or movie only, when every rejection is on the overridable list and nothing is on the hard-refusal list; **B** a new per-role grant, off for every role until turned on in /admin; **C** admins only, others send their pick to staff. Recommendation: **A** (it follows the "repair is a verb" ruling, ADR-080, and the refusal list carries the risk). | **Ruling (owner, 2026-10-12): A.** Anyone who can use Fix may override, for a missing episode or movie only, within the hourly Fix budget, and only when every rejection reason is on the overridable list. The hard-refusal list applies to everyone. Folded into D-06 and ADR-109 C-06. |
| Q-02 | Should the app write to Seerr issues (D-10)? Options: **A** read-only (the app shows issues and links; staff comment and resolve by hand); **B** one comment per new issue with the fix-it-yourself link, and a resolve with a note when the linked repair completes, posted as a dedicated Seerr user; **C** like B but comment only; **D** like B but posted as the owner's own Seerr account (what the API key does by default). Recommendation: **B**. | **Ruling (owner, 2026-10-12): B.** Comment once on each new issue with the fix-it-yourself link, and resolve it when the linked repair completes, posted as a dedicated Seerr bot user through `X-API-User`, never as the owner's account. Folded into D-10 and ADR-111 C-03. |
| Q-03 | When a Wrong language report finds the wanted audio already in the file, should the app change Plex for everyone (D-08)? Options: **A** set the title's preferred audio language on every server that has it, only when the wanted language is the title's original language (a dubbed default track), otherwise guidance only; **B** set it on every request; **C** never change Plex, guidance only. Recommendation: **A**. | **Ruling (owner, 2026-10-12): A.** Set the title's preferred audio language for everyone on every server that has it, only when the wanted language is the title's original language; otherwise show guidance and change nothing. Folded into D-08 and ADR-109 C-07. **Amended for staff defaults (owner, 2026-10-13, issue #955, ADR-115): "English if present".** For a show the staff audit flags (not a person's report), the preference is English where the show's files carry an English track, else the original language; a show whose files already start in that language is left alone. A person's own Wrong language report keeps the original-language rule above (P6 decision 14). |
| Q-04 | What evidence makes the platform ready for "fix it yourself" to be the rule (D-12)? Today's rate is about 1.3 Seerr issues a month (4 since 2026-07-11). Options: **A** Cases A, B and C replayed end to end by a non-admin account (stubs in e2e, plus a live preview-only run of each remedy on the real titles), then the next 3 real issues self-served; **B** the next 5 real issues self-served in a row (about four months at today's rate); **C** 60 days in which every real issue is self-served, with at least 3 issues; **D** no number, the owner decides at a review once P1..P6 ship. Recommendation: **A**. | **Ruling (owner, 2026-10-12): A.** An agent replays the three cases as a non-admin user on the built tools, then the next 3 real issues are self-served with no staff help. Folded into D-12 and ADR-111 C-05.<br>**Amended (owner, 2026-10-12): the counted gate is dropped.** "The gate is a judgment call, not a count. The intention is to keep building haynesnetwork.com until it can handle the kinds of problems people actually report, then steer users to fix things themselves instead of staff fixing them. Working practice: every new Seerr issue is worked through haynesnetwork.com's self-service tools first, as a user would. When a tool fixes it, the reply teaches the user that tool. When no tool can, staff fix it by hand and the missing capability is added to the plan. The owner decides when coverage is good enough to make self-service the default." No replays and no streak; see D-12 and ADR-112, which supersedes ADR-111 C-05. |
| Q-05 | Once the gate passes, what does the rule do? Options: **A** Seerr issue filing stays open, every new issue gets the fix-it-yourself comment, and staff act only after a self-service attempt failed or when no remedy fits; **B** issue reporting in Seerr is switched off for everyone but admins (Seerr permissions) and haynesnetwork.com becomes the only place to report; **C** A for 30 days, then B. Recommendation: **A**. | **Ruling (owner, 2026-10-12): A.** Seerr issue filing stays open; haynesnetwork comments with the self-service link, and staff step in only after a self-service attempt fails or when no remedy fits (option A's wording). Folded into D-12 and ADR-111 C-05. |
| Q-09 | Does an Unfixable outcome (closed with no remedy applied, for example no release exists anywhere) restart the Q-04 count of 3 consecutive Self-Served issues? Options: **A** yes, every real issue that is not Self-Served restarts it (the ruling's literal wording); **B** no, an Unfixable issue is skipped and neither counts nor restarts; **C** it counts toward the 3 when staff confirm no remedy could exist. Recommendation: **B** (the gate measures whether self-service works where a fix exists; an issue nobody can fix says nothing about that). Gates P8 only. | **Closed, moot (owner, 2026-10-12).** The Q-04 count no longer exists (Q-04 amendment, D-12, ADR-112), so there is nothing for an Unfixable outcome to restart. |
| Q-10 | Case A's hand profile holds five blocks that are not a series and a release group (P4 decision 14). Options: **A** a new ADR adds a second Mislabel term kind, a series-anchored mislabelled name (a number with another episode's title, an alternate title, a double-episode token), written from a confirmed re-map's own file names and by the adoption, then the hand profile is deleted; **B** keep the hand profile as a hand-kept exception beside the Mislabel Block; **C** drop the five blocks (the season is complete) and delete the hand profile. Recommendation: **A**. | **Ruling (owner, 2026-10-13): A.** [ADR-113](../adrs/113-mislabelled-name-terms-in-the-mislabel-block.md): three name kinds (`pair`, `double`, `alias`) in the same profile, under the same lifetime, cap and read-back. As built, staff (the in-cluster tool) and the adoption write them; no re-map offers one, so the offer stays the group's alone. The hand profile and its tag are removed by hand once the five are adopted (PLAN-077 P4). Folded into D-05 ("Mislabelled names", "Q-10 ruling decisions") and P4 decision 14. |
| Q-11 | The library-wide Title Check (P4, issue #916) leaves 622 open flags after staff fixed the five seasons a single claim could fix. Nearly all are whole-season reorderings (a streaming service's order against TVDB's), where the episode a file names keeps its own file, or the moves form a rotation. The re-map refuses both by design: it displaces nothing, and Sonarr's rename cannot pass two files through each other's names. Options: **A** a staff season re-map that follows the names. It parks one file on a free episode to break a rotation and renames as it goes; staff place the files whose names are silent; seasons are worked one at a time after an evidence and watch-state check. **B** staff fix the seasons by hand as they are reported. **C** leave them; fix only what people report. Recommendation: **A** (548 of the 692 showed viewers one title and played another; the Plex watch marks on those seasons stay with the episode numbers). | **Resolved (owner ruling, 2026-10-13): A.** P4 decisions 18 to 24 (the Season Re-map); the run and its leftovers are recorded in PLAN-077 and issue #916. |
| Q-12 | Seerr delivers a comment to its reporter only through its notification agents, and only the webhook to this app is on (email and web push are off, read 2026-10-13), so a reporter sees the bridge's comment only by opening the issue in Seerr (P7 decision 10). Options: **A** leave it: the reporter checks the issue, as with the hand replies so far; **B** turn on Seerr's web push (each person allows it once in their browser; no new service); **C** turn on Seerr's email (needs a mail relay and sender address for Seerr); **D** the app tells the reporter itself (a Pushover or email channel it does not have for members today). Recommendation: **B**. | Open; asked through the owner's question tool on 2026-10-13 after P7's live check. Recommendation B; answer pending. Comment and resolve are live either way. |
| Q-13 | May an app-owned staging or reversible preservation mechanism keep the current episode's bytes through verified same-slot import? Existing Sonarr upgrade and ManualImport can remove the old file before the new one lands (D-15). Scope any permitted path to one proven release and one episode, with verified failure recovery and existing download policy. | **Coordinator's reading of the owner's ruling, 2026-12-29** (not a new ruling; the owner may correct it). The owner's words of 2026-12-28, "Don't wait to fix the site ..." and "we need to figure it out on the backed and fix the damn episode", are read as covering a temporary place for the file on a spare episode, and removing the old file at the end without a separate confirmation, because replacing the file is what Fix means. They do not cover any Sonarr or storage setting (Q-15), nor a new series or root folder in Sonarr (Q-16). D-15's refusal stays in force until D-16's switch is on. |
| Q-15 | **Should Sonarr keep deleted and replaced episodes for 7 days before they are gone for good?** Today they are gone at once. This is Sonarr's recycle bin. It is the only way back when a new copy passes every check and is still wrong, and it covers every upgrade Sonarr makes by itself. Size: in the four weeks before 2026-12-29 Sonarr deleted 602, 412, 757 and 903 GiB a week (143 to 263 files, 831 of 832 for an upgrade), so up to about 0.9 TiB at a time, of 71.2 TiB free. Whole shows that are deleted with their files go there too and are not in those numbers. What changes: Trash's space comes back 7 days later. For shows on the other file server each deleted file is copied between the servers first, about 3 GiB on average; when that copy fails, Sonarr keeps the old file and tries again. For shows on the bin's own server it is only a move. A bin that is full or cannot be written to stops upgrades and deletes until someone looks, and loses nothing; Sonarr's own health page names one it cannot write to, and it makes a missing folder again by itself. It is for Sonarr only: movies and music keep their own settings. Options: **A** on, 7 days, in a new folder on the larger server that is in no root folder and no Plex library; **B** off. Recommendation: **A**. | Open. Not asked yet. Settled as proposals: decision 14 does not depend on it; the app never changes the setting; staff bring a file back by hand, by importing it from the bin onto its episode, which puts the wrong copy into the bin. (Q-14 is used by an open PR.) Read 2027-01-01: Sonarr has one root folder, so no show is on the other file server today. |
| Q-16 | **May the app keep one extra show of its own in Sonarr, so that Fix also works for shows in which every episode already has a file?** Fix first checks a new copy on an empty episode of the same show. About 12% of the episode files (7,963) are in shows that have none, and there staff get a ticket; the 13 files left with a Dolby Vision only picture are among them. With the extra show the new copy is checked there, and the old file is copied there before anything happens to it. What it costs: one show in Sonarr that nobody watches, in a folder of its own that Plex does not see; room for two files for a few minutes; the episode has no file for the moment of the swap; and, if something stops just then, until the next look two minutes later. No Sonarr setting changes. Options: **A** yes, only for shows without an empty episode, switched on after the remaining tests and one supervised repair; **C** no, those shows stay with staff. Recommendation: **A**. (Option **B**, the extra show for every show, was dropped on 2026-12-29: where an empty episode exists, the one being fixed always has a file.) | **Answered 2027-01-01 (owner): "Yes, build it (Recommended)".** Option A. Built and off; the show is not added yet. Design: D-16 decision 16. Before the question, 2027-01-01: the recommendation was C, and the recycle bin (Q-15) first. Two things are new. Sonarr has one root folder, so no second hidden folder and no copies between servers are needed for it; and a test Sonarr lost nothing in any case tried. The recycle bin is a separate question and is not needed for this. |

Driver items, resolved inside PLAN-077 (not owner questions):

| ID | Question | Resolution |
|----|----------|------------|
| Q-06 | The Title Evidence thresholds (0.8 and 0.3). | **Resolved in P4 (2026-10-13): kept.** Read on the library-wide census rather than a week: 18,205 files judged, 692 disagreed, and 546 of those scored 1.0 for the named episode against 0 for their own. On inspection they are real name-against-number conflicts, and 3 subtitle spot-checks out of 3 confirmed the names. The only false positives came from library-shaped names, and decision 16 handles those, not the thresholds. OC-053 re-reads the first week of hourly runs. |
| Q-07 | The exact override fields of Sonarr's and Radarr's `POST /release`, and whether `GET /release` returns releases in decision order. | **Order: resolved in P1 (2026-10-12).** Both *arrs return the decision order (D-09, P1 decision 3). **Override fields: resolved in P5 (2026-10-13)** from the UIs' source at the running tags (P5 decision 3): Sonarr `{guid, indexerId, seriesId, episodeIds, quality, languages, downloadClientId, shouldOverride}`, Radarr `{indexerId, guid, movieId, quality, languages, downloadClientId, shouldOverride}`. |
| Q-08 | Does Plex offer a preferred audio language for a movie, as it does for a show? | **Resolved in P6 (2026-10-13): no.** Read live on both servers: a show's settings carry `audioLanguage`, a movie's only `languageOverride`, `useOriginalTitle` and `enableCreditsMarkerGeneration`. A movie gets the guidance only (P6 decision 1). |
