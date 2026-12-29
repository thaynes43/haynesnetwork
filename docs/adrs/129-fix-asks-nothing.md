# ADR-129: Fix asks nothing: one press, the server diagnoses and repairs, and the current file is kept until its replacement is proven

- **Status:** Proposed
- **Date:** 2026-12-29
- **Deciders:** Tom Haynes. Drafted by Opus 5.6 from the owner's ruling below (OpenProject #1562).
- **Supersedes in part, once Accepted, for one Sonarr episode only:** [ADR-109](109-self-service-media-repair.md) C-01
  (Fix opens a guide that asks) and the preview and tick parts of C-03; [ADR-071](071-unified-media-action-system.md)'s
  "missing item: Force Search only"; [ADR-028](028-arr-action-feedback.md)'s "Force Search stays lock-free";
  [ADR-115](115-household-audio-default-for-staff.md) C-03 (staff only); [ADR-007](007-fix-semantics.md)'s required reason and its
  order (block or delete first, then search); [ADR-014](014-inline-two-step-confirmation.md)'s scope note that Fix is a Modal.
  Everything else in those ADRs stands. They are not edited.
- **Design:** [DESIGN-055](../designs/055-self-service-media-repair.md) D-16, Q-13 and Q-15.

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

### Consequences

| ID | Consequence |
|----|-------------|
| C-01 | **One press.** Fix on one Sonarr episode, on disk or missing, starts at once. No question, list, tick or confirm. The press deletes nothing. Until the exchange starts the viewer can stop it. This replaces the Modal for this one action (hard rule 8 clause below). |
| C-02 | **The server diagnoses** from evidence it can already read, in a fixed order, and picks the remedy (DESIGN-055 D-16). When it finds nothing wrong it replaces the file with a different release, never the same one again. |
| C-03 | **The server chooses the release** by one published rule. The download policy is unchanged: on an occupied episode only releases Sonarr would take if the episode were empty; the override of ADR-109 C-06 stays for missing episodes only, now picked by the server. Attempts are bounded. |
| C-04 | **The current file's bytes are kept until the new one is in the library, linked and checked.** A failure at any earlier step leaves or restores the current file. |
| C-05 | **An honest end.** "Replaced" never claims the picture is right, because no check here can see it. "Not fixed" says the current file is still there and that staff have been told. A failed run opens one staff ticket with its evidence. |
| C-06 | **Choices leave Fix** and become separately named actions beside it (D-16's table). None is dropped. |
| C-07 | **Force Search leaves out an episode that is being fixed.** On a season or show it searches the other episodes and says which one it left out. On that one episode it shows the Fix's progress instead. This narrows ADR-028's lock-free rule and nothing else in ADR-028. |
| C-08 | **The household audio default (ADR-115) may run from a Fix.** When the diagnosis finds that a file starts in neither English nor the original language and carries one of them, Fix applies the household rule. A person's own "Audio language" action keeps ADR-109 C-07. |
| C-09 | Bad: the repaired file is re-linked, so Sonarr forgets its scene name and import record, as after any re-map. The Fix keeps them. Sonarr-tracked side-car subtitles of both files are deleted by the re-link; subtitles inside the video are not touched, and the app asks for new ones. |
| C-10 | Bad: 391 of 1,012 series (11% of episode files, measured 2026-12-29) have no free episode. They use two free episodes of another show in the same root folder: one to check the new file, one for a copy of the current file. There Sonarr removes the current file from the episode before it links the new one, so the episode is empty for that moment while both files exist elsewhere. With no such pair of episodes, the run ends with staff. |
| C-11 | Bad: for a minute or so the new copy is visible in Plex under the Staging Episode, and a notification can name it. An episode that would complete its season is never used, and the app's Feed drops the event. |
| C-12 | Neutral: movies, seasons, music and books keep today's Fix. Sonarr's own upgrades, and work done in Sonarr by hand, are not protected by this ADR. |

### Rule text for the implementing PR

Not in force until the first writer lands. For hard rule 4:

> **ADR-129 adds the Checked Swap** (DESIGN-055 D-16): one press of Fix on one Sonarr episode may grab one release at a
> time for a Staging Episode (an episode of the same series with no file), import it there, and exchange it with the
> current file through one `ManualImport` command that re-links both. A series with no such episode uses two free episodes
> of another series in the same root folder: the new file is checked on one, the current file is copied to the other and
> read back, and only then does one `ManualImport` put the new file on the episode. The current file is deleted (`DELETE /episodefile`)
> only after the new file is read back on the episode and has passed the Copy Check; a copy that fails is deleted from the
> Staging Episode or removed from the queue. Every call has a durable intent first; a call with an unknown result is read
> back, never repeated blind. Only writer: `episode-fix-run.ts`, through `@hnet/arr/write` (and `@hnet/plex/write` for the
> household audio default) from `packages/domain` only.

For hard rule 8, after its last sentence:

> One-press Fix on a single Sonarr episode has no confirm (ADR-129): the press deletes nothing, and it can be stopped
> until the exchange starts.

## More information

- Sonarr 4.0.20.3012 source evidence and line references: DESIGN-055 D-16.
- Q-13 (may an app-owned mechanism preserve the current file through import) holds the coordinator's reading of the owner's
  ruling, 2026-12-29, for the owner to correct.
- This ADR stays Proposed until the engine is proven. The coordinator moves it.
- Q-15 (a Sonarr recycle bin) is a separate second layer. This ADR does not depend on it.
