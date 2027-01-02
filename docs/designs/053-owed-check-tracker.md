# DESIGN-053: The Owed Check tracker — dated, owned post-deploy checks with a runner and an overdue alert

- **Status:** Accepted (2026-10-06)
- **Last updated:** 2027-01-02 (D-09 parts A1, A3 and B live since v0.139.0, OP1645; D-01 to D-08 follow it); 2027-01-01 (D-09 proposed); 2026-10-09 (marker ownership protects separate defect issues; deployed in v0.108.0; the live verification, the issue de-duplication and
  the test procedure recorded in D-06, D-08 and the test strategy)
- **Satisfies:** issue #743 (adversarial review #731, finding W-08 and recommendation R-04,
  `.agents/context/2026-10-06-books-rollout-adversarial-review.md`); governed by the docs-first process
  (`docs/PROCESS.md`). No ADR: this is agent tooling around deploys, not app behaviour; nothing in the app changes.

## Overview

A deploy record often leaves a check for later: "after the 04:54Z backlog run, book 1's grab is a book-1 release".
Until now those checks lived as lettered items, (a) to (v), scattered through `.agents/HANDOFF.md` blocks. They had no
due time, no owner and no status, and nothing fired when one was missed: on 2026-10-06 eleven were pending, six due
that morning, and one of them (p) found a real defect only because a session happened to read the prose (#743, #755).

An **Owed Check** is now a row in one machine-readable file, `.agents/owed-checks.yaml`, with a due time, an owner, a
status and the exact check. Three things act on it:

1. **The runner** (`owed-checks`, a CronJob in the cluster, hourly) runs each pending row's automated, strictly
   read-only checks once the row's event has passed, and logs the verdicts.
2. **The overdue alert.** A pending row past its due time is overdue. The runner logs it and a Loki rule fires
   `OwedCheckOverdue` (warning); a GitHub Action keeps one open issue, "Owed checks overdue", listing every overdue row.
3. **The process hook.** A deploy record adds rows instead of lettered prose; a session records results in the file.

The runner never edits the tracker and never decides a check: it reports evidence. A person or agent records the
result (`status` plus a dated `evidence` line) in a docs PR, which is what clears an overdue row.

## Detailed design

### D-01 The tracker file

`.agents/owed-checks.yaml`, `version: 1`, a list `checks`. The header comment in the file is the field reference; the
schema is `packages/sync/src/owed-checks/tracker.ts` (zod), and `packages/sync/__tests__/owed-checks.test.ts` parses
the real file, so a malformed row fails the required `test` check on its PR. One row:

| Field | Meaning |
|---|---|
| `id` | `OC-NNN`, stable, never reused (repo ID convention). |
| `legacy` | The HANDOFF letter the check had before the tracker, e.g. `(k)`, so old prose still resolves. |
| `title`, `opened` | What is checked; the day it was written. |
| `after`, `not_before` | The event the check follows, in words; the UTC instant its automated checks start. |
| `due` | UTC instant the result must be recorded by. Required on every row (D-03). |
| `moved` | One entry per new `due`, oldest first: `day` (of the decision, not the new date), `reason`, and `decided_by` from the third on (D-09 A3). |
| `owner` | A pending row: the OpenProject story or epic that carries it, `OP<number>` (D-09 A1). A closed row keeps what it had. |
| `status` | `pending`, `passed`, `failed` or `waived`. Not pending needs `evidence`; `failed` names its follow-up. |
| `check` | The exact check by hand: the query or command and the expected result. |
| `auto`, `auto_covers` | Read-only checks the runner runs (D-04); `all` if they cover the whole check, `part` if not. |
| `evidence`, `links` | Dated results, newest last; PRs, issues, the HANDOFF block, the follow-up. |

### D-02 Ownership and the status lifecycle

`pending` → `passed` | `failed` | `waived`. Only a recorded result changes the status; the runner never does. A
`failed` row links the issue or row that carries the fix (OC-012, Israel Potter, links #755 and OC-013). `waived`
needs an evidence line saying why the check no longer matters. A check whose event has not happened by its due date
is not failed: its `due` moves, with the day and the reason ("still waiting: Murtagh has no id") in `moved` (D-09 A3).

### D-03 Due times, events and overdue

The work order allowed a due "event" ("after the next 04:54Z backlog run"); the tracker keeps the event as words
(`after`) and its expected instant as `not_before`, and always carries a UTC `due`, because a missed check can only
fire against a time. A check waiting on an event with no known time (the first natural Sonarr failure, OC-001) gets a
review date as its `due`. **Overdue** = `status: pending` and now > `due`. There is no grace period: `due` already
includes the slack.

### D-04 The runner and its sources (read-only by construction)

`packages/sync/src/scripts/owed-checks.ts` (+ `src/owed-checks/`), shipped in the app image's `/sync` tree. The
CronJob `owed-checks` (haynes-ops `kubernetes/main/apps/downloads/owed-checks/`, hourly at :50) reads the tracker from
main on GitHub (`raw.githubusercontent.com`), so a docs PR takes effect without a release. For every pending row whose
`not_before` has passed it runs the `auto` checks in order, one at a time, within a time budget (D-09 B2). A check is one
query plus an `expect`:

| `source` | What it reads | How it cannot write |
|---|---|---|
| `app-db` | The app's Postgres through `postgres16-ro` (a hot standby) | The standby refuses writes; the session sets `default_transaction_read_only=on` (verified before the first query); each query runs in `BEGIN READ ONLY` … `ROLLBACK`; 30 s statement timeout. A connection the server drops is recorded, not fatal: that check reports `error` and the next one reconnects. |
| `ll-db` | LazyLibrarian's SQLite (`/config/lazylibrarian.db`) | Opened `SQLITE_OPEN_READONLY` (`mode=ro`) plus `PRAGMA query_only`; a write is refused by SQLite (tested). |
| `loki` | Instant LogQL metric queries (GET `/loki/api/v1/query`) | HTTP GET only. |
| `prometheus` | Instant PromQL queries (GET `/api/v1/query`) | HTTP GET only. |

Both SQL sources also refuse anything but a single `SELECT` or `WITH` statement before it reaches the database. All
queries run in a child process (`isolated-sources.ts`), which the runner kills when a query does not answer in time.

- **The LazyLibrarian volume.** The runner mounts LazyLibrarian's `ceph-block` RWO PVC, so it is pinned to the
  LazyLibrarian pod's node (pod affinity). The volume is mounted read-write at the kubelet level only because SQLite's
  WAL readers share the `-shm` index with the writer: a read-only mount fails to open the database ("unable to open
  database file", tested 2026-10-06). The database itself is opened read-only as above. The books NFS share is mounted
  read-only at LazyLibrarian's own path (`/data/cephfs-hdd`), so `paths_exist` resolves the paths LazyLibrarian stores.
- **`expect`.** SQL: `rows`, `min_rows`, `max_rows`, `paths_exist` (every non-empty first-column value is an
  existing file). Any source: `eq`, `min`, `max` against the value (a metric query's number, or a SQL query's first
  cell). An empty metric answer is 0.
- **`mismatch`.** `fail` (default): a mismatch is a defect. `wait`: what the check waits for has not happened yet
  (the drain is not empty, the scan has not finished). A row's verdict is fail > error > not_run > wait > pass.
- **Time.** `$SINCE` in a metric query becomes the range from the check's `since` (else the row's `not_before`,
  else `opened`) to the evaluation instant, at least 1 minute. Prometheus is asked for 30 days at most. A Loki count over
  a longer range is asked in windows and added up, and a range Loki no longer keeps is an `error` (D-09 B3). `at` pins
  the evaluation instant ("the 07:32Z run"); before `at`, and before its own start, the check waits.
  Loki answers long ranges only for narrow stream selectors (a 10-day count over every `haynesnetwork` stream returned
  502, the same count over one CronJob's pods returns at once): select a CronJob's pods by
  `pod=~"haynesnetwork-sync-<name>-.*"`.
- **What stays manual.** A check that needs LazyLibrarian's own Python (the #755 language and block rules) or
  judgement (a title, a policy) is `manual` or `auto_covers: part`; its `check` text carries the exact command (OC-013
  ships `.agents/context/ll-library-audit/owed_check_755_grabs.py`, read-only).

### D-05 What the runner logs

JSON lines (the sync logger), namespace `downloads`, container `main`, pods `owed-checks-*`, in this order:

- `owed_check` per pending row, all of them before the first query: `id`, `legacy`, `title`, `owner`, `status`, `due`,
  `overdue`, `overdueHours`. It says nothing about the automated checks.
- `owed_check_result` per automated check: `id`, `check`, `source`, `result` (`pass` / `fail` / `wait` / `error` /
  `not_run`), and `unmet` with `observed` (counts, at most five sample rows, missing paths), or `error`, or the `reason`
  it was not run.
- `owed_check_verdict` per pending row, after its checks: `id`, `auto` (the row's verdict, or `manual` / `not_yet`),
  `autoCovers`.
- `owed_checks_run` once per pass, last: `rows`, `pending`, `overdue`, `evaluated` (rows with at least one check that was
  really asked), `verdicts` (rows per verdict), `notRun` (checks without a turn), `closable` and `manualPartLeft` (row
  ids, D-09 B4). Not asked is a check that waits for its `at` or its start, one whose period is refused before the query,
  and a `not_run`.
- `owed_checks_run_failed` when the tracker cannot be read or is invalid (exit 1).

Findings are not job failures: the job exits 0 whatever the checks found.

### D-06 The alerts

Loki ruler rules in haynes-ops (`downloads/owed-checks/app/lokirule.yaml`), all `severity: warning`, which routes to
Alertmanager's `null` receiver like every warning in the estate (only `critical` reaches Pushover; the owner's rule
is that missed checks do not page):

- `OwedCheckOverdue` per `id`: an `owed_check` line with `overdue=true` in the last 75 minutes.
- `OwedCheckFailing` per `id` and `check`: an `owed_check_result` line with `result` `fail` or `error`. It does not see
  `not_run` (D-09 B2).
- `OwedChecksRunnerSilent`: no `owed_checks_run` line for 3 hours (the CronJob stopped, cannot schedule, or the
  tracker is invalid).

A warning is visible only in Alertmanager and Grafana, so the human- and agent-facing signal is the GitHub issue:
`.github/workflows/owed-checks.yml` runs hourly and on every push to the tracker, evaluates timing only (`--no-data`;
GitHub cannot reach the cluster) and keeps one open issue labelled `owed-checks`: opened when a row first goes
overdue, its body rewritten and a comment added when the overdue set changes, closed when nothing is overdue. The
issue notifies the repository's watchers; it is not a page. GitHub's issue listing showed a new issue only about five
minutes after it was created (2026-10-06), so a run soon after another could open a second one: each run keeps the
oldest open reminder it owns and closes only other owned reminders. Ownership requires the generated
`<!-- owed-checks-overdue: ... -->` marker on the first body line with valid `OC-NNN` identifiers (or an empty
overdue set). The label alone never authorizes an edit, comment or closure. A malformed generated report refuses
issue reconciliation rather than treating it as an empty overdue set.

The 2026-10-09 regression closed the independently reported Pathfinder file-inventory defect (#864) as a duplicate
of the aggregate reminder (#853), because both had the `owed-checks` label. Marker ownership now protects separate
defect issues while retaining oldest-reminder deduplication, changed-set comments and no-overdue closure. Tests
exercise those actions with interleaved manual defects and owned reminders; they make no GitHub writes.

### D-07 The process hook

- A deploy record (a HANDOFF block) that leaves a check **adds a row** to the tracker in the same docs PR, with the
  exact query in `check` and, where the check is a read-only query, an `auto` list. The HANDOFF block names the row
  ids instead of lettered items.
- A session that runs a check by hand **records it in the row** (status, dated evidence) and merges; the HANDOFF
  block may summarise.
- **Session start** (KICKOFF): read the open `owed-checks` issue, and the pending rows due in the next day. A row
  the runner lists under `closable` (its `owed_check_verdict` reads `pass` and `auto_covers` is `all`) is closed by
  recording the runner's result line as evidence. A row under `manualPartLeft` needs the manual part of its `check` first.
- HANDOFF's lettered prose before 2026-10-06 stays as it was, with a pointer to the tracker; the pending items were
  migrated (OC-001 to OC-020: 15 pending, 4 passed, 1 failed).

### D-08 Deploy and operation

- The CronJob runs the app image with its own tag (it lives in another namespace than the HelmRelease's
  `&mainImage`). Bump it with `&mainImage` in the same haynes-ops commit; a lagging runner still works unless the
  tracker schema changed, in which case it reports `owed_checks_run_failed` and `OwedChecksRunnerSilent` fires.
- Credentials: an ExternalSecret in `downloads` builds `OWED_CHECKS_DATABASE_URL` for `postgres16-ro` from the
  `haynesnetwork` 1Password item; nothing in git.
- Run it now: `kubectl -n downloads create job --from=cronjob/owed-checks owed-checks-manual-$(date +%s)`, then
  `kubectl -n downloads logs job/<name>`. Timing only, locally: `pnpm --filter @hnet/sync exec tsx
  src/scripts/owed-checks.ts --no-data --tracker=../../.agents/owed-checks.yaml --now=<UTC instant>`.
- The runner holds LazyLibrarian's RWO volume only while a pass runs (seconds; the queries end 2 minutes after the
  process started, D-09 B2, and the Job deadline is 3 minutes). A
  LazyLibrarian pod rescheduled to another node during a pass waits in Multi-Attach until the Job ends (noted next to
  LazyLibrarian's `config` volume in its HelmRelease).
- A test row, without touching main: push a branch whose tracker holds the row, and run a one-off Job from the
  CronJob with `OWED_CHECKS_URL` pointed at that branch's raw tracker. For the issue path, run the Action on the branch
  (`gh workflow run owed-checks.yml --ref <branch>` needs `actions: write`, which the dev bot's token lacks; the
  2026-10-06 test instead added the branch to the workflow's `push` trigger on that branch). Delete the branch after.

### D-09 The list must not silt up (amendment, Proposed 2027-01-01, OP1635; parts A1, A3 and B live since v0.139.0)

**Status, 2027-01-02.** Proposed. A1, A3 and B1 to B4 (OP1645) are live since v0.139.0, 2027-01-02. A2, A4 and part C are
working rules, not code; the weekly reading is not set up. One part of "Accepted when" below is open: the month without an
old overdue row, observed from 2027-01-02 to 2027-02-02. OC-057 reads the result.

**What happened.** On 2026-12-31, 28 rows were 7 to 12 weeks overdue. The audit had to correct two
queries (OC-054, OC-055), but the cause was the way around the checks:

1. **Nobody had the rows.** `owner` named a role ("haynesnetwork coordinator"). The sessions behind it ended in the
   autumn, the overdue issue has no assignee, and a warning reaches nobody by design (D-06).
2. **A result told nobody, and then aged away.** 14 of the 28 rows passed their automated part, some since October. A
   change from `wait` to `pass` only writes a log line. Because `$SINCE` looked back 30 days at most, one pass went
   back to `wait` (OC-023), and a failed census part of three rows turned into a pass (OC-034, OC-035, OC-038).
3. **A slow Loki hid rows.** The runner logged a row after its queries. At its 3-minute limit it had logged 10 of 28 rows
   (2026-12-30 22:50Z) and 4 of 28 (2026-12-31 20:50Z). The overdue alert looks back 75 minutes, so the other rows dropped
   out of it until the next full pass, although nothing was done.

**Part A, the rows (rules and the schema; no new access).**

- **A1. A row belongs to the tracker, not to a session.** `owner` of a pending row is the OpenProject story or epic that
  carries it, `OP<number>`, checked by the schema. A session that ends leaves the row with that story or epic. An epic is
  not completed while a pending row names it.
- **A2. Work is not a check.** A row whose `check` is something to do (delete, release, re-map) is a story from the start.
  The row, if there is one, only observes the result. OC-009, OC-046 and OC-056 were work.
- **A3. On the due day one of five things is written:** passed, failed with its follow-up, waived with the reason, or a
  new date with the reason; if the choice is the owner's, the question is asked that day and the row stays overdue until
  the answer. A row gets at most two new dates, the review dates of D-03 included. They are kept in a list `moved`, each
  with its day and reason, which replaces the evidence line of D-02. The schema refuses a third unless the entry names
  who decided it. It counts the list only: it cannot see a `due` that changed without an entry, nor the new dates that
  evidence lines record from before this field.
- **A4. A check of what a person did leaves staff out.** In `fix_requests` and `repair_requests` a run by staff has no
  requester, so the query says `requester_id is not null`. OC-055 had passed on a staff run.

**Part B, the runner (one change in `packages/sync`; no new access).**

- **B1. Timing first.** The pass logs the `owed_check` line of every pending row, with `id` and `overdue` as today, before
  it runs a query, without `auto`. The verdict follows as `owed_check_verdict` with `id`, `auto` and `autoCovers`, and the
  closing rule of D-07 and B4 read that line. `OwedCheckOverdue` reads the first line, so a slow source can no longer
  clear it. D-05, D-07, KICKOFF and the comment in `lokirule.yaml` follow. A pass that never starts, or that cannot read the
  tracker, still clears the alert after 75 minutes; the issue stays. The rule needs no change: it filters on
  `"msg":"owed_check"` with the closing quote, which the verdict line does not hold (tested against the rule's text).
- **B2. A time budget.** The clock starts with the process, the queries end at 120 s, and each query gets the time that is
  left, at most its present limit. What does not fit is logged as `not_run`. The verdict order becomes fail > error >
  not_run > wait > pass, so a row with an unread check never reads `pass`. Each pass starts at a different row, and the
  summary line counts `not_run`, because a pass that ends in time no longer trips `OwedChecksRunnerSilent`. As built:
  - **Limits.** Loki and Prometheus 60 s and Postgres 30 s, as before, now with connecting included. SQLite had no limit;
    it gets 30 s. A query that reaches its own limit is an `error`: the source is slow or gone. A query that the budget
    cuts short is `not_run`: that says nothing about the source.
  - **A query that hangs.** SQLite runs on Node's main thread, where no timer can interrupt it, and `process.exit()` waits
    for a thread that is stuck in SQLite or in a file call (measured 2027-01-02; a DNS lookup uses the same threads). So
    all queries, and the file tests of `paths_exist`, run in a child process. A query without an answer in time is given
    up by killing the child; the next query starts a new one. Postgres may finish the abandoned statement on the standby,
    at most 30 s.
  - **The end.** Everything is logged before the sources are closed, and closing waits one second at most.
  - **Start row.** The hour of the pass, rounded, modulo the number of rows with checks to run. A pass that starts up to
    ten minutes late keeps its turn.
  - **`OwedCheckFailing` does not see `not_run`.** It is no defect and no broken source. The price: a failing check that
    gets no turn leaves the alert until a pass reads it again, which the start row bounds. The source that used up the
    time reads `error` when its query had its full limit, and that does fire.
  - **A Loki that hangs costs the later checks their turn** in that pass, the SQL ones too: two of its queries use up the
    time. Accepted, because the alerts themselves need Loki.
  - **Not covered.** The Job's 180 s count from its creation, the 120 s from the start of the process. The start
    of the pod takes about 5 s (read 2027-01-02); one that takes over a minute, for a new image or the volume, can still
    end a pass early.
- **B3. A count does not forget.** A Loki count over more than 30 days is asked in windows of at most 30 days and added up.
  A start older than the log retention (90 days) gives `error`, never 0. Nothing is stored: a finding counts until the row
  gets a new `since`, for example after a repair, and a late event is still seen. As built:
  - **The windows touch.** Loki's range is (at - range, at], so each window is evaluated where the one before it starts.
    Read on the live Loki, 2027-01-02: 30 days of the census line count 30, and its windows of 20 and 10 days 20 + 10.
  - **Only a plain count is added up:** `count_over_time` alone or in one `sum`. Any other Loki query (a max, a rate, a
    ratio, a comparison, a difference) over more than 30 days is an `error`. Before, it was cut to 30 days without a word.
    All 23 `$SINCE` queries in the tracker are plain counts.
  - **The retention applies to every Loki check,** also one pinned with `at` and one with a written range (`[24h]`). An
    `offset` in the query is not considered; no row has one.
  - **No question is not 0.** A start that is no real date is an `error` (the schema refuses it first), and a check whose
    start lies ahead waits. The schema also refuses a check pinned with `at` before its row starts: it would wait for
    ever. An empty answer to a question that was asked is 0, as before (D-04).
  - **A row that waits for more than 90 days needs a new `since`** before that day, or its check reads `error`.
  - Prometheus is unchanged: one query, 30 days at most.
- **B4. The summary line names two groups:** rows that can be closed (`pass` and `auto_covers: all`) and rows with only
  the manual part left (`pass` and `auto_covers: part`; a row without automated checks is in neither, it counts as
  `manual`). No new alert, because a warning reaches nobody (D-06); part C reads the line.

**Part C, who reads it.** Once a week the coordinator reads the overdue rows and the two groups of B4, and writes them
into the weekly fleet report (OP625). That report has no schedule yet and reads neither the tracker nor Loki; both are
part of this work. Q-02 is the stronger form.

**Order.** The schema is strict: a new field that the live runner does not know makes the whole tracker invalid and stops
every check, while CI passes it. So every pending row got its `OP` owner first (#1182), which the old schema allowed; then
the schema and the runner were merged (#1183) and deployed (v0.139.0). Only since then may a row use `moved`; until then a
test refused it. A later new field goes the same way.

**What stays as it is.** The three alerts and their severity, the issue, the read-only sources. No row and no history is
deleted, and nothing is silenced.

**Accepted when** the schema test refuses an owner without a story and a third move; a test with a source that never
answers still logs every overdue row first, marks the rest `not_run` and ends within its budget; a count finds an event
that is 40 days old, and a start before the retention gives `error`; and, live, one month passes with no row more than 7
days overdue without a written reason.

## Alternatives considered

- **A dated table at the top of HANDOFF** (the issue's first proposal). Still prose: nothing can evaluate it and
  nothing fires; rejected for a file a program reads.
- **The alert-responder or dev-env-ops agent runs the checks daily.** An LLM run per check is costly and not
  repeatable; the checks are queries, so a deterministic runner evaluates them and agents handle the judgement.
- **The runner inside the haynesnetwork HelmRelease (frontend, sharing `&mainImage`).** It cannot mount
  LazyLibrarian's PVC (namespaced), and the LazyLibrarian checks were the issue's main case. `kubectl exec` into the
  LazyLibrarian pod would work but is not read-only (exec runs anything). So the runner lives in `downloads`.
- **Two runners** (Node in frontend for Postgres/Loki/Prometheus, Python on the LazyLibrarian image for SQLite, which
  could also import the #755 overlay). Two evaluators of the same `expect` rules would drift; `node:sqlite` reads the
  database from the app image, and the few checks that need the overlay's Python stay manual with a script.
- **A Prometheus metric (Pushgateway or textfile) instead of log lines.** There is no Pushgateway; the estate's app
  alerts are Loki rules on log lines (`haynesnetwork-loki-rules`), so this follows them.
- **The runner opens the GitHub issue itself.** That needs a GitHub write token in the cluster; the Action has one
  for free and needs no cluster access for timing.

## Test strategy

- `packages/sync/__tests__/owed-checks.test.ts` (in the required `test` check): the real tracker parses and has no
  value cut short by a YAML comment; the schema refuses duplicate ids, a closed row without evidence, a failed row
  without a follow-up, a bad timestamp, SQL-only conditions on a metric check; timing (overdue hours, `not_before`);
  `$SINCE`; every `expect` condition and `mismatch: wait`; the verdict order; the SQL guard; a real SQLite file opened
  through `ll-db` refuses a write; `app-db` on the embedded Postgres 16 runs in a read-only session, refuses a write
  and survives a connection the server drops (it reconnects on the next check instead of crashing); Loki is queried
  at the pinned instant; a whole run's log lines and the issue body. For D-09: the owner and the third move; the budget on
  a fake clock with a source that never answers; the start row; windows against a stand-in that counts like Loki, with
  events on the borders; the text of the two alert rules applied to the printed lines; and, with real processes, a
  query that hangs in each source, a child that is killed or dies, closing during a query, and the script itself ending
  on time with exit 0.
- Live (2026-10-06, recorded in HANDOFF): every SQL check run read-only against production and every Loki query
  shape through Grafana; the deployed runner's first pass over today's rows (7 rows evaluated, all `wait`, none
  `fail` or `error`, 0 overdue); a dummy overdue row with a failing check, on a branch, fired `OwedCheckOverdue` and
  `OwedCheckFailing` (Alertmanager, receiver `null`) and opened issue #774, which closed when the row was removed.
- Live (2027-01-02, v0.139.0), the first two scheduled passes, 07:50Z and 08:50Z: the timing lines of all 9 pending rows
  came before the first result, `notRun` was 0, the passes began at different rows (OC-035, then OC-039), and the Jobs
  took 19 and 9 seconds.

## Open questions

| ID | Question | Resolution |
|----|----------|------------|
| Q-01 | Should an overdue row page (critical) after some time? | No: the owner's rule is "don't page" for this; warning plus the GitHub issue (2026-10-06 work order). |
| Q-02 | May the runner itself open and update one tracker story per epic for its due rows? | Open. It needs a new credential in the cluster and is a new write without a person, so it is the owner's choice. Recommendation: first one month of D-09 parts A to C. |
