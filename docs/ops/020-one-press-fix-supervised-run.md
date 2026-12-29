# OPS-020: One-press Fix, one episode under supervision

- **Status:** Draft (2026-12-29). Written with ADR-130 (Proposed) / DESIGN-055 D-16 (OpenProject #1562). Not run on the live Sonarr yet.
- **Scope:** the first live replacements, one episode at a time, with a person watching each step. No schedule and no button uses this.
- **Normative basis:** ADR-130, DESIGN-055 D-16.
- **Repos:** this app. The Sonarr and SABnzbd settings live in those apps.

---

## 1. Before you start

1. **Time.** Keep clear of 04:30 and 04:40 ET: scheduled jobs work on the same shows then. Allow for the whole run, download included. Do not start one after 02:00 ET.
2. **Nothing else at work.** No other repair on this show, and nobody downloads for it.
3. **Sonarr.** "Redownload Failed" is off. **Choose a show without the tag `mediarequests`.** Sonarr sends the downloads of a tagged show to `SABnzbd-Fast`, which this app cannot read, so a Fix is refused for now: 531 of 1,106 shows on 2026-12-29. Do not take the tag off, and do not change a client in Sonarr, to get a Fix through. Whether the app may read that client too is a later question for the owner. `fix-plan` reads both: it has to say `Downloads with: SABnzbd`.
4. **Read the plan:** `tsx /sync/src/scripts/repair-guide.ts fix-plan --tvdb <id> --episode S06E03 --search`. Stop when it would go to staff, or when the place to check the copy surprises you.
5. **Switch on and start** (section 2). This only records the run. Nothing changes before the first step.
6. **Copy the old file away before the first step.** `fix-show` prints its exact path and size. Copy it to a place outside the folders of Sonarr and Plex, so no scan finds the copy. Take the checksum of both and keep them with the copy:

   ```sh
   sha256sum "<old file>"
   cp --no-clobber "<old file>" "<safe place>/"
   sha256sum "<safe place>/<name>"
   ```

   Go on only when the two sums are the same, and write the sum down with the run's id. Without it nobody can prove later that the right file came back.

## 2. The commands

All of them run in a pod of the app's image that has the sync job's environment, `SABNZBD_API_KEY` included.

| What | Command |
| --- | --- |
| Switch on, off | `tsx /sync/src/scripts/repair-guide.ts settings --fix-engine on` (or `off`) |
| Start | `tsx /sync/src/scripts/repair-guide.ts fix-start --tvdb <id> --episode S06E03` |
| One step | `tsx /sync/src/scripts/sync.ts --mode=episode-fix --max-steps=1` |
| Look | `tsx /sync/src/scripts/repair-guide.ts fix-show --run <id>` |
| Stop | `tsx /sync/src/scripts/repair-guide.ts fix-stop --run <id>`, then one step at a time until `fix-show` says `stopped` |

`--max-steps=1` does one step for every open run and stops, so have only this run open. `fix-show` prints the exact path, size and Sonarr id of the old file, the download client and the job, and `NEXT STEP`. Read `NEXT STEP` before each step.

## 3. The run

1. **Step.** After `send the grab`, run the next steps **back to back**, without a pause, until `fix-show` says `downloading`. In these seconds the engine finds out whether Sonarr holds the download. If Sonarr failed to write it down, only the engine takes it out before Sonarr imports it.
2. **While it downloads**, one step every few minutes. In SABnzbd, find the job by the id from `fix-show` and leave it alone.
   - **Never press Retry**, on this job or on an older one of the same episode, in either SABnzbd. A retried job gets a new id. Sonarr does not hold it, and imports it over the episode.
   - Do not import, search, rename or refresh anything for this show in Sonarr.
3. **When it is finished**, step back to back again: scan, import onto the spare episode, check. The engine removes a finished download it could not stage within 30 minutes.
4. **`NEXT STEP: THE EXCHANGE`. Stop and look at the copy.** Play the file on the spare episode (`The copy on the spare episode` in `fix-show`), at the start, in the middle and near the end. Is it the right episode, in the right language? If not: stop the run (section 2). The old file has not been touched.
5. **One step: the exchange.** One more step reads it back, and then `NEXT STEP` says `THE DELETE`. Sonarr shows the new file on the episode and the old one on the spare episode. Both are on the disk.
6. **`NEXT STEP: THE DELETE`. Stop and play the episode itself**, in Plex. If anything is wrong, go to section 4 and do not take another step.
7. **One step: the delete.** Then step until `fix-show` says `completed`. Look at the episode in Sonarr and in Plex once more, and check that the spare episode is empty and the job is gone from SABnzbd.
8. **Switch off** and keep the safe copy for a week.

Record per step: the time, what `fix-show` said, and what you saw. A run that waits says what it waits for. It is no failure, and the next step reads everything again.

## 4. Putting the old file back

| When | How |
| --- | --- |
| Before the exchange | Stop the run (section 2). The old file was never moved. |
| After the exchange, before the delete | 1. `settings --fix-engine off`: from now on nothing is deleted. 2. In Sonarr, open the show, then **Manage Episodes**. Select the two files and give the old file to the episode and the new one to the spare episode. Import both together, not one after the other. 3. Check in Sonarr that the episode has the old path and size again. 4. `fix-stop`, then one step at a time until `fix-show` says `stopped`. The engine sees the old file on the episode, removes its own copy and ends. It can wait up to 10 minutes for its download, which Sonarr has often cleaned up already. |
| After the delete | 1. Let the run end, and switch off. 2. In Sonarr, delete the new file of the episode. 3. Compare the checksum of the safe copy with the one you wrote down. Copy it back to the path `fix-show` calls the old file, and compare the checksum there too. 4. Refresh and scan the show in Sonarr. The file's own name puts it on the episode. If Sonarr puts it elsewhere, because the name is wrong, use **Manage Episodes**. |

**Tried on the disposable Sonarr, once each (run 019, 2026-12-29).** The old file was copied away with its checksum. It was put back after the exchange and before the delete, and in another run after the delete. Both times Sonarr had it on the episode again, at its old path and size, and the checksum was the same as before the run. The first way was sent as the command that Manage Episodes sends for both files; nobody clicked through the screen. The second was a delete, a copy, a refresh and a scan. Not tried on the live Sonarr or its file server.

After the exchange, `fix-stop` alone does not put the old file back. With the switch on, the run then goes on to the delete.

## 5. When something is not as it should be

| You see | Do |
| --- | --- |
| `Sonarr sends this show's downloads to "...", and this app cannot look into that client` | Nothing was sent. With `SABnzbd-Fast`: the show has the tag, take another show. With `SABnzbd`: compare its host and port in Sonarr with the app's `SABNZBD_URL`. |
| `more than one client`, or `Sonarr is avoiding a download client after errors` | Nothing was sent, because it is not certain where the download would go. The second one ends by itself when that client works again. Look at Sonarr's health page. |
| The download is in the other SABnzbd | Leave it. The engine takes it back through Sonarr, and waits while that client is down. |
| `the show's folder: Sonarr does not see it` | Do not scan. Find out why the share is missing. A scan now makes Sonarr forget every file of the show. |
| The run waits for the download to leave the client | Leave the job. An hour after the run's 24 hours are over its report names the job once. Only then remove it by hand, by that id. |
| `needs_staff` | Nothing more happens by itself. Read the report: it says what is on the episode and on the spare episode. |

## 6. What the engine cannot see

- **The other SABnzbd.** The app has a key for one client. Jobs in the other one show only in Sonarr's queue, about once a minute, and not at all while that client is down or once they fall outside its 60 newest finished jobs. A Retry pressed there can be imported before the engine sees it.
- **A worker that dies right after the grab** together with a Sonarr that did not write the grab down. If the download finishes before the next step, Sonarr imports it over the episode. The run then ends as `superseded` and says so. This is why the first steps run back to back, and why the safe copy comes first.
