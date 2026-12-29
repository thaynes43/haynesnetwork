# OP1559: Repair Guide dead-end audit (TV episodes)

Status: final. 12 of the 31 state rows were reproduced in the local fixture app; 19 are read from code only.
Code read: branch `agent/op1559-dead-ends` at `90045886` (#1108 included as it stood then; its later commit `42e0149a` was not reviewed). Sonarr source: tag `v4.0.20.3012`, commit
`cab419ade8`. Audit only: no product code changed.

**Corrected 2026-12-29.** The first version said the usual file is "at target". Live figures show that is rare, about 1.3%
of episode files. The conclusion stands; the cause it gave does not. The main finding, step 4 points 4 to 6, the matrix and
problem 1 below are the corrected text.

**Yardstick (owner ruling, 2026-12-28 ET).** "Fix" asks the viewer nothing. The backend works out what is wrong and
repairs the episode; anything that is a choice gets its own name. So this note does not judge the wording or order of
the guide's questions. It records what the backend must handle after one press.

Short names used below:

- **Guide**: `apps/web/app/(app)/library/[id]/repair-guide.tsx`. **Slot**: `ActionSlot` in `item-detail.tsx`, same folder.
- **Blocklist path**: mark the old download failed, leave the file, run EpisodeSearch.
- **Delete path**: delete the file, run EpisodeSearch.
- **At target**: the file meets the profile's quality cutoff and its custom-format cutoff.

## Main finding

For the most common case (an episode on disk that came from its own single download) every "replace it" reason runs the
blocklist path. The file stays, and Sonarr then compares every release with that file. **It refuses any release that is
not better than the file**: below the quality cutoff it takes a higher quality, or the same quality with a higher score while
the file's own score is below the format cutoff; at target it takes nothing. A correct copy that is exactly as good as the wrong or broken one is refused, and an equally good
correct copy is usually what the viewer needs. So the Fix is not unlucky; it asks for an upgrade when the viewer needs a
replacement, and "Search again" asks for the upgrade again. An episode that came from a pack, or has no download record,
gets the delete path, which can work. #1108 tells the truth about this result and frees the episode. It does not make the
search able to succeed.

**How common each case is.** Measured live and read-only by the coordinator on 2026-12-29: of 66,728 episode files in 1,012
series, 953 meet their quality cutoff and 894 meet both cutoffs (about 1.3%). So "below target" is the normal case and "at
target" the rare one. "Propers and Repacks" is set to "Do not Prefer". The four files of the reported season (Ghosts (US)
season 6) are WEBDL-2160p with score 1775 and a format cutoff of 500, and none meets the quality cutoff. For files like
these Sonarr takes only a higher quality; even a better-scored WEBDL-2160p is refused (step 4 point 4). That is the season
as it is now: the reported S06E03 file is gone, and its values were not read.

## Step 4: can a search ever succeed while the file is in place?

Paths are under Sonarr `src/`; `NzbDrone.Core/` is left out unless it is ambiguous.

1. **Marking the old download failed does not touch the file.** `POST history/failed/{id}`
   (`Sonarr.Api.V3/History/HistoryController.cs:131-136`) calls `FailedDownloadService.MarkAsFailed`
   (`Download/FailedDownloadService.cs:33-59`), which only publishes `DownloadFailedEvent`. Its five handlers add a
   blocklist row (`Blocklisting/BlocklistService.cs:174-205`), write a history row (`History/HistoryService.cs:233-257`),
   write a download-history row only for a tracked download (`Download/History/DownloadHistoryService.cs:186-209`), remove
   a tracked download from the client (`Download/DownloadEventHub.cs:26-46`), and may queue another EpisodeSearch
   (`Download/RedownloadFailedDownloadService.cs:32-79`). None deletes or unlinks an episode file.
2. **It can only make a search harder.** The blocklist is one more reason to reject a release
   (`DecisionEngine/Specifications/BlocklistSpecification.cs:22-28`). It never makes a release acceptable.
3. **A search by a person has no exemption from the file on disk.** `UpgradeDiskSpecification.cs:27-52` loops over the
   episode's file and never reads `searchCriteria`. `CutoffNotMet` false gives "Existing file meets cutoff".
4. **`CutoffNotMet` (`UpgradableSpecification.cs:150-168`) is true in three cases only:** the file's quality is below the
   cutoff (126-132); the release is a higher revision of the exact same quality (134-137, 170-182); the file's
   custom-format score is below the format cutoff (142-148).

   Live, most files are in the "Quality below cutoff" row, and "Do not Prefer" is set (see the main finding). Under that
   setting a better revision earns nothing in any row (83-103), so PROPER and REPACK are no way out.

| File on disk | What a search can take | Lines (`UpgradableSpecification.cs`) |
|---|---|---|
| At target | Only a PROPER, REPACK or REAL of the **same exact quality** (WEBDL-1080p does not match WEBRip-1080p), and only when "Propers and Repacks" is not "Do not Prefer" | 134-137, 170-182; accepted at 53-58 |
| At target, "Do not Prefer" | Nothing. The revision passes step 3 but then falls to 86-103: no better score is `CustomFormatScore`, a better score is `CustomFormatCutoff` | 53, 83-103 |
| Quality at cutoff, format score below its cutoff | Same-rank quality with a strictly higher score, by at least the profile's minimum increment. Higher quality is refused (75-81), lower is refused (43-47) | 83-121 |
| **Quality below cutoff (the normal case)** | A higher-ranked quality, or the same quality with a strictly higher score (or a better revision, unless "Do not Prefer"). **The same quality with an equal or lower score is refused** as `CustomFormatScore`. **Once the file's own score is at the format cutoff, the same quality is refused at any score** as `CustomFormatCutoff`, so only a higher quality is left | 37-41, 83-121 |
| Profile does not allow upgrades | The cutoff becomes the first allowed quality (126), so in effect only a revision upgrade | 60-65, 126 |
| **No file** (`EpisodeFileId` 0) | Anything the ordinary rules allow: the loop has nothing to compare with | `UpgradeDiskSpecification.cs:31` |

   A REPACK must also come from the same release group and is refused under "Do not Upgrade"
   (`RepackSpecification.cs:28-79`). The plain PROPER age rule is skipped on a search (`RssSync/ProperSpecification.cs:27-32`).

5. **So "0 of 99" is likely this comparison, but that is not proven.** Whether the old S06E03 file was below or at target,
   Sonarr would refuse every release that was not better than it. If it was like the season's files today, only a quality
   above WEBDL-2160p could be taken. Nobody has read the 99 rejection reasons or the old file's values, and no search for this show is
   allowed. The proof would be `GET /release?episodeId=`: the rows would carry an "Existing file" rejection.
6. **Retrying rarely changes it.** Nothing the viewer does between two searches changes the file, the profile or the
   score. Only a better release appearing on an indexer would.
7. **A chosen release is different.** `POST /release` does not run the decision engine again
   (`Sonarr.Api.V3/Indexers/ReleaseController.cs:69-169`): it sends the listed release straight to the download client.
   The import check (`MediaFiles/EpisodeImport/Specifications/UpgradeSpecification.cs:33-86`) refuses only a lower
   quality, a lower revision, or a lower score at equal quality. **An equal-or-better release picked explicitly replaces the
   file with no delete first**, although an automatic search never takes an equal one. The old file stays through the whole
   download. The one gap is at import: Sonarr recycles or deletes the old file (`MediaFiles/UpgradeMediaFileService.cs:55-70`)
   and then moves the new one in (74-81). That gap is DESIGN-055 Q-13.
8. **"0 reports downloaded" is not quite final.** The count is `processed.Grabbed.Count`
   (`IndexerSearch/EpisodeSearchService.cs:117`). When the download client is unreachable an accepted release goes to
   pending instead (`Download/ProcessDownloadDecisions.cs:67-71, 96-124`) and counts as 0, so a copy can still arrive after
   #1108 has said "did not start a download" and freed the episode.

**What the app already has for this.** `wouldTakeWithoutFile` and `replacementCandidate` (`packages/domain/src/fix-guards.ts:32-50`)
read exactly this from the release list: the first release refused only because of the file on disk. The delete path uses
them (`fix-plan.ts:470-489`); the blocklist path returns before it reaches them (`fix-plan.ts:446-460`).

## State matrix

"Seen": **R** reproduced in the local fixture app as a member with every remedy on, **C** read from code only. "Works?" is whether what the viewer is offered can fix
the episode. The two right-hand columns are the ones the one-press Fix needs.

### On disk, from its own single download

"Works?" is the same below target (the normal case) and at target (about 1.3% of files): row 11 says when a search can still
take something.

| # | Viewer picks | Viewer reads | Server does | Next step offered | Works? | Server could work out by itself | Action that would fix it | Seen |
|---|---|---|---|---|---|---|---|---|
| 1 | Won't play | Play check, then "marked as failed... a search for a replacement starts". Then "This episode was not fixed. Sonarr searched and did not start a download. Your current file was not changed." | Blocklist path | Search again; Fix again | Rarely (step 4, row 11) | Whether any release is better than the file, and the best replacement, from one release list. The person's plays and which server they hit (`readPlaybackEvidence`) | Grab the chosen replacement over the file; if the only fault is a known-issue server, say so and name another server | R |
| 2 | Wrong version or quality | As 1, no play check | Blocklist path | As 1 | Rarely, as 11 | As 1 | As 1. If nothing better exists, say it is already the best available | C |
| 3 | Wrong language, file has it | "This file already has X audio" and how to pick the track | Reads the file; may set Plex's audio language | Set for everyone (original language only) | Yes | The file's tracks, the show's original language, the Plex setting. **Not** which language the person wanted | Set the Plex preference when the original language is present and not first | C |
| 4 | Wrong language, file lacks it | Preview of a release with that audio, or "No release with X audio is available" and "Ask staff" | Language Replace: delete, then grab the named release | Ask staff | Yes when a release exists | File lacks the household or original language; whether a release has it | Language Replace | C |
| 5 | Subtitles missing | "Bazarr is searching for subtitles" | Bazarr search, fire and forget | None | Maybe; no result is ever shown | `mediaInfo.subtitles` says whether the file has any | Bazarr search, without holding the episode (problem 5) | C |
| 6 | A different episode of this show | "What do you want to do?", then "Couldn't fix this episode" | Nothing | Done; or "Move this file" when its own slot is free | No, unless the move applies | The Title Check flag when the file **name** disagrees. The files' own identities: same size or length as another episode of the season | Grab the right release over it (#1562), or the re-map when the file belongs in a free slot | R |
| 7 | It plays a different show | "Couldn't fix this episode" | Nothing (`assertEpisodeFixSafe` refuses too) | Done | No | As 6; content identity needs the picture or subtitles | As 6 | C |
| 8 | Something else, no flag | "Replace this episode's file" ends as 7. "Continue with a different issue" takes text, then runs 1 | Nothing, or blocklist path | As 7 or 1 | No | As 1 | As 1; the text helps staff only | R |
| 9 | Any reason, flagged episode | Fix opens on "It plays a different show", so the default press ends as 7 | Nothing | "Move it" on the row when the slot is free | Only the move | The flag says which episode the file is | As 6 | C |
| 10 | Force Search | "Searching", then after 15 minutes "No release found yet" | EpisodeSearch, file in place | Search again; See every release, which answers "already has a file" | Rarely, as 11 | As 1 | As 1 | R |

### On disk: below target, and other shapes

| # | State | Viewer reads | Server does | Next step offered | Works? | Server could work out by itself | Action that would fix it | Seen |
|---|---|---|---|---|---|---|---|---|
| 11 | What decides rows 1, 2, 8 and 10. Below target, the normal case | As 1 | Blocklist path | As 1 | Only if a better quality exists, or the same quality with a higher score while the file's score is below the format cutoff. An equally good correct copy is refused, and the bad file stays. At target: nothing is taken | Whether an approved release exists now | Grab it now; else the equal-rank replacement as in 1 | C |
| 12 | From a pack | Pack choice, "Replace just this episode" preselected, with the replacement named | Delete path | Done, or refusal with a ticket link | Yes | Which episodes the pack backs (`packCost`), the replacement | Same, without the choice: never block the pack | C |
| 13 | No download record | The replacement named, or "same release" / "nothing to replace it" | Delete path, refused when it would leave nothing | Ticket link | Yes when a release exists | The replacement | Same | C |

### Not on disk, or in motion

| # | State | Viewer reads | Server does | Next step offered | Works? | Server could work out by itself | Action that would fix it | Seen |
|---|---|---|---|---|---|---|---|---|
| 14 | Missing | No Fix button. Force Search; See every release | EpisodeSearch, or the picked grab | Both | Yes | Whether any release exists, and why each was refused | Search; if nothing is approved, the recommended release from the list | R |
| 15 | Missing, downloading | "Already on its way" with progress | Nothing | Wait | Yes | The queue | Wait and report | C |
| 16 | Missing, download failed | "Remove and search" | Remove with blocklist, one search | Confirm | Yes | The queue state | Same, without the confirm | C |
| 17 | Missing, import blocked | Import, Import onto..., Remove and search, or staff | Import Check, then ManualImport | Confirm, choose, or a ticket | Yes, or staff | The Import Check verdict and Title Evidence | Same, choosing the evidenced target | C |
| 18 | **On disk, replacement downloading or import-blocked, Fix pressed** | Same promise as 1. Nothing mentions the download | Marks the **newest** grab failed: the good replacement, not the file's own | As 1 | No, and it harms the repair | The queue, which Fix never reads | Wait, or finish the import (17) | R |

### Something already open, or no answer

| # | State | Viewer reads | Server does | Next step offered | Works? | Server could work out by itself | Action that would fix it | Seen |
|---|---|---|---|---|---|---|---|---|
| 19 | Own Fix open and searching | Live chip, no buttons | Observes its command | Wait | Yes | - | Wait | C |
| 20 | Own subtitle request open | Both buttons, as if free. Then "Couldn't check what this would do: An open fix (id) already targets this episode", "Try again" | Refuses, for up to 48 hours | Try again, which cannot work | No | The open row is a subtitle request, which touches no file | Do not count it as open (as Audio Preference already is not) | R |
| 21 | Someone else's Fix open | "Fix in progress", no buttons, for up to 48 hours | Refuses | None | No | How that Fix ended | Show its result; free the episode when it is settled | R |
| 22 | Search result not confirmed | "A new copy may still arrive, so check back later" | Keeps the Fix open until the 48-hour sweep | None. Both buttons are gone, and only staff have a Close button | No | The file on disk, the queue and the grab history again, later | Re-read and decide; if nothing is queued or grabbed, treat as 1 | R |
| 23 | Search ended with 0 | As 1 | Fix failed; episode free | Search again | Rarely, as 11 | As 1 | As 1 | R |
| 24 | "Search again" pressed as soon as it is offered | "A download for this is stuck and needs staff to look at it." Nothing is stuck and nothing was downloaded | Refuses: the Fix row is still open although the page shows its end | Search again, refused until the row closes (up to 75 seconds between checks, longer if they are missed) | No | That its own Fix has just ended with 0 | As 1 | R |
| 25 | "Search again" accepted | "Searching for a release" for up to 15 minutes, even if Sonarr ended at once with 0. Above it: "The bad release is blocked and a search for a replacement is running." | Plain Force Search; the Fix's observer is not used | Search again | Rarely, as 11 | The command's own result, as #1108 reads it for the first search | As 1 | C |
| 26 | "Search again" while something is queued | May read "Could not check the status... Retrying" while polling has stopped | Returns `on_its_way`, records no search | None | Yes, by waiting | The queue | Show the download | C |
| 27 | New copy imported | "Done. The new copy is in." | Completed on verified import | Fix again | Yes | - | - | C |
| 28 | Replacement download failed | "The replacement download failed." | Fix failed; the janitor may retry once | Fix again | Maybe | The failed release | Grab the next candidate | C |
| 29 | Hourly limit reached | "You have reached your hourly limit of media actions" (or the raw server text in the preview) | Refuses before searching | Wait an hour | Later | How much is left before starting | One press costs one unit, whatever it runs inside | C |
| 30 | Sonarr down at the preview | Raw text: "Couldn't check what this would do: sonarr GET /history/series..." | Nothing | Try again | Later | Sonarr is unreachable | Record the request and run it when Sonarr answers | R |
| 31 | Sonarr down at the confirm | "The request was recorded as failed; an admin can see the details." | Nothing was recorded when planning failed | None | Later | As 30 | As 30 | C |

What the reproductions cover, exactly: row 14 only the buttons shown; row 18 only that Fix stays offered, says nothing about the running
download, and still marks a grab failed and searches (that the newest grab is the replacement is from code). The fixture's
"nothing found" window is 30 seconds, not 15 minutes. The subtitle request in row 20 also makes the visible Force Search
answer "ask staff to check this repair" (code: `owned-sonarr-import.ts:1170-1178, 1305`).

The hourly limit is 25 when a role has no row (`media-action-budgets.ts:28`). HANDOFF records the Default role at **5** since
2026-07-28 (PLAN-041 Gap B). I did not read the live value. At 5, two rounds of Fix plus "Search again" and one list use it up.

## Ranked problems

Reproduced: 1 up to the first retry (the stub was told to answer 0, so this proves what the app says and does, not that Sonarr
finds nothing), 2, 3, 5, 6, 8, 10, 11 (a member sees "Filing tickets needs the post permission"), 12, and the first half of 4. The rest
are from code. Problem 7 was not reached: the test stopped at problem 3.

Owner column: **#1108**, **#1562** (the replacement mechanism), **this story**, or **owner decision** when it changes download, deletion,
budget or access policy.

| Rank | What the viewer lives through | Cause | Smallest fix | Belongs to |
|---|---|---|---|---|
| 1 | Fix, nothing, retry, nothing. The app promises a replacement, but Sonarr takes only a better file, never an equally good one. The app could know that before it starts, and each try costs an hourly action | `fix-plan.ts:446-460` returns the blocklist plan without reading a release list; `fix-flow.ts:922-952` marks and searches with the file in place; `fix-guards.ts:32` already answers the question | In the plan, read the release list. Nothing would replace it: say so and stop. Something would: grab that release explicitly (step 4 point 7), and mark the old download failed only once the new file is in | #1562, with an **owner decision**: it downloads a copy that Sonarr does not count as an upgrade, and Q-13's import gap applies |
| 2 | "Wrong episode", "different show" and "Replace this episode's file" always end in "Couldn't fix this episode", with only Done. On a flagged episode that is the default path | `repair-guide.tsx:710-723`; `apps/web/lib/repair-guide.ts:52-53`; `fix-plan.ts:729-737`; preselected at `item-detail.tsx:536` | The mechanism in #1562. Until then, record the report for staff instead of dropping it | #1562 (Q-13, **owner decision**) |
| 3 | The app says "not fixed" and offers "Search again"; pressing it answers "A download for this is stuck and needs staff to look at it", which is false | The page reports the end from its own live read (`action-progress.ts:626-632`), but the Fix row closes only at the next check, 1, 8, 30, 75 or 150 seconds in (`fix-requests.ts:578`) or at a sync. Until then `owned-sonarr-import.ts:1170-1178, 1280-1305` treats any open Fix with an empty queue as `staff` (`queue-aware-search.ts:384-393, 577, 625-630`) | Store the end when the page reads it, before offering the retry; and never call an empty queue "stuck" | #1108 |
| 4 | Pressing Fix while the better copy is downloading blocks the better copy | `fix-plan.ts:442` uses the newest grab from `fix-guards.ts:197-218`; neither reads the queue nor ties the grab to the file's import record | Read the queue first and use Force Search's plan (`queue-aware-search.ts:409-472`) when something is there. Mark only the grab whose `downloadId` imported the current file | This story |
| 5 | Asking for subtitles locks the episode for up to 48 hours, while the page shows both buttons and says "check its status below" with nothing below | `fix-requests.ts:260-276` ignores the reason; `item-detail.tsx:425-429` hides subtitle fixes; the raw text in problem 10 is what the viewer sees; copy at `apps/web/lib/app-error.ts:14` | Leave subtitle requests out of the open check for file repairs, as `fix-requests.ts:134-135` does for Audio Preference | This story |
| 6 | An unconfirmed search removes every button for up to 48 hours. Other viewers read "Fix in progress" the whole time | `episode-fix-search.ts:107-111`; `item-detail.tsx:179-200`; Close exists only at `apps/web/app/(app)/admin/fixes/page.tsx:48`, though the API lets the requester close their own | Re-read file, queue and history after the window and settle on what they show; keep it open only if a download is really there | This story (follows #1108) |
| 7 | After "Search again" the honest result is lost: 15 minutes of "Searching" when Sonarr answered in seconds | `repair-guide.tsx:349-356` switches to `searchProgress`; `action-progress.ts:365-367` waits out a clock and never reads the command | Observe the retry's own command as the Fix does; or drop the retry once problem 1 is fixed | This story, or #1108 |
| 8 | Force Search on an episode that has a file: nothing found, then "See every release", then "already has a file", then back to Fix | `force-search-dialog.tsx` offers the list for any episode; `release-pick.ts:1021` and `:1340` refuse one with a file | Do not offer it there today; #1562 may allow it for a replacement | This story to hide; **owner decision** to allow |
| 9 | "The request was recorded as failed; an admin can see the details", when nothing was recorded | `fix-flow.ts:843` plans before `createFixRequest` at 865; one message for both at `app-error.ts:17-18` | A different message when nothing was written; or write the request first and let the backend retry it | This story |
| 10 | Errors with internal ids and API paths, and a "Try again" that cannot work | `repair-guide.tsx:1005-1016` prints `preview.error.message`; text from `fix-requests.ts:274, 285` | Use `describeMutationError`, and no "Try again" for an open fix or the limit | This story (goes away with the preview) |
| 11 | "Ask staff" and "ticket" are the last resort of most refusals, but a role needs the `post` grant to file one | `bulletin-client.tsx:849, 938-950`; grant rows only, no default (`packages/db/src/schema/enums.ts:1234-1242`) | Let a refused Fix file its own staff item | **Owner decision** (access), or this story if the Fix itself records it |
| 12 | The line above the result keeps saying a search is running after it ended | `repair-guide.tsx:1127-1134` depends only on the path taken | Drop it once the result is known | #1108 |
| 13 | "Search again" with a download already queued can show "Could not check the status... Retrying" and never retry | `queue-aware-search.ts:611-624` records no search; `repair-guide.tsx:353` still switches; `action-progress.tsx:65` stops on NOT_FOUND | Handle `on_its_way` in the retry | This story |
| 14 | A second Fix marks the same download failed again. Nothing changes | `fix-plan.ts:446`; the plan does not look for an earlier `downloadFailed` | Skip a grab that is already failed | This story |
| 15 | "Did not start a download", then a copy arrives | Step 4 point 8; `episode-fix-search.ts:261-262` treats 0 as final | Check Sonarr's pending queue before calling it final | #1108 (rare) |

## Capabilities reachable today only through the guide's questions

Client steps are in the Guide unless another file is named. API procedures are in `packages/api/src/routers/fix.ts`; domain files in
`packages/domain/src/`.

| Capability | Question that leads to it | API | Domain entry |
|---|---|---|---|
| Playback check: did the play reach our servers; known-issue servers; Watch links | "It won't play" (`playback` step, 725) | `playbackEvidence` (453) | `playback-evidence.ts:98` `readPlaybackEvidence` |
| Which audio tracks the file has | "Wrong language" (`language`, 797) | `audioLanguages` (354) | `language-check.ts:42` `readFileAudio` |
| How to pick the track in Plex | wanted language is in the file (`language-present`, 870; `TrackHelp`, 150) | `audioPreference` (383) | `audio-preference.ts:278` `previewAudioPreference` |
| Set the show's audio language in Plex for everyone | the same step, original language only (899) | `setAudioPreference` (415) | `audio-preference.ts:389` |
| Language Replace: a release with the wanted audio | wanted language not in the file | `preview` (180), `create` (472) with `wantedLanguage` | `language-replace.ts:190` `readLanguagePlan`; `fix-flow.ts:1054` `runLanguageFix` |
| Season language report: which episodes lack it | a season Fix, "Wrong language" (`language-episodes`, 962) | `audioLanguages` | `language-check.ts:42` |
| Subtitle search | "Subtitles are missing" | `create`, reason `missing_subtitles` | `fix-flow.ts:473` `runSubtitleFix` |
| Move one file to the episode it plays | "A different episode of this show" (`episode-repair-choice`, 653), or "Move it" on a flagged row | `remapSeason` (234), `remapPlan` (251), `remap` (269) | `remap-flow.ts:174`, `:254`; `apps/web/.../episode-remap.tsx` |
| Shift a season by one | a season Fix, "They're all off by one" (`episodes`, 506) | the same three | `remap-flow.ts` |
| Mislabel Block for a release group | offered after a shift re-map | `mislabelBlock` (316) | `mislabel-block.ts:857` `addMislabelTermFromRemap` |
| Season guard: only the episodes that are wrong; packs held back | a season Fix (`episodes`, 506) | `seasonChoices` (217), `episodeIds` | `fix-plan.ts:502` `planSeason`, `:645` |
| Replace one episode of a pack, or block the pack | the pack choice in the preview | `replaceFile`, `blockWholePack` | `fix-plan.ts:443-460`; `fix-guards.ts:298` `packCost` |
| Replacement Preview: what would replace it; same release; nothing available | the preview step | `preview` (180) | `fix-plan.ts:339` `planFix`; `fix-guards.ts:161` `checkReplacement` |
| Prefilled "Ask staff" ticket | no release in that language | none (a link) | `apps/web/lib/ticket-compose-link.ts` |
| Free text for staff | "Something else" | `create`, `reasonText` | `fix-requests.ts:191` |
| A Seerr report's reason and link, so the bridge can resolve the issue | opened from the report banner | `seerrIssueId` on `create`, `remap`, `setAudioPreference` | `seerrIssueLinkFor` via `fix-requests.ts:299` |

Not behind Fix's questions, but also a named action once Fix is one press. Both are reached from Force Search:

| Capability | API | Domain entry |
|---|---|---|
| Import a blocked download; import it onto another episode; remove a failed one and search | `searchPlan` (566), `forceSearch` (592) | `queue-aware-search.ts:263`, `:585`; `import-check.ts:353`, `:439` |
| Release Pick, "See every release" (missing items only; also on an episode a re-map emptied) | `releaseList` (644), `releaseGrab` (674) | `release-pick.ts:1013`, `:1304` |

Staff already have a replacement for one wrong file, `repair-guide.ts replace-run` (`wrong-content-replace.ts`): it finds the release first, then
deletes, then grabs, with the watch state carried. No viewer path reaches it.

## What the backend can diagnose from data it has, and what it cannot

- **Has, unused by Fix today:** the queue; the release list with every rejection; which download imported the current file
  (import history `downloadId`); the open Title Check flag; the person's plays; audio and subtitle languages; the profile
  verdict per release.
- **Sent by Sonarr, dropped by our schema:** `qualityCutoffNotMet` and `mediaInfo.runTime` on the episode file
  (`Sonarr.Api.V3/EpisodeFiles/EpisodeFileResource.cs:33`, `MediaInfoResource.cs:22`; ours is
  `packages/arr/src/schemas/release-block.ts:113-140`). The first says "at quality cutoff" without a release search. The second,
  with the size, can show that two episodes hold the same video.
- **Limit of the Title Check:** it reads names only (`title-check.ts:157`). The reported S06E03 file held S06E01's exact video
  stream, so a name that agrees proves nothing about the content.
- **Cannot be known without asking or looking:** which language a person wanted when the file has several; that the picture
  is corrupt or shows another episode, when name, length and size all look right.

## How the reproductions were run

One run of a temporary Playwright spec against a production build with stub Sonarr, as a member. It is not in this commit. Eight of its
twelve scenarios completed. Four stopped early: one found problem 3, and three (Sonarr down at the confirm, retry with a queued
download, hourly limit) used an episode without staged history, so the test set-up was wrong. A corrected second run was queued
but not started; those rows stay "C". Rows with a Title Check flag, a pack and a language were not run.

Not checked: any live system. In particular the live reason for the 0 of 99, the live hourly limit, and which roles hold the
`post` grant.
