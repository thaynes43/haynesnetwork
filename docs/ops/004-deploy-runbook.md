# OPS-004: Deploy runbook — merged PR to live staging

- **Status:** Accepted (reflects the pipeline live as of v0.4.0, 2026-07-05; image-publish flow updated per #37)
- **Implements:** ADR-006 (single GHCR image + Flux), ADR-009 (CI + release-please)
- **Sibling repo:** `haynes-ops` at `kubernetes/main/apps/frontend/haynesnetwork/`
  (cluster context `haynes-ops`)

The end-to-end path from a merged PR to the running staging deployment. There is **one
manual step** — bumping the image tag in `haynes-ops` — because this cluster runs **no
Flux image automation**. Everything else is automated. Secret *values* never appear here;
this documents field contracts only (CLAUDE.md rule 7).

## 0. Topology at a glance

| Thing | Where |
|-------|-------|
| Source repo | this repo, `main` (branch-protected, squash-only — PLAN-001) |
| Image | `ghcr.io/thaynes43/haynesnetwork`, pushed **and keyless-cosign-signed** in-run by release-please on `release_created` (#37; signing ADR-020 / OPS-006) |
| Deploy manifests | `haynes-ops/kubernetes/main/apps/frontend/haynesnetwork/` |
| Live image tag | `app/helmrelease.yaml` → `controllers.main.initContainers.migrate.image.tag` (anchor `&mainImage`, currently **`v0.4.0`**) |
| Staging URL | `https://haynesnetwork.haynesops.com` (traefik-internal, LAN-only) |
| Namespace | `frontend` |

## 1. Merge → tag (automated, in this repo)

1. **PR merges to `main`.** The four required checks (`lint-and-typecheck`, `test`,
   `build`, `e2e-gate`) must be green; squash-merge only (ADR-009). `e2e-gate` passes at once unless the
   PR touches the book pipeline (or is the release PR), when it mirrors the Playwright suite (ADR-100). A PR
   that changes no code skips `lint-and-typecheck`, `test` and `build`; a skipped check satisfies protection
   (ADR-102). Nothing runs on the push to `main`.
2. **release-please opens/updates a release PR** (`.github/workflows/release-please.yml`)
   by parsing conventional commits since the last tag. It maintains `CHANGELOG.md`, bumps
   the version in `.release-please-manifest.json` (`bump-minor-pre-major` — `feat:` → minor,
   `fix:` → patch pre-1.0), and titles itself `chore(main): release X.Y.Z`. A commit that touches only
   `.agents/` and `docs/` is skipped (`exclude-paths`, ADR-102): `.dockerignore` keeps both out of the image,
   so it would release an identical image.
3. **Merge the release PR.** That squash-merge tags **`vX.Y.Z`** on `main` and publishes a
   GitHub Release. `include-component-in-tag: false`, so the tag is a bare `v*`.
4. **release-please publishes the image IN THAT SAME RUN** (`.github/workflows/release-please.yml`,
   steps gated on `release_created`): it builds + pushes `ghcr.io/thaynes43/haynesnetwork:vX.Y.Z`
   **and** `:latest` with `GITHUB_TOKEN` (`packages:write`) — automatically, no PAT, no re-push
   (#37, commit `4aefdd6`). `ci.yml`'s `build-image` job is **validation/build-only everywhere**
   (`IMAGE_PUSH: 'false'`) and never publishes.
5. **release-please then keyless-cosign-SIGNS the image** in that same run (ADR-020, added by
   PLAN-007): the workflow's `permissions` block carries `id-token: write`, so after the
   `docker/build-push-action` push (now `id: build`) it runs `sigstore/cosign-installer@v3`,
   `cosign sign --yes …@${{ steps.build.outputs.digest }}` (**by digest** — covers `:vX.Y.Z`
   and `:latest`), then a `cosign verify` **gate** asserting our workflow's OIDC identity. A
   verify failure **fails the release job** — an unsignable release is loud, not silent. No
   secret: keyless mints an ephemeral Fulcio cert from the runner's OIDC token; the signature +
   cert land in the public Rekor log. Full operator detail (verify invocation, Kyverno coupling,
   Audit→Enforce switch) is in **OPS-006**.

### 1a. Publishing is automatic since #37 (no PAT, no re-push)

The image publishes with **no operator action**. Because the build/push runs INSIDE the
release-please job (not a separate tag/release-triggered workflow), the "Actions don't trigger
Actions" restriction on `GITHUB_TOKEN` doesn't apply, so `GITHUB_TOKEN` (`packages:write`) pushes
to GHCR directly. There is **no `RELEASE_PLEASE_PAT`** and **no tag re-push** — the old re-push
fallback is dead (`ci.yml`'s tag build is `IMAGE_PUSH=false` and will not push).

If the image is somehow missing (e.g. the in-job publish step failed), **re-run the release-please
workflow run** — do NOT re-push the tag:

  ```bash
  gh run rerun <release-please-run-id>   # re-runs the in-job build + push
  ```

### 1b. Deploy gate: BOTH artifacts readable in GHCR (2026-07-14, hardened same day)

Two distinct failures produced kyverno `no signatures found` denials on 2026-07-14:

1. **v0.50.1 — the propagation race:** the image **manifest** appears in GHCR seconds before its
   **cosign signature** (a separate OCI artifact under the `sha256-<digest>.sig` tag). Deploying
   the moment the manifest returns 200 races the signature read.
2. **v0.52.0 — the no-op success:** a workflow-conclusion gate is SPOOFABLE — a release-please
   run that tags nothing (see 1c) still reports `completed/success`, so "workflow succeeded"
   deployed an image that **did not exist**.

**The gate that survives both — verify the artifact PAIR directly:**

  ```bash
  TOK=$(curl -s "https://ghcr.io/token?scope=repository:thaynes43/haynesnetwork:pull" \
    | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
  DIG=$(curl -sI -H "Authorization: Bearer $TOK" \
    -H "Accept: application/vnd.oci.image.index.v1+json" \
    "https://ghcr.io/v2/thaynes43/haynesnetwork/manifests/vX.Y.Z" \
    | tr -d '\r' | awk 'tolower($1)=="docker-content-digest:" {print $2}')
  # BOTH must be HTTP 200 before touching haynes-ops:
  #   manifests/vX.Y.Z            (the image)
  #   manifests/${DIG/:/-}.sig    (its cosign signature, digest-pinned)
  # GOTCHA (v0.79.0 driver): the .sig manifest is application/vnd.oci.image.manifest.v1+json —
  # request it with THAT Accept header (or none). Reusing the index-only Accept header above
  # yields a spurious 404 on a perfectly good signature.
  ```

If a deploy stalls on `no signatures found` anyway: run the artifact-pair check FIRST (a 404
manifest means the release never built — fix per 1c, don't retry the cluster); if both are 200,
`flux reconcile helmrelease haynesnetwork -n frontend --force` clears the stall. The HelmRelease
also now carries `upgrade.remediation.retries: 10` (haynes-ops `4789da14`) so pure propagation
transients self-heal without operator action.

### 1c. Release-PR "dance" guardrails (2026-07-14 — the label-strip incident)

The release workflow uses the haynes-dev-bot App token, so release PRs normally trigger CI
automatically. Check the current head's runs first and leave queued or running checks alone.
Use close/reopen only when the release workflow has finished and current-head checks are
missing or require approval. Reopening a PR whose checks are running cancels those runs and
starts replacements, as observed for v0.110.4 on 2026-10-08. Two older hazards still apply:

- **Never dance while a release-please run is in flight.** Closing a release PR mid-run collided
  with the run and left the replacement PR (#270) with **no labels** — release-please tags
  releases by scanning merged PRs labeled `autorelease: pending`, so the merge produced NO tag,
  NO release, NO image (the v0.52.0 no-op). Check
  `gh run list --workflow=release-please.yml --limit 1 --json status` is `completed` first.
- **After any dance, verify the label survived:**
  `gh pr view <n> --json labels` must include `autorelease: pending`. If it's missing, re-add it
  (`gh pr edit <n> --add-label "autorelease: pending"`) — works even post-merge: re-add, then
  `gh run rerun <last-release-please-run-id>` makes release-please find the merged PR and tag it.
- A dance that triggers NO checks (reopen event silently dropped — seen once) is fixed by a
  second close/reopen; verify checks actually went `pending` before arming auto-merge.

Confirm the image exists **and is signed** before touching `haynes-ops`:

```bash
gh api /users/thaynes43/packages/container/haynesnetwork/versions \
  --jq '.[].metadata.container.tags[]' | grep vX.Y.Z
# or: docker manifest inspect ghcr.io/thaynes43/haynesnetwork:vX.Y.Z >/dev/null && echo ok

# Signature exists + carries OUR workflow's keyless OIDC identity (ADR-020 / OPS-006):
cosign verify ghcr.io/thaynes43/haynesnetwork:vX.Y.Z \
  --certificate-identity-regexp '^https://github.com/thaynes43/haynesnetwork/\.github/workflows/' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

> Once the Kyverno `haynesnetwork` rule is flipped to **Enforce** (OPS-006), an unsigned tag on
> our own path is **denied at admission** — so a missing/failed signature here means the deploy
> in §2 will not roll. Fix the release (re-run the release-please run) before proceeding.

## 2. Roll the release live (the one manual step, in `haynes-ops`)

There is no Flux image-update automation watching GHCR. Rolling a new version = editing the
tag in the HelmRelease and committing to `haynes-ops`.

**The one-press Fix** (DESIGN-055 D-16 decision 15). A rollout to a **newer** image needs no check: it takes an open Fix run over, and the
engine stays on. Any other change that restarts these pods needs none either.

**The exception is a release whose notes say "one-press Fix: switch off first".** An image that exists can be installed by Renovate or by
anyone. So the engine goes off **before the release PR of that version is merged**, that is, before its image exists:

1. Start no new run, and **leave the engine on** until `fix-open` (without `--to`) ends with 3: no run is open. With the engine off a run that has exchanged
   its files never ends, so the wait would have no end.
2. `settings --fix-engine off`, then `fix-open` once more. It has to end with 0. With 2 a run was started in between: turn the engine on again and go back to step 1.
3. Merge the release PR, and roll out as below.
4. Turn the engine on again when no job and no pod of the older image is left.

Whoever writes such a change puts that line into the PR and into the release PR. A release PR that carries it is not merged with the engine on.

**Before a rollback**, ask about the image you are going to:

```bash
kubectl exec -n frontend deploy/haynesnetwork-main -c app -- tsx /sync/src/scripts/repair-guide.ts fix-open --to vX.Y.Z
```

Go on only when it ends with exit code 0.

**Back to v0.138.1 or older, no run may be open and the engine is off** for the change (OP1629). Start no new run, let the open ones end with the engine on or stop them (`fix-stop`), then `settings --fix-engine off`, and ask again. When no job of the newer image is left, turn the engine on again.

**Back to v0.138.3 or older, no run that uses the staging show may be open** (OP1646). Such an image does not know that path, and the database refuses it the run: nothing would work on it, and its
episode can have no file just then. Every other run it takes over. Switch the staging show off (`staging-show --switch off`), let the run end, and ask again. While such an image runs it lists the staging show like any other show (OPS-020 section 10).

**Back to v0.136.0 or older, turn the button off as well, and first** (`/admin/fixes`, "Fix an episode with one press"). Such an image does not know the button. It writes technical text into the
tickets of viewers' Fixes, which everybody with the Helpdesk reads, and ends a run that waits for its turn as not fixed. After the way forward again, turn the button on again.

| Going back to | It says |
| --- | --- |
| A release whose changelog, or that of an earlier one, has the change "a staging show" (OP1646) | 0, with the engine on and runs open |
| One before that, from "recognise another show of the same name" (OP1629) on | 0 as well, but 2 while a run that uses the staging show is open, and 3 while that show and the engine are both on |
| An older one | 2 while a run is open, and lists it: end that run first (OPS-020 section 1, step 2). 3 while the engine is on: turn it off and ask again. With v0.135 or later the engine can go on again afterwards. **With v0.134 or older leave it off for as long as that image runs**, also when the answer is 0 |
| One that is newer than the live image | 4. The live image cannot know. The release notes decide, as above |

When the live image does not know `--to` (before OP1614), use `fix-open` alone;
when it answers `unknown command`, `fix-show`, which lists the runs. An image without `fix-show` has no engine, so nothing can be open.

1. In `haynes-ops`, edit
   `kubernetes/main/apps/frontend/haynesnetwork/app/helmrelease.yaml`: change the single
   `tag:` under `controllers.main.initContainers.migrate.image` (the `&mainImage` anchor) —
   e.g. `v0.3.1` → `vX.Y.Z`. The `*mainImage` alias reuses it for the `app` container and
   **all** sync CronJobs, so one edit moves the whole frontend deployment.
   In the same commit, set the same tag on the owed-check runner,
   `kubernetes/main/apps/downloads/owed-checks/app/cronjob.yaml` (DESIGN-053 D-08: it runs the app image in
   another namespace, so the anchor cannot reach it), and on the Books Census,
   `kubernetes/main/apps/downloads/books-census/app/cronjob.yaml` (DESIGN-028 amendment 2026-10-06, same reason).
2. Commit and push a task branch, open a PR, wait for required checks and handle the completed
   Claude advisory review, then squash-merge it. Never push directly to `main`.
3. **Flux reconciles** (the `haynesnetwork` Kustomization polls every 30m; force it):

   ```bash
   flux reconcile source git haynes-ops -n flux-system
   # the haynesnetwork Kustomization lives in the FRONTEND namespace (not flux-system):
   flux reconcile kustomization haynesnetwork -n frontend --with-source
   ```

4. **Rollout order** (Flux + the bjw-s app-template enforce it): `init-db` initContainer
   (idempotent DB + role create via `postgres-init`) → `migrate` initContainer
   (`tsx /migrator/src/scripts/migrate.ts` — Drizzle migrations + idempotent `app_catalog`
   seed) → the `app` container. A failed migration blocks the new pod; the old pod keeps
   serving (ADR-006 C-02). Concurrent migrators are safe: `migrate.ts` serializes them with a
   session-level `pg_advisory_lock` (saga `haynesnetwork-ha` plan 01 / PLAN-062), so a cold
   multi-replica start or a simultaneous post-node-loss reschedule cannot race two migrators —
   losers block until the winner finishes, then no-op.

## 3. Verify

```bash
kubectl -n frontend get pods -l app.kubernetes.io/name=haynesnetwork -w
kubectl -n frontend rollout status deploy/haynesnetwork-main

# Migrations actually ran (initContainer name is `migrate`):
kubectl -n frontend logs deploy/haynesnetwork-main -c migrate

# App is healthy — the liveness/readiness/startup probe target:
kubectl -n frontend exec deploy/haynesnetwork-main -c app -- \
  curl -fsS localhost:3000/api/health
# externally: curl -fsS https://haynesnetwork.haynesops.com/api/health
```

Confirm the running image is the tag you set:

```bash
kubectl -n frontend get deploy/haynesnetwork-main \
  -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
```

**Book search, after any release that touches it** (DESIGN-056 D-10): run the live check in every web pod. It asks the
real Open Library and saves nothing. Each of its searches must say `"pass":true`. Green CI does not replace it.

```bash
for p in $(kubectl -n frontend get pods -o name | grep haynesnetwork-main); do
  kubectl -n frontend exec "$p" -c app -- tsx /sync/src/scripts/book-search-live.ts
done
```

**Sign-in return:** signed out, a deep link must answer with a redirect to `/login?next=<that page>`:
`curl -sI https://haynesnetwork.com/integrations/book-lists | grep -i ^location`.

**Owed checks:** a check this deploy leaves for later is a row in `.agents/owed-checks.yaml` (DESIGN-053 D-07),
added with the deploy record; not a lettered item in HANDOFF.

**MCP tool changes:** after a deploy that adds, removes or changes any MCP tool (its name, description or
parameters), reload Home Assistant's "Watch history" entry (OPS-015 §8: HA loads the tool list only at entry
setup) and have the owner refresh the ChatGPT connector and start a new chat (OPS-016 §7).

## 4. Image shape (what you deployed)

One multi-stage `node:22-alpine` image (repo `Dockerfile`) with `tsx` installed globally,
`tini` as PID 1, non-root `app` user, serving three subtrees off the same layers:

| Subtree | Command | Consumer |
|---------|---------|----------|
| `apps/web` (Next.js standalone) | `node apps/web/server.js` (default `CMD`) | the `app` container |
| `/migrator` (flattened `@hnet/db`) | `tsx /migrator/src/scripts/migrate.ts` | `migrate` initContainer |
| `/sync` (flattened `@hnet/sync` + its `@hnet/arr`/`@hnet/domain`/`@hnet/db` chain) | `tsx /sync/src/scripts/sync.ts --mode=…` | the two CronJobs |

**Sync CronJobs (live since v0.2.0, `restartPolicy: Never`, `backoffLimit: 1`,
`concurrencyPolicy: Forbid`):**

- `sync-incremental` — schedule `*/15 * * * *` (every 15 min), `--mode=incremental`
  (*arr history cursors + Seerr requests). **ADR-035:** both this and `sync-full` end with a
  skip-if-absent post-step that rebuilds the **Trash candidate snapshot** (`trash_candidates` —
  the walls'/Overview's read-model) from Maintainerr; it activates automatically because the
  CronJobs already receive `MAINTAINERR_API_KEY` via the shared secret (no manifest change), and
  a Maintainerr outage there never fails the sync run (`candidateRefreshError` in the job log).
- `sync-full` — schedule `30 4 * * *` (**04:30 daily**), `--mode=full` (full upsert +
  guarded tombstones).

They ship in `helmrelease.yaml` and move with the same `*mainImage` tag — no separate
rollout. Verify:

```bash
kubectl -n frontend get cronjobs
kubectl -n frontend logs -l app.kubernetes.io/name=haynesnetwork --tail=100 \
  --selector=batch.kubernetes.io/job-name  # last sync job's logs
```

## 5. 1Password secret contract

`app/externalsecret.yaml` (ClusterSecretStore `onepassword-connect`, `HaynesKube` vault)
renders the `haynesnetwork-secret` Secret that every container/initContainer mounts via
`envFrom`. It merges **four** 1Password sources. Field **labels must match exactly** —
ESO extracts by label.

| 1Password item | Fields consumed | Feeds |
|----------------|-----------------|-------|
| **`haynesnetwork`** | `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `BETTER_AUTH_SECRET`, `BOOTSTRAP_ADMIN_EMAILS`, `HAYNESNETWORK_POSTGRESQL__USER`, `HAYNESNETWORK_POSTGRESQL__PASSWORD` | app auth + `DATABASE_URL` + `postgres-init` role creation |
| **`cloudnative-pg`** | `POSTGRES_SUPER_PASS` | `INIT_POSTGRES_SUPER_PASS` (superuser for `postgres-init`) |
| **`media-stack`** | `SONARR_API_KEY`, `RADARR_API_KEY`, `SEERR_API_KEY` | @hnet/arr + sync (Phase 2) |
| **`lidarr`** | `LIDARR_API_KEY` | @hnet/arr + sync (Phase 2) |

Notes:

- `DATABASE_URL`, `BETTER_AUTH_URL`, and the `INIT_POSTGRES_*` vars are **templated** in the
  ExternalSecret, not stored — only the raw fields above live in 1Password. `BETTER_AUTH_URL`
  is hard-coded to `https://haynesnetwork.haynesops.com` for staging (flipped at cutover —
  OPS-005).
- **`LIDARR_API_KEY` key-name collision caveat:** Lidarr pre-dates the shared `media-stack`
  item, so its key lives in its own `lidarr` item and is fetched via an explicit
  `data.remoteRef` (`key: lidarr`, `property: LIDARR_API_KEY`) rather than the
  `dataFrom.extract` merge used for the other three. The three `media-stack` keys have unique
  `<APP>_API_KEY` names, so their `extract` merge is collision-safe; pulling `LIDARR_API_KEY`
  the same way would be fine too, but it simply is not in that item.
- The media keys are **not** in the `haynesnetwork` item — do not add them there.
- Creating/rotating a field is a 1Password action; ESO refreshes on its own interval, and
  `reloader.stakater.com/auto: "true"` restarts the pod when `haynesnetwork-secret` changes.
  The full local-vs-cluster env contract is `.env.example` / DESIGN-002 D-08 and DESIGN-005 D-18.

## 6. Branch-protection recovery (renamed required check)

Required status-check contexts must equal the CI **job keys** exactly
(`lint-and-typecheck`, `test`, `build` from `ci.yml`, and `e2e-gate` from `e2e.yml`). Rename a job
without updating branch protection and **every PR deadlocks** — the renamed check never reports under the old name
(ADR-009 C-05).

C-05 claims an "idempotent setup script kept in-repo." **That script does not exist** —
`scripts/` contains only `lint-css-hex.mjs`. Recover manually with the same `gh api` call
PLAN-001 used to apply protection (adjust `contexts` to the current job names):

```bash
gh api -X PUT repos/thaynes43/haynesnetwork/branches/main/protection \
  --input - <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": ["lint-and-typecheck", "test", "build", "e2e-gate"]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": null,
  "restrictions": null,
  "required_linear_history": true,
  "allow_force_pushes": false,
  "allow_deletions": false
}
JSON
```

`enforce_admins: true` means this applies to the owner too. To break glass (e.g. protection
is wedged and no PR can merge to fix `ci.yml`), temporarily `PATCH` `enforce_admins` off via
API, land the fix, then re-run the `PUT` above. Verify:

```bash
gh api repos/thaynes43/haynesnetwork/branches/main/protection \
  --jq '.required_status_checks.contexts'
```

## Related

- OPS-001 — Authentik provider of record (source of `OIDC_CLIENT_ID/SECRET`).
- OPS-005 — root-domain cutover (staging → public; the manifest swap + `BETTER_AUTH_URL` flip).
- OPS-006 — image signing runbook (keyless cosign, `cosign verify`, Kyverno Audit→Enforce).
- ADR-006 (deployment), ADR-009 (CI/release), ADR-020 (image signing), PLAN-001 (GATE A branch protection).
