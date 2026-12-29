# DESIGN-030: Activity / In-Flight surfaces

- **Status:** Accepted
- **Date:** 2026-07-14
- **Basis:** ADR-059 (the live read + failure-ledger decision + the `ActivityItem` contract), PLAN-048
  (owner rulings R1–R3), ADR-058 / DESIGN-004 D-21 (the shared card family), ADR-023 (fine-grained
  action grants), ADR-055 (the confined LazyLibrarian read/write split), OPS-013 §11 (the books
  pipeline contract this surfaces).
- **Scope (SLICE 1):** the common contract, the Library → Activity sub-tab, the wall poster in-flight
  badge, the failure detail page + role-gated actions, and the BOOKS adapter (LL + SAB). The *arr and
  Kapowarr adapters are the fan-out follow-ups; they fill the SAME contract (D-08).
- **Amended 2026-07-14 (owner CLICKABILITY + LIVE-PROGRESS pass):** D-09 (every tile clicks through to its
  detail) and D-10 (adaptive poll + the Fix-idiom in-flight badge + the detail-page live stage read + the
  wired wall badges). The owner directive: "I can't click on anything in Activity … if something is in
  progress I should see it progressing like when we click Fix, keep the UX consistent."
- **Amended 2026-07-14 (fix/live-status-precedence — LIVE-STATE-WINS):** the owner hit a v0.55.0 drift — a
  comic whose wall badge showed a live 9% download but whose Wanted-detail Comic row read a stale red
  "Missing" (the reconciled `book_requests` snapshot; the D-10 `itemStatus` chip engaged only AFTER a search
  fired that session). Ruling: **live state wins over the reconciled snapshot, on load, everywhere the two
  meet.** The Wanted detail polls `activity.itemStatus` per format ON MOUNT (not only post-fire); a present
  live stage overrides the snapshot (the stage chip + filling meter in the reserved slot), completed-live
  shows landed immediately, and the snapshot renders only with no live signal. The **terminology guard**:
  a format with an active grab never reads "Missing" — the hero collapse, the Library-Wanted wall cards, and
  the Goodreads items wall (a one-query `activity.wallStages` overlay) all honor it. The precedence is ONE
  pure rule (`apps/web/lib/format-live-status.ts`, unit-tested) both the detail and the walls consume.
- **Amended 2026-09-23 (issue #556 — ADR-090):** D-07a (the per-failure outbox row is retired; the nightly
  digest is the only failure notification; `notifiedAt` retired) and D-08c (the *arr adapter reads each
  WHOLE queue). Together they make `activity-scan` safe to schedule — it had never been scheduled.
- **Amended 2026-09-29 (issue #615):** D-11 (the books adapter reads LazyLibrarian's `getHistory`, the
  grab table, not `getWanted`, the book list). Since PLAN-048 the adapter could never see a Snatched or
  Failed grab.

## D-01 — Library → Activity sub-tab (R1, the Trash→Activity idiom)

One cross-library Activity sub-tab lives in the Library tab shell (`library-client.tsx`), rendered
LAST (after Books, beside My Fixes) as an **always-on, ungated tab** — the Library section has no
section id, and Activity is a household/personal utility like My Fixes. Server-authoritative gating
happens on the **list resolver**, not the tab: the `activity.list` procedure returns only items whose
`section` the caller may see (a `book`/`audiobook`/`comic` item is included only when `books ≥
read_only`; the future *arr items ride the universal Library walls, no gate). A member who can see
nothing gets an empty Activity with the "nothing in flight" empty state — never a forbidden error and
never a client-only hide.

The panel is a **`PosterGrid` of `ActivityCard`s** (D-05) with a **Helpdesk-idiom chip bar** (D-02),
newest-activity first. It polls `activity.list` on a short client interval (a few seconds — the live
read of ADR-059) with `placeholderData: (prev) => prev` so progress numbers tick without the grid
flashing (ADR-015 — recolor/relabel, never reflow).

## D-02 — stage + kind filter chips with counts (the Helpdesk chip idiom)

Two chip groups mirror `HelpdeskTab` (multi-select, URL-encoded as repeated params, counts baked into
the chip label `LABEL · N`):

- **Stage:** Searching · Downloading · Importing · Failed · Recently done — the `ActivityStage` set.
- **Kind:** Movies · TV · Music · Books · Audiobooks · Comics — the `ActivityKind` set, populated-only
  (a kind chip renders only when the current result set has ≥ 1 item of that kind, like the
  populated-value-gated Goodreads shelf chips).

Counts come from the same `activity.list` payload (a `counts` roll-up computed server-side over the
gated set, zero-filled — the `communication.tickets.counts` pattern), so the chips and the grid can
never disagree. An "All · total" chip resets. `Failed` is visually the loudest chip (danger tone) so a
strand is impossible to miss.

## D-03 — the wall poster in-flight badge (R1) — a typed prop, never a new anatomy slot

The wall in-flight signal is delivered through the **existing ADR-058 badge row**, NOT a new poster
overlay/puck (pucks are reserved to Trash/Ticket — ADR-058). `MediaCard` and `BookCard` gain ONE typed
prop, `inFlight?: ActivityStageBadge`, which the card renders as the **leading `CardBadge`** in its
(≤ `MAX_CARD_BADGES`) badge row via a shared `activityStageBadge(stage, progress)` helper:

| Stage | Badge | Tone |
|---|---|---|
| `searching` | "Searching" | `muted` |
| `downloading` | "34%" (or "Downloading") | `info` |
| `importing` | "Importing" | `info` |
| `failed` | "Stuck" | `danger` |
| `completed` | "Just added" | `ok` |

Anatomy is unchanged (still one art box · one caption · one ≤3 badge row), tokens-only, ADR-015-safe (a
stage change recolors the badge in place). The wall query joins the live activity read by wall — a
poster with an in-flight item shows the badge; when it lands, the badge clears on the next poll. In
SLICE 1 the books walls consume it; the *arr walls consume the same prop when their adapter lands.

## D-04 — the failure DETAIL page (R2, the #264 wanted-detail idiom)

Route `apps/web/app/(app)/library/activity/[failureId]/` copies the books wanted-detail idiom:

- **Server wrapper** (`page.tsx`): resolves `params.failureId` + `?from=`; the VIEW gate is authed +
  the failure's `section` visible (books ≥ read_only for a book failure); otherwise
  `redirect('/library')`.
- **Client** (`activity-failure-detail.tsx`): `trpc.activity.failure.useQuery({ failureId })` behind a
  `BackLink`; a `.card.detail-head` with the 2:3 `MediaPoster`, title (year), a `.media-card__badges`
  hero row carrying the **stage + failure-kind** badges, the **human failure reason** (the LL
  `DLResult` / "download completed but never imported (stranded)" copy), a "what this means" line, and
  — for an Admin (or a role granted the action) — the **action row** (D-06). Non-actors see the same
  facts read-only ("An admin needs to retry this import.").
- **Server resolver** (`activity.failure`): returns the failure joined with the live source state +
  the per-viewer `canAct` flags (admin OR the role grant), so the buttons are server-authoritative.

## D-05 — `ActivityCard` (a new ADR-058 family member, not a fork)

The Activity grid tile is a new typed BaseCard extension `ActivityCard` (the sanctioned "add a typed
variant in the package + gallery + spec" path): a 2:3 poster (cover-proxy or the KindIcon fallback) ·
title (year) · a muted subtitle of the source app · the stage badge (+ progress) and, for a failure,
the failure-kind badge (≤ 2 badges, well under the cap). Its whole face is a click-through: a failure
links to its detail page (D-04); a non-failure links to the library item (or is inert). No buttons on
the card face (ADR-058) — actions live only on the detail page. It is registered in the card gallery
(`/e2e/card-gallery`) in every stage state and asserted by the gallery spec (one art box, one caption,
≤3 badges, no card-face buttons) — the drift gate keeps it honest.

## D-06 — role-gated actions + PLAN-015 feedback (R2)

Two Admin actions on the failure detail, each a reserved-slot button that swaps to a `PhaseChip` on
fire (the `FormatSearchSlot` idiom — no reflow):

- **Retry import** (`activity.retryImport`) — re-runs the LazyLibrarian post-processor for the stuck
  book (`forceProcess`, the confined LL write). This is the in-app analog of the OPS-013 §11.3
  break-glass `forceProcess`.
- **Force re-search** (`activity.forceSearch`) — the existing `searchBook` confined write (the same
  write the books "Search again" fires), to fetch a fresh source when the grab is a dead end.
  *While a one-press Fix is open (2026-12-29, OP1562, DESIGN-055 D-16, proposed):* for an episode it holds, or its spare
  one, the press is refused before anything is recorded: "This episode is being repaired right now, so it was not
  searched." For a whole show the rest is searched, and the page names what was left out (`leftOut`). With no such Fix open
  the same command is sent as before.
- **Open downstream** — a plain deep link (LL/SAB) shown to Admins only (the operator UIs are
  LAN-only, so it is a best-effort convenience, never load-bearing).
- **Import Check** (DESIGN-055 D-07 P2 decision 13, built in PLAN-077 P3) — for a stuck Sonarr episode or Radarr movie,
  Admins see the download's Import Check result, read-only (`activity.importCheck`: the plan a Force Search press on the
  title would follow, as if the `import_check` remedy were on): "Ready to import", "Needs staff" and so on, with the
  check's own reason. Nothing is written.

Both mutations are gated by `activityActionProcedure(action)`: authed AND (admin OR the caller's role
holds the `role_activity_action_grants` row for that action). Each co-writes a `permission_audit` row
(`activity_retry_import` / `activity_force_search`) in the same transaction as it stamps the failure's
`lastActionAt`/`lastActionBy` (CLAUDE.md hard rule 6 — the `recordManualSearch` precedent), and the LL
write fires AFTER commit (the fix-flow discipline — external calls stay out of the transaction). A
non-actor calling either mutation gets `FORBIDDEN` (server-authoritative, not a client hide).

## D-07 — the failure ledger + the `activity-scan` sync mode (ADR-059)

`activity_import_failures` (migration 0048) holds one row per OPEN failure: `source`, `kind`,
`sourceRef` (the LL bookId + format / SAB nzo_id), `failureKind`, `failureReason`, `title`, the first-
and last-seen stamps, the `notifiedAt` (outbox dedupe), and the action audit stamps. The `activity-scan`
sync mode (a `frontend` CronJob, no `sync_runs` row) runs `evaluateActivityFailures`: it polls the
books sources, computes the current open-failure set (the D-02/Q-02 stage machine), and in ONE
transaction upserts the ledger AND — for each NEWLY-seen failure — enqueues one
`activity_import_failed` outbox row (same-tx; first-sight-of-a-failure pages once; a cleared failure is
closed). NO push per in-flight event (owner ruling — in-app only for now); the outbox feeds the future
admin digest (PLAN-035 channel, post-SMTP).

_Superseded in part by **D-07a** (2026-09-23): the scan enqueues nothing, and `notifiedAt` is retired._

## D-07a — Amendment 2026-09-23: per-event outbox rows retired, digest-only (issue #556, ADR-090)

D-07 said the scan enqueues an `activity_import_failed` outbox row for each newly seen failure, with
"NO push per in-flight event" and the row feeding the future digest. The code did not match the second
half. The row went out on the default `pushover` channel, and `renderOutboxMessage` had no case for it,
so the drainer would have pushed every one as "Trash batch update". The digest, when it shipped (the
DESIGN-031 amendment, 2026-07-15), reads the OPEN ledger rows directly, so nothing ever consumed the
per-failure rows. `activity-scan` was never scheduled, so none was ever sent.

From this amendment:

- **Digest-only.** `evaluateActivityFailures` writes the ledger and nothing else: it opens (inserts or
  re-opens), refreshes, and closes rows in one transaction. The only notification of an import failure is
  the nightly `failure-digest` email (R-198), which lists every OPEN row. In-app nothing changes: the
  Activity **Failed** chip, the failure detail page and its actions.
- **`notifiedAt` is retired.** It was the enqueue's dedupe stamp. Nothing writes or reads it any more,
  and every row written since carries null. The column stays, with no destructive migration for a dead
  nullable column (ADR-090 C-05).
- **`activity_import_failed` is unused.** No writer enqueues it; the value stays in
  `NOTIFY_OUTBOX_EVENT_TYPES` only for CHECK parity.
- **The Pushover renderer has no generic fallback.** An event type with no Pushover case renders `null`,
  and the drainer fails that row instead of sending it (DESIGN-015 D-09). No event type can go
  out as a Trash message again.
- **Re-open semantics are unchanged.** A recurring failure re-opens its own row: `first_seen_at`
  restarts and the last action clears, so the badge re-arms. The run log's `opened` counts new plus
  re-opened rows; the report no longer has an `enqueued` field.

## D-08 — the fan-out recipe (for the *arr + Kapowarr follow-up agents)

A new source family plugs in WITHOUT touching the contract, the card, the tab, the chips, or the
detail page:

1. Implement `ActivitySourceAdapter.list(): Promise<ActivityItem[]>` for the source (read the *arr
   `queue`/`manualimport` or Kapowarr `queue`/`tasks`, normalize to `ActivityItem` — the pure
   `buildBooksActivity` normalizer in `@hnet/domain/activity/books-adapter.ts` is the template).
2. Set each item's `section`/`wall` so the gating + the wall-badge join work; set `stage`/`progress`/
   `failureKind`/`failureReason`/`actions` per the same stage vocabulary.
3. Register the adapter in the `activity.list` aggregator's source list and in the `activity-scan`
   mode's failure poll.
4. Add the source's confined action write (retry-import / force-research) behind
   `activityActionProcedure` if it has actionable failures.
5. Extend the adapter fixtures + role-gating tests; add a gallery entry if the source needs a new
   badge state. The card, tab, chips, and detail page require NO change — they are contract-shaped.

### D-08 amendment — the *arr adapter (Radarr / Sonarr / Lidarr), PLAN-048 slice 2 (2026-07-14)

The first fan-out adapter landed (`@hnet/domain/activity/arr-adapter.ts`, pure `buildArrActivity`), filling
the contract with NO change to the card, tab, chips, or detail page (the recipe held). Coverage per *arr:

- **Source family:** one `arr` family across all three instances (the failure ledger `source`); the item
  `id` encodes the instance + fix target — `arr:radarr:<movieId>`, `arr:sonarr:<seriesId>:<episodeId>`,
  `arr:lidarr:<artistId>:<albumId>` — so the wall-badge join (parent id), the ledger `source_ref`, and the
  per-kind Force-Search dispatch all read one stable ref. `section` is always **null** (movies/tv/music are
  the ungated universal walls — D-01), so *arr items show for EVERY authed viewer; the aggregator + the
  `activity.list` resolver add the *arr adapter unconditionally (books stays section-gated).
- **Stages** (from the `queue` `status` + `trackedDownloadState`/`trackedDownloadStatus`): `downloading`
  (progress = `(size − sizeleft)/size`), `importing` (`importPending`/`importing` or a completed download),
  and `completed` (a recent import read from `history`, within a 15-min horizon — deduped against the live
  queue). **Failure classes:** `import_blocked` (`trackedDownloadState: importBlocked`/`importFailed`, or a
  completed download the importer flagged — the *arr "manual import required", reason from `statusMessages`/
  `errorMessage`) and `download_failed` (`failed`/`failedPending`). Read-only otherwise — no new `@hnet/arr`
  read was needed (the existing `getQueue`/`getHistory` sufficed).
- **Actions (R2):** `retry_import` → the confined `@hnet/arr/write` `ProcessMonitoredDownloads` command (the
  `forceProcess` analog — estate-wide completed-download re-import); `force_research` → the existing
  per-kind Force-Search commands (`MoviesSearch` / `EpisodeSearch` / `AlbumSearch`, PLAN-015 machinery). Both
  dispatch off the parsed ref, audited same-tx + fired after commit, exactly like the books writes. A blocked
  import offers both; a dead download offers re-search only.

### D-08 amendment — the Kapowarr adapter (comics), PLAN-048 slice 3 (2026-07-14)

The final fan-out adapter landed (`@hnet/domain/activity/kapowarr-adapter.ts`, pure `buildKapowarrActivity`),
filling the contract with NO change to the card, tab, chips, or detail page (the recipe held a third time).
Coverage:

- **Source family:** `kapowarr`; the item `id` is `kapowarr:<volumeId>` — the SAME volume id the comics-wall
  posters carry, so the wall-badge join, the ledger `source_ref`, and the force-search dispatch all read one
  stable ref. **`section: 'books'`** — comics ride the BOOKS section gate today (D-01: the comic wall sits
  under the books section). This is a deliberate reuse of the existing `'books'` section value, **NOT** a
  widening of the `ActivitySection` union (`kind: 'comic'` / `wall: 'comics'` already existed in the
  contract). Consequence: the aggregator + `activity.list` build the Kapowarr adapter only when the viewer
  can see books — a member sees no comics. **Flagged for the owner** (see Q-03): if comics later earn their
  own section/gate, the adapter flips one `section` value + the `activity.list` push condition; nothing else.
- **Stages** (from Kapowarr's own `DownloadState`): `downloading` (`queued`/`paused`/`downloading`/`seeding`,
  progress = the queue `progress` float), `importing` (`importing`), `completed` (a recent successful
  `GET /api/activity/history` landing within a 15-min horizon, deduped against the live queue), and
  `searching` (a monitored + wanted volume backed by an ACTIVE search task — a per-volume `auto_search`'s
  `volume_id`, or a global `search_all` with `volume_id: null` — only what `GET /api/system/tasks` actually
  shows; never a fabricated search). **Failure classes:** ONLY `download_failed` (`status: 'failed'`).
  `canceled`/`shutdown` are skipped (user/app-stopped, not a strand). **`import_blocked` is NOT produced** —
  Kapowarr has no *arr-style manual-import queue (it auto-imports; a post-process/move failure also surfaces
  as `failed`), so there is no honest signal to distinguish it. Three READ endpoints were added to
  `@hnet/kapowarr/read` (queue/history/tasks) — all READ-ONLY; Kapowarr's own GetComics DDL sources, never
  MAM/qB/Prowlarr.
- **Actions (R2):** `force_research` → the confined PLAN-046 `searchVolume` (`auto_search`) write — the SAME
  surface `runComicVolumeSearch` fires; dispatched off the parsed `kapowarr:<volumeId>` ref, audited same-tx +
  fired after commit. **`retry_import` is ABSENT for comics** (documented, not faked): Kapowarr exposes no
  retry-import surface, and a comic only ever fails as `download_failed` (which offers re-search only anyway).
  A comic `retry_import` reaching the resolver is an honest no-op (it audits but fires nothing).

### D-08 amendment — the *arr adapter reads each WHOLE queue (D-08c, 2026-09-23, issue #556)

The *arr adapter read each queue with `getQueue()`: one unfiltered page of 200 records. That read is
sized for the per-parent filter of the Fix progress poll (DESIGN-005 D-20). Sonarr's queue reached 212
items, so every scan dropped a tail. The *arr's default queue order is not stable between reads, so a
different tail dropped each run, and those failures flapped between open and closed. The adapter now
reads `getQueueAll()`, the ADR-083 janitor's whole-queue read: 250 records a page until `totalRecords`.
A failed page fails the whole *arr read, so the scan leaves the *arr source unreconciled instead of
closing failures on a partial read. The live `activity.list` read uses the same adapter, so the Activity
tab shows the whole queue too. `@hnet/arr`'s single-page `getQueue` now requires its parent id, so the
truncating unfiltered call cannot be written again.

### D-11 — the books adapter reads `getHistory`, not `getWanted` (2026-09-29, issue #615)

**The defect.** The books adapter read LazyLibrarian's `cmd=getWanted` and parsed it as a grab table
(`NZBtitle`, `DownloadID`, `AuxInfo`, `NZBdate`). It is not one. `getWanted` is the **book list filtered to
`Status: Wanted`**: one row per book (`BookID`, `BookName`, `Status`, `AudioStatus`, `BookAdded`, ...).
Live on 2026-09-29 it held 211 rows, all Wanted. So no Snatched, Failed or Processed row ever reached
the adapter: `activity_import_failures` had 0 `books` rows while 10 usenet audiobooks and 2 torrents sat
snatched and never imported, and every wanted book rendered as an "Untitled" Searching tile. The e2e stub
served the same wrong shape, so the tests passed against a payload the real service never returns.

**The real shapes** (read-only GETs of the live service; fixtures in `packages/lazylibrarian/__tests__/fixtures/`):

- `getHistory` is the snatch log, **one row per grab attempt, never pruned** (8,508 rows: Failed 4,511,
  Processed 3,283, Seeding 702, Snatched 12). Keys: `BookID`, `NZBtitle`, `NZBdate` (`YYYY-MM-DD HH:MM:SS`,
  LL-local), `NZBurl`, `NZBmode`, `Source` (`SABNZBD` / `QBITTORRENT` / `DIRECT` / null), `DownloadID` (SAB
  `nzo_id` / torrent hash / null), `AuxInfo` (`eBook` / `AudioBook` / null), `Status`, `DLResult`,
  `Completed` (unix epoch seconds, `0` while unfinished).
- `NZBurl` carries the indexer `apikey`, and a Failed row's `DLResult` can embed the same URL inside an
  HTML anchor ("Failed to send nzb to @ <a href=...apikey=...>SABNZBD</a>"). The read client never reads
  `NZBurl` and sanitises `DLResult` (markup stripped, key-shaped params redacted, 300 chars) before it can
  reach `failureReason`, the failure ledger or the UI.

**The semantics.** `getHistory` is a log, so the normalizer first reduces it to the **latest grab per
(book, format)** (newest `NZBdate`; on a tie the later row wins), dropping LL's own `Duplicate NZB`
rejections first (SAB dupe mode Fail; the earlier attempt decides the state). Then:

| latest row | stage |
|---|---|
| `Snatched` + SAB queue slot | `downloading` (SAB %) |
| `Snatched` + SAB history `Failed` | `failed` / `download_failed` |
| `Snatched` + SAB history `Completed`, or a SAB grab SAB no longer reports | `importing` while fresh, `failed` / `stranded_import` once the finish time is past the horizon (30 min) |
| `Snatched`, torrent / direct | `downloading` (no percentage) until LL records a `Completed` time, then `importing`; never a fabricated failure |
| `Failed`, no copy ever landed, within 7 days | `failed`: `download_failed` when the text says nothing was downloaded (send / fetch / abort / repair / reject), else `postprocess_failed` |
| `Processed` / `Seeding`, inside the 15-minute horizon | `completed` |
| a wanted book with no live or fresh-failed grab | `searching`, one tile per wanted format (`getWanted`, `Status` / `AudioStatus`) |

The **finish time** for a Snatched grab is LL's own `Completed` epoch when set, else `NZBdate`. That is
the timestamp that decides "stale", so a slow download is not a strand.

**Why two windows.** LL's history is never pruned, so 4.5k historical Failed rows are not 4.5k incidents.
A Failed grab shows for 7 days (`DEFAULT_BOOKS_FAILED_WINDOW_MS`) and only when no copy of that book and
format ever landed; then the book returns to `searching` while it is still wanted. A Snatched strand does
not age out: it stays until it is imported or re-searched.

**Issue #562 (books leg) is closed by this.** SAB history is a bounded, purgeable window, and 9 of the 10
live stranded usenet grabs were in neither SAB's queue nor its 16k-slot history (SAB's
`mode=history&nzo_ids=` also returns nothing once a job archives, OPS-013 §11.3, so a targeted lookup would
not have found them either). LL's own `Completed` epoch is the signal that survives, so a usenet grab SAB
no longer reports is judged stranded from it instead of reading `importing` forever. The *arr half of the
family is unaffected.

**Cost.** `getHistory` takes no filter and returns the whole log (about 8.5 MB live), once per
`activity.list` / `activity-scan` read, next to the SAB reads. It shares LL's 30 s timeout and 3 retries.
If that ever bites, the answer is a cheaper LL-side view, not a truncated read of a log whose newest rows
matter.

## D-09 — click-through EVERYWHERE (owner ruling 2026-07-14 — "I can't click on anything in Activity")

Every Activity tile navigates — not just failures. The aggregator (`resolveActivityHrefs`, the seam that
holds DB access; the pure per-source adapters stay I/O-free) fills each item's `href`:

| Item | Target | Join |
|---|---|---|
| `failed` (any source) | the failure detail `/library/activity/<rowId>` | the open failure ledger (`source`,`sourceRef`) |
| non-failed *arr | its LEDGER detail `/library/<mediaItemId>` | `media_items` by `(arr_kind, arr_item_id)` |
| non-failed book / audiobook want | its Wanted detail `/library/books/wanted/<requestId>` | `book_requests` by `ll_book_id` |
| non-failed comic want | its Wanted detail | `book_requests` by `kapowarr_volume_id` |

Every link carries `?from=activity` so the detail page's Back returns to the Activity tab (`activity` is a new
closed-dictionary key in `lib/back-link.ts` — never a raw URL). A JOIN MISS (an in-flight item the ledger/
request tables don't yet know — a brand-new grab not yet synced) leaves `href` null: an inert tile, the honest
fallback, never a broken link. The whole card face is the click target (the #264 precedent — no nested buttons
on faces); D-19 push semantics apply, so Back restores the Activity tab AND its filters — which now live in the
URL (`?stage=` / `?kind=` repeated params) precisely so a soft nav + Back rehydrates them. The downstream
operator deep link stays Admin-only and secondary (the failure detail only).

## D-10 — LIVE progress, the Fix feel (owner ruling — "see it progressing like when we click Fix")

The reactivity is measured against the PLAN-015 Fix / Force-Search feedback idiom (the named reference: fired →
downstream state poll → reactive chip in a reserved slot). Four mechanics bring that feel to Activity, all
recolor/refill-in-place (ADR-015, zero reflow):

- **Adaptive poll cadence.** `activity.list` polls at **2.5 s while ANY item is `downloading`** (the % must
  visibly tick) and **5 s otherwise** — `activityPollIntervalMs({ hasDownloading })`, mirroring the Fix
  dialog's `FAST_POLL_MS`/`SLOW_POLL_MS`. #278's `placeholderData` holds the grid across every refetch (no
  re-skeleton).
- **The in-flight badge PROGRESSES in place.** The shared caption badge (`activityStageBadge`) gained two
  typed, optional cues on `PosterBadge` — a **pulsing status dot** (the non-terminal "alive" cue) and a
  **filling mini-meter** (`progressPct`) — so a `downloading` tile reads exactly like the Fix `PhaseChip`. This
  is a **typed-prop + gallery** extension of the ADR-058 badge, NOT a new anatomy slot or a fork (still ONE
  badge row ≤ MAX_CARD_BADGES; the drift gate asserts the meter/pulse render). Because the ActivityCard keys by
  the stable item id, the poll re-renders the SAME DOM node — the meter width transitions, the label swaps in
  place; nothing remounts (asserted by the e2e "same DOM node" test).
- **A landing is SEEN.** The server keeps a `completed` item for its 15-min horizon, so it never vanishes
  between polls; when an item JUST transitions to `completed` the tile flashes a one-shot accent ring
  (`data-just-completed`) before it ages out.
- **The detail pages move too (D-10 live read).** A new lean `activity.itemStatus` procedure returns ONE item's
  live stage (building ONLY the source family its ref names — never the whole fan-out, and skipping the href
  joins). The **failure detail** and the **Wanted detail per-format rows** poll it after a retry/re-search fires
  and render a reserved-slot `PhaseChip` that walks the stage (failed → searching → downloading % → importing →
  done) — the exact Fix experience. The Wanted detail also polls `books.wantedDetail` while visible so a status
  reconcile appears without a reload.

The wall in-flight badge (D-03) is now WIRED for the books walls: `books.wanted` exposes each want's
`ll_book_id` / `kapowarr_volume_id`, and the books browser reads ONE `activity.wallStages` per wall view
(enabled only when the wall has wanted tiles — cheap) and passes `inFlightFor(wall, joinKey)` to each wanted
card, which then wears (and updates) the live stage badge.

## Decisions log

| ID | Decision |
|----|----------|
| D-01 | Activity is an always-on Library sub-tab (My Fixes precedent); the LIST resolver does the per-section gating, so the tab needs no section id. |
| D-02 | Stage + kind chips mirror the Helpdesk multi-select chips with server-computed counts; kind chips are populated-only; Failed is the loud danger chip. |
| D-03 | The wall in-flight signal is a typed `inFlight` prop on MediaCard/BookCard rendered as the leading badge in the existing ≤3 row — no new poster anatomy (ADR-058 stands). |
| D-04 | The failure detail page copies the #264 wanted-detail idiom (server gate + `?from=`, BackLink, `.card.detail-head`, reserved action slots). |
| D-05 | `ActivityCard` is a new BaseCard family member (typed variant + gallery + spec), never a fork. |
| D-06 | Actions are `activityActionProcedure(action)`-gated (admin OR grant), audited same-tx, LL write after commit; non-actors get FORBIDDEN. |
| D-07 | Failures persist in `activity_import_failures`; `activity-scan` upserts + enqueues the outbox same-tx; no per-event push. |
| D-07a | Per-event outbox rows RETIRED (ADR-090, issue #556, 2026-09-23): `activity-scan` writes only the ledger; the nightly `failure-digest` is the one failure notification; `notifiedAt` retired (column kept, no destructive migration); `activity_import_failed` unused (kept for CHECK parity); the Pushover renderer has no fallback, so an unrenderable row is failed, never sent. |
| D-08 | The fan-out recipe: new adapters fill the contract; the card/tab/chips/detail are source-agnostic. |
| D-08a | *arr adapter (Radarr/Sonarr/Lidarr) shipped (PLAN-048 slice 2): `source: 'arr'`, `section: null` (universal), `id` encodes instance + fix target; stages downloading/importing/completed + failures import_blocked/download_failed; retry = confined `ProcessMonitoredDownloads`, re-search = the existing per-kind Force-Search. No card/tab/chip/detail change. |
| D-08b | Kapowarr (comics) adapter shipped (PLAN-048 slice 3): `source: 'kapowarr'`, `id` = `kapowarr:<volumeId>`, `kind: 'comic'` / `wall: 'comics'`, **`section: 'books'`** (comics ride the books gate — reused value, contract union NOT widened; flagged Q-03). Stages searching/downloading/importing/completed; failure class ONLY `download_failed` (no manual-import queue ⇒ `import_blocked` not detectable). Action: `force_research` → confined `searchVolume` (`auto_search`); **`retry_import` absent** (Kapowarr has no retry-import surface — honest no-op). No card/tab/chip/detail change. |
| D-08c | The *arr adapter reads each WHOLE queue (`getQueueAll`, paged to `totalRecords`); the single 200-record page dropped Sonarr's tail and made those failures flap (issue #556). `@hnet/arr` `getQueue` now requires its parent id. |
| D-09 | Click-through EVERYWHERE (owner ruling): the aggregator fills `href` for every item — failed → failure detail; non-failed *arr → ledger detail (`media_items` join); book/comic want → Wanted detail (`book_requests` join); all `?from=activity` (new back-link key). Join miss → inert (honest). Whole-face target (#264); the Activity stage/kind filters moved to the URL so Back restores the tab AND its filters. |
| D-10 | LIVE progress, the Fix feel: adaptive `activity.list` poll (2.5 s while any item downloads, else 5 s); the shared in-flight badge gained typed `pulse` + `progressPct` cues (a pulsing dot + filling mini-meter — the Fix `PhaseChip` vocabulary, a typed-prop+gallery ADR-058 extension, NOT a new slot); a just-landed tile flashes a one-shot accent before aging out; the failure + Wanted detail poll a lean new `activity.itemStatus` after a fire and render a reserved-slot stage chip that walks failed → … → done; the books walls now consume `activity.wallStages` (`books.wanted` exposes the join keys). Same DOM node updates in place (no remount). |
| D-11 | The books adapter reads LazyLibrarian `getHistory` (the grab log), not `getWanted` (the Wanted book list): latest grab per (book, format), `Duplicate NZB` dropped, Failed shown for 7 days and only if no copy landed, Snatched strands never age out, LL's `Completed` epoch is the finish time (closes #562 for books), `DLResult` sanitised (it embeds the indexer apikey). `getWanted` now only feeds `searching`, from the real book shape. Stub fixed to the real shapes (issue #615). |

## Open questions

- Q-01: the client poll interval + in-process cache TTL (seconds) are tuned live once the *arr adapter
  lands and real queue volume is observed — a constant, not a schema decision.
- Q-02: the `stranded_import` staleness horizon (how long `Snatched` + SAB-Completed before it's
  called failed) starts at a conservative constant; owner may tune after the first real strand.
- Q-03 (**owner decision — comics section gate**): the Kapowarr adapter (D-08b) tags comics `section: 'books'`
  so they inherit the books gate today (comics have no independent section). If the owner later wants comics
  gated separately (their own read/act level, distinct from books), add a `'comics'` value to the
  `ActivitySection` union, flip the adapter's one `section` field, and add a `visibleSections.includes('comics')`
  push in `activity.list` — no card/tab/chip/detail change. Until then, a viewer who cannot see books also
  cannot see comics activity. Left as-is pending the owner's ruling.
