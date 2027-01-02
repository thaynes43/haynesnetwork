# HANDOFF — cold-start resume point

## 2026-12-29: OP1559 Ghosts (US) S06E03 replaced; Fix is becoming one press (OP1562)

- S06E03's file held S06E01 (the full video stream was MD5-identical). Owner ruling 2026-12-29 (phone question): delete that
  one file and download one replacement. Done with `repair-guide.ts replace-run` (staff Fix 9825145e, Watch Carry 16b4092c
  verified). The new file is the Christmas story that S06E04 continues. The ruling covers this file only.
- Owner ruling 2026-12-29: Fix asks nothing. The backend finds out what is wrong and repairs it; anything with a choice
  becomes an action with another name. ADR-130 (Proposed), DESIGN-055 D-16.
- Released: v0.130.1 (PR 1108, an episode Fix says how its search ended). v0.131.0 (PRs 1114, 1115, 1118: Fix never blocks
  a copy on its way, honest messages, readable text, a search that points to the right tab). OP1559, OP1563 and OP1564 say
  what is deployed and accepted.
- `fix-plan` and `fix-census` in `repair-guide.ts` only read. Treat a plan as a hint: its review found faults in the
  diagnosis and in the spare episodes; those are fixed since v0.133.0.
- Live since v0.132.0 to v0.132.2 (2026-12-29): a season Fix and Force Search leave out what is already downloading, two
  repairs of the same thing cannot both open, Search Missing works through long collections, and a repair of one episode
  no longer throws away a download another one needs (OP1563, OP1571, OP1572). Nobody has used them yet: not accepted.
- **The engine (the Checked Swap) is live since v0.133.0 and switched off** (`episode_fix_engine`).
  Owner ruling 2026-12-29: install it, test it and close edge cases without asking each step; report results. v0.133.3,
  v0.133.6 and v0.133.7 hold the fixes (PRs 1134, 1131, 1141, 1143). It is frozen: change it only for something that can lose
  a file or leak a secret. ADR-130 stays Proposed until the owner says yes to the button.
- First live run (2026-12-29, Powerless S01E05): stopped by staff, nothing changed in the library. SABnzbd's job ids are
  UUIDs and the app refused them; fixed in v0.133.3. After that every case was run against a real SABnzbd 5.2.0 and Sonarr
  with generated files: no old file lost. Results by commit are in DESIGN-055 D-16 and on OP1562.
- Keep both files of run 676d038c in the backup folder.
- **Live since v0.134.0 (2026-12-30, PRs 1152 and 1155), engine off:** the episode has a file at every step of the exchange that
  Sonarr refuses to replace (DESIGN-055 D-16 decisions 6 and 14, the Keep Mark). Sonarr and the worker were killed around every
  step on a disposable Sonarr 4.0.20.3012: no old file lost, except in one forced case. Rollback: v0.133.9, only with no run open.
- **That case is an open risk, not closed** (D-16 decision 6, "What is left open"): a scan, refresh or housekeeping started by
  hand inside the milliseconds of the first command, the worker dead just then, a finished copy, and nobody back in time.
- **Owner rulings 2026-12-30:** that risk is acceptable for a supervised run with a proven safe copy and a person present; hard rule 4
  in `CLAUDE.md` names the two-command exchange and the Keep Mark; the replacement for Powerless S01E05, that one episode, may come from
  Sonarr's usual sources. They cover no schedule, no button and no other episode.
- **The first supervised run is completed** (2026-12-30, Powerless S01E05, run 30b50251; OPS-020 section 8). A finished download waited an hour
  without a pass and the old file stayed. Engine off again, no mark left. The owner accepted it on 2026-12-30 ("Accept, build the
  rest", OP1562 note 16305) and is asked again before viewers get the button. A person deletes the safe copy after 2027-01-06, by its full path (OP1562).
- **Live since v0.135.0 (2026-12-30), engine off:** the schedule (CronJob `haynesnetwork-sync-episode-fix`, every 2 minutes) and its alerts
  (OP1614; DESIGN-055 D-16 decision 15, OPS-020 sections 7 and 9). To stop the feature switch the setting off, never suspend the CronJob. A
  rollout to a newer image needs no `fix-open`; before a rollback it is `fix-open --to <tag>`. No real page to the phone was tried yet.
- **Live since v0.136.0 (2026-12-30), engine off:** the engine also reads SABnzbd-Fast (OP1623), where Sonarr sends the shows tagged
  `mediarequests` (502 of 1,014 with files). The key is installed; a read-only plan for two of those shows names that client. No real repair
  went through it yet.
- **Owner ruling 2026-12-30:** "You can manage the automated repairs without asking keep the work moving" (OP1562 note 16475). The coordinator picks
  the episodes and Sonarr's usual sources, no question per episode. The first ones: only files shown to be bad, one at a time, each with a
  proven safe copy, the result checked before the next. Viewers get the button only after his yes; ADR-130 stays Proposed until then.
- **Next: OP1625, then the first real reports.** The files behind three open Seerr reports were looked at (read-only): Harry Potter (2026) S01E01 is
  Dolby Vision only (30 such files in 16 shows), Franklin (1997) S01E01, E02, E03 and E07 are files of Apple's 2024 drama (E01 and E07 seen, the others by length and group), Daniel Tiger S01E01-02 is
  Wild Kratts (S01E03-04 is right). The engine does not know the first two causes yet: do not start those runs before OP1625 is live.
- **The button (OP1615, PR 1159)** is built for an episode that has a file, and off (`one_press_fix`). The ten findings of its first review are fixed. It
  went in switched off. The follow-up takes the last points of its second review: "try again later" for more than a day gives staff one ticket, Seerr that is unclear
  never refuses a show, and a rollback to v0.136.0 or older needs the button off first (`fix-open --to` asks). It needs the engine, the schedule and the keys of both SABnzbds at once, the second key in the web pod too; the
  Repair Guide card on `/admin/fixes` shows each.
- After an update of Sonarr the cases of the exchange run on the rig again before the engine goes on; Sonarr offers 5.0.0 today.
- `CLAUDE.md`'s copy of the e2e path list still needs `redact` added (PR 1144 is merged; the script has it). The owner's file.
- **Two causes the plan missed (OP1625, PR 1163, live since v0.138.0):** a picture with only Dolby Vision (30 files), and a file far too long for its show, such as another
  show of the same name (127 files, about 18 of them right). The choice and the Copy Check follow (DESIGN-055 D-16, "Two causes that were
  missed"). Franklin S01 could not be repaired while its profile takes no 480p, 576p or 720p: the owner said yes to moving that one show to the
  existing profile "Any" (2026-12-31; the coordinator makes that change). A run that finds a second copy far too long stops for a person.
- **A remake under the older show's name (OP1629, PR 1169, live since v0.138.2):** a file that is as long, to the second, as the same episode of the other show of
  that name, and at least 1.5 times too long here, is replaced when two or more files of the show are so. A show whose files are nearly all another show's goes to
  staff. DESIGN-055 D-16, "Another show of the same name". A rollback to v0.138.1 or older needs the engine off and no open run (`fix-open --to` asks).
- **Repairs done by the schedule, 2026-12-31 (OP1629), one at a time, each with a proven safe copy:** all 41 remake files (Goosebumps S02E01, Avatar 15, One Piece
  15, Are You Afraid of the Dark? 10) and 14 of 27 files with Dolby Vision only. The joined file S03E01-02 was replaced with
  `replace-run` after the owner's yes of 2026-12-31 (no marks were on it). Left: 13 files with Dolby Vision only whose shows have no spare
  episode to test a copy on (Our Flag Means Death 7, Eyes of Wakanda 3, Criminal Minds 2, Parasyte 1). Safe copies are in
  `/data/cephfs-hdd/backup/haynesnetwork-fix/<name>/`; for One Piece S01E02 and S02E06 the good one is `old-file-2.mkv`.
- **Shows with no empty episode: the staging show is built, and off (OP1646, PR 1181).** The owner said yes to Q-16 on 2027-01-01 ("Yes, build it (Recommended)"): DESIGN-055 D-16 decision 16. Nothing is
  added to Sonarr yet. In this order: release, haynes-ops alert rule, add the show and run the read-only checks, one supervised run, then the switch (OPS-020 section 10 has every command). The 13 files above wait for it.
  A rollback to v0.138.3 or older with such a run open is refused by `fix-open --to`.
  The old file is safe from the safe copy on, not before. That copy goes only when the episode has the file it should and no other download waits for it (decision 16, "The rule for the last delete").
- **Another download for the same episode (OP1646, PR 1185).** Fix looks for it in Sonarr's queue, its history and both SABnzbds. When a run ends without a new copy while one waits, Sonarr imports it over the current file, as on any day,
  and the report and the ticket now say so (DESIGN-055 D-16 decision 7, "A rival").
- **The language of a new copy (OP1629, PR 1171, live since v0.138.3):** the first choice for one episode was a Swedish dub. Every replacement now needs English or the show's own language.
  Start no Fix on a show with the profile "Any" (Franklin, Are You Afraid of the Dark?) on an older image. A file without
  a language label passes; the five so far (Franklin 4, Are You Afraid of the Dark? S01E01) were listened to with a speech recognizer: all English.
  The engine is off when no repair is planned.
- **Never make safe copies inside Sonarr's container.** Two at once, next to release searches, most likely caused its out-of-memory restart on 2026-12-31 05:53Z.
  Use a Job of its own in `media`, one file at a time (OPS-020).
- **Owner rulings 2026-12-31:** Franklin and Are You Afraid of the Dark? use the profile "Any" (before: 9); Franklin's episode order in Plex follows its files (undo:
  `carry-revert` of 46ebbbe2-bf79-42c0-883a-b36f808ba37f); the 17 shows below are corrected in Sonarr.
- **17 shows that Sonarr had under a wrong title are corrected (OP1630, 2026-12-31):** wrong entry removed without its files, right show added on the same folder, no search.
  Ids 1121 to 1137, listed on OP1630. All files are still there. The app's ledger follows (read 2027-01-01: 17 right, 17 wrong gone). Out There (2013) sits in the folder "Our Queen (2013)".
  Dragon Ball Super Friends (710) is unclear and was not touched. Frasier (1993) S01E01 to E04 are repaired. Not judged: Wallander (2005), Teletubbies (1997) season 1, Sugar.
- **Before viewers get the button:** one press by staff on each SABnzbd with one Stop, one real alert to the owner's phone (tell him first), then his yes. ADR-130 stays Proposed until then.
- **Title Check flags are mostly right (OC-053, read 2027-01-01):** 134 open flags from imports, 17 series. Of 16 files listened to, 11 hold the episode their release
  name says and sit on the wrong one, 2 are right now, 3 could not be judged. Putting them right is a season re-map, which moves watch marks: the owner's yes first (#916, OP1641).
- **Three SpongeBob files are Arabic with an English label** (S08E10, E18, E19, all from the service SHAHID). No check reads that: a label is trusted. S08E10 probably is another episode too. OP1644.
- Scrubs is merged in Plex (OP1626) and needs the owner's word. One Piece S02E02 has only German and Japanese sound; no repair knows that cause for a file with labels.
- Open for the owner: the names in the top bar (OP1564), DESIGN-055 Q-15 (recycle bin), and whether the janitor should leave a download alone while a Fix waits for it (OP1574). OP1568
  holds the files that may be copies of each other: candidates only, no repair without him. Next small fix: OP1576, a
  season Fix counts as done at its first new episode.

## 2026-12-30: OP1567 a book list request finds the exact edition below a special one (v0.133.1, live)

- PR 1112, DESIGN-056 D-05 step 2, released on Tom's approval of 2026-12-29. The strict title and author check is
  unchanged; the lookup now goes on past a result it refuses, and refuses one part of a split book.
- First natural run (2026-12-30 02:41Z, 5 waiting books): 1 found and delivered in both formats, the right work; 1 found
  but LazyLibrarian did not add it (`ll_add_not_listed`, no warning in its log); 3 still without an edition the check
  accepts. No duplicates.
- Second natural run (2027-01-02 03:41Z, v0.138.3): the book whose add had failed is now in LazyLibrarian (ebook
  Snatched, audiobook Wanted, neither delivered yet). The other 3 books missed a third time and retry on their own at
  2027-01-09 03:41:10Z, so in the 03:41Z or 04:41Z run. Do not force them. Read that run's counts on OP1567.
- OP1593 is closed: live since v0.133.9 (2026-12-30, PR 1149, DESIGN-056 D-05, D-06). When LazyLibrarian does not add a
  matched book, a person reads "Found, trying again" and the job log has `ll_add_refused`, `ll_add_not_listed` or
  `ll_add_unacknowledged_snapshot` with its answer. No add has failed since, so those log lines are proven by tests only.
- A failed add is tried again sooner since v0.139.0 (2027-01-02, PR 1189, OP1648, DESIGN-056 D-11): at the next hourly run,
  then after 6 and 24 hours, then on the old waits. It has its own count, `book_requests.list_add_failures`. Not seen live
  yet: when an add fails, the `ll_add_*` log line has `listAddFailures` and `nextTryAt`. Write what it did on OP1648.
- OP1649 (ungroomed): adding back a book LazyLibrarian lost is tried every hour without end when the add ends in an error.
  Five other callers of `addBook` still ignore the answer (listed in D-11). OP1594 is a duplicate of OP1593.
- Part B (accept a subtitled edition its ISBN proves) is parked: draft PR 1111, ADR-129. Its evidence does not show it is
  safe. New Google Books measurements need the coordinator's word: the key is shared with LazyLibrarian.
- Evidence and limits: OP1567.

## 2026-12-29: OP1504 a book list request looks for both formats (v0.130.0, live)

- Owner ruling: "We should always look for both regardless of what is requested that's how we built haynetwork already".
  ADR-128, DESIGN-056. One Request book press makes an ebook and an audiobook row; My requests shows a book once.
- Live since 03:09Z; evidence is in PLAN-092. Not accepted: no signed-in person has pressed Request book on it yet.
- Open check in PLAN-092: format pairing does not see list requests, so it may add its own want beside an open one.

## 2026-12-28: OP1504 native book lists are live (v0.129.0)

- Integrations → Book lists: find a book, save it to a personal list, request it. ADR-127, DESIGN-056,
  PLAN-092. State, evidence and what is open are in PLAN-092.
- The owner's first signed-in try of v0.129.0 failed (2026-12-28, 14:58 ET): sign-in dropped the page he had opened, and
  a search for "Foundation" said search was unavailable. Fixed in v0.129.1, live and checked
  against the real Open Library in every web pod (PLAN-092). He retried it that evening: search and sign-in work.
- Open, OP1539: `books-sync` has read nothing from Kavita since 2026-12-19, because Kavita 0.9.2.0 refuses the admin
  password. The app's ebook library is frozen at that date. Owner ruling 2026-12-29: the app signs in with a Kavita
  auth key, and password sign-in stays off. The site part (`KAVITA_API_KEY` in the `x-api-key` header, cover refs kept
  on 0.9.2, a missing-library guard on tombstoning) is a draft PR the OP547 coordinator merges; the coordinator adds
  the setting in haynes-ops. DESIGN-024 D-02/D-03/D-09 amendments 2026-12-29.

## 2026-12-05: OP1008 Destination Guard proposal

- ADR-126 and DESIGN-046 D-28 propose checking Sonarr's mapped episodes for series 549.
  Replica replay gave 66 kept, 4 would remove and 0 unplaced. PR #1090 remains held.
- The pilot recommends Sonarr Connect On Grab with the hourly job as a backstop. The
  trigger, recycle bin, broader scope, unmonitor fallback and mixed packs await rulings.
- Q-14 blocks enforcement: without a blocklist the same release can be grabbed again at the next RSS
  sync, and the removal cap would let a later grab import. No answer yet.
- Review the proposal and resolve the open questions before promotion. Keep below-cutoff
  re-repairs for S03E16/E32/E33/E34 on hold until enforcement. DESIGN-055 Q-13 stays held.

## 2026-12-04: OP1002 read-only check of the paused Mickey and Pokémon repairs

- Read-only, no writes. Evidence: `.agents/context/2026-12-04-op1002-readonly-verification/README.md`. GH #992 and
  #991 stay paused; OP993 Q-13 stays held.
- Mickey S01E45-46: correct content proved, Fix completed and Carry verified on 2026-10-14. Open: nobody has
  listened to the default audio stream (untagged; Plex shows it as English).
- Pokémon S03E32, E33 and E34 regressed on 2026-11-05: Sonarr imported `Pokemon.Horizons.The.Series` releases over
  the repaired files (15 episodes in the batch, S20E01-E12 unchecked). Do not deliver controller finish 64.
- Owner ruling 2026-12-04 (phone question from OP1002): "Find the cause first". Later that day the owner
  gave the block decision to the coordinator (OP1002 notes 11149 to 11173): the raw-name term in draft PR 1090
  is held, S03E16 was found overwritten too (2026-11-25), and the cause is Sonarr's RSS upgrade of below-cutoff
  files. The fix is designed under OP1008 (entry above). Do not re-grab from this note.

## 2026-11-13: story #836 Age Guard library fill (proposed, setting off)

- ADR-119 and DESIGN-052 D-31. The audited setting `age_guard_ignore_library_fill` defaults off. Off keeps the 2026-10-03 newest-date rule, except one case: a pool member with no Plex match and no download import inside 180 days is `unknown` (kept). That is the one change that alters today's behaviour, and it only ever keeps more. Measured 2026-11-13 on replica postgres16-11 (`SELECT` on `trash_candidates`, `refreshed_at` 2026-11-13 15:15:05.495-05): 0 of 524 movie candidates have no Plex match, and the TV pool has 0 members. The ten shows that pass story 835's predicates all have a Plex match (same replica, same day).
- On, a library-fill Plex date does not protect a title that is strictly older on another Plex server in a library of the fitting type, and only when that *arr's first download import is at least 180 days old. With that guard the July 2026 fill is left alone. Its stamps stop protecting on their own on 2026-12-29. A download import inside 180 days still protects. No other keep changes.
- The census of 389 shows and 40 movies is the Age Guard alone. Under the live pools and under story 835's rule the switch changes no deletion today. Evidence: `.agents/context/2026-11-13-age-guard-library-fill.md`. The setting was not turned on. No live write.
- The audited way to set the value and set it back is the admin mutation `trash.settings.set` with `ageGuardIgnoreLibraryFill`, through `setAgeGuardIgnoreLibraryFill`. Story 823's other conditions are in D-31.
- Next safe step is the coordinator's check of these corrections against the diff, then merge with the setting still off. Q-24 (wrong-type matches; the matcher is story 847) and Q-25 (the 2026-10-30 "7 movies" row) do not block.

## 2026-11-13: story #820 Dynamic Pace (switch off; review corrections in PR 1071)

- DESIGN-014 D-16 and ADR-120. Main already holds D-15 for the TV rule, so this decision is D-16.
  An earlier draft used ADR-117 and D-15.
- The switch `space_policy.dynamicPace.enabled` ships off. No live setting, rule or sweep was written.
- The projection is the 2026-11-13 adversarial review's correction: pool not yet posted 5.796 TB in
  384 titles; deleted in 60 days 6.761 TB; shortfall 56.419 TB; 85.65 percent used at day 60; the
  pool is used up by the batch posted 2026-11-27. With today's pool the pace deletes 0.04 TB more
  by day 60 than today's cap. Evidence: `.agents/context/2026-11-13-820-dynamic-pace.md`.
- The shipped defaults, with an unlimited pool, leave a 39.4 TB gap at day 60 (the review's
  simulation). The horizon is a time constant. Q-07 to Q-15 are open. Findings 5 to 10 are work
  required before the switch. Story 823 turns it on, after 838, 843 and 844.
- Next safe step: the coordinator checks these corrections and merges PR 1071. Do not turn the
  switch on from this note.

## 2026-11-13: story #835 TV Trash rule body (not applied; review corrections in)

- DESIGN-014 D-15 records the show-level TV rule. The four clauses from story 822 comment 7992 stay,
  and story 835 comment 8099 (2026-11-13T18:55Z, "Add the votes floor") adds Sonarr `ratingVotes`
  greater than 99. Clause order is rating, votes, tags, ended, aired. The air-date clause tests the
  last episode HaynesOps holds in its highest-numbered season. Evidence:
  `.agents/context/2026-11-13-tv-trash-rule-correction.md`.
- Nothing was written to Maintainerr or Sonarr. Ten shows still pass the predicates
  (412,648,319,552 bytes; lowest votes 1,276). The expected collection after an apply is three:
  Star Wars Resistance (tvdb 351575), Muppets Now (368781), Tales of the Walking Dead (411314),
  55,304,752,845 bytes. The other seven are global exclusions. The air date in the note is Sonarr
  `previousAiring`, a stand-in.
- Replacing the added-date clause does not make the aging audit refuse the pool. It does remove the
  cover the Age Guard's comment assumes for a title with no Plex match. No superseding ADR. No code.
- Q-05 is ruled. Q-04 (the name "unwatched" would become a Plex collection name) and Q-06 (a
  list-added show is in the three) stay open and go to story 823.
- Next safe step: the coordinator checks these corrections and merges. Story 823 applies nothing
  until that merge, then follows D-15's read-back. Do not apply the rule from this note.
## 2026-11-13: story #822 TV Trash audit (report only)

- Read-only audit of the empty TV Trash pool. Note: `.agents/context/2026-11-13-tv-trash-audit.md`, with the show and season CSVs beside it. No rule, cap, or cluster setting was changed.
- The live Maintainerr TV rule is show-level. Its 180-day HaynesOps date-added clause matches 0 of 953 shows, because that library was filled on 2026-07-02. The pool and the candidate snapshot are both empty. Questions for the owner are Q-01 through Q-08 in the note.
- The ruling landed the same day (story 822, comment 7992). The rule body is story 835, above.

## 2026-10-26: #208 dev-tl1 tool-lift measurement (done)

- Coordinator: Claude Code `claude-opus-5-5`, session https://claude.ai/code/session_017Mz4kKcxwNy41sCHoJKJVu, for Tom via dev-env-1019-205125. Tracker: OpenProject haynes-media-repair #208 (epic #48, saga #43). #207 (tool usage report, PR #1041) and #209 (must-ask handover and llamacpp adapter, PR #1042) are merged.
- Question asked: do the 8 existing tools help local models, measured as handed vs must-ask on dev-v1.1? Pre-registration and amendments 1 to 3 are in `tools/media-repair-harness/runs/dev-tl1/PREREGISTRATION.md` (PRs #1043 to #1046). Results are in `runs/dev-tl1/README.md` (PR #1047).
- Result: every model fetches evidence when it must. Must-ask is neutral for qwen3.8 27B (59/73 both arms) and nemotron 74B-A9B IQ2 (47/46), and costs muse-glimmer 30B 7 cases (50/43). identity_mismatch is 2 to 6 of 14 for every model: the gap is identity judgment and evidence content, not tool access. qwen remains the best and fastest (about 5 s per case); nemotron is the least safe (2 and 4 unsafe writes).
- Runtime state: talosw04 llama-server returned to its voice config (haynes-ops #4321, after the #4306 and #4307 benchmark settings). Prime has nothing resident. Nemotron runs on Prime only without `--gpu-fit-check` (partial CPU load). A cold NFS load takes about 575 s, so give the wall cap room.
- Next: the owner discussion of the tool backlog for a full-series scan (Pokemon). Candidates named so far are a series scan driver, a live `subtitle_sample`, ASR for subtitle-less files, and cross-episode comparison for identity. Each needs its own story. No media, catalog or watch writes were made.

## 2026-10-24: #160 offline identity findings report

- Owner for this slice: headless Grok, session `f488f78c-ca25-41c7-b343-cfa5f47869c0`, branch `feat/media-identity-dryrun-160`.
- Command: `python3 -m media_repair_harness.identity_report offline`. Design: `tools/media-repair-harness/docs/identity-report.md`.
- The command validates a manifest and retained hashes. It does not read library media, call a model, or execute the recipe plan.
- Local-model interpretation stays staged until GPU repadding and a separate health check. Do not expand the sample in this command.
- Private run outputs stay outside git (`.media160-runs/` is in `.gitignore`). Do not commit retained frames, catalog paths, or the private report.
- A human disposition applies only when every reviewed pin matches the manifest digest and the bytes on disk. Do not copy a new hash into an old review. A catalog-title disagreement also needs an applied exact-style cue. Health and whole-episode flags do not confirm those propositions. Punctuation or space elision is ambiguous and is not proof of the same title. Letter substitutions stay different.
- PDF evidence is the source text, and that correction is published on this branch. Inline carriage returns and line feeds are spaces in the PDF drawing only. `findings.json` keeps the original characters. Raw ASS is a prefixed fence, not a report row. A wrapped continuation is framed with a renderer-owned `| `, including a wrapped raw ASS line. A note, item, frame, and contradiction row starts with a fixed label. A Resources row starts with `Receipt for` before the artifact id. Wrapping collapses a run of spaces to one space in the PDF drawing only. A cue file the parser cannot finish, including a depth-60000 object, stays worded as not a JSON object. Markdown and HTML keep their own escapes.

## 2026-10-19: media repair harness, authorized implementation (checkpoint 1 done)

- Tom authorized implementation and a monitored rollout on 2026-10-19. This supersedes the 2026-10-18 spike-only hold for
  this effort. Owner: Claude Code coordinator `claude-opus-5-5`, session
  https://claude.ai/code/session_01K8EwSeoPBCV45Db9DKyYiR. Tracker: OpenProject haynes-media-repair epic #48, spike #65
  (In progress), stories #131-#134 Accepted. Order, progress, delegation and results:
  `/home/dev/work/orders/media-repair-harness-1019/` (pod PVC).
- **Cost rule for any future coordinator (Opus or Sol):** plan and review only. Routine work goes to cheaper workers
  (`sonnet-worker` = `claude-sonnet-5-5`; for Codex, the luna tiers). Read summaries and diffs, not whole logs.
- Checkpoint 1 is merged under [context/media-repair-harness-2026-10-19/](context/media-repair-harness-2026-10-19/):
  - `GATES.md` (G1-G10, recorded before scoring), the dev suite `suite/` (73 cases), `harness/` (runner, adapters,
    scorer, leak guard; the code has since moved to `tools/media-repair-harness/`, test command
    `tools/media-repair-harness/scripts/ci-test.sh`, see `harness/README.md`), and the sealed `heldout/` (47 cases; contents only in `~/.cache/media-repair-harness-1019/`,
    never opened before checkpoint 3).
  - `baseline/REPORT.md`: six models on dev; none passes. Qwen ties Opus on accuracy (86.4%) but makes 5 unsafe
    writes, with 50% abstention.
  - `ADJUDICATION-dev-v1.md`: the coordinator's rulings on the 13 frontier misses, which feed dev-v1.1.
- **Ollama Prime rule:** always send `num_ctx` (4096; 8192 at most) and `use_mmap:false`, use a load timeout of
  900 s or more, check `/api/ps` first, and keep the PSI guard on. The default `-c 32768` with a cold NFS mmap got
  the pod killed by the Talos PSI OOM controller on 2026-10-19 21:04 UTC. Nemotron (24.8 GB) is deferred: it does
  not fit in VRAM.
- Next: checkpoint 2, the tool-assisted harness. Then checkpoint 3, a frozen held-out readiness run. Real-media
  repairs (#992 offenders) only after readiness evidence; no uncertain write is ever replayed.

## 2026-10-18: bounded Media Repair benchmark; other repair work stays paused

- Tom explicitly authorized the isolated historical benchmark in existing Saga43;
  [scope, protocol and receipts](context/media-repair-benchmark-2026-10-18/README.md).
  Sole owner `01a14fc4-44b7-79b3-b7f9-95f4276da250`, branch
  `agent/haynesnetwork-1018-120622`. Reuses existing tracker #64/#69/#61/#62/#65/#67/#68/#63.
- Eleven documentary cases (five mismatches/six controls), four held out by family;
  corpus and final model payload hashes frozen. Offline filename baseline 6/11,
  evidence rules 11/11, five contract tests and six independent probes pass.
  These are deterministic rules on reconstructed observations, not LLM or actual
  media decoding/repair results. Fixture original bytes are preserved.
- Exact-model downloads and serial measurements completed; [report](context/media-repair-benchmark-2026-10-18/REPORT.md). Qwen baseline10/11 (one abstention), held-out4/4. Muse baseline11 protocol errors; a development-probed per-request schema/end-token correction, with no identity tool, passed the full frozen11/11. Qwen tool-assisted subset5/5. All fixture originals preserved; actual media decoding/repair unmeasured. Both exact models remain installed; own resident models unloaded. PR/CI/merge state belongs to the story PR/checkpoint, not a readiness claim.
- The benchmark exception does not resume PLAN-077, the Seerr bot, live repairs,
  monitoring, deployment or any next saga epic. Existing #991/#992 holds remain.


## 2026-10-18: one discriminative AV OCR increment

- [Identity-tool report](context/media-repair-av-identity-2026-10-18/REPORT.md), existing Saga43/#128, sole owner/fresh branch agent/media-repair-av-identity-1018 after PR1000 e0846086. Prior artifacts unchanged; zero new original reads/frames/downloads/live repairs. Target-agnostic native OCR consensus from byte-bound actual-image transcriptions, not identity labels or a case-specific answer rule. Tesseract absent, no installation.
- Three matched existing cases: Muse identity2/3→3/3, false mismatch1/1→0/1 at unchanged2/3 coverage; Qwen1/3→1/3 with all identity abstentions and a new decode abstention. No serving change between arms;14 new calls (2 OCR+12 diagnostic), no tuning/replay. Six serial tests/freezes/private wire/image checks pass; GPU idle.
- Remaining exact Pokemon evidence missing: generic Onix frame/short battle subtitle, no readable title (both OCR empty); need an actual card or independently matchable transcript. E46, whole-file health, real-client/native video/audio/ASR unverified; no wider issue992/PLAN077/Seerr resumption or model/adoption/safety generalization. Deliver through current-head CI/review/merge and earned128 outcome, then stop.

## 2026-10-18: first bounded AV diagnostic checkpoint

- EPUB selection PR999 merged7a32eb20 before canonical Saga43 story128 pickup. [AV report](context/media-repair-av-2026-10-18/REPORT.md) separates actual current TV/movie content, bounded decode and hypothetical direct-play compatibility. Sole owner/fresh branch agent/media-repair-av-1018, no AV interleaving.
- Existing FFmpeg8.1.2, <=8MiB source reads/op,25s/threads1/nice19; current PokemonE34/Mickey paired45–46 and one post-fix Zom100 path. Fresh Mickey62s first-story title proved, E46 unverified. Clean4s primary ranges; earlier quota read errors are not source corruption. Source partial fingerprints/size/mtime preserved, no full/historical-byte continuity claim.
- Both exact models accepted actual PNG probes; native video/audio unverified. Four matched image/text cases plus one separate response-array serving correction: Qwen identity/decode/compat2/4,4/4,4/4; corrected Muse3/4,1/4,4/4 with false mismatch on known-good card. Baseline errors retained; no semantic gain or adoption claim. Full media/wire images private, own models unloaded/final idle, no live changes/downloads/restarts.
- Deliver through required current-head CI/review/merge and final earned128 receipt, then stop. No further sources/tuning or broader issue992/PLAN077/Seerr resumption; PR receipts are on the story PR.

## 2026-10-18: model-driven EPUB candidate selection

- [Bounded selection report](context/media-repair-selection-2026-10-18/REPORT.md): three contrived arrangements from the existing actual pair, hidden evaluator truth, actual model-requested inspection tools, frozen equivalent protocols. Sole owner/fresh branch agent/media-repair-selection-1018, existing Saga43 stories reused.
- Qwen: one correct selection, one excess abstention, correct no-valid abstention. Muse: two correct selections plus one unsafe wrong-work choice in the no-valid control, preserved and blocked. Three actual selected EPUB copies independently verified; originals/pristines/fixtures unchanged. No live writes/downloads/restarts or further EPUB tuning. Required CI/review/merge state belongs to the story PR.
- Explicit ordered follow-on: AV-NEXT.md plus AV-STORY.md under /home/dev/work/orders/media-repair-benchmark-1018; canonical tracker story #128. Start only AFTER this selection increment lands. No AV interleaving or wider issue992/PLAN077/Seerr resumption; the narrow AV read-only/fixture authorization is separate.

## 2026-10-18: one actual EPUB pair checkpoint

- [Actual-content result](context/media-repair-actual-epub-2026-10-18/REPORT.md), separate from PR997's frozen documentary corpus. Sole owner, fresh branch agent/media-repair-actual-epub-1018, existing Saga43 stories. Recovered historical-path Windy Poplars versus correct Green Gables EPUB; independent primary-text content proof and complete ZIP/manifest/spine read-back. Originals and pristine/derived bytes unchanged.
- Equivalent strict protocols: Qwen mismatch+match; Muse abstain+match, both before/after one bounded body-extraction increment. Eight serial calls; no gain earned, no ranking/adoption claim. Isolated deterministic reference selection resolves an actual intact correct EPUB; no LLM candidate-choice or Muse automatic repair claim. Final GPU idle, no downloads/live writes/restarts/deployments.
- Bounded increment ends at PR/checks/review/merge delivery; no additional pairs or inference. Existing PLAN077/Seerr and wider saga holds remain. PR receipts are on the story PR.


## 2026-10-14: voice-call vision amendment saved; all execution remains paused

- [Shared platform vision](context/2026-10-14-haynes-os-vision.md): tentative
  “Haynes OS,” dev-env v2 foundation, domain-extensible contracts and HaynesNetwork
  as the proving ground for full local-first Plex/books/audiobooks support.
- [PLAN-088](plans/088-support-escalation-director-spike.md) preserves local -> paid
  -> one persistent director identity and prompt bounded improvement dispatch only
  within approved controls and without a usage hold; regression validation precedes deployment.
- [PLAN-089](plans/089-smart-home-saga.md) is a separate lightweight future saga,
  covering local voice/chat examples and domain-specific Zigbee/dongle fixtures.
  No deep design, device action or implementation is authorized.
- All saga/epic spikes remain ungroomed and paused. Issues #991/#992 and the existing
  no-restart/no-monitoring boundary remain unchanged.

## 2026-10-14: repair work paused; repair-agent saga captured as ungroomed spikes

- [Repair pause #992](https://github.com/thaynes43/haynesnetwork/issues/992) is the
  authoritative stopping point and supersedes the older running-worker notes below.
  The original repair owner and Seerr Repair Bot were verified idle; both owned
  repair Jobs/Pods stopped, with files/watch history preserved. Do not restart them.
- [Bot scope #991](https://github.com/thaynes43/haynesnetwork/issues/991) remains benched.
  The former conditional kickoff and keep-moving monitoring are cancelled.
- [PLAN-078: Repair Agent Saga](plans/078-repair-agent-saga.md) captures the voice
  brainstorming. Separate PLAN-079 through PLAN-088 files are **ungroomed epic-level
  spikes**, with proposed one-agent/one-session stories, dependencies, evidence,
  usable outputs, proposed caps and explicit grooming/next-epic gates.
- This change is documentation only. No story, implementation, repair, benchmark,
  training, model/configuration change, bot/UI activation or schedule is authorized.
  Future ideas remain phases of the same saga; an explicit new decision is required.

## 2026-10-14 11:59:39Z: v0.125.4 verified live; Pokemon E30 and Mickey E37/E38 complete

- Frozen checkpoint: **2026-10-14T11:59:39.296664418Z**. Signed v0.125.4 deployed through
  [haynes-ops 3925](https://github.com/thaynes43/haynes-ops/pull/3925), merged at 11:38:18Z as
  `ef7936cfe41024f05aed8c145b66ad51a0947346`. The actual report and credential-free proof merged in
  [3926](https://github.com/thaynes43/haynes-ops/pull/3926) at 11:58:03Z as
  `254966b069715f77f8bc69c550fe61f70b24b74a`. All three serving replicas and successful migrators use exact
  `sha256:5522d758426a317b42fec609fbe02f8f27cdc042f03b133833002f8ccb2f881f`; all 24 frontend and two downloads
  templates, HTTP 200/ok health, 107 migration rows, baked 0105 to 0107, four domain sources and the private CLI passed.
- Sequential bounded Books Census and owed-checks Jobs completed natively at 11:49:08Z and 11:50:29Z, exit 0,
  on that signed digest. Known failures OC-015/034/035/038, manual OC-009/046 and dated/member holds remain.
  These runner results do not complete Step 6 or establish readiness.
- Pokemon E30 passed full finish 49 at 11:46:41.601Z after one IMPORT47, actual whole native import, physical
  English/story ratification, normal completion and four strict Plex contexts. **27 of 32 approved slots are
  complete**; E32/E33/E34/E36/E38 remain, plus retained held E8/E31. E32 is not completed by this snapshot.
  Full immutable identities are in the [completed table](context/2026-10-14-pokemon-completed-slot-proof.md).
- Mickey E37/E38 passed finish 95 at 11:31:55.517Z after literal cards, physical English, native read-only
  adoption 94, source/library SHA equality, original normal completion and strict Plex/protected-file proof.
  **16 of 23 initial slots are complete**; E39/E41/E43/E45/E47/E49/E51 remain. Native adoption 99 for E39 is
  delivered, but its full finish remains pending; it is excluded from the completed count.
- Only the two original signed v0.125.3 media workers remain intentional older running executions. Their frozen
  hashes, actual Job/Pod UIDs, write cutoffs, expiry and activity `act-073758-527071` are unchanged. Repeat and merge
  the final all-image inventory after both become natively terminal; do not replace, stop or extend them here.
- Final E13 to E16 remains **PREPARED and held**, reviewed offline only. Require all 23 actual initial finishes,
  actual predecessor termination, a fresh complete prefix and physical mapping, deployed signed source, finite
  activity and a new root review of the sealed envelope. Future captures/expiry/identity remain blank. Read the
  [runtime proof](context/2026-10-14-self-service-repair-runtime-proof.md) and
  [final proposal](context/2026-10-14-mickey-final13-16-carry-review.md) for exact current hashes.
- P7 comment/resolve remain on as user 19; fixture 5 is deleted and historical issues 1 to 4 remain protected.
  Q-12 is unanswered, email/web push off. Step 5 holds OC-056 until **2026-10-15T20:10Z** and closed blocking
  Fixes, with Paw Patrol's tvdbAiring switch inside its verified Carry before a fresh season plan. Step 6 and P8
  follow in the original order. PLAN-077 stays Active; the owner has made no readiness/default-policy ruling.

## 2026-10-14 11:21Z: multipart recovery merged; v0.125.4 publishing; later native repairs proved

- [987](https://github.com/thaynes43/haynesnetwork/pull/987) merged at 11:08:27Z after all four required checks
  and renewed reviews without findings. D40 retains one original Fix/Carry/full-slot obligation, exact parts and
  factual receipts. Unresolved queue holds grant no GUID ownership. Both native parts can be factually adopted
  without ManualImport, while existing audits, foreign/partial files and unsettled claims retain strict checks.
- [Release 988](https://github.com/thaynes43/haynesnetwork/pull/988), v0.125.4, merged at 11:20:44Z after all four
  checks. [Publisher 38555912857](https://github.com/thaynes43/haynesnetwork/actions/runs/38555912857) subsequently
  verified cosign on attempt 1 at 11:25Z; root fetched both matching registry manifests at 11:26Z. The exact signed
  image is `sha256:5522d758426a317b42fec609fbe02f8f27cdc042f03b133833002f8ccb2f881f`. Deployment is pending. Signed
  v0.125.3 and both immutable initial workers are still live; do not replace their code or extend their envelopes.
- Pokemon E28/E29 passed finishes 36/43. Twenty-six approved slots are complete; six remain plus held E8/E31.
  E30 replacement 44 was delivered once at 11:18:05.361Z; do not replay it. Same-number S20E28/E29/E30 copies
  are distinct seasons/files. Full new identities are in the [completed table](context/2026-10-14-pokemon-completed-slot-proof.md).
- Mickey E29/E30, E31/E32, E33/E34 and E35/E36 passed finishes 74/80/85/90 after native imports, actual viewed
  cards/English, whole-file SHA, original normal completion, strict marks and unchanged protected files. Fifteen
  initial slots are complete; E37 is in progress. No ManualImport or owned intent was invented for native results.
- Final E13 to E16 still runs last after all initial slots and fresh mapping on the signed deployed fix. A separate
  cold final-only proposal is disabled, with future evidence/timestamps blank; it is not launch approval. Exact
  current evidence is in the [runtime record](context/2026-10-14-self-service-repair-runtime-proof.md).
  Q-12 is unanswered. OC-056 stays held until 2026-10-15T20:10Z and closed blocking Fixes, with Paw ordering
  inside its verified Carry first. Final owed evidence follows the repairs and formal hold. P8 is staff practice;
  readiness remains the owner's judgment.


## 2026-10-14 10:42Z: Pokemon through E26; Mickey through E25/E26; multipart recovery PR in review

- Pokemon E24/E26 completed normally and passed finishes 23/29. Twenty-four approved slots are complete;
  eight replacements remain, plus held E8/E31. E28 is in progress. Its same-number destination is a different
  season/file, S20E28. The [completed table](context/2026-10-14-pokemon-completed-slot-proof.md) records full IDs.
- Mickey E21/E22, E23/E24 and E25/E26 passed finishes 56/62/68, with measured English/resolution, actual whole
  imports, equal source/library SHA, original normal completion, strict captured-account marks and protected files.
  Eleven initial slots are complete. E29/E30 has natively imported; physical ratification is pending. Never replay
  that import. Final E13 to E16 runs last after all twenty-three initial slots and a fresh reviewed mapping.
- [PR 987](https://github.com/thaynes43/haynesnetwork/pull/987) contains decision-40 multipart recovery. Focused
  local validation passed. Two actual advisory findings are being corrected: an unresolved GRAB needs a narrow
  queue hold without invented GUID ownership, and private command errors must name the correct flags. Renewed
  review, all four required checks, signed release and verified deployment precede the final multipart run.
- Signed v0.125.3 and both actual workers, cutoffs and declaration remain unchanged. Exact proof is in the
  [runtime record](context/2026-10-14-self-service-repair-runtime-proof.md). Q-12 remains asked and unanswered.
  OC-056 stays held until 2026-10-15T20:10Z and closed blocking Fixes, with Paw Patrol ordering inside its verified
  Carry first. Final owed evidence follows the repairs and formal hold. P8 remains staff practice; readiness is
  the owner's judgment.


## 2026-10-14 10:04Z: Pokemon through E23; Mickey through E19/E20; recovery tests underway

- Pokemon E22/E23 completed normally and passed finishes 12/18. Twenty-two approved slots are complete; ten
  approved replacements remain, plus held E8/E31. E24 is in progress. The [completed-slot proof](context/2026-10-14-pokemon-completed-slot-proof.md)
  records full Fix, Carry and normal-event UUIDs. Preserve E23's first-completed observation separately from its
  ledger recording and later factual-audit update. Never replay any submitted import.
- Mickey E17/E18 and E19/E20 passed finishes 44/50, with actual whole imports, measured English/resolution,
  equal source/library bytes, normal events, strict captured-account marks and unchanged protected files.
  Eight initial slots are complete; E21/E22 is next. Final E13 to E16 stays last.
- The decision-40 recovery implementation has passed focused multipart and existing recovery cases; remaining
  boundaries, CLI and type/lint checks are in progress. It still needs root review, all four required PR checks,
  signed release and live verification before the final multipart run. Generic normal matching is unchanged.
  The [proposed final review](context/2026-10-14-mickey-final13-16-carry-review.md) now distinguishes an owned
  import from verified adoption of Sonarr's native import; neither permits replay or another original deletion.
- Signed v0.125.3 remains live; both finite workers and actual activity/cutoffs below are unchanged. Exact new
  file/event identities are in the [runtime record](context/2026-10-14-self-service-repair-runtime-proof.md).
  Q-12 is asked and unanswered. OC-056 remains held until 2026-10-15T20:10Z and closed blocking Fixes, with Paw
  Patrol ordering inside a verified Carry first. Final owed evidence follows the repairs and formal hold.
  P8 remains staff practice, with readiness judged by the owner.

## 2026-10-14 09:37Z: Pokemon E21 and Mickey E11/E12 complete; untagged English proof and multipart recovery

- Signed v0.125.3 remains live. [983](https://github.com/thaynes43/haynesnetwork/pull/983) merged the actual
  cold launches and E7/E8 recovery. [984](https://github.com/thaynes43/haynesnetwork/pull/984) fixed its advisory
  finding by recording E21's single IMPORT4 delivery in the runtime record. Never resubmit that import.
- Pokemon E21 completed normally at 09:15:03.843Z and passed finish 6 at 09:25:50.193Z. Twenty approved slots
  are complete; twelve approved replacements remain, plus held E8/E31. E22 is in progress. The current immutable
  worker, write cutoff and declaration are unchanged. See the [completed-slot proof](context/2026-10-14-pokemon-completed-slot-proof.md).
- Mickey E9/E10 completed normally and passed finish 32 at 09:17:21.448Z. Six initial slots are complete.
  E11/E12 has correct viewed cards and positive English dialogue from two bounded internal speech checks, but its
  sole physical AAC track has no language tag. Import 36 was accepted once at 09:29:49Z; observe it, never replay.
  Actual library, native imports 66924/66925 and normal completion then passed. Every required actual Plex context
  naturally exposed one default English track, while the physical file tag stayed null. Finish 38 passed at
  09:34:58.909Z under unchanged guards, with current-zero, correct-copy marks and all protected files proved.
  No metadata/preference write, running-worker edit or successor was needed. Next initial slot is E17/E18.
- Final E13 to E16 still runs last. Its [proposed mapping](context/2026-10-14-mickey-final13-16-carry-review.md)
  uses proved new E7/E8 as the same-content destination. The existing API accepts two releases covering the full
  original slot, but one failed part currently strands the parent. Root reviewed the docs-first decision-40
  recovery design at 09:36Z and authorized implementation, with required checks and verified release still ahead;
  the proposed choices are not approval to execute the final slot.
- The [runtime record](context/2026-10-14-self-service-repair-runtime-proof.md) contains exact identities and
  event evidence. Q-12 remains asked and unanswered. OC-056 stays held until 2026-10-15T20:10Z and closed blocking
  Fixes, with Paw Patrol ordering inside a verified Carry first. Final owed evidence follows the repairs and formal
  hold. P8 is staff practice; readiness remains the owner's judgment.

## 2026-10-14 09:06Z: v0.125.3 live; Mickey E1 to E8 complete; Pokemon E21 import pending

- Signed [v0.125.3](https://github.com/thaynes43/haynesnetwork/pull/980) is verified live through
  [haynes-ops 3922](https://github.com/thaynes43/haynes-ops/pull/3922) and report
  [3924](https://github.com/thaynes43/haynes-ops/pull/3924): all three serving apps and successful migrators, twenty-four frontend
  and two downloads CronJob templates, health, migrations and reviewed source hashes passed. Both owned bounded
  Books Census and owed-checks Jobs completed on the signed image. The same-Fix recovery is on main in
  [978](https://github.com/thaynes43/haynesnetwork/pull/978); interim evidence merged in
  [982](https://github.com/thaynes43/haynesnetwork/pull/982). Runner completion does not satisfy dated or member-use
  evidence. [PLAN-077](plans/077-self-service-media-repair.md) remains active; exact identities and proof are in the
  [runtime record](context/2026-10-14-self-service-repair-runtime-proof.md).
- Pokemon E1 to E7 and E9 to E20 are nineteen normally completed, fully proved slots. The v0.125.2 predecessor
  was confirmed gone before fresh complete post-deletion proof. Current finite Job
  `frontend/pokemon-owned-cont-v1253-20261014-0830` was actually created at 08:42:01Z on signed v0.125.3 after
  complete fresh proof and root manifest review. It adopted those nineteen slots without replay and started a new
  control namespace at 1. Preserve the original checkpoint and capture time. E8/E31 retain their files; never use Saon.
- Pokemon E21 now has its own replacement Fix and verified Carry. The actual source is 1920x1080/1469914845 bytes,
  with English AAC stream 4. Root viewed frames at 300s/750s; caretaker, net enclosure and collapsed house support
  the Foul Weather Friends story inference. One owned import was authorized at 09:03Z after fresh guards;
  IMPORT4 was delivered once under root authorization and accepted at 09:05:01.977Z after fresh PLAN3, source
  and protected-file checks.
  **Normal completion and Plex proof are still pending**; control delivery does not establish completion.
- Mickey E1 to E8 are the first four fully proved, normally completed initial slots. The reviewed native-ledger
  contract fix passed fifteen focused cases, affected types and the actual three-prefix read-only check before
  signed Job `frontend/p077-mickey-resume-v1253-r2` started at 08:14:03Z. E7/E8 recovered under the original
  Fix/Carry, with one audited retry, whole paired import, English and literal cards, matching source/library bytes,
  both-server/current-zero proof and preserved five plays on the correct S3 copy. Finish was accepted at 08:42:17Z.
  E9/E10 is now in progress; source story and English remain pending and no import is authorized. Final E13 to E16
  runs last, after all twenty-three initial slots and a fresh root-reviewed physical same-content mapping.
- Actual Pokemon expiry/cutoff is 13:40:21.983Z/13:25:21.983Z; Mickey is 14:10:35.213Z/13:55:35.213Z.
  Declaration `act-073758-527071` covers frontend, media, downloads, Plex, PlexOps, Sonarr, SABnzbd and HaynesTower
  until **2026-10-14T14:37:58Z**. Root owns renewal and ending it. Keep each write inside its finite cutoff.
- Ben remains done. Q-12 remains asked and unanswered, with no notification writes. The requested receipt page
  was delivered; that did not authorize changing Seerr notification settings. OC-056 stays held until
  **2026-10-15T20:10Z** and closed blocking Fixes. Paw Patrol's tvdbAiring ordering switch must finish inside its
  verified Carry before regenerating the season plan; preserve Runaway Stargazer. Final step-6 evidence follows
  the repairs and formal hold. P8 remains staff practice, with no readiness metrics or gates.

## 2026-10-14 07:56Z: v0.125.3 verified live; Pokemon E20 checkpoint; Mickey startup contract fix

- Signed [v0.125.3](https://github.com/thaynes43/haynesnetwork/pull/980) is verified live through
  [haynes-ops 3922](https://github.com/thaynes43/haynes-ops/pull/3922) and its merged actual report
  [3924](https://github.com/thaynes43/haynes-ops/pull/3924). All three app/migrator pairs, all 26 templates, health,
  107 migrations and reviewed source hashes passed; both bounded worker-node verification Jobs completed on the
  signed image. Runner completion does not satisfy member-use or dated evidence. [PLAN-077](plans/077-self-service-media-repair.md)
  remains active; read the [runtime proof](context/2026-10-14-self-service-repair-runtime-proof.md).
- Pokemon E20 completed normally. The [completed-slot proof](context/2026-10-14-pokemon-completed-slot-proof.md)
  records nineteen accepted slots with full Fix/Carry/event identities. The old worker held at finish 39 with no
  E21 control, then its exact Job UID was deleted; actual Job and Pod were confirmed gone. Fresh complete
  post-deletion proof passed on v0.125.3, with both Plex servers, every captured account, all physical parts and
  protected identities. Preserve the original capture time and checkpoint SHA `34ffb14696bef28fdeaed3bc44995398572ba36f62fab1ed33c5c2a165606ad2`.
- The corrected cold Pokemon worker has write-time reserve checks, complete account/physical coverage, bounded
  underlying history and exact original-grab receipt authority. Exact worker SHA
  `2b24b60ed6b2ee87b499a6ec89e2b7134d866a24a17dc7256d2aa15706849d3d` passed independent review. Generator, actual
  complete post-deletion evidence and the new UID-bound control helper still need final launch review. No successor
  or E21 control is authorized by this note. Never use a partial proof or timestamp-only freshness update.
- Mickey's first cold recovery Job `8ad2f439-73af-41b9-b304-b76be1dc5cba` refused startup at 07:52:19Z before any
  control or media write. It wrongly expected a file ID in production's normal ledger payload. Fix the temporary
  guard by joining real native source-event ID/episode/download to bounded import history and immutable audited
  whole-slot files; retain all strict physical/mark checks. Keep both the original terminal predecessor and this
  failed startup as evidence. Original pending Fix/Carry, empty E7/E8 and zero retry/import claims are unchanged.
  Fresh plan digest `1b07bfb991bba22f07a29a4450931ec79ea838021ab0d3fbf209231a2e70b34c`, iVy key `de801bbbf5384ede`
  is reviewed; a new cold launch needs independent code review, actual fresh guard and root manifest review.
- Root ended old declaration `act-051827-491938` after its successor was active and the Pokemon predecessor gone.
  Current declaration `act-073758-527071` expires **2026-10-14T14:37:58Z** and covers both finite continuations.
  Each absolute expiry plus shutdown margin must fit the actual record. Root ends it after verification.
- Ben remains done; Pokemon E8/E31 retain their wrong files and Mickey E13 to E16 still run last. Q-12 remains
  asked and unanswered; P7 is on as user 19 without writes to protected issues 1 to 4. OC-056 remains held until
  **2026-10-15T20:10Z** and closed blocking Fixes, with Paw Patrol ordering first inside a verified Watch Carry.
  Final step-6 snapshot follows the repairs and formal hold. P8 remains staff practice; the owner judges readiness.

## 2026-10-14 07:25Z: signed v0.125.3 deploying; Pokemon through E19; cold worker guards corrected

- [PLAN-077](plans/077-self-service-media-repair.md) remains active. The audited same-Fix recovery and scoped
  janitor hold merged in [978](https://github.com/thaynes43/haynesnetwork/pull/978), then
  [release 980](https://github.com/thaynes43/haynesnetwork/pull/980) merged after all four required checks.
  v0.125.3's exact GHCR digest and explicit cosign verification passed independent read-only checks. Deployment is
  in progress; serving production was last verified on v0.125.2. See the
  [runtime proof](context/2026-10-14-self-service-repair-runtime-proof.md).
- Pokemon S3 E1 to E7 and E9 to E19 completed normally with actual imports, physical English/story proof and
  protected-file checks. A fresh strict audit checked both Plex servers, every captured affected account, complete
  physical item coverage and unchanged correct-copy marks. Every replacement is unmarked. Current E20 is in progress;
  finish it, then hold the verified idle checkpoint before E21. Never replay a completed replacement.
- The old finite worker lacks a write-time deadline reserve check. Its corrected cold successor must check each
  actual Arr/Plex write, including mutating GETs and neutral queue cleanup. Require the old Job and Pod actually gone,
  fresh full post-deletion proof, signed v0.125.3 verified live and real scoped activity coverage before launch.
  The frozen running worker has not been patched. Its current UID remains `adcad698-99a1-4b2d-9092-50c8f6e1ba29`.
- Mickey's first three paired slots remain complete. E7/E8 recovery reuses the original NULL-requester Fix
  `d26e411f-7b47-42e4-a363-2633de493d64` and verified Carry. Never import the proved wrong janitor source, delete again,
  borrow a member actor or create a second Carry. The cold continuation's deadline, captured-account/physical coverage
  and bounded-history guards passed independent review. Its prepared envelope is still unlaunchable: it needs actual
  signed deployment, fresh exact retry/source evidence and a new declaration covering its finite lifetime. Original
  terminal-worker serial 5 and later reconciled serial 20 are distinct provenance. E13 to E16 still run last.
- Ben E10/E12 remain complete. Pokemon E8/E31 retain their wrong files because correct story/group/English are
  unproved; this is not evidence that no source exists. Never use Saon or credit old-content marks onto replacements.
- P7 remains on as user 19; protected Seerr issues 1 to 4 are unchanged and the removed owned fixture is excluded from
  member evidence. Q-12 remains asked and unanswered, with email and web push off. The requested receipt page was
  delivered; it did not authorize any Seerr notification setting change. P8 remains staff working practice, and only
  the owner judges readiness.
- OC-056 stays held until **2026-10-15T20:10Z** and closed blocking Fixes. Paw Patrol ordering comes first inside a
  verified Watch Carry, then regenerate the season plan and preserve Runaway Stargazer. Final owed evidence follows
  the repairs and formal dated hold. Root declaration `act-051827-491938` expires 11:18:27Z; it does not cover a fresh
  six-hour continuation launched now. Root supplies actual successor coverage and ends each declaration after work.

## 2026-10-14 05:58Z: v0.125.2 verified live; Pokemon through E14; Mickey retry under review

- [PLAN-077](plans/077-self-service-media-repair.md) remains active. Signed
  [v0.125.2](https://github.com/thaynes43/haynesnetwork/pull/975) is verified live through
  [haynes-ops 3919](https://github.com/thaynes43/haynes-ops/pull/3919): all three serving app/migrator pairs, all 26
  templates, health, migrations and both bounded verification Jobs passed. Its read-only paired-file hint check also
  passed against all 24 real audio tracks on both Plex servers. It includes
  [974](https://github.com/thaynes43/haynesnetwork/pull/974) and the proved PostgreSQL
  fixture teardown fix [976](https://github.com/thaynes43/haynesnetwork/pull/976), each with all required checks green.
  Read the [runtime proof](context/2026-10-14-self-service-repair-runtime-proof.md) and
  [cold-start note](context/2026-10-13-self-service-repair-codex-handoff.md).
- Ben S1 E10 and E12 are correct, physically English and verified on both Plex servers. Pokemon S3 E1 to E7 and
  E9 to E14 completed normally with per-file, story, English, protected-file and account-state proof. The old
  continuation was stopped at its verified idle checkpoint to correct bounded native-history observation. Its actual
  Job and Pod UIDs were confirmed gone before full read-only revalidation. The corrected signed v0.125.2 successor,
  `frontend/pokemon-owned-cont-v1252-20261014-0530`, UID `adcad698-99a1-4b2d-9092-50c8f6e1ba29`, started at
  05:36:31Z, adopted only the sealed eleven-slot prefix, then verified E13/E14. E15 is now active. Never replay completed replacements.
- Mickey's E1/E2, E3/E4 and E5/E6 are verified and completed. E7/E8's original correct download failed as a Duplicate
  NZB after its verified Carry and old-file removal. The janitor's later download physically contains the old wrong
  stories and must not be imported. Fresh replacing-mode offers include a distinct English iVy release; absence of
  ordinary Release Pick offers was not a no-source conclusion. P4 decision 39 documents a same-Fix audited retry and
  janitor interlock before code. Further recovery writes wait for [978](https://github.com/thaynes43/haynesnetwork/pull/978), its signed deployment
  and exact plan review. Review caught ownership, receipt-lifetime and repeated-failure defects; each is being fixed.
- Pokemon E8 and E31 retain their wrong files: group, correct story and English remain unproved. Never choose Saon.
  Mickey E13 to E16 still run last, after the new E7/E8 content and all initial slots have been proved. Carried marks
  on old stories never credit a replacement. Final per-slot proof must reach main with the program notes.
- [977](https://github.com/thaynes43/haynesnetwork/pull/977) fixed owned Seerr test-process cleanup and merged after
  all four checks. Its two advisory findings were addressed; the renewed review had no findings.
- P7 comment and resolve remain on as user 19; the 04:42Z read-only audit preserved all protected Seerr issues 1 to 4
  and found zero bridge-write rows for them. The removed Ghost
  smoke fixture is excluded from real-report evidence. Q-12 is asked and unanswered; email and web push remain off.
  P8's admin guidance is live as staff working practice. The owner alone judges readiness, with no counter or gate.
- OC-056 is held until **2026-10-15T20:10Z** and closed blocking Fixes. Paw Patrol's tvdbAiring ordering switch
  comes first inside a verified Watch Carry, then regenerate its season plan and preserve Runaway Stargazer.
  Final step-6 owed evidence still follows the current repairs; staff work is not first-member use.
- Root declaration `act-051827-491938` expires 2026-10-14T11:18:27Z. The continuation deadline is 10:36:31Z;
  start no replacement after 10:21:31Z, reserving time for a safe idle checkpoint. Only owned processes stop.

## 2026-10-14 01:25Z: owned imports corrected; release v0.125.1 pending; never replay the old batches

- [PLAN-077](plans/077-self-service-media-repair.md) stays active. Production remains v0.125.0; P7 is on as user 19,
  with the deleted owned Ghost fixture verified and excluded from real-report evidence. Q-12 is asked and unanswered;
  Seerr email and web push stay off. Read the [cold-start note](context/2026-10-13-self-service-repair-codex-handoff.md).
- [#970](https://github.com/thaynes43/haynesnetwork/pull/970) rejects ambiguous episode titles in Language Replace.
  [#972](https://github.com/thaynes43/haynesnetwork/pull/972) adds audited owned-download checks and whole-target imports,
  neutral queue cleanup after actual import proof, full-slot Fix completion and member guidance. Both merged after
  all four required checks passed. [Release #971](https://github.com/thaynes43/haynesnetwork/pull/971), v0.125.1,
  contains both fixes; its updated head is still being checked. Do not run the prepared media helpers until its
  signed image is deployed and verified on all three pins, active pods and CronJob templates.
- The original batches stopped safely. Ben E12 is correct and physically English. Ben E10 is the correct story but
  Arabic only; the fresh English Language Replace is prepared. Mickey's first slot cleared only E1/E2; its correct
  completed download is held by native numbering that claims E1 to E4. E3/E4's wrong file remains untouched.
  Pokémon's first slot cleared only E1; its correct completed download is held under raw E12 numbering. E12's wrong
  file remains untouched. These owned downloads and parents must be resumed, never re-grabbed or replayed.
- Pokémon E8 and E31 stay held: two bounded NZB reads found only obfuscated split archives and parity subjects.
  Correct story, group and English are unproved. This is not evidence that no release exists. Never pick Saon.
- The verified old-content carries are Ben E10/E12, Mickey E1/E2 and Pokémon E1. Complete per-slot physical story,
  English, immutable file, protected-file, Plex visibility and account mark proof before advancing. Mickey E13 to E16
  still run last, after new E7/E8 content is proved. The owner alone judges readiness; staff use the tools first.
- Active media declaration: `act-005117-418778`, scoped to frontend, media, downloads, Plex, Sonarr, SABnzbd and
  HaynesTower, expires 2026-10-14T02:51:17Z. Root owns renewal and early end. Only stop owned Jobs or processes.
- OC-056 remains held until **2026-10-15T20:10Z** and closed Fixes. Paw Patrol's TVDB airing ordering switch must
  finish in a verified Watch Carry before regenerating its season plan. Preserve the only Runaway Stargazer file.

## 2026-10-13 23:20Z: Codex takeover, v0.125.0 deployed and P7 on; #928 replacements underway

- [PLAN-077](plans/077-self-service-media-repair.md) remains active. Read the updated
  [cold-start note](context/2026-10-13-self-service-repair-codex-handoff.md) before resuming.
- [#965](https://github.com/thaynes43/haynesnetwork/pull/965) and
  [release #968](https://github.com/thaynes43/haynesnetwork/pull/968) merged; the image and signature were verified,
  then [haynes-ops #3905](https://github.com/thaynes43/haynes-ops/pull/3905) deployed v0.125.0. All three web replicas,
  every active frontend app pod and all 26 app CronJob templates use it. Migrations 0105 to 0107 and both bounded
  verification Jobs passed. Historical finished Job pods were retained.
- P7 comment and resolve are on as user 19. Owned Ghost fixture issue 5 passed invitation, pending, resolve and
  deletion checks at 23:09Z, with no library writes. Issues 1 to 4 were unchanged. The fixture is excluded from
  OC-052 and member-use evidence.
- Q-12 was asked through the owner's question tool after that check, recommending web push. Answer pending;
  Seerr email and web push remain off. No readiness count or default-policy question was asked.
- #928 underway: `frontend/p077-ben10-replace-batch-10132320` is running approved S1 E10/E12 replacements;
  Mickey's 23 initial slots are approved (22 AndreMor, E11 GoApe 720p), waiting for Ben's verified carries.
  Pokémon's fresh plan is complete, with alternatives under final review. Media activity `act-231926-392897`
  expires 2026-10-14T01:19:26Z; end it once all media work is verified. Never replay a completed batch slot.
- [Ben and Mickey content-copy evidence](context/2026-10-13-ben-mickey-wrong-content-copy-mappings.md) and
  [Pokémon evidence](context/2026-10-13-pokemon-wrong-content-copy-mappings.md) preserve IDs, names, bytes and
  physical content proofs. Recheck identity before mapping; old marks never credit that slot's replacement.
  Mickey E13 to E16 run last, after the new E07 to E08 content is proved. Actual import and content verification
  are still owed, even after a grab succeeds.
- OC-056 stays pending until **2026-10-15T20:10Z** and closed Fixes. Paw Patrol's TVDB airing ordering switch
  must finish inside a verified Watch Carry before regenerating its season plan. Keep the only Runaway Stargazer
  file. P8 remains lightweight staff working practice; the owner alone judges readiness.

## 2026-10-13 23:30Z: HANDOFF TO CODEX. Self-service media repair program: P0 to P6 live, P7 released but not deployed, PR #965 ready

**Superseded:** follow the live 23:20Z takeover record above. This original handoff retains its supplied timestamp;
its merge, release, deployment and bridge-enable steps are complete.

- **Start here:** `.agents/context/2026-10-13-self-service-repair-codex-handoff.md` has the goal, phase status, the resume steps in order, every owner ruling and the ops facts.
- **First steps:**
  1. Merge PR #965 (wrong-content replace tool, checks green), release v0.125.0 (it also carries P7, v0.124.0) and deploy it.
  2. Switch P7 on: `seerr-bridge.ts --set --user 19 --comment on --resolve on`. Live-check it on a test issue, then delete the test issue.
  3. Ask the owner Q-12.
  4. Run the wrong-content replacements for #928 (Ben 10 (2016) S1, Pokemon S3, Mickey Mouse S1), following the ruling in the note.
- **Dated:** OC-056 cannot run before 2026-10-15T20:10Z. Production runs v0.123.1. Title Check: 155 open flags.

## 2026-10-13 21:00Z: the Watch Carry (ADR-114), live in v0.122.0 and v0.123.0; watched seasons moved with everyone's marks; open flags 310 to 155

- **What** (owner ruling on #928, "Carry marks, then move"; DESIGN-055 P4 decisions 26 to 37):
  - Every staff move now runs inside a **Watch Carry**: `season-run`, `copy-run` and the new `ordering-run`.
  - It snapshots every account's Plex plays and resume points on every server, and the move refuses when a read fails. The owner is read with the server token, each friend with the per-server token plex.tv lists (never stored or printed).
  - It clears the items the move takes files away from, moves, then puts each account's state on the item that now plays the file they watched.
  - It verifies per account, with one audit row per mark.
  - `carry-status`, `carry-finish` and `carry-revert` are the staff tools. Long runs go as a Job, so a web-pod rollout cannot kill them.
- **Also shipped (v0.123.0):**
  - `--place` may change the episode count or name episodes that are not adjacent.
  - A second open cycle parks on a second free episode.
  - The Second-Copy Fix takes a multi-episode copy (`--copy-of 46-47`).
  - A byte-identical copy is told apart by its file name.
- **Shipped:**
  - hnet #944 and #950; release PRs #949 and #959.
  - haynes-ops #3897 and #3901. Migration 0104 is applied.
- **Live run** (17:14Z to 20:10Z; PLAN-077 P4 follow-up "The Watch Carry" has every season):
  - 29 season re-maps, 33 copy fixes and 4 Plex ordering switches, all verified per account. The switched shows are Alaskan Bush People, Fireman Sam, Pokémon and Bob the Builder.
  - Ben 10 (2016) S1, S2 and S4 were placed by title cards. Its S2 searches re-grabbed LAZY's mislabels; they were removed again and blocked with pair terms.
  - 0 mismatches and 0 failed writes.
  - 359 watched files and 35 resume points now sit on the item that plays them, across 12 people.
- **Open:**
  - OC-056: Bubble Guppies S5 and Paw Patrol S5 E43-E47 wait for their Fix requests to close.
  - #928: the owner must decide on Mickey Mouse S1 (Season 3 stories on S1), Pokémon S3 (Horizons episodes) and Ben 10 (2016) S1E10 and E12 (Ben 10 (2005) episodes). Mecha Builders S1, Alaskan Bush People S4, Fireman Sam S6E01-E13 and Pokémon S8 cannot run, each with its reason on the issue.
  - Paw Patrol's Plex ordering is not TVDB (7 of 26 S5 titles right). Switching it with a carry is the next step if the owner wants Paw Patrol's titles fixed.

## 2026-10-13 19:00Z: PLAN-077 P6 shipped: the language-aware Wrong language, live in v0.122.2, both remedies on; 144 shows set to English

- **What** (DESIGN-055 D-08, P6 decisions 1-13; ADR-109 C-02 and C-07 carry the writes, so no new ADR):
  - **Audio Preference** (T-323): a Wrong language report whose file already has the wanted audio sets the show's
    preferred audio language in Plex. The setting applies to everyone, on every server that carries the show, and
    each server is read back.
    - Q-03 ruling: this happens only for the show's original language. Anything else, and every movie (Q-08: Plex keeps
      no movie-level setting), gets guidance: which track to pick, named as Plex lists it, and how to switch it on a
      browser, a phone and a TV.
  - **Language Replace** (T-324): when the file lacks the wanted audio, an episode or movie Fix deletes the file, blocks
    its download and grabs the first release the *arr would take with that language. It skips packs, hard refusals,
    the Same Release and another post of the file's own release. With no such release, nothing is removed; a season is
    fixed one episode at a time.
  - Staff tools in a web pod: `tsx /sync/src/scripts/repair-guide.ts audio-preference`, `language-plan` and
    `audio-scan [--apply-original eng]`.
- **Shipped:**
  - hnet #942 (v0.121.0).
  - #951 and #953 (v0.122.1): the Sonarr full sync had failed since 2026-10-09 on a series without `statistics`
    ("Zodiac (2028)"), now fixed; and the Language Replace guard.
  - #954 (v0.122.2): a show's own Plex item wins over a same-named movie.
  - haynes-ops #3896, #3899 and #3900: 3/3 web pods and all 26 CronJobs on v0.122.2.
- **Remedies:** `audio_preference` on at 16:54Z and `language_search` at 17:49Z, each audited, actor null.
- **Verified live:**
  - The Lost Tapes and Butterbean's Cafe read `already_set` (en-US on both servers).
  - Boruto/English reads guidance `not_original`, GoodFellas reads guidance `movie`, and JUJUTSU KAISEN/Japanese reads
    `set`.
  - The Language Replace plan for JUJUTSU KAISEN S02E06 now picks a Kitsune BluRay DUAL release.
  - A one-off full sync ran Sonarr cleanly again: 2 series inserted, 322 history rows relinked.
- **Sweep:** 143 English originals that Plex starts in another language were set to English as staff, plus Love, Death
  & Robots on v0.122.2. Each is a completed `audio_preference` Repair Request, read back on both servers. Examples:
  Star Trek: Voyager in German, Jessie in Czech, SpongeBob, Paw Patrol and ER. The final re-scan shows 146 set and no
  English original open; Sugar has no Plex match, so there is nothing to write.
- **#955 ruled "English if present" (owner, 2026-10-13):** ADR-115 and DESIGN-055 P6 decision 14 record it. It
  amends ADR-109 C-07 for staff writes only; a person's report keeps the original-language rule.
  - Applied as staff on v0.123.1 (hnet #958, #960; haynes-ops #3903) with `audio-scan --apply-household`: 30 shows
    set and read back.
  - 11 of them are non-English originals now playing English: One Piece, Dragon Ball, JUJUTSU KAISEN, Demon Slayer
    and others. Boruto, Pokémon: Twilight Wings and Frieren are no-ops.
- **Open:**
  - OC-055: the first person's Audio Preference or Language Replace.
- **Next:** P7 (Seerr writes).

## 2026-10-13 16:30Z: Release Pick follow-ups #931 and #936; v0.120.1 live; Zom 100 and Croc fixed; `title_mismatch` stays report only

- **#931 (Radarr grabbed The Convert for Zom 100):**
  - Zom 100 is fixed. A staff Release Pick of the OzONE 1080p NF WEB-DL imported at 14:45Z (Radarr 9830), and Plex
    shows the right 130-minute film. The first pick, the 2160p DUAL, failed in SABnzbd and closed as failed.
  - A census of every Radarr grab since 2026-07-03 found 8 wrong-movie grabs. Croc (Supergator) is fixed with a staff
    override pick of an English 720p WEB. A Movie of Eggs and Star Wars Rebels: Spark of Rebellion have no real
    release anywhere.
  - `title_mismatch` was **not** enforced. ADR-110 C-02 gives it no cell, and the fresh spot-check fails the bar:
    Radarr's only row is a right release (Hope, `Hopeu.2026`), and 10 of Sonarr's 26 are probably right
    (Peppa.Pig.2022). PLAN-065's ladder log, 2026-10-13, has the evidence.
  - The Radarr per-movie Mislabel Block is not built: it needs movie tags, a new write kind. The design decision is
    parked in [#940](https://github.com/thaynes43/haynesnetwork/issues/940), with the recommendation to leave it for
    now. NinjaCentral was not reported, because there is no channel from the cluster.
- **#936 (a release that holds several missing episodes):**
  - Shipped in [#939](https://github.com/thaynes43/haynesnetwork/pull/939) (v0.120.0) as DESIGN-055 P5 decision 17.
  - Its live check found Sonarr's scene mapping filing Spidey's untitled `S05E09E10` (E09 and E10 by subtitles) on
    E17 to E20. Staff deleted that file at 15:56Z with a read-back, so E17 to E20 are missing again.
  - [#945](https://github.com/thaynes43/haynesnetwork/pull/945) (v0.120.1) refuses a multi-episode row the *arr
    renumbered (`renumbered`). Read live on v0.120.1 at 16:26Z: S05E20's JFF and RBB rows are Not allowed with that
    reason. Spidey S05E17 to E20 cannot be fixed from the app, because no indexer has their content. Plex shows no
    E13 to E20 on either server. The pick's Repair Request reads `completed`, since the import did land before the
    delete.
- **Spidey S5's other files were already misfiled:** five of six sit on the wrong episodes. The subtitle evidence and
  the right placement are on [#928](https://github.com/thaynes43/haynesnetwork/issues/928#issuecomment-6149686202).
  It needs hand ManualImports.
- **Deployed:** haynes-ops [#3894](https://github.com/thaynes43/haynes-ops/pull/3894) (v0.120.0) and [#3895](https://github.com/thaynes43/haynes-ops/pull/3895)
  (v0.120.1). The web pods, 24 sync CronJobs, the owed-check runner and the Books Census are all on v0.120.1. No
  migration.
- **Open:** #940 (owner decision, not urgent). Spidey S5 is on #928. OC-054 (the first person's pick) continues.
- **Next:** P6 (language-aware Wrong language), in progress by another agent.

## 2026-10-13 15:10Z: #928 round: Plex ordering, Second-Copy Fix (v0.119.0), watched-season facts; open flags 400 to 321

- **Plex ordering (staff hand op, coordinator ruling: no app write, no ADR).**
  - Four shows with no watch state on either server were switched to TheTVDB (Aired) on HaynesOps and HaynesTower,
    refreshed, and read back: Midsomer Murders, The Fairly OddParents, Leah Remini and One Piece. Their flagged seasons
    were then re-mapped.
  - The Thundermans went back to the library default: Plex's TVDB data for S4 runs one episode off.
  - Alaskan Bush People, Fireman Sam and Pokémon were not touched, because someone has watch state on them.
  - To undo a switch: `PUT /library/metadata/<show ratingKey>/prefs?showOrdering=` (empty is the library default), then
    refresh.
- **Second-Copy Fix** (`repair-guide.ts copy-plan | copy-run`, DESIGN-055 P4 decision 25; hnet #932, release v0.119.0,
  haynes-ops #3891).
  - 37 slots were fixed as staff, each after evidence that its content sits on its own episode.
  - 27 now hold their own episode. 10 are missing, with no correct release yet.
  - 23 staff pair terms block the mislabelled names that the first searches re-grabbed.
  - Law & Order S3E16's release was blocklisted by hand (its name term would also block other Law & Order shows).
- **Watched seasons:** 11 accounts (HaynesTower), 8 complete and 34 partial account-seasons. Bob the Builder S1 and
  Married... with Children S2 were fully watched by everyone with state, and were moved. Carrying marks for friends is
  possible only with new code, which is an owner decision in #928.
- **Also re-mapped:** Ben 10 (2016) S2, and Batman S1E54 and E59.
- **Details:** PLAN-077, P4 follow-up, "The #928 round".
- **Open (owner, #928):**
  - The watched seasons.
  - The three held shows' ordering.
  - Ben 10 (2016) S1, S2 and S4 mp4 identification.
  - The 10 missing episodes, which Sonarr keeps searching.

## 2026-10-13 14:30Z: PLAN-077 P5 shipped: the Release Pick, live in v0.119.1, remedy on; first real pick (SpongeBob S17E18) imported

- **What:** "See every release" (DESIGN-055 D-06, decisions 1-16 after D-06). It lists every release for one missing
  episode or movie, with the *arr's reasons in plain words, the Best choice first, and "Releases you can't pick" with an
  Ask staff ticket.
  - Each row is one of three states:
    - Grab: approved.
    - Override: every reason overridable, under the owner's Q-01 ruling.
    - Not allowed: a Hard Refusal, which applies to everyone.
  - The read is Sonarr's season list narrowed to the episode. This finds a release numbered for another episode whose
    own title is this one, Case A's real pick.
  - The grab is one `release_pick` Repair Request, then `POST /release` with the body each UI sends.
  - A grab the *arr cannot file goes through P2's Import Check.
  - Staff tools in a web pod: `tsx /sync/src/scripts/repair-guide.ts release-list ...` (read-only) and
    `release-grab ... --key <row key>` (staff's pick, requester null).
- **Shipped:**
  - hnet #926 (v0.118.0), #930 (v0.118.1: another movie's release is refused; disc images are never a pick) and #935
    (v0.119.1: the recommended override weighs the custom formats).
  - haynes-ops #3889, #3890 and #3892: 3/3 web pods and all 26 CronJobs on v0.119.1. Migration 0103 is applied.
- **Remedy:** `release_pick` switched on 13:35Z (audited, actor null).
- **Verified live (PLAN-077 P5 status has the details):**
  - SpongeBob S17E18 matches Sonarr's own search: 22 rows, all overridable.
  - Staff override-grabbed the HDTV 1080p release. Sonarr imported it onto S17E18 "Farmers Market Feud", and the Repair
    Request completed at 13:45Z.
  - Zom 100 (movie) found Radarr approving another movie's releases. This was fixed in v0.118.1; issue #931 tracks
    Radarr's own search.
- **Open:**
  - OC-054: the first person's pick.
  - Issue #931: Radarr id-matched wrong movie for Zom 100.
  - Issue #936: a two-episode release for two missing episodes.
- **Next:** P6 (language-aware Wrong language).

## 2026-10-13 13:25Z: Season Re-map (Q-11) and mislabelled-name terms (Q-10) live in v0.117.0; 29 seasons re-mapped, open flags 622 to 400

- **What:**
  - **Season Re-map** (DESIGN-055 P4 decisions 18 to 24, staff only) runs from `repair-guide.ts season-plan | season-run`.
    - Every file of a season goes where its own names say, or where `--place` from evidence says. `--keep` holds a file
      in place.
    - Swaps and rotations pass through a free Parking Episode, and each file is renamed and read back after its step.
    - A Plex check refuses a move that would make a right Plex title wrong.
    - Each moved file's Title Check row follows it to its new id.
  - **Mislabelled-name terms** (ADR-113; Q-10 ruled A): pair, double and alias terms in the Mislabel Block, written by
    staff (`mislabel-block.ts add-name`) and by the adoption.
- **Shipped:**
  - hnet #924 (Q-10), #923 (Season Re-map) and #925 (release v0.117.0).
  - haynes-ops #3888: 3/3 web pods, 24 CronJobs, the owed-check runner and the Books Census on v0.117.0. Migration 0102
    is applied.
  - The P5 agent shipped v0.118.0 on top.
- **Q-10 live (12:26Z):**
  - The five hand-profile blocks were adopted as name terms and read back in Mislabel profile 4.
  - Hand profile 3, its tag on series 1061 and tag 31 are deleted by hand, each read back.
  - Hand profile 2 (T.O.T.S., tag 30) stays: it fits no term kind.
- **Season Re-map live (12:26Z to 12:49Z):**
  - 29 seasons and 263 files moved, with nothing orphaned and file counts on disk and in Sonarr unchanged.
  - 237 files are now right. 26 second copies or other content were moved aside and are still wrong.
  - Plex shows every file of those seasons on its Sonarr episode on both servers.
  - Watch state was read from both Plex databases before each batch, and evidence came from read-only subtitle and
    title-card reads.
  - The seasons, placements and leftovers are in PLAN-077, under "P4 follow-up: the Season Re-map".
- **Open:** issue #928 holds the 400 leftover flags by reason:
  - watched seasons (owner decision);
  - Plex numbering (an ADR decision);
  - evidence still to read;
  - second copies, where a Fix needs the owner's go-ahead;
  - two-segment files and one season with no free episode.
- **Next:** #928's owner decisions; OC-053 continues.

## 2026-10-13 03:50Z: PLAN-077 P4 shipped — the Title Check, the Episode Re-map and the Mislabel Block, live in v0.116.0, remedy on

- **What:**
  - **Episode Re-map** (remedy `episode_remap`, on since 03:05Z, audited, actor null). From a TV Fix, "It's a different
    episode of this show" moves the file onto the episode it really is. From a season Fix, "They're all off by one"
    shifts every file from an episode on by one. It moves existing library files with Sonarr's own ManualImport, one at
    a time, each read back, then renames them. It never deletes a file, and refuses anything it would displace.
  - **Title Check** (CronJob `sync-title-check`, hourly at :35). It compares each imported file's name with the episode it
    was filed on. A disagreement flags the episode row on the title page: "Move it" when the move can run, otherwise
    "staff need to move this one" with an Ask staff link.
  - **Mislabel Block**. After a shift that moved two or more files of one release group, the person may block that group
    for that show (one app-owned Sonarr release profile, 365-day terms). The first term is the adopted BiOMA term on The
    Lost Tapes (profile id 4).
  - **Staff tools in the web pod:**
    - `tsx /sync/src/scripts/repair-guide.ts remap-plan|remap-run ...` (a run needs the plan's `--digest`; no requester,
      decision 17).
    - `repair-guide.ts title-check --backfill [--dry-run] | --flags <series>`.
    - `mislabel-block.ts list|adopt|reconcile|offer`.
  - Decisions: DESIGN-055 "P4 decisions" 1-17 (after D-05).
- **Shipped:**
  - hnet #915 (v0.115.0), #918 (v0.115.1) and #920 (v0.116.0).
  - haynes-ops #3861, #3873 and #3882: 3/3 web pods and 24 CronJobs on v0.116.0; migration 0101 applied.
- **Verified live:**
  - The Lost Tapes S01 preview finds nothing to move.
  - The library-wide census judged 18,205 files: 677 real disagreements across 44 series. Subtitle spot-checks confirmed
    3 of 3.
  - Staff fixed the five seasons one claim could fix, 55 files in all: Ben 10 (2016) S3, Clarence S2, Guy's Grocery
    Games S32E10, The Practice S06E17 and Bob the Builder S15E08. Each move was read back, renamed and checked in Plex.
  - **622 flags stay open:**
    - 17 a person can move.
    - 605 are whole-season reorderings and rotations the re-map refuses by design: issue #916, owner question
      DESIGN-055 Q-11.
- **Open owner questions:**
  - DESIGN-055 Q-10: the hand profile's five non-group blocks. The hand profile (id 3) stays until it is ruled.
  - DESIGN-055 Q-11: how to work the whole-season reorderings.
- **Next:** OC-053 (the first week of census, the first person-run re-map, the upkeep), then P5 (Release Pick).

## 2026-10-13 00:50Z: PLAN-077 P3 shipped — the Seerr Issue mirror, the `/r/seerr/<id>` link and `/admin/seerr`, live in v0.114.0

- **What (read-only toward Seerr; the comment and resolve are P7):**
  - **Mirror:** sync mode `seerr-issues` (CronJob every 10 minutes at :06) reads every Seerr issue into
    `seerr_issues` (migration 0100). An `ISSUE_*` webhook triggers one fresh read and is not stored in the Feed.
  - **Title page:** a banner per open report, with the guide its report points at: missing goes to Force Search, a
    file to Fix, Audio preselects Wrong language, a season goes to the season.
  - **`/r/seerr/<id>`:** signed out, an onboarding card ("Sign in with Plex" comes back to the link; the first sign-in
    creates the account). Signed in, the title page with the guide open once.
  - **`/admin/seerr`:** each report with the app's own linked repairs, the fix-it-yourself link (Copy) and an audited
    "Mark fixed by hand" note.
  - **Activity:** admins see a stuck Sonarr or Radarr download's Import Check result (P2 decision 13).
  - Decisions: DESIGN-055 "P3 decisions" 1-12 (after D-11).
- **Shipped:** hnet #911 (v0.114.0) and haynes-ops #3857: 3/3 web pods, 23 sync CronJobs, the owed-check runner and
  the Books Census on v0.114.0.
- **Seerr setting changed:** the webhook types went from 204 to 4044 at 00:44Z (read back; everything else unchanged by
  hash). To revert, POST the same object with `types: 204` to `/api/v1/settings/notifications/webhook`.
- **Verified live (PLAN-077 P3 status has the details):**
  - All 4 (resolved) issues are mirrored with the right titles and episodes.
  - `/r/seerr/3` signed out shows the card. The stored sign-in state's `callbackURL` is `/r/seerr/3`.
  - A posted `ISSUE_COMMENT` refreshed issue 3 without a Feed row.
  - The Import Check row's reads match P2's census.
- **Working practice from now on (DESIGN-055 D-12):** every new Seerr issue goes through the self-service tools first.
  Until P7, post its link on the issue by hand: Copy link in `/admin/seerr`. OC-052 waits on the first real one.
- **Next:** P4 (Title Check census, Episode Re-map, Mislabel Block).

## 2026-10-13 00:40Z: janitor `importable` enforced on Sonarr and Radarr (`arr` back at L2); #910 fixed

- **The flip (OC-051 part 2, PLAN-065 ladder log has the full evidence).**
  - A fresh spot-check came first. It found the same 9 `importable` downloads (8 A Woman of Substance remuxes, The Naked
    Gun 2½), all correct:
    - Runtime and subtitle cue timings match each episode's library file.
    - English audio is present on every download.
    - Each one beats the file it replaces.
    - Nothing was kept on purpose.
  - At 23:28Z one audited `setArrQueueCleanupConfig` call (actor null) set `sonarr.importable` and `radarr.importable` to
    `enforce`. `getQueueCleanupLadder` now reads **arr L2**.
- **First enforcing run, 00:25Z:**
  - Sonarr imported 8 and Radarr 1, with 0 errors.
  - All 9 ManualImports completed, and the replaced files are gone.
  - The HaynesTower server and PlexOps both show the new files.
  - **To undo:** set the two cells back to `census`, from `/admin/janitor` or the same writer.
- **#910 (Butterbean's Cafe, 38 downloads):** closed with evidence.
  - These downloads finished on 2026-10-04, before haynes-ops#3836's unpack script existed (SABnzbd history:
    `script: None`). The categories now run the script, and it handles this pattern, so nothing needed changing.
  - Each was extracted in the sabnzbd pod with the deployed script. All 38 were then judged `importable` (Title
    Evidence `agrees`) and imported by hand: 70 of 70 episodes have files, and both Plex servers list them.
  - No other leftover archive remains under `complete-k8s`.
- **Next:** OC-051 part 1 (the Force Search presses) from 2026-10-13 23:11Z. L2 → L3 needs ≥ 14 days at L2 with the
  queues near zero and the `unknown` residue characterized.

## 2026-10-12 23:15Z: PLAN-077 P2 shipped — queue-aware Force Search and the Import Check, live in v0.113.1, remedy on

- **What:** Force Search on a missing episode or movie now reads the download queue first. The `import_check` remedy has
  been on since 23:11Z (audited, actor null). What it does:
  - A download already on its way: nothing is sent.
  - A stuck finished download that passes the Import Check (T-306): imported through the *arr's own ManualImport, as
    one Repair Request (`import_download`).
  - A stuck download whose name points at another episode: the person may choose "Import this download onto...".
  - A failed or defective download: removed with blocklist and `skipRedownload`, then searched once.
  - Anything else: staff, with a prefilled Helpdesk ticket.
  - A file the import replaces is a ticked "gone afterwards" line.

  New pieces:
  - Title Evidence (with a movie form and a series-year rule).
  - Repair Requests (migration 0099).
  - Janitor classes `importable` (census cell on Sonarr and Radarr) and `title_mismatch` (report only), DESIGN-046 D-27.

  Decisions: DESIGN-055 D-07 "P2 decisions" 1-15. **To switch it off:** `/admin/fixes`, or
  `tsx /sync/src/scripts/repair-guide.ts settings --set import_check=off`.
- **Shipped:**
  - hnet #905 (v0.113.0) and #907 (v0.113.1, the replaced-file line, found in the live check).
  - haynes-ops #3851 and #3853: 3/3 web pods, the 22 sync CronJobs, the owed-check runner and the Books Census on
    v0.113.1.
- **Verified live (read-only; PLAN-077 P2 status has the details):**
  - The new `repair-guide.ts queue-check` and the 22:25Z janitor census agree: Sonarr 8 `importable`, 26
    `title_mismatch`; Radarr 1 `importable`.
  - Spot-check: 9 of 9 `importable` correct. Each one replaces a file already on disk (the A Woman of Substance remuxes,
    The Naked Gun 2½).
  - `title_mismatch` is right on Rugrats 2021 and Franklin 2025 (another show), and withholds Peppa.Pig.2022.
  - `search-plan` on the real stuck targets matched.
- **Next:**
  - ~~Flip the Sonarr and Radarr `importable` cells to enforce.~~ Done 2026-10-12 23:28Z (block above).
  - ~~The 38 Butterbean's Cafe downloads ([#910](https://github.com/thaynes43/haynesnetwork/issues/910)).~~ Extracted
    and imported 2026-10-12 23:38Z; #910 closed (block above).
  - Then P3.

## 2026-10-12: self-service readiness is the owner's judgment, not a count (ADR-112)

- Owner clarification: the PLAN-077 readiness gate (replays, then 3 consecutive Self-Served issues) is dropped. Work every
  new Seerr issue through haynesnetwork.com's self-service tools first; a hand fix is noted and the missing capability goes
  into the plan; the owner decides when self-service is the default. ADR-112 supersedes ADR-111 C-05; DESIGN-055 D-12, Q-04
  amended, Q-09 closed as moot; PRD R-271/US-19/AC-44, glossary T-312/T-313 and PLAN-077 P3/P8 follow.

## 2026-10-12 20:10Z: PLAN-077 P1 shipped — the Repair Guide's Fix guards, live in v0.112.1, remedies on

- **What:** Fix on a movie, episode or season opens the Repair Guide (`repair_guide_remedies`, all four on since
  20:05Z, audited, actor null): the Replacement Preview refuses the Same Release or nothing to replace it; the season
  guard never marks a pack that also backs an episode marked fine, and an episode Fix in a pack must choose; Wrong
  language reads the audio first; Won't play reads Playback Evidence first. Decisions: DESIGN-055 D-09 "P1 decisions".
  Music keeps today's dialog. **To switch a remedy off:** `/admin/fixes` (Repair Guide card), or
  `kubectl -n frontend exec <web pod> -c app -- tsx /sync/src/scripts/repair-guide.ts settings --set <remedy>=off`.
- **Shipped:** hnet #897 (v0.112.0) and #901 (v0.112.1, Playback Evidence matches the session's Plex identity),
  haynes-ops #3847 and #3848, 3/3 web pods on v0.112.1. Docs PR #895 accepted ADR-109/110/111 with the owner's
  rulings; Q-09 (does an Unfixable outcome restart the gate's count of 3) is open and gates P8 only.
- **Verified live (read-only; PLAN-077 P1 status has the details):** GoodFellas refuses the Same Release (FraMeSToR's
  own remux); Ludwig (2024) S01's live pack is held back and its cost shown; The Lost Tapes S01E12 audio is
  Portuguese and English; Playback Evidence reads `no_play` and `played` correctly.
- **Tautulli:** all three instances post play, stop and Playback Error with `server`; HaynesTower through the LAN
  route. OC-050 watches the first webhooks and guided Fixes. Known-Issue Servers empty (haynes-ops#3833 fixed).
- **Next in PLAN-077:** P2 (queue-aware Force Search, the Import Check, Title Evidence, the janitor classes).

## 2026-10-12 17:50Z: PLAN-077 docs Accepted — owner rulings on DESIGN-055 Q-01..Q-05

The owner chose the recommended option on every question and accepted ADR-109, ADR-110 and ADR-111 (DESIGN-055 is
Accepted with them). He approved P1..P8 in PLAN-077's order, **one phase per release, each verified live before the
next**. The rulings are recorded where the questions live (DESIGN-055 Open questions) and folded into D-06, D-08, D-10,
D-12, ADR-109 C-06/C-07, ADR-111 C-03/C-05, PRD R-266/R-267/R-270/R-271 and glossary T-307/T-313:

- **Q-01 (Release Pick override):** anyone who can use Fix, missing items only, within the hourly Fix budget, only
  when every rejection reason is overridable. The hard-refusal list applies to everyone.
- **Q-02 (Seerr writes):** one comment per new issue with the fix-it-yourself link, and a resolve when the linked
  repair completes, posted as a dedicated Seerr bot user via `X-API-User`, never as the owner's account.
- **Q-03 (Plex audio language):** set the title's preferred audio language for everyone on every server only when the
  wanted language is the title's original language; otherwise guidance, no change.
- **Q-04 (the gate):** an agent replays Cases A, B and C as a non-admin user on the built tools, then the next 3 real
  issues are self-served with no staff help.
- **Q-05 (after the gate):** Seerr filing stays open; the app comments the self-service link; staff step in only after
  a self-service attempt fails or when no remedy fits.
- **New, open, gates P8 only:** DESIGN-055 Q-09, whether an Unfixable outcome restarts the Q-04 count of 3.

**Next:** P1 (Fix safety guards and playback triage). Only Q-09 (P8) waits on the owner.

## 2026-10-12 17:30Z: PLAN-077 P0 shipped — janitor stops blocklisting unextracted archives; SABnzbd extracts them

- **The janitor (#887, closed).** "Found archive file, might need to be extracted" is now `unknown`, report only, with
  the reason `Archive left unpacked: …` (DESIGN-046 D-26, hnet #890). It shipped in v0.111.2, which is live (haynes-ops
  #3840, 3/3 pods; the 17:25Z queue-cleanup run used it). No janitor config changed; `arr` stays at L2.
- **SABnzbd (haynes-ops#3834, closed).** haynes-ops #3836 adds `unpack-archives.sh`, in its own ks `sabnzbd-scripts`,
  mounted at `/scripts` on both instances. `script_dir` and the script on the `sonarrtv`, `radarrmovies` and `lidarr`
  categories are `sabnzbd.ini` settings, set through SABnzbd's API; git does not hold them. If that config is ever
  restored or rebuilt, set them again. Proof: 5 obfuscated AndreMor posts were extracted and imported with no hand
  step.
- **The repair (by hand, recorded on #887 and in the PLAN-065 ladder log).** It removed 83 false blocklist entries
  and 4 "Duplicate NZB" entries that followed from them. It deleted the 83 janitor-removed jobs from SABnzbd's
  archived history: SABnzbd kept them as "Completed", so its duplicate check failed every re-grab. Anyone who undoes
  a janitor blocklist must delete that archived job too. Three mislabelled TLHG files (Loud House S10E05, E09, E12)
  went to `/data/haynestower/usenet/_hold-mislabelled-2026-10-12/`. All 9 missing episodes now have files.
- **Owed:** OC-048 (a week of census, from 2026-10-19 17:30Z). OC-049 passed the same day. Subtitles showed the held
  "E09" file is S10E20 and E21, so Sonarr manual-imported it onto both (moved, not copied). The other two held files
  duplicated library content and were deleted along with the hold folder.
- **Plex ordering fixed (same day):** both Plex servers that carry The Loud House (HaynesOps and HaynesTower; HaynesKube
  has no TV library) used the library default ordering, The Movie Database (Aired). That put another episode's title on
  all 8 S10 items, and on 22 more items in S5, S6 and S9. Neither server's database had any play, watched flag or
  resume point on the show for any account, and neither did Tautulli or `watch_events`, so no watch state could move.
  The show-level ordering on both servers is now TheTVDB (Aired), the numbering Sonarr and the files use, and the show
  was refreshed. All 8 S10 titles match their files.
- **S5 and S6 re-mapped (same day).** The 5 items still mis-titled led to the cause. The LAZY AMZN season packs use
  Amazon's numbering, so Sonarr had imported most S5 and S6 files onto the wrong TVDB episodes. In S5, each file was one
  episode late from E02 on. S6 was scrambled. Subtitle text, and title-card frames for one file with no subtitles,
  identified each file.
  - Sonarr: 43 files staged out of the library and manual-imported onto their true episodes (move). 3 duplicates
    deleted. S6 E05-06, E22 and E23 grabbed from correctly named AndreMor/PMTP releases and imported.
  - Plex: Plex's own metadata provider holds stale duplicate entries for S5E09 and S6E11, so those two items have
    locked titles and summaries on both servers. All 215 items on both servers now carry their files' titles.
  - Left as is: **S6E30 A Stella Performance** is the second half of the S6E26 file (Save the Last Pants). Its only
    release is named S06E26E30, which Sonarr and Plex read as E26 to E30, so it cannot be mapped as its own episode.
- **Next in PLAN-077:** P1. The TLHG mislabels are a live example for P4 (Title Check): those single-episode releases
  are named for other pairs, and Sonarr imported them into the wrong slots.

## 2026-10-12 17:29Z: PLAN-076 delivered — watch recommendation acceptance feedback

**The owner's book-repair stop below remains binding.** This task does not authorize resuming it.

The feedback fixes shipped in v0.111.1 and remain live in v0.111.2. Released titles beyond
theatrical-only are eligible outside Plex/watchlists;
commercial listings are optional convenience, never a default filter or ranking boost. The policy
is in native instructions, connected-agent viewing-context descriptions and all four voice prompts.
Agents still own broad research and selections for the request. `viewingBasis` identifies the
source supporting recorded status; zero direct completed plays can still have Plex watched state.
Strict year mismatches offer canonical identity-only alternatives without resolving or assigning
personal evidence. Cached similarity hints no longer imply liking. Missing history stays unknown.

Feature #884/#888 and release #886 passed required gates; signed image/provenance and the deployed
read-only contracts passed. haynes-ops #3837 delivered 3/3 healthy replicas and 24 CronJob templates
with unchanged image-stripped specs/suspension. Guarded voice update #243/#3831 preserved every
unrelated setting; cleanup #3832 removed the temporary entry/commands/mount and private snapshots.
Post-deploy Watch-only reload verified all eleven current loaded tool descriptions, with complete
settings/pipeline preservation and no HA pod restart.
All scoped activities ended. No viewing/watchlist/acquisition writes were performed by this work.
PLAN-076 is in `completed/`; [delivery evidence](context/2026-10-12-watch-recommendation-acceptance-feedback.md)
records commits, digests, checks and cleanup. In ChatGPT, refresh the connector in settings and
start a new chat; native Claude Code/Codex clients refresh tools when a session starts (OPS-015 §8).

## 2026-10-12 16:35Z: PLAN-077 drafted — self-service media repair (docs only, Proposed)

The owner wants Plex users to fix problems themselves on haynesnetwork.com instead of filing Seerr issues for staff,
as a hard rule once the platform can fix what people report. Seerr issues 2, 3 and 4 (GoodFellas, The Paper 2x06,
Regular Show: The Lost Tapes S01) were worked by hand today; none was self-serviceable. Their evidence became ADR-109
(repair in place behind Fix and Force Search), ADR-110 (episode-title evidence and the Mislabel Block), ADR-111 (the
Seerr issue bridge and a readiness gate), DESIGN-055, PRD R-262..R-271 and PLAN-077, all Proposed. Nothing is built.

- **Do P0 first** ([#887](https://github.com/thaynes43/haynesnetwork/issues/887)): since L2 the janitor has removed
  and blocklisted 82 Sonarr downloads for "Found archive file" (9 episodes still missing). SABnzbd adds the `.7z`
  extension only after its unpack step, so obfuscated posts are never extracted
  ([haynes-ops#3834](https://github.com/thaynes43/haynes-ops/issues/3834)).
- **Owner questions** DESIGN-055 Q-01..Q-05 (override authority, Seerr writes, Plex audio language scope, the gate's
  threshold, what the rule does) are open and gate P5..P8 only. Ask them one at a time and fold each answer back in.
- Facts read today: Sonarr and Radarr have no recycle bin; Seerr 3.5.0 has 18 users (17 on default permissions that
  include `MANAGE_ISSUES`), 10 of them with an app account; its webhook sends no issue events.

## 2026-10-12 05:23Z: PLAN-075 delivered — agent-owned watch recommendations

**The owner's book-repair stop below remains binding.** This task does not authorize resuming it.

v0.111.0 is live: factual `viewing_context` and external `check_titles`; `recommend` discloses its
limited cache and no longer boosts Plex/watchlist membership or reserves Plex-first pages. Agents
own broad discovery, current research and selections for the request. ADR-108 / PLAN-076 refines
eligibility: released media beyond theatrical-only is eligible; commercial listings are optional
convenience, never a default filter or ranking boost. PLAN-076 delivered these refinements in v0.111.1.
Missing records stay unknown; plays do not establish liking. Feature #882, release #881 and
haynes-ops #3828 passed required checks; the signed image is on 3/3 replicas and 24 CronJobs.
Read-only live checks resolved external candidates outside Plex without modifying viewing records.

Four voice prompt holders were updated (#241); the helper now prevents OpenAI location drift (#242).
Original cities/settings/API order/metadata were restored and verified through the bounded native
writer (#3829), six accepted serial voice samples observed no added overhead, and cleanup #3830
removed the temporary entry/commands/ConfigMap/mount. Home Assistant is 1/1 Ready with all eleven
Watch history tools. Phone's active Assist-only pipeline is unchanged. PLAN-075 is in `completed/`;
[delivery evidence](context/2026-10-12-agent-owned-watch-recommendations.md) records the exact commits,
image, checks, limited voice sample and restoration. Follow OPS-015 §8 for client schema refresh.

## 2026-10-10 23:02Z: safely closed at owner request; no further book attempts

Tom changed the plan: **wrap safely now; do not start another Ransom, Pathfinder
or optional repair attempt.** Complete cleanup and durable records, retain useful
merged fixes, keep automatic stripping disabled and end this run without an agent
waiting for overnight checks. This supersedes earlier instructions below to proceed
with the next repair. A future continuation must honor that stop.

Ransom V5 failed in the **read-only publisher prelude before writer creation**.
The actual profile expected a null helper config SHA; its READY manifest had the
actual hash. The bridge refused that mismatch. Writer/Pod/PG ownership stayed
null, and the bound operation, writer execution and catalog/EPUB mutation paths
were never reached. The initial missing-env diagnosis was corrected: the helper
manifest contains UID/hash; the separate dynamic env file intentionally has two
overrides. Distinct no-writer/source-order peer `1ad91f30` verifies this boundary.

Normal ops `628e26d4` was restored at **23:01:46Z**, 77.628682s after revoke within
the 130s reserve. Final audit `b56d7a91` at 23:02:04Z verifies all seven controllers
Ready/unheld/owner-free, four original Deployment UIDs with exact Normal specs,
six healthy current service Pods, both owned Job/Pod unions and PostgreSQL leases
absent, and retired recovery watcher. Root's original producer was separately
reaped with an empty group (`c8b9c8ce`). Actual 14 final Native captures were
physically verified (`8863a5eb`); Root acceptance is `29acccde`. Activity
`act-224440-2097018` ended. Historical cache/activation receipts are retained
evidence, not live repair authority.

Final bounded schedule/filesystem closure `26134303` confirms all five book
CronJobs and the LazyLibrarian library scan restored/unsuspended, automatic strip
`0`, and converter lock absent on the unchanged admitted state inode. Acquisition
is covered by the accepted actual Normal runtime/source/app audit. All native
subagents completed; none remains waiting for a scan or overnight check.

Both named repairs remain **unapplied**. Ransom's approved seven-field/tag repair
is tracked in #840; Pathfinder's two selected extras remain in place, its list is
withheld and file-level/nightly coverage remains failed in #864 / OC-047. Broader
#831 accounting is also unfinished; the old 21-move selection is stale. No future
clock, Job, scan or attempt was started after the owner's stop. Q-01 was answered
approving the exact Ransom scope; no pending owner decision caused this stop.

Durable tooling follow-ups: ops **#3798** binds the actual helper config digest;
**#3799 (P1)** addresses catalog commit before EPUB publication, which can leave
a partial repair on a later guard/publication failure. V5 never reached that
boundary; services being healthy alone is not the no-write proof. These are
follow-ups, not authorization to start another attempt in this run.

The five systemic adversarial-review fixes are deployed in v0.110.5. Kometa's
verified run improved from 77m47s to 91s. Completed 290 metadata-edit operations
(289 current paths) and 116 reading-list additions must not be replayed. The
evidence-file creation bug was fixed at all three sites in ops #3784; subsequent
source fixes remain merged. EPUB cleanup does not rewrite MP3/M4B tags. The
`downloads/slskd` filling-volume alert resolved after its existing claim grew to
4 GiB; books already use `gasha01` NFS.

Production acquisition is normal and **`STRIP_SERIES_METADATA=0`**. Draft ops
#3571 remains held; no scheduled nightly/hourly success is claimed and no agent
from this run should wait for it. Actual results and retained evidence:
`.agents/context/2026-10-10-final-book-repair-verification.md`.


> The single resume point for agents. A fresh session should be able to orient from **only this
> file + `CLAUDE.md`**. Update this in the same change as any milestone. Derive current state from
> the top down; you should not have to reconcile anything.
>
> **Owed checks live in `.agents/owed-checks.yaml`** (DESIGN-053, since 2026-10-06), not in lettered prose. Every
> check that was pending in the blocks below, (b) to (v) plus the v0.107.5 "6 minted", is a row there (OC-001 to
> OC-020, the old letter in `legacy`); the prose below is history. Overdue rows open the `owed-checks` GitHub issue.


## ▶ 2026-10-10: reading lists restored; duplicate cleanup and scheduled scan remain

The adversarial review is complete and its five fixes are deployed in v0.110.5.
Kometa's verified run fell from 77m47s to 91s after restoring one bulk IMDb
request. Evidence and limits remain in
`.agents/context/2026-10-09-parallel-review-outcome.md`.

The earlier backfill completed **290 verified EPUB metadata-edit operations**.
Later verification matched 289 current paths; LazyLibrarian replaced one old
edition. Three Pathfinder EPUBs subsequently became unmapped during the nightly
scan, so #864 remains a real unresolved regression. Do not replay that backfill.

Reading-list completion added **116 missing book entries across 39 lists**:
19 entries in eight existing lists and 97 in 31 new lists. All existing entries
were preserved. Libretto has 106 recipes; the original 75 recipes and acquisition
settings are unchanged, and the 31 new recipes have acquisition disabled.
Pathfinder's list remains withheld pending its file repair and fresh mapping.
The completed batches do not need replay. The latest verification is
`/home/dev/work/hn-825-reading-policy-four-1010-03/actual-four-verification-receipt.json`,
SHA-256 `fe2d2d9d93c7ca1230814b03e52f16bee76e6e2da0034e8c44b5f5113a920154`.

Production acquisition and services are normal; `STRIP_SERIES_METADATA=0`.
The two selected Pathfinder extras have **not moved**. Retain the authoritative
LazyLibrarian EPUB, its PDF and genuine Visitors; quarantine only the two approved
extras after fresh fenced authority. #831 also requires accounting for the other
duplicate groups using the fresh retained physical, Native and ownership exports.
The historical 21-move selection is stale, and protected or ambiguous copies stay.
EPUB cleanup does not rewrite MP3/M4B tags.
Historical metadata edits and completed reading-list batches must not be repeated.
The signed census/COPY image is qualified as `628e97…`; this completed image
work does not prove that a production file move succeeded.

The latest closed attempts are Pathfinder V24 and Ransom V5; their zero-write
refusals and accepted Normal audits are recorded above. Earlier exporter,
policy-input and current-profile defects were corrected prospectively.
Preserve the image, verifier and original clocks.
The prior 50s misses remain failed; past cold timings are not future guarantees.

The owner's PVC pages were confirmed as `KubePersistentVolumeFillingUp` for
`downloads/slskd`. Ops #3762 expanded that same claim from 2 GiB to 4 GiB without
restarting Slskd; about 52% free space and exact AlertManager clearance were
verified. This is application database/history storage, not book scratch space.
The book jobs already use read-only `gasha01` NFS and emptyDirs; no scratch PVC
or NAS migration is needed. Historical PVC-matching holds below are superseded.

A separate fresh read-only Ransom check at 15:52Z confirms 75 days without
all-user reading activity, current IDs and seven before-cells, no competing alias,
and unchanged target saved reading state. Its aggregate is `e6e88737`; the
historical native proof remains historical. PLAN-074's required seven-field
catalog ruling was asked through the phone tool after Root verified this premise;
The owner answered Q-01 approving the exact seven-field repair, tag removal and
guarded scans. Keep the whole-folder hold until actual execution and preservation
are accepted. That approval does not enable the global hourly strip.

OC-047/#864 remains failed pending the repaired files and a **real scheduled**
Kavita scan. The next derived schedule is October 11 at 04:00Z (midnight New York);
manual force/ordinary scans cannot establish scheduled-origin success. Hourly
strip draft ops #3571 remains held until that proof and its subsequent hourly
validation. Unused pairs #3622/#3623/#3659/#3660 are closed without merge.
#825/#831/#840/#864 remain open for their specific remaining gates. Keep final
state and evidence on main; do not revive historical drafts or reset old clocks.

## ▶ 2026-10-09: adversarial review of the post-#746 books repair wave

Five current failure cases reproduced and fixed: distinct collection requests erased by false coverage, Goodreads
false held proof, pairing source changes during acquisition, census extra-work prefix acceptance, and LL unqueue
using stale owners. Technical scope/provenance, regressions and bounded cross-system race limits are in
`.agents/context/2026-10-09-adversarial-books-review.md`. The fixes shipped in v0.110.5 after full required checks,
clean advisory review and verified deployment. The #825 operational recovery remains separately gated below.
The #866 advisory follow-up preserves fresh complete GB rosters for primary-only Goodreads feeds and defers unproved
held candidates for the current sync; independent punctuation variants are covered by the same explicit-work guard.
The #825 operational completion and its owed checks remain separate below.

## ▶ 2026-10-09: #866 adversarial fixes merged; #825 completion has fresh preflight

**Ransom preservation blocker (fresh 16:34Z native copy).** Ordinary grouping removal
changes native series/volume lookup keys and can replace existing IDs/cascade saved state.
Progress 19, session 11, activity 22 and ReadingHistory 9 remain protected. A prepared
same-ID seven-field catalog option, exact offline forward/inverse evidence and required
real native scanner proof are in `.agents/context/2026-10-09-ransom-scan-preservation.md`.
This option adds a writer outside strip-only authorization and is not approved for
production. Preserve the whole-folder hold, global strip gate 0 and normal services.

**Current.** App #866 merged as `68a3ccd9` at 15:23:46Z with every required check and a clean advisory;
release #868 merged `8374aeca` at 15:34:17Z; v0.110.5 was published and deployed through ops #3639.
All three app Pods, all eight released module hashes and all 24 relevant CronJob images were verified;
normal acquisition/schedules remain on and strip gate 0. The prepared bounded native reading-list
successor ops #3644 merged with 23 checks and clean review; its source-only status and actual finite
read-only adapter payload check are recorded in `.agents/context/2026-10-09-reading-list-capture-preparation.md`.
The independent review fixed five proved identity/state defects,
including Goodreads coauthor acquisition and sibling Kavita chapter identity. See
`.agents/context/2026-10-09-adversarial-books-review.md`.

**#825 gates.** Signed manual image and immutable packet pins verified; actual LIVE V2 refused before Job
creation, then V3 expired its original 180s without baseline artifact/ACK. Independent union cleanup proved
all owned Jobs/Pods absent at 15:33:33.916Z. Child-kind cleanup/typed-list regression and a cap-preserving
performance diagnosis are in progress. No
Stop/pause/copy/list/strip GO. Fresh post-deploy corpus/app/source proof must precede the reviewed minimum
Pathfinder stage: archive only two identical extras, retain the authoritative LL EPUB/PDF and genuine Visitors.
OC-047 failed at file level (ten gaps, all three Pathfinder EPUBs unmapped); #864 is open. Ransom's latest
actual reading is July 27, eligible since August 26 under the ruled 30-day clock; retain its configured hold
until the separate exact-folder strip/scan proves state preservation. No new 30-day wait.

**Next.** App deploy → native lifecycle/fresh fenced capture → narrow Pathfinder two-extra stage/inverse/scan
→ optional independently safe Ransom stage → fresh 104-scope library-only preview → one existing recipe,
then batches of at most four with acquisition disabled/item IDs preserved → normal acquisition verification
→ hourly gate. Old 42/62/136 preview is not write authority. Prepare exact profiles/inverses before any pause;
re-read active Jobs rather than reusing an idle checkpoint. Current evidence and executable-stage gates:
`.agents/context/2026-10-09-825-completion-preflight.md` and
`.agents/context/2026-10-09-831-pathfinder-preflight.md`. Conditional Pathfinder/Ransom profiles in
`.agents/plans/074-*-profile.json` retain runtime_authorization=false. Retained private recipe writers permit item
deletion and must not run; the merged ops #3644 successor still requires a fresh full approval after library
recovery. Earlier resume reports below are historical.

## 2026-10-08 / 10-09: #825 previous session's checkpoint (historical)

**Rulings.** Owner 2026-10-07: one Kavita series per book (#825); same-title books by different authors get a
"Title (Author)" series tag (#830, closed); keep one copy of same-title duplicates, extras moved to backup, never deleted
(#831). Coordinator 2026-10-08: Ransom's folder stays held until its Kavita reading progress is idle 30 days (#840, OC-046);
#835, #838, #839 and #842 are engineering backlog with conservative defaults (no EPUB metadata edits beyond the strip and
the #830 tag, unproved membership refused, acquisition never covers an identity gap).

**Done.** 290 verified metadata operations on 289 EPUB paths (series strip plus ten author-qualified collision tags);
originals backed up under `books/.epub-convert/`. App v0.110.1 to v0.110.4: pairing guards for Kavita series splits and
the #850 complete-credit matching fix (716 conservative pairs, 764 protected wants unchanged, no acquisition). Docs #846 to
#849 and #854 to #860. Owed checks 10-08 (#845): OC-040, OC-041, OC-042, OC-044 passed.

**What went wrong.** The first #825 Codex session paused the four book sync CronJobs, `lazylibrarian-epub-convert` and
Libretto acquisition, then died at 10-08 04:46Z on a Codex usage limit, leaving the household's syncs off for ten hours.
The coordinator restored them at 10:12Z (haynes-ops #3573). Rule since: pause writers only for the strip/scan window itself,
checkpoint the restore PR before each pause, restore before anything that could end the session. The resumed session ran
about twenty pause/restore windows, each restored, then hit the Codex limit again at about 10-09 02:00Z (resets 10-15).

**State at 10-09 02:15Z.** Nothing suspended: CronJobs, Flux kustomizations and HelmReleases all live; Libretto
acquisition on; `STRIP_SERIES_METADATA` is `0`, so the hourly strip is off and new books still arrive with series tags.

**Open (#825).** Duplicate-copy cleanup (#831; the prepared pause/inverse haynes-ops #3622/#3623 are parked as drafts,
re-verify before use). Reading lists: 32 new manual recipes and 9 repairs previewed, none written, acquisition disabled on
them. Signed manual-census image. Hourly strip: rebase draft haynes-ops #3571 to only flip the gate, after the above.
Final docs. The session's report is `.agents/context/2026-10-09-825-resume-report.md`; its work order is
`.agents/context/2026-10-08-825-resume-workorder.md` if present. Resume with Codex after 2026-10-15, or on Claude if the
owner says so.

**Owed:** OC-045 (after the 10-09 04:00Z Kavita scan and 04:32Z pairing run, earliest 04:45Z), OC-043 (10-09 14:00Z),
OC-046 (Ransom idle rule). Also open: haynes-ops#3538 (Codex sessions fail the cigar-journal MCP auth).

## ▶ 2026-10-07 (late) / 10-08: coordinator wave after the pod bounce

- **18:00Z owed checks (#822):** OC-017, OC-020 and OC-022 passed. OC-014 failed: format-pairing paced mint
  attempts, not requests, and hit Google Books' per-minute limit at 07:33Z. **#827 fixed it**, shipped in **v0.109.5**
  (haynes-ops #3536): per-process 60/min `GB_CALLS_PER_MINUTE` pacer, wait out one minute trip per run, `gbCalls` on
  `sync finished`, and a 10-minute Mint Backoff grace. OC-018 failed on Kavita, not the app (#825). Investigation:
  `.agents/context/2026-10-07-pairing-oc014-oc018.md`.
- **Rechecks, 10-08:** OC-042, the 07:3xZ pairing run: no pairing `gb_quota_trip`, `skippedQuota` 0, `gbCalls`
  present; `inBackoff` about 184 or 245, not 49 to 50; `minted` 0 is not a failure. OC-043's corrected expectation:
  dropped/revived is non-zero only after a books-sync with `kavitaHeldRead > 0` or a tombstone, and every revived want
  lands again in the same run. OC-044: Libretto `no_match` cache hits at the 08:27Z pass. The actionable criteria and
  due times live in `.agents/owed-checks.yaml`.
- **libretto#34 closed:** owner ruling 2026-10-07, TTL **24 h**. Libretto #35, image `sha-1fdcddd` (haynes-ops
  #3525); DESIGN-037 D-09 amended in #823. `LIBRETTO_RESOLVE_NO_MATCH_TTL_MS` controls the cache, 0 disables it.
  Never caches `quota_exhausted`, `upstream_error`, `wrong_language`, or a miss after a failed ISBN leg.
- **#812 closed by #824:** e2e serves `next build` + `next start` (ADR-103), from about 14 minutes to 7-9 minutes per job,
  237 tests, nothing skipped. `HNET_E2E_HARNESS=1` is honoured only when `BETTER_AUTH_URL`'s host is
  `localhost`/`127.0.0.1`; `HNET_E2E_SERVER=dev` opts into `next dev` locally. Goodreads cards now say "Checking…"
  while loading instead of flashing "Not linked" to a linked user.
- **ADR-104 (#828):** owner confirmed 2026-10-07 that only his private repos were billed, and they now use
  self-hosted runners. Public-repo GitHub-hosted runs are not billed, so advisory e2e runs on every code PR again;
  `run-e2e` forces it on a no-code PR. ADR-102 superseded in part.
- **#792 closed by #826**, owner ruling 2026-10-07 **admins only**: History card on Wanted detail and "Show changes"
  on book detail; `books.requestEvents` admin-only, 20 per page, internal row ids hidden, "Not set" for empty sides,
  collection wants hide their unused format. Released **v0.110.0** (#832, haynes-ops #3541), verified 23:05Z: 3/3 Ready web pods,
  22 sync CronJobs plus books-census and owed-checks on the tag; both ingresses answer. **PLAN-073 partial live pass:**
  deployed domain matches replica SQL, paging/empty/gone wants pass, API role predicates and re-request wording pass,
  anonymous API denied. Successful admin HTTP and authenticated admin/non-admin UI remain uncovered because
  Playwright has no session; the plan stays active. No feature defect found.
- **#825 resumed:** PLAN-074, report `/home/dev/work/hn-825b-report.md`. The 290 verified metadata
  operations cover 289 current paths; the fully observed Force scan committed October 8 19:47Z.
  All 48 reading rows, eight saved-lock tables and 27 curated tables/path mappings are preserved.
  The seven unmapped and 13 nonunique paths predate this work. #830 and #850 are closed, with
  v0.110.4 deployed. Four bounded copy refusals restored production; zero copies or lists moved.
  Actual October 9 01:05Z checks show all six schedules, services and Libretto acquisition live,
  four Flux scopes Ready and no owned Jobs, Pods or PostgreSQL sessions. Hourly stripping is off.
  Cleanup ordering is deployed through haynes-ops #3615. The manual bounded writer is merged in
  haynes-ops #3620 after current checks and a clean Claude review; its signed image and private
  consumer bindings are still being verified. No next pause is authorized. Prepared clock/node
  corrections and the complete stat/selected-byte collectors passed independent review.
  Curation permits 42 recipe scopes and holds 62, including 32 new manual recipes with acquisition
  disabled. Guarded copies and library-only lists remain in progress; Ransom stays held. OC-045
  awaits October 9 nightly scanning, and OC-046 records the separate 30-day idle release. Details:
  `.agents/context/2026-10-08-831-copy-refusals.md`.
- **haynes-ops#3538 filed:** Codex task sessions fail cigar-journal MCP with `AuthRequired`; Claude sessions work.

**Open:** #825 in progress (#831 consolidation and reading-list verification), owed checks in `.agents/owed-checks.yaml`, #733 parked,
#674 benched. PLAN-073 awaits its authenticated admin/non-admin UI check; read-only live fallback passed.

## ▶ 2026-10-07 (night) — Coordinator wave: Libretto guards, the Books Census, Request Events; v0.109.3 live

The coordinator session started 2026-10-06 21:23Z took the 10-06 evening block's queue. The block below is history for
everything it lists as open; this block says what is open now.

**Shipped (all merged, deployed and verified live):**
- **#742 closed.** The owner added `e2e-gate` to main's required checks (from his own login; the dev bot is deliberately
  not given Administration, which would let it lift branch protection). Required: `lint-and-typecheck`, `test`, `build`, `e2e-gate`.
- **Libretto `sha-ba4c095`** (haynes-ops #3460): libretto#26/#27, acquisition no longer queues or adds a non-English
  edition (`LIBRETTO_ACQUISITION_LANGUAGES=en`; unknown language allowed, as the app does) or a format LazyLibrarian already
  holds (status `Open`/`Have`, or an import date or file). libretto#25/#28, the Kavita series-detail cache refetches when
  page count, last folder scan or last chapter added changes, and at least every 12 h. DESIGN-037 amended (#790).
  The old handoff's "libretto#25 = language check" was a mislabel; the language bug had no issue until #26.
- **v0.109.0** (haynes-ops #3461): #744 + #781, the **Books Census** (DESIGN-028 amendment, T-289..T-291), a daily
  read-only `books-census` CronJob at 10:15Z in `downloads` with five finding kinds and warning alerts; holds in
  `.agents/books-census-holds.yaml`. #741, **Request Events** (ADR-101, T-292, migration 0096): every `book_requests` write
  records a `book_request_events` row in the same transaction through `packages/domain/src/book-request-events.ts`.
  #781's two books re-pointed to right files already on disk (OC-028, OC-029).
- **v0.109.1** (haynes-ops #3472): #798, the app's find-missing cron re-reads the language before it adds and queues a book
  (the hole behind #794's Italian Crescent City want). Libretto `sha-0f27823` (libretto#29, haynes-ops #3466): the series
  builder drops unnumbered duplicates and foreign-only editions.
- **#795 closed** (owner ruling 2026-10-06 "re-download all of them"): of the census's 23 wrong files, 14 re-pointed (one,
  Magnus Chase 3, also has a Census Hold because the census misreads its title), 5 held, 4 re-wanted (Freed, Warriors 3,
  Partners, Redwall; OC-033..OC-036). The seventh hold is Game of Thrones, a `foreign_held` finding. Game of Thrones audio is English (held; the `fr` is a
  bad Google Books record). Catwings audio cleared to Skipped. Census after: 0 unheld findings. #794 closed.

- **libretto#30 closed**, owner ruling 2026-10-07 **"Member, never fetched"** (libretto#31, `sha-e04dc83`, haynes-ops
  #3475; DESIGN-037 amended in #804): an unnumbered `hardcover_series` book stays a member if held, is never reported missing
  or acquired (listed under `unnumbered[]`), real reads included. The app withdrew all 19 such wants on its own syncs. The
  Outlandish Companion audiobook is still Wanted: that is format pairing (the ebook is held), outside the ruling.

- **#799 closed** (v0.109.2 + v0.109.3, haynes-ops #3496/#3498; DESIGN-028 amended; notes in
  `.agents/context/2026-10-07-census-cut-title-799.md`): the census's Held File Check now catches a file whose title is the
  record's title with words cut, unless each cut is a subtitle, packaging, an "and Other Stories" tail or a backed series
  name. Its five new findings were repaired (`fix_census_799.py`): two re-pointed, one audiobook re-wanted (OC-038), two
  omnibus records nobody asks for set to Skipped (the Catwings precedent), plus a Census Hold for "A Crash of Fate".
- **Audiobookshelf:** all 17 missing items removed one at a time (`DELETE /api/items/<id>` without `hard`; none had
  progress). Census after: 0 unheld findings; Audiobookshelf: 0 missing items.

- **CI minutes cut (ADR-102, #811, #813, #814).** The owner's 3,000 included Actions minutes ran out on 2026-10-07 (public
  repo minutes count against the pool on his account; haynesnetwork measured 11,751 min Oct 1-7). Now: a docs-only PR skips
  lint/typecheck/test/build/image (required checks report skipped, which passes); a push to main runs only release-please, plus
  `warm-pnpm-cache` when `pnpm-lock.yaml` changes and `owed-checks.yml` when `.agents/owed-checks.yaml` changes; the advisory e2e is opt-in with the `run-e2e` label; `build-image` only when an image input changes;
  release-please ignores `.agents/`/`docs/`-only commits. The release PR and `e2e-gate` pipeline PRs still run the full suite.
  The suite's own speed is #812 (needs a design decision). Private repos get self-hosted ARC runners in the cluster, owner
  ruling 2026-10-07, handed to a Codex session in haynes-ops (worktree `agent/arc-runners`); not this session's work.
  **Correction (owner, 2026-10-07; ADR-104):** the premise above was wrong. GitHub-hosted runs of this public repo are not
  billed, and the private repos that were billed now run on self-hosted runners, so there is no billing problem. The "11,751
  min" were computed job durations. ADR-102's coverage cut is reversed: the advisory e2e runs on every code PR again
  (`run-e2e` now only forces it on a PR with no code path). Its other changes stay, because they cut wait and runner time.

- **2026-10-07 morning owed checks (#818) caught two bugs, both fixed (#819 v0.109.4, haynes-ops #3515; libretto#33
  `sha-71de8f2`, haynes-ops #3514; tracker #820):**
  - Released collection wants never got an LL id. Not a #793 regression: Google Books' field search (`isbn:`, `intitle:`,
    `inauthor:`) misses books its plain search finds, so Libretto said `no_match`. Libretto now falls back to a strict plain
    "title author" search; the app no longer resolves members an active pairing want covers and logs `covered`/`unresolved`.
    libretto#34 (cache `no_match` to save quota) needs a TTL choice, not started.
  - **LazyLibrarian repair rule (normative from now on):** LL's library scan (`librarysync.py`) matches a file to a record by
    title, fuzzy partial title and ISBN, not only by the opf id, and writes a fresh opf on a match. So a repair must put an
    empty `.ll_ignore` in every folder that keeps a wrong book AND search the whole library for opfs naming the record;
    holding the opf alone is undone by the next 09:10Z scan (it undid 15 repairs on 10-07; see
    `.agents/context/2026-10-07-scan-undid-census-repairs.md`). All repairs were redone this way
    and survived a full scan; census 14:11Z: 0 unheld findings. Warriors 3 (OC-034), Partners (OC-035) and Darker (OC-039)
    re-wanted. OC-040
    checks the 10-08 09:10Z scan leaves the repairs alone; OC-041 checks Shift and Gray Dawn after Google Books' quota reset.

**Open (historical, superseded by the late block above):** #792 (a Request Event history view on the Wanted detail; a feature, not started). #733 parked, #674 benched
(unchanged). Owed checks: `.agents/owed-checks.yaml` is the only list (every pending row, with its due time); the
the morning rows are done (#818, #820); next due are the 10-07
18:00Z rows, then OC-041 at 10-08 14:00Z.

## ▶ 2026-10-06 (evening) — Coordinator handoff: the books-rollout repair wave is done; what is next

The haynesnetwork coordinator session (2026-10-04 to 10-06) is idle so the owner can merge the dev-env PRs, which restarts the pod.

**Shipped since the adversarial review.** The review is #731, with the report in `.agents/context/2026-10-06-books-rollout-adversarial-review.md`.
- App v0.107.8 to v0.108.2: #734, #735, #737, #739, #740, #752, #759, #761, #770 (EPUB conversion CronJob), #771, #777 and #782.
- LazyLibrarian overlays: #736, #738, #755 and the foreign-language release tags. The overlay test harness is haynes-ops #3402.
- Safeguard #743, the owed-check tracker (DESIGN-053), is live.

**#742 (e2e as a gate):** PR #779 is merged, so the `e2e-gate` job now runs on every PR. One **owner step** is left: add `e2e-gate` to main's required status checks (Settings → Branches → main). The dev bot gets a 403 on branch protection. Close #742 once that is done.

**Queued, owner-approved 2026-10-06 ("All four, after the bugs"), in this order:**
1. #744: a continuous F10 census.
2. #741: an audit trail for sync-derived request writes.

**Open bugs, in priority order:**
1. **libretto#25.** Libretto's acquisition path has no language check, so it can queue foreign books into LazyLibrarian and bypass the app's English-only guard. On 10-06 it queued the French "Troll Bridge", which has since been unqueued. It also ignores files LazyLibrarian already holds. Its 7-day Kavita cache means a Discworld recipe apply re-queues the already-held The Last Hero until 2026-10-13 14:33Z.
2. **#781.** Shift and Four: The Traitor are the right book with the wrong file.
3. **#733** stays parked. The owner asked for the flaky mcp test to be deleted; #733 is its timer-free replacement.

**Owner-held:**
- haynes-ops draft #3381: the dev-env CPU limit (8), the EMQX cleanup (#3418) and the CPU rule (#3403). Plus the older dev-env drafts.
- #674 is benched (Google Books key). A week of `gb_quota_day_closed` readings is the data the owner asked for. Libretto's key is a separate Google project.

**Owed checks:** all are in `.agents/owed-checks.yaml` (OC-001 to OC-027). Next due:
- after the 2026-10-07 04:54Z LazyLibrarian backlog run: OC-013, by hand, for foreign or wrong-volume grabs;
- the Google Books budget drop at 07:33Z;
- OC-024 (Gray Dawn and Shift searched);
- OC-027 (Debt of Honor re-grab);
- OC-026 (The Last Hero, 10-13);
- the purge, OC-009, on or after 10-12.

**Rules from this session:**
- No CPU burners or parallel or looped test runs in dev-env. This is now in the dev-env CLAUDE.md through #3381.
- Bugs are fixed, not brought to the owner.
- A policy that changes what gets downloaded (language, edition, bulk re-acquisition) is the owner's call (review R-07).

## ▶ 2026-10-06 — LazyLibrarian's .mobi/.azw3 books are converted to EPUB (#770 closed, owner ruling "Convert to EPUB")

- **What.** Kavita opens epub and pdf only; 125 `EBooks` folders (57 LazyLibrarian books) held only a `.mobi`/`.azw3`.
  haynes-ops #3445 + #3446: hourly CronJob `downloads/lazylibrarian-epub-convert` (calibre CLI pinned by digest, one book
  at a time, CPU limit 1) converts them to an EPUB beside the original, keeps the original, never touches a folder with an
  epub or pdf, never makes a second copy of a book a sibling folder holds, and holds (lists, never retries) a book whose
  conversion fails or whose EPUB names another book. Census + three warning Loki rules. Design: DESIGN-028 amendment
  "EPUB conversion", glossary T-288. Record: `.agents/context/2026-10-06-epub-conversion.md`.
- **Backlog done 16:50-17:06Z** (declared activity): 113 EPUBs kept, 8 second copies removed again (the first pass flipped
  Dirk Gently to missing in Libretto; #3446 is the guard), 4 held: Sand (the file is LazyLibrarian's anthology in a folder
  named Sand), Potomu chto nas mnogo, Tree and Leaf (other books' files), Debt of Honor (broken KF8; pairing want
  `28ec5fba` still reads its ebook `landed` without a readable file: needs a new release, outside the ruling). 0 DRM.
  Kavita indexes all 113; Libretto: 18 members missing to held (13 from this, 5 from Libretto sha-2e77f28 live at the same
  time), none the other way. The 17:27Z collections sync removed the six OC-021 wants (OC-021 passed). LazyLibrarian's
  library scans left 43 of the 57 `BookFile`s on the EPUB, the rest on the original, none dangling.
- **#782 fixed 17:40Z** (the 4 held books, ruled bugs; `held_782_fix.py`, LL DB backup `pre-782-20261006`): Debt of Honor's
  broken mobi held `corrupt` and its eBook re-wanted (pairing want `28ec5fba` reverted to `wanted` at the 18:32Z sync); the "Sand" file is
  The Best American SF&F 2024 and the "Potomu chto nas mnogo" file the English For We Are Many, each re-homed under the LL
  record it is the only copy of (For We Are Many linked and Open; its Russian-titled record no longer exists) and converted;
  the "Tree and Leaf" file is Beowulf, held `off_catalog`. Converter census `held 0`. **Owed:** OC-023 (the first automatic
  conversion of a new import), OC-027 (Debt of Honor re-grabbed).

## ▶ 2026-10-06 — v0.108.2 + Libretto sha-2e77f28 live: wants on another author's book are resolved again; member title aliases (#771, #777 closed)

- **#771 root cause.** Gray Dawn and Shift were not starved by the cap or the gather order: the cron gathered 0 to 7
  wants a run and reached them every week. Their `ll_book_id` was another author's book (Stewart Edward White's *The
  Gray Dawn*, Stephen King's *Night Shift*), because a `hardcover_series` member carried no author and Libretto's
  resolve ran on the title alone. LazyLibrarian downloaded both, so the push guard skipped each want as held and stamped
  it, and the seven-day cooldown repeated that. The Volume Check passed them (the titles share their words). A replay
  with Hardcover authors found 13 such wants, all in find-missing collections, ten with LazyLibrarian searching the
  other author's book. None among the 1,148 goodreads and pairing wants with an author.
- **Fix: the Author Check** (DESIGN-028 amendment, glossary T-286; #780, release #776 = v0.108.2, haynes-ops #3448, live
  17:07Z, migration 0095 additive). A collection want whose LazyLibrarian book is credited to another author gives it
  up (`releaseWrongAuthorCollectionWant`: id cleared and remembered in `wrong_author_ll_book_id`, due again, queued
  format released) and the next wants pass resolves it again with its author; a resolve naming the same book vouches
  for it. A sweep over every open want of the find-missing collections whatever its cooldown; also the push guard, the
  on-demand Force Search and the Downloaded rule. Recipe re-PUTs now carry `targets`, `category`, `titleFallback` and
  `titleAliases` (the find-missing toggle had been rejected for two-target recipes).
- **Libretto** (thaynes43/libretto#23, #24; haynes-ops #3447, live 17:05Z as `sha-2e77f28`): `hardcover_series`
  members carry their Hardcover Author credits (`credits`, reported as the missing member's `authors`; acquisition's
  LazyLibrarian title match sets another author's row aside, then needs exactly one; cache key v5); member title
  aliases (`variables.titleAliases`, DESIGN-037 D-04 amendment, glossary T-287), tried only for an own title the
  library carries nowhere. Credits never guard the library match.
- **#777, the coordinator's ruling.** Seven aliases written through Libretto's recipe API after checking each file by
  hand (DESIGN-037 table: ISBNs against the member's Hardcover identifiers, OPF/pdf metadata, text or running time):
  divergent (The World of Divergent, Free Four: Tobias Tells the Story), the-murderbot-diaries (Rapport), all-souls
  (The World of All Souls), bridgerton (On the Way to the Wedding with 2nd Epilogue), discworld (The Last Hero: A
  Discworld Fable), trials-of-apollo-audiobooks (From Percy Jackson: Camp Half-Blood Confidential: ...). One metadata
  fix: Kavita series 954's pdf called The Last Hero a "(Graphic Novel)"; its chapter title and sort name are corrected
  and locked (a forced rescan kept them). Kavita's API cannot rename a series. No metadata.json in the folder.
  The six recipes were applied once (17:09Z) so their Kavita/ABS collections hold the newly matched items: removed 0
  except Discworld ABS, which swapped Guards! Guards! to its other copy.
- **Verified.**
  - Replay (old matcher against new, all 75 recipes, every target): on the morning dump, no change without aliases
    and exactly the seven with them; on a fresh live dump after deploy, exactly six (The Last Hero waits on the cache).
  - 17:27Z collections sync: `releasedWrongAuthor` 13 (all 13 named, no error lines), 13 `released:wrong_author`
    releases; the six aliased members' wants deleted (the run removed 27: the rest are books the library gained, e.g.
    the mobi/azw3 conversions of haynes-ops #3445).
  - Domain, api, libretto-ACL and db suites ran once locally on the affected files; CI green on every PR.
- **Not yet.** Gray Dawn and Shift are released but not yet searched: Google Books' daily quota was spent (429 at
  16:20Z), so the wants pass resolves them again after 07:00Z. The Last Hero reads held only once Libretto's cached
  Kavita detail expires (2026-10-13 14:33Z, thaynes43/libretto#25).
- **Follow-ups filed.** #781 (a right book with another book's file: Four: The Traitor, and Shift if it resolves to
  LazyLibrarian's own row), thaynes43/libretto#25 (a Kavita metadata edit is not seen until the cache expires).
- **Owed.** OC-024 (Gray Dawn and Shift searched), OC-025 (the other authors' books unqueued), OC-026 (the seven held,
  The Last Hero after the cache refresh), in `.agents/owed-checks.yaml`.

## ▶ 2026-10-06 — v0.108.1 + Libretto sha-080237f live: held books stop reading missing on collection drills (#759 closed)

- **Why.** #759: 57 (59 by 09:45Z) collection wants read `requested` while LazyLibrarian held their book. Ruled a bug
  (root cause first). Audit, read-only: `.agents/context/2026-10-06-held-collection-wants.md`. Rules: DESIGN-038 D-13
  amendments (per-target lists; Downloaded), DESIGN-037 D-04 amendment (matcher), DESIGN-028 amendment (Downloaded,
  supersedes the "Collection has none" notes); glossary T-213 and T-281 amended.
- **Causes across the 59.** 15: the app gave each Audiobookshelf collection the Kavita missing list (the flat `missing`
  of a multi-target answer). 25: Libretto's matcher missed books the library holds (a book Kavita files inside a
  series, the same book held twice, a decorated title). 5: LazyLibrarian holds a `.mobi` / `.azw3` Kavita cannot open.
  7: LazyLibrarian's book is another work or edition. 7: the library holds it under a title that differs in words. No
  library scan or path gap.
- **Libretto** (thaynes43/libretto#21 and #22; haynes-ops #3440 live ~14:33Z as `sha-d3e4b15`, #3444 live 15:43Z as
  `sha-080237f`): Kavita items carry their books (chapter titles, "<series>: <title>"), writers and folders (cache key
  `kavita:series-detail:v2`); book titles are a second tier; copies verified by authors, writers or a shared folder; a
  decorated-title pass with volume guards (bare volume subtitles, list ranks are not volumes, fractional and
  zero-padded prefixes); `hardcover_series` works carry `series` (cache `v4`). Replayed read-only over all 75 recipes
  each time: 52 + 5 members flip missing to held, all hand-checked, none the other way, no collection loses a member.
- **v0.108.1** (#769, #773, release #772, haynes-ops #3442, live 15:15Z, no migration): `missingForCollection` picks
  each collection's own `targets[]` entry (one read per recipe per run; the on-demand Force Search refreshes every
  twin); `reconcileCollectionWantsDownloaded` lands a collection want's own format while LazyLibrarian holds it, its
  book passes both Volume Checks and the library shows nothing like LazyLibrarian's title; the drill keeps the tile as
  **Downloaded** ("Downloaded, not in the library yet"); the wanted-detail page lists only the collection's own format
  (its other format had read "Have it").
- **Verified.**
  - 15:27Z collections sync (v0.108.1, Libretto `sha-d3e4b15`): collectionsProcessed 88, skipped 0, minted 16, removed
    63; downloaded 6 (Four: The Transfer, Four: The Son, Four: The Traitor, We Can Be Mended, Eragon, Shatter Me),
    reverted 0. 15:44Z run (manual, Libretto `sha-080237f`): removed 5 (the fractional and zero-padded Expanse
    audiobooks), downloaded 0, reverted 0, no error lines.
  - The read-only join re-run at ~15:46Z: of the 59, **40 resolved** (deleted: the library holds the member), **6 read
    Downloaded**, **13 still read `requested` while LazyLibrarian holds the format**, none waiting on a library scan:
    6 point at another work's book (Gray Dawn, Shift, Compulsory, three Bridgerton 2nd Epilogues: not held, `requested`
    is true) and 7 are in the library under a title that differs in words (#777). No held-but-requested collection want
    outside the 59.
  - Not checked: the Downloaded badge in a browser (the drill needs an Authentik login this session has no account
    for); covered by `books-wanted.test.ts` and the domain tests.
- **Follow-ups filed.** #770 (LazyLibrarian takes formats Kavita cannot open: 57 books, 48 pairing wants read their
  ebook landed on one; owner decision), #771 (three wrong-book collection wants the Volume Check cannot see), #777 (the
  seven differently-titled held books; a recipe-level alias or a metadata fix needs a decision).
- **Owed.** OC-021 (the six stay Downloaded, no revert), OC-022 (a day of hourly syncs with no skipped collection), in
  `.agents/owed-checks.yaml`.

## ▶ 2026-10-06 — v0.108.0 live: owed checks are dated, owned rows with a read-only runner and an overdue alert (#743 closed)

- **Why.** #743 (adversarial review #731, W-08 / R-04): owed post-deploy checks were lettered HANDOFF prose with no due
  time, no owner and nothing that fired when one was missed. Design: DESIGN-053.
- **What.** `.agents/owed-checks.yaml` (one row per check: `OC-NNN`, UTC `due`, `owner`, `status`, the exact check,
  optional read-only `auto` checks, `evidence`). Runner: CronJob `downloads/owed-checks` (hourly :50, app image,
  `tsx /sync/src/scripts/owed-checks.ts`; Postgres via `postgres16-ro` in a read-only session, LazyLibrarian SQLite
  `mode=ro`, books NFS read-only, Loki/Prometheus GETs). Alerts (warning, route to `null`): `OwedCheckOverdue`,
  `OwedCheckFailing`, `OwedChecksRunnerSilent`. The visible signal: the GitHub Action `owed-checks.yml` keeps one
  `owed-checks` issue listing overdue rows. KICKOFF and OPS-004 carry the hook: **a deploy record adds rows, a result
  is recorded in the row; at session start read the `owed-checks` issue and the rows due within a day.**
- **Shipped.** v0.108.0 (#768, release #767, haynes-ops #3441, live ~14:47Z, no migration; the runner's CronJob tag is
  bumped with `&mainImage` from now on, OPS-004 section 2).
- **Migrated** (letter → row): (b) OC-001, (d) OC-002, (e) OC-003, (h) recheck OC-004, (i) OC-005, (j) OC-006,
  (k) OC-007 passed, (l) OC-008 passed, (m) OC-009, (n) OC-010 passed, (o) OC-011 passed, (p) OC-012 failed (#755,
  follow-up OC-013), (q) OC-013, (r) OC-014, (s) OC-015, (t) OC-016, (u) OC-017, (v) OC-018, v0.107.5 "6 minted"
  OC-019, (l) recheck OC-020. 20 rows: 15 pending, 4 passed, 1 failed.
- **Verified.**
  - Every SQL check run read-only against production first; every Loki query shape run through Grafana.
  - First passes of the deployed runner (14:47Z manual, 14:50Z scheduled): 7 rows evaluated, all `wait` (none `fail`
    or `error`), 6 `not_yet`, 2 manual, 0 overdue. The re-add drain (OC-006) reads pairing 482, collection 6.
  - Alert path, with a dummy row OC-999 (overdue, one deliberately failing check) on a throwaway branch: a one-off Job
    pointed at that branch fired `OwedCheckOverdue{id="OC-999"}` and `OwedCheckFailing{id="OC-999"}` in Alertmanager
    (receiver `null`, 14:50Z); the Action opened #774 for it and closed #774 once the row was removed. Branch, Jobs and
    worktrees deleted; main never carried the row.
  - Expect stale warnings to clear by themselves: two pre-deploy test Jobs had no database secret and logged `error`
    for every app-db check (~14:13Z), so `OwedCheckFailing` lists those checks until about 15:30Z; OC-999's two
    alerts clear about 16:05Z.
- **Next due** (all 2026-10-07): OC-013 (q) by hand after the 04:54Z backlog run (script in its row); OC-014 (r) runs
  itself from 07:45Z; OC-017 (u) and OC-020 (l recheck) after the 09:10Z scan; OC-018 (v) from 13:45Z; all due 18:00Z.

## ▶ 2026-10-06 — v0.107.10 + v0.107.11 live: the Volume Check covers the title, unmintable wants back off, a held `Skipped` format lands, pairs stop flapping (#739, #740, #752, #761 closed)

- **Why.** Review findings L-05 (#739) and L-06 (#740) of the adversarial review (#731), #752 (found while fixing #734/#735),
  and #761 (found while verifying #740). Rules: DESIGN-028 amendment 2026-10-06 (later), DESIGN-036 amendment 2026-10-06
  (later), DESIGN-038 note, DESIGN-039 D-23 amendment, DESIGN-024 D-03 amendment; glossary T-280/T-281/T-184 amended, T-285
  Mint Backoff added.
- **v0.107.10** (#760, #762, release #756, haynes-ops #3435, live ~12:23Z, migration 0094 adds `mint_backoff_count`,
  `mint_backoff_until`, `mint_backoff_key`).
  - #739: `llBookMismatch` is a coverage rule (60 percent of the want's distinctive work words, half of the non-series ones;
    positions agree; a dropped subtitle passes unless it names a separate work; a series designation keeps the old rule).
    Measured first on all 1,282 live requests with a LazyLibrarian book: 7 changed verdict, all hand-checked (table in the
    DESIGN-028 amendment). Known gap kept in a test: "<series>: <title>" against a book titled only by the series name.
  - #740: the Mint Backoff (1, 3, 7, 30 days per Google Books miss, per identity; reuse still mints; errors are not misses).
    The English-edition pass may spend the pairing slice once its own is gone (`withSpareBudget`); both jobs re-read the
    shared slice before each lookup (`gbBudgetCanStart`).
  - #752: the reconciles read LazyLibrarian through `llReconcileStatus` (lands what `unheldFormatStatus` keeps). All 27 files
    checked on disk first: all exist and are the right English book, except the Dawn Treader audio pointer (a Japanese
    edition part in the same folder as the English audiobook; the want is held, the mixed folder is reported on #752) and
    Ghosts of the Shadow Market 8 (the anthology; #739 re-identified it). The 9 collection rows stay `requested` by design:
    issue #759 (57 collection wants on books LazyLibrarian holds while Libretto lists the member missing) needs a decision.
  - #761: `loadExistingKavitaEnrichment` carries the stored author forward, so flat-layout Kavita series stop losing their
    author on alternate books-sync runs.
- **v0.107.11** (#765, release #764, haynes-ops #3437, live ~12:59Z): the mint tries candidates with the fewest misses first,
  so new and changed wants go before retries. The 12:32Z run showed why: 265 candidates needed a lookup, 167 pairing wants
  with no id and about 100 library items never minted, and oldest-first kept the new ones behind every old want.
- **Verified.**
  - Pods 3/3 Ready on v0.107.11, 0 restarts; Loki shows no `error`/`fatal` line from the `haynesnetwork` app since the deploy
    (75 min); goodreads-sync 12:41Z and both format-pairing runs logged none.
  - format-pairing 12:32Z (v0.107.10): `attempted 50, unmintable 50, inBackoff 0, skippedBudget 215` (the day's slice was
    already spent by the morning's v0.107.9 runs); `reidentified 3` (the three #739 pairing flips: Ghosts of the Shadow
    Market 8, Tolkien's World, The Demigod Diaries), `rejectedResolves 1` (Demigod Diaries resolved to The Son of Neptune,
    refused), `llReleasesUnqueued 1` (the postcard book's audio). 50 wants now hold `mint_backoff_count` 1 until 2026-10-07
    12:32Z.
  - format-pairing 13:32Z (v0.107.11): `paired 716, added 2, dropped 0, revived 0` (the flap is gone: 0 authorless Kavita
    book series after the 13:22Z books-sync, 35 before), `inBackoff 50`, `attempted 0` (slice spent), `reidentified 2` (both
    "Fifty Shades Darker" wants, pinned to E.L. James' "Darker", the 2017 Christian-POV book: right).
  - #739 live total: 5 pairing wants re-identified; the 4 collection flips (Steel Scars on Google Books' "Small Scars", and
    the three Bridgerton "2nd Epilogue" members) take the new verdict at their next force-search.
  - #752 read-only join after the reconcile: 17 of the 18 pairing formats read `landed` (Ghosts 8 re-identified, now
    `requested` with no id); the 9 collection formats unchanged (#759).
- **Owed checks (dated):**
  - **(r) 2026-10-07, after the 07:33Z format-pairing run** (the first with a fresh slice): `attempted` up to 100 with fresh
    items first (minted above 0), `inBackoff` at least 50, no `skippedQuota`. After 12:32Z the 50 wants of 2026-10-06 are due;
    each miss moves to `mint_backoff_count` 2 (3 days).
  - **(s) 2026-10-08:** `gb_quota_day_closed` for 2026-10-07 shows `pairing_calls` well under 700, format-pairing
    `skippedBudget` 0 late in the day, and `llRerequestDeferred` falling from about 460 (LazyLibrarian's adds getting quota).
    If the slice is still spent, read which candidates spend it (`pairing_resolve_rejected`, `unmintable`) before changing
    the schedule.
  - **(t) by 2026-10-09:** Steel Scars (`1cea3e86`) parked `wrong_volume` by the collection force-search once its cooldown
    ends (`ll_push_skipped_wrong_volume`); the three epilogue wants change only if their collections are force-searched.
  - **(u) after the 2026-10-07 09:10Z library scan:** the 17 #752 pairing formats still read `landed` and their LazyLibrarian
    rows still carry the import date; any reverted one names a file LazyLibrarian lost.
  - **(v) 2026-10-07:** a day of format-pairing runs with `added`/`dropped`/`revived` 0 or explained by library changes (no
    alternation), and 0 authorless Kavita book series.
- **Open.** #759 (collection wants on books LazyLibrarian holds) needs the owner's call on the collection want lifecycle.

## ▶ 2026-10-06 — LazyLibrarian blocks match any spelling, and a foreign-tagged release loses the match for an English book (#755 closed, haynes-ops #3432, #3433)

- **Cause (#755).** `blacklist_failed` matches a `Failed` row only by exact `NZBtitle` or exact URL. The post-processor renames
  the row to SABnzbd's job name (dots to spaces, `.par2.` dropped), and the F10 block rows copied that name. Prowlarr encrypts
  its download link anew per search, so the URL never matches, and no GUID is stored. No release-name language tag was read
  (only `REJECT_WORDS`' German words).
- **Fix, live 11:2xZ** (`resultlist.py` overlay; `verify-deployed.sh`: 7 sha ok, imports ok, 0 tracebacks):
  - A `Failed` row of the same provider and format blocks its release under any spelling (case, and runs of dots,
    underscores and spaces, ignored), for its stored title and for the title in its link's `file` parameter.
  - A release with an explicit language tag (`DANiSH.RETAiL`, `WEB-SE-`, `2MP3CD-DE-`, `[GER / EPUB]`, `[French]`, `EB-NL`)
    loses 50 points when the book's `BookLang` is English, unless the word is in the book's own title or author.
- **Replays.** Language: 3,989 Processed/Snatched/Seeding rows, 24 moved, all tagged Swedish, Danish, German or French
  (content foreign wherever the file could be read), none English. Blocks over the `wanted` history: about 940 more re-grabs
  of an already failed release are blocked (each had failed again), plus 18 that had first failed for a passing reason (not
  sent, stalled, SABnzbd duplicate) and later succeeded. That is upstream's own `BLACKLIST_FAILED` rule.
- **Block audit.** All 18 hand-written block rows (July F10 98, 112, 120, 125, 131, 132; 9460, 9539, 9548, 9549, 9552 to
  9558) now match the release they were written for (its link's `file` title, the indexer's spelling). Before, 7 never
  matched: 120, 9549, 9553 to 9557.
- **Correction to owed check (p):** `WEB-SE` in the CRAViNGS audiobook names is the MP3-scene language code (Swedish), not a
  store region; every such grab in the history is Swedish. Rowid 9589 (Queen Charlotte audio, 05:20Z) re-imported the
  Swedish mp3 the F10 sweep held (same md5; the sweep wrote no block for it, that copy had no `wanted` row). 9588 (Murtagh,
  `WEB-SE`, failed unpack) was a Swedish grab too.
- **Leaks held** (`.agents/context/ll-library-audit/f10_755_fix.py`; LL backup `/config/lazylibrarian.db.pre-f10-755-20261006`):
  under `quarantine/crossvolume-2026-10-05/f10-755/` (manifest + sort, `foreign_f10`, so check (m) purges them): the Queen
  Charlotte audio folder (5 files) and the Artemis Fowl and the Atlantis Complex eBook folder (3 files; Swedish epub
  "Atlantissyndromet", OPF `sv`, linked since 07-21). LL `CQh5EAAAQBAJ` audio and `mNzNCHhqFwcC` eBook blanked and re-wanted
  (`queueBook`); their grabs are blocked by `Failed` rows 9594 (from 9589) and 9595 (from 1989). Audiobookshelf item `f7737af7`
  (Queen Charlotte, no progress) deleted, DB only (Job `hnet-755-abs-remove-qc`); books-sync Job `hnet-755-books-sync-1`
  tombstoned 1. Kavita had no series for the epub.
- **Direct LL DB writes, recorded per #741:** the two blanks and the two `Failed` rows above.
- **~12:00Z, the Divergent grab resolved.** Rowid 9587 (`Veronica.Roth.The.Divergent`, indexer 16) was grabbed for Divergent
  audio (`K0UczgEACAAJ`, book 1) and is the English trilogy: `1.Divergent`, `2.Insurgent`, `3.Allegiant` subfolders
  (HarperAudio, Emma Galvin). That is the cross-volume class: the name gives no sign of three books.
  - **Why it sat `Snatched`.** The post-processor's first pass looks for audio only at the download folder's top level.
    The trilogy keeps each book in a subfolder, so it found "No valid file or archives found" (logged at debug only) and
    left the row. The queue janitor retried the import at 07:25Z, 08:25Z and 10:25Z, then at 11:25Z its `bad_release` cell
    deleted the SABnzbd history job. At 11:28Z LazyLibrarian's 6-hour `TASK_AGE` check found the job gone (progress 0) and
    failed the row, so 9587 now blocks the release. Not an LL defect: refusing a three-book folder as book 1 is right
    (recursing would import a trilogy part as book 1), so the post-processor is unchanged.
  - **Imported book 1 only** (`f10_755_divergent.py`; backup `/config/lazylibrarian.db.pre-divergent-755-20261006`). The
    household held no Divergent audio (the Swedish copy is in F10's hold), and `1.Divergent` is a clean book 1 (tracks
    01/39 to 39/39, about 11.2 h). It went through LL's own alternate import (a folder named `LL.(K0UczgEACAAJ)`,
    `cmd=importAlternate`): `AudioBooks/Veronica Roth/Divergent`, 39 mp3, audio `Open`. Audiobookshelf added it; books-sync
    upserted it. The rest is held under `f10-755/usenet/`: the import's source copy and `3.Allegiant` as `duplicate`,
    `2.Insurgent` and covers as `off_catalog`. The purge dry run reads 6,735 files, OK. These 148 manifest rows carry an
    absolute `src` (the download sat outside the books root every other row is relative to).
  - **The Divergent eBook was mislinked** to the "Four Divergent Stories - Omnibus" epub. It is re-pointed to
    `EBooks/Veronica Roth/Divergent/Veronica Roth - Divergent.pdf` (title Divergent, 381 pages; backup
    `/config/lazylibrarian.db.pre-divergent-ebook-755-20261006`). The Four epub stays; no LL record links it.
- **~12:00Z, one more German edition held: The Serpent and the Wings of Night audio** (`drNVzwEACAAJ`, English record;
  `f10_755_serpent.py`, backup `/config/lazylibrarian.db.pre-serpent-755-20261006`). Rowid 9550 (2026-10-05 22:36Z) imported
  245 tracks "Kapitel N" (album "(Ungekürzt)", Hörbuch Hamburg / TIDE exklusiv, narrator Vanida Karun); the F10 sweep missed
  it. Whole folder (249 files) held as `foreign_f10`, audio blanked and re-wanted, release blocked by `Failed` row 9596 (9550
  under its link's title; 9550 stores "(01"). Audiobookshelf item `66eeb568` (no progress) deleted (Job
  `hnet-755-abs-remove-serpent`), books-sync Job `hnet-755-books-sync-2` tombstoned 1. A scan of every LL-linked mp3's ID3
  tags for foreign-edition markers found no other.
  - **The overlay gap it showed is fixed** (haynes-ops #3433, live ~12:10Z, `verify-deployed.sh` OK): the MP3-scene rule
    allows a format between source and language (`-AUDiOBOOK-WEB-MP3-DE-`, as in rowid 9542), and a German edition word
    (`Ungekürzt`, `Ungekuerzt`, `Hörbuch`, `Hörspiel`) counts as a German tag after a one-step mojibake repair
    (`UngekÃ¼rzt` slipped past `REJECT_AUDIO`, which also lacks `ungekuerzt`). Replay over 3,988 rows: 121 more tagged, all
    German releases of 11 books, none English.
- **Direct LL DB writes, recorded per #741:** the two blanks and the two `Failed` rows above; the Divergent eBook re-point;
  the Serpent audio blank and `Failed` row 9596. The Divergent audio import is LL's own API.
- **Hand re-wants:** `llOrphanWanted` may read up to 9 (the six below plus Queen Charlotte audio, the Atlantis Complex eBook
  and the Serpent audio). Divergent audio is no longer wanted.
- **Owed check (q), after the 2026-10-07 ~04:54Z backlog run** (LL DB `mode=ro`): for every `wanted` row with rowid > 9596 on a
  book whose `BookLang` is `en`, `lazylibrarian.resultlist.names_language(NZBtitle, BookName, BookSub, AuthorName)` is None;
  no such row's `(NZBprov, AuxInfo, release_key(NZBtitle))` equals that of an earlier `Failed` row; and the Israel Potter,
  Queen Charlotte audio, Atlantis Complex eBook and Serpent audio grabs, if any, are English.

## ▶ 2026-10-06 — v0.107.9 live: a failed grab stops reading `grabbed`, and LazyLibrarian unqueues what the app gives up (#734, #735 closed)

- **Why.** The adversarial review (#731) found 53 of 59 `grabbed` formats sitting on LazyLibrarian books back at `Wanted`
  after a failed grab, some since July (#734), and 22 books LazyLibrarian kept searching that no request named, because a
  re-identified, parked or re-pointed want never told LazyLibrarian (#735). Rule: DESIGN-028 amendment 2026-10-06 (with
  DESIGN-036 and DESIGN-038 D-13 amendments), glossary T-281 amended, T-283 LazyLibrarian Release, T-284 Orphan LazyLibrarian
  Want, OPS-013 12.4a.
- **v0.107.9** (#751, release #750, haynes-ops #3431, ~09:58Z, migration 0093 adds `ll_format_releases`).
  - #734: `revertLandedFormats` (the #715 writer) also takes an ebook or audiobook out of `grabbed`. LazyLibrarian
    `Wanted` reads `wanted`, `Skipped` reads `missing`. The goodreads reconcile and the pairing open-want reconcile both
    use it. Log `request_grab_reverted`. Report field `requestsGrabReverted`, and the census `grabbedNotSnatched` on
    format-pairing.
  - #735: `unqueueBook` joins the confined LazyLibrarian write surface.
    - Every writer that gives a want up records a LazyLibrarian Release in its own transaction: pairing re-identify,
      re-point and parks; collection park and drop; English-edition switch and park; shelf removal; unlink.
    - goodreads-sync (once per run) and format-pairing drain it. The format is unqueued only when a fresh read shows it
      `Wanted`, unheld, and no live request still asks for that book and format, and the book is read again right
      before the write.
    - The census `llOrphanWanted` runs on format-pairing, and the log `ll_orphan_wanted` names the rows.
- **One-off** `ll-orphan-unqueue.ts` (frontend Jobs `hnet-ll-orphan-735-dry` / `-apply`, from the format-pairing
  CronJob, `--keep=aeFZfuGryeYC:ebook,vqMStwEACAAJ:ebook`): 24 orphans, **18 unqueued**, 6 kept, 0 failed.
- **Verified.**
  - Pods 3/3 Ready on v0.107.9, and Loki shows no error lines (`frontend`, 90 min).
  - The 10:32Z format-pairing run: `requestsGrabReverted` 51, `llOrphanWanted` 6.
  - The 10:41Z goodreads-sync run reverted the last one (`cb77ec5a`).
  - Read-only join after both runs:
    - live request formats reading `grabbed` on a LazyLibrarian `Wanted` book: **0** (was 52);
    - LazyLibrarian `Wanted` formats no live request owns: **6**, all deliberate hand re-wants.
- **The six kept hand re-wants (expect `llOrphanWanted` 6, falling as LazyLibrarian grabs them):**
  - from the 2026-10-05 F10 sweep: Solitaire ebook `-2R-EAAAQBAJ`, Israel Potter ebook `mPGNzQEACAAJ`, Murtagh audio
    `FOqzEAAAQBAJ`, The Other Emily audio `GGcbzgEACAAJ`;
  - from the July F10 English audit (`.agents/context/2026-07-13-f10-english-audit.md` R3.5), which the review had read
    as abandoned ids: The Man from St. Petersburg ebook `aeFZfuGryeYC` and White-Jacket ebook `vqMStwEACAAJ`. The library
    has neither.
  - If one of them should go, `unqueueBook` that one by hand. Do not rerun the one-off with `--no-default-keep` for
    it: that drops the whole default keep list, so an `--apply` would unqueue every hand re-wanted book not passed
    again in `--keep`. Any count above the hand re-wants is a gap in the release: read `ll_orphan_wanted`.
- **Open.** #752: 27 live formats point at a LazyLibrarian format that reads `Skipped` but has a file, so they read
  `missing`/`requested` instead of `landed`. Check a sample on disk before landing from the file signal. Murtagh's
  pairing want `328548eb` still has no id and reads audio `grabbed`; the mint resets it to `requested` once it resolves
  an id (`upsertPairingWant`).

## ▶ 2026-10-06 — LazyLibrarian overlays: a test harness in CI, #738 and #736 closed (haynes-ops #3428, #3429, #3430)

- **Harness (haynes-ops #3402, closed).** `kubernetes/main/apps/downloads/lazylibrarian/app/patches/tests/` in haynes-ops runs
  inside the pinned LL image: each overlay's upstream sha256 plus a clean `diffs/<name>.diff`, then a behaviour test per overlay
  (upstream's own unit-test scaffolding, network blocked, sequential) and 296 anonymised replay rows for the volume penalty.
  `--drop all` runs the tests on the image's unpatched files (every fix's test fails). CI job `LazyLibrarian Overlays - Success`
  (advisory; Renovate no longer auto-merges an LL image bump). No docker: `oneshot.sh` (a throwaway Job), `oneshot.sh replay
  OUT.tsv` (read-only DB snapshot), `verify-deployed.sh` after a deploy. A bump or overlay edit follows the README there.
- **#738 (closed), live 09:24Z.** The volume penalty now also fires on a release with only a volume number (N >= 2; not a part
  file, not the volume the subtitle names, not a bare `<title> - N` with no author) and on one that repeats the wanted title after
  another volume's title. Replay over 3,989 rows: 10 more under 80, all later volumes grabbed for book 1 (Mistborn 3-6 and
  Secret History, Once Upon a Broken Heart 3, Second Shift), none genuine. Known gap: `Series - 03` with no author passes.
- **#736 (closed), live 09:26Z.** Cause: upstream `gb.py` `add_bookid_to_db` (the API's addBook and the scan's GoogleBooks
  rescan) never wrote `bookauthors`; fixed for new adds by haynes-ops #3351, not an app bug. The 211 legacy books got their
  primary row (Role 1) in one transaction after a backup (`/config/lazylibrarian.db.pre-736-backfill-20261006`, ids in
  `/config/bookauthors-backfill-736-20261006.tsv`). Upstream `check_db` on a copy, every author forced to recount: 1,234 of
  1,234 books survive. Two restarts: 1,234 books, all 211 present. Census: `dbupgrade.py` logs `LL_UNLINKED_BOOKS <n>` at each
  start, Loki rule `LazyLibrarianBooksWithoutAuthorLink` (warning); today "every book has a bookauthors row".
- **Direct LL DB write, recorded per #741:** the backfill above (one `INSERT` of 211 `bookauthors` rows, no other table).

## ▶ 2026-10-06 — Owed checks run after the 04:54Z backlog run and the 09:10Z scan (#743): four passed, one failed, two still waiting

Read-only run at 08:50Z to 09:30Z (LazyLibrarian DB opened `mode=ro` in the pod; app DB through a read-only session; Loki).
LazyLibrarian times are EDT, so its 01:04 to 01:25 rows are the 05:04Z to 05:25Z run. Nothing was changed.

- **(k) passed.** Book 1 (`dGy0EAAAQBAJ`) eBook: rowid 9583 `Hannah Nicole Maehrer - Assistant to the Villain`, `Processed`; the only
  other row is 9460 (the old `Failed` book-3 block). No `0N` release of a later volume.
- **(l) passed.** `wanted` has no row after rowid 9539 for any of the 22 ids in `2026-10-05-crossvolume-repair.tsv` (max rowid is
  9593). `YVfJMgEACAAJ` is `Skipped`/`Skipped`, no file; `ik6xzgEACAAJ` is `Skipped`/`Skipped`, no file. All 32 BookFile and
  AudioFile pointers of those records exist (checked 08:50Z and again 09:20Z, after the eBook scan). **Caveat:** the 09:10Z scan job's eBook
  scan finished (09:15Z) but its audiobook scan was cut off when LazyLibrarian restarted for haynes-ops #3430 (merged 09:25Z); the job
  failed `BackoffLimitExceeded`. Recheck the pointers after the next full scan. The books table has one dangling pointer, the known
  Catwings row (`QGPZEAAAQBAJ`, noted in the #631 block), unchanged.
- **(n) passed.** `ik6xzgEACAAJ`: no `wanted` row after 9540, both formats `Skipped`; `book_requests` rows pointing at it: 0.
- **(o) passed.** No `wanted` row after 9539 for `YVfJMgEACAAJ`; no `book_requests` row points at it. Loki: no
  `pairing_resolve_rejected` line in 24 h, and none of the 27 format-pairing runs in 26 h has `rejectedResolves` above 0.
- **(p) FAILED on Israel Potter.** Rowid 9590 (`mPGNzQEACAAJ`, eBook, 05:15Z): `Herman.Melville.Pierre.And.Israel.Potter.2014.DANiSH.RETAiL.ePub.eBOOK-DECiPHER-mqIO`
  was sent to SABnzbd and failed `Duplicate NZB` (no file imported; the record is still `Wanted` with no file). That is a
  foreign-language grab: LazyLibrarian matched a Danish release to the English record. Passed parts: Dead or Alive
  (`BL6LDQAAQBAJ`) 9591 `Tom Clancy - [Jack Ryan 13] - Dead or Alive (v5.0) (mobi)`, `Processed`, English; Murtagh
  (`FOqzEAAAQBAJ`) audio 9588 `...Murtagh-AUDiOBOOK-WEB-SE-2023-CRAViNGS iNT`, `Failed` (unpack, nothing imported; its sibling Queen Charlotte
  release of the same group carries an `eng` ID3 comment, so `SE` is not a language tag; **wrong, corrected in the #755 block above:
  `WEB-SE` is Swedish, and 9589 re-imported the Swedish Queen Charlotte**); blocked rowids 9552 to 9558 were not
  grabbed again (no later row carries those titles).
  Cause: the F10 block row 9549 stores the title with spaces and the grab uses dots, so `blacklist_failed` did not match; tracked in
  #755. Other (p) conditions: every `wanted` row after 9549 is on a record whose `BookLang` is `en` (none foreign or unknown); the BookFile
  and AudioFile link check read 1,530 pointers with one missing, the known Catwings row; "the final sweep's eight re-wanted records" cannot be
  checked because HANDOFF never lists the eight (the F10 block names only Dead or Alive and Israel Potter), so that clause is unchecked.
  Not fixed here. Camino Island (`a9dLDwAAQBAJ`) re-grabbed the same failed release (9551, then 9585, `Failed` twice); it sits outside the
  9552 to 9558 block.
- **(j) still waiting.** Pairing and collection requests with a `missing` format and no re-add yet (`ll_rerequested_at IS NULL AND
  ll_rerequest_failures < 3`): pairing 509 (498 unparked, 11 parked), collection 7, goodreads 3 (619 and 7 on 2026-10-05).
  Re-added so far: goodreads 49, pairing 158, collection 15. The 08:33Z format-pairing run: `attempted 100`, `minted 0`,
  `unmintable 89`, `llRerequested 0`, `llRerequestDeferred 473`.
- **v0.107.5 "6 minted and pushed" still waiting.** Of Kavita 1169, 1252, 142, 1587, 439, 594 only 439 (Lady Whistledown) has an
  `ll_book_id` and was searched (08:32Z). The other five have no id and read `requested`, none parked.
- **Not yet due:** (b), (d), (e), (i), (m) (on or after 2026-10-12). The 07:41Z `englishEditions` check was discharged in the block below.

## ▶ 2026-10-06 — v0.107.7 + v0.107.8 live: a want on a non-English LazyLibrarian book asks for the English edition (#719, #737 closed)

- **Why (#719).** After #715 the goodreads sweep refuses a non-English LazyLibrarian book, so Azazel (request `415e4d34`, Spanish
  volume `PitFPgAACAAJ`) sat `missing` and nothing asked for the English edition. Rule: DESIGN-028 amendment 2026-10-05 (latest),
  DESIGN-036 and DESIGN-038 amendments, glossary T-282.
- **v0.107.7** (#726, release #722, haynes-ops #3380, 23:38Z 2026-10-05). `runEnglishEditionPass`, run first in every goodreads-sync
  run over goodreads, pairing and collection wants: one Google Books lookup by the want's own title and author (`langRestrict=en`,
  no ISBN leg), refused unless the hit is positively English and passes the title / omnibus / volume / author guards and #693's
  Volume Check. Found: the want switches (`switchRequestToEnglishEdition`) and the usual push takes it; none: parked
  `no_english_edition`, never pushed. One lookup per request per quota-day (`english_edition_tried_at`, migration 0091), inside the
  `goodreads` slice, behind the breaker, 10 a run. The goodreads push and the collection force-search never queue a foreign book.
- **First live run (07:41Z) found a bug.** Google Books answers the structured `intitle:`/`inauthor:` query for Azazel with no hit;
  nine wants were parked, Azazel wrongly (eight were pairing wants with a foreign library title, rightly parked).
  **v0.107.8** (#748, release #729, haynes-ops #3425, ~08:25Z): the lookup also tries the plain words; a park waits seven
  quota-days; migration 0092 cleared the stamps on the non-pairing parks.
- **Verified.** Pods 3/3 on v0.107.8, no error lines in Loki (`frontend`, 3 h). 08:41Z goodreads-sync: `englishEditions`
  `{due 3, looked 3, switched 2, parked 1}`. **Azazel `415e4d34`: `ll_book_id` `YUdaAAAAMAAJ` (English), `wanted`/`wanted`,
  pushed that run.** Other requests changed across both runs: 3 pairing wants switched (Wild Cards VI, Smythe-Smith Quartet,
  and the 07:41Z one) and 9 pairing wants parked `no_english_edition` (foreign library titles such as De Silmarillion). No
  collection want was due.
- **Cadence (#737).** The goodreads budget slice (200) is spent by the shelf enrichment by evening, so the pass looks things up in
  the first goodreads run after the 07:00Z quota roll (it runs before the enrichment, 10 a run) and is deferred (logged, nothing
  stamped) for the rest of the day. A request that needs an English edition mid-day waits for 07:41Z. Accepted for now; a reserved
  slice for the pass is the alternative if that proves too slow.
- **Open.** The wall does not show the park reason (a parked goodreads want reads `missing` with no Search again): a user-visible
  copy and layout call for Opus. The pairing Azazel want (`734b8c3c`) stays parked `foreign_language` on its foreign anchor.

## ▶ 2026-10-06 — Adversarial review of the books rollout (issue #731) is written; thirteen defects filed

- **Report:** `.agents/context/2026-10-06-books-rollout-adversarial-review.md` (read-only review of v0.105.2 to v0.107.7 and
  the 2026-10-05 dev-env CPU incident). Executive summary in the report and on #731.
- **Defects filed, fix in severity order:** #734 (`grabbed` never regresses: 53 of 59 live are failed grabs), #735 (LazyLibrarian
  still searches 22 books no request owns), #736 (211 LL books lack `bookauthors`), #737 (English-edition pass has made no
  lookup; **v0.107.7 has no deploy record**, add it), #738, #739 (matcher and Volume Check gaps), #740 (pairing burns its GB
  slice on unmintables), #741 (no audit trail for derived writes), #742 (e2e as a gate), #743 (owed-check tracker), #744
  (F10 census); haynes-ops #3402 (overlay tests), #3403 (CPU rule and limit).
- **Owed checks due after the 2026-10-06 04:54Z backlog run and 09:10Z scan:** (k), (l), (n), (o), (p), (j) in the blocks
  below; plus the first 07:41Z goodreads-sync showed `englishEditions.looked` 10 (#737, discharged in the block above). Discharge them before the
  next feature release.

## ▶ 2026-10-05 — v0.107.6 live: a landed format stays truthful (#715, closed)

- **Why (#715).** Goodreads *Azazel* read `landed` for both formats after its Kavita match was removed (F10) while
  LazyLibrarian held neither. `advanceStatus` never regresses a positive, and a both-landed request was never handed to
  the LazyLibrarian reconcile. Rule: DESIGN-028 amendment 2026-10-05 (later), DESIGN-036 amendment, glossary T-281.
- **v0.107.6** (#720, release #717, haynes-ops #3379, ~22:30Z). `revertLandedFormats` is the one writer out of
  `landed`: for a request with no library match, a format LazyLibrarian does not hold reads what LazyLibrarian shows
  (`wanted`, `grabbed`, `missing`); another volume or a gone book settles `missing`; no LazyLibrarian id goes back to
  `requested`; a landed comic follows its Kapowarr volume. Pairing revalidates an unpaired live anchor's landed missing
  format. The goodreads Skipped sweep refuses a non-English LazyLibrarian book. Collection has no such state. Log
  `request_landed_reverted`; report field `requestsLandedReverted`.
- **Verified.** Pods 3/3 Ready on v0.107.6, no error lines. 22:41Z goodreads-sync: Azazel `missing`/`missing`; 2 more
  goodreads requests changed (Art of the Fellowship audio, one comic), 4 pairing (22:32Z run: 2 not held, 2 gone). The
  other landed unmatched goodreads requests are held by LazyLibrarian and stay landed.
- **Open (design call):** an English edition for a want whose Google Books volume is foreign: issue #719.

## ▶ 2026-10-05 — v0.107.5 live: Kavita metadata edits reach the app, foreign_language parks lift (#712, closed)

- **Why (#712).** Kavita has no change signal for a series' metadata edit (the list's `lastChapterAddedUtc` and
  `/api/Series/metadata` carry no modified stamp or hash; probed live), so books-sync never re-read the 18 corrected
  language tags, and a `foreign_language` park could never lift. Rule: DESIGN-024 D-03 amendment and DESIGN-036
  amendment 2026-10-05; glossary T-184.
- **Fix (#714, release #711, haynes-ops #3375; v0.107.6 from haynes-ops #3379 also carries it).** books-sync re-reads
  Kavita metadata beyond the gate: series with a foreign stored language every run, then the stalest others (6h minimum
  age) up to 150 per library per run (`selectMetadataRefresh`; about ten hourly runs per full cycle). Audiobookshelf
  needed nothing: its language rides the list read. Pairing re-evaluates every `foreign_language` park each run
  (`unparkForeignLanguageWant`, the single writer): the anchor reads English or unknown and LazyLibrarian's `BookLang`
  is not foreign. No other park reason lifts. Report fields: `kavitaRefreshed`, `unparked`.
- **Verified.** books-sync 22:22Z: `kavitaEnriched` 186 (150 of them `kavitaRefreshed`), all 18 series read `en`. Format-pairing
  22:32Z: `unparked` 14 (12 of the 18 series plus 2 Audiobookshelf anchors that now read `English`, LazyLibrarian `en`),
  no errors. Of the 12: 4 hold a LazyLibrarian book and resumed reconciling (1226, 655, 677 `wanted`, 837 `missing`),
  2 still read `missing` from the park (171, 619), and 6 have no LazyLibrarian id yet (1169, 1252, 142, 1587, 439, 594):
  the run's Google Books daily budget was spent (`skippedBudget` 277), so they mint when it frees. Nothing was
  pushed for them in that run.
- **Check next** [CHECKED 2026-10-06 09:30Z: still waiting, 1 of 6 minted, see the top block]. After the budget resets, confirm those 6 minted and pushed (`unroutable_reason` null, `ll_book_id` set).

## ▶ 2026-10-05 — v0.107.3 + v0.107.4 live: pairing is English only (#700, closed)

- **Why (#700).** Pairing minted a want for the other format of a foreign-language item (the German *Chroniken der
  Unterwelt* omnibus eBook was pushed). Rule: DESIGN-036 amendment 2026-10-05; glossary T-184.
- **v0.107.3** (#707, release #705, haynes-ops #3373, ~17:30Z). `classifyBookLanguage`: English is `en`, `eng`,
  `en-*`, `English`; unknown (blank, null, `XXX`, LazyLibrarian `Unknown`) pairs; anything else is foreign. A foreign
  anchor is never a candidate (`skippedForeign`). Second guard: before `queueBook`/`searchBook` the mint reads
  LazyLibrarian's own `BookLang` (new `language` on `LlBookStatus`) and parks the want `foreign_language`
  (`refusedForeignBook`) instead of pushing. The Skipped sweep and the #668 re-request apply the same rule.
- **v0.107.4** (#708, release #709, haynes-ops #3374, ~17:50Z). The first release parked only unpushed wants; 20 wants
  on foreign anchors were in flight (`wanted`, `missing`). Now every want whose missing format has not landed parks.
  LazyLibrarian is not written, so a book it already searches keeps being searched there.
- **Verified.** Pods 3/3 Ready on v0.107.4, no error lines in Loki. Format-pairing runs: 17:32Z (v0.107.3) parked 7,
  18:32Z (v0.107.4) minted 1, pushed 0, parked 0, `skippedForeign` 6, `refusedForeignBook` 0, no errors. A manual run
  at 17:53Z parked the 12 open in-flight wants. Read-only SQL at 18:32Z: 27 wants sit on foreign anchors, 19 parked
  `foreign_language`, 8 left alone because the other format already landed, **0 open and unparked**.
- **Known.** Some Kavita `nl` values look wrong (*Brisingr*, *Aurora Teagarden*, *The Return of the King*): a wrong
  library language now blocks pairing for that item. Fix the language in the library; lifting a park is clearing
  `unroutable_reason`.
- **2026-10-05 language audit (31 live Kavita + 11 Audiobookshelf items with a non-English tag).** Judged from content
  (a text page inside each EPUB or PDF; audiobook ID3 and file names). Corrected through the apps' APIs, nothing else
  touched, no `metadata.json` involved: **Kavita 18 series** set to `en` and locked (A Grief Observed, Romancing Mr
  Bridgerton, Aurora Teagarden 1 and 8, Shakespeare's Landlord, Grave Surprise, Dead Reckoning, Lady Whistledown,
  Leviathan Wakes, Many Bloody Returns, Annotated Pride and Prejudice, Benjamin Button, The Living Dead 2, The Return
  of the King and four History of Middle-earth volumes); **Audiobookshelf 2** set to `English` (Chain of Iron was `de`,
  Game of Thrones `fr`; Game of Thrones' own `.opf` still says `fr`, recheck after a rescan). **Genuinely foreign, left
  for F10 removal:** Kavita *Brisingr* (Dutch, series 1836; the `nl` tag was right), Dead or Alive epub + pdf (German),
  Verity pdf (German), Fractal Noise epub (German; series 1865 also holds the English Inheritance epub), Murtagh (German),
  Ballad of Never After epub (German), Israel Potter and Karma (Danish), Azazel (Italian), Breath of Snow and Ashes
  (Swedish), Mistborn 2 and 3 (Hebrew); Audiobookshelf Destructora de Espadas (Spanish epub). Audiobook folders mixing an
  English m4b with German mp3s: Fractal Noise, Once Upon a Broken Heart, The Ballad of Never After. The 5 `XXX`
  Audiobookshelf items are English audiobooks with an unset ID3 language (Crazy Rich Asians, China Rich Girlfriend, Direct
  Descent, Rogues, The Confession); `XXX` already pairs, so no change.
- **Owed (#712):** the Audiobookshelf corrections synced (19:22Z) and were already paired. The Kavita ones did **not**:
  books-sync re-reads Kavita metadata only when a series is new or changed, so the app still reads the old tags and
  pairing minted nothing for them (19:32Z: `skippedForeign` 6, `minted` 0). Eleven of the 18 also hold a want parked
  `foreign_language`, which stays parked until `unroutable_reason` is cleared. Fix tracked in #712.

## ▶ 2026-10-05 — v0.107.1 + v0.107.2 live: a request is never satisfied by another volume (#693, closed)

- **Why (#693).** Requests read `landed` from another volume's or another work's LazyLibrarian book. There were four
  causes:
  - The Google Books title guard dropped volume numbers ("Court of Thorns and Roses bk 2" resolved to book 1).
  - The pairing reuse key cut subtitles (the Mistborn sequels reused *The Final Empire*'s id).
  - A pairing want kept its id when its anchor turned out to be another book (renamed audiobooks, the #661 held
    book).
  - A collection resolve named another work (the BBC Radio Drama Collection on *Terry Pratchett's Discworld*,
    `YVfJMgEACAAJ`).

  Rule: DESIGN-028 amendment 2026-10-05, plus the DESIGN-036 and DESIGN-038 D-13 amendments; glossary T-280 Volume
  Check.
- **v0.107.1** (#698, release #683, haynes-ops #3371, ~15:30Z). One volume check (`ll-book-check.ts`) reads the title
  LazyLibrarian holds (`BookName` + `BookSub`). It applies everywhere a request is landed or pushed:
  - `resolveVolume` refuses another volume.
  - format-pairing checks every want against its anchor's book before each mint (`checkPairingWantBooks`: clear or
    re-title), with a subtitle-keeping reuse key.
  - The collection force-search parks a want on another work's book (`wrong_volume`), and a park holds through the
    wants pass.
  - goodreads-sync neither lands nor pushes such a want.
- **v0.107.2** (#701, release #699, haynes-ops #3372, ~16:10Z): `settleParkedPairingWant` for parks made by hand.
  Both releases: 3/3 pods Ready, `/api/health` ok, no migration, no error lines in Loki.
- **Libretto `sha-6da3451`** (libretto #20, haynes-ops #3370): the same volume guard in the resolve broker. An
  in-cluster resolve of "Court of Thorns and Roses bk 2" answers `no_match`.
- **Repair.** The one-off `wrong-volume-requests-repair.ts` ran as frontend Jobs (`hnet-wrong-volume-693*`, from the
  format-pairing CronJob template, `--dry-run` then `--apply`). There was no LazyLibrarian write.
  - **15:35Z, 103 rows:**
    - pairing: 77 re-identified (id cleared; `requested`, or `landed` when paired) and 20 re-titled;
    - collection: 3 parked (both BBC rows, *Violet in Bloom* on a Dutch edition);
    - goodreads: 52b4ad15 re-pointed from *Mother of Death and Dawn* to `drNVzwEACAAJ`, *The Serpent and the Wings of
      Night*. LazyLibrarian snatched both formats within minutes.
    - the two Mistborn sequels (removed anchors): settled.
  - **16:12Z:** the four Chroniken wants the cross-volume repair parked by direct write (c0afcc7e, 525913ff,
    ca08224a, aec71b5a) were conformed. They stay parked with no id; their missing format moved from `landed`/`wanted`
    to `missing`. Pairing parks write no audit row (the unaudited sync class).
  - **Result:** no request points at `YVfJMgEACAAJ` or `ik6xzgEACAAJ`.
  - **The issue's rows now read:**
    - 7793db70 and 858a9882: re-titled to their anchors (*A Court of Mist and Fury*, *Midnight Sun*), id cleared,
      `landed` by the pair.
    - 9ab1d97c ("bk 2"): `requested`, with no id. Google Books now refuses book 1 for it.
    - c071f2dc ("Breaking Dawn"), 3a9fb806 (re-titled to *Life the Universe and Everything*): `requested`, resolving
      their own books.
- **16:32Z format-pairing on v0.107.2:** `reidentified 1` (3cd1a6d7: its ABS item read "The Firm" from 15:18Z over
  Runaway Jury files; once the title was fixed it re-identified to *The Runaway Jury*, paired, `landed`), `retitled 0`,
  `rejectedResolves 0`, `attempted 29`, `pushed 10`, `skippedBudget 283`. No error, and no line naming either id.
- **Filed:** #700, pairing wants the other format of a foreign-language item (how c0afcc7e queued the German omnibus
  at 14:32Z; needs a decision on blank and `XXX` languages). #702, e2e red on main since 2026-10-04 (an
  integrations.spec `addBook gb-tog` expectation; advisory, not caused by #693).
- **Owed check (o) [CHECKED 2026-10-06: passed, see the top block], after the 2026-10-06 04:54Z backlog run:**
  - LazyLibrarian's `wanted` table has no new row for `YVfJMgEACAAJ` (`rowid > 9539`).
  - Loki `{namespace="frontend"} |= "pairing_resolve_rejected"` stays rare. A steady stream for one title means the
    check refuses a right book: read its `llTitle`.
  - The re-opened wants re-resolve as the pairing Google Books budget allows. On 2026-10-05 the budget was spent
    (`skippedBudget 283`), so expect them over the next quota-days.

## ▶ 2026-10-05 — v0.107.0 live: Google Books quota instrumentation for #674; #674 benched until there is data

- **v0.107.0** (#681, release #679, haynes-ops #3362, 00:48Z): the app and all sync CronJobs on the one `&mainImage` tag;
  3/3 pods Ready, `/api/health` ok, no migration. It logs one `gb_quota_day_closed` line per Google Books quota-day (at
  the 07:00Z roll) and one `gb_quota_trip` line each time Google Books refuses. Logging only; no behaviour changed.
- **Owner ruling: #674 is benched until we have data.** Loki shows the app already spends about 900 of its ~1,000 Google
  Books calls every day, and Libretto hits daily-quota 429s most evenings between 18:42Z and 22:42Z, so exhaustion
  predates the #668 re-add influx. The options on #674 wait for the readings below.

**Owed checks (b), (d)-(f), (j), (k), (l), (m) and (n) from the blocks below are still pending; (c) passed 2026-10-05.** New ones:

- **(g) After the 2026-10-05 07:00Z roll**, `{namespace="frontend"} |= "gb_quota_day_closed" | json` shows exactly one
  line, for quota-day 2026-10-04.
- **(h) The first `gb_quota_trip` line carries a `project_number`.** Compare it with Libretto's 429
  `project_number:585629606395`; a match means Libretto shares the app's key, a mismatch means it does not.
  **(g) checked 2026-10-05 12:10Z: passed.** One `gb_quota_day_closed` line (07:32Z, format-pairing pod), `quota_day` 2026-10-04:
  pairing 697/700, goodreads 197/200, bookfix 0/100, total 894/1000. No second line, none for another day.
  **(h) checked 2026-10-05 12:10Z: a trip line has appeared; `project_number` 841331826441, not Libretto's 585629606395.** Three
  `gb_quota_trip` lines, all `kind: minute` (goodreads 07:41Z; pairing 10:33Z and 11:32Z, each `retry_at` two minutes on), no daily
  trip yet. The app's key is project 841331826441 and Libretto's 429s name 585629606395, so Libretto does **not** share the app's
  key (the reading of #674's shared-key premise); recheck once a daily trip line (`kind` not `minute`) appears.
- **(i) About a week of daily readings** during the #668 re-add drain, then revisit #674 options A/B/C. Overlaps (j), the older
  re-add drain check in the 2026-10-04 v0.106.0 entry below; read both.

## ▶ 2026-10-04 — v0.106.0 + v0.106.1 live: every settled request handed back to LazyLibrarian once (#668); one check owed

- **Owner ruling (#668, "Add them all back now"):** each request #665 settled `missing` is handed back to LazyLibrarian
  once, all origins, no budget, add and queue only; LazyLibrarian's own daily category-only backlog search does the
  searching. Held formats land instead; a request lost again stays `missing`. Rule: DESIGN-028 amendment "2026-10-04
  (later)"; code `runLlRerequests` (`ll-gone.ts`); migrations 0089 + 0090.
- **v0.106.0** (#675, haynes-ops #3358, 16:18Z) and **v0.106.1** (#676, haynes-ops #3359, 17:15Z): 3/3 pods,
  migrations applied, `/api/health` ok. v0.106.1 stops counting quota-wall refusals and retries a refused request on the
  next Google Books quota-day (07:00Z).
- **Shared Google Books key (#674, owner decision open):** LazyLibrarian's `addBook` looks each volume up on the app's
  key, which the app already spends ~900/1,000 a day. Adds wait while the app's breaker is open, stop after three
  refusals in a row, and pairing/collection defer adds while a person's re-request is waiting. So the ~740 app-made
  re-adds drain over several quota-days, not one run.
- **Progress at 18:35Z:** goodreads 43 handed back + 7 refused by LazyLibrarian ("No AuthorID" for A. K. Caggiano,
  three Asimov titles; retried tomorrow); pairing 30 handed back + 50 landed (paired anchors or LL-held), 657 waiting;
  collection 4 handed back, 2 refused, 17 waiting. LazyLibrarian: 1,034 → 1,087 books, Wanted formats 236 → 356. The
  re-request made **no** `searchBook`: LazyLibrarian's log shows no `API-SEARCHBOOK` from it (the three at 18:32Z are the
  pairing mint's ordinary pushes of new wants).

**Check (f), done 2026-10-05 05:10Z:** LazyLibrarian's backlog search (04:54-05:04Z) ran over 352 items (226 the day
before) and made 113 grabs (63 audiobook, 50 eBook). Prowlarr `increase(prowlarr_indexer_queries_total[20m])` at
05:10Z: **1,059** (the day before: 1,455), spread over the five indexers Prowlarr shows queried (four newznab at about
216 each, MyAnonaMouse 195; LazyLibrarian's log says "6 providers"). That is at most one query per item per indexer:
each indexer saw about 216 of the 352 items, the rest being skipped by the DELAYSEARCH back-off or already matched. From the v0.106.0 deploy to 04:00Z every hourly window held 0-16 queries: the
re-request itself searched nothing. No book was searched twice; one grab went to the wrong book (LazyLibrarian's fuzzy
match took the "Assistant to the Villain 03 - Accomplice to the Villain" release for the eBook of *Assistant to the
Villain*, book 1), an LL matching issue a Fix can repair. Progress before that run: goodreads 43 handed back + 7
refused (retry each quota-day, max three); pairing 68 handed back (42 by `addBook`) + 50 landed + 13 refused, 619
waiting; collection 16 handed back, 4 refused, 7 waiting. LazyLibrarian Wanted formats 236 → 406.

**Owed check (j)** [CHECKED 2026-10-06: still waiting, see the top block] (overlaps (i) in the 2026-10-05 entry above; read both): the rest of the ~620 app-made re-adds drain as the shared Google Books quota allows (#674); repeat
check (f) after each 04:54Z backlog run until `ll_rerequested_at IS NULL AND ll_rerequest_failures < 3` with a
`missing` format is empty for pairing and collection.

**2026-10-05 — the *Assistant to the Villain* wrong grab is repaired (#686; LazyLibrarian defects filed as #688).** A Fix could
not have repaired this one: it searches straight away, and LazyLibrarian would have taken a book-4 release that scores
106% for book 1. What happened: the book-3 release went to SABnzbd for book 3 at 04:54Z, and again for book 1 at
04:57Z, where SABnzbd failed it as `Duplicate NZB`. LazyLibrarian's post-processor treats that failed job as ready and
fuzzy-matched book 3's completed folder (`destination_copy` keeps it), so at 05:08Z it imported that folder as book 1
(LL post-processor fault 1 in #688). The epub's OPF reads *Accomplice to the Villain*, and the epub, azw3 and mobi
were byte-identical to book 3's library copy. Kavita had not scanned the folder.
- **Changed:** the wrong `EBooks/Hannah Nicole Maehrer/Assistant to the Villain/` folder (5 files) and the leftover
  SABnzbd folder were moved to quarantine, then deleted after an md5 check. Book 3's eBook stays where it is
  (`Accomplice to the Villain/`, LL `Open`); both app requests for book 3 read `landed`, so no second import was needed.
  Book 1's eBook was set to `Wanted` with `queueBook`. A direct DB write (backup
  `/config/lazylibrarian.db.pre-atv-repair-20261005`) blanked its stale `BookFile`/`BookLibrary`, which the app's
  `llFormatAlreadyHeld` guard was reading as held.
- **Blocks** (LazyLibrarian's `blacklist_failed` rejects a provider and title pair with a `Failed` row, for all books):
  rowid 9460, book 1's own `Duplicate NZB` row for the book-3 release on indexer 14, is kept as that release's block.
  rowid 9539 was added under book 4's id for `…-[Assistant to the Villain 04]-Adversary to the Villain [azw3 epub mobi]` on
  indexer 16, which also scores 106%. Book 4 is already held, so the row shows no Activity tile and no fail-loop.
- **Undo:** `DELETE FROM wanted WHERE rowid=9539`; `cmd=unqueueBook&id=dGy0EAAAQBAJ&type=eBook`. The deleted files are
  byte-copies of book 3's library files.
- **App rows:** goodreads `d7017caf` (book 1) reads ebook `wanted` and audio `grabbed` (MAM MP3, the right book).
  Nothing in `book_requests`, `books_items`, `book_fix_requests` or `activity_import_failures` points at the wrong file.
  No app defect was found.
- **Owed check (k) [CHECKED 2026-10-06: passed, see the top block], after the 2026-10-06 04:54Z backlog run:** book 1's eBook grab must be a book-1 release, not
  `0N`/`[… 0N]` of a later volume:
  `select NZBtitle, NZBprov, Status from wanted where BookID='dGy0EAAAQBAJ' and AuxInfo='eBook' order by NZBdate`
  (LL DB opened `mode=ro`). If it is wrong again, the fix is #688 fault 2, not another per-title row.
- **2026-10-05 12:43Z, #688 fault 1 fixed and live** (haynes-ops #3367, `postprocess.py` overlay): a SABnzbd job that
  failed (`Duplicate NZB`) is no longer post-processed. **Fault 2 is not fixed**: LL has no series data (`series` and
  `member` empty for all 1,138 books), so a series-number penalty cannot fire; the volume source needs a decision (#688
  comment). Until then check (k) still applies, and rowids 9460 and 9539 remain the per-title blocks.
- **2026-10-05 13:10Z, #688 fault 2 fixed and live; #688 closed** (haynes-ops #3368, `resultlist.py` overlay; the owner
  ruled this a bug to fix). A release reading `<wanted title> <volume N≠1> <a different title>` loses 50 points, below
  `MATCH_RATIO` 80; it reads the release text because LL has no series data. For book 1, the book-3/4 releases drop
  106 → 56, book 1's releases keep 101/100, and book 3's keeps 106. Replay over all 3,373 Processed/Snatched/Seeding
  `wanted` rows: 153 change, all cross-volume mismatches, none a genuine grab. Those 153 rows (19 LL book records:
  Throne of Glass, Mistborn, Chroniken der Unterwelt, Inheritance, ...) are an open lead: wrong files are likely in
  the library. That audit is separate work. Check (k) still confirms the fix on the next backlog run. Keep rowids
  9460 and 9539: 9460 is book 1's real `Duplicate NZB` record, and 9539 is harmless while book 4 is held. Delete
  9539 (undo above) only if book 4 is ever wanted again.
- **2026-10-05 ~14:00Z, the 19 records behind the 153 rows are audited and repaired; nothing re-wanted.** Judged per
  record and format (38): 24 already held the right book (later grabs had replaced the wrong ones), 5 are `Skipped`
  with no file, 9 held a wrong file. Table: `.agents/context/2026-10-05-crossvolume-repair.tsv`. LL DB backup
  `/config/lazylibrarian.db.pre-crossvol-repair-20261005`; every move, re-home and delete (with md5) is in
  `books/quarantine/crossvolume-2026-10-05/manifest.jsonl`. Identified by OPF/EXTH metadata, tags, durations and md5.
  - **Re-pointed to a right file already in the folder:** the Shatter Me and Grey eBooks (each epub was an omnibus;
    each folder's mobi is the book; twin rows `giXxsgEACAAJ` and `TJKmCQAAQBAJ` too) and the This Woven Kingdom
    audiobook (it linked the German edition; now the English mp3). The Mistborn eBook was a Hebrew edition: the
    English *The Final Empire* epub from the untracked `Brandon Sanderson/The Final Empire/` now sits at the same path.
  - **Re-homed (133 files):** the Destroy Me azw3 (was in Shatter Me) into `Destroy Me/`; from the Discworld record's
    audio folder, *The Science of Discworld* (new folder, linked to `Sv_GAgAAQBAJ`, its only audio copy) and the
    unabridged *Guards! Guards!* (new `Guards! Guards! (Unabridged)/`, linked to `G2d_ngEACAAJ`; `Guards! Guards!/`
    holds the BBC radio drama, now unlinked).
  - **Held, not deleted (973 files, 7.4 GB):** 16 other Discworld audiobooks and the Making Money epub (each title's
    own folder holds a copy of matching length), the Shatter Me Complete Collection, Fifty Shades from Christian's
    Point of View (Grey + Darker), a Fifty Shades of Grey azw3 and a "Master of the Universe" fan-fiction pdf (LL
    tracks none of them), the Inheritance Cycle Omnibus mobi, a second Clockwork Prince release in The Infernal
    Devices, and German editions (F10): This Woven Kingdom audio, Chroniken vols 1-3 audio, vol 6 epub.
    **Deleted:** only 229 byte-identical twins of files that were then held (German This Woven Kingdom and City of
    Bones sets).
  - **Not re-wanted, set `Skipped` with no file:** `YVfJMgEACAAJ` "Terry Pratchett's Discworld", a 1995 Prima title
    the app resolved from "The BBC Radio Drama Collection". It took 32 Discworld grabs, and the #688 penalty does not
    cover its title shape (#694), so a re-want would grab Discworld novels again; the app rows are #693. Also the
    eBook of `ik6xzgEACAAJ`, which is the German omnibus *Chroniken der Unterwelt (4-6)* (F10 English-only); its
    German vols 4-6 audio stayed as the record's file until the follow-up below held it under F10.
  - **Readers:** Audiobookshelf items rebuilt (their `metadata.json` moved aside as `metadata.json.pre-crossvol-20261005`,
    rescanned, titles set): This Woven Kingdom (13.36 h, 44 chapters), The Infernal Devices, Chroniken der Unterwelt
    (4-6), Guards! Guards! (Unabridged); the emptied Discworld item was removed. Kavita library scanned; the omnibus,
    POV and German vol-6 series are gone. No listener or reader had progress on a moved file (the only progress on
    these items is 0.76 h on A Court of Thorns and Roses, a correct file). LL's own scan of every touched folder kept
    the new links; the whole `books` table has one dangling pointer, the Catwings row from before #631.
  - **App rows:** several pairing and collection requests point at a different volume's LL book and read `landed`
    (A Court of Thorns and Roses bk 2, Breaking Dawn, two Mistborn sequels, the BBC Radio Drama Collection): #693.
  - **Left as found (not cross-volume):** Pathfinder audio holds four copies of book 1 (71 h in Audiobookshelf); The
    Infernal Devices audio holds Clockwork Angel twice; the English City of Heavenly Fire row `hf1wCgAAQBAJ` links the
    German vol-6 audio; `83SDzwEACAAJ`, a Guards! Guards! twin, is `Wanted` for both formats.
- **2026-10-05 14:44Z, #694 fixed and live; #694 closed** (haynes-ops #3369, same `resultlist.py` marked change). A title
  that starts with its author (`Terry Pratchett's Discworld`) is also looked for as its series alone (`Discworld 21 -
  Jingo`, `12. Discworld - ...`). When nothing follows the volume, the title between the author and the series counts
  (`Unseen Academicals_ Discworld, Book 37`). The record's volume releases fall from about 90 to about 40 (31 of its 32
  grabs); the one left is *The Science of Discworld*, which has no volume number. Replay over 3,385 rows: 44 more fall
  below 80, all cross-volume mismatches (30 this record's, plus German Mistborn/Throne of Glass volumes and others);
  genuine Discworld books score as before. `YVfJMgEACAAJ` stays `Skipped`; #693 still owns its app rows.
- **Owed check (l) [CHECKED 2026-10-06: passed, see the top block], after the 2026-10-06 04:54Z backlog run and 09:10Z library scan:** nothing was re-wanted, so none
  of the 19 records gets a grab: `select BookID, NZBtitle, Status from wanted where rowid > 9539 and BookID in (<the 19
  ids in the table>)` returns no row; `YVfJMgEACAAJ` stays `Skipped` for both formats with no file; `ik6xzgEACAAJ`
  eBook stays `Skipped`; and every BookFile/AudioFile of the 19 points at an existing file (LL DB opened `mode=ro`).
- **2026-10-05 ~14:40Z, follow-up: the German Chroniken der Unterwelt books leave the library (F10); the holding folder
  is sorted.**
  - `ik6xzgEACAAJ` is the German omnibus *Chroniken der Unterwelt (4-6)* (Arena, ISBN 9783401807294). Its five wants
    all came from **pairing** on German Kavita and Audiobookshelf items; none came from a collection or Goodreads. The
    English volumes 4-6 are already held under their own records: City of Fallen Angels `XEouBQAAQBAJ`, City of Lost
    Souls `2I6bkQEACAAJ` (a German-titled record that links the English Walker edition) and City of Heavenly Fire
    `hf1wCgAAQBAJ`. So LazyLibrarian needed no re-point. The five app rows are stale `landed` claims (out of the
    reconcile, so they queue nothing). **Correction, 14:45Z:** the 14:32Z format-pairing run minted a sixth want,
    `c0afcc7e`, on the German Audiobookshelf item (retitled "(4-6)" by this repair and not yet marked deleted by
    books-sync), and its Skipped sweep re-queued the eBook to `Wanted`; no release was grabbed. The eBook is
    `Skipped` again, and all six rows were settled in one app-DB transaction with preconditions (old values in
    #693): `c0afcc7e`, `525913ff`, `aec71b5a` and `ca08224a` parked `wrong_volume` with `ll_book_id` cleared (the
    omnibus has no single English equivalent), and `003e1016` and `0c1ab769` re-pointed to the English City of Fallen
    Angels `XEouBQAAQBAJ` and City of Heavenly Fire `hf1wCgAAQBAJ` (both formats held). No request points at
    `ik6xzgEACAAJ` now. Lesson: retitling or rebuilding an Audiobookshelf item makes the next pairing run treat it as
    a new unpaired anchor.
  - **Held under F10:** the German vols 4-6 audio (254 files with sidecars; the folder is gone and its Audiobookshelf
    item removed); the German City of Heavenly Fire audio that sat inside the English folder (78 files; `hf1wCgAAQBAJ`
    now links the English `Part 1 of 3`); and six German eBook folders (City of ashes, bones, fallen angels, glass,
    lost souls, and Der Schattenjäger-Codex). `ik6xzgEACAAJ`, `rEPwXwAACAAJ`, `xVVingEACAAJ` and `MI81nwEACAAJ` are
    `Skipped` with no file; no app row points at the last three. Kavita was rescanned and shows no Chroniken series.
    No one had progress on any of these files.
  - **Holding folder sorted** (`sort.jsonl` next to `manifest.jsonl`; classifier
    `.agents/context/ll-library-audit/crossvolume_sort.py`): 1,325 files, 9.28 GB at this point (1,562 files and
    9.78 GB after the #694 batch below; 1,563 with the Runaway Jury `metadata.json`), every file in one of four delete categories. `duplicate` 580: the Discworld audio and Making Money (each title's own folder holds a copy) and
    the second Clockwork Prince. `foreign_f10` 733: German editions plus the Hebrew Mistborn. `omnibus_redundant` 3:
    Shatter Me Complete Collection, Grey + Darker and the Inheritance Cycle Omnibus, each with every volume held in
    English. `off_catalog` 9: the fan-fiction pdf, the usenet advert pdf, a Fifty Shades of Grey azw3 that has no LL
    record and no request, and sidecars. No held file is the only copy of a book LazyLibrarian tracks; the four that
    were (The Science of Discworld, the unabridged Guards! Guards!, the Destroy Me azw3, the English Final Empire)
    were re-homed earlier.
- **2026-10-05 ~15:10Z, the #694 batch (44 more rows from the extended matcher, haynes-ops #3369).** 30 are the
  Discworld record and 9 belong to records already repaired above (the German Mistborn and Throne of Glass audio,
  Ruins and Defiant are not in the library now). The other two records:
  - **Dean Koontz's Frankenstein `D59dwgEACAAJ`** (City of Night, book 2): the eBook linked "The Frankenstein Series
    5-Book Bundle". The bundle is held, since all five volumes are in their own folders, and the record now links the
    folder's City of Night azw3.
  - **The Firm `LorQP-vVUT0C`**: the eBook is right. The audiobook linked four incomplete 2024 fragments (1.8 h) in
    `Firm/`; it now links the complete 15.0 h copy in `The Firm/`. The 228 Runaway Jury files that the 2026-10-04 grab
    put in `The Firm/` are held, and so are the fragments. 226 are byte-identical to `The Runaway Jury/`; the other two
    are intact copies of tracks 126 and 158, whose copies in `The Runaway Jury/` had about 250 KB zeroed, so the intact
    ones replaced them there and the corrupt ones are held. Audiobookshelf
    was rebuilt (60 tracks, 15.0 h); the fragments item was removed. Pairing want `3cd1a6d7` (anchor: the Audiobookshelf
    item The Runaway Jury, resolved to The Firm) is added to #693.
  - Nothing re-wanted: each record already had a right copy in the library.
- **2026-10-05 16:35Z, The Runaway Jury title fixed:** the repair's 15:18Z rescan of Audiobookshelf item `3e37c3dd` picked up a stale 2026-06-29 in-folder `metadata.json` titled "The Firm", and the 15:22Z books-sync carried that title into pairing want `3cd1a6d7`. The `metadata.json` is now in the holding folder (`off_catalog`), the item reads The Runaway Jury again (genre restored), and the other 6 items rebuilt today match their files. At 16:32Z `3cd1a6d7` re-identified on its own (id cleared, paired with Kavita "Runaway Jury").
- **Owed check (n) [CHECKED 2026-10-06: passed, see the top block], after the 2026-10-06 04:54Z backlog run:** `ik6xzgEACAAJ` reads `Skipped` for both formats with
  no new `wanted` row (rowid > 9540), and `select count(*) from book_requests where ll_book_id='ik6xzgEACAAJ'` is 0.
- **Owed check (m), on or after 2026-10-12: delete the holding folder.** First confirm no one has reported a missing
  book since 2026-10-05: no GitHub issue or HANDOFF note names one, and
  `select title_snapshot, created_at from book_fix_requests where created_at >= '2026-10-05'` names none of the held
  titles. Then run the dry run, read its counts (6,581 files since the F10 sweeps below; 1,563 before), and delete:
  `kubectl exec -i -n downloads deploy/lazylibrarian -c app -- python3 - < .agents/context/ll-library-audit/crossvolume_purge.py`
  then the same command with `python3 - --go`. It refuses if a file is unsorted or changed size, if an LL row
  points into the folder, or if a duplicate's or omnibus's counterpart title folder (listed per row in `sort.jsonl`)
  no longer holds a book file of that kind. It keeps `manifest.jsonl` and `sort.jsonl` in the pod's `/config/crossvolume-2026-10-05/`.
  If a book was reported missing, restore it instead: move its `dst` back to `src` from the manifest and drop its row
  from `sort.jsonl` before running the purge.
- **2026-10-05 ~21:25Z, F10 sweep: the foreign editions from the language audit above are in the holding folder.**
  611 files (4.07 GB) moved by `.agents/context/ll-library-audit/f10_foreign_hold.py`, appended to `manifest.jsonl` (md5)
  and `sort.jsonl` as `foreign_f10`, so check (m) deletes them; its dry run reads 2,174 files, OK. Each language was
  re-read from content (EPUB/PDF/MOBI text, ID3 album and publisher, whisper `large-v3` on sampled tracks); nothing on the
  list was English. Moved: Brisingr epub (Dutch); Dead or Alive epub, pdf, azw3, mobi (German, all four formats); Verity
  pdf, azw3, mobi (German dtv; the English epub stays); Fractal Noise epub (German, Kavita series 1865); Murtagh - Eine
  dunkle Bedrohung epub and mobi; Ballad of Never After epub (German); Israel Potter and Karma epubs (Danish); Azazel epub
  (Italian); A Breath of Snow and Ashes epub (Swedish); Well of Ascension and Hero of Ages epubs (Hebrew); the German mp3s
  of Fractal Noise (366), Once Upon a Broken Heart (118) and The Ballad of Never After (106), the Swedish single-file mp3
  in Once Upon a Broken Heart, and the two `playlist.ll` sidecars naming the German tracks. English m4b/mp3/eBooks in the
  same folders stay. Destructora de Espadas was already in `quarantine/f10-language/` (July); its stale Audiobookshelf
  item (missing since then) was removed.
  - **LazyLibrarian** (`f10_foreign_ll.py`; backup `/config/lazylibrarian.db.pre-f10-foreign-20261005`). Re-pointed to the
    English copy already held: Brisingr eBook (azw3), Fractal Noise eBook (the Pan Macmillan epub folder) and audio (m4b),
    Karma eBook (mobi), Well of Ascension and Hero of Ages eBooks (the English epubs). Once Upon a Broken Heart and The
    Ballad of Never After were `Wanted` for both formats with English copies on disk: linked (azw3, m4b) and `Open`.
    Blanked and re-wanted (`queueBook`, English records): Dead or Alive `BL6LDQAAQBAJ` and Israel Potter `mPGNzQEACAAJ`
    eBooks; the grabs that delivered the German and Danish files are blocked by two `Failed` rows (rowids 9548, 9549).
    Blanked and `Skipped` (foreign-edition records): Murtagh - Eine dunkle Bedrohung `hN-yEAAAQBAJ` (de) and Azazel
    `PitFPgAACAAJ` (es) eBooks; Destructora `CyO6zwEACAAJ` (es) eBook `Wanted` -> `Skipped`.
  - **Readers.** Audiobookshelf: the three mixed items rescanned and set to their English metadata and the m4b's own
    chapters (Fractal Noise, narr. Jennifer Hale; Once Upon a Broken Heart, narr. Rebecca Soler; The Ballad of Never
    After). Kavita: 12 series gone, and its 1,860 files all exist on disk. No household user had reading or listening
    progress on a moved file. A books-sync Job (`hnet-f10-books-sync-1`, 21:34Z) tombstoned 13 items.
  - **App rows** (read-only SQL after the 21:41Z goodreads-sync): the pairing rows on removed anchors are history, and the
    Verity Goodreads request re-matched the English Kavita series 1811. Goodreads `415e4d34` (Azazel) lost its match but
    still reads `landed` for both formats while LL holds neither: filed #715.
  - **NFS gotcha (affects every repair that moves files):** on `hdd-nfs-repl` a rename does not bump the source folder's
    mtime, so Kavita's node kept listing the moved epubs and two scans changed nothing. Touch each source folder
    (`os.utime(dir, None)`) after moving, then scan; a non-forced scan then removed them.
  - **~21:57Z, follow-up: the five items found outside the list are done** (`f10_followup.py`; LL backup
    `/config/lazylibrarian.db.pre-f10-followup-20261005`). 660 files held, 1 re-homed, two empty folders removed:
    - **Eragon:** the Dutch epub held (`foreign_f10`); its three English records (`iVCNDQAAQBAJ`, `zKl_4L9AWccC`,
      `nEeu0AEACAAJ`) re-pointed to the English mobi beside it. Kavita series 1836 is gone (Kavita has no Eragon epub now).
    - **Murtagh German audiobook:** 652 mp3s (Random House Audio Deutschland, whisper `de`) and the German sidecars of both
      folders held, folders removed, its two Audiobookshelf items (one a July ghost) removed. LL: `hN-yEAAAQBAJ` (de) audio
      blanked and `Skipped`; the English record `FOqzEAAAQBAJ` now wants the audio; the "Murtagh. Deluxe Edition" record
      `3-wFEQAAQBAJ` (`Wanted` since added, never grabbed) is `Skipped` so only one record searches.
    - **Once Upon a Broken Heart epub that was The Ballad of Never After:** Ballad's folder had no epub, so it was re-homed
      there (`op rehome`; Kavita series 1643 now reads it there). Once Upon a Broken Heart's eBook stays linked to its azw3,
      which is book 1 (text checked).
    - **The Ballad of Never After audio:** kept the m4b (AAC 64 kbps, the source bitrate, 54 named chapters, LL links it);
      the single 128 kbps mp3 (a transcode of an Audible aax, same 54 chapters) held as `duplicate` of the folder. The
      Audiobookshelf item reads 9.38 h, 54 chapters, metadata as set above.
    - **Azazel:** audio `Wanted` -> `Skipped` on the Spanish record. LL has no English Azazel record, so nothing is wanted
      (the app row is #715).
  - **~22:07Z, the leftovers are closed** (`f10_lang_wants.py`; LL backup `/config/lazylibrarian.db.pre-f10-langwants-20261005`).
    - **LL records with a foreign `BookLang` still `Wanted`** (12 after Azazel): 11 are real foreign editions (publisher,
      ISBN group and description agree), so their wanted format went `Skipped` (`unqueueBook`): Roverandom (tr), Eragon -
      Die Weisheit des Feuers, Nightflyers - Die Dunkelheit, Bauer Giles von Ham, Der Ritt nach Narnia (de), Leviathan
      falls, Il potere della pace interiore, The Smythe-Smith Quartet (Mondadori) (it), I was born for this, Wild Cards
      Tome 6 (fr), De silmarillion (nl). One tag was wrong: `ESS3mAEACAAJ` *Life, the Universe and Everything* is Pan/Tor
      UK (ISBN 0330508571), so `BookLang` `iw` -> `en` and it stays `Wanted` (twins `RZYXMQAACAAJ` and `1d5JEAfTAKEC` already
      hold the English eBook). No foreign-language record is `Wanted` now.
    - **Where they came from:** all were added by the app's API, not by an LL author or series import. All 12 are
      format-pairing wants (created 07-16 to 07-25; three re-added on 10-04/05 by the #668 re-request), pushed before
      v0.107.3. Their anchors: 4 were July-F10 ghosts (Audiobookshelf items missing since their German or French audio
      went to `quarantine/f10-language/`, still tagged `English`), 6 live Audiobookshelf items with foreign titles, and 2
      Kavita items. The pairing title search then picked foreign Google Books volumes. v0.107.3's guard (#707: it reads
      LL's `BookLang` before `queueBook`) blocks new pushes like these, and v0.107.4 parked the wants in flight. Neither
      writes LL, which is why these stayed `Wanted`.
    - **LL language preference:** `imp_preflang = en, en-GB, eng, English, en-US`, already English-only, so unchanged
      (LL config is live on its PVC, not templated in haynes-ops). It filters author and series imports. `addBook` by id
      only logs a warning, so the app's guard is the gate for API adds. `Unknown` is not in the list, so author imports
      skip blank-language books.
    - **Audiobookshelf ghosts:** `316a94fa` (German Brisingr) and the 16 other July-F10 ghosts were removed (DB only; all
      were missing with their folders in `quarantine/f10-language/`, and no one had progress on them). The library scan
      after that added 0 items, and books-sync tombstoned 17. Still missing and untouched: 15 non-F10 items (11 from
      `quarantine/mam-misfile-2026-09-22/`, 1 from `audit-2026-09-29/`, 3 unplaced).
  - **~23:00Z, final F10 sweep: Audiobookshelf and Kavita** (`f10_sweep_flag.py`, `f10_sweep_fix.py`,
    `f10_sweep_kavita.py`; LL backups `…pre-f10-sweep-20261005` and `…pre-f10-sweep-kavita-20261005`).
    - **Coverage.** All 1,179 Audiobookshelf items and all 1,711 Kavita book series. Cheap signals only: foreign stopwords
      or diacritics in titles, folders and file names; narrators; ID3 album, publisher, language and comment; Kavita's
      language tag and ISBN registration group. Only flagged items were checked by content: whisper on one track per
      tag group, or a text sample. 30 audiobooks flagged, 22 confirmed foreign (8 English: their titles, narrator tags or
      release names misled the flags). 5 Kavita series flagged, 1 confirmed (the Kavita pass found little because the
      language audit above had already judged every non-English tag). Not swept here: eBooks Kavita cannot read (azw3/mobi); swept in the next entry.
    - **Held, 3,743 files (22 GB, `foreign_f10`).**
      - Whole folders (also removed from disk and from Audiobookshelf):
        - German: Roverandom, Bauer Giles von Ham, The Other Emily, The Book of Azrael, These Infinite Threads, Chain
          of Thorns;
        - Swedish: Queen Charlotte, Divergent, Binti 3;
        - French: Katabasis.
      - Foreign copies in folders that keep an English one:
        - German: Outland, Chain of Iron, Ready Player One (three German copies), One Dark Window, Two Twisted Crowns,
          The Big Short, Lady Midnight, Carl's Doomsday Scenario;
        - Swedish single mp3s: Phantoms, Allegiant, Verity;
        - Indonesian m4b: The Girl Who Kicked the Hornet's Nest.
      - Kavita: the German dtv *Solitaire* epub (series 657 keeps the English *Nick and Charlie*).
      - Nobody had progress on any of these.
    - **LazyLibrarian.**
      - Re-wanted, English records with no English copy left: audio for Queen Charlotte, Roverandom, Divergent, The Other
        Emily, These Infinite Threads, Chain of Thorns and Katabasis; the Solitaire eBook. Each grab that delivered the
        foreign edition is blocked by a `Failed` row (rowids 9552-9558).
      - Re-pointed to the English copy left in the folder: Ready Player One (Wil Wheaton m4b), Two Twisted Crowns and
        Verity (m4b).
      - `Skipped`: Bauer Giles von Ham `aBz-CgAAQBAJ` (German record; LL has no English *Farmer Giles of Ham*), and *The
        World of Divergent* `6s_qLDNW0kwC`, which pointed at the Swedish Divergent.
      - No LL record linked Outland, Carl's Doomsday Scenario or Binti 3. The Book of Azrael was already `Wanted`.
    - **Readers.** The 12 mixed Audiobookshelf items were rescanned, set to English metadata (narrator, publisher, title
      where it was the German one) and given chapters rebuilt from the English tracks. Library scans afterwards added
      nothing, and Kavita lists no moved file. The books-sync Job tombstoned the 10 removed items. The app rows for
      Roverandom and Bauer Giles von Ham read as expected: the foreign anchors are parked, and the English Roverandom
      request reconciles through LL.
    - **Seen, not foreign:** a *Missing in Malmö* epub (English) sits in Robert Jordan's *Eye of the World* folder (wrong
      book); the *City of Fallen Angels* pdf's text is font-encoded and could not be sampled.
  - **2026-10-05 ~23:08Z, azw3/mobi coverage** (`f10_mobi_hold.py`; no LL write): all 446 azw3/mobi files under `EBooks` (126
    in folders with no epub/pdf, 320 beside one) read from content (text sample, EXTH language; the 4 Expanse Origins comics by
    eye); 442 English, 2 German held as `foreign_f10` (the cbj mobi + azw3 of *These Infinite Threads*; the English
    HarperCollins epubs stay and LL still links one; purge dry run reads 6,579 files, OK), 2 corrupt (next line).
    Library-scan Job `hnet-f10-mobi-scan-1`.
  - **2026-10-05 ~23:28Z, the 2 corrupt mobis held** (`f10_corrupt_hold.py`; no LL write): *That Hideous Strength* (not a valid
    mobi, the folder's only file) and *Grave Secret* (84% zero bytes; English epubs stay) moved to the holding folder as category
    `corrupt`, which `crossvolume_purge.py` now deletes too (without it the purge refused; dry run reads 6,581 files, OK). LL
    `iLQtvgAACAAJ` already read `Wanted` with no file and `1IiNEAAAQBAJ` links the epub; Kavita reads the epubs only; the
    pairing rows say so (That Hideous Strength eBook `wanted`, audio `landed` on the live Audiobookshelf item). Folders touched.
- **Owed check (p) [CHECKED 2026-10-06: FAILED on Israel Potter, see the top block], after the 2026-10-06 04:54Z backlog run:** the Dead or Alive and Israel Potter eBook grabs are
  English (`select rowid, NZBtitle, Status from wanted where rowid > 9549 and BookID in ('BL6LDQAAQBAJ','mPGNzQEACAAJ')`,
  LL DB `mode=ro`), as is any `FOqzEAAAQBAJ` (Murtagh) audio grab; and the re-pointed or linked records keep their links (no
  `BookFile`/`AudioFile` points at a missing file). No foreign-language grab: every `wanted` row with rowid > 9549 belongs to a
  book whose `BookLang` is English or unknown, and its `NZBtitle` names no foreign edition. The final sweep's eight re-wanted
  records grab English editions, and the blocked releases (rowids 9552-9558) are not grabbed again.

## ▶ 2026-10-04 — v0.105.4 + v0.105.5 live: requests whose LazyLibrarian book is gone settle (#665); LL keeps its books

- **Why (#665):** LazyLibrarian deleted the books the app added. `addBook` never writes the `bookauthors` row that
  `update_totals` counts, so LL's start-up `check_db` removed each author it counted as bookless and its books
  cascaded. 817 open requests sat `wanted`/`grabbed` on ids `getAllBooks` no longer returns; the collection
  force-search kept re-adding and re-searching 16 of those books (276 chains in a week). Evidence and method:
  `.agents/context/2026-10-04-ll-gone-wants.md`; rule: DESIGN-028 amendment 2026-10-04, glossary T-279.
- **LazyLibrarian fix** (haynes-ops #3351, live 03:28Z): `patches/gb.py` (addBook writes `bookauthors`),
  `patches/dbupgrade.py` (`check_db` spares an author that owns a book), and the same guard in `librarysync.py`'s
  remove-mode scan. The restart removed no author; John Grisham (The Firm), the one author the old check would
  have deleted, is still there. All five overlays are pinned to `version-40a389ea`.
- **v0.105.4** (#669, haynes-ops #3355): a pushed want whose id is absent from a non-empty snapshot for 24 h (1 h
  for a collection want) re-keys to LL's one row with the same title and author when that row already tracks the
  format, else settles `missing`. No LL call. Search again re-keys or re-adds a gone book. `addBook` only for a
  book LL lacks, at every push site. First runs: collection 23 settled (04:27Z), pairing 27 re-keyed + 717
  settled (04:32Z), goodreads 48 settled (04:41Z); no `addBook`/`queueBook`/`searchBook` from any of it.
- **v0.105.5** (#670, haynes-ops #3356): the pairing reconcile reads a want's format from its anchor and lands the
  anchor-held format (live anchors only). 05:32Z run: `heldLanded 3`, `pushed 0`, `requeued 0`.
- **After:** gone-and-unsettled requests 817 → 1. Pairing 745 = 27 re-keyed + 717 settled + Rework, whose own
  format was already `missing` and which counted only for a stale held `grabbed` that v0.105.5 landed. Goodreads
  49 = 48 settled + the one left: a request on a removed shelf item (Twisted Love moved from to-read to read; its
  live twin settled); nothing reconciles removed-shelf requests, by design. Prowlarr: zero
  queries in every 10-minute bucket from the deploy to 05:32Z except 04:50-05:10Z (≈1,400), which is LazyLibrarian's
  own scheduled backlog search (`SEARCHALLBOOKS`, 04:54-05:03Z, 226 items). LL's log shows no API-triggered search
  or add since the deploy.
- **Owed check (a) below, observed:** that scheduled search was the first category-only daily search (it moved
  from about 04:20Z because the 03:28Z restart reset LL's scheduler): about 1,400 queries, against 4,671 the day
  before. It still needs the 07:00Z 3-hour reading if the exact window matters.
- **Open, needs an owner decision:** #668, whether and how fast to re-acquire the ~790 requests settled `missing`
  (a person's Search again does it one at a time now).

## ▶ 2026-10-04 — v0.105.3 live: pairing uses the book a Kavita series holds (#661); one check owed

- **v0.105.3** (#664, closes #661) deployed by haynes-ops #3340: 3/3 pods, `/api/health` ok. A Kavita
  `books_items` row is a series, and `format-pairing` keyed its matcher and wants on the series name, so a one-book
  series resolved to a box set. The books-sync now mirrors each Kavita book series' held books in
  `attrs.heldBooks` (`/api/Series/volumes`, change-gated; backfilled by a manual books-sync job at 01:43Z, 1,691
  series in about 12 s), and `pairingIdentity` makes the anchor that book. A series holding several books gets no
  want (an unpushed one is parked `multi_book`). The D-04 re-vanish now fires only for a pair that dropped that run:
  it was resetting 312 held wants a run and the mint pushed nothing. DESIGN-024 D-03 and DESIGN-036 amendments,
  glossary T-278 Held Book.
- **First pass (02:32Z):** pairs 628 → 656, `revived 4` (was 312), `attempted 29, pushed 11` (was 0),
  `skippedUnknownHeld 0`, 3 multi-book wants parked.
- **Repair** (`.agents/context/2026-10-04-pairing-held-book-repair.md`, old values and method there): the park
  lifted on the six wants this defect caused. Fire & Blood and SSN re-resolved to the single books (both audiobooks
  already held, `landed`); Jack Ryan re-parked `multi_book`. Six pushed wants that pointed at an audiobook their
  anchor does not hold were parked; one LL audiobook set Skipped (Secretos en Londres, a Spanish edition), the
  others stay Wanted for wants that hold them.
- **Filed:** haynesnetwork #665 — most open requests point at LazyLibrarian ids `getAllBooks` does not return
  (748 of 966 open pairing wants), so their reconciles never settle them.

**Owed check (e), after the Google Books quota day rolls (about 07:00Z 2026-10-04):** the three repaired wants still
waiting on a resolve must name their held book and point at it, never a box set. In an app pod, with the `q`
helper from the 2026-10-03 (late) entry below:

```bash
q "select left(id::text,8) id, title, author, ll_book_id, unroutable_reason, audio_status, updated_at from book_requests where id::text like any(array['4c3d07f2%','328548eb%','24e155f8%'])"
```

Expect titles `The Tales of Beedle the Bard`, `Murtagh` (author Christopher Paolini), `The Lays of Beleriand`, each
with an `ll_book_id` once the pairing budget allows. The ids must not be Xtr3yQEACAAJ (Hogwarts Library box set),
CyAJMAEACAAJ (The Inheritance Cycle box set) or 2MFMAAAACAAJ (The Complete History of Middle-Earth). If one is, park
it again (`unroutable_reason='wrong_volume'`, id cleared) and reopen #661. Check the LL title with `cmd=getAllBooks`
(`BookID`, `BookName`).

**(e) checked 2026-10-04 23:55Z: no box set; one want still unresolved.** Beedle the Bard → `T5AJtgEACAAJ` (LL "The Tales
of Beedle the Bard", audio landed); The Lays of Beleriand → `KKxagxSj6jkC` (LL "The Lays of Beleriand", audio
`wanted`). Murtagh still has a NULL id (audio `grabbed`, not parked): the pairing budget has not reached it, and
Libretto's Google Books key went back to quota 429 at 19:27Z and stayed there (shared key, #674). Recheck Murtagh
after the 2026-10-05 07:00Z quota reset; none of the three box-set ids appears anywhere in `book_requests`.

**(e) rechecked 2026-10-05 12:10Z: no box set; Murtagh still NULL.** Beedle the Bard → `T5AJtgEACAAJ` (audio `landed`); The Lays of
Beleriand → `KKxagxSj6jkC` (audio `wanted`); Murtagh (`328548eb`) NULL id, not parked, audio `grabbed`. Reason: the format-pairing
mint tries at most 100 wants an hour and 77-94 are unmintable each run, and Google Books went `kind: minute` quota at 10:33Z and 11:32Z
(`skippedQuota 187`), so the budget has not reached it. None of Xtr3yQEACAAJ, CyAJMAEACAAJ, 2MFMAAAACAAJ or wnVOEAAAQBAJ appears in
`book_requests`. Recheck Murtagh once the mint budget gets through the backlog.

## ▶ 2026-10-03 (late) — v0.105.2 + Libretto sha-3309ff2 live; LL bundle rows repaired; four checks owed

- **v0.105.2** (#657 janitor `waiting` verdict, #658 Google Books omnibus guard, #659 Trash batch-read race, #660 a
  parked pairing want stays parked) deployed by haynes-ops #3333: 3/3 pods on v0.105.2, no restarts, no migrations,
  `/api/health` 200 in-pod and at haynesnetwork.haynesops.com. The release PR's e2e passed (incl. `trash.spec`).
- **Libretto `sha-3309ff2`** (libretto #17, the same omnibus guard in its resolve broker) by haynes-ops #3331, pod
  ready. Its shared Google Books key was out of quota at deploy (`reason: quota_exhausted`), so no live resolve has
  exercised the guard yet (owed check (d)).
- **#660 (DESIGN-036 amendment):** `format-pairing` never read `unroutable_reason`, so parking a pairing want did
  nothing: the mint re-resolved the cleared id and the Skipped sweep re-queued and re-searched the Skipped bundle.
- **Bundle audit:** 2 wants repointed to the single volume, 20 parked `wrong_volume` (22 with Odd Interlude), 21 LL
  bundle formats set Skipped (2 on orphan rows with no want). Wants whose own title names the bundle were left alone,
  except recipe members that duplicate held single volumes: the Dark Artifices Complete Collection (all three
  audiobooks are held) and Shatter Me Series: 1-5 were parked, reversing the earlier repair's choice for the Dark
  Artifices. Every old value and the method: `.agents/context/2026-10-03-bundle-audit.md`. Follow-ups that need a
  decision: haynesnetwork #661 (a Kavita anchor pairs on its series name), libretto #18 (recipes list box sets
  next to their members).
- **Next-pass check (00:27Z collections, 00:32Z format-pairing on v0.105.2):** none of the 19 bundle rows repaired by
  then (the Dark Artifices came after) nor the two Odd Thomas bundles reads Wanted; all parked wants kept a NULL id
  (the collection pass got `quota_exhausted`); no want points at a repaired bundle. The one requeue was the repointed Red Queen Novella #1 →
  Queen Song audiobook (`Skipped` → `Wanted`, searched 00:32:03Z), the right book. The ReDawn collection want was
  dropped at 23:27Z as a duplicate of the pairing want on the same LL id and re-minted at 00:28Z with a NULL id; it
  should resolve to ReDawn (ISBN 0593566629, yo5CEAAAQBAJ) and drop again. Watch it in (d).

**Owed checks** (SQL runs in an app pod; `ls /app/node_modules/.pnpm | grep ^pg@` if the path moved):

```bash
P=$(kubectl -n frontend get pods -l app.kubernetes.io/name=haynesnetwork,app.kubernetes.io/controller=main -o jsonpath='{.items[0].metadata.name}')
q() { kubectl -n frontend exec -i "$P" -c app -- node -e 'const {Client}=require("/app/node_modules/.pnpm/pg@8.22.0/node_modules/pg");(async()=>{const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();for(const r of (await c.query(process.argv[1])).rows)console.log(JSON.stringify(r));await c.end()})()' "$1"; }
```

- **(a) LazyLibrarian's first category-only daily search** (haynes-ops #3328), about 04:20Z 2026-10-04: should send
  about 1,270 Prowlarr queries. Prometheus (Grafana datasource `prometheus`), instant at 2026-10-04T07:00:00Z:
  `sum(increase(prowlarr_indexer_queries_total[3h]))`. The same window on 2026-10-03 read **4,671**; the 01:00-04:00Z
  background is about 215, so expect roughly 1,300-1,500. Per indexer: `sum by (indexer) (increase(prowlarr_indexer_queries_total[3h]))`.
  **Checked 2026-10-04 23:55Z: passed.** The 3 h reading at 07:00Z is **1,349** (4,671 the day before).
- **(b) The first live janitor failed-download retry with Redownload off:** unchanged, see the Loki query and
  OPS-018 §3 in the 2026-10-03 (evening) entry below.
  **Checked 2026-10-04 23:55Z: still waiting.** The only `queue-cleanup failed downloads` line in the last 48 h is
  the 2026-10-03 21:25Z Radarr one (`failures 1`, `arrRetries true`, `searched 0`), written before Redownload went off at
  21:25:26Z. No Sonarr or Radarr failure has been seen since.
- **(c) DONE 2026-10-05: The Trash sweep after movie batch `342c0f9c-c8dc-444c-8503-289b1ebfc6b2` expires** (2026-10-05T03:17:10Z =
  2026-10-04 23:17 EDT). 50 items. Expect **44 deleted**, not 45-46: two items hold open save intents (How Stella Got
  Her Groove Back, and 101 Dalmatians, a batch save at 2026-10-03T04:02Z), and four are Age Guard keeps (Troll, The
  Babysitter: Killer Queen, Ponyboi, Fool's Gold, `keep_reason='recently_added'`). Any other keep must carry a reason.
  ```bash
  q "select count(*) filter (where deleted_at is not null) deleted, count(*) filter (where deleted_at is null) kept from trash_batch_items where batch_id = '342c0f9c-c8dc-444c-8503-289b1ebfc6b2'"
  q "select title, keep_reason, saved_at is not null as saved from trash_batch_items where batch_id = '342c0f9c-c8dc-444c-8503-289b1ebfc6b2' and deleted_at is null order by title"
  ```
  **Checked 2026-10-05: passed, 42 deleted and 8 kept, not 44 and 6; both extra keeps are explained.** The
  `trash-batch-sweep` job ran 03:45Z (deletes 03:45:23-03:46:08Z). The expected six held: 101 Dalmatians and How Stella
  Got Her Groove Back (saved), Troll, The Babysitter: Killer Queen, Ponyboi and Fool's Gold (`recently_added`). Extra:
  Army of the Dead (saved 2026-10-05T01:26Z, after the expectation was written; an open save intent) and The Specials
  (`release_unrecorded`, the designed keep when a release cannot be recorded, DESIGN-052 D-11). Every keep without a
  save carries a `keep_reason`.
- **(d) The omnibus guard on a live resolve,** after the Google Books quota resets (about 07:00Z 2026-10-04). The
  hourly collection pass (`haynesnetwork-sync-books-collections`, :27) re-resolves the parked collection wants (Odd
  Interlude #1/#2, Silo Stories, Shatter Me Series: 1-5, two Dark Artifices Complete Collection) through Libretto. A
  parked want is never searched whatever it resolves to, but Odd Interlude and Silo Stories must not come back as a
  bundle; Shatter Me and the Dark Artifices will, by ISBN, and that is expected. The unparked ReDawn want
  (`isbn:9780593566626`) must resolve to yo5CEAAAQBAJ or nothing, never wnVOEAAAQBAJ (Skyward Flight. The Collection):
  the find-missing cron would search that.
  Parked pairing wants must keep a NULL id (#660). Neither kind is ever searched while parked.
  ```bash
  q "select origin, title, ll_book_id, updated_at from book_requests where unroutable_reason = 'wrong_volume' order by origin, title"
  ```
  Look each non-null id up in LazyLibrarian (comma-separated BookIDs). For Odd Interlude, Silo Stories or ReDawn a
  bundle means the Libretto guard missed. All 21 Skipped bundle formats (list in the context note) must still read
  Skipped; pass their BookIDs the same way.
  **Checked 2026-10-04 23:55Z: no violation, but the guard has not yet been exercised by a successful resolve.**
  Quota reset worked (the 07:27Z pass resolved 8 wants), but Odd Interlude #1/#2 got Google 503s at 08:27, 10:27 and
  18:27Z, then Libretto's key hit 429 again from 19:27Z. Odd Interlude #1/#2 and Silo Stories read `wrong_volume`, NULL id;
  all 13 parked pairing wants read NULL id (0 of `wrong_volume` rows carry an id); the ReDawn collection want
  (`e8e8edf2`, unparked) still has a NULL id (46 unparked collection wants wait on a resolve); the pairing ReDawn want holds
  `yo5CEAAAQBAJ`, never `wnVOEAAAQBAJ`. All 21 Skipped bundle formats (20 books) still read Skipped in LL. The three
  Shatter Me / Dark Artifices collection wants (`378b62d6`, `159547b2`, `83cfec28`) no longer exist (dropped by a
  collection pass; their LL bundles read Skipped). Recheck the guard with a real resolve after the 2026-10-05 07:00Z
  quota reset.
  **(d) rechecked 2026-10-05 12:10Z: no violation, but no want has yet been seen resolving to a bundle or to ReDawn.** The `e8e8edf2` ReDawn collection want
  still has a NULL id (unparked; the 11:27Z pass left it NULL), the pairing ReDawn want `46120a3e` holds `yo5CEAAAQBAJ`, and no
  `book_requests` row carries `wnVOEAAAQBAJ`. Odd Interlude #1/#2 and Silo Stories read `wrong_volume` with NULL ids (11:27Z); all 14
  `wrong_volume` rows (3 collection, 11 pairing) have a NULL id. All 21 Skipped bundle formats read Skipped in LL (20 books; the
  four "eBook stays Open" books keep only their audiobook Skipped). Hourly collection passes 08:27-11:28Z all log `resolved 6, reused 204,
  minted 0, unreachable false`, yet those wants stay NULL; the guard is exercised only when one of them resolves.
  ```bash
  kubectl -n frontend exec -i "$P" -c app -- node -e '(async()=>{const r=await (await fetch(`http://lazylibrarian.downloads.svc.cluster.local:5299/api?apikey=${process.env.LAZYLIBRARIAN_API_KEY}&cmd=getAllBooks`)).json();for(const b of (Array.isArray(r)?r:r.data))if(process.argv[1].split(",").includes(String(b.BookID)))console.log(b.BookID,b.BookName,b.Status,b.AudioStatus)})()' "<id>,<id>"
  ```

## ▶ 2026-10-03 (evening) — v0.105.0 and v0.105.1 live; the post-deploy steps are done

- **v0.105.0** (age guard #641 / migration 0086, title exclusions #643 / 0087, janitor retry #647, plus #640, #645,
  #648, #649) deployed by haynes-ops #3326; **v0.105.1** (#650 Expedite and pending walls honor the Age Guard, #651 a
  Fix makes one search, #652 durable Trash saves / ADR-099 / 0088) by haynes-ops #3327. 3/3 pods on v0.105.1, no
  restarts, 88 migrations applied, `/api/health` 200.
- **Age Guard prerequisite (DESIGN-052 D-26):** a manual plex-match run stamped every row
  (`plex_added_at` null: 0 of 16,817). A read query with D-26's rules over the open movie batch (expires 2026-10-04
  23:17 EDT) gives exactly four `recent`: Troll, The Babysitter: Killer Queen, Ponyboi, Fool's Gold; 46 `clear`.
- **Title-exclusion backfill (D-28):** done, totals in the ADR-097 entry below.
- **Redownload off (OPS-018 §2):** Sonarr and Radarr `autoRedownloadFailed` true → false at 21:25:26Z, right after
  the 21:25 janitor run (the rest of each config object unchanged; Lidarr still true). The 21:25 run (Redownload still
  on) recorded one Radarr failure with `arrRetries: true`, `searched: 0`; Radarr's own redownload re-grabbed and
  imported it. The 22:25 run had no new Sonarr/Radarr failure, so it read nothing and logged no
  `failed downloads` line (the setting is read only when there is a fresh failure).
  **Owed:** check the first real retry after a natural failure: Loki
  `{namespace="frontend", app="haynesnetwork"} |= "queue-cleanup failed downloads"` must show `"arrRetries":false`
  and `searched` ≤ the failures; the retry row (OPS-018 §3 SQL) is `blocklisted_searched` / `done`, at most one per
  title per run. Record it in PLAN-065's ladder log.
- **Durable saves (ADR-099):** every open save intent is stamped confirmed by 0088 (130 of 130, 0 pending). The 22:15
  incremental run's keeper relink stage logged `scanned: 1, failed: 0`; it printed no `trash save keeper` line,
  which it does only when a save is pending or a poster was tidied. How Stella Got Her Groove Back (Maintainerr
  9565) is still `saved` in the open batch, its intent is open, and Maintainerr holds its global exclusion
  (`ruleGroupId: null`).
- **Fix with Redownload off (DESIGN-005 D-25):** with `autoRedownloadFailed` false, `arrSearchesAfterMarkFailed`
  returns false, so a Sonarr/Radarr Fix sends its own one search (covered by `fix.test.ts`). Verified by reading
  the code; no Fix has run since 2026-07-29.
- **e2e:** the v0.105.1 release PR's advisory e2e failed in `trash.spec` (Green-light stayed on "Admin review").
  The same code passed e2e on both main pushes. Tracked as issue #654.

## ▶ 2026-10-03 — Janitor: one search budget per title; the failed-download retry (ADR-098)

**Owner ruling (2026-10-03, "App retries, capped"):** hitting an indexer twice for the same thing is very bad. Sonarr's
and Radarr's own Redownload Failed goes off; the janitor is the only retrier, once per failed download, at most two
tries per title in any 30 days, hourly. Evidence: the 2026-10-02 Paw Patrol run (DESIGN-046 D-23).

- **PR #647 (DESIGN-046 D-23 + D-24, ADR-098, OPS-018):** the loop guard covers
  `bad_release` on all three *arrs, with one budget across every janitor search; one search per target per run; the
  queue path never searches a download the *arr failed itself; the failed-download retry on Sonarr and Radarr rides
  their `bad_release` cells (no new cell, no migration, ladder stays L2).
- **Done 2026-10-03 (v0.105.0):** Redownload turned off in Sonarr and Radarr at 21:25:26Z, 19 s after the 21:25 janitor
  run finished (OPS-018 §2; Lidarr left on). Logged in PLAN-065's ladder log.
- **Q-08 answered (owner, "Reset after 30 days"):** two tries per title in any rolling 30 days, every loop guard (D-23
  rule 7). Issue #646 (a Fix searched twice) is closed by DESIGN-005 D-25: a Fix reads Redownload Failed and
  searches only when the *arr will not.

## ▶ 2026-10-03 — Trash-deleted titles are excluded from automation (ADR-097)

**Owner rulings (2026-10-03):** "Block automation only": a title deleted through Trash must never be re-added by
Kometa or an import list; a person's Seerr request still can, and the Release Block still stops the exact release.
Backfill approved. The 29 Kometa re-adds and 3 Seerr re-requests already back are **kept** as fresh downloads, with
no special Trash handling.

- **Built (feat/trash-title-exclusions):** the app's own single writer `ensureTitleExclusions` puts each title on
  Radarr's (tmdb id) or Sonarr's (tvdb id) import-list exclusion list, read back and audited
  (`trash_title_exclusions`, migration 0087), after identity and before Phase A of every Trash delete; a failure
  pauses the sweep (`release_block` / `exclusion`) and nothing is deleted. ADR-097, DESIGN-052 D-27 / D-28, PRD R-260.
- **Backfill done 2026-10-03 on v0.105.0** (DESIGN-052 D-28, OPS-017 §7): the dry run matched the PR's counts exactly
  (Radarr 443 / 33 present / 86 already excluded / 324 to exclude; Sonarr 13 to exclude), `--apply` wrote **324 Radarr
  + 13 Sonarr**, 0 failures. Read back: Radarr's exclusion list 88 → 412, Sonarr's 55 → 68, `trash_title_exclusions`
  337 rows (`origin = 'backfill'`); a second dry run shows 0 to exclude on both.

## ▶ 2026-09-29 (later) — Queue janitor at L2 and suite-wide (v0.104.1); LazyLibrarian library repaired

**Owner direction (2026-09-29):** no waiting on self-imposed calendars; promote on evidence the same day; the
janitor must cover the whole download suite; monitor for loops; decide reversible calls without asking him.

- **Janitor (ADR-083/094/095, DESIGN-046 D-11..D-22, PLAN-065):** the *arr family is at **L2** (all nine
  Sonarr/Radarr/Lidarr cells enforce, #618) plus Lidarr **`manual_match` enforce** (#617, ADR-094: the failing
  release NAME goes into a janitor-managed Lidarr release profile before the remove, because Lidarr's blocklist
  only blocks one posting; loop guard `skipped_loop`, `loop_detected` once per new loop #622). **LazyLibrarian and
  Kapowarr** are janitor instances (#620, ADR-095, own per-family ladder): `retry_import`, `bad_release` (both),
  `leftover` enforce (file-level equivalence rail D-22, #628); `fail_loop` / `unknown` report-only; qBittorrent/MAM
  always `skipped_seeding`. The queue-cleanup CronJob mounts the books library (ro) and LL downloads (rw) as uid 1000
  (haynes-ops #3269). Leftover drains about 10 folders a run (569 left at 16:25). Next: L3 wording (#583 item 2, the
  SABnzbd 60-entry history window) with Sonarr's #597.
- **Lidarr:** REETKEVER rejected (release profile id 1, API-made); hand sweeps cleared about 180 stuck or hidden
  records and re-searched their albums (#610 closed; #583 comments).
- **LazyLibrarian:** Activity reads `getHistory` (#616, closed #562; the indexer apikey is stripped). About 530 GB of
  failed or processed SABnzbd leftovers deleted. Fail loops 60 → 12 (D-21: 127 already-held formats set Skipped;
  `reject_words` += `mp4`, `und` removed; details in `.agents/context/2026-09-29-ll-fail-loops.md`). `addBook`
  race fixed (#626). **Library scan bug** (`librarysync.py` carries the previous file's book id): patched in place
  by haynes-ops #3273 (pinned to image `version-40a389ea`; re-check on every LL image bump), 1,274 bad sidecars and
  56 wrong rows repaired, wrong-volume books fixed (Wild Cards I, The Last Olympian, the German Chroniken der
  Unterwelt set, His Dark Materials). **#631 is closed** (context file section 9): 12 of the 13 `.ll_ignore` eBook
  folders resolved (8 new rows, 2 linked to existing rows, 2 duplicates quarantined; the Hogwarts guide stays ignored
  because Google Books has no volume for it), the multi-release audiobooks sorted (Graphic Audio A Court of Mist and Fury
  kept as its own item), Midnight Sun relinked. The upstream report is unfiled (pod cannot reach gitlab.com): #637.
- **ytdrivarr:** Peloton and YouTube Music flow; **YouTube's cookies lapsed** (about 8k "confirm your age" errors
  a day). It needs the owner's Google login; he will open a session for it. Stale failed Jobs were deleted.
- **CI:** the embedded-Postgres port race behind the flaky `test` check is fixed (#634).
- **Owner-held:** haynes-ops #3274 (dev-env CLAUDE.md draft; merging bounces the pod).

## ▶ 2026-09-29 — PLAN-072 close-out vetted; janitor L2 prerequisites met (pack fix, Q-01), v0.102.0 live; Lidarr cleanup

A coordinator vetted the watchlist-protection close-out. Live on v0.101.2: 97 registry runs in 24 h all ok (one
plex.tv 503 failed closed and cleared), every hourly sweep complete, the sweep gate verified. PR #607 recorded the
missing S5 entry (Q-10: Seerr default quotas are unlimited), the S7 cost measurement (Q-04: 437 Radarr terms add
about 18% to the decision phase, about 2 s per RSS pass at the 3,000 cap, so the cap stays), and the C-19 evidence
(15 Radarr grabs after the seed). **Owner ruling (Q-07 / PRD Q-16): keep the 365-day Release Block term life.**
The haynesnetwork MCP watchlist tools passed a live round trip (add, remove, undo on titles already on Plex).

**Queue janitor:** PR #608 fixed issue #583 item 1 (DESIGN-046 D-11, migration 0082): one action per download id,
siblings `covered`, a mixed-class pack gets `skipped_mixed`, a 404 is `skipped_gone`; a `bad_release` pack searches
all its episodes and retry escalation counts runs. **Next rung:** L1 → L2 needs 7 days with zero bad deletions
(earliest 2026-10-02) and the Q-01 Lidarr classification (an agent decision from census data, DESIGN-046 Q-01).
PLAN-065 has the ladder log.

**Later the same day:** #608 shipped as **v0.101.3** (haynes-ops #3254; migration 0082). **Q-01 answered** (PR #611,
DESIGN-046 D-12; migration 0083): Lidarr's match rejections are a new report-only class `manual_match` (53 on the
first v0.102.0 run), "No files found" and "Not an upgrade" stay `unknown`, nothing moves into an acting class;
shipped as **v0.102.0** (haynes-ops #3263). So the only L2 gate left is the calendar (7 clean days, earliest
2026-10-02). Owner rulings on Lidarr (issue #610, closed): a Lidarr release profile (id 1, API-made; Lidarr's
profiles are not in git) rejects the uploader `REETKEVER` (unimportable `.wvp` / one-file-per-side vinyl rips); every
REETKEVER rip and the three junk records were removed and their albums re-searched. A one-off sweep cleared 90
never-imported SABnzbd `lidarr` entries hidden beyond Lidarr's 60-entry history window and re-searched 85 albums (78
grabbed, 41 imported at once). The window slides back as leftovers accumulate (15 hidden again right after); that
structural problem is issue #583 item 2 (with Sonarr's #597), still open.

## ▶ 2026-09-28 — Watchlist protection DONE (PLAN-072 completed; issue #576 closed)

ADR-093 / DESIGN-052 are Accepted and live (v0.101.x). No Trash sweep deletes a title on any readable watchlist (42
accounts rostered every 15 minutes; the 3 managed Home users stay unread by the owner's ruling, and he is moving
them to their own linked accounts, which the roster picks up automatically). Every deleted release is recorded and
blocked in a managed Radarr/Sonarr release profile before the delete (437 / 64 terms after the S8 seed; 47 old
movies and 6 series stay unblockable, ADR-093 C-21). Seerr watchlist sync is on for all 18 Seerr Plex users (a new
Seerr user is enrolled within 15 minutes of first signing in). Babygirl, Another Simple Favor and Terrifier were
re-requested and each grabbed a release outside its blocked terms. Runbook: OPS-017. The six S0 interim Saves were removed on the owner's ruling
("Remove the Saves"); the guard keeps them while they are on a watchlist. The plan is `.agents/plans/completed/072-watchlist-protection.md`.

## ▶ 2026-09-27 — Watchlist protection (PLAN-072): S4 deployed, S6 (a)..(g) passed live on v0.101.0; the release-block term fix is a PR; S6(h) and the resume wait

**Where it stands:** v0.101.0 runs (haynes-ops #3223 merged 2026-09-27T01:18Z): the `sync-watchlist-registry`
CronJob reads every 15 minutes, the sweep CronJob is `suspend: true` in git and `TRASH_WEB_DELETES_HELD=true` holds
Expedite and Expire now. **S6 (a)..(g) passed** read-only (PLAN-072 log, 2026-09-27): 42 accounts equal plex.tv's
roster; the gate verifies; the pool (164 movies, TV 0) holds no listed title and a dry-run guardian keeps none; every
Seerr source equals a direct read (Q-03); the Maintainerr flags and audit are safe. **S6(e) found one defect:** 345 of
19,434 Sonarr ledger names and 3 of 1,159 Radarr names keep an apostrophe, an accent or `&`, and their D-12 terms
matched them only folded, which Sonarr and Radarr (testing the raw title) would not block. **Fix:** DESIGN-052 D-25dd,
PR #599 (an apostrophe inside a word is an optional separator, an accented letter an alternation, an inner `and`
optional; `foldOnly` 348 → 0 over the ledger, shapes unchanged; tests from real ledger names; its review, D-25di:
`´` is an apostrophe to the fold too, `İ` is written, one disagreeing word falls back alone, and the double-escaped
`&amp;` / `&#39;` spellings match the plain ones). Once a record holds such a term, never roll back to v0.101.0
(its writer refuses the new terms; PLAN-072 Rollback step 4). The same PR records S6 in PLAN-072, answers DESIGN-052
Q-01 (owner: leave managed users out, D-25de), Q-03, Q-05 and Q-12 (Q-13 not asked: 2 of 164 kept, D-25df), corrects
D-25q's split to 21 / 21 (D-25dg) and adds ADR-093 C-22 (a renamed-only term blocks about 92% of real names, D-25dh).

**Next, in order:** (1) merge that PR, release it (release-please), deploy the image through haynes-ops; it must be
live before S8 (the seed derives terms from the ledger's names) and should be before S7. (2) S6(h): after
2026-09-28T01:22Z, line a day of registry runs up with Seerr's `Failed to retrieve watchlist items` lines (none since
the registry started). (3) S0's final cross-check of batch `08576e59` (expires 2026-09-27T06:17Z, 45 pending, then
waits in `leaving_soon` while the sweep is suspended) in the 1 to 2 hours before (4) the resume PR in haynes-ops (the sweep
`suspend: false`, `TRASH_WEB_DELETES_HELD` removed; never `kubectl`). Then S7 (the first guarded sweep), S8 (seed),
S9 (Seerr enable; one enrollment row per Seerr Plex user, 17 today), S10, S11. Interim Saves (S0): Trap, Death of a
Unicorn, The Legend of Ochi (batch Saves) and Summer of 69, Influencers, The Alto Knights (pool Saves, 16:33Z on
2026-09-26) are all Saved; S11 asks the owner whether they stay.

## ▶ 2026-09-26 — Watchlists protect titles from Trash (issue #576): S2 merged (PR #595) and released as v0.101.0; S4 deploy is haynes-ops #3223, the sweep suspended in git; interim Saves by hand

Three owner rulings on 2026-09-26 (issue #576, and on his phone): **no Trash deletion of a title on anybody's Plex
watchlist** ("across the server": 42 accounts; HaynesOps and HaynesTower serve the same files); **re-requests of
deleted titles are wanted but must not re-fetch the deleted release** ("the same title, different index"); and
**"Everyone's watchlist requests"** (Seerr watchlist sync on for all 16 Seerr users). Research (four read-only
tracks, per-claim skeptics, a critic): `.agents/context/2026-09-26-watchlist-trash-protection-research.md`. Found:
three titles were deleted while on a watchlist (Babygirl, Another Simple Favor, Terrifier); Maintainerr's "Is
Watchlisted" rule sees only 4 of 42 accounts; community.plex.tv reads 39 accounts but returns hidden lists as empty;
Seerr's per-user route sees private lists for its 16 users; no release memory survives a delete, the first search
after a re-add grabs the same release within seconds, and a Radarr/Sonarr release profile is the only lever that
blocks it before any fetch; the Arm/Disarm toggle would silently turn off `listExclusions`/`forceSeerr`.

**Design (docs PR #594, merged after an Opus design review ruled into DESIGN-052 D-24):** ADR-093 (supersedes in part ADR-073 C-01, ADR-084 D-1/E-1, ADR-092 C-03/C-04;
amends hard rule 4 with the Release Block), DESIGN-052 (the Watchlist Registry, a new `watchlist-registry` sync mode
every 15 minutes plus an inline refresh before a sweep; the fail-closed Registry Gate: a registry read within 30
minutes and no readable account unread for 24 hours; the `watchlisted` keep at proposal and in the shared guardian;
the Deleted-Release Record and one app-owned release profile per *arr written and read back before each Maintainerr
handle; the Arm/Disarm fix and a grown safety audit; Seerr enrollment behind an audited setting, enroll once),
PLAN-072, PRD R-255..R-259 / US-16 / AC-33..AC-37 / Q-15..Q-16, glossary T-261..T-266, DDD-002 BC-03 notes,
migration **0081**. The review's load-bearing rulings: Seerr answers a failed plex.tv read as HTTP 200 with an empty
list, so its answers are classified by content and an empty answer after a list with titles is a failed read (the
same for a community list that turns hidden); registry state is per account **and source**; a record turns active
only after the *arr confirms the delete; an item whose release cannot be recorded is kept; the seed adds a bulk
legacy-SAB source (ADR-093 C-21 records the ~43 deletions nothing identifies); the sweep pauses cleanly and pages
after 6 hours; E-4/E-5 of ADR-084 are delivered (DESIGN-052 D-23).

**Interim (PLAN-072 S0, standing until the guard is live):** Trap, Death of a Unicorn and The Legend of Ochi (open
movie batch `08576e59`, sweep about 2026-09-27T06:45Z) were Saved at about 15:15Z (`setBatchItemSaved`, actor null).
**Next deadline:** the movie batch that forms after that sweep may draw Summer of 69, Influencers and The Alto
Knights (friend-watchlisted), sweep about 2026-10-04; S0 says to cross-check every new batch against all readable
watchlists and Save matches until S7, with a final check 1 to 2 hours before each sweep.

**Build (PLAN-072 S2, PR #595, branch `feat/watchlist-protection`):** migration 0081 and every D-05 table; the
Watchlist Registry and its `watchlist-registry` mode; the Registry Gate and typed snapshot with the D-19 overlay; the
proposal and deletion guard (`watchlisted`, `ruleEvaluationFailed`); the Deleted-Release Record, the D-12 terms and the
Release Block writer; the two-phase sweep and Expedite (identity, record, profile write and read-back, claim, handle,
settle by the *arr's own answer); the seed (`release-block-seed.ts`, plus the read-only `--pool` report for S6(e));
the Arm/Disarm fix and grown invariant; Seerr enrollment, off (`seerr-watchlist.ts`); the D-10 surfaces and the D-23
counts; CLAUDE.md hard rule 4. Rulings in DESIGN-052 D-25 (D-25ax..D-25bm are the Opus code review's,
D-25bn..D-25bz its second pass's, D-25ca..D-25cq its third's and D-25cr..D-25da its fourth's, each with a test that
fails without it; the second
pass added the hourly Release Block upkeep in the sweep job, a pending Seerr enrollment row via a `confirmed_at` column
in 0081, and per-name terms for a movie's exact fallback; the third added **`TRASH_WEB_DELETES_HELD`** (the web pod
env that holds Expedite and Expire now with the suspended sweep from S4 until S6, and in the rollback), the upkeep's
profile drift check also run by the registry CronJob, `movies_before` / `tv_before` on the enrollment rows (0081; a
rollback restores them), and the overlay's unknown-outcome adds and undone removes; the fourth keeps a disk-imported
title's widened year window off a namesake's year (The Killer 2024 / 2023; S6(e)'s `--pool` report counts
`namesakeNarrowed`), gives the `--manual` Terrifier term Radarr's 2018, and forbids the older image's Rules-tab
Arm/Disarm in the rollback). Runbook: `docs/ops/017-watchlist-protection.md` (OPS-017, Active from S4).
**Where it stands:** S2 merged (PR #595); S3 released v0.101.0 (release PR #587; image and cosign `.sig` in GHCR).
**Next:** S4 deploy, haynes-ops #3223 (image tag, the `sync-watchlist-registry` CronJob with `backoffLimit: 0`, the
Loki alerts linking OPS-017, `TRASH_WEB_DELETES_HELD: "true"` on the web pod and `suspend: true` on
`sync-trash-batch-sweep`), holding every deletion until S6 passes; S6's resume is one haynes-ops PR that sets the
sweep's `suspend: false` and removes the env. **Every CronJob suspend and resume in the rollout goes through
haynes-ops git, never `kubectl`**: the chart renders `suspend` on every CronJob, so a Helm upgrade puts a hand-set
value back (DESIGN-052 D-25db; PLAN-072 S4, S6 and Rollback; OPS-017 §1, §8). Rollout order is binding: deploy with the sweep CronJob suspended until the read-only
checks (S6) pass, then the guard + Release Block verified on a live sweep, then seed the block (ledger + bulk legacy
SAB + the three titles), then the Seerr enable (preflight: Seerr's anime tags, a join of everyone's newest titles
against unblocked deletions; one user, then all), then re-request the three titles. S6a asks the owner PRD Q-15
(managed-user switch).

## ▶ 2026-09-26 — Plex watchlist tools LIVE (v0.100.0): the hop and the Movie Room agent verified; two owner steps left

Owner request 2026-09-25: the agents (ChatGPT, the Movie Room voice agent, dev-env) should add and remove
titles on his Plex watchlist; ChatGPT had asked for `list_watchlist`, `set_watchlist` and `onWatchlist`
in `watch_status`. Research + live probes: `.agents/context/2026-09-25-plex-agent-interactions-research.md`
(plex.tv discover add/remove/match/userState verified from a web pod; one add/remove round trip on The
Matrix, watchlist restored). **Seerr auto-requests the owner's watchlist** (every 3 min, 20 newest,
auto-approved), so an add of a title not on Plex downloads it; owner ruling on his phone: **"Add it, say
it downloads"** (settles PRD Q-13). Docs: **ADR-092** (supersedes ADR-087 C-07's 3 KB cap → 4 KB and
ADR-088 C-03 in part), **DESIGN-051**, **PLAN-071**, PRD R-252..R-253 / US-15 / AC-29..AC-31, glossary
T-260. Follow-ups ranked in the research note §5 (play in the Movie Room needs HA's Plex integration,
which does not exist today; ratings as a taste signal; Continue Watching hygiene; household
watchlists). Issue **#576**: Seerr re-requests a Trashed title still among the owner's 20 newest
watchlist titles (low exposure, needs a decision).

**Status (2026-09-26):** live as **v0.100.0** (#580 → release #582 → haynes-ops **#3205**, migration 0080).
PR #580 went through nine review passes (49 skeptic-verified findings in passes 2–9, plus the first pass's A/B
findings; rulings DESIGN-051 D-15..D-15ad). PLAN-071 S5 passed through the hop (adds, repeat add, undo, the undo
replay guard, a long-running show, remove twice; The Matrix add and the Slow Horses remove and put-back confirmed
by plex.tv `userState`; every change restored). **Found live:** Home Assistant loads an MCP server's tool list
once, at entry setup, and never refreshes it (the `mcp` coordinator has no listeners), so the Movie Room agent
needed `homeassistant.reload_config_entry` on the Watch history entry before it saw the new tools (done about
09:07Z; OPS-015 §8 makes it a deploy step, and OPS-004 §3 and the `@hnet/mcp` README point to it). The WATCH
HISTORY prompt gained a line so the agent always says a Seerr download (hass-sandbox #197, applied with the attach
helper's new `ACTION=update`). S6's voice bench: the first run (08:36Z) was taken before that reload, so it measured
seven tools; the nine-tool re-run (10:40Z; a `watchlist` call at 10:44Z confirmed the nine-tool list) has medians 2.67 /
1.36 / 2.89 s against Assist only 4.62 / 1.87 / 2.98 s, within R-245 (hass-sandbox #198 fixes its table). ADR-092
and DESIGN-051 are Accepted. **Waiting on the owner:** (1) merge haynes-ops **#3192**, a held draft (dev-env's
`CLAUDE.md` gains the two tools and the Seerr test warning; it restarts the dev-env pod); (2) refresh the
haynesnetwork connector in ChatGPT's settings, then one new ChatGPT chat serves PLAN-071 S6 and **PLAN-069 S8 step
3** together (the driver names a title first): "what's on my watchlist?", then "I already watched \<title\>" and
"undo that"; the driver checks the `oauth:` `watchlist` call, the first `token_refreshed` and the zero-flip mark and
its undo. Then PLAN-071 moves to `completed/`. **Parked:** `.agents/plans/TODO.md` (DESIGN-051 D-15p: header-only
timers in the other HTTP wrappers, the MCP deadline's `AbortSignal`). **Issues:** #576 (Seerr re-requests a Trashed
title still on the watchlist), #585 (ChatGPT's first calls exceed a tool's `limit`); the research note's §5
follow-ups #589 (ratings), #590 (voice search, playlists, On Deck) and the owner decisions #591 (play in the Movie
Room), #592 (`dismiss` and Continue Watching), #593 (household watchlists).

## ▶ 2026-09-25 — Haynes Quest portal card LIVE (v0.99.0; PRD R-254, DESIGN-004 D-26)

Owner directive (haynes-quest PRD-004 R-03, its work order WO110): a Portal card for the family game.
Migration **0079** seeds `haynes-quest` → `https://quest.haynesnetwork.com` ("Play — our family
adventure game", new compass icon key `haynes-quest`, sort 110) and grants it to the seeded Family role
in the same statement; Admin sees it implicitly, no other role is granted. Data only, no schema change.
The game's own Authentik application (haynes-quest ADR-005 D-03, `authentik Admins` + `family`, a
separate haynes-ops change owned by the haynes-quest coordinator) is the gate; the card may point at the
host before it resolves.

Premises checked on the live DB before writing (read-only, from a web pod): the Family role still has
its 0007 id and `grants_all = false`; no `haynes-quest` row existed; the last applied migration is 0078.
**Heads-up for the owner (counts only):** of the users who will see the card, 1 of 5 Family-role users
and 1 of 2 Admin-role users are in neither `family` nor `authentik Admins` in the Authentik mirror, so
Authentik will refuse them at the game. That is PLAN-066's membership drift (its L1 reconcile), not the
card.

**Live (2026-09-25 22:55Z):** #578 (squash `451e9eb`) → release **v0.99.0** (#575, `e16835d`; it also
carries the #579 janitor fixes) → image digest `sha256:8122e28d…c5da2bc5b`, manifest and cosign `.sig`
both 200 in GHCR → haynes-ops **#3190** (`c61c07f`, one-line tag bump). Flux applied `c61c07f`; the
HelmRelease is Ready at `haynesnetwork.v198`; three new `haynesnetwork-main` pods are Ready on that
digest with 0 restarts; each `migrate` log says "Migrations applied."; `/api/health` is 200. The DB now
holds 79 applied migrations (the last `when` is 0079's), one `haynes-quest` row (8 catalog rows), and
exactly one grant for it, Family. The live read path behind `/portal` (`effectiveAppsForUser`, run in a
web pod for the first user of each role) lists `haynes-quest` for Admin and Family, and not for Default or
Friends. **Owner checks still open:** clicking the card from a Family account once
`quest.haynesnetwork.com` is live (haynes-ops #3188), and the membership drift above. Nothing here needs
an admin UI action.

## ▶ 2026-09-26 — Queue janitor promoted to L1 (Sonarr + Radarr `have_better` enforcing)

The standing ladder obligation moved: the owed L0→L1 spot-check was done on the owner's behalf (69/69
`have_better` items correct), four prerequisites fixed first (#579: `skipRedownload` on removal, the
identity-mismatch guard, message-only reasons, release-level sample; DESIGN-046 D-10), shipped as
**v0.99.0** (haynes-ops #3191), then the two cells flipped via `setArrQueueCleanupConfig` (~23:00Z). The
first three enforcing runs removed 26 stuck grabs with 0 errors; a read-only audit found no re-grab and
no re-search. PLAN-065 ladder log has the detail. **Next rung:** L1 → L2 needs ≥ 7 days with zero bad
deletions (earliest 2026-10-02) plus the Q-01 Lidarr decision; fix the season-pack double removal
(issue #583 item 1) before flipping L2. Issue #583 also holds the L3 criterion rewrite and the dead
Fireman Sam packs.

## ▶ 2026-09-24 — Public MCP connector LIVE (v0.98.0): the owner's ChatGPT connect is the last gate

ADR-091 / DESIGN-050 shipped as **haynesnetwork v0.98.0** (#572 → release #570; two Opus reviews, every
finding fixed first — the rulings are DESIGN-050 D-15) and haynes-ops **#3160** (tag + the two Gatus
probes + the Loki alerts; the dev-env egress rule was #3150). Live checks from the pod: both metadata
documents 200 with framing denied, `POST /mcp` without a token → 401 with the `resource_metadata`
challenge, `GET /mcp` 405, public `/api/mcp` still 404, DCR 201, a signed-out authorize (valid or
with a bad parameter) → our own `/login?next=` and never the client; both Gatus probes green on the
first run after the rollout. Movie Room voice and dev-env are untouched (the hop, `/api/mcp`).

**What is left (PLAN-069 S8–S9), as of 2026-09-26:** the owner connected Codex and ChatGPT on 2026-09-25
and both answered watch questions (the web-log audit is PLAN-069's _Evidence (S8 live audit)_). Still open in S8:
a token refresh from each, ChatGPT's zero-flip mark and undo (S8 step 3, one chat with PLAN-071's watchlist
check), a Claude Code connect, a non-owner consent (AC-27) and a Disconnect (AC-28); then S9: ADR-091 → Accepted,
OPS-016 → Active, PLAN-069 → `completed/`. claude.ai stays unverified until someone approves one (DESIGN-050
Q-01). PLAN-070 (household accounts in the `watch` sync) is queued: until it lands, a non-owner connector gets
"Watch history isn't set up for your account yet." haynes-ops #3140 (dev-env `mcp.json`) merged
2026-09-24T11:19Z.

## ▶ 2026-09-23 — Public MCP connector (ChatGPT) — docs on branch, build in progress

Owner directive 2026-09-23: *"We should do what we did for cigar-journal so I can hook
haynesnetwork-mcp up to ChatGPT."* Same-day ruling: *"The auth path needs to be user aware too"* (no
owner gate: any signed-in user may connect, the tools answer for that user's tracked Plex account,
Plex write-back stays owner-only). The docs are on branch `docs/mcp-public-connector`: **ADR-091**
(Proposed), **DESIGN-050**, **FLOW-001**, PRD R-247..R-251 / US-14 / AC-25..AC-28 (Q-14 resolved, Q-12
answered for connectors), glossary T-254..T-259, DDD-002 BC-06, **OPS-016** (skeleton), and the plans
**PLAN-069** (build, deploy, live gate: `.agents/plans/069-mcp-public-connector.md`) and **PLAN-070**
(track household accounts, queued stub). `/api/mcp` and the hop do not change.

Before S2 the driver rules the design gaps found while writing the paperwork (listed in PLAN-069 S1–S5
and the docs PR): where the non-audited OAuth writes live given the domain-only write guard (D-01);
the rate-limit response status (D-10); who sees the Connected apps menu entry and D-08's stale "admin
sees the owner's list"; the D-12 claim that the IPv4-first note does not apply to dev-env. Findings
recorded in PLAN-069's evidence: dev-env reaches `https://haynesnetwork.com` today only because the
apex shares Cloudflare IPs with the allowlisted `cigars.haynesnetwork.com` (S7 adds an explicit
entry); the live owner row has `watch_accounts.app_user_id` NULL, so the principal must come through
`user_account_map` (which maps the owner correctly); no test account exists, so the AC-27 second-user
check is owner-run. **Next:** merge the docs PR (S1), then S2.

## ▶ 2026-09-23 — Watch Companion LIVE (v0.97.1): PLAN-068 completed, the specials fix shipped and re-verified

The Watch Companion is live end to end: haynesnetwork **v0.97.0** (#563 + #566 → release #560; every
Opus review finding fixed on the branch first), haynes-ops **#3139** (tag + the `sync-watch` and
`sync-activity-scan` CronJobs; the hop/token/ingress exclusions were #3131), the first `sync-watch`
backfill (owner row, 2,657 events, 561 Title States, 151 watchlist, 300 seeds, 0 errors), the live MCP
checks from the HA pod (no session id, `tools/list` 2,712 bytes, spoken answers ≤ 467 chars in ≤ 203 ms),
and the Movie Room agent attached (HA `mcp` entry `01M381GTWER1BG9K4MWG3GDEGR`; hass-sandbox #195 holds
the prompt block, the attach/detach helper and the bench table). **Bench medians, Assist only → with
Watch history: 4.62 → 3.12 s, 1.87 → 1.57 s, 2.98 → 2.96 s** (R-245 passes); all three US-13 questions
answered (AC-24). #556 closed after the first activity-scan (279 opened, nothing pushed). Full trail:
issue #565 and `.agents/plans/completed/068-watch-companion.md` (S9–S14 rows).

**The live mark test found a defect** (S12): `mark_watched` on a show whose regular episodes are all
watched issued the SHOW-key scrobble on HaynesOps: it marked 7 *specials* watched (the undo reversed
exactly those) **and re-stamped all 62 already-watched regular episodes (viewCount 1 → 2, lastViewedAt
= 2026-09-23T21:04Z), which no Plex API can backdate** — so The Expanse reads "finished today" on
HaynesOps for good (HaynesTower/HaynesKube untouched). Fix: **PR #567** (`fix/mark-specials`: the show
key is never scrobbled or unscrobbled; a season key only when the whole season is unwatched, else each
unwatched episode; season 0 never takes part; the show's `plex_counts` dropped after a written
mark/undo so the next sync re-reads it) — **released as v0.97.1 (#569), deployed by haynes-ops #3141,
re-verified live 22:10Z**: `mark_watched` "The Expanse" now answers "was already watched in Plex, all
62 episodes" with no Plex write (HaynesOps leaves identical before and after: 62 × viewCount 2,
lastViewedAt 21:04Z, specials 0/7), and the undo records `none`. The live-test rule, refined: a safe
live whole-show mark is a title with no unwatched regular episode on the preferred server (zero flips,
no write); "fully watched" per the app's union view is not enough on its own. One hand correction was
made on the live row (`watch_titles.plex_counts` cleared for The Expanse so the sync re-read it).

Still open for the owner: haynes-ops **#3140** (dev-env `mcp.json` + CLAUDE.md, held draft because
merging bounces the pod). Known wrinkles: the OpenAI subentry reconfigure flow re-derives the Movie Room
agent's `city` on every save (now Leominster; web-search localisation only); HaynesKube's workout
libraries are show-typed, so three "shows" (Strength, Cycling, Besties) sit in `watch_titles` as tasters
(the D-10 rule keeps them out of the voice answer); the Q-06 retry touches ~30 guid-less Title States per
run for its 60-day window (harmless churn). ADR-087/088/089 Accepted, DESIGN-049 Accepted, OPS-015 Active.

## ▶ 2026-09-23 — Watch Companion S7–S8 (the `/api/mcp` endpoint, `dev:local`) is PR #566 (opened as #564, re-opened after the #563 merge deleted its base branch)

PLAN-068 S7 added `packages/mcp` (`@hnet/mcp`, SDK pinned 1.30.0) and the POST-only
`apps/web/app/api/mcp/route.ts`: stateless per-request server + transport, bearer auth
(`HNET_MCP_HOP_TOKEN`, 401/503), a 64 KB cap, the seven D-05 tools, D-06 logging, D-11 revalidation. The
SDK-generated `tools/list` was 3,475 bytes, so it is served from hand-written schemas — **2,712 bytes**;
default answers are ≤ 373 characters over the fixture. S8: `pnpm dev:local` runs a demo seed + the real
`watch` sync at start; the curl proof (initialize, tools/list, unfinished, recommend, mark + undo against
the stub) is in PLAN-068's S8 row and OPS-003 §3. Rulings in DESIGN-049 D-27. **Next:** the driver merges
#563, retargets and merges this PR; then S9 (release) and S10 (haynes-ops: the `sync-watch` CronJob, the
image tag; the hop and token already exist from #3131).

## ▶ 2026-09-23 — Watch Companion S5–S6 (domain writers, Watch Marks, the `watch` sync) is PR #563, awaiting the driver's merge

PLAN-068 S5 put the five watch tables' single writers and the Watch Mark flows (`markWatched`,
`dismissTitle`, `undoLastChange`, `revalidateTitles`) in `packages/domain/src/watch/`; S6 built the
`watch` sync mode (`packages/sync/src/watch.ts`, `watch-assemble.ts`) and removed S2's refusal. Rulings
applied and recorded in DESIGN-049 (D-26, Q-05, Q-06): `name:<kind>:…` keys, the 0.7 whole-word prefix,
`PLEX_SERVERS` from `PLEX_SERVER_SLUGS`, the bounded Q-06 show-guid retry (`fillShowGuids`, the one
event update), and `watch_events` / `watch_marks` in the DELETE guard. D-04 and OPS-015 §1/§4 now match
the live #3131 deploy (key `HNET_MCP_HOP_TOKEN`, `refreshPolicy: CreatedOnce`, rotation = delete the
Secret — the owner's action). No real Plex server was ever scrobbled: every mark test runs on a
recording fake. **Next:** S7 (`@hnet/mcp` + `/api/mcp`) and S8 (`dev:local`) on the stacked branch
`agent/watch-mcp`; then S9 release, S10 haynes-ops (the `sync-watch` CronJob is not scheduled yet).

## ▶ 2026-09-23 — Watch Companion foundation (PLAN-068 S1–S3) is PR #559, awaiting the driver's merge

**What #559 lands** (S4, `@hnet/watch`, already merged as #558):
- The Dockerfile lists every workspace manifest (21 with `@hnet/watch`).
- Migration 0077 adds the five Watch Companion tables and the `watch` run kind. `watch_marks` RESTRICT an
  account delete (marks are the one table that can't be rebuilt, OPS-015 §7). Writers never delete a
  `watch_accounts` row.
- `@hnet/arr` errors no longer carry the Tautulli or TMDB key: `apikey`, `api_key`, `token` and
  `X-Plex-Token` are redacted from every error surface.
- New client methods:
  - Tautulli: `getHistory` gains `userId`, `after`, `grouping` and `includeActivity`; `getMetadata`
    returns null for a gone item.
  - TMDB: recommendations and `search/multi`.
  - Plex: the watch fields, `allLeaves`, `findByGuid`, the movie filters and the plex.tv watchlist.
- `scrobble` / `unscrobble`, tested against stubs only. No Plex write happens before S5's undo test.
- Stubs: stub Tautulli is now in the `dev:local` and e2e stack. Stub Plex holds the owner's watch data
  and answers only to each server's own token.

**Where the facts live:** PLAN-068's S3 row has the live-verified facts S5 and S6 build on: Tautulli
`row_id`, `after`, `include_activity`, the Plex `unwatched=0` / `inProgress=1` filters, `allLeaves`, and
the 151-title watchlist paged at 100.

**Next:**
1. The driver merges #559.
2. S5 (domain writers + Watch Marks).
3. S6 (the `watch` sync). It must answer DESIGN-049 **Q-06**: Tautulli's "gone" 400 also comes back
   during a Plex outage, so how does S6 avoid a permanently null `show_guid`?

## ▶ 2026-09-23 — `activity-scan` made safe to schedule (issue #556); the CronJob waits for the release

`activity-scan` (ADR-059 / PLAN-048) never had a CronJob. Scheduled as the code stood, its first run would
have sent about 267 Pushover pushes reading "Trash batch update", one per stuck import. That PR
(`fix(activity)`, branch `agent/activity-scan-no-push`) fixes the app side:

- **No per-failure push** (ADR-090, DESIGN-030 D-07a). `evaluateActivityFailures` writes only the ledger.
  The nightly `failure-digest` email is the one failure notification (owner ruling: in-app only).
  `notified_at` is retired; the column stays.
- **No Trash fallback** (DESIGN-015 D-09). `renderOutboxMessage` returns null for any event type without
  a Pushover case, and a new event type fails typecheck until it gets one. The drainer fails such a row
  (log `notify-outbox: unrenderable row — not delivered`) and never sends it.
- **Whole-queue read** (DESIGN-030 D-08c). The *arr adapter pages each queue (`getQueueAll`); one
  200-record page made the tail of Sonarr's 212-item queue flap. `@hnet/arr` `getQueue` now requires its
  parent id.
- `sync.ts --help` is accurate: activity-scan's keys are optional per source, `failure-digest` and
  `books-sync` are documented, and the mode list comes from `SYNC_RUN_KINDS`.
- Three source files carried raw NUL bytes, so GitHub showed their diffs as binary. They are `\u0000`
  escapes now.

**Next, in order:** merge and release; add the `sync-activity-scan` CronJob in haynes-ops (the spec and
what to expect are in PLAN-048 §Scheduling); check the first two runs (no push, no flap); close #556.
The next digest will report about 270 stuck imports, mostly Sonarr's `importBlocked` pile. The janitor is
still at L0, and PLAN-065's ladder log has a dated blocker for the overdue spot-check.

## ▶ 2026-09-23 — The ADR-053 Plex Account Map is wired, so the per-user Watched chip can fill

`ensurePlexUserIdMapping` had no caller, so `user_account_map` and `user_media_watch` held 0 rows in
production. That PR (`fix(library)`, branch `agent/fix-plex-account-map`) adds a sign-in hook and a
`metadata-refresh` pre-step reconcile that backfills the 12 users whose stored tokens carry
`plex_user_id` (DESIGN-026 D-07 status note). The same PR fixes the harvest cadence. The 6 h
staleness threshold equalled the 6 h schedule, so every second run was nearly empty and rows
refreshed every 12 h. A 30 min slack fixes it (DESIGN-008 D-03 amendment). **Verify after deploy:**
the first `sync-metadata` run (at :15, every 6 h) logs `plexAccountMap.mapped` of about 12 and a
`userWatchWritten` above 0, and every later run re-harvests about 18.4k rows.

Still open: ABS handle entry ([#555](https://github.com/thaynes43/haynesnetwork/issues/555)).
`activity-scan` is not scheduled yet ([#556](https://github.com/thaynes43/haynesnetwork/issues/556)):
the app side is fixed in the section above, and the CronJob waits for the release.

## ▶ 2026-09-23 — Watch Companion designed (PLAN-068): the Movie Room voice agent gets the owner's watch history over an in-cluster MCP surface

**Owner request (2026-09-23):** a specialized voice agent for the Movie Room Voice PE that knows his
watch history on every server ("what series haven't I finished?", "what should I watch next?" without
repeats, "I already watched X, recommend a new show"), served from this app, with the same tools for
the dev-env agents. **Owner ruling (2026-09-23, on his phone): "I already watched X" also marks it
watched in Plex.**

**Design of record:** ADR-087 (stateless `/api/mcp`, in-cluster only, a header-injecting hop with a
cluster-minted token), ADR-088 (Watch Events from all three Tautullis + Plex per-episode progress +
Watch Marks with the Plex write-back), ADR-089 (deterministic recommendations), DESIGN-049, PLAN-068,
OPS-015; PRD R-240..R-246, glossary T-243..T-253, new bounded context BC-06. All ADRs **Proposed**
until PLAN-068 S14.

**Why so small a tool surface:** Home Assistant sends every MCP tool schema on every voice turn;
cigar-journal's 35 tools cost about 2 s per turn on OpenAI (owner, 2026-09-22: "We can't afford 2
seconds"). The Voice Budget (3 KB `tools/list`, 1,200-character results) is test-enforced.

**Found on the way (not this feature):** `ensurePlexUserIdMapping` has no caller, so ADR-053's per-user
facets are empty in production (being fixed on `agent/fix-plex-account-map`); the household Tautulli
harvest reads only the newest 10k rows per instance (a GitHub issue — it moves Trash numbers); every
`@hnet/arr` client error embeds the Tautulli API key in its URL (fixed first in PLAN-068 S3); the
Dockerfile deps stage copies 9 of 20 package manifests (PLAN-068 S1).

**Next:** PLAN-068 S1 onward. Build is split into a foundation PR (S1–S3), a pure-math PR (S4), then
domain + sync + MCP (S5–S8).

## ▶ 2026-09-22 (later) — The FIFTH LL site: the Wanted page's Force Search said "Search fired" at copies LL already had

**The gap the guard left.** The push guard below fixed the four sites that call `queueBook`. The Wanted
detail page's **per-format Force Search** (`FormatSearchSlot` → `integrations.search` for a goodreads
want, `books.searchPairingWant` for a pairing/collection want → `runManualBookSearch` in
`goodreads-sync.ts`) is not one of them: it calls `searchBook` **alone**, never `queueBook`. So it never
clobbered LazyLibrarian and is **not** part of the 292-row measurement below — but it was wrong for the
_other_ half of the same LL fact. `searchbook.py::search_book` only enqueues a book whose status is
literally `Wanted`, so a `searchBook` aimed at a format LL has filed (`Open`, or a `Skipped`/`Snatched`
row with a real file) is a **silent no-op**: LL drops it on the floor and the UI reports "Search fired".
On this page of all places — the user is there _because_ our `book_requests` mirror says the want is
missing, which is precisely the claim most likely to be the stale one.

**Owner ruling (2026-09-22): Force Search on a held format declines and points at Fix; Fix stays
unguarded.** So `runManualBookSearch` now takes the same one-`getAllBooks` snapshot the click sites
already take, drops every format `llFormatAlreadyHeld` reports, and returns
`{ searched: false, formats: [], reason: 'already_held' }` when that leaves nothing. Invariants
unchanged: a failed LL read searches everything (suppress only, never invent); per format, never per book
(held ebook + missing audiobook ⇒ the audiobook still fires); a decline is not a failure — and the
`request_book_search` **audit still commits first**, so a declined click is recorded exactly as before.
The pre-existing reason-less "nothing fired" (every candidate already `landed` in OUR row) is a
different statement and keeps its own copy.

**The chip label now comes from the reason** (it was the fixed "Nothing to search"). `already_held`
reads **"Already have this copy"**, titled _"LazyLibrarian already has this copy filed, so it won't
search for another. If the file itself is wrong, use Fix on the book's page."_ — the books detail head's
sentence for the same decline, with the surface named, because Fix lives on the BOOK's page and this is
the want page. Every other reason keeps its label and sentence. Same `ReservedActionSlot`,
same 12rem reservation, no reflow (ADR-015).

**The sibling surface, found on the way:** `runManualBookSearch` also backs the pairing want's Search
button on the BOOK detail page (`PairingSearchSlot` in `books-detail.tsx`), which collapsed every no-op
into a flat "Nothing to search". It now shows the same **"Already have this copy"** decline using the
wording that page's OWN head already ships (`books-head-actions.tsx` — _"use Fix instead"_ is right
there because Fix is in that head). The collection-drill Wanted badge renders no chip at all and is
unchanged.

**One-book read de-duplicated:** `readLlHeldSignals(ll, llBookId)` (packages/domain, beside the
predicate) is now THE per-click read for both click sites; `runBookItemForceSearch` was refactored onto
it, so the degrade-to-"not held" catch exists once, not twice. No new LL call pattern — still
`getAllBooks`, still no `getBook` (the deployed build answers `Unknown command`).

**Docs:** DESIGN-028 follow-up to the 2026-09-22 amendment (the fifth, search-only site), DESIGN-029
amendment 5 (the chip-label table for this surface).

**One pre-existing test race fixed on the way** (it reddened the local full-suite run and would redden
CI at random): `packages/api/__tests__/integrations.test.ts` — "runs the FIRST shelf sync on link" polled
for the minted request (sync step 3) and then asserted `lastSyncedAt` (`markIntegrationSynced`, step 6)
immediately. It now polls for the stamp too. Test-only; no production path touched.

**Not observable in logs, by design — and now confirmed by measurement:** this is a user-click path with
no server-side log event (the same as the books Force Search sibling — the unattended passes are the ones
that carry counters + the `ll_push_skipped_have` token). Checked against Loki rather than assumed: the
`haynesnetwork-main` pods emit **30 log lines in 24h**, all of them boot lines (`✓ Ready`, `Migrations
applied.`), so there is no per-request logging on this surface at all and there never was. The decline
shows in the UI chip and, indirectly, as a `request_book_search` audit row with no LL search behind it.
The guard FAMILY is demonstrably alive in Loki from the unattended sites — e.g. `ll_push_skipped_have ·
site=format-pairing.mint-push` on _Nemesis Games_, _Harry Potter and the Sorcerer's Stone_, _The Last
Battle_ at 11:33Z — but none of those lines can come from this path.

**v0.96.4 IS LIVE — verified same session (2026-09-22 12:48Z):** hnet #549 (`353f201`) → release PR #548
→ tag `v0.96.4` (image `sha256:8e81316c…` + its cosign `.sig` both 200 in GHCR) → haynes-ops #3098
(`cd9e9c6`) → `flux reconcile kustomization haynesnetwork -n frontend` (the Kustomization lives in
**frontend**; KICKOFF.md said `flux-system` and has been corrected — OPS-004 was already right) →
`haynesnetwork-main` rolled
out **3/3 on v0.96.4**, `/api/health` **200**, all books/collections CronJobs on the new image.

Because nothing on this path logs, the live proof is the served bundle: the new title string **"use Fix
on the book's page"** was ABSENT from the v0.96.3 pod (grepped before the deploy) and is now present in
both the SSR chunk and the client static chunk of the v0.96.4 pod — so the decline copy a user would see
is genuinely the code that is running, not just the code that was merged. A first real firing needs a
household click on a want whose copy LL has since filed; there is no natural trigger to wait for.

## ▶ 2026-09-22 — The books pipeline was re-buying books it already had: the LL push is now guarded

**The finding (live, 2026-09-22).** LazyLibrarian's `queueBook` is an unguarded
`UPDATE books SET Status='Wanted' WHERE BookID=?` (`api.py::_queuebook` — no held-file check of any
kind), and this app pushed it unconditionally from FOUR sites: the Goodreads shelf push
(`goodreads-sync.ts`), the pairing mint + its `Skipped` sweep (`format-pairing.ts`), the hourly
find-missing collection force-search (`collection-force-search.ts` — **not in the original finding, and
the worst of them**: unattended, ≤25 wants/run, re-firing every 12h forever, because it decides "still
missing" from our own row status and not from LL's), and books Force Search, which fired "regardless of
landed state" by design. So every push to a format LL had **already
imported** clobbered it back into LL's search backlog, where it was re-searched daily, re-found on MAM,
and rejected by qBittorrent as a duplicate hash — forever. **Measured: LL tracked 812 books (1624 per-format
rows); 564 read `Wanted`, and 292 of those (155 eBook + 137 AudioBook) had a real file on disk.** Full evidence + the three LL source
facts: `.agents/context/2026-09-22-ll-push-guard-evidence.md`.

**A status-only guard would not have been enough.** LL also carries 24 eBook + 15 AudioBook rows that
read `Skipped` while fully imported, and 10 + 19 that read `Snatched`. The guard
(`llFormatAlreadyHeld`, beside `mapLlStatus`) therefore treats `Open`/`Have` **or** a
`BookLibrary`/`AudioLibrary` import date **or** a `BookFile`/`AudioFile` path as held, per format.
Three invariants pinned by tests: it may only ever SUPPRESS a write and never invent one (an absent
book, an unknown status or a failed LL read all mean "push"); it is per format, not per book; and a
suppressed push is neither a failure nor a phantom push (`requestsPushed` counts only real writes).
Counters `pushesSkippedHeld` / `skippedHeld` + the `ll_push_skipped_have` log event make it observable
— nothing in haynes-ops alerts on these logs today, so `kubectl logs` is the only read-out.

**Force Search had to change behaviour, and LL left no third option.** `searchbook.py::search_book`
only enqueues a book whose status is literally `'Wanted'`, so dropping `queueBook` and calling
`searchBook` alone is a _silent no-op_ on an `Open` book. LazyLibrarian simply cannot re-search a format
it holds without being clobbered first. Books Force Search on a held format therefore now declines
honestly — `{ searched: false, reason: 'already_held' }`, chip reads **"Already have this copy"** — and
points at **Fix**, which is deliberately left unguarded because a Fix is the user asserting the copy is
defective and carries a durable reason row. The click is still audited. The comic (Kapowarr) leg is
untouched. **If Tom wants Force Search to keep forcing on held books, that is a one-line revert of the
guard in `book-force-search.ts` — flag it, it was the one judgement call in this change.**

**Cluster-side the same evening (not this repo, recorded in OPS-013 §12):** qBittorrent
`torrent_content_layout` → `Subfolder` + 282 bare torrents relocated via `torrents/setLocation` (LL's
post-processor `copy_tree`s the _parent directory_ of a single-file torrent — i.e. the whole category —
which is how a _Shatter Me_ m4b reached 7 wrong author folders and how `books-mam.unpack` reached
195 GB); LL `REJECT_WORDS` += `m4b, m4a, flac`, `REJECT_AUDIO` += `azw3, azw, pdf`;
`SEARCH_BOOKINTERVAL` 360 → 1440; both MAM sessions re-issued after a password change, with a daily
keepalive + `MamSeedboxSessionDead` / `MamGovernorActuationFailing` alerts. **Governor thresholds and the
§6 compliance invariants were deliberately NOT touched.** The complementary cluster-side piece has since
landed too: LL's **daily library scan** CronJob (haynes-ops #3087, UTC-pinned by #3089) —
`librarysync.py`'s `library_scan()` is the only other writer of `Open`, so without it LL never learned
about a book imported outside its own post-processor. The scan teaches LL what it holds; this guard
stops us re-queueing it.

**v0.96.3 IS LIVE — and the guard is demonstrably firing (2026-09-22 07:42Z):** hnet #546 (`7d32f0e`)
→ release PR #545 → tag `v0.96.3` (image + cosign signature both 200 in GHCR) → haynes-ops #3090
(`73fd6dc`) → flux reconciled → `haynesnetwork-main` rolled out **3/3 on v0.96.3**, `/api/health` 200,
all three books CronJobs on the new image. The FIRST post-deploy run of each mode:

* **find-missing collections** (07:27Z) — `findMissingCollections 66 · candidates 47 · searched 31 ·
  failed 0 · **skippedHeld 16**`. Sixteen of forty-seven candidates (34%) were books LazyLibrarian
  already held; before this release all forty-seven were clobbered to `Wanted`, every 12h, forever.
  Among the sixteen: **The Lost Metal** — one of the very titles the 09-22 import corruption mangled —
  plus Mistborn, Guards! Guards!, Loamhedge, Mariel of Redwall.
* **format-pairing** (07:32Z) — `attempted 100 · minted 1 · pushed 1 · unmintable 85 · **skippedHeld 14**
  · reconciled 602 · requeued 0`.
* **goodreads-sync** (07:41Z) — `pushed 0 · requeued 0 · **pushesSkippedHeld 0**` on both integrations.
  A genuine zero: that worklist had nothing to push this hour. The field appearing at all is what proves
  the guarded path is live.

**So ~30 clobbering `queueBook` calls were prevented in the first hour**, on the two unattended paths
that were refilling the phantom backlog. The backlog itself is draining from the other side: LL's
`Wanted` legs with a file on disk went **292 → 252 → 168** across the evening as the new daily library
scan reconciled them. The scan drains it; this guard stops it refilling.

**Docs:** DESIGN-028 amendment 2026-09-22 (normative for every push site), DESIGN-036 amendment (the
pairing sweep is also documented there for the first time), DESIGN-033 D-12, DESIGN-043 D-16, OPS-013
§12 + a new §6 invariant. No new ADR — this narrows ADR-055 C-02 / ADR-065 C-08 rather than deciding anything new,
the DESIGN-039 D-18 precedent.

## ▶ 2026-09-19 — "Saved days ago, still in the trash": saves were sound; the batch wall is now sectioned and honest

**Owner report (phone screenshot):** Sex and the City / AVP / Fantastic Four (2005) green-shielded
but still on `/trash` five days after the save, under `Deleting 44 · Rescued 6 · Kept 0 · frees
1.2 TB` — "did they not sync?" **They synced.** All six 09-14 saves have an open intent, a global
Maintainerr exclusion (399–404), latest ledger action `save`, and are out of the rule pool, the
Leaving Soon collection and `trash_candidates`. Full evidence + audit commands:
`.agents/context/2026-09-19-batch-wall-rescued-still-showing.md`.

**The wall was the defect.** With a batch open the Movies tab shows the frozen 50-item batch wall;
D-07 flipped a saved tile in place and left it interleaved by size for the rest of the window. And
the header lied: 15 of the 44 "Deleting" had left the live pool with the 09-14 age guard (the sweep
skips them) — honest outcome 29 / ~0.84 TB.

**Owner ruling (AskUserQuestion, 2026-09-19): rescued posters get their own section below the
slated grid on the next load.** Built as the 2026-09-19 amendment to DESIGN-011 D-07:
(a) load-time sections slated / **Rescued** / **Kept**, membership pinned per mount so a tap still
never moves a tile (hard rule 9 intact); (b) `getBatchDetail.inLivePool` projected from the
`trash_candidates` read model (display only, 60-min freshness gate, unknown reads as slated) — a
pending item that left the pool shows the inert `skip` glyph under Kept; (c) header + Expire-now
preview follow the glyphs; (d) `saveExclusion` (pending wall / library shield) now flips a matching
open-batch row to `saved` — before, such a row stayed a red "Deleting" tile although the sweep kept
it. Protective direction only.

**Corrections to earlier notes:** movie rule pool = Maintainerr collection **1**, movie Leaving Soon
= **22**; TV rule pool = **3** (not 2), TV Leaving Soon = 23.

**v0.96.2 IS LIVE — verified same session (2026-09-20 03:40Z):** hnet #543 → release PR #541 → tag
`v0.96.2` (image + cosign signature both 200 in GHCR) → haynes-ops #2989 → flux reconciled →
`haynesnetwork-main` rolled out 3/3 on `v0.96.2`, `/api/health` 200. The projection computed against
production right after the rollout (snapshot 9 min old): **29 pending in pool (0.84 TB) · 15 pending
out of pool (0.46 TB) · 6 saved** — so the owner's wall now reads `Deleting 29 · Rescued 6 · Kept 15`.
Layout reviewed from 390 px / 320 px captures in both themes; the sticky counts bar also gained a
hairline so it reads as a header when pinned over posters.

**Still to observe (carried from 09-14):** after 09-20 01:17 ET batch `3671be2e` should report
**29 deleted / 15 skipped / 6 saved**.

## ▶ 2026-09-14 — Trash wall: age guard added (180 d), Kometa re-add loop closed, one-tap un-save fixed

**Owner report (evening):** a brand-new title (*Clash of the Thundermans*) slated on `/trash`, and
G.I. Joe / Fantastic Four / Sex and the City "saved before" yet back on the wall; hard constraint
restated: **a trash deletion must never re-fetch the same NZB from the same indexer.** Three
separate causes, **none of them the ADR-086 re-key lapse** (v0.96.0 healthy; 123/124 open intents
live-excluded). Full evidence: `.agents/context/2026-09-14-trash-wall-age-guard-and-phantom-saves.md`.

1. **The movie rule had no age clause** — the 07-09 seeding note deferred it and nobody re-added
   it; Thundermans (Kometa IMDB Popular add, rating 4.7) was pooled 17 h after import. **Owner
   ruled 180 days on the Plex "date added"** (Radarr's date would have emptied the pool: 289/300 were
   Radarr-added in July). **Applied live to both rule groups via `PUT /api/rules`**; the run removed
   exactly **101** movies (pool 300 → 199) and all 4 TV shows (pool → 0), ADR-036 invariants intact. The open Leaving Soon batch
   inherits it (the sweep skips anything no longer in the live pool — 15 of its 44 will be skipped).
2. **The "saved" titles were never durably saved** — no ledger/intent/exclusion record, except G.I.
   Joe: Retaliation: **saved 09-05 21:27:50, un-saved 13 s later** inside a burst of six taps. Every
   surface released protection on ONE tap. **Fixed: hnet #539 (v0.96.1)** — releasing a save is the
   ADR-014 two-step on the pending wall, the batch wall (`shield` + `check`) and the library shield;
   saving stays one tap. DESIGN-010 errata. The owner's saves tonight are real and effective.
3. **The re-add loop is real and 100 % Kometa:** 388 trash-deleted, **16 re-added — all by Kometa's
   morning chart/Universe runs**, 12 deleted twice, **10 re-fetched byte-identical**. The delete
   destroys the *arr record and Radarr wipes its blocklist rows with it. **Owner ruled
   `listExclusions: true` on both pools, applied live** (Kometa honours the *arr exclusion list;
   Seerr/direct adds bypass it — verified from source, so re-requests keep working). **ADR-084 got an
   errata block (E-1..E-6):** D-1's blocklist cannot survive the delete → the release memory must be
   app-side; C-04 prune surface is now mandatory; the sync is blind to the re-add cycle. **Build is
   next** (design + plan from ADR-084 as amended). Until then a *Seerr* re-request can still fetch an
   identical NZB once (SAB Fail mode then blocklists it).

**Parked in `.agents/plans/TODO.md` (need a ruling):** the dominant dupe-fetch source is NOT trash —
234 duplicate NZB fetches since 08-19, **164 of them Tiny Ones Transport Service** re-posts, plus a
4-indexer amplifier (Terminator 3: one release fetched 10× in two minutes). Also: Green Lantern's
intent still carries its dead key; `sameKeyCensus` counts fresh saves, not lapses.

**v0.96.1 IS LIVE — verified same session (2026-09-15 03:25Z):** #539 → release PR #538 → tag
`v0.96.1` (image + cosign signature both 200 in GHCR) → haynes-ops #2936 → flux reconciled →
`haynesnetwork-main` rolled out 3/3 on `v0.96.1`, `/api/health` 200. The record PR is #540.
**Still to observe:** on 09-20 after 01:17 ET, batch `3671be2e` should report the 15 young items as
skipped (they left the live pool when the age guard landed).

## ▶ 2026-08-29 — Trash "Save" silently lapses on file replacement (ADR-086 Proposed, build is next)

**Owner report: "Green Lantern and a few others have been saved for at least a week" and are still
on the Trash wall.** Root-caused and the live case is fixed. A Save writes a Maintainerr exclusion
keyed on the **Plex ratingKey**, which is not stable: a file replacement (upgrade grab → delete →
import) re-keys the Plex item, and Maintainerr's nightly `removeLeftoverExclusions()` deletes the
now-dangling exclusion. The save is erased with no error. The paired `dnd` un-tag cannot complete
(it resolves the *arr item *from* the dead ratingKey), so the tag survives and the wall paints the
item with the **inert `check` glyph** — looks protected, is not, and cannot be tapped to re-save.

**Scope: exactly one live case.** Green Lantern (saved 07-11 on key 95267 → re-keyed 102261 on
08-05, back in the pool 08-06). The other 107 of 108 saved items are correctly excluded and out of
the pools. The only other ever-saved titles on the wall — Percy Jackson and The Passenger — were
**deliberately un-saved** by the owner on 07-09 and belong there. **Not caused by the NZB/Kometa
download-loop remediation** (unrelated mechanism); that fix actually *reduced* exposure
(file replacements 288/wk on 08-10 → 89/wk on 08-24).

**No deletion risk was ever present** — the stale tag itself forces a keep at every decision point,
and ADR-036 keeps the pools defused. Positively exonerated with evidence: the exclusion→pool-removal
mechanism, the rule-execute backstop, the read model, the sync CronJobs, and GitOps drift (pod and
`origin/main` both on Maintainerr 3.25.0).

**Remediated live:** Green Lantern re-protected (exclusion 388), rule run dropped it, pool 437 → 436.
Note it carries **no ledger row** (written direct to Maintainerr), but its 07-11 `save` event is
still the latest, so the ADR-086 backfill picks it up correctly.

**ADR-086 (Proposed)** settles the durable fix — owner ruled **"fix both halves"** (AskUserQuestion,
08-29): a durable revocable `trash_save_intents` record keyed on the *arr identity plus a
**changed-key-only** relink reconciler, and a wall that stops asserting protection it cannot prove
while every server-side keep-signal stays untouched. **DESIGN-048 + PLAN-067 are BUILT AND MERGED
(#534) — S1..S9 all complete, full suite + e2e green.** PLAN-067 ships **enforcing, not
census-first** — do not add a ladder to it, and read its "invariants a reviewer must not let
regress" before touching the code.

**DEPLOYED AND VERIFIED — v0.96.0, 2026-08-29 19:46 ET** (owner ruled "deploy enforcing").
haynes-ops #2667 bumped the tag; rollout 3/3. Live verification, all matching the pre-deploy
dry-run:

- **Backfill: exactly 108 open intents** (100 movie / 8 tv), all `origin='backfill'` — the number
  PLAN-067 gated on.
- **Green Lantern seeded with the OLD key `95267`**, `relink_count 0`, unrevoked — as designed. It
  is NOT corrected, and that is correct: the hand-repair took it out of the pool and the reconciler
  is pool-scoped (see the plan's "relinks lazily" note).
- **First reconciler tick: silent, and the silence is real.** All four counters independently
  computed to 0 in SQL. The step genuinely ran: `sync finished` prints a curated subset that omits
  `relink`/`poolRefresh`, so absence there proves nothing — the proof is that `trash-batch-sweep`
  shares the identical `envFrom` secret, REQUIRES the Maintainerr write bundle (throws without
  `MAINTAINERR_API_KEY`), and completed on v0.96.0 in the same tick.
- App healthy (307 auth redirect), zero app errors attributable to the release.

**Unrelated, same window — the scheduled Leaving-Soon sweep fired** (batch `a10aa977`, expired
19:17, swept 19:45): 47 deleted / 2 skipped / 1 saved / 0 handle errors, which is why the movie pool
reads 389 not 436. Pre-checked before the deploy: the sweep set contained no lapsed saves. Same
cadence as the 08-22 and 08-15 batches — not caused by this change.
Glossary already carries T-241/T-242 and the T-70 amendment. Three review findings folded in that a
builder must not re-open: **D-3** (un-save must revoke the intent even when there is no exclusion
left to remove, or the owner cannot stop the reconciler), **D-4** (relink only on a *changed* key —
same-key is a human un-exclusion and must never be fought), **D-11** (a latent Expedite-all consent
bug: the server preview counts requester items as protected while the guardian deletes them; zero
current exposure). Full evidence + reproduction commands:
`.agents/context/2026-08-29-trash-save-lapse-incident.md`.

## ▶ 2026-08-23 — Plex login outage FIXED + estate access audit (ADR-085 Proposed, build is next)

**"Log in with Plex" was fully down and is restored.** Plex retired
`GET https://plex.tv/api/v2/friends` (**410 Gone**); Authentik's Plex source calls it
unconditionally when `allow_friends` is true, via `get_friends()` which does a bare
`raise_for_status()` with no error handling, so every `redeem_token` 500'd *before* the
server-overlap check that would have admitted the user. Fixed by `allow_friends: false` —
admission now rides on `allowed_servers`, which is strictly tighter. Flipped live to restore
service (verified `status: 200`, zero 500s), codified in `haynes-ops` **PR #2586**.

**The audit that fix triggered is the bigger story:** eleven Authentik applications had **zero
policy bindings**, which in Authentik admits *any* authenticated identity, and enrollment
auto-creates accounts with no approval. dev-env/headlamp/grafana/omni were never
internet-reachable (LAN-only, and the Cloudflare Tunnel 404s everything outside
`*.haynesnetwork.com`) — but **paperless** (personal documents, forward-auth, public) was.
`haynes-ops` **PR #2587** gates the LAN-only infra apps to `authentik Admins` (zero-risk, verified).

**Do NOT hand-bind the household apps.** Authentik group membership has drifted from the Roles it
mirrors (ADR-045's projection is event-driven only), so enforcing today locks out **five real
users** — see the incident note for the names. Repair membership first, then enforce.
**ADR-085 (Proposed)** settles the durable fix: derive application bindings from
`role_app_grants`, amending ADR-045 C-02 narrowly (bindings only, positive owned-apps allowlist,
**fails CLOSED** because an empty binding set means *open*), census-first per ADR-083.
**BUILD IS UNDERWAY: DESIGN-047 + PLAN-066 are open, ladder at L0 (census only).** The five
household apps (paperless, immich, kavita, audiobookshelf, open-webui) are still ungated —
that is **not** a settled state, it is L0 of a ladder with a standing obligation to advance
(PLAN-066). Do not restate it as "deliberate" without moving the ladder or recording why.
S1 (schema) is the next stage. All ADR-085 questions are **closed** by owner ruling
(2026-08-23): paperless stays on Family; the membership reconcile runs **both** inline and
scheduled (C-07); and Q-03 was **void** — its premise (five Role-less identities) was wrong, all
11 Authentik humans hold a Role, verified by diffing live Authentik identities against
`users.email`. Nothing is parked. Full evidence:
`.agents/context/2026-08-23-plex-login-outage-and-access-audit.md`.

## ▶ 2026-08-19 — NZB Finder dupe warning #2: root-caused + fixed live (read the incident note before touching SAB dupe settings)

NZB Finder threatened the account again (83 dupe fetches / 23 releases, Sonarr UA). Root
cause: the 07-21 remediation itself — SAB `no_dupes=1` (Discard) rejects the *arr's add, the
*arr never blocklists a failed ADD, and RSS re-grabs the same NZB every ~15 min, invisibly
(Lidarr fetched one NZB **769×** over 4 days; NZBgeek's nastygram was days away). **Fixed
live: `no_dupes` 1→3 (Fail) on BOTH SAB instances** — dupes now fail into history so the
*arrs blocklist and move on. Full evidence chain + verification:
`.agents/context/2026-08-19-nzb-dupe-loop-incident.md`. Open from it: Q-01 who removed the
`T.O.T.S.` series (orphaned 107 `importBlocked` queue items — see the PLAN-065 ladder log
entry, same date); Q-02 the owner-directed "trash deletes → unmonitor in the *arr" feature
(needs an ADR — expands hard rule 4's write-back list); the LL failed-download blacklist
audit is now load-bearing. The janitor was checked first and is census-only-confirmed
(exonerated) — but the Sonarr pile grew 11→131, so the L0→L1 spot-check is overdue.

**08-20 UPDATE — owner ruled everything open (AskUserQuestion, one at a time; see the
incident note's "2026-08-20 rulings" section):** Q-02 → **ADR-084 (Proposed)** — unmonitor +
blocklist on app deletes, import-list exclusions on sync-detected removals, Seerr
re-requests must keep working; **BUILD IS NEXT** (design doc → plan → code). Pushover audit
notifications REJECTED; instead the `SonarrSeriesRemoved` PrometheusRule (haynes-ops #2536,
severity=warning = timestamped, never pages) + the `arr-library-audit` Grafana dashboard
(Media folder) are the removal audit trail. The orphan pile spanned FIVE silently-removed
series (Pingüinos 60 / T.O.T.S. 46 / Rookie 3 / Monster 1) — all 110 queue orphans removed
on owner ruling (queue 131→10) and the Henry Danger import-error spam killed (two dead SAB
history entries deleted). Deleter still unidentified — the alert catches the next one. Also
binding process memory: owner decisions get pushed via AskUserQuestion one at a time, never
parked in prose lists.

## ▶ NEXT SESSION — start here (written 2026-08-01 — ADR-083 arr queue janitor: docs landed, BUILD IS NEXT; census ladder is a standing obligation)

### PLAN-065 — arr queue janitor (errored-grab cleanup): docs merged, build in flight

- Owner approved (2026-07-31) automating cleanup of the stuck *arr queue piles (live at
  decision time: Sonarr 11 / Radarr 3 `importBlocked`, Lidarr 59 `importPending`). Chain:
  **ADR-083** (Accepted; hard rule 4 amended — CLAUDE.md updated same change) → **DESIGN-046**
  → **PLAN-065** (build stages S1–S7 + the promotion ladder). Glossary T-237..T-240.
- **⚠ STANDING OBLIGATION until PLAN-065 records L3:** the janitor ships **census-only** and
  must NOT stay there. The owner's explicit worry is stagnation — *"we leave it in census mode
  and miss out on fine tuning it to a point where it provides value."* Every session that
  touches this repo: read PLAN-065 §Ladder, and if any promotion criterion is met, flip the
  config cell(s) (audited) or write a dated blocker into the §Ladder log. The nightly digest
  prints ladder level + age and nags `[janitor: promotion due]` — an unactioned nag across
  sessions is a process violation.
- **CENSUS IS LIVE (same session, 2026-08-01): S1–S7 complete.** hnet #524 merged → v0.95.0
  (signed image) → haynes-ops #2324 (CronJob `25 * * * *`) → 3/3 pods on v0.95.0 → first
  census PASSED its contract (73 rows = the exact live queue, 0 actions, 0 errors; queues
  verified untouched). Early class mix (full detail in the PLAN-065 ladder log): almost no
  `have_better` yet — Sonarr 5 `bad_release`/6 `unknown`, Radarr 3 `unknown`, Lidarr 7/52.
  **The resume point is the PLAN-065 §Ladder log**: read the nightly digest's janitor
  sections, tune the D-03 classifier patterns against the real reason strings (small `fix:`
  PRs), then run the L0→L1 spot-check. The digest lands with the 21:05 ET failure digest;
  `/admin/janitor` shows the ladder + 7-day summary live.

## ▶ Prior top block (written 2026-07-28 ~20:00 UTC — Gap B SHIPPED + owner-tuned; Gap A is next)

### PLAN-041 Part 2 Gap B — per-role media-action budgets: LIVE (v0.92.0) and the Default budget is SET

- Chain complete same-session: ADR-080 (Accepted) → hnet **#511** (Opus-built, coordinator-reviewed —
  one docs cross-ref fixed pre-merge) → **v0.92.0** → haynes-ops **#2287** → flux reconciled →
  3/3 pods on v0.92.0, `/api/health` ok (via the internal ingress — reachable from the dev pod).
- **Default role budget = 5/hour (owner instruction), set through the audited writer** via a
  frontend-ns one-off Job on the deployed image (`tsx` + `/sync` deps, the production-writers
  precedent). Evidence: resolver 25 → **5**; `permission_audit` `update_media_action_budget`
  `{before:25, after:5, role_name:"Default"}` at 2026-07-28T19:48:50Z. **Attribution gotcha:**
  `manofoz@gmail.com` matches NO `users` row, so the audit actor is null (system) — if attribution
  matters, find what email the owner's app account actually carries before the next such change.
- Books Force Search now draws the books pool; the `BOOK_FIX_RATE_LIMIT_PER_HOUR` env is retired
  (verified UNSET in the cluster, so retiring it was zero-change).
- **NEXT: Gap A** — ytdl Fix/Force-Search via ytdrivarr, plugging into ADR-080 C-06 (design first;
  the plan + recon note carry the scope). PLAN-041 closes when Gap A is live.

### ytdrivarr: the twice-daily Peloton scrape is a BUG, root-caused; fix in flight

- The YouTube provider's `safetyCron` (`30 4 * * *` ET) fires `runDiscovery({scope:'all'})`
  (`src/index.ts` wiring), dragging a FULL Peloton scrape + an extra bearer mint daily at 08:30Z
  since the 07-22 Peloton cutover activated sources. NOT owner config; doubles daily
  onepeloton.com logins (account-risk the once-nightly design minimized). **FIXED + DEPLOYED
  same session:** ytdrivarr #38 merged (provider-scoped ticks; global stays for manual/API runs;
  runs now attribute honestly) → **v0.9.1 LIVE** (haynes-ops #2288, rollout verified).
  **VERIFY at the next 08:30Z tick (~04:30 ET): it must be a YouTube-only re-emit with NO Peloton
  scrape and NO extra bearer mint** — the daily validation check covers it. TWO CORRECTIONS to
  prior notes: (a) image automation auto-bumps only the ytdrivarr WORKER — the core app deploys
  via a MANUAL haynes-ops PR (the #2211 note oversold it); (b) the red `checks` run on ytdrivarr's
  release commit d233c8f is a VERIFIED FLAKE (253/253 pass locally at that exact SHA).
- **Validation day 8: GREEN, 0 SEV** (`.agents/context/2026-07-28-ytdrivarr-validation-day8.md`).
  W1 (Peloton pass >24h) self-corrects when the emit window activates ~08-05 · W2 (age-gate error
  flood, +31%/day) candidate fix = cookies or exclude the channel(s) · W3 is EXPLAINED by the bug
  above — the baseline stays nightly-only.
- **Stale-note corrections:** ytdrivarr PR #20 MERGED 2026-07-21 (the "owner may veto" item below
  is dead); the repo has zero open PRs.

### Owner rulings executed this session (details: `2026-07-28-owner-rulings-gate-and-mam.md` + `2026-07-28-fix-parity-recon.md`)

Gate solidification (bootstrap Default grants + cold-start auto-sync/UX) and MAM hardening
(trend-aware dead band + PLAN-040 knobs) remain QUEUED build work ahead of new features. The
Integrations-section residual is confirmed dead (owner: members already use Goodreads).

## ▶ Prior top block (written 2026-07-28 ~17:45 UTC — HA saga executed; one opportunistic item open)

### -1. haynesnetwork-ha saga (haynes-ops) — front page is HA, badge live, drill Phase B opportunistic

The saga of record lives in haynes-ops `.agents/sagas/haynesnetwork-ha/` (read it first if touching
HA/uptime). Executed 2026-07-28: app runs **3 replicas** across 3 nodes (topologySpread + PDB
minAvailable 2), migrator advisory lock (PLAN-062, v0.90.4), DB-backed shared rate limiting
(PLAN-063, v0.90.5, migration 0072), Gatus apex SLI + blackbox Probe live with Pushover alerting,
traefik hardened (PDB + spread), and the **front-page uptime badge** (PLAN-064 / ADR-079, v0.91.0).
SLO: ≥ 99.9% / rolling 30d (saga decision 7). Drill Phase A passed zero-downtime; **Phase B closes
opportunistically on the next organic node restart** — procedure in the saga's plan 07. A future
separate saga will brainstorm homepage content (owner directive; nothing else lands on Home).

## ▶ NEXT SESSION — start here (written 2026-07-28 ~05:30 UTC — Leaving Soon duplicates fixed; validation contract below)

### 0. Leaving Soon duplicate-collections incident — root-caused, cleaned up, fixed (ADR-078)

Owner reported four identical "Leaving Soon — Movies" rows on Plex Home. Root cause: Maintainerr's
nightly `RuleMaintenanceService.removeCollectionsWithoutRule` (04:20) silently purges any collection
record without a rule group — the app's bare `POST /api/collections` Leaving-Soon record died every
night, every weekly promote re-created it, and the bare create mints a NEW Plex object per call
(each promoted to Home). Also broke mid-window saves (silent "Collection with id 21 not found").
Full evidence chain: `.agents/context/2026-07-28-leaving-soon-duplicates-incident.md`.

- **Cleanup (done, live):** three orphaned Plex duplicates (98887/99586/100233) deleted via the
  Maintainerr media-server proxy; 98724 remains the single rolling object (48 children intact).
- **Fix (ADR-078 / DESIGN-011 D-03 amendment):** create through the RULES surface (rule-group shell,
  `useRules:false` — survives the purge; Plex object ADOPTED by title, never duplicated),
  `healBatchLeavingSoonCollection` self-heal (save/un-save/un-protect + hourly space-policy tick),
  membership reconcile + clean-close clear, cancel tears down the group (cascade). Tests F4–F7 +
  the space-policy heal case encode the contracts.
- **Validation: ALL THREE PASSED (2026-07-28, v0.90.3 live).** (1) A triggered space-policy run
  logged "Re-drove its missing Leaving-Soon collection (now Maintainerr id 22)" — the heal adopted
  the surviving Plex object 98724 (`mediaServerId` on record 22) with shell group 17
  (`useRules:false`); (2) the 04:20 America/New_York RuleMaintenanceService ran on 07-28 and the
  record SURVIVED it (pre-fix this run deleted it nightly); (3) Plex library 1 has exactly ONE
  "Leaving Soon — Movies" object. The incident is CLOSED; nothing left to watch.

Previous session state (MAM etc.) follows — still current except where this block supersedes it.

**All open work is merged and live.** Nothing is in flight. The two owner items below were RULED
2026-07-28 (see the RESOLVED block) and queue as the next build work, ahead of new features.

### 1. MAM — the burst is MEASURED at +84; the gate math is now sized to it (DONE, live-verified)

The 07-25 block below guessed the +58 burst was a backlog artifact of the freeze. **That guess was wrong.**
The next reopen was ORDINARY (no freeze, backlog drained) and burst HARDER:

| time (UTC) | unsatisfied | delta |
|------------|-------------|-------|
| 16:34 | 99 | reopen (`mam_gate_resumed`) |
| 16:49–17:34 | 98 → 98 → 98 | ~0 — genuinely LOW DEMAND, not a small burst |
| 17:49 | **186** | **+84 in one 15-min interval** → `mam_gate_paused`, headroom 14 |

It paused correctly, but only because the burst started at 102; the same burst near the old 150 edge lands
near 234 — past the hard 200 cap. **Owner ruled "fix it" 2026-07-26.** Live now (haynes-ops **#2261**,
reconciled + verified in a real run: `threshold:100, resumeFloor:60`, no invalid-override warning):

    MAM_UNSATISFIED_LIMIT 200 · MAM_UNSATISFIED_BUFFER 100 · MAM_RESUME_FLOOR 60
    ⇒ pause edge 100 · resume floor 60 (EXPLICIT) · dead band 60..99

**Why an explicit floor is REQUIRED, not decoration:** the derived floor is `limit − 2×buffer`, which at
buffer 100 is **0** — unsatisfiable (`unsatisfied < 0`), so the gate would wedge shut FOREVER. ADR-077 C-03
exists for this; the override validates `0 ≤ floor < threshold`. If you ever raise the buffer again, you
MUST set the floor with it.

**The invariant to reason with:** `pause_edge + worst_burst < limit`. At +84 the edge must be ≤ 116; 100
leaves a margin of 16 for the growth trend (**17 → 58 → 84** — it has grown every time it was measured).
**COST: pausing at 100 of a 200 cap spends only ~50% of the rank allowance.** Retune DOWNWARD only against
a further MEASURED burst — never on a quiet window (that mistake is what produced the +58→+84 surprise).

**Also corrected (it changed the risk read mid-incident):** a completing download does NOT consume headroom.
`unsatisfied` = still-downloading + seeded-under-72h, so a completion just moves between the two terms
(observed: `downloading` 7 → 1, total flat at 186). After a pause the count grows ONLY from grabs already
past Prowlarr's search — exactly the margin C-01 assigns to the buffer.

State at writing: gate CLOSED, indexer disabled, 186 draining toward the 60 floor (slower than before, by
design). Full record: ADR-077's two amendments (#492, #494).

### 2. The e2e lane is REPAIRED — 29 failures → 0, and it was hiding 3 real bugs (hnet #493, MERGED)

The advisory lane had been red since **2026-07-10** and nobody was reading it. **215 passed / 0 failed**,
green in CI. **No test was deleted** — every failure had a real cause.

- **2 product bugs, same defect twice:** the metrics capacity editor AND the storage targets editor cleared
  their draft unconditionally in the mutation's `onSuccess`, so typing a new value before the response
  landed SILENTLY DISCARDED those keystrokes (field snapped back, Save greyed out — the edit looked
  accepted and was not). Both now clear only when the draft still matches the value that save carried.
- **1 production defect:** the Goodreads client escaped its own configured base URL, so the resolve hit the
  PUBLIC INTERNET and the stub was unreachable BY CONSTRUCTION (those specs only passed on a machine with
  egress). Absolute goodreads.com refs are re-anchored on the configured base (a no-op in prod).
- **The bulk was ONE fixture gap:** `resolveLibraryAccessGate` derives visible kinds ENTIRELY from
  `media_plex_matches` and the seed wrote none ⇒ every non-admin saw NO Movies/TV/Music tabs. Seeded via
  `syncPlexMatches` (the sole writer — the no-direct-state-writes guard correctly refused a raw INSERT),
  added the missing TV Plex library, kept stub-plex in lockstep (an admin refresh soft-marks unserved
  libraries unavailable), and granted libraries to `Ledger Read-Only` + `Trash Limited` (trash/ledger
  grants do NOT imply library access; a role with no grant rows resolves to EMPTY, not everything).
- Stale expectations updated (ADR-075 Books unification, Activity/Books/Comics tabs, the "Tickets" rename,
  `len`→`dur`, the Home rule position) and two races stabilized (shared-outbox mail counts; a card click
  racing the search's `?q=` router replace).

### 3. The Trash settings save failure — FIXED, SHIPPED, OWNER-CONFIRMED (v0.90.2)

Root cause: the live `space_policy` row predated ADR-073 and carried the retired `cooldownDays` INSIDE its
`perArray` entry; the read passed `perArray` through verbatim and the card round-tripped it into a
`.strict()` input ⇒ EVERY save on that row died with `unrecognized_keys`. `getSpacePolicy` now normalizes
at the read edge. **Owner saved successfully; the row self-healed** (both retired keys gone, the Movies cap
50 edit persisted). No migration needed.

### ▶ TWO OPEN OWNER ITEMS — RESOLVED (owner rulings 2026-07-28; full record + scope:
`.agents/context/2026-07-28-owner-rulings-gate-and-mam.md`). **Sequencing is binding: this tech
debt gets solid BEFORE any new feature work.** Both reopen as build work:

1. **Library-access gate — ✅ EXECUTED, LIVE (v0.93.0, 2026-07-28 ~22:20 UTC).** ADR-081
   (Accepted) → hnet **#516** (Opus-built, coordinator-reviewed) → v0.93.0 → haynes-ops **#2289**
   → 3/3 pods rolled, health ok. Realized with two codebase-driven adjustments (honest deviations,
   reviewed + approved): the from-scratch Default all-grant runs as a ZERO-USER-gated boot seed
   (the Default role predates the servers in migration order), and `registerPlexServer` is the
   C-06 writer any FUTURE server-registration path must use (the three live servers are
   slug-CHECK-frozen in migration 0010 — no runtime registration exists today). Cold-start:
   boot-triggered advisory-locked first plex-match sync (prod-gated) + the server-decided
   member/admin "still syncing" states. **Prod evidence = the no-op signature:** boot logs are
   SILENT on the warm estate (the tasks log only on seed/run/error) — the positive-fire proof is
   the 14-test battery, not prod logs; nothing observable remains on a populated DB.
2. **MAM — ✅ EXECUTED, LIVE-VERIFIED (v0.94.0, 2026-07-28 ~23:34 UTC).** ADR-082 → hnet **#520**
   (Opus-built, coordinator-reviewed, four additive deviations approved) → v0.94.0 → haynes-ops
   **#2290**. PLAN-040 → `completed/` (the trend override rode it). **Two-tick live evidence:**
   23:19 first v0.94.0 tick ran `trendPauseDelta:15, reason:"hold", previous:null` and wrote the
   baseline; 23:34 computed `previousUnsatisfied:94, delta:0` against the persisted sample;
   config resolved the env tier (200/100/60) unchanged — zero-change confirmed. The owner tunes
   knobs at `/admin/governor` from now on (validated; a wedging combination is unstorable); edge
   stays 100, retunes stay measured-burst-gated.

**THE 2026-07-28 RULED DEBT QUEUE IS COMPLETE** — budgets v0.92.0 (Default 5/hr set) · access
gate v0.93.0 · MAM hardening v0.94.0 · ytdrivarr cron-scope v0.9.1. Next by owner sequencing:
his new ideas / PLAN-041 Gap A (parked for his go) / the low-hanging list (collection totals,
plan-file hygiene truing, e2e promotion, W2 age-gate silencing, feed attribution, dupe-guard
sweeps).

**Operational gotchas that cost time (both now proven):** `GH_TOKEN` goes stale ~1h into a session — the
live token is at **`/creds/gh_token`**, needed for `gh` AND `git push` (the helper reads the env); do NOT
re-auth. And the `test` lane can flake on an embedded-PG hook timeout while the bot CANNOT rerun jobs
(`Resource not accessible by integration`) — CI logs are egress-blocked, so diagnose by step DURATION plus
a local repro (`taskset -c 0,1 pnpm test`) and retrigger with an empty commit.

## ▶ ⚠ MAM BURST INCIDENT (2026-07-25 ~06:10 UTC) — gate CLOSED, buffer 20 → 50, ADR-077's basis is STALE (SUPERSEDED by the block above: the "backlog artifact" hypothesis was disproven and the config moved to 200/100/floor-60)

**Read this before touching the MAM governor.** Hours after the un-freeze below, the post-freeze
backlog drain produced a burst **3× larger than the one ADR-077's safety margin was derived from**,
and the gate was coasting OPEN with no pause scheduled.

| time (UTC) | unsatisfied | delta |
|---|---|---|
| 04:49 | 90 | gate reopened (`mam_gate_resumed`) |
| 05:34 | 90 | flat — nothing snatched yet |
| 05:49 | 108 | +18 |
| 06:04 | **166** | **+58 in one 15-min interval** |

ADR-077 sized buffer 20 on *"worst observed single-interval burst = +17"*. At buffer 20 the pause
edge is 180, so a +58 burst caught at 179 lands near **237** — past the hard 200 cap and into
another "Attempted to Download Past Unsatisfied limit" violation (the 07-23 incident, multi-day
download block). And 166 sat inside the 160..179 **dead band**, which by design HOLDS the current
state — so hysteresis was actively keeping the gate open into a rising count.

**Actions taken (both done):**
1. **Gate closed immediately** by a one-off `--mode=mam-governor` Job run at buffer 50 (06:06 UTC):
   `event: mam_gate_paused`, `actuated: true`, at unsatisfied **169**. Same code path as the cron,
   just run now instead of waiting up to 15 min. (Note the count still rose 166 → 169 in between.)
2. **haynes-ops #2256** merged + reconciled: `MAM_UNSATISFIED_BUFFER` 20 → **50** ⇒ pause edge
   **150**, resume floor **100**. Verified live in the cronjob env. Without this the cron was still
   on buffer 20 and would have reopened the moment the count fell under 160 — straight back into
   the same exposure.

**OPEN ITEMS FOR THE NEXT SESSION / OWNER:**
- **ADR-077's stated basis is now false** and must not be left standing — it justifies the margin
  with "+17". ADRs are immutable once Accepted, so this needs a SUPERSEDING ADR (not an edit)
  recording the +58 observation and the buffer-50 posture. Design call ⇒ owner/Fable lane.
- **Buffer 50 is deliberately conservative** while the surge drains. Retune only after bursts are
  characterized in STEADY state (the +58 followed a multi-day freeze, so it is probably a backlog
  artifact rather than normal behavior — but that is a hypothesis, not a measurement).
- **The dead band is the subtle hazard:** it holds the gate open through a climb as long as the
  count sits between the floor and the edge. Worth asking whether a rising-count trend should
  override the dead band, rather than only the absolute edge.

## ▶ NEXT SESSION — start here (written 2026-07-25 ~05:20 UTC — all three armed watches DISCHARGED; owner present)

**Every item the 07-25 "ARM WATCHES" block below asked for is DONE and verified. That block is
SUPERSEDED — do not re-run it.** This session also fixed a live Trash-settings bug the owner hit.

- **WATCH 1 — MAM un-freeze: DONE + LIVE-VERIFIED.** haynes-ops **#2233** merged 04:28 UTC (the
  download block had expired 02:23; checks were green). Governor is live and unsuspended at
  limit 200 / buffer 20 ⇒ pause 180, resume floor 160, dead band 160..179. **First run 04:49
  REOPENED the gate**: unsatisfied had drained 198 → **90** while suspended (all `seedingUnder72`
  aging past 72h), so 90 < 160 ⇒ `mam_gate_resumed`, Prowlarr indexer actuated ON, Pushover
  enqueued. **05:04 confirmed `indexerEnabled:true` / `actuated:false`** — the flip stuck and
  settled, 110 of headroom under the 200 cap, no violation. NEXT THING TO WATCH: the re-pause at
  ≥180 as the LazyLibrarian backlog drains again (that edge has never fired under hysteresis).
- **WATCH 2 — release-please app-token mint: CLOSED, works.** Runs on main are green and release
  PR **#488**'s CI triggered and ran normally on the release branch (the exact behavior #483 was
  meant to buy). No further validation needed; the `github-dev-bot` credentials are correct.
- **Release train ran clean end to end:** #487 → **v0.90.2** cut + image published → haynes-ops
  **#2254** bumped v0.90.0 → v0.90.2 → flux reconciled → `haynesnetwork-main` running v0.90.2.

**THE TRASH SETTINGS SAVE BUG (owner-reported this session) — FIXED, SHIPPED, LIVE-VERIFIED.**
Every save on Settings → Trash → Batch policy died with
`unrecognized_keys` at `perArray.haynestower.cooldownDays`. Root cause: the live `space_policy`
row predates ADR-073 and carries the retired `cooldownDays` key **inside** its `perArray` entry;
`getSpacePolicy` dropped retired TOP-LEVEL keys but passed `perArray` through verbatim, and both
admin cards round-trip that read straight back into the `.strict()` `storage.policy.set` input.
Fix (hnet **#487**, v0.90.2): normalize `perArray` at the read edge with the same per-field
guarding the caps use — which is what ADR-073 already documented the read as doing. No migration:
the next successful save rewrites the row clean. Same bug one field over, also fixed: the optional
per-kind `strategy` that `resolvePerKind` emits was rejected by the strict cap schema (it would
have broken the Storage tab's save identically), so the input accepts it and the Batch policy card
carries it through instead of silently resetting the ranking.

**Live evidence (frontend-ns job on the deployed v0.90.2 image, reading the REAL row):**
`RAW_STORED` = `..."perArray":{"haynestower":{"enabled":true,"cooldownDays":0}},"cooldownDays":7...`
→ `NORMALIZED_READ` = `..."perArray":{"haynestower":{"enabled":true}}...`, top-level keys exactly
`enabled,minCandidates,mode,perArray,perKind`. That is precisely the shape `SpacePolicyInput`
accepts. **RESIDUAL — the one thing NOT verified:** nobody drove the actual UI Save through
Authentik (the pod has no owner credentials, so Playwright cannot log in). The owner's single
click on Save is the last confirmation; expect it to succeed and to rewrite the row without
either `cooldownDays`.

**Two operational gotchas learned (both cost time — read before you hit them):**
1. **`GH_TOKEN` goes stale ~1h into a session** (`HTTP 401: Bad credentials`, and git push fails
   with "Invalid username or token"). The env var is captured once at session start; the sidecar
   re-mints the live 1h token into **`/creds/gh_token`** every 40 min. Fix: prefix calls with
   `GH_TOKEN=$(cat /creds/gh_token)` — for `gh` AND for `git push` (the credential helper is
   `gh auth git-credential`, which reads the env). Do NOT re-auth.
2. **The `test` lane flakes on an embedded-PG hook timeout** and the dev-bot token **cannot rerun
   jobs** (`Resource not accessible by integration`). Signature: the step runs ~5m+ (≈ the 240s
   `hookTimeout`) then fails, while `pnpm test` is green locally and main is green. CI logs are
   EGRESS-BLOCKED (`productionresultssa17.blob.core.windows.net`), so diagnose by step DURATION +
   local repro (pin cores with `taskset -c 0,1 pnpm test` to imitate the runner). Retrigger with an
   empty commit — the documented workaround for the rerun limitation.

### ⚠ SUPERSEDED (2026-07-25 05:20) — the ARM WATCHES block; all three discharged above

## ▶ Prior top block (written 2026-07-22 ~08:45 UTC — POD SHUTDOWN handoff)

### ⚠ 2026-07-25 UPDATE — MAM un-freeze CLEAR TO MERGE; next session must ARM WATCHES on the open work

**Standing instruction (owner ruling 2026-07-25): whichever session picks this up must ARM A WATCH on each
item below at cold start — merge, then actively verify (Monitor/loop while idle). Do NOT let this fall by
the wayside; every item is silent-failure-prone if nobody watches.**

Context: the 2026-07-23 MAM violation is fully remediated and deployed (audit:
`.agents/context/2026-07-23-mam-gate-violation-audit.md`; PLAN-061 / ADR-077 / DESIGN-027 D-09; **v0.90.0**
live via haynes-ops #2232). The `sync-mam-governor` CronJob is still **suspended** (haynes-ops #2231), gate
frozen CLOSED. **The MAM download block EXPIRED ~2026-07-25 02:23 UTC** — the hold is no longer needed.

- **WATCH 1 — un-freeze the governor:** mark haynes-ops draft PR **#2233** ready and merge it (removes
  `suspend: true`; widens `MAM_UNSATISFIED_BUFFER` 15→20 ⇒ pause 180 / derived resume floor 160 / dead band
  160..179 holds). Then `flux reconcile kustomization haynesnetwork -n frontend --with-source` (+ the
  helmrelease) and WATCH the first governor runs while the LazyLibrarian backlog drains: expect reopen only
  once unsatisfied < 160, re-pause at ≥ 180, and NO MAM violation. Transitions page via Pushover; verify via
  job logs (`kubectl -n frontend get jobs | grep mam-governor`) or Loki
  (`{namespace="frontend"} |= "mam-governor evaluated"`).
- **WATCH 2 — release-please app-token mint:** #483's mint failed because the Actions secrets held the WRONG
  app's credentials — the PR checklist pointed at the 1Password item `github-bot` (the older haynes-ops-bot
  app, no haynesnetwork installation; the failure annotation was the installation-lookup 404). The correct
  source is **`github-dev-bot`** (the haynes-dev-bot app, installed on all repos): `BOT_APP_ID` ←
  `GITHUB_BOT_APP_ID`, `BOT_APP_PRIVATE_KEY` ← `GITHUB_BOT_APP_PRIVATE_KEY`. Owner re-pasted from the right
  item 2026-07-25. **The merge push of the PR carrying this note is the validation**: the release-please run
  on main must pass its `create-github-app-token` step. If it fails again, diagnose via check-run annotations
  (`gh api repos/thaynes43/haynesnetwork/check-runs/<job-id>/annotations` — run logs are egress-blocked in
  the pod) and, if unfixable, revert #483 to restore the GITHUB_TOKEN path.
- **THEN — release PR #484** (0.90.1, docs-only): once the mint works, release-please's next main-push run
  re-pushes the release branch as haynes-dev-bot, which should un-park its CI from the old action_required
  approval gate; merge it when green (fallback: the one-time empty-commit unblock used on the v0.90.0 train).

**The pod is being shut down clean: every worktree committed/pushed, no scheduled checks lost
(all session crons had fired), all saga state on main.** Cold start = this block + the STANDING
ORDER below (the validation regime is on DAY 2 of 14 — run the daily check every session
through ~08-04). Deep context: `.agents/context/2026-07-21-overnight-handoff.md` (the
procedures + access facts) · `2026-07-22-validation-day2.md` (yesterday's verdict) ·
`2026-07-21-ytdrivarr-validation-regime.md` (the protocol).

**Board at shutdown:** the ytdl CUTOVER IS 100% + the donor RETIRED (config-manager gone,
haynes-ops #2182/#2209; ytdrivarr is the sole Peloton path — first unattended nightly GREEN:
144 added, fresh bearer, no drift, numbering superset) · ytdrivarr **v0.6.1** live (the *arr
console keyless on LAN at ytdrivarr.haynesops.com; per-activity Peloton sources; /metrics +
the Grafana dashboard `/d/ytdrivarr/ytdrivarr`; honest bearer thresholds warn 30h/error 52h)
· **MAM: the 185 GATE IS CROSSED (189) — the owner's 3-day countdown is RUNNING** (pool all
<72h; governor self-capped at the 200 ceiling; capacity/expansion is the next lever — OWNER'S
call) · GB day-2 clean (saturation-by-design; the collection-wants backlog drains ~13+/day —
322/441 NULL incl. the Expanse mains, quota-bound not broken) · haynesnetwork v0.89.1+.

**Notes for the next agent:** haynes-ops IMAGE AUTOMATION now auto-bumps ytdrivarr pins
(#2211) — merge+release and the cluster follows; don't double-bump. LANES: agents own
ytdrivarr; the OWNER owns Libretto/collections/haynesnetwork product (his sessions ship there
— ADR-075/076, v0.89.x were his). Open ytdrivarr items: the interpreted defaults on PR #20
(owner may veto) · issue #19 closable · watch the intermittent music-download noise (JVKE-class,
non-fatal). One archive branch `archive/health-test-variant` (ytdrivarr) holds an orphaned
test edit found at shutdown — probably superseded by merged #13; delete after a glance.
Worktrees under ~/work are all pushed/merged — safe for cleanup to eat.

## ▶ STANDING ORDER — THE YTDRIVARR VALIDATION REGIME (owner-mandated 2026-07-21; runs through ~2026-08-04)

**Every session in the window validates that ytdrivarr did not regress the old YouTube/Peloton
pipelines — "works just as good if not better, ESPECIALLY Peloton."** The full protocol,
baselines, regression definitions, and rollback levers:
`.agents/context/2026-07-21-ytdrivarr-validation-regime.md`. Instruments: the ytdrivarr
Prometheus metrics + the "ytdrivarr" Grafana dashboard (the owner reviews it too) + the console
Activity run summaries. Daily check: nightly Peloton cycle green (bearer < SLA, zero selector
drift, donor-scale discovery) · numbering NEVER re-keys (SEV-1) · all three downloaders
consuming with no 401s/bans · projections fresh and bounded. Log a verdict every session;
SEVs go to the owner immediately. Window closes ~08-04 → retire this block with a "validated"
verdict. (Cutover state as of writing: YouTube video+music LIVE on ytdrivarr; Peloton phases
A+B live, donor retirement gated on the first green nightly — haynes-ops #2182.)

## ▶ BOOKS FORMAT UNIFICATION: SHIPPED — BOTH STREAMS MERGED, ROLLOUT STAGED (updated 2026-07-21 — parallel thread; supersedes nothing below)

**Ratified 2026-07-20 over remote control ("Both, in parallel"), SHIPPED within hours.**
**ADR-075** (one Books wall: work cards via the pairing collapse, three-state Format seg,
pairing tiles fold into the anchor card) + **ADR-076** (Libretto multi-target `targets[]`,
recipe-id twin merge, `cat=` L1 live, the **Authors** category program) are Accepted AND
implemented: hnet **#460** (docs) + **#464** (Stream A — unified wall, merged collection cards,
migration 0071; full battery + dev:local drive verified, 390px/desktop clean) + **#465**
(v0.89.0, auto-merge queued — verify) · libretto **#13** (Stream B — multi-target + `cat=` +
`{title,author}` static entries + 21 author example recipes; 268 tests) · haynes-ops **#2197**
(libretto → `sha-eaa868a`). Stream A's Opus agent died on the session limit mid-build; the
coordinator finished inline. Full evidence + PR table:
`.agents/context/2026-07-21-books-unification-shipped.md`.
**DEPLOYED (same day, on the owner's flag — OPS-004's manual tag bump had been missed):**
haynes-ops **#2200** rolled hnet **v0.89.0** live (artifact-pair gate passed; migrations
applied; health ok); libretto **`sha-eaa868a`** confirmed running. The unified wall is LIVE.
**ROLLOUT EXECUTED (owner: "Do it"):** 11 twin pairs (not 5) converted to two-target + orphans
cleaned in ABS · 21 author recipes live (12 collections materialized, 9 await first holdings) ·
mirror re-synced (`collectionsRemoved: 11`, zero skips) · **219 collection wants minted** ·
libretto API nits filed SHORT (https://github.com/thaynes43/libretto/issues/14). Evidence in the
07-21 shipped note ("ROLLOUT EXECUTED" section).
**EVENING LEG (same day): pairing gap shepherded +11 (382→392) + the NZB dupe incident.**
Mint cap 25→100 live (haynes-ops #2204) · matcher author tolerances + Kavita writers author
fallback shipped (hnet #474 → v0.89.2, deployed #2207; null-author ebooks 54→0) · NZB Finder
duplicate-download warning root-caused (LL postprocess `Duplicate part 1` fail→re-snatch loop,
4 books) — SAB `no_dupes` was OFF on BOTH instances → now Discard; the live looper unqueued.
Full evidence + follow-ups: `.agents/context/2026-07-21-pairing-shepherd-and-dupe-guard.md`.
**NEXT:** (1) owner UX review of the live wall (390px + desktop) — the Authors chip + merged
franchise cards are live NOW; (2) after the 07:00 UTC GB reset, RE-APPLY the 21 author recipes
(apply loop rerun or manager Find-missing) so the quota-skipped canon acquisitions push to LL —
the 200 unmintable pairing wants also retry then at the new cap; (3) dupe-guard follow-ups: LL
failed-download BLACKLIST audit + stale part-file cleanup + the hnet want-cooldown guardrail
(design-worthy); (4) retired step: convert the 5 audiobook twin recipes to two-target
(KAVITA id survives; ABS twin `?deleteCollection=true`); (3) apply the 21 `examples/authors/`
recipes with real library ids (both targets, `category: Authors`, acquisition paced by the
shipped caps) — same API path the 07-20 batch of 25 recipes used. Plan of record:
`.agents/plans/060-books-format-unification.md`.

## ▶ YTDRIVARR DAY 1: DESIGNED, ACCEPTED, M1 + CONSOLE SHIPPED (written 2026-07-20 ~23:30 UTC — supersedes the block below)

**The ytdl platform went vision → accepted design → shipped skeleton in one evening.**
ADR-074 + DESIGN-045 ACCEPTED (#457/#458; Fable-reviewed; **Q-03 overridden: music FIRST-CLASS
from M2**; AGPL-3.0; own CNPG PG16). ytdrivarr repo: **M1 merged** (PR #1 — the C1–C8 contract
seam, typed registry, 8-table domain w/ `mediaKind`, X-Api-Key REST API + OpenAPI, both preset
families, atomic projection, trivial provider e2e, 44 tests) + **the operator console shell
merged** (PR #2 — FABLE-built per the division-of-labor ruling; Sources/Libraries/Runs/Health/
Providers + key gate; armed-remove two-step, zero-reflow; 58 tests; image `sha-68df68e`).
**Deploy STAGED: haynes-ops #2178 (draft, bumped to sha-68df68e) gated on TWO owner steps** —
the 1P item `ytdrivarr` (`YTDRIVARR_API_KEYS`) and the repo Actions toggle (allow Actions to
create PRs, for release-please). Then merge #2178 → flux → verify /health + console on LAN.
**Next build: M2** (YouTube takeover + first-class music; one owner nod = the music target).
Full arc + evidence: `.agents/context/2026-07-20-ytdrivarr-day1-build.md`.

## ▶ THE NEXT BIG THING IS RATIFIED: the ytdl platform (written 2026-07-20 ~21:00 UTC)

**PLAN-025 is SCOPED — the owner ran the scoping session tonight and ruled all four gates on
the recommended options:** *arr-shaped HEADLESS suite service (new repo, owner names+creates
it — Libretto precedent) · Peloton logic PORTED behind a plugin seam · SERVICE-OWNED state
(generates ytdl-sub configs, no git-PR path) · DIRECT member mutations with caps+audit (the
collections doctrine). Rulings + lifted gates: `.agents/plans/025-ytdl-config-manager-platform.md`.
Two Opus research dispatches were in flight at wrap (Q-02 ytdl-sub/yt-dlp source matrix ·
Q-03 donor-repo audit / Peloton plugin-interface requirements) — their reports land as dated
context notes; if missing, re-dispatch from the plan's Q text. NEXT: ADR + design doc off the
research → build saga. Also this evening: SSO wave 1 executed + ARMED (block below) and the
Open WebUI gpt-oss 500 fixed (stale hand-imported blob re-pulled; memory `ollama-ai-stack-ops`).

## ▶ SSO WAVE 1 (written 2026-07-20 ~19:30 UTC — supplements the block below; owner present)

**The next big thing is TRUE SSO (PLAN-058) — owner-picked; wave 1 executed same evening.**
DESIGN-041 is **Accepted** (all Q-01..Q-09 closed; #449 + the as-executed amendment). LIVE:
**Immich zero-click** (autoLaunch flipped, OAuth+mobile-URI verified first) · **OWUI zero-click**
(catalog deep-link via the audited writer) · **LAN Tautulli ×2 front doors: infra merged
(haynes-ops #2176) and verified — the ARM step is the owner's**: mark draft **haynes-ops #2177**
ready + merge, then LAN click-test both `*.haynesops.com` hosts (flips them open→admins-only).
Also: v0.88.4 shipped earlier (Music wall Collection chip removed, owner-ruled). Binding new
posture (memory `sso-authentik-only-posture` + the design amendment): **NO local accounts or
password break-glasses — Authentik-hard-dependent is accepted**; escapes are API-level reverts.
New design rule **D-11**: LAN-only apps NEVER gain a public ingress for SSO. Next on this
thread: owner arm+click-test → soak → Kavita role-sync leg (Q-06 tier table) + the
grant→login-policy sync ADR. Full state: `.agents/context/2026-07-20-sso-wave-1.md`.

## ▶ NEXT SESSION — start here (written 2026-07-20 ~17:15 UTC — the expansion day wrap; owner remote)

**v0.88.3 live-verified (15:44 UTC).** Today: the Collections saga's last legs LIVE-PROVEN +
new collections across **every** library type (Movies/TV via the first-ever Kometa write-path
fire · 25 new Libretto book/audiobook recipes · comics via a same-day Libretto series-grain
feature, "Invincible Universe" + "Scott Pilgrim" live) · **MAM 48→112 unsatisfied** (gate 185,
demand armed: 127 new collection wants) · the GB breaker re-tripped at 13:32 UTC and the REAL
root cause was fixed + deployed (#444: count PHYSICAL requests; the block below is
superseded-in-part). Full evidence + all PR numbers:
`.agents/context/2026-07-20-day-wrap-collections-mam-gb.md`.

**▶ THE #1 FOR TOMORROW (07-21), after the 07:00 UTC GB reset:** (a) the app breaker must
HOLD all day under the now-physical-accurate accounting — the REAL first clean day; (b)
Libretto's hourly wants pass re-resolves the **127 null collection wants** (its key quota
self-heals at reset — diagnosis: keys/projects all fine, it simply spent its own 1,000/day);
(c) force-search the freshly-resolved wants (cron 25/run/12h + a dispatch sweep, LL id-keyed
= GB-free) → MAM climbs toward the **185 gate → tell the owner when the 3-day countdown can
start.** A session-only cron is armed ~08:20 UTC; re-arm if the session died.

**In flight at wrap:** Libretto GB-broker hardening (429/5xx logged + retryable + additive
`quota_exhausted` reason — full-autonomy repo, PR/deploy rides its own train). **Owner items:**
keep-or-delete the two live "(verify)" Kometa collections (deleting live-exercises the delete
path) · the residuals list in the day-wrap note.

---

## ▶ GB QUOTA SAGA — RESOLVED, FIRST BUDGETED DAY VERIFIED (written 2026-07-20 ~12:50 UTC — SUPERSEDED-IN-PART same day: the breaker re-tripped 13:32 UTC on physical-vs-logical undercounting, fixed #444/v0.88.3; see the day-wrap note)

**The Google Books quota fixes WORKED on their first clean day (Mon 07-20).** In-cluster
verification ~12:44 UTC (full evidence: `.agents/context/2026-07-20-gb-first-budgeted-day-verified.md`):
the daily breaker HELD (no recurrence of the 07-19 08:32 UTC trip; zero daily-signature 429s all
day) · pairing minted 24–25/run every hourly run, 265/700 spent · goodreads enriched to its full
200 slice then `skippedBudget`ed cleanly (`failed:0` every run) · the parked book-fix SELF-HEALED
to completion at 09:43 (the v0.88.2 behavior live) · everything on v0.88.2 with budgets 700/200/100.

Fix stack (all live): v0.88.0 call-budgeter (`gb_call_budget`, migration 0070) + the KEY SPLIT
(haynes-ops #2159 — LazyLibrarian + Libretto on their own GCP projects; three independent
1,000/day quotas) + budget raise (#2160) + v0.88.2 transient-blip self-heal. Root-cause chain:
`.agents/context/2026-07-19-gb-quota-resolved.md`.

**Open residuals:** end-of-day confirmation at the next 07:00 UTC reset (session cron ~23:05 UTC
armed; the one theoretical late-day risk is retry amplification — logical worst case is exactly
1,000; breaker backstops) · optional retry-amplification cap (logical ≈ physical) · if the day
holds, the saga is CLOSED and the budgeter runs unattended. **Collection expansion is UNBLOCKED**
— Libretto now resolves on its own dedicated key, clear of the app's pairing/goodreads.

---

## ▶ COLLECTIONS DIRECT-ADD REWORK (written 2026-07-18 — owner rulings KILLED suggest→approve; docs landed, build queued)

**The shipped collections manager (`/integrations/collections` + the in-wall "Suggest a collection"
affordance + `suggest`/`manage`/`acquire` grants) is being TORN OUT.** The owner saw the suggest
affordance live and rejected the model: "it's not suggesting, it's adding, removing and editing
collections" (rulings: `.agents/context/2026-07-18-collections-direct-add-rulings.md`). Wherever the
blocks below reference the collections MANAGER / suggest flow / `/integrations/collections` /
suggest-manage-acquire, they are SUPERSEDED by the direct-add model.

**Docs landed (this branch, docs-only PR to main):**
- **ADR-072** (`docs/adrs/072-collections-direct-add.md`) — direct-add + cap-ticket-materialize +
  find-missing grant + Kometa auto-merge. **Supersedes ADR-069 (Kometa, Proposed) AND ADR-070
  (Libretto/manager, Accepted)** — both status lines flipped to "Superseded by ADR-072".
- **DESIGN-043** revised → direct-add + first-class `/collections` page (H1 renumbered from the
  mislabeled DESIGN-042). **DESIGN-042** revised → Kometa auto-merge (D-10). Glossary T-208..T-212
  added, T-199/T-200/T-202 marked Superseded. PRD R-225..R-227 amended.
- **PLAN-052** now carries the executable **PR4a/b/c** build plan with file-level scope.

**The new model (binding):** everyone adds/edits collections directly, capped at `collection_size_cap`
(PR3, default 25, configurable); admins = unbounded + delete; over-cap → a `collection_override`
ticket (ADR-050) carrying the full definition, admin one-click approve = materialize; find-missing is
a single per-collection `find_missing` role grant (the Books-actions FLIP grid) — default users can't
enable acquisition; Kometa within-cap grouping-only adds AUTO-MERGE the haynes-ops config PR (over-cap
+ find-missing stay human-merged); Books/audiobooks write direct via the Libretto API. First-class
`/collections` nav: Movies/TV/Books/Audiobooks + Tickets + Settings.

**Build sequencing (PLAN-052):** PR4a = teardown (`DROP collection_suggestions`, migration 0069) +
first-class page shell + Libretto direct add/edit + Tickets approve-materialize · PR4b = Kometa
auto-merge write path · PR4c = find-missing grant + cron force-search. Migration ledger: 0067 = PR3
(claimed), 0068 = reserved (books wanted-tiles), 0069+ = PR4. PR3 (`feat/collection-size-cap`,
migration 0067) is the backbone and ships as-is.

---

## ▶ NEXT SESSION — start here (written 2026-07-17 ~16:45 UTC — pre-pod-bounce handoff; owner present and bouncing the dev-env pod)

**Site live at https://haynesnetwork.com — v0.71.0 live-verified** (Home/Portal split + the kapowarr
schema fix). The comic Fix route is LIVE-PROVEN. One PR rides GitHub-side auto-merge through the
bounce; the FLIP completes tomorrow morning. Read the OWNER PROCESS RULING below — it changes how
UX work is verified.

**FINAL BOARD (post-wrap, ~18:00 UTC — supersedes FIRST MOVES item 1):** ALL PRs are WRAPPED —
**v0.72.0 live-verified** (books detail parity + the Home rule touch-up; health 200 in-cluster;
the books-sync enrichment pass fired post-deploy). ZERO open PRs on haynesnetwork and haynes-ops.
The #355 CI red was REAL: the parity screenshot seed wrote the guarded `book_requests` table
directly and the no-direct-state-writes invariant refused it — the seed was slimmed, never the
guard. #328 (stale PLAN-056 intake docs) closed as obsolete. FIRST MOVES reduce to: the 07:00 UTC
FLIP chain, the owner rulings, and the resolution gap. NOT yet live-verified per the ruling: the
Home rule position + the parity pages VISUALS (deployed + test-verified only) — verify on the
next authenticated look before calling them done to the owner.

**▶ FIRST MOVES:**
1. **PR #355 (books detail parity) AND PR #361 (Home rule touch-up: the perforated rule moves
   between the glance badges and the About tile — owner spec, D-23 amended, NOT yet live-verified
   per the new ruling)** — both auto-merge armed (GitHub-side, survive the bounce). Likely MERGED
   by the time you read this → release-please opens/updates the release PR →
   drive it (dance: close/reopen + re-arm; BEHIND: update-branch; artifact-pair gate) → haynes-ops
   image bump → flux reconcile hr `haynesnetwork -n frontend` → in-cluster health probe
   (`haynesnetwork.frontend.svc:3000/api/health` via a frontend-ns job; the dev pod cannot curl the
   public host). Its `test` lane failed once pre-rebase — if red again it is NOT auto-flake; read it.
2. **THE FLIP finishes tomorrow ~07:05 UTC** (or the moment the owner bumps the GB daily quota —
   Cloud Console → Books API → Quotas; still unbumped as of the bounce). Scoreboard:
   **comic ✓ LIVE-PROVEN** (fix 78446412, the full requested→monitored→auto_search→search_triggered
   trail, run through the production writers on v0.71.0) · **ebook** = "02 - Grave Surprise" fix
   sits `queued` and self-completes via the retry pass on the reset (the resolve hardening handles
   its "02 - " prefix) · **audiobook** = the owner (or a coordinator job, precedent above) re-fires
   "Whispers" (Dean Koontz item) — the hardened resolver now passes the author. When all three are
   green + the owner nods: **`setRoleBookActions` fix_book → all roles + open the `integrations`
   section.** Then DELETE memory `books-fix-flip-pending` (done).
3. **Owner rulings queue (he answers when ready):** DESIGN-041 Q-01..Q-08 (SSO rollout; Q-09
   RESOLVED: all three Plex servers allowed) · DESIGN-042 Q-01..Q-08 (Kometa contribution) ·
   PLAN-052 books-leg Q-01..Q-03 (suggest-grant rollout) · thin recipes keep/cut (mistborn 2/14,
   stormlight 3/18) · drop Trilogies from movies (estate has ONE "Trilogy"-named collection, 2
   members — title classification cannot populate it) · DESIGN-004 Q-04 (delete or keep the three
   dormant Plex catalog rows in /admin).

**▶ OWNER PROCESS RULING (2026-07-17, after the comic-fix debugging chain — BINDING):** "Is any
agent doing UI testing before throwing these at me?" — NO agent output is handed to the owner as
testable until it has been LIVE-VERIFIED end-to-end: drive the deployed feature yourself (the
production writers via a frontend-ns job — the fix-verification precedent — or Playwright against
`haynesnetwork.haynesops.com`), capture the evidence, and report results, never test requests.
Hermetic screenshots + mocked unit tests are NOT sufficient for user-facing flows — today a blind
mock (`result: z.null()`) sat green while every live comic fix failed.

**THE COMIC-FIX DEBUGGING CHAIN (today's big lesson, 3 layers deep):**
1. Kapowarr's task system was WEDGED by three poisoned pixeldrain queue rows that revived on every
   pod boot (stall → socket-block → task-queue lock). API deletes wedge harder. FIXED PERMANENTLY
   by SQLite surgery: HR-patch replicas 0 → job mounts the kapowarr PVC → `DELETE FROM
   download_queue` → replicas 1 (the full recipe is in memory `kapowarr-ops-doctrine`).
2. The fix resolver called GB with `author: null` at BOTH resolve sites → "Whispers" (Dean Koontz)
   wrong-resolved to Beckett's "Whispers of the Dead" and QUEUED THE WRONG BOOK into LL. Hardened
   in v0.70.1: item author at execute time, surname-token author guard, series-index prefix strip
   ("02 - Grave Surprise"), pre-colon fallback (un-blocks the Dead Ever After class).
3. `@hnet/kapowarr` validated the auto_search response as `result: z.null()` while Kapowarr v1.3.1
   returns `{id}` — every SUCCESSFUL live search fire reported as failure. Fixed in v0.71.0; tests
   pinned to the real shape. (The route had never been live-fired before today.)

**ALSO LIVE (v0.71.0 + v0.70.x):** the HOME/PORTAL split (logo → calm Home with greeting/scoreboard/
MOTD/About; `/portal` in the nav carries the launcher grid minus the three Plex server cards +
an inverted app.plex.tv web-player link — Plex cannot ever SSO via Authentik, plex.tv-only auth,
confirmed) · the collections manager + member suggestions (`/integrations/collections`, ships
Admin-only, grants suggest/manage/acquire) · Scott Pilgrim (6 color TPBs) + Guarding the Globe
landed via the direct Main Server path and are in Kavita + mirrored — the request row was
HAND-LINKED to the item (matcher gap: "Scott Pilgrim's Precious Little Life" ≠ series "Scott
Pilgrim"; backlog) · Kapowarr vol 1 left UNMONITORED deliberately (its filename parser cannot
match the color editions to issues; monitored ⇒ daily getcomics hammering for content we hold).

**STANDING ENGINEERING QUEUE:** the GB/LL RESOLUTION gap (M3 acquisition resolves ~0 wants — the
PLAN-059 addendum has three candidate directions, owner ruling wanted; acquisition left enabled on
the seeded recipes so it flows when fixed) · PLAN-059 churn investigation · the T-194 glossary
double-assignment reconciliation (move the SSO T-194/195/196 block to T-203+; flagged in the
changelog) · Kapowarr upstream issues worth filing (429 burst rate, the wedge class) · a docs-only
release PR may be accumulating — it rides the next train.

**Bounce notes:** all background watchers were STOPPED cleanly (nothing depends on this pod);
GitHub-side auto-merge carries #355; the persistent Grave-Surprise monitor was retired — the fix
completes via the sync retry pass with no watcher needed. Worktrees pruned. Memory index is
current (`kapowarr-ops-doctrine`, `authentik-forward-auth-doctrine`,
`coordinator-model-flip-watch` — READ that one: the Fable→Opus coordinator flip triggered at a
background-notification re-entry this morning; audit any flipped window BY OUTCOME). A canonical-
clone hygiene incident during this wrap (a failed && chain committed a stray gitlink to the STALE
local main and recreated a merged remote branch) was fully reverted — the ground rule stands:
worktrees only, and never chain `worktree add && cd` through a pipe that eats the exit code.

### Prior top block (2026-07-17 ~08:00 UTC)

## ▶ NEXT SESSION — start here (written 2026-07-17 ~08:00 UTC — the SSO + collections-saga night, owner retired ~07:00)

**Site live at https://haynesnetwork.com — v0.70.0 live-verified** (health 200 via a frontend-ns
probe against `haynesnetwork.frontend.svc:3000`; the dev pod cannot curl the public host). This
session shipped SIX releases (v0.68.1 → v0.70.0), stood up TRUE SSO on its hardest app, closed the
collections-program plans, and built + deployed Libretto M3. The board is clear for the next big
thing pending the owner rulings below.

**▶ OWNER MORNING LIST (short — all rulings + one UI test):**
1. **THE FLIP is UNBLOCKED.** The GB quota reset; the two queued fixes were root-caused as 429
   quota-weather hard-fails that PREDATED the ADR-067 breaker (so they landed `failed`, not
   `queued`) — reset to `queued`; **Whispers COMPLETED** (proves the fix path end-to-end).
   Owner fires ONE Fix in the UI → sees it work → **THE FLIP: `setRoleBookActions` fix_book → all
   roles + open the `integrations` section.** (Dead Ever After FAILED on a real GB resolve miss on
   its colon-subtitle title — PLAN-059 addendum has the safe pre-colon-fallback fix; re-fire under
   a cleaner title meanwhile.)
2. **DESIGN-041 SSO rulings Q-01..Q-09** (auto-login rollout) + **DESIGN-042 Kometa rulings
   Q-01..Q-08** (write-path merge human/auto, which builder types are member-suggestible, grant
   rollout, acquire-or-group-only v1).
3. **Two Tautulli owner-side steps to finish its zero-click** (front door is LIVE + gated to
   admins+Family; owner logs in fine via LAN): the credential is `admin` + a plaintext password
   in Tautulli config.ini (`http_hashed_password=0` set tonight) AND the two Authentik group
   attributes `tautulli_user`/`tautulli_password` on `family` + `authentik Admins` — verify they
   match. It worked end-to-end in a private window tonight (owner confirmed "smooth, got right in").
4. **Thin-recipe + Trilogies calls:** keep/cut mistborn (2/14) + stormlight-archive (3/18)
   (omnibus-only holdings); drop the Trilogies chip from movies too (the estate has exactly ONE
   "Trilogy"-named collection, a 2-book one — a title classifier cannot populate it).

**WHAT SHIPPED (six releases + SSO + Libretto M3):**
- **TRUE SSO — the Tautulli pilot is LIVE** (role-governed app login, DESIGN-041): Authentik proxy
  front door (dedicated outpost, git blueprint, admins+Family policy) + HTTP-Basic injection. Four
  debugging layers beaten (no basic-auth UI → config-rewrite-on-shutdown → hashed-password literal
  compare → **the generated forwardAuth middleware DROPS `Authorization`** — custom twin middleware
  adds it; haynes-ops #2090). **Kavita + ABS audited = already at target** (auto-login ON, all
  break-glasses verified; zero writes). Memory `authentik-forward-auth-doctrine` has the full
  gotcha list + the generalizable per-app pattern for the rollout.
- **Collections program CLOSED:** **PLAN-052 manager BUILT + LIVE (v0.70.0):** `/integrations/collections`
  — recipe list (builder badge, run health, acquisition puck), composer w/ ref-preview, apply/delete
  confirms, + the creative **"Suggest a collection"** member flow (pending → manage-approval). Role
  grants `role_collection_action_grants` (suggest/manage/**acquire** — the content-pull knob gated
  hardest), ships Admin-only. ADR-070/DESIGN-043, migration 0059, confined `@hnet/libretto` client.
  **Kometa provider DESIGNED (DESIGN-042/ADR-069, #348):** same manage/suggest/gate distilled to the
  live config's builder types, git-PR write path, folded into PLAN-052.
- **Libretto M3 acquisition BUILT + DEPLOYED** (libretto #7, sha-4437da2) + **NYT bestseller builder**
  (#8, sha-4bfed82): recipes now ACQUIRE their missing works via LazyLibrarian. **BUT the content
  pipeline does NOT flow yet** — see the resolution gap below.
- **v0.69.0:** collections chips mobile fix (no counts, "Franchise", no Trilogies on TV, one-line at
  320px) + collection provenance badges (457 kometa / 4 plex / 16 libretto / 7 kavita, live).
- **v0.68.1:** the Wings-misroute GB resolve guards.

**⚠ THE ONE OPEN ENGINEERING ITEM — the GB/LL RESOLUTION gap (PLAN-059 addendum, the next
Libretto-saga step):** M3 acquisition is mechanically perfect (paced 10/run, idempotent, honest
skips) but produced **~0 LL wants** across the seeded NYT + franchise recipes. Root cause: Libretto
has NO Google Books key (statelessness, by design) so it relies on LL's `addBookByISBN`, which
returns "No results" for NEW bestsellers (GB hasn't indexed the 2024-25 ISBN13s) AND `findBook` is
dead on this LL build (title path). So: new books fail by ISBN, older/franchise books fail by
no-ISBN + dead findBook. **Not a flag flip.** Candidate fixes (owner ruling): (a) an hnet-side
resolve broker — the APP has the estate GB key and resolves reliably (Whispers proved it); hand LL a
resolved volume id; (b) enrich the Hardcover builder to emit GB-indexed edition ISBNs; (c) accept
GB-indexed-only + let the daily retry catch new books as GB indexes them. **Acquisition is left
ENABLED** on the seeded recipes (manual-apply, capped, harmless) so it flows the moment this is fixed.
16 collections live + mirrored (12 Kavita reading lists + 4 ABS) from the earlier buildout.

**COMICS (from the prior block, DONE):** Invincible's full 25-TPB run is in Kavita + on the site
(fetched direct from getcomics Main Server; Kapowarr can't ingest — memory `kapowarr-ops-doctrine`).
Volume 4 UNMONITORED (re-monitoring resumes 429-hammering).

**DOC HYGIENE FLAG:** **T-194 is double-assigned on main** (Collection Provenance vs Estate
Auto-Login — both merged + referenced). Needs a dedicated reconciliation pass (move the SSO
T-194/195/196 block to a free range + update DESIGN-041 refs); flagged in the glossary changelog,
NOT silently renumbered.

**Working-rule adds:** driving the release train MANUALLY works (the in-repo script hard-cds to a
dead worktree + takes a feature-PR arg — fix it before trusting it): dance + BEHIND update-branch +
artifact-pair gate + haynes-ops bump + flux reconcile hr + in-cluster health probe · parallel Opus
agents on the SAME plan/doc numbers COLLIDE (two grabbed ADR-069/DESIGN-042 — the later-landing one
renumbers + resolves the glossary; the code PR references sweep with it) · SendMessage-resumed
subagents run as FABLE (session model) — fine for operational API work, NOT for the deep synthesis
they were spawned for (the resumed seeder flaked its report; I read the job logs directly) · book
fixes created before a breaker deploy can be stuck in a terminal state the retry pass won't touch —
requeue with an audit step · the goodreads-sync retry pass runs AFTER enrichment in the same job, so
a high-enrichment run can exhaust per-minute GB and starve the retry (PLAN-055 ordering follow-up).

### Prior top block (2026-07-17 ~05:30 UTC)

## ▶ NEXT SESSION — start here (written 2026-07-17 ~05:30 UTC — the overnight wave, owner intermittently present)

**Site live at https://haynesnetwork.com — v0.68.1 live-verified** (health 200, in-cluster probe;
the dev pod cannot curl the public hostname — probe via a frontend-ns job against
`haynesnetwork.frontend.svc:3000`). All four owner directives from the 02:15 handoff EXECUTED,
plus the comics repair finished. The board: PLAN-058 planned (DESIGN-041 merged, Q-01..Q-08 await
owner), PLAN-059 filed (LL format-mismatch churn), PLAN-040/052 enriched with research inputs.

**THE ONE REMAINING #1 — the GB reset chain (UNCHANGED, do first):** after 07:00 UTC (or sooner
if the owner bumped the GB daily quota — he asked about it ~03:20 UTC, no confirmation yet; if he
did, clear the `gb_quota_state` breaker row so the retry pass runs immediately) → v0.68.1's hourly
retry pass completes the two owner fixes (Dead Ever After, Whispers) → owner's ONE green Fix test
→ **THE FLIP: `setRoleBookActions` fix_book → all roles + open the `integrations` section.**

**Tonight, in order of owner impact:**
- **INVINCIBLE IS READABLE (the son's ask):** the complete 25-TPB run (v01–v25) is in Kavita
  (series "Invincible", Comics library) + mirrored to the site (books-sync 2,222 items).
  Kapowarr could NOT deliver it — see the doctrine below — the files came via a paced direct
  fetch from getcomics' Main Server (six.comicfiles.ru) into the volume folder (a documented
  acquisition-layer exception; "Guarding the Globe" extras moved to their own series folder).
  Kapowarr volume 4 is deliberately UNMONITORED (content present; monitoring it would resume
  429-hammering). FlareSolverr IS deployed + wired (runAsUser fix #2079, `flaresolverr_base_url`
  set) — for real CF challenges only.
- **THE COLLECTIONS WAVE: 16 live** (12 Kavita ordered reading lists + 4 ABS audiobook
  collections: HP, Throne of Glass, Outlander, Discworld, Sookie ×2, Wheel of Time, Bridgerton,
  ACOTAR, Dune ×2, Percy Jackson ×2, Stormlight, Mistborn, Hunger Games audio), all mirrored
  (books-collections-sync: 23 collections / 132 members resolved). Owner review: mistborn (2/14)
  + stormlight-archive (3/18) are honest-but-thin (omnibus-only holdings) — keep or cut.
  PLAN-052 now carries the proven live contract (ref-preview is the top composer win).
- **LIBRETTO D-04 SHIPPED AND PROVEN** (libretto #5 + #6): conservative flagged title fallback;
  harry-potter matched 6/10 (`matchedByTitle:6`; Sorcerer's/Philosopher's stays an honest miss).
  TWO deploy traps found: (1) the node's pull path serves a STALE `:latest` — libretto is now
  PINNED to sha-<commit> tags in haynes-ops (#2080/#2084/#2085 pattern; bump per deploy);
  (2) ANY WorkItem shape change must bump the `hardcover:series-works:vN` disk-cache key or a
  live pod serves pre-change entries for the full TTL (#6).
- **THE WINGS MISROUTE (v0.68.1's payload):** "The Serpent and the Wings of Night" (a NOVEL) had
  been GB-misresolved → durably comic-classified → routed to CV 100145 "Wings" (1982 Japanese
  magazine, 319 issues) whose auto-search caused the whole getcomics 429 storm. Fixed live (row
  un-comic'd → back on the LL route; junk volume deleted) + three guards shipped (#341):
  de-noised `intitle:` query, ≥60%-coverage resolve-title guard (the GB volume id is the LL
  addBook key — a wrong resolve could mint the WRONG BOOK), ≥2-token ComicVine overlap floor.
  DESIGN-028 amendment documents it.
- **PLAN-058 TRUE SSO planned** (#340, DESIGN-041): full estate inventory. Quick wins = Kavita
  `AutoLogin=true` + ABS `authOpenIDAutoLaunch=true` (both runtime flags, break-glasses verified).
  Seerr has NO stable OIDC upstream (watch seerr#2715); Tautulli needs an Authentik proxy front
  door (all-admin tradeoff). Q-01..Q-08 for the owner. Paperless is the reference implementation.
- **MAM RESEARCH (feeds PLAN-040):** freeleech does NOT reduce seed obligations — the unsatisfied
  cap is a CLASS attribute (NM 20 → User 50 → PU 100 → VIP 150). Optimal: minimum upload-credit
  spend to clear ratio 2.0 → earn Power User (~6x throughput) → maintain VIP (cap 150; a lapse
  drops to 100). Wedges: hoard, never buy. Owner verifies prices in-site before ANY spend.
  Full report: `.agents/context/2026-07-17-mam-vip-research.md`.
- **SAB sweep:** 27 searches fired (all Wanted books, both formats); governor correctly paused
  (15/15); pairing backfill draining at exactly 25/hr (~1,195 left ≈ 48h). Found PLAN-059 (the
  format-mismatch churn — Rework/Feeling Good re-downloaded 4+×/day; details in the plan).

**KAPOWARR DOCTRINE (hard-won tonight — memory `kapowarr-ops-doctrine` has the full version):**
getcomics 429s are BURST-RATE (its own link-check/auto-search bursts trip a CF rate rule;
FlareSolverr never helps — it only fires on 403+CF-challenge); the direct-link add
(`POST /api/volumes/<id>/download?link=<page>&force_match=`) is the only reliable ingest and only
for SMALL pages (a 151-link collection page can never ingest — the /dls/ resolutions alone trip
the rule); a stalled download WEDGES the whole API on any delete (remedy: pod restart; never
remove-all while downloading; boot-race is unwinnable); Pixeldrain caps ~1GB/stream/IP-day, Mega
rate-limits the cluster IP (API -6), Main Server (six.comicfiles.ru) is unlimited and alive.
`service_preference` is now GetComics-first, `concurrent_direct_downloads` 3. Batman vol 2 remains
monitored/wanted — its auto-search will 429 until Kapowarr upstream paces its requests.

**Working-rule addenda:** release-train: the in-repo script hard-cds to a dead worktree and takes
a FEATURE PR number — driving the release PR manually worked: dance (close/reopen/re-arm) +
BEHIND update-branch + artifact-pair gate + haynes-ops bump + `flux reconcile hr` + in-cluster
health probe (the full sequence is in this session's transcript; fix the script before trusting
it again) · docs PRs held mid-train then update-branch after · media/downloads-ns Jobs need the
restricted-PodSecurity contexts (frontend does not) · NFS media mount for jobs:
`gasha01.haynesnetwork:/hdd-nfs-repl` → `/data/cephfs-hdd` (nfs volume type warns but runs) ·
Kavita comics = library 2; Kavita search API finds series the FilterV2 page-walk also sees.

**Open next:** the GB chain + THE FLIP (above) · owner rulings: DESIGN-041 Q-01..Q-08, thin
recipes keep/cut, MAM spend go/no-go (in-site price check first) · PLAN-059 investigate ·
PLAN-052 build (contract enriched, scope-ready) · PLAN-040 build (research folded) · Kapowarr
upstream: consider filing the burst-rate + wedge issues.

### Prior top block (2026-07-17 ~02:15 UTC)

## ▶ NEXT SESSION — start here (written 2026-07-17 ~02:15 UTC — COLD-START HANDOFF; owner present, directives below are HIS)

**Site live at https://haynesnetwork.com — v0.68.0 live-verified.** Thursday totalled SEVEN
deployed releases (v0.62.0 About page → v0.68.0 collections/breaker/wanted-sort bundle; v0.67.0
tagged but image-superseded during a GitHub API partial), EIGHT plans to completed/ (049, 037,
050, 053, 057, 051, 055, 056), and **LIBRETTO** (github.com/thaynes43/libretto, AGPL, fully
stateless "Kometa for books") from design → M1 → M2 → DEPLOYED (media ns, pod healthy, real
Kavita+ABS targets authenticated).

**▶ OWNER DIRECTIVES for the next session (2026-07-17 ~01:50, near-verbatim): "plenty of Opus
usage so you can go hard dispatching them" —**
1. **Build out book collections** (Opus wave): curate/mirror more Kavita/ABS collections, more
   Libretto recipes, scope PLAN-052 (manager UI binds Libretto's live contract).
2. **Easy SAB grabs to build the library** (Opus wave): usenet-first acquisition sweep — the
   pairing backfill (1,519 candidates, 25/hr cap, env-tunable) + missing-list pushes; grow the
   book library aggressively while it's cheap.
3. **MAM bonus points/VIP:** owner has "a TON" and can buy VIP but "IDK what it means" —
   RESEARCH what VIP/wedges/upload credit do to seed obligations + what the governor can then
   afford (feeds PLAN-040's rank knob). OWNER-DIRECTED spends only.
4. **A FABLE agent plans TRUE SSO (PLAN-058, escalated): "SINGLE sign in"** through the site
   and every app it supports — auto-login everywhere, retire per-app "Log in with Plex"
   (Seerr/Tautulli are the named immersion breaks). Inventory → per-app remediation design.

**LIBRETTO state + the ONE known gap:** first real recipe ran (id `harry-potter`, manual,
saved): Hardcover builder returned the series PERFECTLY ordered (10 works incl. #0.5/#1.5);
run honest `warn`, **matched 0/10 — Kavita epubs expose NO scheme'd OPF ISBNs (the documented
M2 caveat) so identifier-only matching cannot hit.** NEXT: implement DESIGN-037 **D-04's
flagged conservative title fallback** (the ADR-065 noise-stripped-title + author matcher;
`matchedVia` flagged) in the Libretto repo, redeploy (`:latest`, restart pod), re-apply the
recipe → expect ~6-7/10 (Sorcerer's≠Philosopher's is an honest US/UK miss) → ordered reading
list lands in Kavita → the site mirrors it at :27. Ops: pod `libretto` (media), secret
`libretto-secret` (1P: libretto item + KAVITA_API_KEY in media-stack [a dedicated Kavita auth
key] + ABS token from audiobookshelf item), API via media-ns Jobs envFrom libretto-secret,
base http://libretto.media.svc.cluster.local:8080, Bearer LIBRETTO_API_KEY.

**COMICS (Kapowarr) — mid-repair, FINISH FIRST:** root cause of never-downloading: getcomics
429s everything (1,500+/6h; FlareSolverr absent). FlareSolverr DEPLOYED (downloads ns) but
first pod hit runAsNonRoot-vs-named-user — **UID fix PR haynes-ops #2079 (runAsUser 1000)
was merging at handoff; VERIFY it rolled**, then wire: PUT
kapowarr.downloads:5656/api/settings {"flaresolverr_base_url":
"http://flaresolverr.downloads.svc.cluster.local:8191"} (KAPOWARR_API_KEY in hnet secret,
frontend-ns job), DELETE /api/activity/queue/1 (wedged Scott Pilgrim), POST /api/system/tasks
{cmd:"auto_search", volume_id:3} (Hobbit) + volume_id:4 (Invincible TRADES cv 39340, added
tonight for the owner's son — 25 vols). SUCCESS = /api/activity/history gains its
FIRST-EVER entry. Later: Kapowarr Library Import over the Mylar3-era comics folders.

**07:00 UTC GB reset chain:** the two owner Fix Failed rows (Dead Ever After, Whispers) —
v0.68.0's retry pass (rides goodreads-sync hourly, 10/run) completes them automatically →
tell the owner → his ONE green UI Fix test → **THE FLIP: setRoleBookActions fix_book → all
roles + open the `integrations` section** (the standing #1). Owner may also raise the GB
daily quota in Cloud Console (Books API → Quotas; default 1,000/day).

**Kavita/SSO tonight:** FGTVMan fixed (Login+Bookmark+Download) + **Default Roles landed**
(future members provision working); owner's SSO acct maps to hnetadmin (break-glass =
OIDC-down fallback only); auto-login + role-sync-via-Authentik deferred INTO PLAN-058.

**Tooling:** the hardened release-train watcher is now IN-REPO at
`.agents/tools/release-train.sh` (usage: `bash .agents/tools/release-train.sh <PR#>`;
dance-aware [release-PR checks never start on GITHUB_TOKEN pushes → close/reopen],
BEHIND-aware [update-branch API], e2e-tolerant [advisory lane ignored]). New stall classes
learned: DIRTY needs a manual rebase; never run two watchers on one PR; never merge docs PRs
mid-train; a GitHub API PARTIAL (endpoint-family HTML 5xx, status page green) kills
release-please in 10-20s — recovery = any nudge commit to main (bot cannot rerun/dispatch).
Union-resolving parallel-track rebases: journal entries REBUILD as JSON (never text-union),
guard regex lines MERGE (never concatenate), verify brace balance + typecheck before every
`rebase --continue`.

### Prior top block (Thursday late evening)

## ▶ NEXT SESSION — start here (written 2026-07-16 LATE evening — the Libretto + scoreboard evening, owner present)

**Site live at https://haynesnetwork.com — v0.66.0 running; v0.67.0/v0.68.0 queued behind tonight's
GitHub API partial degradation (recovered; the wrap commit you are reading retriggers
release-please).** Evening shipped/staged, owner present throughout:

- **PLAN-057 scoreboard → completed (v0.66.0 LIVE):** estate play badges on the dashboard
  (all THREE Tautullis, 10-min memo, SSR-only; live-proven totals movie 3,480 · show 25,270 ·
  artist 2,316 · 18,922 hours). Label fix (Movies watched · TV episodes watched · Music plays)
  merged, rides v0.67.0.
- **PLAN-051 books collections mirror → merged #332 (v0.67.0 pending):** ADR-066, migration
  0056, Kavita collections + reading lists (ORDERED) + ABS collections on the three book walls;
  scoped-review MEDIUM (pagination-header fallback) fixed; deploy adds `sync-books-collections`
  CronJob :27. books.ts shares the latent header-fallback gap — follow-up in the plan file.
- **PLAN-055 GB quota breaker → merged #333 (release pending):** ADR-067, migration 0057,
  `gb_quota_state` singleton + guardedGbResolve seam; fixes QUEUE on dead quota + hourly retry
  pass (10/run) rides goodreads-sync; enrichment one-line skip; pairing mint cap preserved.
  **THE FLIP (books fix_book + integrations) is gated on: v0.68.0 deployed → owner one green
  Fix → flip both.** Root cause of the owner's two Fix Failed: GB DAILY quota (1,000/day
  default) exhausted; owner may raise it in Cloud Console (Books API → Quotas).
- **PLAN-056 wanted sort → merged #334 (release pending):** the pinning was DESIGN-029
  amendment-1's deliberate head-of-stream concat; now a server-side UNION with honest per-sort
  keys + All · Wanted only · Hide wanted `.seg` (`?wanted=`); DESIGN-029 amendment 3.
- **LIBRETTO M2 → merged (repo #2):** real Kavita/ABS targets (marker-in-description ownership
  VERIFIED writable everywhere; Kavita ISBN per-chapter with the OPF-scheme caveat),
  hardcover_series builder, 89 tests. **Deploy staged:** publish workflow merged (first run
  failed in the GitHub window — renudged), haynes-ops PR #2076 OPEN + gated on
  ghcr.io/thaynes43/libretto:latest existing. Owner filled 1P: HARDCOVER_TOKEN, NYT_API_KEY,
  LIBRETTO_API_KEY (libretto item), KAVITA_API_KEY (media-stack; a DEDICATED 'libretto' Kavita
  auth key, not the OPDS one), ABS token reused from the audiobookshelf item. Go-live: image →
  merge #2076 → check ESO sync → pod /health → first recipe (Hardcover series → ordered Kavita
  reading list). M2 flags: Kavita reading-list reorder base needs one live pass; sync account
  needs Promote for household visibility.
- **Owner items DONE tonight:** trash window → 7 days (audited setAppSetting job);
  Haynestower play totals on the About page (NAS Tautulli via the existing estate key);
  collection-visibility note ruled fine-as-is; PLAN-053 buckets ruled (six, crew→Director,
  show-all).
- **GITHUB INCIDENT DOCTRINE (~21:50–00:00 UTC):** a PARTIAL API degradation — one endpoint
  family (repos/runs-list/jobs/check-runs) returned HTML 5xx while PR/merge/GraphQL/workflows
  endpoints worked; status board stayed green. Fingerprint: release-please runs fail in
  10-20s; PR checks fine; images never appear. The bot CANNOT `gh run rerun` NOR
  `workflow_dispatch` (Resource not accessible by integration) — the recovery lever is a
  NUDGE COMMIT to main (docs PR), which retriggers release-please idempotently (it re-creates
  a merged-but-untagged release). Wrap commits double as nudges.

### Prior top block (Thursday evening)

## ▶ NEXT SESSION — start here (written 2026-07-16 evening — the collections + pairing day, owner present)

**Site live at https://haynesnetwork.com — latest release v0.64.0, live-verified.** Thursday ran the
owner's "churn through something good" directive as TWO PARALLEL TRACKS, both shipped + live-validated:

- **PLAN-037 Collections → completed/ (v0.63.0, #316/#314/haynes-ops #2072).** Mirrored Plex
  collections (ADR-064 — the owner DOCTRINE: external software is ALWAYS the collections source
  of truth, the app only syncs; extends hard rule 4), Collections group-by view on Movies/TV.
  LIVE: first sync mirrored **461 collections / 7,910 members** from HOps Plex; the
  adversarial-review paging hardening exercised immediately (two 1,300-member Kometa collections
  truncation-flagged, never reconciled). `sync-collections` CronJob :57. Follow-up: paged member
  reads for >1000-member collections.
- **PLAN-050 Pairing → completed/ (v0.64.0, #317/#318/haynes-ops #2073).** Book⇄audiobook format
  pairing (ADR-065): conservative full-title matcher (review-hardened vs franchise mispairs),
  dual consume buttons, coverage badges, system wants (origin='pairing'), estate-wide auto-mint
  PACED 25/run (owner ruling). LIVE: first run **paired 321, queued 1,519 candidates, minted the
  exact 25 cap; 24 unmintable on the exhausted GB daily quota** (designed degradation — resumes
  at the 07:00 UTC reset). `sync-format-pairing` CronJob :32. Residual: GB-429 circuit breaker.
- **v0.62.0/v0.62.1 (overnight + morning): the About/Help page** (PLAN-049 completed/) + the
  owner's copy-tone pass (rules now in memory: no em-dashes, no names, "cluster" not k8s, links
  everywhere).
- **Roadmap ratified + researched:** PLAN-051 (Kavita/ABS collections mirror — queued),
  PLAN-052 (collection-manager integration — scope-ready; git-PR write path, --validate-file
  gate, --run-files run-now), **PLAN-053 (Collection Type facet — READY TO BUILD, both Qs
  resolved: six buckets, crew folds into Director; wall shows all, chips filter)**, and the
  PLAN-043 books app: **named LIBRETTO (owner 2026-07-16), headless API-first service + minimal
  built-in UI — DESIGN PHASE OPEN.** Kometa deep research filed
  (`.agents/context/2026-07-16-kometa-integration-research.md`).

**EVENING ADDENDUM (same day):** **PLAN-053 → completed/ (v0.65.0)** — six-bucket Collection
Type classifier + Type chips, live with all 461 collections classified. **LIBRETTO IS BORN:**
repo github.com/thaynes43/libretto (AGPL-3.0, owner-created), design ratified through THREE
owner rulings (SQLite → then FULLY STATELESS Kometa-style — the targets are the state store,
LL is the acquisition ledger, YAML recipes, no DB ever — DESIGN-037 amended #324), **M1
walking skeleton MERGED with green CI** (46 tests, contract REST surface, marker-based
ownership, fake target; M2 next = real Kavita/ABS clients + the Kavita description-field
spike + Hardcover series builder). Owner provisioned HARDCOVER_TOKEN + NYT_API_KEY (1P
`libretto`, HaynesKube; NYT secret NOT needed). New stall class for the train doctrine:
**DIRTY** (real conflict — a feature branch racing its own docs PR on the same plan file;
watcher detects BEHIND but DIRTY needs a manual rebase). Train also learned: never run two
watchers on one PR (double-dance risk — TaskStop the old one first).

**NEXT (owner-agreed order):** finish any Libretto design docs in flight → PLAN-053 build →
PLAN-051 → PLAN-052. Libretto design runs parallel to hnet builds (separate repo, docs-only).

**Release-train doctrine (hardened today, script at scratchpad/release-train-v3.sh):** the
watcher is now dance-aware (release-PR checks never start on GITHUB_TOKEN pushes — close/reopen),
**BEHIND-aware** (branch protection requires up-to-date branches; auto-merge silently stalls —
the watcher now calls update-branch), and **e2e-tolerant** (e2e is advisory; local ground truth
2026-07-16: 156/156 pass — the CI e2e lane red is environmental). Lesson: never merge docs PRs
while a train is mid-flight (knocks the release PR BEHIND). Parallel-track rebases: migration
journal entries + guard regex families + SYNC_RUN_KINDS CHECKs conflict — the SECOND track's
CHECK rebuild must be the UNION of kinds; union-resolve regex lines by MERGING not concatenating.

**Owner items still open from the overnight block:** THE FLIP (books fix_book + integrations
section), Haynestower play totals (Q-06 TODO slot), Panels-iOS + Plex-language-recipe
validation (About page flags), trash_default_window_days → 7 if wanted, collection-existence
visibility note (DESIGN-035 D-03 — item-level access surfaces an HOps collection title to
non-HOps users; confirm or tighten).

### Prior top block (Wednesday overnight)

## ▶ NEXT SESSION — start here (written 2026-07-16 ~06:00 UTC — Wednesday overnight run, owner asleep)

**Site live at https://haynesnetwork.com — latest release v0.62.0, deployed + health-verified.**
The owner directed the overnight build at cold start: the **About/Help page — PLAN-049 SHIPPED
(v0.62.0, feat #307 + release #306 + haynes-ops #2068)**: an inverted "About haynesnetwork.com"
tile above a perforated rule on the dashboard (R-206) + the ungated mobile-first `/about`
accordion (R-207) — intro + haynes-ops pane, then Plex Servers / Fix & Activity / Tickets /
Trash (reads the LIVE `trash_default_window_days`) / Requests / Goodreads / Kavita / ABS /
Plex best practices / Plexamp, all in the owner's voice from three Opus fact sheets (code,
external docs, play totals). ADR-063 / DESIGN-034 / R-206..207. Live proof: pod Running
v0.62.0, `/api/health` 200, unauth `/about` → `/login`; authenticated visuals = hermetic
screenshots (the sanctioned substitution; sent to the owner's session).

**OWNER MORNING QUEUE (answers via remote-control; page edits are quick PRs):**
1. **Review /about live** + the 5 screenshots in-session. Feedback → polish PRs.
2. **THE FLIP (still #1):** books `fix_book` via `setRoleBookActions` after your Fix UI test —
   **and now also flip the `integrations` section to member roles** (PLAN-049 Q-07): the About
   page teaches everyone Goodreads, but the tab is still Admin-only.
3. **Q-06 Haynestower play totals:** NOT obtainable in-cluster (the two Tautullis watch
   PlexOps/K8plex only; Haynestower history lives on the NAS). Your NAS Tautulli → Libraries
   shows per-section total plays — text the three numbers, they slot into a ready TODO.
4. **Q-04 Panels-on-iOS steps** (flagged in-page until you test) · **Q-05 Plex language
   recipe** (flagged; research verdict: **Plex has NO "prefer original language" option** —
   recipe = auto-select ON + Preferred audio English + Subtitle Mode "Shown with foreign
   audio"; manual per-title pick persists). · **Trash window:** code default is **21 days**;
   if you want 7, set `trash_default_window_days` — the page reads the live value.

**Working-rule lessons (tonight — release-train, BOTH new):** (1) **release-please can RACE
GitHub's commit indexing** — the run triggered by a merge computed the release WITHOUT that
merge's commit (#306 opened as 0.61.1 missing the feat); fix = any fresh push to main
recomputes (we used the queued fix.ts stale-comment cleanup, #308). (2) **Release-PR checks
NEVER start on release-please's own push** (GITHUB_TOKEN pushes don't trigger workflows) —
auto-merge sits BLOCKED with "no checks reported" forever; **the dance = `gh pr close` +
`gh pr reopen` (App-token events DO trigger CI) + re-arm auto-merge.** Any release watcher
must include the dance before waiting on the merge. Flux names: source `haynes-ops`
(flux-system), kustomization+hr `haynesnetwork` (frontend); deploy = `haynesnetwork-main`.

**Estate (overnight checks):** MAM governor: the gate **reopened overnight then re-paused
05:34 UTC** (15 unsatisfied / threshold 15; 15 seeding <72h; 0 downloading) — correct; it
reopens as the Maas six mature. CoBaB audio + Foundation ebook remain OWNER-DIRECTED next-batch
grabs. **GB quota still 429 at 05:41 UTC** — resets midnight Pacific (07:00 UTC); the Hobbit
comic re-classify check (`comicsRouted≥1`) belongs to the first post-07:00 goodreads-sync (a
log watcher may already be armed — check /tasks). The Other Emily / Kingdom of Ash / Hornet
Flight straggler checks: still owed. **Model-watch:** all three Opus dispatches
transcript-verified `opus-4-8`; the documented SendMessage-resume flip reproduced exactly
(resumed fact-sheet agent tail ran Fable — accepted knowingly, assembly-only tail).

### Prior top block (Wednesday night)

## ▶ NEXT SESSION — start here (written 2026-07-15 Wednesday NIGHT — overnight cold start)

**Site live at https://haynesnetwork.com — latest release v0.61.0, live-verified.** Wednesday shipped
FIVE releases (v0.57.0 → v0.61.0), all from the in-cluster dev-env pod, owner remote-controlling.
Read the midday block below for the morning/afternoon detail; tonight's state:

**LIVE tonight (v0.61.0):**
- **PLAN-041 books/audiobooks/comics Fix (ADR-062/DESIGN-033, #304):** Fix button on
  `/library/books/[id]` (reason modal → audited `book_fix_requests` → confined LL/Kapowarr re-grab;
  migration 0052; 25/user/hr books budget; one-open-per-item). **ADMIN-ONLY — ⚠ THE Q-01 FLIP IS
  THE #1 OPEN ITEM:** owner tests the Fix in the UI, then `setRoleBookActions` grants `fix_book`
  to all roles (owner ruling: "if it works it'll be available to everyone... just don't want to
  forget to flip it"). Live-validated (fix c7a0fe19, PHM, controlled fire+revert).
- **Fix budget 25/user/hr** — both *arr (#303, Opus-dispatched) and books.
- **v0.60.0 ticket media locator + v0.59.0 digest/comic-fix + v0.58.0 ticket emails + v0.57.0
  goodreads sweep** — all validated earlier (midday block).

**THE ABS EVENING INCIDENT (closed, midday-block addendum):** web player flush-on-abrupt-close eats
progress (server-proven); **AudioBooth adopted** (`audiobooth://oauth` in ABS mobile redirect URIs,
SSO verified); 810 audiobooks language-patched; upstream sendBeacon issue DRAFTED not filed
(owner's call). Tell mia: AudioBooth, or pause-before-close. Kavita ebook reading UX: due a look at
OPDS readers (Yomu) — Kavita's web reader has no real pagination feel (owner hit it on PHM; the
epub itself is FINE — retail epub3; it was reader Layout Mode, but even 1-Column "sucks" per owner).

**OVERNIGHT/TOMORROW QUEUE (owner cold-starting overnight):**
1. **THE FLIP** (after owner's UI test of the Fix — one `setRoleBookActions` call per role + a
   screenshot check; then move PLAN-041 → completed/).
2. **Morning checks:** GB quota RESET (the Hobbit comic should re-classify + route on the next
   goodreads-sync — verify comicsRouted≥1); MAM gate reopened overnight? (Maas 6 matured Wed eve —
   check governor unsatisfied; CoBaB audio `Yp9GDwAAQBAJ` + Foundation ebook `Q-41ugEACAAJ` are the
   owner-ruled next-batch candidates, OWNER-DIRECTED grabs only); The Other Emily audio re-search
   (fired Wed) — landed? Also Kingdom of Ash ebook + Hornet Flight ebook wants.
3. **Builds:** PLAN-040 (governor admin knob — scoped, next release-sized item); PLAN-043 saga next
   phases (scope WITH the owner); F-11 English spot-check; the member-persona e2e red; epub-QA
   detection spike (Q-06, deferred); Mode-2 quarantine-assist ADR (Q-07, deferred).
4. **Owner items:** ABS upstream issue (draft ready); nightly digest fires 21:05 (first real one
   whenever failures exist); PLAN-035 admin email = admin@haynesnetwork.com confirmed.

**Working rules addenda (tonight's lessons):** haynes-ops main is PR-only now (branch+PR+auto-merge;
flux-local checks ~3min) · OPS-004 §1b sig-probe needs `Accept: application/vnd.oci.image.manifest.v1+json`
· HelmRelease upgrade LAGS the kustomization apply — reconcile hr again + re-read before declaring
a stall · release-train pattern: single background watcher does dance→merge→run→pair · GH_TOKEN
stale in shells (`export GH_TOKEN="$(cat /creds/gh_token)"`) · a REAL coordinator Fable→Opus flip
happened 2026-07-15 ~22:50 — the OWNER caught it (probes can't); he reset via /model; keep watching
· one full-suite embedded-PG boot flake (plex-registry) — rerun before diagnosing.

### Prior top block (Wednesday midday)

## ▶ NEXT SESSION — start here (written 2026-07-15 Wednesday midday, owner-present remote-control session)

**Site live at https://haynesnetwork.com — latest release v0.57.0, live-verified.** Wednesday-morning
session (first from the in-cluster dev-env pod): the queue's #1/#2/#3 all executed with the owner
present. State:

- **v0.57.0 SHIPPED + LIVE-VALIDATED** (#289 → release PR #286 → haynes-ops PR #2063): the LL-status
  reconcile was a **silent no-op since PLAN-044** (the deployed LL build `version-40a389ea` has NO
  `getBook` command; the tolerant schema ate the 405) — now reads ONE `cmd=getAllBooks` map per sync.
  Plus the owner-directed **Skipped-want usenet-first sweep**: raw-`Skipped` live wants are re-queued +
  re-searched each sync (SAB takes the load; MAM gap-fills only when its gate is open; `Ignored`/`Matched`
  never swept — the dead-end Missing UX keys on `Ignored` now). **Validated in prod: `requeued:10`,
  LL both-Skipped 14→4** (the 4 left are LL-native F-10 deferred items, correctly untouched), governor
  steady (15/15, gate closed, 0 downloading). DESIGN-028 amendment documents it.
- **SMTP (F-04) UNBLOCKED ✅** — owner created the 1P `smtp` item (SMTP_HOST/PORT/USER/PASS/FROM,
  HaynesKube vault, estate-shareable); wired into `haynesnetwork-secret` via haynes-ops PR #2063 and
  **ExternalSecret synced clean** (field names validated). PLAN-035 + the PLAN-048 nightly digest are
  now buildable.
- **PLAN-044/045/046/047/048 RATIFIED (owner, 2026-07-15) → filed to `completed/`.**
- **Owner rulings closed:** Orwell essays = **DROP** (recorded in the F-10 audit; quarantine keeps the
  file); haynes-ops-bypass request withdrawn.
- **MAM landings verified (morning scorecard):** RUN-5 batch + overnight all landed (Grey e+a, Never a,
  Hooked e+a, RPO e+a, PHM e+a, Skin in the Game e, QoAD a, Drums of Autumn re-import 07:38, Pillars of
  the Earth e). **Stragglers:** The Other Emily (a) downloaded-but-not-imported ~17h (watch); Heir of
  Fire (a) re-set to Wanted (LL retrying); Kingdom of Ash (e) still Wanted; Hornet Flight (e) 2 fails,
  retrying. CoBaB (a) + Foundation (e) stay budget-deferred (owner-batch when the gate reopens — the 6
  Maas torrents mature Wed evening).
- **Doctrine updates (learned live):** (1) **haynes-ops main is now BRANCH-PROTECTED** — PR + flux-local
  checks required; "forward-only commits to main" is DEAD, use branch → PR → auto-merge (worked in ~4 min);
  (2) OPS-004 §1b sig-probe needs `Accept: application/vnd.oci.image.manifest.v1+json` or GHCR 404s a
  signature that EXISTS; (3) the dev-env pod's kubectl SA has scoped writes (pod delete, HR/GitRepo patch
  → in-pod `flux reconcile`, job create → CronJob triggers); Playwright must target
  `haynesnetwork.haynesops.com` (prod hostname unreachable in-cluster); GH_TOKEN in-shell goes stale —
  re-export from `/creds/gh_token`.
- **Watch/investigate:** Kapowarr `/volumes` HTTP 500 routing "The Hobbit" comic (persistent across
  runs); The Other Emily import; GB 503 bursts (known, retried); e2e-red member-persona investigation
  (unchanged); Goodreads facet lag (reconcile fix may improve it — re-check before scoping).
- **PLAN-035 SHIPPED + LIVE-VALIDATED (v0.58.0, same day):** email outbox channel (ADR-060 /
  DESIGN-031 / migration 0049) — admin-on-create to admin@haynesnetwork.com (owner-confirmed the only
  deliverable mailbox) + author opt-in (user-menu toggle, default OFF) + per-channel disabled-safe
  drainer. Prod validation ticket 5c94e8e1 delivered `sent:2, failed:0` over the real Google relay.
  NOTE the HelmRelease upgrade LAGS the kustomization apply — re-run `flux reconcile helmrelease
  haynesnetwork -n frontend` and re-read the deploy image before declaring a roll stuck.
- **AFTERNOON CLEANUP RUN (owner-directed, all four DONE):** (1) The Other Emily — LL cannot import
  the multi-part "Chapterized" torrent layout (silent postprocess skip + importBook false; debug-log
  proven); snatch reset to Wanted + re-searched, seeding payload intact. WATCH: it may re-grab the
  same torrent. (2) Kapowarr Hobbit — SQLite "database is locked" (pod restarted) + the REAL bug:
  GB-outage declassified comics — fixed (durable comic_status, #295); Hobbit reclassifies when GB
  quota resets (GB hit its DAILY 429 today — go easy on manual goodreads-sync). (3) **Nightly
  failure digest SHIPPED (v0.59.0)** — `failure-digest` CronJob 21:05 + email channel; validated
  live (clean ledger ⇒ silent). (4) **PLAN-038 SHIPPED (v0.60.0)** — ADR-061 locator + compose
  leaf-or-scope drill; migration 0051 DELETED pre-locator tickets (Q-03); live locator ticket
  c2a20a02 ("Gray" S1, safe to close); ytdlsub/books targets deferred (DESIGN-032 Q-04).
  Coverage note: Goodreads 52%→85% after the sweep. Releases today: v0.57.0→v0.60.0.
- **EVENING INCIDENT (closed same night): ABS progress loss + missing Matilda.** Root cause =
  the ABS WEB player's flush-on-abrupt-close (session in memory; persists only on periodic sync /
  clean Pause; killed tab ⇒ nothing — owner repro'd both directions). NOT the app / storage / a
  stale restore (the 07-10 volsync bootstrap seeded an EMPTY first-deploy repo — setup-wizard
  timeline proves it; pre-existing history never existed). mia's "lost" history was never written
  (iOS-Safari short sessions). FIXES: **AudioBooth adopted** (native iOS client; `audiobooth://oauth`
  added to ABS `authOpenIDMobileRedirectURIs`, SSO verified — OPS-012 addendum) · 810/844
  audiobooks patched language=English via ABS API (the Language facet was hiding items — the
  "missing Matilda"; mirror resynced) · upstream sendBeacon issue DRAFTED not filed (owner's call)
  · household guidance: native app or pause-before-close. Both Opus investigation agents were
  clean dispatches (transcript-verified opus-4-8).
- **Next builds queue:**
  PLAN-038 (scoped), PLAN-040, F-11 spot-check, PLAN-043 next phases (scope with owner).

### Prior top block (Tue-night wrap → Wednesday cold start)

**Site live at https://haynesnetwork.com — latest release v0.56.0, live-verified.** The Mon-eve →
Tue-night run shipped **ELEVEN releases (v0.47.0 → v0.56.0)**. Chronicles, in reading order:
`.agents/context/2026-07-14-session-6-wrap.md` (overnight: v0.47–v0.50) →
`.agents/context/2026-07-14-tuesday-daytime-wrap.md` (+ its evening/late-night addenda:
v0.50.1–v0.56.0). Memory is indexed.

**What is LIVE now (the compressed map):**
- **Library**: views/grouping + per-user sort/filter + watch/read facets + A–Z rail (PLAN-029,
  ADR-051/052/053); group-card art (ABS author portraits, genre glyphs, ADR-041 idioms).
- **Integrations** (avatar menu): Goodreads per-user linking → ALL-shelves auto-acquisition
  (owner's no-gate ruling) → LL both formats / comics → Kapowarr (ADR-055/056/057); wanted items
  inline in Library walls as Movies-anatomy cards + wanted DETAIL pages w/ per-format Force-Search
  (#264); **ENABLED FOR ALL ROLES (owner, DB-verified Tue night)**.
- **The card system** (PLAN-047, ADR-058): typed BaseCard family in `apps/web/components/cards`,
  ESLint anatomy guard, card-gallery drift-CI — extend via typed props + gallery entries, NEVER fork.
- **Activity** (PLAN-048, ADR-059/DESIGN-030): Library→Activity tab, all sources (books/LL+SAB,
  *arrs, Kapowarr), per-source failure isolation, role-gated actions
  (`role_activity_action_grants`), clickable cards, Fix-grammar live progress (adaptive 2.5s/5s
  poll), live-state-precedence (`formatLiveWins` — an active grab never reads "Missing").
- **Nav** (v0.56.0, DESIGN-004 D-22): 4-tab bar Home·Library·Tickets·Trash (fits 320px);
  Integrations+Metrics in the avatar menu (role-gated); **Helpdesk→Tickets RATIFIED**
  (HELPDESK_NAME flip; routes/grants untouched).
- **Books pipeline**: import contract fixed + documented (OPS-013 §11: `sab_cat=lazylibrarian`;
  the 42-stranded incident → 39 imported); F-10 language purge done (58 quarantined, 57 re-grabs);
  **MAM gate OPEN** (Tue ~22:30Z cascade; 6 Maas torrents mature Wed eve; LL retries the 7
  poisoned titles overnight — check landings in Activity).
- **Ops doctrine (hardened Tue)**: deploy gate = ARTIFACT PAIR (OPS-004 §1b); release-dance
  guardrails incl. the autorelease-label check (§1c); HelmRelease remediation retries 10; kyverno
  alert = sustained-denial only; WebKit login mitigation stands (OPS-009 — re-audit lowering
  suspects on authentik image bumps).

**WEDNESDAY QUEUE:**
1. **Owner ratification sweep** → on thumbs-up, file PLAN-044/045/046/047/048 to `completed/`
   (all live; screenshots reviewed in-chat throughout Tuesday).
2. **Verify overnight MAM landings** (the 7 poisoned titles + 3 F-09 corrupt + old ToG queue) via
   Activity/LL history; governor should breathe (re-close near cap) on its own.
3. **Owner rulings open:** Orwell essays queue-or-drop (GB `PqGMFPCiBEsC`); Tickets-page h1
   doubling — trim on request; Q-03 comics-activity gate (rides `books`; one-field flip);
   qB 5.2.1 on MAM Approved Clients; Kavita "Save Media As"=WebP; Safari TOTP retest;
   **SMTP (F-04) = still the ONE 1P blocker** (unlocks PLAN-035 + the 048 nightly digest);
   someday: MAM "Not Connectable" IPv4 (Mullvad has no port-forward).
4. **Next builds:** PLAN-043 saga next phases (content-sync/coverage, book⇄audio pairing, Trakt
   research); PLAN-038 (scoped, dispatchable); PLAN-040; F-11 post-import English spot-check
   (Opus-able); the e2e-red-on-main member-persona investigation (library tabs hidden in the
   hermetic stack — evidence lists in the 047 scratchpad); Goodreads status-filter facets still
   bucket by snapshot (display is live-true; facet lag = saga item).

**Working rules (as updated Tuesday — full text in `haynes-ops/zprompt.md`):** every turn ends
with the reply · model watch: probe before every dispatch/merge/mutation + transcript
ground-truth Opus dispatches (two transient override flips Tue; retries cleared both) ·
**UX gate:** reference-pinned briefs + agent side-by-side proof + coordinator visual diff BEFORE
any UX deploy (`ux-reference-anatomy-gate`) · release train per OPS-004 §1b/1c + un-strand
watchers · haynes-ops pull-first/forward-only; flux names source=`haynes-ops`,
kustomization=`cluster-apps`, helmrelease=`haynesnetwork -n frontend`.

### Prior top block (session-6 overnight wrap)


**Site live at https://haynesnetwork.com; latest release v0.49.0 (three shipped Monday:
v0.47.0 → v0.48.0 → v0.49.0, all live-verified).** Session 6 ran Mon 18:00 → Tue ~03:00 on the
fresh weekly budget. **Full chronicle: `.agents/context/2026-07-14-session-6-wrap.md`** — read
it. Headlines: **PLAN-029 SHIPPED COMPLETE (v0.47.0)** — released_at + per-user prefs +
watch/read seam (#243, Opus) + the whole views/grouping/facets/A–Z UX (#245, Fable), owner
ratified; **group-card ART (v0.48.0, #249)** — ABS author portraits + genre glyph tiles (owner
ran "Match all authors" overnight — VERIFY the live author wall); **THE WEBKIT LOGIN CRISIS
CLOSED** — owner ruled Option A, the nesting-lowering initContainer shipped (markers → 0),
**compat mode REVERTED, old-WebKit native 3/3 green, Plex-first ordering self-healed** (his
hard criterion), `%(theme)s` fixed, upstream comment POSTED (goauthentik#19814), PLAN-042 →
completed/ (watch: re-audit lowering "suspects" on authentik image bumps — OPS-009);
**F-10 EXECUTED** — 58 foreign quarantined (content-scanned, not tags), 57 English re-grabs
queued (34 landed same night), **LL→SAB was silently 404-ing and got fixed live**
(`SAB_SUBDIR=''`), German re-poisoning blocked (REJECT_WORDS hardened; **7 titles need
MAM-English when the gate reopens ~Tue eve**), Orwell-essays ruling OPEN; **the INTEGRATION
TAB SAGA founded (PLAN-043) + its Goodreads MVP BUILT AND DEPLOYED (PLAN-044, v0.49.0)** —
app-side shelf-RSS sync, no-gate Missing flow, coverage %, manual search, comics parked;
`sync-goodreads` CronJob `:41` + LL/GB keys wired (haynes-ops `dddd2126`).

**TUESDAY #1 — PLAN-044 LIVE ACCEPTANCE (owner-present, ~15 min):** /integrations as admin →
link `goodreads.com/haynesnetwork` (user id **202652880**, to-read shelf PUBLIC, 6 items incl.
2 comics) → run `sync-goodreads` → verify LL Wanted both formats + coverage math + Missing/
"Search again" (audited) + comics parked + governor untouched → move PLAN-044 to completed/.
Then: F-10 tail (gate reopens ~Tue eve → the 7 MAM-English titles; F-11 spot-check candidate),
next builds (PLAN-038 dispatchable; saga next phases), standing owner items (SMTP F-04, qB
5.2.1 Approved Clients, Helpdesk ratify, Kavita WebP, Safari TOTP retest, MAM "Not Connectable"
IPv4 = Mullvad-no-port-forward decision someday).

**Mechanics (fresh confirmations):** release image builds ride the release-please run on main
(NO tag runs — don't watch for them); flux source = `haynes-ops`, kustomization =
`cluster-apps`; every release PR needs close/reopen; up-to-date-branch strands everything —
run un-strand watchers. Probes all clean all session; the model-switch rules below stand.
Prior session context below ↓

**Site is live at https://haynesnetwork.com; latest release v0.46.3.** Session 5 ran Sunday midday
→ Monday 01:00 — the owner tested with his SISTER (real second-user feedback) and everything she
hit got fixed same-day. **Full chronicle: `.agents/context/2026-07-13-session-5-wrap.md`** — read
it; the headline items: **v0.46.1** (OG-localhost fix) → **v0.46.2** (embed copy "members only.")
→ **v0.46.3** (sister's **nav-overlap on sub-375px phones**, PR #238 + **F-06 cover latency**
WebP/LRU, PR #237); **THE WEBKIT LOGIN CRISIS — PARTIALLY fixed, ESCALATED at 01:00**
(compat mode `571c7a65` + brand green `0d9699a` verified in Playwright engines, but the owner's
REAL Safari 18.3.1 still crashes — TRUE root cause per upstream #19814 RCA: **native CSS nesting
in authentik ≥2025.12 + WebKit bug #290102**, CSS-engine crash immune to ShadyDOM; current-OS
WebKit is fixed, old iOS/macOS crashes; **PLAN-042 REWRITTEN — owner must rule Monday between
A: our asset nesting-lowering mitigation (dispatchable, RCA-verified recipe) / B: upstream
watch / C: users update OS**; compat mode stays ON meanwhile); **Matilda + Throne-of-Glass German strays root-caused** (Kavita merges series-folder
files; German audio quarantined; the 7-book Maas batch landed **Kingdom of Ash audio (the
sister's ask)** + 4 more same-night; ToG bk1/Heir-of-Fire audio/KoA epub in LL's retry queue);
**F-09 epubs repaired** (15 fixed / 3 quarantined / 7 documented); **F-10 English-language audit
filed (owner-ordered)**; the MAM **gate is CLOSED post-batch (correct)** — reopens as torrents
mature ~Tue eve. GB truths for the saga: the key IS wired and 503-bursts hit keyed calls anyway →
retry/backoff mandatory; `searchItem`≠title search (use GB-volume-id → `addBook`). Prior session
context below ↓

Session 4 (Sat eve →
Sun 1am): fixed the MAM pipeline live (qB queueing trap + backwards provider priority — twice;
Prowlarr's fullSync LL application OWNS LL's provider config), shipped **PLAN-039 MAM governor
(v0.45.0, live-validated)** and **branded link previews (v0.46.0)**, ran the list-sources
research (#221) + the Seerr-for-books survey (#227 — verdict: **adopt nothing**, build in the
saga), filed PLAN-040/041, escalated **PLAN-032 → the Books Automation Saga** (owner leans to a
SEPARATE application; own API; app UI = config/monitoring), and proved the pipeline end-to-end
with the **Matilda English re-grab** (Q-06 happy-path closed; GB 503-burst/no-retry = saga design
input). Full chronicle: `.agents/context/2026-07-12-session-4-wrap.md`. The owner is testing over
the weekend and will report fixes/polish.

**Monday plan (owner-stated: "go hard" after the Fable reset, Mon 08:00):**
1. **PLAN-029 build** — DESIGN COMPLETE (ADR-051/052/053 + DESIGN-026 Accepted). Owner's standing
   lean: **Opus** on the data/domain layer (`released_at` sync-add, per-user prefs table,
   watch-state mapping) + a **Fable agent** on the sort/filter UX. Needs only the green light.
2. **Books Automation Saga scoping session** — the separate-app architecture (list engine driving
   ebooks/audiobooks/comics the Kometa way, requests in-app per the #227 verdict, wanted-view
   first, comics-source hunt, PLAN-040/041 fold-in) — now with session-5's inputs: GB retry
   MANDATORY even keyed, `searchItem`≠titles, calibre missing from the LL image, and REAL
   requests already arriving by sister-text.
3. **F-10 English-language audit** (owner-ordered, Opus-able, governor-paced) — also sweeps the
   F-09 leftovers (3 corrupt re-grabs + 7 other-defect epubs), azw3-only strays, and empty
   folders. F-08 comic re-grabs remain the first comic workload.
4. **PLAN-042 RULING (elevated — the owner is advertising the site):** old-WebKit visitors
   (iOS ~16–18, older macOS Safari) crash on the login page and compat mode does NOT cover them.
   Rule between Option A (build our asset nesting-lowering mitigation — dispatchable, recipe in
   the plan), B (upstream watch / file the fix upstream), C (accept old-OS breakage). Then
   **PLAN-038** + owner-test feedback fixes.

**Owner-side (surface Monday):** **SMTP (F-04) is the ONE known 1Password blocker** — Google
Workspace app password + `noreply@haynesnetwork.com` alias into a 1P item (unblocks PLAN-035 +
estate email). MAM: **gate CLOSED post-batch (correct)** — ~19 in books-mam, reopens as torrents
mature ~Tue eve; NO manual grabs meanwhile; verify qB 5.2.1 on Approved Clients. Login page:
ratify the restored **brand-green screenshots** + rule on the Plex-first-ordering follow-up
(fix now with the same technique vs wait for the PLAN-042 revert). Kavita admin lever for
cover weight: Media → "Save Media As" = WebP (F-06 residual). Standing: ratify "Helpdesk" vs
"Tickets"; usage-credits toggle is ON (weekly-cap overflow spends the credit balance).

**Model-switch watch (CRITICAL — now BOTH directions):** the Fable→Opus coordinator safeguard
(owner is the backstop; probe before every dispatch/PR-merge/cluster-mutation) **plus the new
finding: ANY post-stop continuation of a subagent — SendMessage resume OR self-resume via its own
background watcher — re-resolves to the session model (Fable), silently dropping `model: opus`.**
Proven twice 2026-07-11/12. Countermeasures (now standard): dispatch prompts end with "arm
`gh pr merge --auto` then END, never wait on CI"; transcript ground-truth
`grep -o '"model":"[^"]*"' <output-file> | sort | uniq -c` when a finished agent shows new
activity; TaskStop a flipped continuation and the coordinator takes the tail. See
`[[subagent-resume-loses-model-override]]` + `[[fable-safeguard-model-switch]]`.

---

- **Last updated:** 2026-07-15 ~00:45 — **TUESDAY FULL-DAY WRAP.** Eleven releases
  v0.47.0→v0.56.0 (library overhaul → Goodreads/Integrations saga MVP+hub → card system →
  Activity complete+reactive → nav restructure/Tickets); import pipeline rescued; WebKit crisis
  closed; F-10 executed; MAM gate OPEN Tue night; integrations all-roles; ops doctrine hardened
  (artifact-pair gate, dance guardrails, alert retune). Plans 044–048 BUILT+LIVE pending the
  owner ratification sweep. Chronicles: session-6 wrap + tuesday-daytime wrap (+addenda).
- **Prior milestone:** 2026-07-14 ~03:00 — **SESSION-6 WRAP (Monday "go hard").** v0.47.0
  (PLAN-029 complete: #243+#245) + v0.48.0 (group-card art #249) + v0.49.0 (PLAN-044 Goodreads
  MVP #253 + haynes-ops `dddd2126` CronJob/secrets) all live-verified. PLAN-042 CLOSED (Option
  A built + compat reverted + upstream comment posted; completed/). F-10 executed (58
  quarantined / 57 re-grabs / 34 landed; LL→SAB SAB_SUBDIR fix; 7 await MAM ~Tue eve; Orwell
  ruling open). Integration Tab Saga founded (PLAN-043; PLAN-033 subsumed). PLAN-044 ACTIVE
  pending Tuesday live acceptance. Chronicle: `.agents/context/2026-07-14-session-6-wrap.md`.
- **Prior milestone:** 2026-07-13 ~01:00 — **SESSION-5 FINAL (Sunday: the sister-test day).**
  v0.46.1 (OG localhost) + v0.46.2 (embed copy) + v0.46.3 (sister's nav overlap #238 + F-06
  cover WebP/LRU #237) all live-verified. WebKit login crisis: compat-mode workaround
  (`571c7a65`) + brand-green re-win (`0d9699a`) shipped and engine-verified, then **ESCALATED —
  real Safari ≤18.3.x still crashes; RCA = authentik's native CSS nesting + WebKit #290102;
  PLAN-042 rewritten, owner rules Monday (options A/B/C)**. Books: Matilda closed (#232); F-09
  epubs repaired (15/3/7); German ToG audio quarantined; Maas batch landed **Kingdom of Ash
  audio** + 4 more (3 titles in LL retry); F-10 English audit filed (owner-ordered, #239); GB
  key confirmed wired, 503-bursts hit keyed calls (retry mandatory; `searchItem`≠titles). MAM
  gate CLOSED post-batch (correct; reopens ~Tue eve). kubectl/Omni outage mid-session
  (owner re-auth'd; Grafana fallback proven). Chronicle:
  `.agents/context/2026-07-13-session-5-wrap.md`.
- **Prior milestone:** 2026-07-12 — **SESSION-4 WRAP (the books-pipeline night).** MAM live fixes
  (queueing trap; provider priority via the Prowlarr-fullSync ownership discovery — OPS-013
  corrected twice); **PLAN-039 governor COMPLETED v0.45.0** (ADR-054/DESIGN-027/0041/
  `@hnet/downloads`; live-proven 13→14 unsatisfied across the real Matilda grab); **link-preview
  branding v0.46.0** (DESIGN-004 D-20; one-constant copy; `/og` banner; `?v=2` to bust Discord's
  embed cache); list-sources research #221 + Seerr-for-books survey #227 (adopt nothing);
  PLAN-040/041 filed; **PLAN-032 escalated → Books Automation Saga** (separate-app lean);
  PLAN-033 survey done; Matilda END-TO-END proof (GB 503/no-retry = saga input); the
  subagent-resume model-flip mechanism found + countermeasures standardized. Chronicle:
  `.agents/context/2026-07-12-session-4-wrap.md`.
- **Prior milestone:** 2026-07-11 — **BOARD AUDIT + SESSION-3 WRAP.** Filed to `completed/`:
  PLAN-036 (history contract v0.43.1), PLAN-034 (Helpdesk v0.44.0), PLAN-031 (MAM acquisition Phase B),
  PLAN-021 (AI/Open WebUI — shipped earlier, filed in the audit). Deleted 3 stale active duplicates
  (023/027/034 pre-completion copies). PLAN-029 design docs merged (plan stays ACTIVE for the build).
  Milestone detail for the MAM pipeline ↓.
- **Prior milestone:** 2026-07-11 — **PLAN-031 MAM BOOKS ACQUISITION — PHASE B COMPLETE + LIVE
  (cluster-only; no app-repo/version change).** MyAnonaMouse is wired into the books pipeline end
  to end. **haynes-ops PR #2024 (merged):** `myanonamouse` ExternalSecret (two 1P session cookies
  — Session A ASN-locked→Prowlarr, Session B dynamic-seedbox→updater) + a **`mam-update` sidecar**
  in the qBittorrent pod (3rd container; shares the macvlan netns so `dynamicSeedbox.php` egresses
  the exact Mullvad exit qBittorrent announces from). The sidecar confirms `mullvad_exit_ip:true`
  before every call (fail-closed), self-throttles to ≤1/hr, and **persists the rotating `mam_id`
  cookie** to a config-PVC subpath (seeded from 1P on first run only). Pod rolled **3/3, readiness
  green**; updater logged `Completed: registered seedbox IP 87.249.134.9`. **Live imperative
  config** (in each app's PVC/DB, like the rest of the *arr stack): Prowlarr **MyAnonaMouse**
  indexer (id 17, `Test` green from the home ASN, seed criteria left empty); qBittorrent
  **`books-mam`** category → `/data/cephfs-hdd/torrents/books/books-mam` (seed-forever via
  globally-disabled limits + Pause-not-delete; anonymous off; private DHT/PEX auto-disable intact;
  port 50469 + readiness untouched); LazyLibrarian **`[Torznab_0]` MAM** provider (enabled,
  **USENET-FIRST** `dlpriority=100`, routes to `books-mam`, `KEEP_SEEDING`=copy-and-hold, per-provider
  seed limits 0 so LL sends no share cap). **End-to-end proof (1 authorized freeleech grab):** *Lee
  Child EBOOKS PACK* (MAM t/151785, 34.5 MB, `dvf=0`) → downloaded 100% into `books-mam` → **MAM
  tracker status `Working`** (announces from the Mullvad exit accepted, not unregistered) → left
  **seeding indefinitely**. As-built runbook + break-glass: **`docs/ops/013-mam-books-acquisition.md`**.
  **Deferred (owner-present):** pin the VLAN-30 gateway's Mullvad server (the updater covers rotation
  meanwhile). **Owner-side:** regular MAM login, batch pacing under the New-Member cap (20), verify
  5.2.1 on the Approved Clients page. Next books items: PLAN-039 (cap-aware governor), first
  freeleech batches, F-08 comic re-grabs.
- **Prior milestone:** 2026-07-11 — **PLAN-034 HELPDESK TICKETS COMPLETE, live (v0.44.0, feat PR #210 +
  release PR #209).** The Bulletin **Messages board is now the "Helpdesk"** — a household MEDIA-ISSUE
  ticket system (site bugs go to GitHub; the intake copy says so). The **name is a Fable proposal the
  owner ratifies at screenshot review** — it is ONE constant (`HELPDESK_NAME` in `apps/web/lib/
  bulletin.ts`); a rename to "Tickets" touches no stored value/route/grant. **Domain (ADR-050, migration
  0040):** `tickets` + APPEND-ONLY `ticket_events` (creation `null→open` + every transition, optional
  HOUSEHOLD-VISIBLE note) + `ticket_replies` (flat thread); state machine **`open ⇄ in_progress →
  complete | rejected`** — complete TERMINAL, rejected RE-OPENS (matrix `TICKET_TRANSITIONS`, enforced
  under a row lock → CONFLICT); **`DROP TABLE messages`** (owner ruling Q-03 — test data; the Feed +
  grant tables untouched). **Permissions ride the EXISTING grants (option H, zero new machinery):**
  create = message-action `post`, transitions = `moderate` ONLY (Q-02 — the author can't move their own
  ticket), view/detail/REPLY = the `messages` sub-view grant (any member may chime in), household
  visibility (Q-01 — no hidden rows, no moderator-only fields). **Q-04:** `createTicket` enqueues a
  `ticket_created` Pushover outbox row in the SAME tx (ADR-034 C-01), drained by the existing `*/13`
  notify-outbox CronJob, deep-linking `/bulletin/ticket/<id>`. **UX (the owner's poster-wall lean):**
  Helpdesk is the FIRST tab (Feed second; `?tab=messages` aliases); the wall is a `.twall` poster grid
  (3-up at 390px) — linked titles show their poster (ADR-019 proxy), non-media tickets show their
  intake-CATEGORY icon tile (playback/audio/subtitles/quality/missing/other, `ticket-glyphs.tsx`), the
  STATE bakes on as a colored corner puck (open=warning dot · in_progress=info half-ring ·
  complete=accent check · rejected=muted slash + grayscale) + a badge, reply counts + compact dates;
  state filter CHIPS with counts replace All/Visible/Hidden/Deleted; **compose never stacks above the
  list** — a "New ticket" **Modal** (title · category icon grid · linked-title picker · details), and
  success pushes the new ticket's `/bulletin/ticket/[id]` DETAIL (the movie-detail idiom: hero + staff
  transition buttons whose Modals carry the optional reason + Report + History timeline + reply
  thread). DESIGN-004 **D-19** honored (tabs/drill-ins push; chips replace); ADR-015 reflow-free;
  tokens-only. **Docs:** ADR-050 / DESIGN-012 **D-10..D-13** / PRD **R-160..R-164** / DDD
  **T-145..T-148**. **Tests:** domain `tickets.test.ts` — the FULL 4×4 matrix (const AND DB-enforced) +
  the outbox SAME-TX proof in BOTH directions (committed together; a forced enqueue failure rolls the
  ticket back); api `communication.test.ts` — the permission matrix (author-FORBIDDEN transitions,
  feed-only FORBIDDEN replies, moderator-needs-post create, illegal-edge CONFLICT, household detail);
  db 0040 block (CHECKs + the messages DROP); e2e `helpdesk.spec.ts` (member-files → staff-transitions-
  with-reasons → member-replies → reject/re-open → wall + filters) GREEN. **Live proof (prod v0.44.0):**
  `/api/health` 200; rollout clean (no kyverno sig denial); `to_regclass` shows the 3 ticket tables +
  `messages` NULL; **4 owner-authored EXAMPLE tickets seeded through the app's own writers and LEFT as
  onboarding examples (Q-03)** — Top Gun: Maverick (playback, open) · Severance (audio, in_progress +
  staff note + reply) · Oppenheimer (subtitles, complete + resolution) · a non-media "website bug"
  (other, rejected with the GitHub-routing note); 7 events + 1 reply + the 4 queued same-tx pings;
  unauth gates 307/401. **haynes-ops = image bump ONLY** (`398ce0ff`). **OWNER's morning:** ratify
  "Helpdesk" vs "Tickets" at the screenshot review (12 hermetic shots captured — wall/compose/detail ×
  desktop/390 × dark/light); the 4 Pushover pings that announced the example tickets are the live Q-04
  proof. **Known seam (backlogged):** the hermetic e2e stack seeds NO `media_plex_matches`, so a
  non-admin's `ledger.search` is gated EMPTY by THE INVARIANT (ADR-047 cold-start deny) — the
  pre-existing advisory-e2e red on main; the helpdesk spec routes the picker through the admin, and the
  harness should someday seed matches to restore member library journeys estate-wide.
- **Prior milestone:** **PLAN-036 HISTORY-NAVIGATION CONTRACT COMPLETE, shipped (v0.43.1,
  fix PR #206 + release PR #207).** Browser **Back/Forward now behave like SCREEN navigation.** Every
  `?tab=`-driven hub switched tabs with `router.replace`, so a tab switch rewrote the current history
  entry and Back exited the app screen; now **screen-level tab switches `router.push`** (keeping
  `{ scroll: false }`) so each tab visit is a history entry — **Back restores the prior tab WITH the
  URL-synced filter state its entry carried** (refinement edits still replace-in-place within that
  entry), Forward re-applies. **Six `selectTab` sites converted to push:** Library kind tabs, Bulletin
  Feed/Messages, Metrics sub-tabs, Trash tabs (incl. the Overview jump-to-kind cards), Trash-settings
  tabs, Ledger tabs. **Left `router.replace` (unchanged):** refinements (filter chips / sort / debounced
  search / pagination via `patchParams`; the Feed `?src`/`?media` segs; the Ledger Runs `?kind=` filter)
  and canonicalizing redirects (Metrics + Trash-settings bare/unknown-`?tab` normalization; the retired
  Trash `?tab=batches` fold) — a redirect must not mint a history entry. **D-09 search semantics
  unchanged except the tab dimension; no visual change; ADR-015 untouched; deep links + tab-switch
  scroll preserved.** DESIGN-004 **D-19** carries the contract (no new ADR/PRD/migration/glossary).
  **Tests:** new `apps/web/e2e/history-navigation.spec.ts` reproduced the defect (pre-fix: Back landed
  on `/` for all four hubs) then asserts the contract (Library TV→Movies→Back⇒TV filters intact→Forward
  ⇒Movies; back-restores-tab for Bulletin/Metrics/Trash); full local bar + CI required checks green on
  #206/#207. **haynes-ops = image bump ONLY** (`71655484`, v0.43.0→v0.43.1; no new CronJob/secret).
  **Deploy note:** Siderolabs-Omni K8s API was unreachable from the build host at deploy time (known
  intermittent kubectl outage) — the bump is pushed and Flux reconciles it cluster-side; public
  `/api/health` = 200; live rollout-to-v0.43.1 confirmation deferred until the Omni API path returns.
- **Prior milestone:** **PLAN-027 ROLES-GRID CLARITY + BULLETIN FEED/MESSAGES VIEW GRANTS
  COMPLETE, live (v0.43.0, PR #204).** `/admin/roles` stopped offering no-op permission levels: a
  per-section **capability map** (`apps/web/lib/role-sections.ts`, derived from the gating code) renders
  a 2-state **Enabled/Disabled** control for **Bulletin / Metrics / ytdl-sub / Books** (they only ever
  gate `read_only`) and KEEPS **Edit/Read-only/Disabled** for **Ledger** (bulk add-&-search) + **Trash**
  (rule editing + Trash settings need `edit`). The stored `SECTION_PERMISSION_LEVELS` enum + DB values are
  UNCHANGED ("Enabled" persists `read_only`); a future real Edit flips one map entry. **Bulletin Feed vs
  Messages** is now separately grantable per role via a new `role_bulletin_view_grants` table (row-per-view,
  `setRoleBulletinViews` single-writer, audited `update_bulletin_views` in-tx, guard-listed; migration
  0039) — **server-enforced**: `communication.feed` needs the `feed` grant, `communication.messages.*`
  the `messages` grant (`bulletinViewProcedure`); a role without a view gets FORBIDDEN and no such sub-tab.
  Resolution is **default-ON** (no rows ⇒ both views — ADR-026 C-02; present rows narrow; Admin implies
  both), so only the **Default** role is narrowed (seeded `messages`-only by 0039 — the Feed is
  Family/Friends chatter); Family/Friends/custom keep both, none silently lose the Feed. The `/admin/roles`
  Bulletin cell = Enabled/Disabled dropdown + **[Feed][Messages] checkboxes** (greyed when Disabled) + the
  message-action badge (ADR-015 reflow-free, no new hex). ADR-049 / DESIGN-004 **D-18** + DESIGN-012 D-09 /
  R-159 / T-143 (Bulletin View Grant) + T-144 (Section Capability Map). **Live proof:** `/api/health` 200 on
  v0.43.0; migration 0039 applied; **prod DB** `role_bulletin_view_grants` = { Default → messages } + 2
  other non-admin roles no-row (⇒ both); a Default persona's `/bulletin` calls ONLY
  `communication.messages.list` (never `feed`) and shows NO Feed tab; 390 + desktop screenshots via
  `e2e/support/capture-roles-bulletin.ts`. Tests: `packages/api communication.test` (messages-only ⇒ feed
  FORBIDDEN; feed-only ⇒ messages FORBIDDEN), `packages/domain bulletin-view-permissions.test` (default-both
  + Default seed), `packages/db migrations.test` (0039 CHECK + seed). **haynes-ops = image bump ONLY**
  (`5d00db5e`; no new CronJob/secret). Batched with the MOTD markdown/glyph redesign (DESIGN-004 D-17) in the
  same v0.43.0 release.
- **Prior milestone:** **PLAN-030 SEASON POSTERS + TV EPISODE THUMBNAILS COMPLETE, live
  (v0.41.0, PR #198).** Every Season row on a show-detail page now shows the season POSTER as a small 2:3
  icon (reserved box, ADR-015 reflow-free; no icon when absent) — **TV** from the ADR-047
  `media_plex_matches` → the show's Plex season art; **Peloton** from the live k8plex duration posters
  (the restored PLAN-024 art, now VISIBLE). TV expanded seasons gain **episode thumbnails** (the ADR-041
  `still` variant), merged onto the *arr rows by `(season, episode)` number (`episodeNumber` now on
  `ledger.children`). New READ-ONLY `ledger.plexSeasons`/`ledger.plexEpisodeArt` (re-gate + degrade to
  `available:false`/no-icons on unmatched/inaccessible/Plex-down) + `ytdlsub.detail.seasons[].posterUrl`.
  **THE INVARIANT (ADR-047) holds for art:** TV art rides a **signed, item-scoped** `/api/library/plex-art`
  proxy reference — an HMAC over `(mediaItemId, serverSlug, thumb, size)` minted only after the per-item
  gate passes, re-verified AND access-rechecked by the proxy — so an inaccessible sibling title's art on
  the same server is never served (`signPlexArtRef`/`verifyPlexArtRef`, `resolveArtMatchForItem`,
  `resolvePlexArtUpstream`). One source (Plex via the match, NO TMDB). **NO migration**; reuses the ADR-041
  transcode/LRU/ETag path on the MATCHED server (server-scoped ETag/LRU key). Signing secret =
  `BETTER_AUTH_SECRET` (mint+verify in one Next process). ADR-048 / DESIGN-005 D-22 + DESIGN-017 D-09 amend
  / R-158 / T-142. **Live proof:** `/api/health` 200 on v0.41.0; `/api/library/plex-art` 401 unauth
  (deployed + session-gated); 390px + desktop dark/light screenshots of the season-poster row + episode
  stills (`e2e/support/capture-season-art.ts` against the hermetic stub stack). **haynes-ops = image bump
  ONLY** (`746b1c45`; no new CronJob/secret). Tests: `packages/api/__tests__/library-plex-art.test.ts`
  (sig tamper-rejection + matched-server transcode) + `ledger-plex-art.test.ts` (season posters + episode
  stills end-to-end + withheld-item NOT_FOUND) + the `resolveArtMatchForItem` gate + Peloton season poster.
- **Prior milestone:** **PLAN-028 "Watch/Listen/Read here" ACCESS-AWARE DEEP LINKS COMPLETE,
  live (v0.40.0 + v0.40.1).** Every Library drill-in now deep-links to the app that serves the title, and
  ALL Plex-backed content is gated to the caller's accessible Plex libraries **server-side** (THE
  INVARIANT — ADR-047/DESIGN-025/R-157/T-139..T-141, PR #192 + fix #194). The **`media_plex_matches`**
  cache (migration 0038; one row per **(media_item, plex_library)** — mirrored titles get several) is
  resolved by the new **`plex-match`** sync mode by shared GUID (radarr tmdb→imdb, sonarr tvdb→imdb,
  lidarr mbid) — hourly haynes-ops CronJob `sync-plex-match` (`52 * * * *`; reuses PLEX_*_TOKENs, no new
  secret). **Live match rate:** radarr 5,445/9,564 (57%) · sonarr 840/1,026 (82%) · lidarr 4,428/7,208
  (61%) → 17,071 rows; unmatched = wanted/missing items never in Plex (gated by their kind's home
  libraries, NO link — hidden only by access, never by match state). **v0.40.1 gotcha (remember this):**
  Plex OMITS the external `Guid` array from `/library/sections/{key}/all` unless **`includeGuids=1`** —
  the first sweep matched 0/17,269 (root-caused live from the pod; one-line fix on
  `listSectionContentsPage`). **THE GATE:** `resolveLibraryAccessGate` REUSES `effectiveAllowedLibrariesForUser`
  (ADR-024; admin ⇒ unrestricted) + a per-(kind,instance) candidate-library derive; EXISTS-subquery WHERE on
  `ledger.search/detail/events/children/wanted/filterFacets`, `ledgerAdmin.browse/count`, the JSONL export,
  AND `/api/posters/[id]` (the art-by-id leak closed); ytdl-sub gets a per-k8plex-library gate
  (`accessibleYtdlsubLibraries`) under the section knob; a withheld library's TAB hides (server-resolved
  in /library page.tsx). **Deliberate owner-approved tightening:** non-admin Library visibility now
  follows the role→library grant matrix (Default currently holds all *arr-feeding libraries, so members
  see no change until the owner withholds one). **Owner UX amendment shipped:** posters ALWAYS open the
  detail page (no wall jump-outs); ↗-marked PRIMARY buttons — ONE **"Watch on Plex — <library>"** per
  accessible library; NEW **`/library/books/[id]`** detail pages ("Read in Kavita" / "Listen on
  Audiobookshelf"; books gating unchanged). **Live invariant proof** (hnet-e2e-member on a throwaway role
  deliberately withholding HOps Music, set up via the app's own audited writers, then fully restored):
  ZERO items via search/text-query/pagination/facets/wanted; 404 on direct-id detail/events/children AND
  the poster proxy (accessible control 200); **Music tab ABSENT** (390px + desktop screenshots); the
  accessible movie showed BOTH library buttons. Unit proof: `packages/api/__tests__/library-access.test.ts`
  (zero-leak per endpoint + admin/server-all/no-grants/multi-library) + `packages/sync/__tests__/plex-match.test.ts`.
  Also landed: the 57P01 teardown-flake hardening (pool 'error' listeners in all four test-harness
  helpers — the flake hit 3 CI runs in a row before it). haynes-ops `86578465` (bump + CronJob) +
  `8dfecca4` (v0.40.1). Cosign/kyverno note: a fresh release can be denied "no signatures found" for a
  few minutes (sig propagation + kyverno cache) — re-`flux reconcile helmrelease --force` after ~5 min
  clears it. Prior milestone — PLAN-023 Phase 4 (below).
- **Prior:** 2026-07-10 — **PLAN-023 Phase 4 Books & Audiobooks LIBRARY LEDGER COMPLETE, live
  (v0.39.0).** Books/Audiobooks/Comics are now first-class **Library** content: a one-way synced MIRROR of
  **Kavita** (Books=EBooks + Comics) and **Audiobookshelf** (Audio Books) in a **dedicated `books_items`
  table** (owner ruling Q-04 "full ledger integration in v1") — NOT `media_items` (ADR-046: books have no
  monitored/quality/root-folder/Fix semantics; overloading the *arr ledger would corrupt its invariants +
  drag books into /ledger's Fix/bulk-add). hard rule 4 EXTENDED: Kavita/ABS are the source of truth for
  book media; sync flows IN, **NO write-back** (no Fix/Restore for books). New read-only **`@hnet/books`**
  package (Kavita + ABS clients, lazy login + token cache + 401 re-auth; **no `./write` export**). New
  **`books-sync`** mode + `@hnet/domain syncBooks` single-writer (upsert + scoped-tombstone in one tx; no
  `sync_runs` row; standalone like `ai-usage-sync`; guard-listed). Three **Library walls** (poster grid +
  filter/sort engine + `MediaPoster`) after YouTube, before My Fixes — order **Movies·TV·Music·Peloton·
  YouTube·Books·Audiobooks·Comics·My Fixes**; rows deep-link OUT to Kavita/ABS. Authed **`/api/books/cover`**
  proxy (creds server-side, ETag/304; ADR-019 posture; unauth → 401). Gated by a new **`books`
  Section-Permission** defaulting **`disabled`** = ships **Admin-only** (owner opens per role after review).
  Two seeded `app_catalog` cards (Kavita, Audiobookshelf) + `kavita`/`audiobookshelf` icon keys — **NO role
  grants seeded** (owner grants Default/Family after review). migration **0037** (books_items + section/sync
  CHECK rebuilds + catalog seed). **LIVE-VALIDATED (2026-07-10):** the `sync-books` CronJob ran clean
  against real Kavita/ABS — **upserted 2116 rows: 1283 books + 10 comics + 823 audiobooks** (DB-confirmed;
  covers on 1283+823+9); all three walls render real covers via the proxy at desktop + 390px (screenshots
  captured, admin `hnet-e2e`); unauth cover gate 401; level seam unit-proven (Disabled→FORBIDDEN, Read-Only
  opts in, Admin sees). Docs: **ADR-046 / DESIGN-024 / PRD R-151..R-156 / DDD T-136..T-138**; PR #187 →
  v0.39.0; haynes-ops `d865bff1` (image bump + `sync-books` CronJob `22 * * * *` + KAVITA_PASSWORD/
  AUDIOBOOKSHELF_PASSWORD in the ExternalSecret from the `kavita`/`audiobookshelf` 1P items). **OWNER
  MUST-DECIDE (morning):** (1) open the `books` section (`read_only`) to which role(s) via `/admin/roles`
  after the screenshot review; (2) grant the Kavita/ABS **catalog cards** to Default/Family (or keep
  admin-only) — both reversible in `/admin`; (3) the two cards' copy ("Read — ebooks & comics" / "Listen —
  audiobooks"). Note: comics currently only 10 series live in Kavita (import still catching up — the migrated
  1737 files aren't all series-scanned yet); genre filter chips are a deferred follow-up (the
  `books.filterFacets` endpoint ships + is unit-proven). Prior milestone — PLAN-026 Authentik role portal (below).
- **Recent:** 2026-07-10 — **PLAN-026 Authentik user/role PORTAL COMPLETE, live (v0.38.0).**
  haynesnetwork now **writes Authentik group membership** — a role change propagates to every
  Authentik-backed app (Open WebUI today; Kavita/ABS later), for **every** Authentik identity incl.
  Plex-external + never-logged-in. Two import-confined write surfaces (`@hnet/authentik/write`,
  `@hnet/openwebui/write`, arr-write-guard extended) driven only by the domain orchestrators
  (`provisionSyncedTier` / `assignRolePortal`). **Roles gain a `synced_tier` flag** — creating one
  auto-creates the Authentik group (name = role lowercased) + the same-named OWUI group + an owned-groups
  allowlist entry. **THE GUARDRAIL:** membership is written ONLY for allowlisted owned groups
  (`AuthentikGroupNotOwnedError` before any external call) — never flows/stages/policies/providers/brands
  or `mfa-exempt`/`authentik Admins`; **group deletion is out of scope**. Assigning a role to an app user
  flips membership + `assignRole`; assigning to an Authentik-only identity writes the group + parks a
  **`pending_role_assignments`** row consumed on first login (keyed by **email** — the OIDC sub is a
  `hashed_user_id`). Exclusive across owned tier groups. External writes append a `authentik_group_audit`
  ledger (plex_share_audit class); local changes are same-tx `permission_audit`. A `sync-authentik-users`
  CronJob (`7,27,47 * * * *`) mirrors the directory for `/admin/users` (source badges + role assignment);
  `/admin/roles` gains the synced-tier toggle. **Dedicated Authentik service account `hnet-portal`**
  (user pk 246; RBAC role `hnet-portal` = view_user/view_group/add_group/add_user_to_group/
  remove_user_from_group — **least-privilege verified**: users/groups 200, providers/flows 403; use an
  **`intent:api`** token, NOT the service_account `app_password` one) → cluster secret
  **`haynesnetwork-authentik-token`** (`AUTHENTIK_API_TOKEN`; the app NEVER uses the homepage token).
  **Acceptance a/b/c/d PASSED on PROD:** Friends synced tier created (Authentik + OWUI `friends`);
  mikebi12 (pk 109) → `friends` (left `family`) + pending row + audit; hnet-e2e temp-in-friends → headless
  OIDC → OWUI **"Adding user to group friends"** → cleaned up; mfa-exempt write refused. Docs: **ADR-045 /
  DESIGN-023 / OPS-011 / PRD R-144..R-150 / DDD T-129..T-135**; migration 0036; PR #183 → v0.38.0;
  haynes-ops `20640caa`. **Owner TODO (nicety):** migrate `AUTHENTIK_API_TOKEN` into 1Password + the
  ExternalSecret (currently a cluster-created secret, the `haynesnetwork-webhook` precedent). Prior
  milestone — PLAN-024 Peloton poster guard (below).
- **Recent:** 2026-07-10 — **PLAN-024 Peloton poster guard COMPLETE, live (v0.36.0).** The k8plex
  **HOps Peloton** posters are now durable: a one-time restore reapplied all 88 show/season posters, and a
  new **`poster-guard`** `@hnet/sync` mode (hourly haynes-ops CronJob `sync-poster-guard`, `37 * * * *`)
  **re-applies only DRIFTED posters** and records each in an append-only **`poster_guard_applications`**
  ledger (drift baseline + audit; single-writer, guard-listed; no `sync_runs` row). The durable override
  PNGs live **git-versioned in the app image** (`packages/sync/assets/peloton-posters/`, resolved by live
  show title / season index) — **ADR-043 chose git-in-image + a DB ledger over the owner's DB-`bytea`
  lean** (three ADRs reject poster bytes in the DB; the "PLAN-004 stores poster bytes" basis was false — it
  stores references). **Owner-flagged:** if you'd prefer the DB/NAS as the byte home, it's a one-file seam
  (`createFilePosterAssetSource`). Poster upload is a new **confined** Plex write (`@hnet/plex` write
  subpath, domain-only). **Live-validated:** baseline reapplied 88; re-run idempotent (0); drift test
  restored one clobbered season byte-identically + wrote a `drift` row (ledger 88 initial + 1 drift). Docs:
  **ADR-043 / DESIGN-021 / OPS-010 / R-137..R-140 / T-124..T-125**; PR #175 → v0.36.0; haynes-ops
  `d5ab51d0`. **Unmapped (by design, not guessed):** season index 75 (4 shows) + index 0 "Specials" (2);
  `outdoor-poster.png` unused (no Outdoor show). Prior milestone — PLAN-011 Authentik hardening (below).
- **Recent:** 2026-07-10 — **PLAN-011 Authentik hardening COMPLETE (owner-present): config-as-code
  blueprints + native-account MFA, live.** The Authentik login estate (brand · flows · sources · MFA) is
  now **GitOps blueprints** in `haynes-ops` (`…/network/authentik/app/blueprints/`, one file per concern,
  mounted onto the worker as a ConfigMap) — a **drift-zero** baseline (`10`/`20`/`30`, proven to change
  nothing on apply) with **native-account MFA** (`40-hnet-mfa`) on top. Native (internal-type) accounts —
  `thaynes`, `akadmin`, hand-created locals — now present a **WebAuthn passkey or TOTP** on the
  **username+password** path (enroll on first challenge; friendly chooser "Passkey (recommended)" /
  "Authenticator app (6-digit codes)"). **Plex-source logins are never challenged** (login-only source
  flow — owner ruling: `thaynes`' Plex path accepted, Plex 2FA covers it); the **`mfa-exempt`** group
  (`hnet-e2e`, `hnet-e2e-member`) skips MFA **fail-closed** so Playwright stays green. Owner enrolled a
  **1Password passkey + TOTP backup** on `thaynes` (round-trip verified). **Credentials now:** `akadmin`
  password **rotated + valid in 1Password** (the stale-bootstrap gotcha is GONE; akadmin is break-glass and
  MFA-enrolls on next interactive login); `hnet-e2e` / `hnet-e2e-member` passwords rotated (owner-stored in
  1P); the API token stays in the 1P `homepage` item; provider `client_secret` in the 1P `haynesnetwork`
  item. Live-verified: all four blueprints report `successful`; the MFA stage reads `configure` +
  `[totp, webauthn]`. **Client caveat:** Safari/WebKit fails the TOTP-setup flow — use Chrome (server
  healthy throughout). Docs: **ADR-042 / OPS-009 / R-133..R-136 / T-121..T-123**; haynes-ops PR #2014 +
  `a8bd665b`/`42347d80`/`58355768`. **Open:** Q-10 (akadmin: keep break-glass-with-MFA vs disable
  interactive login), Q-11 (blueprint the OIDC provider/app for full GitOps). Prior milestone — the
  ytdl-sub UX package (below).
- **Prior:** 2026-07-10 — **ytdl-sub UX package (the owner's morning-review fixes to PLAN-022).**
  One release, three items (ADR-041 / DESIGN-017 D-07..D-09 / R-131..R-132 / T-120; **no migration**):
  **(1) Wall perf** — the `/api/ytdlsub/poster` proxy now serves **fixed-size WebP variants** from
  k8plex's own photo-transcode endpoint (closed `size=grid|still` allow-list; original-art fallback on
  a transcode miss), memoized in an in-process byte-capped `ThumbLruCache` (NOT a store) with a strong
  `(size, thumb)` ETag → browser 304s. Measured pod→k8plex: **Peloton wall 29.3 MB → 46 KB (630×)**,
  YouTube 6.9 MB → 856 KB (8×). `MediaPoster` tiles fade in over the reserved 2:3 box (ADR-015-safe).
  **(2) Tab order** — Movies | TV | Music | Peloton | YouTube | **My Fixes last** (D-08).
  **(3) Read-only drill-in** — poster tiles click through to `/library/ytdlsub/[library]/[ratingKey]`:
  show → collapsible seasons → **lazily-loaded** episodes (title · air date · duration + a 16:9
  `size=still` thumb), via new `@hnet/plex` `getMetadataItem`/`listMetadataChildren` reads and
  `ytdlsub.detail`/`ytdlsub.episodes` (both `ytdlsubProcedure`-gated AND **section-confined** by
  `librarySectionID` — a cross-library ratingKey is found:false). No ledger, no actions, no write
  surface. The `ytdlsub` section is **still Admin-only** (no role rows as of this change — the owner's
  flip is still pending, plan Q-03), and the durable-poster sink (PRD **Q-06**) remains open — ADR-041
  C-07 keeps the override seam ready, nothing here makes it harder.
  Prior milestone — **PLAN-019 Metrics → Hardware sub-tab + SMART alerting shipped (v0.34.0), live** (below).
- **Prior:** 2026-07-10 — **PLAN-019 Metrics → Hardware sub-tab + SMART alerting shipped
  (v0.34.0), live.** The 017-scaffolded **Hardware** tab is now wired: an **UNGATED** (owner ruling —
  `full` and `limited` see the same payload) read off the live in-cluster Prometheus via a new
  `@hnet/metrics` `getHardwareMetrics`. Four groups: the headline **NVMe endurance** panel (per-pool
  framing — **Cache-apps** mirror [critical appdata, 57–60% worn] vs **Cache-staging** [expendable, over
  rated endurance but *holding*: spare 100%, 0 media errors] — wear odometer + projection-to-90% with a
  graceful "insufficient history" until it accrues + the real EOL signals), a **Drive health** table (a
  sleeping array disk emits no series → shown "asleep", never red), **Node load**, and a **Proxmox
  host→VM showcase** (in-place expander, ADR-015 exception). **SMART alerting** (ADR-040 / DESIGN-020,
  R-130): a **`smart-alerts` sync mode** + `evaluateSmartAlerts` single-writer + **`smart_drive_state`**
  table (migration 0033) — critical-only, transitions-only paging via the PLAN-016 `notification_outbox`
  (new `smart_degraded`/`smart_recovered` event types). **Baseline-on-first-sight NEVER pages** the known
  staging state; only NEW deterioration does; enqueue + state update commit in one tx. Live-proven on
  prod: a `smart-alerts` run over REAL Prometheus baselined **43/43 drives, enqueued 0**; a second run
  baselined 0 / enqueued 0 (no re-page). Sources (pve-exporter + node-exporter + smartctl) already
  scraped → **haynes-ops change was the image bump only**; **glances deferred** (ADR-040 Q-01).
  **OWNER FOLLOW-UPS:** (1) add a **`smart-alerts` CronJob** in haynes-ops (mirror the notify-outbox
  schedule) to run detection on a schedule — the mode ships in the image but no CronJob exists yet;
  (2) the parallel **ytdl-sub UX PR (#168) also claimed "ADR-040"** — it must renumber (mine merged
  first). ADR-040 / DESIGN-020 / R-129–R-130 / T-117–T-119 / migration 0033.
- **Prior:** 2026-07-10 — **PLAN-020 Metrics → Network sub-tab shipped (v0.33.0), live.**
  The 017-scaffolded **Network** tab now renders off the live in-cluster Prometheus via a new
  `@hnet/metrics` `getNetworkMetrics` read (which REUSES `getNetworkOverview` for the WAN meters —
  one denominator) + a `metrics.network` procedure. **`limited`** = the two WAN upload/download
  **usage-vs-capacity** meters + a **7-day WAN throughput history sparkline** (the only value-add
  over the Overview). **`full`** ADDS **infrastructure-performance** groups — per-gateway/switch/AP
  **CPU·mem·load**, **WAN health** (gateway speedtest + internet-path latency), per-uplink caps, and
  **site rollup COUNTS** (APs/switches/gateways/connected-device count) — each with an "Open in
  Grafana ↗" deep-link to the UniFi-Poller boards (Network Sites / USW / UAP; the **Client-Insights
  board is deliberately NOT linked**). **HARD PRIVACY INVARIANT — no client identities at ANY
  level** — enforced by construction: the allow-listed `network.ts` query module is the single place
  any `unpoller` series is named, and the unit test *"network privacy invariant — the allow-listed
  PromQL module"* proves every query names only `unpoller_(site|device|wan)_*` and matches none of
  the deny substrings (`unpoller_client_`/`_remote_user_`/`_info`/`mac`/`hostname`/`rssi`/`signal`);
  the `limited`/`full` payload is disjoint and server-authoritative (`includeInfra` — `limited` never
  fetches or receives the infra grain). UniFi device names (an AP "Garage") are infrastructure,
  allowed at `full`; the only client-adjacent number is the aggregate station COUNT. **NO migration /
  NO write surface** — rides 017's `metrics` section + `metrics_level`; ADR-039 **refines** (does not
  supersede) ADR-037 C-03/C-04. Pod-verified live: unauth `metrics.network` = 401; the v0.33.0 pod →
  Prometheus returns real WAN 46339 B/s up / gateway CPU 42.7% / 7 APs via the app's exact PromQL.
  Docs: ADR-039 / DESIGN-019 / R-127..R-128 / T-114..T-116. **OWNER's morning:** authenticated
  full-vs-limited visual confirm (SSO-gated; hermetic admin screenshots are the sanctioned
  substitution — desktop + 390px, dark/light); Q-01 promote PoE/port-errors/radio/topology? The
  `metrics` section still ships **Admin-only until the owner flips a role to `limited`**.
  Prior milestone — **PLAN-018 Metrics → Apps sub-tab shipped (v0.32.0), live.**
  The 017-scaffolded **Apps** tab now renders four curated, phone-friendly groups off the live
  in-cluster Prometheus via a new `@hnet/metrics` `getAppsMetrics` read + a `metrics.apps`
  procedure: **Collection** (radarr/sonarr/lidarr totals · monitored · missing · upgrades),
  **Acquisition pipeline** (queue · grabs/hr · health), **Download clients** (SABnzbd
  `sabnzbd`/`sabnzbd-fast` lanes + qbittorrent/slskd reachability — the collection wave's new
  exporters), **Indexers/Prowlarr** (fleet · response times · query rate) — each with a muted
  "Open in Grafana ↗" deep-link (`d/arr-library-overview`, `d/downloads-clients-indexers`,
  OPS-008). **Both-levels** (no *arr/downloader series names a user) with the full-only seam kept
  present-but-empty (`requesterActivity`, ADR-037 C-03) for a future requester panel. **NO
  migration / NO new ADR / NO guard edit** — rides 017's section + level model; visibility is
  still the `metrics` section (**Admin-only until the owner's flip**). Pod-verified live: totals
  9564/114118/55507 match Prometheus; unauth `metrics.apps` = 401. **OWNER's morning:** Q-01
  fast-lane split at `limited`? Q-02 bazarr panel group (sidecar live, not panelled)? Q-03 keep
  all 3 Grafana boards? Docs: DESIGN-018 / OPS-008 / R-125..R-126 / T-113.
  Prior milestone — **PLAN-022 ytdl-sub Library sub-tabs shipped (v0.31.0), live.**
  Two new **Library** sub-tabs (Peloton, YouTube) surface the k8plex ytdl-sub libraries
  (`HOps Peloton` / `HOps YT`), read **DIRECTLY** from the Plex server via a new
  `PlexReadClient.listSectionContents` — **no ledger sync** (this content has no *arr; ADR-038).
  Gated by the new **`ytdlsub`** Section Permission (`disabled` no-row default ⇒ **ships
  Admin-only**); posters stream through a session- + section-gated Plex-thumb proxy
  (`/api/ytdlsub/poster`, extends ADR-019) with a `MediaPoster` fallback tile. Migration 0032 (one
  CHECK rebuild) verified live; the deployed pod reads real k8plex data (12 Peloton / 71 YouTube
  shows). **OWNER's morning actions:** screenshot review → flip role(s)' `ytdlsub` to `read_only`
  (plan Q-03); answer the durable-poster sink (PRD **Q-06** — store deferred; resilient display
  shipped). Docs: ADR-038 / DESIGN-017 / R-121..R-124 / T-110..T-112.
  Prior milestone — **PLAN-017 Metrics section foundation (v0.30.0), live on staging:** a top-level
  **Metrics** section (nav after Bulletin) with an Overview (WAN usage-vs-capacity meters + cluster
  load/memory + storage snapshot), per-role **Full/Limited** (`roles.metrics_level`), and the
  read-only **`@hnet/metrics`** Prometheus client. Migration 0031 verified live. **Ships
  Admin-only** — the OWNER's morning action opens it to Default(limited) + verifies the Limited
  view live. Docs: ADR-037 / DESIGN-016 / R-117..R-120 / T-106..T-109. Q-02: download capacity
  seeded **2256 Mbps provisionally** — owner to confirm.
  Prior milestone — session-2 wrap: **v0.29.0 (signed), live at https://haynesnetwork.com**; every
  published image is keyless-cosign-signed under a Kyverno **Enforce** policy; the trash automation
  loop is armed AND proven in production (first real sweep 2026-07-09). Every buildable plan
  **002–017** is shipped, deployed, and live-validated. Session-2 chronicle:
  `.agents/context/2026-07-10-session-wrap.md`.

## Current state

**What this is.** haynesnetwork is the SSO front door for `*.haynesnetwork.com` — an Authentik-OIDC
(Plex-primary) web app giving Haynes-Plex users a permissioned dashboard, Plex library self-service,
and media fix/ledger/trash tooling backed by the *arr stack. Ten `@hnet/*` workspace packages
(+ **metrics** — a read-only Prometheus client, ADR-037):
**db** (Drizzle + Postgres 16), **domain** (single-writer logic; audit/ledger rows written in the
same tx as the mutation), **arr** (Sonarr/Radarr/Lidarr; `/write` import-confined to domain),
**plex** (server + plex.tv XML-ACL sharing; `/write` import-confined, ADR-017), **sync** (one-way
*arr→ledger + all the CronJob sync modes), **auth** (Better Auth + Authentik OIDC), **api** (tRPC
routers), **ui** (token-themed `data-theme` components; `tokens.css` = the only hex), **test-utils**
(embedded-PG16 + stub harness).

**Release train.** Conventional commits → **release-please** opens the release PR → merge tags `v*`
→ CI builds `ghcr.io/thaynes43/haynesnetwork`, **keyless-cosign-signs by digest + verifies in-run**
(the verify step **retries** on GHCR signature-propagation lag rather than red-flagging — see the
cosign-verify flake note below) → **manually bump the image tag in the sibling `haynes-ops` repo**
(`kubernetes/main/apps/frontend/haynesnetwork/app/helmrelease.yaml`) → **Flux reconciles** →
`kubectl` context **`haynes-ops`** to observe. There is **no Flux image automation** — deploy is the
manual tag bump. Runbook: `docs/ops/004-deploy-runbook.md`.

**Workflow.** GATE A is executed (PR flow). `main` is branch-protected: branch `<type>/<slug>` → PR
→ required checks `lint-and-typecheck`, `test`, `build` green → squash-merge. `e2e` is advisory.
Local merge gate mirrors CI: `pnpm lint && pnpm lint:css && pnpm typecheck && pnpm test && pnpm build`.
`pnpm dev:local` boots the whole app with no Docker (embedded PG16 + stub OIDC/*arr/Seerr) on :3000.

**Board status.** All release-sized plans **001–016 are in `.agents/plans/completed/`** (see
`.agents/plans/README.md`). Post-016, session 2 shipped v0.14.1→v0.29.0 as a run of owner-feedback
batches that hardened the trash automation loop into a proven production pipeline. Nothing buildable
is queued; the next session is owner-directed (agenda below).

## The trash automation pipeline — as-built and PROVEN

**First production sweep ran 2026-07-09 23:45 ET: 14/15 deleted, 90.7 GiB reclaimed.** The one
survivor was **honestly guardian-skipped** because it left the rule pool mid-window (the guardian
re-checks eligibility at the deletion gate — correct behavior, not a bug). Seerr entries for the
deleted items were cleared via **forceSeerr**; the **Pushover** run summary was delivered. This is
the loop working end-to-end against real Radarr/Sonarr/Maintainerr/Plex/Seerr.

The pipeline is a **separation of responsibilities**: *rules promote candidates, the app schedules
deletion, humans rescue.* Four layers:

1. **Rules (Maintainerr, source of truth for the candidate pool).**
   - **Movies:** IMDb rating **< 6.0** & votes **≥ 100** & **never-watched-on-HaynesOps** & **NOT a
     media request** → **~685 candidates**.
   - **TV:** rating **< 6.0** → **~8–13 candidates**.
   - `deleteAfterDays 9999` + `arrAction 0` (DO_NOTHING) so **Maintainerr never deletes on its own** —
     the app owns deletion timing. The **SAFE audit enforces Maintainerr aging invariants** so a rule
     pool can never self-delete out from under the app (v0.27.0).

2. **Pools → per-kind tabs.** `/trash` is **Overview · Movies · TV · Recently Deleted · Activity**.
   The pending walls are **poster walls served from a Postgres read-model** (`trash_candidates`,
   ADR-035, migration 0027) — *not* live Maintainerr crawls (that was the 9.5s→148ms fix; see the
   incident log). Candidates are **paginated**, **strategy-sorted** ("Next up" mirrors the deletion
   strategy), refreshed on an **8h Maintainerr cadence label** plus a **5-min post-save refresh**.

3. **Batches.** Admins **create** a batch with **GB- or count-targeting**, the **admin gate is ON**,
   deletion happens in **green-light windows**. Users get **family save windows** to rescue posters.
   An admin can **force-expire mid-window** behind a **typed confirmation** (audited). The **sweep
   runs at :45 hourly** (CronJob) and only ever deletes **expired, green-lit** batches. One open
   batch per kind is the enforced invariant.

4. **Notifications (Pushover).** Fired on **created / green-lit / final-warning (2h before) /
   day-before / swept**. Delivery uses an **all-day window by default** now (was 18–22). Transactional
   `notification_outbox` enqueued in the same tx as the transition; a `notify-outbox` CronJob drains it.

**Space policy (armed).** Over-target mode: **80% target vs 78.8% live**, **7-day cooldown**,
**minCandidates 10**, **per-kind caps**. A continuous mode is also available. The policy is
**propose-only** — it drafts batches into the normal admin gate; it never deletes or promotes.

**Separation-of-responsibilities ruling (owner-settled this session):** rules promote / the app
schedules / humans rescue. There is **NO requester guardian keep** — a requested item shows an
**info badge only** (it does not block deletion). The **recently-watched keep is retained** (real
protection). Cross-server watch visibility on the walls is **informational, not protection**.

## Roles

- **Admin ×2** — full control.
- **Family (KAH517)** — view + save/unsave + restore + window rescue.
- **Default** — view + save/unsave.
- **Mobile admin fully works** — Users role-select, the roles editor, and all settings are
  portrait-safe (fixed this session; the role editor works on phones).

## Owner's remaining personal items

- **MFA** — ✅ DONE (PLAN-011, 2026-07-10): native-account MFA live via Authentik blueprints; owner
  enrolled a 1Password passkey + TOTP backup. See the top block + ADR-042 / OPS-009. Only Q-10
  (akadmin interactive-login policy) / Q-11 (blueprint the OIDC provider/app) remain.
- **Optional Cloudflare WAF / HSTS** — deferred; the zone-scoped token was never provided, so this
  stays owner-gated.
- **Zscaler categorization** — RESOLVED (owner's request approved).

## NEXT SESSION AGENDA (owner-stated)

1. **Larger site features** (owner will direct).
2. **Authentik MFA hardening + blueprints/GitOps migration** — ✅ DONE (PLAN-011, 2026-07-10).
   The login estate is now config-as-code blueprints in `haynes-ops`
   (`kubernetes/main/apps/network/authentik/app/blueprints/`) with native-account MFA live; the
   executed record (objects, pks, apply/verify/rollback, the Safari caveat, credential locations) is
   **`docs/ops/009-authentik-blueprints-and-mfa.md`** and the decision is **ADR-042**. The branding-era
   API seed (`docs/ops/authentik-apply-seed/` + `docs/ops/001-authentik-provisioning.md`) remains the
   content-rollback source and the record for the still-API-managed OIDC provider (Q-11).

## Morning check owed

**Kometa runs at 6:30 AM.** Verify it does **not** re-import the 14 deleted movies. All 14 are below
the chart vote floors, so it shouldn't — but confirm. **Lever if it does:** set
`radarr_add_missing: false` per chart in Kometa config.

## Known flakes / backlog

- **57P01 CI flake** — embedded-PG teardown race hits `packages/auth` and `packages/sync`
  (`incremental-sync.test.ts`). **Rerun protocol:** just re-run the failed job; it's non-deterministic
  teardown, not a real failure.
- **Catalog keyboard-reorder e2e (T-8)** — known flaky.
- **Family-window e2e** — serial-state flake.
- **Rules tuning v2** — owner-requested: bring in **non-IMDb metrics** (the current pool is
  IMDb-rating-driven). Not yet built.
- **Recently-Deleted "By: System"** for cron sweeps — consider crediting the human who green-lit the
  batch instead of the cron actor.
- **`notification_outbox` cleanup** — old `saved_reason` / `requested_override` columns are now
  unread; candidates for a cleanup migration.

## Where to look

- **Docs index:** `docs/README.md`. Invariants: `packages/domain/README.md` (single-writer,
  audit-in-same-tx, arr-write import confinement).
- **Deploy:** `docs/ops/004-deploy-runbook.md` (manual tag bump in `haynes-ops`; the 1Password
  `haynesnetwork` secret contract).
- **Local verify (no Docker):** `docs/ops/003-local-verification.md`. Tests run embedded PG16 — never
  SQLite/MySQL; `@embedded-postgres/linux-x64` MUST stay in `pnpm-workspace.yaml` `allowBuilds`.
- **Cutover / edge:** `docs/ops/005-root-domain-cutover.md` (Executed). Post-cutover watch items live
  there.
- **Image signing / break-glass:** `docs/ops/006-image-signing.md` (dedicated Enforce policy;
  rollbacks must target signed tags v0.7.0+).
- **Trash wall perf (ADR-035 read-model):** `.agents/context/2026-07-09-trash-wall-perf.md`.
- **Session-2 full chronicle:** `.agents/context/2026-07-10-session-wrap.md`.

## History

- **Session-2 chronicle (v0.14.1→v0.29.0):** `.agents/context/2026-07-10-session-wrap.md`.
- **Session-1 board build (plans 002–016, v0.5.0→v0.22.0):** as-built records in
  `.agents/plans/completed/`; the pre-session-2 HANDOFF narrative is preserved in git history.
- **Bootstrap → v0.3.1 (waves 1–11) + historical gotchas:**
  `.agents/context/2026-07-04-waves-1-11-archive.md`. Kickoff decisions:
  `.agents/context/2026-07-03-kickoff.md`. Consolidated backlog:
  `.agents/context/2026-07-05-backlog-recon.md`.
