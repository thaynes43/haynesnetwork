WORKER ID: w3-records. RESULT: /tmp/claude-1000/-home-dev-work-haynesnetwork-1204-223103/bf8c2f28-87a6-44f3-ac80-3f8728cf06a4/scratchpad/w3/result.md

CHECK: recorded app state for two paused repairs, read from the haynesnetwork Postgres REPLICA only (route e), compared with GH #992 and the installed app v0.127.1 (repo at /home/dev/work/haynesnetwork-1204-223103, schema in packages/db). Do not use routes b, c or d except `kubectl get`.

Subjects:
A. Mickey S01E45/E46: original Fix 37685a87-1e02-4cd4-bce7-1600c9a55c33, Watch Carry 435140f6-508e-49de-9dc0-4eb6a3c6ff50, selected release key 63dffbef6cf3fe0a, download GUID 0994b439-5ecf-4f6c-940b-c3f28772f863, Sonarr episodes 37225/37226, file 80066, import rows 67063/67064. Saved: parent was `search_triggered`, no adoption/ManualImport/finish issued.
B. Pokémon S03E34: original Fix 62c5935f-61d7-42dd-a731-5c19ac600d74, Watch Carry 72b80e16-b42e-464a-9362-4490a614366a, Sonarr episode 49232, file 80065 (839928932 bytes), import 67058, GUID ba7f6d04-f0a5-47c5-a148-46e9ba314dd1, normal completion event c283a26e-3ba4-4bf4-8fc9-8335806df94b recorded 2026-10-14T12:30:03.633Z. Saved: last accepted controller command 63 (read-only adoption); "finish 64 was prepared but never delivered".

ANSWER:
1. Find the tables (read the Drizzle schema first) and report for each Fix and each Carry: current status, every timestamp, completed/closed fields, linked event ids, and every audit/event row since 2026-10-14T12:00Z (id, kind, time, actor class). Has anything changed either parent or either Carry after 2026-10-14T12:45Z? By which actor class (sync job, janitor, staff tool, person)?
2. Pokémon: what would "finish 64" have written (read the wrong-content / carry-finish code in packages/domain to say which rows/fields a finish sets)? Is that outstanding now, i.e. is the Carry still open / the Fix not terminal, or did normal automation close it? Does the app's synced ledger copy of Sonarr (episode files / history tables, if any) now show a different file id or size for episode 49232 than 80065/839928932, and since when?
3. Mickey: does the ledger show file 80066 (or another) for episodes 37225/37226, with what size and release name; is the parent still `search_triggered`; is the Carry still open with marks pending?
4. Any janitor / failed-download hold, loop-guard or queue rows naming these GUIDs or episodes since 2026-10-14.
5. Any OTHER open Fix/Repair Request/Carry on the same two series created after 2026-10-14 (count and ids only) that would indicate a parallel actor.
Label every claim PROVED / CONSISTENT-ONLY / UNPROVED, and list exactly which saved facts cannot be re-read from the replica (e.g. Sonarr-native history rows, the PVC controller checkpoints, which are not on this pod).
