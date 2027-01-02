# ADR-130: Fix asks nothing: one press, the server diagnoses and repairs, and the current file is kept until its replacement is proven

- **Status:** Proposed
- **Date:** 2026-12-29
- **Deciders:** Tom Haynes. Drafted by Opus 5.6 from the owner's ruling below (OpenProject #1562).
- **Supersedes in part, once Accepted, for one Sonarr episode only:** [ADR-109](109-self-service-media-repair.md) C-01
  (Fix opens a guide that asks) and the preview and tick parts of C-03; [ADR-071](071-unified-media-action-system.md)'s
  "missing item: Force Search only"; [ADR-028](028-arr-action-feedback.md)'s "Force Search stays lock-free";
  [ADR-115](115-household-audio-default-for-staff.md) C-03 (staff only); [ADR-007](007-fix-semantics.md)'s required reason and its
  order (block or delete first, then search); [ADR-014](014-inline-two-step-confirmation.md)'s scope note that Fix is a Modal.
  Everything else in those ADRs stands. They are not edited.
- **Design:** [DESIGN-055](../designs/055-self-service-media-repair.md) D-16, Q-13, Q-15 and Q-16.

## Context and problem statement

A viewer pressed Fix twice on Ghosts (US) S06E03. The file really held S06E01. Fix asked what was wrong, and each answer
led nowhere: "it's a different episode" is held by Q-13, and the other reasons search while the file is in place, where
Sonarr processed 99 releases and took none, most likely because a copy only as good as the file is not an upgrade. Staff
fixed it with the Wrong-Content Replace, which deletes the file before
the new one is downloaded, so a failed download would have left nothing.

The owner's ruling, direct to the coordinator, 2026-12-28 ET:

> "Users don't need choices they say fix and we need to figure it out on the backed and fix the damn episode. If they
> want choices they can be things other than 'Fix'".

Two problems follow. The server must find out what is wrong and choose the release itself. And because nobody previews
the outcome, a replacement must never cost the current file on the way: Sonarr's own upgrade and its import of a
download both remove the old file before the new one is in place, and no recycle bin is configured.

## Decision drivers

- **The owner's ruling.** Fix asks nothing. It ends in a repaired episode, or in a plain "not fixed" with staff told.
- **Destroy last** (ADR-109 C-03). It matters more when no person confirms the deletion.
- **Hard rule 4.** Sonarr stays the source of truth. The app has no media mount, so every file operation is Sonarr's.
- **No false success.** The same wrong content under a new name is not a repair.
- **No silent loss of a capability.** Every choice Fix offered stays reachable under its own name.

## Considered options

1. **Keep the guide and add a safe replacement behind its "wrong episode" answer.** Contradicts the ruling.
2. **One press, delete first, then grab** (staff's method). A failed download leaves the episode empty.
3. **One press, grab onto the episode and let Sonarr import.** Sonarr accepts a release of equal quality and score as well
   as a better one, imports it unchecked, and removes the old file before it moves the new one.
4. **One press, with the download held, imported onto a spare episode, checked there, and exchanged by re-linking.**
5. **App-owned copies of the current file.** Needs a write mount of the library in the app.

## Decision outcome

Chosen option: **4**. The download is grabbed for a spare episode of the same series that has no file, the **Staging
Episode**. Sonarr then refuses to import it onto the real episode by itself. The app imports it onto the Staging Episode,
reads the file's own facts there, and only then exchanges the two files by re-linking them. Re-linking changes Sonarr's
records and moves no bytes. The old file is deleted last, once Sonarr shows the new one in place and the old one on the
Staging Episode.

### How far it is built, 2026-12-30

This ADR is the decision. The details are in DESIGN-055 D-16.

- The engine (C-03 for a replacement, C-04, C-09 to C-15 without the Feed rule of C-11) is built, has completed one supervised repair, and is switched off.
  Only staff can start a run, from the in-cluster tool. The schedule and its alerts are built and not installed.
- The button for an episode that has a file (C-01, C-05 to C-07, the Feed rule of C-11) is built and switched off by a setting of its own,
  `one_press_fix` (OP1615). It waits for the owner's yes, and this ADR with it. Only a show without any spare episode, or with downloads that the app
  cannot read, is refused as a show (C-10, C-14). A spare episode that is taken for now is "try again later", and a setting that is in the way everywhere is one notice to staff.
- **Not built:** the missing episode in C-01 to C-03 and the audio remedy in C-08. Until then a run that finds one of the two ends for staff.
- **What the owner allowed** (2026-12-30, OpenProject #1562 note 16305): he accepted the supervised run and allowed a few staff-started repairs on the
  schedule, and is asked again before viewers get the button. A schedule makes no safe copy, and he has not ruled on that.

### Consequences

| ID | Consequence |
|----|-------------|
| C-01 | **One press.** Fix on one Sonarr episode, on disk or missing, starts at once. No question, list, tick or confirm. The press deletes nothing. Until the exchange starts the viewer can stop it. This replaces the Modal for this one action (hard rule 8 clause below). |
| C-02 | **The server diagnoses** from evidence it can already read, in a fixed order, and picks the remedy (DESIGN-055 D-16). When it finds nothing wrong it replaces the file with a different release, never the same one again. |
| C-03 | **The server chooses the release** by one published rule. The download policy is unchanged: on an occupied episode only releases Sonarr would take if the episode were empty; the override of ADR-109 C-06 stays for missing episodes only, now picked by the server. Attempts are bounded. |
| C-04 | **The current file's bytes are kept until the new one is in the library, linked and checked.** A failure of the run at any earlier step leaves or restores the current file. C-13 names what can still get past the run. |
| C-05 | **An honest end.** "Replaced" never claims the picture is right, because no check here can see it. "Not fixed" says the current file is still there and that staff have been told. A failed run that a viewer started opens one staff ticket in plain words. Its evidence is in the report on the run, for admins. One that staff started files no ticket and has the same report. A run of either kind that is stuck past its end alerts a person until it ends. One that ends with a mark still on, half way, or with the old file not certain alerts a person until staff close it (D-16 decision 15). |
| C-06 | **Choices leave Fix** and become separately named actions beside it (D-16's table). None is dropped. |
| C-07 | **Force Search leaves out an episode that is being fixed.** On a season or show it searches the other episodes and says which one it left out. On that one episode it shows the Fix's progress instead. This narrows ADR-028's lock-free rule and nothing else in ADR-028. |
| C-08 | **The household audio default (ADR-115) may run from a Fix.** When the diagnosis finds that a file starts in neither English nor the original language and carries one of them, Fix applies the household rule. A person's own "Audio language" action keeps ADR-109 C-07. |
| C-09 | Bad: the repaired file is re-linked, so Sonarr forgets its scene name and import record, as after any re-map. The Fix keeps them. Sonarr-tracked side-car subtitles of both files are deleted by the re-link; subtitles inside the video are not touched, and the app asks for new ones. |
| C-10 | **A show in which every episode has a file may use the app's own staging show** (the owner on 2027-01-01, Q-16: "Yes, build it (Recommended)"; D-16 decision 16). One series in Sonarr that nobody watches and Plex does not see. The old file is copied there before anything is searched or downloaded, the new copy is checked there, and only with that safe copy in place is the new file imported onto the episode, which has no file for that moment. The old file is safe from that copy on, not before. The safe copy is deleted only when the episode has the file it should and no other download waits for it, in Sonarr or in a download client. Else it stays and staff are told. Behind a switch of its own, off until the remaining checks and one supervised repair have passed. Bad: until then, and for every show that has an empty episode which cannot be used, there is still no one-press repair, and Fix sends it to staff before anything is downloaded. Measured 2026-12-29: 401 shows with 12% of episode files have no usable spare episode; 389 of them have no empty episode at all. The run never borrows an episode of another real show, and never imports onto an episode whose file has no proven safe copy: a disposable Sonarr lost the old file that way. |
| C-11 | Bad: for a minute or so the new copy is visible in Plex under the Staging Episode, and a notification can name it. An episode is never used while an unfinished Seerr request includes its season, because Seerr could then tell the requester it is ready. The app's Feed drops the event. |
| C-12 | Neutral: movies, seasons, music and books keep today's Fix. Sonarr's own upgrades, and work done in Sonarr by hand, are not protected by this ADR. |
| C-13 | Bad: the hold is not a lock. A retry of the job under a new id, a grab of the same release for the episode, or a scan that names only the folder can still make Sonarr import onto the episode and delete the old file unchecked. The run watches for these, keeps the hold short, and says so to staff when it happened. The remaining cases and their costs are listed in D-16. |
| C-14 | **A Fix downloads only where Sonarr itself would, and only when the app can read that client.** Sonarr has two SABnzbd clients, and the app reads both (the owner on 2026-12-30: "Yes, add the key"; OpenProject #1623). The tags on the shows are the owner's routing, so the app never sends a download elsewhere. When Sonarr's own choice is certain and is a client the app reads, the grab carries its id. Otherwise nothing is sent and staff get the reason. The run saves which client its grab named and looks for its download only there, so the other one can be down. Without the second key a show tagged `mediarequests` gets no one-press Fix: 502 of 1,014 shows with files on 2026-12-30. Only the Fix uses the second client. **The engine may remove its own job in the client it named.** A job that Sonarr does not list, or cannot be asked about, is removed in SABnzbd by its one id, and only when Sonarr recorded that id for the run's grab, or it is the only job of that name that was not there before the grab (D-16 decision 11). Bad: such a removal leaves the folder of a finished job on the downloads disk, and someone else's jobs in the client that was not named are seen through Sonarr only, except right before the old file is deleted. |
| C-15 | **Sonarr itself keeps the current file for as long as nobody looks: the Keep Mark** (D-16 decision 14). Before every grab the app sets the quality of the current file in Sonarr to the best entry of the show's quality profile, so Sonarr refuses every automatic import onto that episode, with or without a worker, also one it holds no record of. From the exchange until the delete the new file has the mark too, so the episode has a protected file at every moment, but for the few milliseconds and the five conditions that D-16 decision 6 names ("What is left open"). A file that loses the mark in the middle of the exchange gets it again at the run's next step. This narrows C-13. The file's own quality is saved first and goes back only when no download of any run about that file is left. Where such a download is still there at the end, or the exchange ends half done, the mark stays and staff are told how to take it off. Bad: until then Sonarr shows a false quality for that one file and takes no upgrade for it, and a rename in that time writes the false quality into the file's name; the run reports that. Bad: with "Do Not Prefer" for propers, a file that reads as that best entry (a Remux in the live profile) still passes at an equal or higher score. The run takes no release that is named so; one whose name does not say it stays possible. A show whose best entry is a group gets no one-press repair. |

### Rule text for the implementing PR

For hard rule 4. CLAUDE.md has had it, with the engine's bounds, since the engine landed switched off and staff only:

> **ADR-130 adds the Checked Swap** (DESIGN-055 D-16): one press of Fix on one Sonarr episode may grab one release at a
> time for a Staging Episode (an episode of the same series with no file), import it there, and exchange it with the
> current file through `ManualImport` commands that only re-link them and never carry a download id. A series with no such
> episode goes to staff before anything is downloaded. The staged file must be exactly as large as the download. The current
> file is deleted (`DELETE /episodefile`) only after a `RescanSeries` has finished and one read shows the new file on the
> episode and the old one on the Staging Episode, each with its recorded size; a copy that fails is deleted from the
> Staging Episode or removed from the queue. The grab names the download client Sonarr itself would
> choose for the show, and is sent only when that is certain and is the SABnzbd the app reads. A job of the run that Sonarr
> does not list is removed in that client by its one id, only when the grab's record proves it is the run's, or it is the only
> job of that name that was not there before the grab (`@hnet/downloads/write`). Every call has a durable intent first; a call with an unknown result is read
> back, never repeated blind. Only writer: `episode-fix-run.ts`, through `@hnet/arr/write` (and `@hnet/plex/write` for the
> household audio default) from `packages/domain` only.

For the same paragraph of hard rule 4, with the Keep Mark (C-15). CLAUDE.md has it since 2026-12-30, by the owner's decision:

> **The Keep Mark** (ADR-130 C-15, DESIGN-055 D-16 decisions 6 and 14): before each such grab the current file's quality in Sonarr
> (`PUT /episodefile/bulk`, that one file id and only its quality) is set to the last entry of the show's quality profile with version 99 and
> real 99, so that Sonarr imports nothing over it by itself, and once more when a scan puts the file back without it in the middle of the
> exchange. The exchange is two `ManualImport` commands of one file each, the new file onto the episode first and then the old one onto the
> Staging Episode, and both carry the mark. Each file's own quality is saved first. The old file's goes back once no download of
> any run about that file is left, the new one's right after the old file is deleted; a mark that has to stay is reported to staff, who take it off
> with `repair-guide.ts fix-unmark`. It changes no file and no profile. Only writer: `episode-fix-run.ts`, through `@hnet/arr/write` from
> `packages/domain` only.

For the same paragraph, with the staging show (C-10). Proposed 2027-01-01, for the coordinator to take up:

> **The Staging Show** (ADR-130 C-10, DESIGN-055 D-16 decision 16; owner ruling on Q-16, 2027-01-01): a series in which every episode has a file
> has no Staging Episode, so its Fix may use one app-owned Sonarr series instead, named and switched on in the audited `fix_staging_show` setting (off by
> default), one run at a time. First, before the search and the grab, the current file is copied onto an episode of that series (`ManualImport`, `importMode: copy`) and read
> back at its exact size in Sonarr and on the disk. The grab and the Copy Check use another episode of it. Then one `ManualImport` (`move`, no download id)
> puts the checked file onto the episode, which deletes the current file there: the only place where a Fix imports onto an episode that has a
> file, and only while the safe copy is proven. If the episode is then left empty, the same import goes once more, and after that the safe copy goes back onto it
> as a copy. The safe copy is deleted last, and only when the episode holds the file it should (the new one at its size, or the old one at the end of a run without a
> new copy) and nothing else waits for the episode, read right before the delete from Sonarr's queue and history and from every download client. In every other case, a client that does not answer included, it
> stays, the run ends with staff, and no other run uses the series until staff have cleared it (`repair-guide.ts staging-clear`, which asks the same unless staff name the file they give up). The
> series is left out of every list of this app in one place (`SonarrClient`'s `leaveOut`). Only writer: `episode-fix-run.ts` (and `fix-staging-clear.ts` for
> that command), through `@hnet/arr/write` from `packages/domain` only.

For hard rule 8, after its last sentence. Not in force until viewers get the button (D-16 step 3):

> One-press Fix on a single Sonarr episode has no confirm (ADR-130): the press deletes nothing, and it can be stopped
> until the exchange starts.

## More information

- Sonarr 4.0.20.3012 source evidence and line references: DESIGN-055 D-16.
- Q-13 (may an app-owned mechanism preserve the current file through import) holds the coordinator's reading of the owner's
  ruling, 2026-12-29, for the owner to correct. His answer of 2026-12-30 (note 16305) does not speak of it.
- Proof on a disposable Sonarr 4.0.20.3012, 2026-12-29: DESIGN-055 D-16, "Failures found on the disposable Sonarr".
- Q-16 (an app-owned staging show): answered yes on 2027-01-01. C-10 says what follows. D-16 decision 16 is built and off.
- This ADR stays Proposed until the owner has said yes to the button. The coordinator moves it.
- The supervised run of 2026-12-30: OPS-020 section 8. A finished download waited for an hour in which no pass ran, and the old file stayed.
- Q-15 (a Sonarr recycle bin) is a separate second layer. This ADR does not depend on it.
