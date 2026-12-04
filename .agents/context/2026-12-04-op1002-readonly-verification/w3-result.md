# Story 1002 — Recorded app state for the two paused repairs

**PROVED.** Both original Fixes are `completed` and both original Watch Carries are `verified`. The normal import matcher completed Pokémon on October 14 at `12:30:03.788176Z` and Mickey at `12:45:04.096587Z`. Mickey was the only original Fix or Carry with a recorded update after `12:45:00Z` that day. A later Sonarr import recorded for Pokémon E34 used a different release, and the app's Title Check recorded file `81098` for that episode on November 5.

## Commands run

All times in this section are UTC on December 4, 2026.

| Time | Read |
| --- | --- |
| 22:38:57 | Located the designated repo and read the saved checkpoint with `gh issue view 992 -R thaynes43/haynesnetwork --json number,title,body,comments,updatedAt`. |
| 22:39:05–22:39:45 | Read the repo guidance, Drizzle schemas, release manifest and relevant domain code with `ls`, `rg`, `cat` and `sed`. Read app and replica pod metadata with `kubectl get`, then queried the original Fixes, Carries, action keys and linked imports. |
| 22:39:54–22:41:16 | Read the Fix matcher, Carry writers, ledger normalizer and audit schemas. Queried the replica for Carry detail and mark audits, linked and target events, Title Checks, queue cleanup and other open rows. A malformed event SELECT at 22:40:34 stopped that transaction after the earlier SELECTs. Corrected the SQL and reran the affected reads on the same replica at 22:41:16. |
| 22:41:34–22:42:22 | Read Title Check revalidation, release notes, controller documentation and the sync-run schema. Queried bounded sync runs, explicit episode targets in app event payloads, matching repair IDs and table/column metadata. |
| 22:42:47–22:43:10 | Read the staff CLI dispatch and saved documentation for prior controller finishes. A diagnostic JSON key projection at 22:42:47 expected the wrong JSON shape. Replaced it with a read-only timestamp projection and confirmed Carry timestamps and snapshot counts on the same replica at 22:43:10. |

Every DB session used `kubectl exec -i -n database postgres16-7 -c postgres -- psql -X -w -v ON_ERROR_STOP=1 -d haynesnetwork`, started with `SET default_transaction_read_only=on;` and used a repeatable-read, read-only transaction in UTC. The replica reported `pg_is_in_recovery() = true` and `transaction_read_only = on`. The main event, file, queue and open-row snapshot was `22:41:16.426414Z`, following replay through `22:41:16.164637Z`. The final Carry cross-check snapshot was `22:43:10.678436Z`.

## Facts observed

### Original Fixes and Watch Carries

**PROVED by the replica.** All values in the next two tables are UTC on October 14, 2026.

| Subject and Fix ID | Status and path | `created_at` | `updated_at` | `completed_event_id` |
| --- | --- | --- | --- | --- |
| Mickey `37685a87-1e02-4cd4-bce7-1600c9a55c33` | `completed`, `delete_search` | 12:32:47.355101 | 12:45:04.096587 | `8b425af9-0436-4832-83e6-2b2f58715b2e` (67063) |
| Pokémon `62c5935f-61d7-42dd-a731-5c19ac600d74` | `completed`, `delete_search` | 12:24:59.239517 | 12:30:03.788176 | `c283a26e-3ba4-4bf4-8fc9-8335806df94b` (67058) |

Both have reason `wrong_content`, episode scope, a null requester and a null `seerr_issue_id`. Mickey's lead episode is `37225`, with `37225/37226` in the selected slot. Pokémon's lead and only target is `49232`. No Repair Request directly links to either Fix. `fix_requests` has two timestamp columns, `created_at` and `updated_at`, plus the import event link. The completion audit for Mickey is `954e31e1-15db-44ab-ae05-284e3e3c2c02`, which names both import event UUIDs `8b425af9-0436-4832-83e6-2b2f58715b2e` and `1b49df02-09e5-41d3-886b-fec6b9b634d3`. Pokémon's completion audit is `ceacab0e-7655-4d4d-ab64-950ec0bcc58d`, which names `c283a26e-3ba4-4bf4-8fc9-8335806df94b`.

| Subject and Carry ID | Status | `taken_at` | `created_at` | `updated_at` | `detail.deleteRecovery.at` | `summary.verification.at` |
| --- | --- | --- | --- | --- | --- | --- |
| Mickey `435140f6-508e-49de-9dc0-4eb6a3c6ff50` | `verified` | 12:32:33.053 | 12:32:46.755569 | 12:33:03.227 | 12:32:47.484 | 12:33:03.227 |
| Pokémon `72b80e16-b42e-464a-9362-4490a614366a` | `verified` | 12:24:17.259 | 12:24:59.216483 | 12:25:42.331 | 12:24:59.642 | 12:25:42.331 |

Both Carries link through `detail.fixRequestId` to the original Fix. The Carry schema has no event FK or dedicated `completed_at`/`closed_at`. Both have deletion plan version 1, `grabStarted=true`, empty `pendingDeletes`, zero failed writes and mismatches, and no `wrongContentNoGrabRecovery` marker or `closedAt`. Mickey recorded one pre-clear and one carried mark, with zero lost. Pokémon recorded zero mark writes and zero lost. The immutable Carry Snapshot has 42 Mickey state rows and four Pokémon state rows, all created at their respective Carry's `created_at`.

### Fix action audits and Carry mark audits since October 14 12:00Z

**PROVED by the replica and the staff writer in `packages/domain/src/wrong-content-replace.ts`.** Each Fix action is an element of `fix_requests.actions_taken`, identified here by Fix plus 1-based ordinal. The elements have no separate row IDs. Every row in the table is attributed to the staff repair tool. Times are UTC on October 14. Ordinal order is the persisted order.

| Ordinal | Kind | Mickey `at` | Pokémon `at` |
| --- | --- | --- | --- |
| 1 | `created` | 12:32:47.360 | 12:24:59.253 |
| 2 | `wrong_content_replace` | 12:32:47.475 | 12:24:59.625 |
| 3 | `delete_file` | 12:32:47.416 | 12:24:59.305 |
| 4 | `delete_read_back` | 12:32:47.475 | 12:24:59.625 |
| 5 | `grab_intent` | 12:32:47.502 | 12:24:59.680 |
| 6 | `release_grab` | 12:33:03.230 | 12:25:42.343 |
| 7 | `watch_carry` | 12:33:03.230 | 12:25:42.343 |

Mickey's intent and grab both record release key `63dffbef6cf3fe0a`. Pokémon's record `44b65d7b7a6c760c`. The final `watch_carry` action on each records `verified`. These seven entries exhaust each Fix's action array in the snapshot.

| Carry mark ID | Kind | Created (October 14 UTC) | Outcome | Actor class |
| --- | --- | --- | --- | --- |
| `12e56b55-0351-4101-931f-a72102fb8c28` | Mickey `pre_clear / pre_clear` | 12:32:47.347820 | OK | Staff repair tool |
| `a0ee9792-2dd0-416a-91b2-0eb1099aeb10` | Mickey `carry / carried` | 12:32:55.330023 | OK | Staff repair tool |

### Related ledger events since October 14 12:00Z

**PROVED by the replica.** Scoped by original Fix and Carry links, the three episodes and the two original download GUIDs. `recorded_at` and `created_at` matched on all 18 rows. Sonarr row attribution below is the actor that recorded the event in the app. The initiating actor for the November Sonarr activity is **UNPROVED**.

| Subject | Event ID | Kind / source record | Occurred (2026 UTC) | Recorded and created (2026 UTC) | Actor class |
| --- | --- | --- | --- | --- | --- |
| Pokémon | `8cb22350-021d-4202-aabf-0cf1cfea8599` | fix_requested | Oct 14 12:24:59.255 | Oct 14 12:24:59.239517 | Staff repair tool |
| Pokémon | `bc065daf-32f1-412b-bd16-c8e2fb84a439` | fix_actioned | Oct 14 12:24:59.631 | Oct 14 12:24:59.621603 | Staff repair tool |
| Pokémon | `abcf1286-56b5-4859-a454-a6567026e645` | deleted / episodeFileDeleted `67056` / ep. `49232` | Oct 14 12:24:59 | Oct 14 12:30:03.633756 | Sync ingestion of Sonarr history |
| Pokémon | `a353d042-325f-43de-9e10-03a7e2826248` | grabbed / grabbed `67057` / ep. `49232` | Oct 14 12:25:00 | Oct 14 12:30:03.633756 | Sync ingestion of Sonarr history |
| Pokémon | `c283a26e-3ba4-4bf4-8fc9-8335806df94b` | imported / downloadFolderImported `67058` / ep. `49232` | Oct 14 12:26:00 | Oct 14 12:30:03.633756 | Sync ingestion of Sonarr history |
| Pokémon | `ceacab0e-7655-4d4d-ab64-950ec0bcc58d` | fix_completed | Oct 14 12:30:03.831 | Oct 14 12:30:03.788176 | Sync completion matcher |
| Mickey | `ffc964b9-a448-44c8-b048-d0d157986706` | fix_requested | Oct 14 12:32:47.361 | Oct 14 12:32:47.355101 | Staff repair tool |
| Mickey | `6e0dfd48-9455-4642-a0e3-9aad9919d595` | fix_actioned | Oct 14 12:32:47.478 | Oct 14 12:32:47.47436 | Staff repair tool |
| Mickey | `048c76bb-7656-4e65-983a-c5ac8496268a` | deleted / episodeFileDeleted `67060` / ep. `37226` | Oct 14 12:32:47 | Oct 14 12:45:03.944107 | Sync ingestion of Sonarr history |
| Mickey | `e61d750e-33e2-4251-bd01-f0337d58b7e9` | deleted / episodeFileDeleted `67059` / ep. `37225` | Oct 14 12:32:47 | Oct 14 12:45:03.944107 | Sync ingestion of Sonarr history |
| Mickey | `61b83520-78ed-4015-a027-7b721d48d9de` | grabbed / grabbed `67061` / ep. `37225` | Oct 14 12:32:48 | Oct 14 12:45:03.944107 | Sync ingestion of Sonarr history |
| Mickey | `9837626a-686e-443a-b296-dd18bad65477` | grabbed / grabbed `67062` / ep. `37226` | Oct 14 12:32:48 | Oct 14 12:45:03.944107 | Sync ingestion of Sonarr history |
| Mickey | `1b49df02-09e5-41d3-886b-fec6b9b634d3` | imported / downloadFolderImported `67064` / ep. `37226` | Oct 14 12:34:00 | Oct 14 12:45:03.944107 | Sync ingestion of Sonarr history |
| Mickey | `8b425af9-0436-4832-83e6-2b2f58715b2e` | imported / downloadFolderImported `67063` / ep. `37225` | Oct 14 12:34:00 | Oct 14 12:45:03.944107 | Sync ingestion of Sonarr history |
| Mickey | `954e31e1-15db-44ab-ae05-284e3e3c2c02` | fix_completed | Oct 14 12:45:04.122 | Oct 14 12:45:04.096587 | Sync completion matcher |
| Pokémon | `42937ed5-5d69-4558-bf93-d8723474c5ee` | grabbed / grabbed `69723` / ep. `49232` | Nov 05 00:12:22 | Nov 05 00:15:04.555177 | Sync ingestion of Sonarr history |
| Pokémon | `aba5de95-714a-4fd3-b029-738fec5d95df` | deleted / episodeFileDeleted `70070` / ep. `49232` | Nov 05 04:51:00 | Nov 05 05:00:08.634173 | Sync ingestion of Sonarr history |
| Pokémon | `bc3578ad-5fe5-4cbd-9a53-b9d18f81460c` | imported / downloadFolderImported `70071` / ep. `49232` | Nov 05 04:51:00 | Nov 05 05:00:08.634173 | Sync ingestion of Sonarr history |

**PROVED from the sync-run audit and matcher source.** Successful Sonarr incremental runs `f1058007-6941-4151-b9b2-4fd3fbe43c8a` (October 14, `12:30:03.571150–12:30:03.641046Z`) and `9c2de5ba-0f43-44a6-bd7a-427cb879cd5e` (October 14, `12:45:03.888072–12:45:03.950917Z`) bracket the respective import recordings. `packages/sync/src/orchestrator.ts:1950` calls `completeFixRequests` after history ingest. In `packages/domain/src/fix-requests.ts:686–779`, the matcher checks the previously verified linked Carry and the import for each episode in the slot. It sets `status`, `completed_event_id` and `updated_at`, then inserts the `fix_completed` event in the same transaction. The November import recording is bracketed by successful incremental run `49c94670-09ed-4ff9-95c6-f706987304d7` (`05:00:08.486245–05:00:08.653238Z` on November 5).

### Episode files and release names recorded by the app

**PROVED by `title_checks` and the matching ledger events.** Title Checks record file IDs, episode membership, and names judged from history. Their schema has no byte-size field. The four import event payloads lack file ID and size fields. v0.127.1's normalizer can preserve `episodeFileId` and `size` on newly normalized Sonarr imports when source data supplies them. Mickey imports `67063/67064` have GUID `0994b439-5ecf-4f6c-940b-c3f28772f863`. The original Pokémon import `67058` has GUID `ba7f6d04-f0a5-47c5-a148-46e9ba314dd1`.

| Subject | Episode ID(s) | Recorded file ID and Title Check row ID | Sonarr import / time (UTC) | Title Check created and updated (UTC) | Recorded source release |
| --- | --- | --- | --- | --- | --- |
| Mickey | `37225, 37226` | `80066`, `cbb7e6e6-4acd-4cbc-a14d-6c8d753c3685` | `67063/67064`, Oct 14 12:34:00 | Oct 14 12:35:03.135 | `Mickey.Mouse..MixedUp.Adventures.S01E45E46.Happy.Hot.Diggity.Dog.Holiday..Happy.Holiday.Helpers.MULTI.1080p.DSNP.WEB-DL.AAC2.0.x264-AndreMor` |
| Pokémon original | `49232` | `80065`, `660f06d8-95f3-48aa-a9e6-73709a2ae5cd` | `67058`, Oct 14 12:26:00 | Oct 14 12:35:03.135 | `Pokemon.S03E34.Hour.of.the.Houndour.DUBBED.480p.WEBRip.AAC.2.0.x264-SRS` |
| Pokémon later | `49232` | `81098`, `31ad0e65-8ada-473c-8c17-41b7a77ef3a1` | `70071`, Nov 05 04:51:00 | Nov 05 05:35:03.967 | `Pokemon.Horizons.The.Series.S03E34.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid` |

The November Pokémon timeline records grab `69723` under GUID `6173ec98-bfa0-4df9-9ac6-fffc6f4eb832` at `00:12:22Z`, then deletion `70070` of the prior SRS-named file and import `70071` under the new GUID at `04:51:00Z`. The app recorded the latter two events at `05:00:08.634173Z`. No newer matching Mickey import or Title Check was found. `cleared_at` is null on all three Title Checks. Both October rows have verdict `agrees` and the November row has verdict `silent`. The revalidation writer specifically checks open `disagrees` flags, so these rows establish historical file mappings. Current native file identity and content are **UNPROVED**. Sources in the v0.127.1 worktree are `packages/db/src/schema/title-checks.ts`, `packages/domain/src/title-check.ts:649–687` and `packages/sync/src/normalize.ts:94–128`.

### Pokémon controller finish 64 and the app writers

**PROVED by the code and replica.** App-side completion is satisfied. The original Carry already verified at `12:25:42.331Z` in the staff replacement run, then normal sync completed its Fix at `12:30:03.788176Z`, before the saved adoption command 63. The original Fix and Carry have no open app-side lifecycle obligation.

**PROVED by the v0.127.1 source.** The app CLI's wrong-content `carry-finish` calls `finishWrongContentReplaceCarry`. It rereads deletion evidence, updates `watch_carries.scope`, `detail.deleteRecovery`, `status` and `updated_at`, and reruns watch-state carry from the snapshot. For any required mark writes it appends `watch_carry_marks` rows with before/target state, calls and result, and updates the Carry's counters and timestamp. It writes `summary.verification` with the timestamp, totals and read-back details, and settles to `verified` or `mismatch`. An unresolved deletion can leave it `cleared`; a fully retained move can be refused after mark restoration. In the separate no-grab recovery branch, a matching pending/actioned staff Fix can be marked `failed` with an appended `wrong_content_no_grab_recovery` action and a `fix_failed` event, while the Carry receives `detail.wrongContentNoGrabRecovery.closedAt`. Pokémon's recorded `grabStarted=true`, `release_grab` and terminal Fix exclude that branch. Sources are `packages/sync/src/scripts/repair-guide.ts:1033`, `packages/domain/src/wrong-content-replace.ts:317–620`, `packages/domain/src/watch-carry.ts:504–560,833–990,1010–1044` and `packages/domain/src/fix-requests.ts:442–477`.

**CONSISTENT-ONLY for controller command 64's exact behavior.** Prior accepted Pokémon finishes in `.agents/context/2026-10-14-pokemon-completed-slot-proof.md` record the controller acceptance and checkpoint after normal app completion and after strict file, stream and both-server Plex verification. #992 says E34's finish 64 was prepared and undelivered. The application evidence already fulfills the DB prerequisites, while the exact planned controller write and its acceptance remain **UNPROVED** by the replica. [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992)

### Janitor, failed-download holds, loop guard and other open rows

**PROVED by `arr_queue_cleanup_actions`.** Since October 14 at 00:00Z, five rows match the original GUIDs or any of the three episode IDs. All five are attributed to the janitor and have the same later Pokémon GUID `6173ec98-bfa0-4df9-9ac6-fffc6f4eb832`, Sonarr episode `49232`, queue item `1249637056`, class `unknown`, mode `census`, outcome `observed`.

| Janitor audit ID | Created (2026 UTC) | Action |
| --- | --- | --- |
| `5b3e8a96-c250-43b2-a507-0b7a26bd42a3` | Nov 05 00:25:04.32 | `skipped_young` |
| `95a321fc-886c-43d2-9127-f285732ae5ba` | Nov 05 01:25:03.541 | `skipped_young` |
| `bd1cdd7d-7195-43f7-8ee5-0c155c6c7691` | Nov 05 02:25:04.3 | `none` |
| `7d55c6a5-a623-41a5-8ea3-f1038fdfe258` | Nov 05 03:25:04.717 | `none` |
| `72c24435-e411-4516-bd7f-ebbd75cbb416` | Nov 05 04:25:04.033 | `none` |

Zero matching rows name either original GUID or either Mickey episode. Zero matching rows record a failed-download hold, `skipped_loop`, or an enforced janitor action. The target Sonarr history copy also has no matching failed-download event in scope. `packages/domain/src/queue-cleanup.ts:2347–2374` records failed-download holds as `bad_release / none / observed`. The five recorded observations use class `unknown`.

**PROVED by the replica.** Other open records created from October 14 at 00:00Z onward, covering both original media item IDs and any Sonarr media item with the same TVDB ID. Carry matching also used the native series IDs and counted a stranded `snapshot` conservatively as open.

| Series | Open Fix count / IDs | Open Repair Request count / IDs | Open Carry count / IDs |
| --- | --- | --- | --- |
| Mickey | 0 / none | 0 / none | 0 / none |
| Pokémon | 0 / none | 0 / none | 0 / none |

### Installed app

**PROVED by Kubernetes metadata.** Three Ready `haynesnetwork-main` pods used `ghcr.io/thaynes43/haynesnetwork:v0.127.1` at observed image ID digest `sha256:75c79136f290eadd73cac8bb674942750ddafec76b4e63fbbddcadbb0d45c69e`. The designated worktree's release manifest also reads `0.127.1`. The October checkpoint documented v0.125.4. The installed version provides the current source comparison, while the historical DB event shape and sync-run audit establish the earlier completion path. [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992)

## Claims table

| Claim | Status | Evidence | Confidence |
| --- | --- | --- | --- |
| Both original Fixes are terminal and both original Carries are verified, with no pending marks recorded. | PROVED | Four rows, both Carry verification summaries, two successful Mickey mark audits, and both linked completion events. | high |
| Since 12:45:00Z on October 14 the only recorded update to the original four rows is Mickey Fix completion via sync, at 12:45:04.096587Z. There is no recorded update to them after the 12:45:11.382438Z saved stop verification. | PROVED | Four `updated_at` values, Fix action arrays, Carry mark times, completion event payload and nearby sync-run audit. | high |
| Mickey's ledger and Title Check show import `67063/67064` under the saved GUID and file `80066` on both episodes. | PROVED | Import payloads and Title Check for both episode IDs. | high |
| Pokémon's original Fix completed from `67058` and a new file ID `81098` was later recorded for episode `49232` with import `70071` on November 5 at 04:51Z. | PROVED | Linked October event, November delete/import events, and both Title Check rows. | high |
| Pokémon `81098` and Mickey `80066` are still the native files. | CONSISTENT-ONLY | They are the latest matching app records. The replica's Title Check history does not provide a current per-episode inventory. | med |
| The current native episode files, byte sizes or content are independently established for either series. | UNPROVED | Historical import fields lack file ID/size, and Title Checks lack size and judge release names. | low |
| Pokémon finish 64 would have followed the older strict controller finish and checkpoint pattern. | CONSISTENT-ONLY | Prior accepted-finish documentation, and #992's prepared/undelivered statement. Exact command is external to the replica. | med |
| The replica proves delivery or acceptance of command 64, or Mickey controller adoption or finish. | UNPROVED | Both Fix audits have seven original actions and the only lifecycle completion is the normal sync event. The controller has its own receipts. | low |
| The November Pokémon replacement was initiated by a person, staff tool, or Sonarr automation. | UNPROVED | Sonarr history and sync identify the data source, and janitor evidence shows only census observations. No attributable initiating event was found. | low |
| No matching recorded failed-download hold, loop skip, or janitor action and no other qualifying open Fix, Repair Request or Carry. | PROVED | Queue audit scope and six zero-count open-row checks. | high |

## Differences from saved evidence in GH #992

- **PROVED.** Mickey's `search_triggered` snapshot described the 12:38:34Z observation. Normal sync recorded both imports at `12:45:03.944107Z` and completed the Fix at `12:45:04.096587Z`, after the owned Job stop request at `12:44:20.873746Z` and before the fresh absence check at `12:45:11.382438Z`. Its verified Carry predates these events. The matching selection, GUID, import IDs and file ID all agree with the saved checkpoint. [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992)
- **PROVED.** Pokémon's saved normal event and original file ID are corroborated. The event timestamp stored at microsecond precision is `12:30:03.633756Z`. The later November import and Title Check document a different file ID and source release. [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992)
- **UNPROVED by this check.** The October checkpoint's command 63 adoption receipt, undelivered command 64, and Mickey controller state and no-command evidence remain controller-side evidence. Normal app completion adds no acceptance evidence to those saved controller claims. [GH #992](https://github.com/thaynes43/haynesnetwork/issues/992)

## Gaps (exact)

- **UNPROVED.** Raw Sonarr Episode, EpisodeFile and History rows. The three original native import IDs and November import ID are represented by normalized app events, which lack the raw native records and their file/byte fields. `title_checks` supplies the three recorded file IDs and their historical mappings. The replica lacks a current per-episode Sonarr file inventory. Pokémon's saved `839928932` bytes for `80065` cannot be reread here. Neither `81098`'s bytes, whether its size differs, nor `80066`'s bytes is available in the queried replica evidence.
- **UNPROVED.** Mickey's native queue-absent observation, absence of an owned-import intent outside the app audit, exact controller state/index/serial and delivery history. The replica can show the absence of relevant app action entries and janitor observations for the original GUID.
- **UNPROVED.** The Pokémon and Mickey PVC checkpoint manifests, digests, controller command/receipt files, including commands 63/64 and Mickey 112/113, accepted checkpoints and protected-file read-backs. The replica contains no controller transport or PVC receipt records.
- **UNPROVED.** Current physical files, their sampled or full hashes, episode content, English streams, current Plex item and part identities, account marks, preferences, or the saved E34 all-context verification. The Carry is the app's recorded audit of its earlier run.
- **UNPROVED.** Initiator of the later Pokémon activity, native Sonarr queue/history entries outside the normalized projection, and any out-of-band writes or observations that left no matching app audit. All evidence routes used were available. The two SQL diagnostics listed above were corrected on the replica. An optional local artifact checker stopped because the `python` executable was missing. The Markdown headings and audit tables were read back directly.

## No-write statement

The only output written was this local Markdown result. All replica data reads used read-only transactions. No media, other pods, app/service state, watch state, controller state, tracker, Git repository or Kubernetes resources were changed. No application or media-service HTTP call, media extraction, temporary media file, or credential access was performed.
