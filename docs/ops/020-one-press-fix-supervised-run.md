# OPS-020: One-press Fix, one episode under supervision

- **Status:** In use. Section 10, the staging show, since 2027-01-01 (OP1646): built and off, not run yet. The second SABnzbd since 2026-12-30 (OP1623; it needs an image with that change and `SABNZBD_FAST_API_KEY`). Sections 7 and 9 changed on 2026-12-30 (OP1614): the schedule, its alerts and the rule for a rollout. Before that (2026-12-29, commands written out after the third review, points of the final review and of the check before the install added; the copy commands and the needed image corrected after the first live run; `fix-open` and what other downloads do to a run added after that; the conditions for a schedule and for the button in section 7 after that). Written with ADR-130 (Proposed) / DESIGN-055 D-16 (OpenProject #1562). The first live run, on v0.133.1, was stopped before another grab; the old file was not touched. **The first live run was completed on 2026-12-30** with v0.134.0 (Powerless S01E05, section 8).
- **Scope:** the first live replacements, one episode at a time, with a person watching each step; and since OP1614 what to do when an alert of the schedule comes (section 9). No button uses this yet.
- **Normative basis:** ADR-130, DESIGN-055 D-16.
- **Repos:** this app. The Sonarr and SABnzbd settings live in those apps.

---

## 1. Before you start

Run every command from one terminal with `kubectl` on the cluster `haynes-ops`, and stay in that terminal: it keeps `OLD` and
`SAFE`. Each block is complete. Replace only the values in the lines that start with a name and `=`, and the show and episode
in the engine's commands.

**What needs the owner's yes.** Reading (steps 1 to 6) does not. The switch, the start, the safe copy, every step of the run
and every way to put the file back do. One yes covers one named episode.

The image that runs must have the command `fix-open`. The images before it have this engine from v0.133.0 on, but do not look for
other downloads as described here: with one of them, keep to this page as it was at its tag. v0.133.0 and v0.133.1 cannot remove
a job in SABnzbd themselves either, because they refuse the job ids of SABnzbd 5: start no run with them.

1. **Time.** Keep clear of 04:30 and 04:40 ET: scheduled jobs work on the same shows and downloads then. Allow for the whole
   run, download included. Do not start one after 02:00 ET.
2. **No rollout and no rollback while a run is open, and no merge in haynes-ops for this app.** This covers a new image, an
   older image, any change to this app there, and a changed secret, which restarts the pods by itself. An older image does not know that a run holds a
   download. Its clean-up job (hourly, at :25) can then import the finished download over the episode, and **the old file is
   lost**. Agree with whoever may merge or release today, and have them run this first. It ends with exit code 2 while a run is open, with 3 when none is but the engine is on, so that one can
   start at any moment, and with 0 only when the image may be changed:

   ```sh
   kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-open
   ```

   If a rollout or rollback cannot wait: stop the run (section 2), take
   steps until `fix-show` says that it has ended, run `fix-open` again, and only then change the image. Once the two files were exchanged a stop
   does not end the run: finish it, or put the old file back first (section 4).
   **No restart of Sonarr or SABnzbd while a run is open**, and no change in haynes-ops that restarts one of them. A Sonarr that
   stops in the moment it takes our download, and comes back while no step of the run is going on, imports it over the episode
   30 seconds after its start. Nothing in the app can prevent that. If one of them restarts by itself in the middle of a run,
   take the next step at once and read `fix-show`: `superseded` with "this Fix's own download" means that it happened. The old
   file is gone then, and **the safe copy is the way back** (section 4, after the delete).
   **No change of a quality profile while a file is marked**, with a run open or not, by hand in Sonarr or through recyclarr. `fix-marks`
   lists the marked files (section 5). recyclarr writes the profiles every day: a sync that changes nothing does no harm, so merge no change
   to them in haynes-ops until that list is empty. The mark holds only as long as it is the last entry of the profile.
3. **Nothing else at work.** No other repair on this show, and nobody downloads for it. **Until the run has ended, nobody uses
   Force Search, Search Missing or Fix on the site for this show, nobody requests it in Seerr, and nobody searches it in
   Sonarr.** Pick a show and an hour when that is unlikely, and tell whoever could do it. A copy found by such a search can
   replace the episode unchecked.

   *What the site prevents by itself.* Every search and repair the site sends leaves out the episode and the spare episode, or
   is refused: Force Search, Search Missing, a season Fix, "Force Search" on a failed import in Activity, "Add and search" in
   the ledger, and the hourly clean-up (at :25). A download of somebody else that names one of the two waits in that clean-up
   until the run has ended.

   *What it does not.* Seerr and Sonarr search by themselves: a request, a button there, or a new release that Sonarr finds
   on its own. A show on a watchlist can become a request in Seerr. And a search for a neighbour can bring one release that
   holds two episodes. The engine looks for such a download before each step that counts and then waits, ends or keeps the old
   file (section 5), but Sonarr can be faster. So start with nothing for this show in Sonarr's queue.

   No other run is open (exit code 0, or 3 when the engine is on already):

   ```sh
   kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-open
   ```

4. **Clocks.** App, Sonarr and SABnzbd must agree to within a few seconds:

   ```sh
   kubectl exec -n frontend deploy/haynesnetwork-main -c app -- date -u
   kubectl exec -n media deploy/sonarr -c app -- date -u
   kubectl exec -n downloads deploy/sabnzbd -c app -- date -u
   ```

   They were equal to the second at 2026-12-29 10:59Z. The engine tells its own download by its id, not by a time, so a
   difference costs no file. But a Sonarr that is behind makes it miss the end of its own scan, and the record of the run is
   hard to read. More than 10 seconds apart: do not start, find out why.
5. **Sonarr.** It is version 4.0.20.3012 (System > Status), or the rig has shown the two things of section 7 for the version it has.
   "Redownload Failed" is off. Sonarr sends the downloads of a show with the tag `mediarequests` to `SABnzbd-Fast` and all others to
   `SABnzbd`. The app reads both. Do not change a tag or a client in Sonarr to get a Fix through. For a tagged show, compare the clock of
   `deploy/sabnzbd-fast` in step 4. **Before the first Fix of a tagged show after `SABNZBD_FAST_API_KEY` was installed**, every
   `sync-episode-fix` job that started before that has to have ended (`kubectl get jobs -n frontend`; a job can take 3.5 hours). One without
   the key can take up the run and end it as `this app cannot look into that client`.
6. **Read the plan.** It searches the indexers and changes nothing. It has to say `Downloads with: SABnzbd`, or `SABnzbd-Fast` for a tagged show,
   and `it answers`. `it could not be asked: ... 403` means that the app's key for it is wrong. Stop when it would
   go to staff, or when the place to check the copy surprises you.

   ```sh
   kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-plan --tvdb 12345 --episode S06E03 --search
   ```

7. **Switch on and start** (section 2). This only records the run. Nothing changes before the first step.
8. **Copy the old file away before the first step.** `fix-show` prints its exact path and size after `The old file:`. A
   Job copies it, with the two file shares that the Sonarr pod has; this app's own pods have neither. The copy goes to another storage system, `/data/cephfs-hdd/backup/haynesnetwork-fix/`: outside
   Sonarr's root folder, and outside the `data` folder that the Plex pods mount, so no scan finds it.

   Put the path between single quotes. Spaces, brackets and `$` are safe in them. An apostrophe in a name is written as
   `'\''`: `Bob's Burgers` becomes `'…/Bob'\''s Burgers/…'`.

   ```sh
   OLD='/data/haynestower/Media/TV Shows/Some Show/Season 06/Some Show - S06E03 - The Title.mkv'
   SIZE='1234567890'
   RUN='00000000-0000-0000-0000-000000000000'
   SAFE="/data/cephfs-hdd/backup/haynesnetwork-fix/$RUN/old-file.mkv"
   printf '%s\n' "$OLD" "$SIZE" "$SAFE"
   ```

   The first two lines printed must be the path and the size from `fix-show`, letter for letter; the size is the number of bytes without commas. `RUN` is the id of the run. Keep the file's own
   ending in `SAFE` when it is not `.mkv`.

   **A safe copy is never made inside Sonarr's container.** On 2026-12-31 Sonarr ran out of memory and was killed, most likely by such a copy. So a Job
   of its own does it, with its own memory limit, one file at a time. **Nothing here is typed inside a container:** the commands that run
   there are the ones under `args`, and all the rest is typed in your terminal. This block only teaches the terminal the command `copy_job`; it starts nothing:

   ```sh
   # copy_job NAME FROM TO: reads FROM, checks its size, copies it to TO and compares the two. With an empty TO it only reads.
   copy_job() {
     kubectl create -f - <<EOF
   apiVersion: batch/v1
   kind: Job
   metadata:
     name: "$1"
     namespace: media
   spec:
     backoffLimit: 0
     activeDeadlineSeconds: 14400
     ttlSecondsAfterFinished: 86400
     template:
       spec:
         restartPolicy: Never
         automountServiceAccountToken: false
         enableServiceLinks: false
         securityContext:
           runAsUser: 1000
           runAsGroup: 1000
           fsGroup: 1000
           fsGroupChangePolicy: OnRootMismatch
           runAsNonRoot: true
           seccompProfile: { type: RuntimeDefault }
         containers:
           - name: copy
             image: $IMAGE
             command: ["/bin/sh", "-c"]
             args:
               - |
                 set -eu
                 stat -c '%s bytes  %n' "\$FROM"
                 [ "\$(stat -c %s "\$FROM")" = "\$SIZE" ] || { echo 'NOT PROVEN: the size is another one'; exit 1; }
                 sha256sum "\$FROM"
                 [ -n "\$TO" ] || exit 0
                 mkdir -p "\$(dirname "\$TO")"
                 df -h "\$(dirname "\$TO")"
                 dd if="\$FROM" of="\$TO" bs=4M conv=excl,fsync
                 sha256sum "\$TO"
                 cmp "\$FROM" "\$TO" || { echo 'NOT PROVEN: the copy differs'; exit 1; }
                 echo 'the copy is the same'
             env:
               - { name: FROM, value: "$2" }
               - { name: TO, value: "$3" }
               - { name: SIZE, value: "$SIZE" }
             securityContext:
               allowPrivilegeEscalation: false
               readOnlyRootFilesystem: true
               capabilities: { drop: ["ALL"] }
             resources:
               requests: { cpu: 100m, memory: 512Mi }
               limits: { cpu: "1", memory: 4Gi }
             volumeMounts:
               - { name: data-proxmox, mountPath: /data/cephfs-hdd }
               - { name: data-tower, mountPath: /data/haynestower }
         volumes:
           - name: data-proxmox
             nfs: { server: gasha01.haynesnetwork, path: /hdd-nfs-repl }
           - name: data-tower
             nfs: { server: haynestower.haynesnetwork, path: /mnt/user/data }
   EOF
   }
   ```

   When you copy it from the source of this page, take the three spaces before every line away: the word `EOF` at the end has to begin its line. A path with a double quote, a backslash or `$(` in it does not work here: ask.

   Image, user and shares are those of the Sonarr deployment. This prints its image, and the two shares to compare with the block:

   ```sh
   IMAGE="$(kubectl get deploy sonarr -n media -o jsonpath='{.spec.template.spec.containers[?(@.name=="app")].image}')"
   echo "$IMAGE"
   kubectl get deploy sonarr -n media -o jsonpath='{range .spec.template.spec.volumes[*]}{.name}{" "}{.nfs.server}{" "}{.nfs.path}{"\n"}{end}'
   ```

   Then make the copy, and read what it says until it ends. When it says `AlreadyExists`, nothing was started and no log is shown: a Job of that name is there from before. Give `JOB=` another name, and never
   read the log of the earlier one as the proof of this copy.

   ```sh
   JOB="fix-safe-copy-${RUN%%-*}"
   copy_job "$JOB" "$OLD" "$SAFE" &&
     kubectl logs -n media -f "job/$JOB" --pod-running-timeout=5m
   ```

   **If the last line is not `the copy is the same`, take no step of the run:** without a proven copy there is no run. A failed copy may be
   tried once more under new names (below). If that fails too, end the run: nothing has changed yet, so `fix-stop` and one step
   do it (section 2).

   Use `dd` as it stands, not `cp`: between these two file servers `cp --no-clobber` failed on 2026-12-29 with `No error
   information` and left an empty file. `conv=excl` refuses to write over a file that is there, and `fsync` waits until the
   copy is on the disk.

   **A copy that failed leaves an empty or partial file behind**, and `dd` then refuses that name with `File exists`. Take a new
   name, `old-file-2.mkv`, in the line `SAFE=`, and `fix-safe-copy-2-` in the line `JOB=`, and run both blocks again. Leave the failed file; it is outside the library.

   Go on only when the size is the one in `fix-show`, both sums are the same **and** the last line says
   `the copy is the same`. Write down the sum, `OLD` and `SAFE` with the run's id. Without the sum nobody can prove later that
   the right file came back. If the terminal is lost, set the names again from those notes, and give it the blocks of `copy_job` and `IMAGE` again.

## 2. The commands

The engine runs in the pods of the site itself: the image has `tsx` and `/sync`, and the deployment's secret holds
`DATABASE_URL`, `SONARR_API_KEY`, `RADARR_API_KEY`, `LIDARR_API_KEY`, `BAZARR_API_KEY`, `SABNZBD_API_KEY`,
`SABNZBD_FAST_API_KEY` and `SEERR_API_KEY`.
Those are all that these commands read; the addresses are the ones built into the app. (Read from the image definition and
haynes-ops on 2026-12-29.) `kubectl exec` picks one of the three pods; which one makes no difference.

Switch on, and off:

```sh
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts settings --fix-engine on
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts settings --fix-engine off
```

Start. It prints the run's id:

```sh
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-start --tvdb 12345 --episode S06E03
```

One step:

```sh
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/sync.ts --mode=episode-fix --max-steps=1
```

Look:

```sh
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-show --run "$RUN"
```

Stop, then one step at a time until `fix-show` says `stopped`:

```sh
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-stop --run "$RUN"
```

`--max-steps=1` does one step for every open run and stops, so have only this run open. `fix-show` prints the exact path, size
and Sonarr id of the old file, the download client and the job, and `NEXT STEP`. Read `NEXT STEP` before each step.

A step can take up to 30 minutes: it waits for Sonarr's copy, and for SABnzbd when that is unpacking a job that has to go. Let
it finish. If the connection breaks, look with `fix-show` first. The step may still be at work in the pod, and for up to 5
minutes a new one then does nothing.

## 3. The run

1. **Step.** After `send the grab`, run the next steps **back to back**, without a pause, until `fix-show` says `downloading`. In these seconds the engine finds out whether Sonarr holds the download. If Sonarr failed to write it down, only the engine takes it out before Sonarr imports it.
2. **While it downloads**, one step every few minutes. In SABnzbd, find the job by the id from `fix-show` and leave it alone.
   - **Never press Retry**, on this job or on an older one of the same episode, in either SABnzbd. A retried job gets a new id. Sonarr does not hold it, and imports it over the episode.
   - **Never add the same release again**, by hand, from an indexer's site or from another app. That is as bad as a Retry, for the same reason.
   - Do not import, search, rename or refresh anything for this show in Sonarr. **Nobody renames files of the show until the run has ended**, also not through Sonarr's own rename (Preview Rename, Organize,
     `RenameSeries`, Rename Files in the mass editor): while a file has the mark, a rename writes the false quality into its name, and the run then stops.
3. **When it is finished**, step back to back again: scan, import onto the spare episode, check. The engine removes a finished download it could not stage within 30 minutes.
4. **`NEXT STEP: THE EXCHANGE`. Stop and look at the copy.** Play the file on the spare episode (`The copy on the spare episode` in `fix-show`), at the start, in the middle and near the end. Is it the right episode, in the right language? If not: stop the run (section 2). The old file has not been touched.
5. **The exchange: two steps, back to back.** Before the first one, look once more:
   - the safe copy of section 1 is there, and its sum is the one you wrote down. This only reads it, and shows its size and sum. It says `NOT PROVEN` when the size is another one. For a second look, take another name:

     ```sh
     JOB="fix-look-safe-${RUN%%-*}"
     copy_job "$JOB" "$SAFE" '' &&
       kubectl logs -n media -f "job/$JOB" --pod-running-timeout=5m
     ```

   - **from now until `fix-show` says `THE DELETE`, nobody does any of these in Sonarr**, by hand or with a tool that has its key. Each of them inside a few milliseconds of the first step can cost the old file
     its place (DESIGN-055 D-16 decision 6, "What is left open"):
     - System > Tasks: Housekeeping, Refresh Series (Update All), or any other;
     - **Update All** in the list of shows;
     - **Refresh & Scan of this show**;
     - a change of **this show's series type**;
     - a rename of its files.

     Adding a show, also through Seerr, and work on other shows do no harm.
   - no other download of this show, of whatever episode, is in Sonarr's queue. The step waits for one that is.

   The first step puts the new file on the episode. It can say that it waits for one of Sonarr's own tasks: take it again later. **Take the next step at once.** It puts the old file on the spare
   episode. The first step does not end before the episode has a file again, so it can take longer when Sonarr is slow or away, up to about 2.5 hours at the worst. Do not break it off. **Stay until `fix-show` says `THE DELETE`.** If a step breaks off here, or the pod dies, start the next one at once: a
   step that was cut off holds the run for up to 5 minutes, so repeat it until it does something. Then Sonarr shows the new file on the episode and the old one on the spare episode, both with the mark's quality, and both are on the disk.
6. **`NEXT STEP: THE DELETE`. Stop and look once more.** In Sonarr the episode has the new file and the spare episode the old one, both with the mark. The new file still has the spare episode's name, and Plex goes by names:
   until the rename after the delete, **the new file plays in Plex as the spare episode, and the episode itself still plays the old file**. If anything is wrong, go to section 4 and do not take another step.
7. **One step: the delete.** Then step until `fix-show` says `completed`. Look at the episode in Sonarr and in Plex once more, and check that the spare episode is empty and the job is gone from SABnzbd.
8. **At the end of every run, however it ended:** switch off, then list the marks (`fix-marks`, section 5, first command). It has to list no file of this show. If it does, go to "Marks that were left". Keep the
   safe copy for a week (section 4).

Record per step: the time, what `fix-show` said, and what you saw. A run that waits says what it waits for. It is no failure, and the next step reads everything again.

## 4. Putting the old file back

**Before the exchange.** Stop the run (section 2). The old file was never moved.

**After the exchange, before the delete.** Both files are in the library.

1. Switch off. From now on nothing is deleted:

   ```sh
   kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts settings --fix-engine off
   ```

2. In Sonarr, open the show, then **Manage Episodes**. **First only the old file:** give it to the episode and import. Look that the episode has it.
   Then the new file: give it to the spare episode and import. The old file's subtitle files that Sonarr knew are gone after this.
   When the old file is not in the list, it has no record: open Manage Episodes for the whole show, not for one season.
3. Check in Sonarr that the episode has the old path and size again, and on the disk that it is the same file. The sum must be
   the one you wrote down:

   ```sh
   JOB="fix-look-${RUN%%-*}"
   copy_job "$JOB" "$OLD" '' &&
     kubectl logs -n media -f "job/$JOB" --pod-running-timeout=5m
   ```

4. `fix-stop`, then one step at a time until `fix-show` says `stopped` (section 2). The engine sees the old file on the episode,
   removes its own copy and ends. It can wait up to 10 minutes for its download, which Sonarr has often cleaned up already.

**After the delete.** The old file exists only as the safe copy.

1. Take steps until `fix-show` says that the run has ended. Then switch off, with the command above.
2. In Sonarr, delete the new file of the episode. Then check that nothing is at the old path. This has to say
   `No such file or directory`:

   ```sh
   kubectl exec -n media deploy/sonarr -c app -- stat -c '%s bytes  %n' "$OLD"
   ```

3. Copy it back, with the same `copy_job` the other way round. Both sums have to be the one you wrote down, and the last line has to be `the copy is the same`:

   ```sh
   JOB="fix-way-back-${RUN%%-*}"
   copy_job "$JOB" "$SAFE" "$OLD" &&
     kubectl logs -n media -f "job/$JOB" --pod-running-timeout=5m
   ```

   If it fails, stop and leave the safe copy where it is. Two failures have an answer here; for any other, ask. The season folder that Sonarr may have removed is made again by the Job.

   **`dd` says `File exists` on the first try:** something else came to that path after the check in step 2. It is not a failed
   copy. Stop and delete nothing: find out what it is first.

   **`dd` broke off, or the sums or `cmp` differ:** a bad copy is now at the old path, inside the library. Do not scan the show: Sonarr
   would take that file for the episode. Take a new name in the same folder, with ` - 2` before the ending, and `fix-way-back-2-` in the line `JOB=`, and run the block of
   this step again with it:

   ```sh
   FAILED="$OLD"
   OLD='/data/haynestower/Media/TV Shows/Some Show/Season 06/Some Show - S06E03 - The Title - 2.mkv'
   ```

   When that copy is proven, a person deletes the one failed file by its full path, typed out, and only then goes on. Go by
   the name in `FAILED`, not by the size: a bad copy can have the right size.

   ```sh
   kubectl exec -n media deploy/sonarr -c app -- stat -c '%s bytes  %n' "$FAILED" "$OLD"
   ```

4. In Sonarr, **Refresh & Scan** the show. The file's own name puts it on the episode. If Sonarr puts it elsewhere, because the
   name is wrong, use **Manage Episodes**.

**Tried on the disposable Sonarr, once each (run 019, 2026-12-29).** The old file was copied away with its checksum. It was put
back after the exchange and before the delete, and in another run after the delete. Both times Sonarr had it on the episode
again, at its old path and size, and the checksum was the same as before the run. The first way was sent as the command that
Manage Episodes sends for both files at once; nobody clicked through the screen. One file after the other, the old one first, was tried on 2026-12-30 (rig, keep-017 and keep-018, "Way back"), with Sonarr killed inside each. The second was a delete, a copy, a refresh and a scan.
**On the live file servers, 2026-12-29:** the safe copy was made with the `dd` command of section 1, and size, `sha256sum` and
`cmp` agreed. The way back uses the same command in the other direction and was not run there, and nothing else of this section
was tried on the live Sonarr. **The Job, 2026-12-31:** one with this image, user, limits and shares copied 41 files with the same `dd` and `cmp`, and all were proven. `copy_job` is
that Job for one file: the cluster accepted it in a dry run, and its commands were run on files of a test folder. It has not copied a file of the library yet.

After the exchange, `fix-stop` alone does not put the old file back. With the switch on, the run then goes on to the delete.

**The safe copy** stays for a week. Then a person deletes that one file, by its full path, typed out. No pattern, no folder.

## 5. When something is not as it should be

| You see | Do |
| --- | --- |
| `Sonarr sends this show's downloads to "...", and this app cannot look into that client` | Nothing was sent. With `SABnzbd-Fast`: the app has no `SABNZBD_FAST_API_KEY`, or its host and port in Sonarr are not those of the app's `SABNZBD_FAST_URL`. With `SABnzbd`: the same with `SABNZBD_URL`. |
| `more than one client`, or `Sonarr is avoiding a download client after errors` | Nothing was sent, because it is not certain where the download would go. The second one ends by itself when that client works again. Look at Sonarr's health page. |
| `this app has no key for "SABnzbd-Fast", or its address has changed` | The run's download is there, and no client of the app has the address that the run saved. Either the key was taken away, or the address was changed (`SABNZBD_FAST_URL`; for `SABnzbd`, `SABNZBD_URL`). Both files and the mark stay. Put the key or the old address back. |
| One of the two SABnzbds is down | Runs in the other one go on. Only the last check before the old file is deleted can need both, when someone else's download for the episode has to be ruled out. A run whose download is in it waits, and goes on by itself. |
| The download is in another SABnzbd than `fix-show` says | Leave it. The engine takes it back through Sonarr, and waits while that client is down. |
| `the show's folder: Sonarr does not see it` | Do not scan. Find out why the share is missing. A scan now makes Sonarr forget every file of the show. |
| The run waits for the download to leave the client | Leave the job. SABnzbd ignores a delete while it verifies, repairs or unpacks, so the engine keeps asking until the job is gone. An hour after the run's 24 hours are over its report names the job once, and the last error when a delete was refused (such as `HTTP 403`: the app's key is wrong). Only then remove it by hand, by that id. |
| A run stays in `grabbing` and `fix-open` still names it | A removal that is refused every time is repeated for up to 30 minutes, three times, with 10 minutes between: up to about 1 hour 50 minutes. **Do not roll out in that time.** Meanwhile `fix-show` says `grabbing` and `NEXT STEP: send the grab for the spare episode`, with one line `clear_queue` for each try; the step itself says `an earlier download to leave the queue`. No ticket comes. The file stays marked. The run then ends by itself, says that the download `is stuck in Sonarr's queue and could not be removed`, and keeps the mark. |
| SABnzbd is gone for good | The run cannot end while nobody answers, and the file stays marked. Bring up a SABnzbd, also an empty one, at the address of the one that `fix-show` names (`SABNZBD_URL` or `SABNZBD_FAST_URL`), with the app's key for it. The run finds no job there and ends by itself. |
| `superseded`, with "this Fix's own download" | Sonarr imported the engine's download before it could be removed. The old file is gone from the episode and nobody checked the new one. Play it. Put the safe copy back when it is wrong (section 4, after the delete). |
| `Left on the download disk: ...` | The engine removed a finished job in SABnzbd itself, and SABnzbd keeps its folder. The line names the video itself when the folder holds only that. Nothing imports it. A person may delete that one folder later. |
| `No other release can be used (...)`, with `... have this episode's title and a quality, score or number that Sonarr does not take by itself` | The right release is there, and the show's quality profile does not take it. Change the show's profile in Sonarr and press Fix again, or take one by hand. |
| `nearly every file of this show belongs to another show` | Nothing was downloaded, and no Fix of an episode helps. `fix-plan` names the other show. Either Sonarr has the wrong show for these files, or the files are in the wrong folder. Play one, then an admin puts the show right in Sonarr. Then close the ticket. |
| `the file is very likely the same episode of another show of the same name` | As designed: the run looks for a copy whose name confirms the episode. The other show keeps its own file. |
| A copy failed because `It is far too long` | Another show of the same name may be in it, or several episodes. When the file was already named as far too long, the run ends at the first such copy and keeps the old file, because the episode may really be that long. A copy whose name says another episode, or that is exactly a file the show has, does not count. Watch it: right and long, leave it (or take another by hand); another show, take the right one by hand. |
| A copy failed because `Its picture is Dolby Vision with nothing to fall back on` | As designed. Screens without Dolby Vision show such a file in green and purple. The run takes the next release. |
| A copy failed because `the download client refused the release as a duplicate` | SABnzbd has completed that release before, so it did not download it again. The run took the next one. Sonarr put the release on its blocklist. If it is wanted, a person can take it off there (Activity, Blocklist). It is none of the 3 copies of a run. |
| `an hour to pass after 3 refused releases in a row, until ...` | Sonarr or the indexer refused three grabs. Nothing was downloaded. The run tries one more each hour, up to 8 releases in all. Look at the indexer in Sonarr (System, Status, and its limit for the day), or stop the run. A new run may ask for the same releases again. |
| `an hour to pass after a refused release, until ..., for one more search` | The indexer refused a grab, and Sonarr leaves it out of its searches for a while, so nothing else was found. The run searches once more at that time. Look at the indexer in Sonarr (System, Status), or stop the run. |
| `Sonarr could not hand the release to the download client` | SABnzbd was away or answered with an error. Nothing was downloaded. Look at SABnzbd before the next run. |
| `Sonarr no longer knew the release from its search` | Sonarr was restarted, or more than 30 minutes went by between the search and the grab. The run searches again by itself. |
| A step ends with an error of the app | Nothing is lost by it. Take no other step. `fix-show` says where the run is. Report the error; if it stays, the run's report names it once, an hour after its 24 hours. |
| The run waits for `a search of Sonarr's` | Someone searches for this show, or Sonarr does. It goes on by itself when that search has ended. Look at System, Tasks in Sonarr. |
| The run waits for `a download of this show to leave Sonarr's queue`, or ends with `has been stuck in Sonarr for more than a day` | It can be for any episode of the show. While Sonarr can still import it, it can start a scan in the wrong moment. Import it or remove it in Sonarr. Nothing was exchanged. |
| The run waits for `one of Sonarr's own tasks that is about to start` | Sonarr starts it by itself, also one that is overdue, 30 seconds after its own start. Take the step again some minutes later. If it stays, look at System, Tasks in Sonarr. |
| The run waits for `Sonarr to have its schedule, which it does not have yet right after its start` | It is there within a second of Sonarr's start. Take the step again. If it stays, look in System, Tasks in Sonarr for `Housekeeping` and `Refresh Series`: without both nothing is sent. |
| The report begins with `The old file is not there any more`, or `It is not known whether` | Read no further before you have looked at the disk (`stat`, section 4). When the old file is gone, the safe copy is the way back: section 4, "After the delete". Then report it. |
| The report begins with `The old file is not at its place any more` or `has another name now` | Somebody moved or renamed it. Compare the sum of the file it names with the one you wrote down. |
| `A marked file of unknown origin` | The engine cannot tell which file it is, so it writes nothing to it. Compare its sum with the one of the old file. Play it. This is the only case in which a person sets the quality by hand in Sonarr: after no download of the run is left. Then run `fix-unmark` once more to close the record. |
| `Another download for this episode appeared`, or `for the spare episode` | Somebody else's download. Before the exchange the run ends and the old file is in place. Leave that download or remove it by hand; it is not ours. |
| `Another download for this episode is waiting, and Sonarr will probably replace the current file with it` | The run has ended and its mark is off, so Sonarr imports that download as on any day and deletes the old file. Nobody has checked it. Not wanted: remove it in Sonarr at once. Wanted: play the episode afterwards. A safe copy made by hand (section 1) is the only way back. |
| `Another download for this episode is in Sonarr's queue and does not move` | Sonarr has refused it, or it is paused or stalled, or Sonarr does not know for which episode it is. The current file stays as long as nobody changes that. Wanted: import it by hand in Sonarr. Not wanted: remove it there. |
| `A download client has a download that may be for this episode, and Sonarr does not list it for this show` | It counts by its name only. Look at it in SABnzbd. Not wanted: remove it there. Otherwise Sonarr can still take it and replace the current file. |
| `Whether another download is waiting for this episode could not be read` | The text names who did not answer at the end: a download client or Sonarr. Look at Sonarr's queue and at both SABnzbds. |
| `Not looked into for other downloads of this episode` | The download clients that Sonarr uses and nobody has looked into: this app has no key for them, or they did not answer. Look there yourself when it matters. |
| The run waits for `an answer of SABnzbd`, or of another client, before the delete | The client is down. The old file stays until it answers. After 24 hours the run ends with staff and both files. |
| The run waits for `a download that may be for this episode and that Sonarr does not list yet` | A download client has a job with this show and episode in its name. Sonarr lists it within a minute or two, or never. Before the diagnosis the run goes on by itself 10 minutes after that job is done. From the search on it waits until the job is gone, because a new copy could not take its place beside it, and it downloads nothing in that time. Look at that job in the client. Not wanted: remove it there, and the run goes on. |
| The run waits at `THE DELETE` for `another download that may be for the episode to go` | Both files are safe. That download may still replace the new copy, so the old file is kept, for at most 24 hours. Not wanted: take it out of Sonarr's **queue** (Activity, Queue) **and tick the blocklist there**: for a torrent that is the only thing that Sonarr writes down. **Do not use "Mark as failed" on the history page**: that only writes the word, and Sonarr still imports the download. Or wait for `needs_staff`. The run goes on once the job is gone from its client, and otherwise 10 minutes after Sonarr wrote that down. |
| The same, and `Sonarr's history says failed, and that alone does not stop its import` | Somebody has just taken it out of the queue: the run goes on within 10 minutes. Or somebody used "Mark as failed" on the history page: take it out of the queue as above. Is it not in the queue, and did Sonarr have it there after it was marked? Then only its end in the client, or 24 hours, ends the wait. |
| The same, and `Nothing lists it any more, and nothing says that it is over` | The run has seen that download and nobody can tell what became of it: it was a torrent, its client has another name in Sonarr now, or Sonarr does not reach that client (System, Status). Look in the client that the text names. Still there: Sonarr lists it again, and the line above applies. Gone: nothing more can come, and no list can tell the run so. It ends after 24 hours with staff and both files. |
| The run waits for the same right before `THE EXCHANGE` | Nothing has changed yet: the old file is on the episode. The same steps. After 24 hours the run ends without a new copy. |
| After a stop the run waits for `our download to leave the queue`, and the download is in neither Sonarr nor SABnzbd | It ends by itself: after a minute of looks when Sonarr had recorded the grab, otherwise after 10 minutes. |
| `Sonarr did not answer after the grab, so its download was taken out again` | As designed. The engine waits for Sonarr only while the download certainly has some way to go, for 10 minutes at most. It takes the same release again or the next one. |
| `the staging show cannot be used`, or the run waits for the staging show | Section 10. `staging-show` says what is not right, or which run uses it. |
| Someone has to roll out or roll back | OPS-004 section 2: a newer image needs nothing. Before a rollback, `fix-open --to <tag>`; to v0.139.0 or older the engine goes off and no run may be open; to v0.136.0 or older the button goes off too. In a run that a person steps through, wait for its end anyway. |
| Sonarr shows the episode's file as `Bluray-2160p Remux`, with `Proper` and `REAL` | The Keep Mark: the engine sets it before the grab, so that Sonarr imports nothing over the file. **Do not change it and do not rename the show meanwhile.** `fix-show` prints the file's own quality, which goes back at the end. |
| `The old file has the mark in Sonarr, but it is on no episode, and nothing protects it` | Give it its place now: "An exchange that ended half done" below. |
| `The old file keeps its mark in Sonarr`, or `The new copy has the mark in Sonarr` | A download of the run's release is still there, or the exchange ended half done. Follow "Marks that were left" below, in that order. |
| `The exchange was still half done after 24 hours`, `The old file is on the disk without a place in Sonarr`, or `The new copy is gone from the episode` | "An exchange that ended half done" below. |
| `Sonarr reads another episode` or `no episode it knows` `in the name of` a file | Nothing was exchanged. A scan could put that file on the episode its name says. Rename it in Sonarr (when the report asks for `fix-unmark`, do that first), check the new name, and press Fix again. |
| `The old file was renamed while it was marked` | Its name has a false quality. Do what the report says: when it asks for `fix-unmark`, do that first. Then rename that file in Sonarr. |
| `Somebody changed the old file during the run` | It is another file now, and Sonarr shows the old one's quality for it. Do not trust that. Find out who changed it. |
| `needs_staff` | Nothing more happens by itself. Read the report: it says what is on the episode and on the spare episode. |

**An exchange that ended half done.** Both files can still be there. Nothing is deleted by the run any more. In this order:

1. Read in the report what the episode and the spare episode have, and look in Sonarr. Then check the old file on the disk, by the sum you wrote down.
2. **Give the old file its place first**, before any `fix-unmark`. In the show's **Manage Episodes, for the whole show and not for one season**: a file without a record is in no season's list.
   To keep the new copy, give the old file to the spare episode. To go back, give it to the episode, then the new file to the spare episode.
3. Then take the marks off, as below, one file at a time with `--file`. `fix-unmark` refuses the new copy while the old file has no place.
4. Rename the new copy in Sonarr: it still has the spare episode's name. Delete the file you do not want in Sonarr last.

**Marks that were left.** In this order:

1. List them with the first command. It reads each show in Sonarr once and changes nothing. This list is the answer to "is a file still
   marked?", also for a mark that no run reports: Sonarr can carry out a write after the app has given up on it.
2. Remove the downloads that the run's report names, with their files. Do this in Sonarr's queue, or in SABnzbd when Sonarr does not list them.
   Press Retry on none of them.
3. Run the second command. It says what it would write. It never takes a file that another run started with. When it
   names that other run, use that one's number. When it cannot tell whose file it is, it asks for `--file`: compare the paths and sizes in `fix-show` of both runs first.
   Run it again with `--apply` at the end to write it.

The second command asks for the downloads of **every** Fix about that file, whichever of its runs is named, and refuses while one is left. With
`--apply` it waits up to 10 minutes for Sonarr's current round and for scans of the show, looks for downloads once more, and only then
writes. When it says that it wrote nothing, run it again later. When the mark is not on the file any more, or the file is gone or was
replaced, `--apply` writes nothing to Sonarr and only closes the record, so that `fix-open` stops naming the run. When the marked file is gone from the show, the run still needs a person after that: find the file, then `fix-close` (section 9). **When it then says `CAREFUL`, a download is still there and no mark protects the episode's file: remove that download at once**, as in step 2. Never set the quality by hand in Sonarr instead: that skips all of this. (The one exception is "a marked file of unknown origin" in the table above.)

```sh
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-marks
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-unmark --run "$RUN"
```

## 6. What the engine cannot see

- **The SABnzbd that the run did not name.** A run looks for its own download only in the client that its grab named (`fix-show` says which). Someone else's jobs in the other one show in Sonarr's queue, about once a minute, and not at all while that client is down or once they fall outside its 60 newest finished jobs. The engine looks there itself only once, right before it deletes the old file, for a grab that Sonarr recorded for this episode. A Retry pressed there can be imported before the engine sees it, unless the Keep Mark holds it off.
- **A job that is being unpacked and that nothing holds.** SABnzbd ignores the delete until it is done. That holds also for a job that is being unpacked when Sonarr comes back. The engine asks every 6 seconds, but Sonarr imports in its first round after the unpacking. When that round comes in those last seconds, Sonarr wins and the old file is gone. The run then says that it was its own download. This needs a grab that went wrong first.
- **A worker that dies right after the grab** together with a Sonarr that did not write the grab down. With the Keep Mark Sonarr refuses that import at every round, however long nobody looks. The exception is a file that reads as a Remux inside: Sonarr imports it over the episode, and the run ends as `superseded` and says so. An image from before the mark loses the old file for any release. So the first steps still run back to back, and the safe copy comes first.

- **A Sonarr that stops in the middle of the exchange.** The episode has one of the two files, with the mark, wherever it stops, and no scan or download takes it. The old file can be
  on the disk without a place in Sonarr until the next step. So after a restart of Sonarr in the middle of a run take the next step at once (section 1, step 2).
- **A scan, a refresh or Sonarr's housekeeping in the same few milliseconds as the first command of the exchange.** Sonarr runs these beside an import. The engine waits for those that run, are
  due or are overdue, and for downloads that could start one, but not for one that somebody starts right then. The old file is lost only when the step also dies before its next command, a finished copy comes, and nobody takes a step for some minutes. Hence the rules of section 3, step 5.
- **A Sonarr whose first round comes within 6 seconds of its start**, after it stopped in the moment it took our download. A step that is running needs that long to see it and take the job out. By itself Sonarr waits 30 seconds. A grab or an import by somebody else right after the start brings the round forward.

## 7. Before this runs on a schedule, and before the button

**Neither runs today.** The schedule is built (DESIGN-055 D-16 decision 15), and the engine stays off until the owner authorizes its
first run. When Sonarr stops in the moment it takes a download, and no pass runs when it comes back, it imports
that download over the episode, and the old file is gone. No schedule closes that (DESIGN-055 D-16, "How long nobody looks").
Decision 14 there, the Keep Mark, closes it but for a file that reads as a Remux inside while its release name does not say so. It is built
and held in the live run of 2026-12-30 (section 8).

**A schedule needs all of these:**

1. The Keep Mark is built and in the running image, and cases R1 to R11 and R13 to R19 of D-16 have passed. Its core was tried by hand on
   2026-12-29 and held.
2. The staff listing of marks left behind (`fix-marks`) is empty before the schedule starts.
3. A supervised run was completed with the mark. In it, no pass runs for an hour while the finished download is held. Afterwards `fix-show` shows the original quality again, or the old file deleted. **Met on 2026-12-30** (section 8).
4. **Somebody is alerted** when a run is still open an hour after its deadline (a day, when the switch holds it), ends with the mark still on, or ends so that a person has
   to look; and when the schedule itself does not run. **Built** (section 9). It counts as met when the rules are live in Loki and Prometheus.
5. A rollout does not have to stop it. **Met:** a newer image takes an open run over, unless its release notes say "switch off first". A rollback is asked about by hand, with
   `fix-open --to` (OPS-004 section 2), which asks for the engine to be off and no run to be open for v0.139.0 or older, and for the Fix button to be off for v0.136.0 or older; haynes-ops does not run it, and Flux does not wait for it. The engine may be on only with v0.135.0 or later, and with the second SABnzbd's key only with an image that has OP1623. A run that an image from before v0.134.0
   completes can leave a mark behind, so look at `fix-marks` after such a rollback.
6. The freeze and the hold on downloads are lifted. The owner lifted the freeze for these parts on 2026-12-30 (OP1562 note 16305) and
   allowed a few staff-started repairs on the schedule. His ruling on where a replacement may come from (note 16205) covered the download of one episode only,
   so **each real repair on the schedule needs its own yes for the source.**
7. **Open: the owner's ruling on running without a safe copy.** The supervised run had one, and a schedule makes none. He has not ruled on that.

Then a schedule takes only runs that staff started. The recycle bin (Q-15) is recommended here and not a condition by itself: without it and
without a safe copy, a wrong copy that passes every check costs the old file. That is what condition 7 asks the owner about.

**The button for viewers needs these as well:**

1. ADR-130 is Accepted, and with it Q-13's reading of the owner's words. **Not met:** the owner accepted the supervised run only, and is asked again before viewers get the button. No note says that he accepted Q-13's reading.
2. Q-15 is answered, whichever way.
3. The schedule has completed staff's runs by itself, without a step taken by hand, one of them on each file server.
4. Step 3 of D-16 is built: the press, its progress, the ticket, the renamed actions and the Feed rule for the spare episode.
5. All of these are on at the same time. The Repair Guide card on `/admin/fixes` shows each one: the engine, the schedule (the time it last worked on a run), the keys of both
   SABnzbds, and no setting of Sonarr's in the way. **The web pod needs `SABNZBD_FAST_API_KEY` too**, not only the job: the press reads both clients. The card shows the web pod's keys. For
   the job's own, look at the job. The card cannot show whether the schedule runs while no Fix is open.

Q-16 is not a condition: the staging show has a switch of its own (section 10). While it is off, shows without a spare episode go to staff before anything is downloaded.

**What to know when setting it up:**

- **Allow 3.5 hours for one start of the job.** (This page said 2.5 until 2026-12-30. That is one pass, not one job.) A run that had no
  pass in this job yet gets its first within an hour of the start. That pass can take 30 minutes. In the exchange a pass does not end while
  nobody has seen a file on the episode (DESIGN-055 D-16 decision 6), and those 30 minutes start anew with every command it sends, up to
  four. The review saw 112 minutes in one pass, with a Sonarr that was silent for 28 minutes after each command. **A shorter time
  limit of the job kills the worker just while the exchange is half done.** The CronJob has 4 hours.
- **To stop it, turn the engine off. Do not suspend the CronJob:** an open run would keep its download, and `EpisodeFixScheduleDead`
  tells you after an hour and a quarter.
- **A run that a person steps through (section 3) and the schedule exclude each other.** With the engine on, the CronJob takes the run
  within 2 minutes and does not stop between the steps. For such a run the CronJob has to be suspended first, in haynes-ops in git, and
  the alert is expected then: declare the activity.
- **After every update of Sonarr this engine stays off until the rig has shown two things on the new version:** that Sonarr puts its
  queued commands back before it fills its schedule (DESIGN-055 D-16 decision 6), and that the cases of the exchange still hold.
  Both depend on how that version works inside, and were shown on 4.0.20.3012. A supervised run needs this too.
- **Up to four runs are worked on side by side**, each of another show. With four slow ones a fifth waits for up to 30 minutes.
  Every run also waits while Sonarr carries out an import, whoever asked for it.

- **Do not start it with a mark left behind.** `fix-marks` has to be empty (condition 2).

## 8. Live runs

**2026-12-30, Powerless S01E05, v0.134.0, Sonarr 4.0.20.3012: completed.** The episode was chosen as a test (no `mediarequests` tag, small files, a free
spare episode), not because anybody had reported it. The owner had authorized this one episode and the source.

| UTC | What |
| --- | --- |
| 16:48 | Started. Safe copy made and proven before the first step (13 seconds for 384 MB). |
| 16:49:36 | The old file marked. One grab at 16:49:43. |
| 16:54 | The download is finished. Sonarr refuses it for the episode: `Not an upgrade for existing episode file(s). Existing quality: Bluray-2160p Remux`. |
| 16:54 to 17:55 | **No step for an hour.** The old file stayed. The hourly clean-up at 17:25 left the download alone (`Belongs to a one-press Fix`). |
| 17:55:31 | The new file on the spare episode. |
| 17:56:18, 17:56:27 | The exchange, then the old file to the spare episode. |
| 17:57:10 | The old file deleted. Own quality back at 17:57:15, renamed at 17:57:20, completed at 17:57:29. |

Without the hour of waiting the run took about 8 minutes, most of it the download. Nothing was left: no mark, no download, no job in SABnzbd, the spare
episode empty, the other 11 episodes unchanged.

**How the copy was checked without a person playing it.** The finished file was copied out read-only and compared with the old one: the pictures were equal at
21 of 21 points at the same times, and at none of 21 wrong ones, and it was decoded from start to end with no fault. This shows the same content as the old file, so
it can only stand in for a person when the old file is known to be the right episode. Playback on a device was not tested.

## 9. Alerts

Four alerts can reach your phone. `EpisodeFixNeedsPerson` comes at any hour. `EpisodeFixToLookAt`, `EpisodeFixScheduleDead` and `EpisodeFixJobStuck`
come from 9 to 21 o'clock New York time, and one from the night comes at 9 if it is still true. In each case: **delete nothing, rename nothing, and do not scan the show, before you have read
the report.** The current file and the new one can both be there under names that look wrong.

`show`, `episode`, `why` and `runId` are in the alert. Read the run first. This changes nothing:

```sh
RUN=the-runId-from-the-alert
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-show --run "$RUN"
```

### `EpisodeFixNeedsPerson` and `EpisodeFixToLookAt`

The second one is for a run that has only `mark_left`, `held` or `staging_show`: both files are where they belong, and it can wait for the day. `why` can name more than one. Work from the top of this table down.

| `why` | What it means | What to do |
| --- | --- | --- |
| `old_file` | The run ended, and the old file was not at its place, or nobody could look. Or `fix-unmark` found that a file with the mark is gone from the show, which can be the old file or the new copy. It may be lost, moved or renamed | Read the first lines of the report. Look at the disk (`stat`, section 4). When the show itself has left Sonarr, find out who removed it. When the file is gone: is what the episode has now the right one? Play it. A schedule makes no safe copy, so there may be no way back |
| `needs_staff` | The run stopped half way. Both files are kept, one of them perhaps without a place in Sonarr | "An exchange that ended half done" in section 5, in its order |
| `mark_left` | One of its files still reads as the best quality in Sonarr, so Sonarr takes no upgrade for it | "Marks that were left" in section 5. `fix-unmark --apply` ends this one by itself, but not when the marked file is gone from the show: then it becomes an `old_file` |
| `staging_show` | The run ended, and something is left on the staging show: the safe copy of the old file, or a file that is not this run's. Alone it is not urgent: no other run uses the show until it is cleared | "A run that left its safe copy" in section 10 |
| `held` | The engine is off, the run has exchanged its two files, and its 24 hours were over a day ago. Both files are kept, the new one on the episode and the old one on the spare episode, and nothing goes on until the engine is on | Find out why the engine is off. Turn it on, and the run ends by itself. `fix-stop` does not put the old file back (section 5) |
| `overdue` | The run is still open an hour after its 24 hours, **or its exchange with the staging show has left the episode without a file for 45 minutes** (the report's first line says which). It goes on by itself once it can | `fix-show` says what it waits for; section 5 has a row for each. When every pass breaks off, look at the newest jobs' logs for `episode-fix run broke off` and report the error. `fix-stop` ends a run that has not exchanged yet |

When it is put right, close the run. Without this the alert goes on for ever. The command looks at nothing itself: it prints what it would close and where the old
file was, and closes only with `--apply`:

```sh
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-close --run "$RUN" --apply
```

It is for `old_file` and `needs_staff`. It is refused while a mark is on (`fix-unmark` first), and it writes nothing to Sonarr. An
`overdue` or `held` run needs no command: it is over when the run ends. **The alert ends within about an hour**, because it looks back that far.
Turning the engine off does not end it for a run that has ended.

### `EpisodeFixScheduleDead` and `EpisodeFixJobStuck`

The worker has had no successful job for over an hour, or for over 4 hours. If a run is open it stands still. The Keep Mark holds
the old file meanwhile, so there is time to look.

1. Is a run open? `fix-open` says so. When none is, nothing is at risk, and the rest can wait for the day.
2. Look at the CronJob and its newest job:

   ```sh
   kubectl get cronjob -n frontend haynesnetwork-sync-episode-fix
   kubectl get pods -n frontend | grep sync-episode-fix
   ```

| You see | Do |
| --- | --- |
| The CronJob is suspended | Somebody did that. Ask, and take it back in git. To stop the feature, turn the engine off instead |
| The CronJob is missing | haynes-ops and Flux: was it removed, or did the HelmRelease fail? |
| Pods in `Error`, a new one every 2 minutes | `kubectl logs` of the newest. `episode-fix run broke off` with a `runId`: an error of the app with that run. Report it. `could not read which runs need a person`: the repairs go on, but no other alert can come. Report it too. An error of the database: that first |
| `ImagePullBackOff` or `CreateContainerConfigError` | The image or the secret. Nothing of the engine is wrong |
| One pod `Terminating` for long, on a node that is not ready | The node is lost, and Kubernetes starts no other job until the pod is gone. Bring the node back. Only when that machine is certainly off, remove the pod by force. The lease keeps two workers off one run even then |
| One pod `Running` for over 4 hours | It hangs. Its time limit should have ended it. Read its log, then delete that one pod. The next job goes on 5 minutes later |

The alert ends by itself with the next job that succeeds.

## 10. The staging show

For a show in which every episode has a file (DESIGN-055 D-16 decision 16; the owner's yes of 2027-01-01). Fix then checks the new copy on one show of
the app's own in Sonarr, and copies the old file there first. It has a switch of its own, which is **off**. Nothing below is done without the
coordinator's word: adding the show, the switch and the first repair each change something live.

`staging-show` without an option only reads. It says which show is named, whether it is as it has to be, what lies there, and which run uses it:

```sh
guide() { kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts "$@"; }
guide staging-show
```

### Which show

**Hot Properties (2005), TheTVDB 75713.** An ended comedy of one season with 13 episodes, so there are four in a row. Read on 2027-01-01: Sonarr does
not have it, no import list excludes it, and Seerr has no entry or request for it. It is the show of the rig, so all that is proven is proven with it. Any other real, ended show that
nobody here wants would do. It is real because Sonarr takes its episodes from TheTVDB and deletes the ones that TheTVDB does not have.

### How staff add it

The order matters. The app leaves the show out of its lists from the moment it is named, so it is named first.

1. The running image has the command `staging-show`. Every job and pod of an older image is gone. **An older image lists the show like any other.**
2. Name it. Nothing is in Sonarr yet, and the command says so:

   ```sh
   guide staging-show --tvdb 75713
   ```

3. Add it to Sonarr with this one call. Sonarr's own page cannot do it: it puts every new show into the library's folder. Nothing is monitored
   and nothing is searched. Sonarr makes the folder itself, when the first file comes. The profile "Any" is only a value that Sonarr
   asks for. The command prints Sonarr's id of the show:

   ```sh
   kubectl exec -n frontend deploy/haynesnetwork-main -c app -- node -e '
   const api = (process.env.SONARR_URL || "http://sonarr.media.svc.cluster.local:8989") + "/api/v3/";
   const headers = { "X-Api-Key": process.env.SONARR_API_KEY, "Content-Type": "application/json" };
   const call = async (path, body) => {
     const r = await fetch(api + path, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
     if (!r.ok) throw new Error(path + ": " + r.status + " " + (await r.text()).slice(0, 300));
     return r.json();
   };
   (async () => {
     if ((await call("series?tvdbId=75713")).length > 0) throw new Error("Sonarr has this show already. Nothing was added.");
     const [show] = await call("series/lookup?term=tvdb:75713");
     if (!show || show.tvdbId !== 75713) throw new Error("The lookup found another show. Nothing was added.");
     const any = (await call("qualityprofile")).find((p) => p.name === "Any");
     if (!any) throw new Error("There is no profile Any. Nothing was added.");
     const { rootFolderPath, ...rest } = show;
     const added = await call("series", {
       ...rest, path: "/data/haynestower/Media/Fix Staging", qualityProfileId: any.id, tags: [],
       monitored: false, monitorNewItems: "none", seasonFolder: false, seasons: show.seasons.map((s) => ({ ...s, monitored: false })),
       addOptions: { monitor: "none", searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false },
     });
     console.log("Sonarr id " + added.id + ": " + added.title + ", " + added.path);
   })().catch((e) => { console.error(e.message); process.exit(1); });'
   ```

4. **Take its language profile away in Bazarr.** Bazarr gives every new show the default profile and fetches subtitles for unmonitored shows too (its
   settings, read on 2027-01-01). A subtitle file beside a copy would stay when the copy goes, and the folder is then not empty. So: Bazarr, Series, Hot
   Properties, Edit, Languages Profile: none. It appears there within a day, or after Bazarr's "Update Series" task.
5. Name it again with Sonarr's id from step 3. This must end with `It is as it has to be, and empty.`

   ```sh
   guide staging-show --tvdb 75713 --series THE_ID
   ```

6. Run the read-only checks below. Nothing is switched on yet.
7. In haynes-ops, `kubernetes/main/apps/frontend/haynesnetwork/app/lokirule.yaml`: `staging_show` has to be beside `mark_left` and `held` in the expressions of
   both `EpisodeFix` alerts, and have words of its own in the second. Until then a leftover file there wakes somebody at night with "it is stuck".

Undo, as long as no run uses it: `guide staging-show --switch off`, remove the show in Sonarr, then `guide staging-show --forget`, in this order. While a run uses it or has left something
there, the name cannot be changed.

### Read-only checks after it was added

These are what the rig could not show. Run them once after step 5, and the lines marked with * again during the supervised run, while a copy lies there.

| What | How | Right is |
| --- | --- | --- |
| The app does not list it | The ledger and the library pages on the site, an hour after step 3: search for "Hot Properties" | Nothing found |
| Plex * | On each of the three servers: search for "Hot Properties", and Settings, Status, Activity while a copy lands there | Nothing found. Sonarr 4.0.20 asks Plex to look at `Fix Staging` in its TV libraries, where there is no such folder (`PlexServerService.UpdateSections`), so a short scan at the most, and no episode of another show marked unavailable |
| Seerr * | The show's page in Seerr, after its next Sonarr scan (Settings, Jobs) | Not requested. While a copy lies there it can read "partially available" for a while. Nobody gets a message, because nobody asked for it |
| Bazarr * | Bazarr, Series, Hot Properties; its History | No language profile, and no subtitle fetched for it |
| The folder | `guide staging-show` | `It is as it has to be, and empty.` |
| Sonarr's own settings that matter for that folder (read on 2027-01-02: all as they should be) | Sonarr, Settings, Metadata and Media Management | Every metadata consumer off, "Import Extra Files" off, "Create Empty Series Folders" and "Delete Empty Folders" off, "Use Hardlinks instead of Copy" on. With another value a run can leave a file there, or Sonarr removes the folder |
| Messages * | Discord and the other connections of Sonarr | A run sends the usual messages for the episode, and some that name Hot Properties. That is expected |

### The supervised run

As sections 1 to 3, with these differences:

- **Which episode.** One of a show that has no empty episode, and whose file is known to be bad. `fix-plan` must say `Every episode of this show has a file, so the copy would be checked on the staging show`.
- **The safe copy by hand stays** (section 1, step 8). The run's own safe copy is on the same server as the old file, as a second name for
  the same bytes, so it protects from a delete and not from the loss of that disk.
- **Switch it on only for this run**, and after the plan was read: `guide staging-show --switch on`. It is refused when something about the show is not right. Then the engine, and the start.
- With `--max-steps=1` it takes about **15 passes** (15 on the rig, with one release that was good). They are, in this order: the diagnosis; the safe copy, and reading it back; the search, with the mark on the old file; the grab,
  and finding its download; waiting for it; the import onto the staging show, and its check; the exchange, and reading it back; the scan and the last look; the delete of the safe copy, and the end. A download that takes long needs
  more. `fix-show` names the next one, and both copies with their places.
- **Before the exchange** look at the disk once (`stat`, section 4): the old file at its place and the safe copy, both at the size that `fix-show` prints. Go on at once: from here to the
  delete no step should wait.
- Time how long the episode has no file. On the rig it was 0.02 seconds on one disk. Over NFS nobody has measured it. Nobody should be playing the episode: whether a player is cut off is not known.
- After the end: `guide staging-show` says that it is empty, Plex has the episode, and `fix-marks` lists nothing. Then `guide staging-show --switch off`,
  until it is decided that it stays on.

### Every way back

**The old file is safe from the safe copy on, not before.** Until `fix-show` says that the safe copy was read back, Sonarr can replace the old file by another download, as on any day. So look at Sonarr's queue and at
both SABnzbds before the start, and do not start while something for this episode is there. The run looks too, and waits. From the safe copy on nothing is lost, as long as nobody deletes the staging show's files by hand. **Never delete anything in `Fix Staging` by hand while a run is open or `staging-show` says `LEFT by`.**

| Where the run is | The way back |
| --- | --- |
| Before the exchange | `fix-stop`. The run takes its copies and the mark away by itself. The old file was never touched |
| The episode is empty after the exchange | Nothing to do: the next pass puts the new file on once more, and if that fails the safe copy goes back onto the episode. Both switches may be off for that. With no worker: start one pass |
| It is empty, and the run waits for `Sonarr to read the disk again` | The share with the library is away for Sonarr. Bring it back: the run goes on by itself for two days, and sends nothing meanwhile. Do not stop it, and do not touch `Fix Staging` |
| The new file is on the episode, and the run is not over | `fix-stop` no longer ends it. Let it end, then put the old file back from the safe copy made by hand (section 4) |
| The run ended as `needs_staff`, and its report names a safe copy | Below |
| The report says `The safe copy of the old file was kept (...), because another download was waiting for the episode` | The episode still had its old file when the run ended, and Sonarr will probably replace it, or has done so. Look at that download in Sonarr and in both SABnzbds. Not wanted: remove it there first. Then below |
| ... `because a download client did not answer` | The same look, once that client answers again |
| The run completed, and the new copy is wrong | The safe copy made by hand (section 4, after the delete) |
| The whole thing should go off | `guide staging-show --switch off`. It works while Sonarr is away too: the switch is written first. A run that is open waits, and ends at its 24 hours with the old file in place. One whose exchange has begun goes on until the episode has a whole file |

**A run that left its safe copy.** No other run uses the show until this is done:

1. `fix-show --run "$RUN"`: the report says what is on the episode. Look at the file on the disk, and play it.
2. **Put the episode right first.** If the file there is the right one, leave it. If not, or if the episode is empty, put the safe copy on it in Sonarr. Clicked through on the rig on 2027-01-02 (Sonarr 4.0.20.3012), and this is what is there:
   1. **Wanted, Missing**, then **Manual Import** in the bar at the top. The page of the show has no way to choose a folder.
   2. Folder: `/data/haynestower/Media/Fix Staging`. Pick it from the list that opens, then click beside the field: until then both buttons are grey. Then **Interactive Import**. Never **Move Automatically**: it does not ask, and it moves.
   3. The safe copy is listed by its name on the staging show (`Hot Properties - S01E02 ...`, or the one from `fix-show`). Every other column is empty, and **Import** is grey until all of the next are set.
      Bottom left: **Hardlink/Copy Files**, not "Move Files". Tick the row. Then click the fields in this order: **Series** (the show of the episode, not Hot Properties), **Season**, **Episodes** (tick it, "Select Episode(s)"),
      **Quality** (it offers "Unknown"; choose the one in the file's name), **Languages**. The release group may stay empty.
   4. **Import**. A file on the episode is deleted by that. The window closes without a message. The episode is gone from Wanted, Missing when it worked, and its page shows the file at the size of the safe copy.

   Sonarr answered with an error 500 to every one of these choices and showed nothing of it. The import worked all the same.
3. Take marks off that were left (section 5).
4. `guide staging-clear --run "$RUN"` says which files it would delete, and whether another download waits for the episode. It takes only what this run put there, by path and exact size, and it deletes nothing while the
   episode has no file. Then the same with `--apply`. While a download waits, or a client does not answer, it refuses: put that right first. Only when you have decided that the old file is not needed any more, name it:
   `--give-up "<path of the safe copy>"`, together with `--apply`. Would it delete a second file too, it says so and deletes nothing: name that one as well, with a `--give-up` of its own. A download with `nobody can tell whether this one is still there` is one that no list has any more, such as a torrent that was removed without the blocklist.
   Look in its download client. When it is not there, nothing can come any more, and the command cannot see that: then `--give-up` is the right way.
   **When the show or the episode is no longer in Sonarr,** it says so, with the file and its size. Nobody can say then whether another copy exists, so treat it as the last one. Wanted: copy it to a place of your own first. Then the
   same with `--give-up` and `--apply`. **When the staging show itself is no longer in Sonarr,** it lists the files of the run under `OF THIS RUN`, and cannot delete them. Look at the episode first, remove them on the disk, and run it again. Without this step no other Fix can use the staging show, and `--forget`, `--tvdb` and `fix-close` refuse.
5. What it lists as `Not from this run` a person looks at and removes. A subtitle file means that step 4 of adding the show was forgotten, or that Bazarr gave it a profile again.

6. When the run ended as `needs_staff`, close it for the alert: `fix-close --run "$RUN" --apply` (section 9). It is refused before step 4.

**A rollback** to v0.139.0 or older: `fix-open --to <tag>` says no while a run is open or the engine is on. Let the runs end, switch this show and the engine off,
and ask again. Such an image does not know the show, so it lists it on the library pages and in the ledger until the newer image is back. To avoid that, remove
the show from Sonarr first.
