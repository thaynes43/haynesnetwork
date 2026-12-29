# DESIGN-022: Metrics → AI usage sub-tab (Open WebUI)

- **Status:** Accepted
- **Last updated:** 2026-12-29 (D-06: Open WebUI 0.14.3 chat shape, OpenProject #1577)
- **Satisfies:** PRD-001 R-141, R-142, R-143; governed by ADR-044 (AI usage ingestion + level-gated
  attribution), ADR-037 (Metrics level model), ADR-015 (reflow-free interaction).

## Overview

A new **AI** sub-tab on the Metrics section surfaces Open WebUI (OWUI) usage. It reuses the
DESIGN-016..020 idioms wholesale (tile/group/table/sparkline, the `?tab=`-driven tablist, the bounded
poll, tokens-only styling). The data comes from an app-owned mirror (`ai_usage_chats`) that the
`ai-usage-sync` sync mode populates from OWUI's admin API — never a live cross-DB read (ADR-044 C-01).

The sub-tab is **level-shaped** (ADR-044 C-03): a `limited` viewer sees aggregate counts + trends only;
a `full`/admin viewer additionally sees the per-model and per-user detail.

## Detailed design

### D-01 — the mirror table (`ai_usage_chats`, migration 0035)

One row per OWUI chat, keyed by the OWUI chat id. Columns: `owui_user_id` + denormalized
`user_name`/`user_email`/`user_role` (admin-only surface), `title`, `models` (jsonb), `primary_model`,
`message_count`, `image_count`, `total_tokens`, `total_duration_ms`, `chat_created_at`,
`chat_updated_at`, `archived`, `synced_at`. Indexed on `chat_created_at` (trend bucketing) and
`owui_user_id` (per-user grouping). A rebuildable read-model (ADR-044 C-05) — the sole writer is the
`@hnet/domain` `syncAiUsage` single-writer; no per-row audit event.

### D-02 — the `ai-usage-sync` mode (@hnet/sync)

Mirrors the `smart-alerts` shape: not a per-source loop, writes no `sync_runs` row, returns an `aiUsage`
report. It polls the read-only OWUI client (`OPENWEBUI_URL` default = the in-cluster service DNS
`http://open-webui.ai.svc.cluster.local`; `OPENWEBUI_API_KEY` required), normalizes each chat, and hands
the snapshot to `syncAiUsage`, which UPSERTS the mirror. A CronJob in the haynesnetwork helmrelease runs
it on a bounded cadence. READ-ONLY against OWUI (ADR-044 C-04).

### D-03 — the OWUI endpoints + image-gen heuristic (ADR-044 C-01/C-02)

- `GET /api/v1/chats/all/db` → every chat: `{ id, user_id, title, created_at, updated_at, archived,
  chat:{ models, messages:[{ role, model?, timestamp, content, files?:[{type,url}], usage? }] } }`.
  `created_at`/`updated_at` are epoch seconds; assistant `usage` carries `total_tokens` +
  `total_duration` (ns). (2026-12-29: Open WebUI 0.14.3 no longer sends `messages`; which messages are
  read, in both versions, is D-06.)
- `GET /api/v1/users/` → `{ users:[{ id, name, email, role, … }] }` (a bare array is tolerated).
- **Image generation** = an assistant-role message file of `type === 'image'`. Only assistant files
  count, so user uploads (user-role files) never inflate the number. `total_duration_ms` = summed
  assistant `usage.total_duration` (ns → ms) — the "how long" grain.

### D-04 — the tRPC payload (`metrics.aiUsage`, level-gated)

Gated by the Metrics section visibility (`metricsProcedure`); input `{ range?: '7d'|'30d'|'90d'|'all' }`
(default `30d`). Shaped by `effectiveMetricsLevel`:

- **`limited`** → `{ level, range, since, syncedAt, totals:{ chats, imageGenerations, messages,
  activeUsers: null }, series:[{ day, chats, imageGenerations }] }`. NO `byModel`/`byUser` keys;
  `activeUsers` is null (no identity).
- **`full`/admin** → the same PLUS `byModel:[{ model, chats, imageGenerations, messages }]` and
  `byUser:[{ userId, name, email, role, chats, imageGenerations, messages, totalDurationMs, models,
  lastActivityAt }]`, and a populated `totals.activeUsers`. The per-user/model queries are issued ONLY on
  the full branch (`getAiUsage` returns early for limited) — the identity columns are never read into a
  limited response.

### D-05 — the UI (`apps/web/app/(app)/metrics/ai-tab.tsx`)

- A segmented **range control** (`7d / 30d / 90d / All time`) — `role="group"`, `aria-pressed`; the
  pressed button recolors, never relayouts (ADR-015). New CSS `.metrics-range*` (tokens only, no hex).
- **Stat tiles**: Chats, Image generations, Messages (both levels); Active users (full only — the tile is
  simply absent at limited because `activeUsers` is null).
- **Sparklines**: chats-per-day + image-generations-per-day (the fixed-geometry `metrics-spark` box,
  reused from DESIGN-019; only the polyline path changes on refresh).
- **Full-only tables**: "By model" and "By user" (the `metrics-apps-table` idiom). At limited, the By-user
  table is replaced by a muted note ("Per-user detail … is available to admins.").
- A `synced_at` freshness footnote. Bounded 60s poll, paused when the tab is hidden/inactive; dims in
  place via `placeholderData`.

### D-06 — the counted messages across Open WebUI 0.7.2 and 0.14.3 (2026-12-29, OpenProject #1577)

Open WebUI 0.14.3 (haynes-ops PR 5613) keeps messages in its own `chat_message` table. For
`GET /api/v1/chats/all/db` it rebuilds only `chat.history` from them, `{ currentId, messages:{ [id]:{ id,
parentId, role, model?, timestamp, content, files?, usage? } } }`, and no longer sends `chat.messages`.
0.7.2 sends both: `history.messages` holds every branch (answers regenerated away, edited questions and
their answers), `messages` only the current branch. Verified in the 0.14.3 source: routers `chats.py`
(`/all/db`), models `chats.py` (`_with_histories`), models `chat_messages.py` (the message shape), and
migration `5e7a2c9d4b13` (it moves every history message with its `parentId`, `files` and original `usage`,
and keeps `currentId`).

- **What counts is the current branch**, the conversation the person sees, as before: the `messages` list
  was only that branch, and nothing in ADR-044 or this design counts abandoned branches. The sync reads
  it from `history`: from `currentId` up through each `parentId` to the first message, first message
  first (the primary-model tie-break keeps the same order). So the counts of one and the same chat do not
  change when the field disappears.
- **Order of sources.** `history.messages` when it holds messages. If its `currentId` names no message, the
  `messages` list when the chat has one (0.7.2), else Open WebUI's own fallback, the newest leaf (its
  migration `9a1b2c3d4e5f`). The `<chatId>-` row prefix is accepted on either side of a lookup. A parent
  loop ends the walk; so does a parent missing from the map, where Open WebUI's own `createMessagesList`
  stops too, so 0.7.2's list holds the same partial branch. An empty `history.messages` is a chat with no
  messages, counted as zero, unless a `messages` list holds some.
- **Neither field present** (a shape this sync does not know), or an empty `history.messages` whose
  `currentId` still names a message (0.14.3 takes `currentId` from the chat row and the messages from its
  `chat_message` rows, so the rows are missing): the chat is left out of the upsert, so its stored row,
  counts included, stays as it was. It is an error for that chat: logged with its id and returned as
  `aiUsageChatErrors` in the run's report. A missing field is never written as zero. The whole row is
  kept, so its title, archived flag and attribution also wait for a readable poll, and a new chat in that
  state gets no row until then. If chats came back and none could be read, the run fails (`aiUsageError`,
  nonzero exit), so a further format change shows in the CronJob history.
- **A parity check on live 0.7.2 data.** While both fields are present, the sync also totals the `messages`
  list. A chat whose totals differ from its history branch is counted from history and reported:
  `aiUsageBranchMismatches` in the report, a warning with up to 20 chat ids in the log. Zero on the live
  instance before the upgrade shows the switch moves no numbers.
- Unchanged: the image-generation heuristic (D-03), the users read, the upsert (D-01), and no write to Open
  WebUI. Out of scope: rows of chats Open WebUI no longer lists (0.14.3 keeps shared copies in their own
  table, so they leave `/all/db`); the mirror never deleted rows and still does not.

## Alternatives considered

Per-message-grain rows (finer, but chat-message arrays are edited/regenerated in OWUI, making idempotent
incremental sync fragile) vs the chosen per-chat upsert (stable natural key, trivially idempotent). A
daily-rollup table (loses the per-user/per-model detail the admin view needs). Both rejected; the
per-chat mirror carries enough for both the aggregate trend and the admin attribution.

## Test strategy

- **Unit (domain)** — `syncAiUsage` upsert idempotency + attribution; `getAiUsage` level seam
  (limited omits `byUser`/`byModel`/`activeUsers`; full includes) + range windowing.
- **Unit (sync)** — the OWUI normalizer: the image-gen heuristic (assistant-only), ns→ms duration, model
  union/primary, tolerant users-endpoint shape, best-effort user degrade, api-key config error. D-06: the
  0.7.2 and 0.14.3 shapes give one chat the same counts, a branched chat counts only its current branch,
  an empty chat counts zero, a chat with neither field yields no row and an error, the fallbacks
  (`currentId` missing, prefixed, a parent loop) and the mismatch report
  (`packages/sync/__tests__/openwebui.test.ts`).
- **Mode (sync, Postgres)** — `ai-usage-sync` keeps a branched chat's stored counts across the switch from
  the 0.7.2 to the 0.14.3 shape, keeps the stored counts of a chat with neither field and reports it, and
  fails the run when no chat has one (`packages/sync/__tests__/ai-usage-sync-mode.test.ts`).
- **tRPC** — `metrics.aiUsage` returns full detail to an admin, aggregate-only to a limited member, and
  FORBIDDEN when the section is disabled (`packages/api/__tests__/metrics.test.ts`).
- **Migration** — `ai_usage_chats` columns/indexes + the `sync_runs.run_kind` CHECK relax.
- **e2e** — a stub OWUI usage API (mirrors the *arr stubs) + the `ai-usage-sync` seed; the AI tab renders
  real counts; screenshots at desktop + 390px (admin + member personas). Its chats use all three shapes
  (D-06): a bare list, 0.7.2 with an abandoned image answer that must not count, and 0.14.3.

## Open questions

| ID | Question | Resolution |
|----|----------|------------|
| Q-01 | Should the model breakdown be visible at `limited`? | No — the owner framed "for what (model)" as the admin detail; `limited` is counts + trend only (ADR-044 C-03). |
| Q-02 | Grafana deep-link on the AI tab? | Not added; N/A here. If ever added, admin-only per DESIGN-016 D-07. |
