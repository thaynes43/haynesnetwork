# syntax=docker/dockerfile:1.7

# -----------------------------------------------------------------------------
# Stage 1: install all workspace dependencies (frozen).
#   pnpm-workspace.yaml carries the allowBuilds list; embedded-postgres is a
#   test-utils dep (devDependency chain) and never reaches the runtime image.
# -----------------------------------------------------------------------------
FROM node:22-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /repo
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@11.9.0 --activate

# Copy lockfile + workspace manifests so the install layer caches well.
# EVERY workspace package.json must be listed here (DESIGN-049 D-01 / PLAN-068 S1): a package
# missing from this list is not a workspace member during `pnpm install --frozen-lockfile`, so its
# dependencies are never installed and the build stage fails only here — `build-image` is not a
# required check, so the gap would merge green and break the release. Keep it alphabetical.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages/api/package.json packages/api/package.json
COPY packages/arr/package.json packages/arr/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/authentik/package.json packages/authentik/package.json
COPY packages/books/package.json packages/books/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/domain/package.json packages/domain/package.json
COPY packages/downloads/package.json packages/downloads/package.json
COPY packages/goodreads/package.json packages/goodreads/package.json
COPY packages/openlibrary/package.json packages/openlibrary/package.json
COPY packages/haynesops/package.json packages/haynesops/package.json
COPY packages/kapowarr/package.json packages/kapowarr/package.json
COPY packages/lazylibrarian/package.json packages/lazylibrarian/package.json
COPY packages/libretto/package.json packages/libretto/package.json
COPY packages/mcp/package.json packages/mcp/package.json
COPY packages/metrics/package.json packages/metrics/package.json
COPY packages/oauth/package.json packages/oauth/package.json
COPY packages/openwebui/package.json packages/openwebui/package.json
COPY packages/plex/package.json packages/plex/package.json
COPY packages/redact/package.json packages/redact/package.json
COPY packages/sync/package.json packages/sync/package.json
COPY packages/test-utils/package.json packages/test-utils/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY packages/watch/package.json packages/watch/package.json

RUN pnpm install --frozen-lockfile

# -----------------------------------------------------------------------------
# Stage 2: build the Next.js standalone bundle.
# -----------------------------------------------------------------------------
FROM deps AS build
WORKDIR /repo
COPY tsconfig.base.json eslint.config.mjs ./
COPY apps ./apps
COPY packages ./packages
# apps/web has no public/ assets yet; standalone output does not create it, so
# make sure the runtime COPY below always has a source directory.
RUN mkdir -p apps/web/public
RUN pnpm --filter web build

# -----------------------------------------------------------------------------
# Stage 3: produce a self-contained migrator subtree (prod deps only).
#   `pnpm deploy` flattens @hnet/db + its prod deps (drizzle-orm, pg) into
#   /migrator-deploy with a real node_modules — no symlinks back into /repo.
# -----------------------------------------------------------------------------
FROM build AS migrator-deploy
WORKDIR /repo
RUN pnpm --filter @hnet/db deploy --legacy --prod /migrator-deploy

# -----------------------------------------------------------------------------
# Stage 3b: self-contained sync-runner subtree (DESIGN-005 D-14, same mechanism).
#   `pnpm deploy --legacy` flattens @hnet/sync AND its workspace-dep chain
#   (@hnet/arr, @hnet/domain, @hnet/db as real packed copies in node_modules —
#   Q-07 verified: the chain flattens; no fallback needed) plus prod deps
#   (drizzle-orm, pg, zod) into /sync-deploy. The CronJobs run
#   `tsx /sync/src/scripts/sync.ts --mode=full|incremental` against this image.
# -----------------------------------------------------------------------------
FROM build AS sync-deploy
WORKDIR /repo
RUN pnpm --filter @hnet/sync deploy --legacy --prod /sync-deploy

# -----------------------------------------------------------------------------
# Stage 4: minimal runtime image.
#   - Runs the Next.js standalone server by default.
#   - The init container in Kubernetes overrides the command to run
#     `tsx /migrator/src/scripts/migrate.ts` against the same image (ADR-006);
#     the sync CronJobs override it to `tsx /sync/src/scripts/sync.ts …`.
#   - tsx is a devDependency of @hnet/db (excluded from the prod deploy), so it
#     is installed globally here; pinned to the lockfile-resolved version.
# -----------------------------------------------------------------------------
FROM node:22-alpine AS runtime
RUN apk add --no-cache libc6-compat curl tini \
  && npm install -g tsx@4.22.5 \
  && npm cache clean --force
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# Next.js standalone runtime tree (server + traced workspace node_modules).
COPY --from=build /repo/apps/web/.next/standalone ./
# Static assets (public + .next/static are NOT auto-copied by standalone).
COPY --from=build /repo/apps/web/public ./apps/web/public
COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static

# Migrator subtree (used only by the init container).
COPY --from=migrator-deploy /migrator-deploy /migrator

# Sync-runner subtree (used only by the ledger-sync CronJobs — DESIGN-005 D-14).
COPY --from=sync-deploy /sync-deploy /sync
# Which release this image is, for `repair-guide.ts fix-open --to` (DESIGN-055 D-16 decision 15).
COPY package.json /sync/release.json

# Non-root user.
RUN addgroup -S app && adduser -S app -G app && chown -R app:app /app /migrator /sync
USER app

EXPOSE 3000
ENTRYPOINT ["tini", "--"]
CMD ["node", "apps/web/server.js"]
