import { drizzle } from 'drizzle-orm/node-postgres';
import { and, asc, eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { getErrorShape, TRPCError } from '@trpc/server';
import { startPostgres, trackPoolClose } from '@hnet/test-utils';
import { runMigrations } from '@hnet/db/migrate';
import * as schema from '@hnet/db/schema';
import type { Database } from '@hnet/db';
import { resolvePlexIdentity, type PlexIdentity, type SessionUser } from '@hnet/auth';
import {
  assignRole,
  syncPlexMatches,
  upsertMediaItemsBatch,
  upsertPlexLibraries,
  type ArrClientBundle,
  type MaintainerrClientBundle,
  type MediaItemSyncFields,
  type PlexClientBundle,
  createStaticWatchlistSources,
  refreshWatchlistRegistry,
  silentDomainLogger,
  type StaticWatchlistFixture,
  createStaticReleaseBlockArr,
  claimEpisodeFixRun,
  finishEpisodeFixRun,
  moveEpisodeFixRun,
  openEpisodeFixAttempt,
  startEpisodeFixRun,
} from '@hnet/domain';
import {
  SEEDED_ROLE_IDS,
  SECTION_IDS,
  SECTION_DEFAULT_LEVELS,
  BULLETIN_VIEWS,
  BULLETIN_VIEW_DEFAULTS,
  MESSAGE_ACTIONS,
  TRASH_ACTIONS,
  type BulletinView,
  type MessageAction,
  type MetricsLevel,
  type SectionId,
  type SectionPermissionLevel,
  type TrashAction,
} from '@hnet/db/schema';
import { appRouter } from '../src/routers/index';
import { createCallerFactory, type TRPCContext } from '../src/trpc';
import type { PrometheusRangeReader } from '../src/prometheus';
import type { PrometheusReader as MetricsReader } from '@hnet/metrics';

export interface TestDb {
  db: Database;
  pool: Pool;
  stop: () => Promise<void>;
}

/** Boot an embedded Postgres 16, apply the @hnet/db migrations, hand back a typed client. */
export async function bootMigratedDb(): Promise<TestDb> {
  const started = await startPostgres();
  await runMigrations({ databaseUrl: started.connectionString });
  const pool = new Pool({ connectionString: started.connectionString });
  const closePool = trackPoolClose(pool);
  const db = drizzle(pool, { schema }) as Database;
  return {
    db,
    pool,
    stop: async () => {
      await closePool();
      await started.stop();
    },
  };
}

let emailSeq = 0;

/**
 * Insert a plain user row (user creation is Better Auth's job, not a guarded write); role_id
 * defaults to the Default role. Pass `admin: true` to promote to the Admin role via the
 * assignRole single-writer (ADR-012). Returns the fresh row (role_id reflects the promotion).
 */
export async function createUser(
  db: Database,
  overrides: Partial<typeof schema.users.$inferInsert> & { admin?: boolean } = {},
): Promise<typeof schema.users.$inferSelect> {
  const { admin, ...userOverrides } = overrides;
  const [row] = await db
    .insert(schema.users)
    .values({
      email: userOverrides.email ?? `user-${++emailSeq}@example.com`,
      displayName: userOverrides.displayName ?? `User ${emailSeq}`,
      ...userOverrides,
    })
    .returning();
  if (!row) throw new Error('user insert returned no row');
  if (!admin) return row;
  await assignRole({
    db,
    userId: row.id,
    toRoleId: SEEDED_ROLE_IDS.admin,
    initiator: { id: null, kind: 'system' },
  });
  const [fresh] = await db.select().from(schema.users).where(eq(schema.users.id, row.id));
  if (!fresh) throw new Error('user vanished after role assignment');
  return fresh;
}

/**
 * The fake SessionUser the tests hand to the context (no HTTP, no Better Auth). The role
 * object is derived from role_id — the two seeded roles have fixed ids (SEEDED_ROLE_IDS).
 */
export function sessionUser(
  row: typeof schema.users.$inferSelect,
  /** ADR-021 — override the caller's section levels (non-admin only; admin is 'edit' everywhere). */
  sectionOverrides?: Partial<Record<SectionId, SectionPermissionLevel>>,
  /** ADR-023 — override the caller's fine-grained Trash action grants (non-admin only; admin ⇒ all). */
  trashActionOverrides?: TrashAction[],
  /** ADR-026 — override the caller's fine-grained Bulletin message action grants (non-admin; admin ⇒ all). */
  messageActionOverrides?: MessageAction[],
  /**
   * fix/plex-identity-mapping — override the caller's resolved Plex identity (the id_token-claim
   * case). Defaults to the row's admin-override columns (plex_email/plex_username), mirroring prod
   * where getSessionExtension resolves claim → override.
   */
  plexIdentity?: PlexIdentity,
  /** ADR-037 — override the caller's metrics access level (non-admin only; admin ⇒ 'full'). */
  metricsLevelOverride?: MetricsLevel,
  /** ADR-049 — override the caller's Bulletin SUB-VIEWS (non-admin only; admin ⇒ both). Undefined ⇒
   *  the "no rows ⇒ both" default (BULLETIN_VIEW_DEFAULTS); pass e.g. ['messages'] to narrow. */
  bulletinViewOverride?: BulletinView[],
): SessionUser {
  const isAdmin = row.roleId === SEEDED_ROLE_IDS.admin;
  const name = isAdmin ? 'Admin' : row.roleId === SEEDED_ROLE_IDS.default ? 'Default' : 'Custom';
  const sectionPermissions = Object.fromEntries(
    SECTION_IDS.map((sid) => [
      sid,
      isAdmin ? 'edit' : (sectionOverrides?.[sid] ?? SECTION_DEFAULT_LEVELS[sid]),
    ]),
  ) as Record<SectionId, SectionPermissionLevel>;
  const grantedSet = new Set(trashActionOverrides ?? []);
  const trashActions: TrashAction[] = isAdmin
    ? [...TRASH_ACTIONS]
    : TRASH_ACTIONS.filter((a) => grantedSet.has(a));
  const messageGrantedSet = new Set(messageActionOverrides ?? []);
  const messageActions: MessageAction[] = isAdmin
    ? [...MESSAGE_ACTIONS]
    : MESSAGE_ACTIONS.filter((a) => messageGrantedSet.has(a));
  // ADR-049 — admin ⇒ both views; an explicit override narrows; undefined ⇒ the both-views default.
  const bulletinViews: BulletinView[] = isAdmin
    ? [...BULLETIN_VIEWS]
    : bulletinViewOverride !== undefined
      ? BULLETIN_VIEWS.filter((v) => bulletinViewOverride.includes(v))
      : [...BULLETIN_VIEW_DEFAULTS];
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: {
      id: row.roleId,
      name,
      isAdmin,
      sectionPermissions,
      trashActions,
      messageActions,
      bulletinViews,
      metricsLevel: isAdmin ? 'full' : (metricsLevelOverride ?? 'limited'),
    },
    plexIdentity:
      plexIdentity ??
      resolvePlexIdentity({ overrideEmail: row.plexEmail, overrideUsername: row.plexUsername }),
  };
}

export function makeCtx(
  db: Database,
  user: SessionUser | null,
  arr?: ArrClientBundle,
  plex?: PlexClientBundle,
  maintainerr?: MaintainerrClientBundle,
  /** ADR-030 amendment (2026-07-09) — a stubbed Prometheus range reader for storage.trend tests. */
  prometheus?: PrometheusRangeReader,
  /** ADR-037 — a stubbed @hnet/metrics Prometheus reader for the metrics.overview tests. */
  metrics?: MetricsReader,
): TRPCContext {
  return {
    db,
    user,
    // ADR-093 / DESIGN-052 D-14 — every Trash delete path records and blocks the release through the *arr; tests get
    // the in-memory Release Block stub (every item recordable) unless they inject their own.
    releaseBlockArr: createStaticReleaseBlockArr().arr,
    ...(arr !== undefined ? { arr } : {}),
    ...(plex !== undefined ? { plex } : {}),
    ...(maintainerr !== undefined ? { maintainerr } : {}),
    ...(prometheus !== undefined ? { prometheus } : {}),
    ...(metrics !== undefined ? { metrics } : {}),
  };
}

let arrItemSeq = 500;

/**
 * Seed a media_items row through the D-12 single writer (upsertMediaItemsBatch —
 * direct inserts are forbidden by the no-direct-writes guard) and return the row.
 */
export async function seedMediaItem(
  db: Database,
  arrKind: schema.ArrKind,
  fields: Partial<MediaItemSyncFields> & { title: string },
): Promise<typeof schema.mediaItems.$inferSelect> {
  const arrItemId = fields.arrItemId ?? ++arrItemSeq;
  const item: MediaItemSyncFields = {
    title: fields.title,
    arrItemId,
    tvdbId: arrKind === 'sonarr' ? (fields.tvdbId ?? 100_000 + arrItemId) : (fields.tvdbId ?? null),
    tmdbId: arrKind === 'radarr' ? (fields.tmdbId ?? 200_000 + arrItemId) : (fields.tmdbId ?? null),
    musicbrainzArtistId:
      arrKind === 'lidarr'
        ? (fields.musicbrainzArtistId ??
          `00000000-0000-0000-0000-${String(arrItemId).padStart(12, '0')}`)
        : (fields.musicbrainzArtistId ?? null),
    sortTitle: fields.sortTitle ?? fields.title.toLowerCase(),
    year: fields.year ?? 2020,
    monitored: fields.monitored ?? true,
    qualityProfileId: fields.qualityProfileId ?? 1,
    qualityProfileName: fields.qualityProfileName ?? 'Any',
    metadataProfileId: fields.metadataProfileId ?? null,
    metadataProfileName: fields.metadataProfileName ?? null,
    rootFolder: fields.rootFolder ?? '/data/haynestower/Media/TV Shows',
    arrTags: fields.arrTags ?? [],
    onDiskFileCount: fields.onDiskFileCount ?? 1,
    expectedFileCount: fields.expectedFileCount ?? 1,
    sizeOnDisk: fields.sizeOnDisk ?? 1000,
    arrAttrs: fields.arrAttrs ?? {},
  };
  await upsertMediaItemsBatch({ db, arrKind, items: [item] });
  const [row] = await db
    .select()
    .from(schema.mediaItems)
    .where(and(eq(schema.mediaItems.arrKind, arrKind), eq(schema.mediaItems.arrItemId, arrItemId)));
  if (!row) throw new Error('seeded media item not found');
  return row;
}

/**
 * ADR-119 — a ledger item with no Plex match is `unknown` (kept). Deletion tests were written when
 * that case was `clear`. Stamp each item that has no fitting match with a date older than 180 days
 * so the Age Guard can clear it. ADR-123 deletes a cross-type row inside `syncPlexMatches`, so each
 * kind is stamped into the library type that fits it. An item that already has a fitting match,
 * including an undated one, is left as the test set it up.
 */
export async function stampOldPlexMatches(db: Database): Promise<void> {
  const libraries = [
    { sectionKey: 'age-guard-dated-movie', name: 'Age Guard Movies', mediaType: 'movie' as const },
    { sectionKey: 'age-guard-dated-show', name: 'Age Guard Shows', mediaType: 'show' as const },
    { sectionKey: 'age-guard-dated-artist', name: 'Age Guard Music', mediaType: 'artist' as const },
  ];
  await upsertPlexLibraries({ db, slug: 'haynesops', libraries });
  const libs = await db.select().from(schema.plexLibraries);
  const byType = new Map(
    libs
      .filter((l) => l.sectionKey.startsWith('age-guard-dated-'))
      .map((l) => [l.mediaType, l.id] as const),
  );
  const typeForKind = (kind: string): 'movie' | 'show' | 'artist' | undefined => {
    if (kind === 'radarr') return 'movie';
    if (kind === 'sonarr') return 'show';
    if (kind === 'lidarr') return 'artist';
    return undefined;
  };
  const items = await db
    .select({ id: schema.mediaItems.id, arrKind: schema.mediaItems.arrKind })
    .from(schema.mediaItems);
  const kindById = new Map(items.map((item) => [item.id, item.arrKind]));
  const matched = await db
    .select({
      mediaItemId: schema.mediaPlexMatches.mediaItemId,
      mediaType: schema.plexLibraries.mediaType,
    })
    .from(schema.mediaPlexMatches)
    .innerJoin(
      schema.plexLibraries,
      eq(schema.plexLibraries.id, schema.mediaPlexMatches.plexLibraryId),
    );
  const haveFitting = new Set(
    matched
      .filter((row) => typeForKind(kindById.get(row.mediaItemId) ?? '') === row.mediaType)
      .map((row) => row.mediaItemId),
  );
  const missing = items.filter((item) => {
    const type = typeForKind(item.arrKind);
    return type !== undefined && byType.has(type) && !haveFitting.has(item.id);
  });
  if (missing.length === 0) return;
  const old = new Date(Date.now() - 400 * 86_400_000);
  await syncPlexMatches({
    db,
    matches: missing.map((item) => ({
      mediaItemId: item.id,
      plexLibraryId: byType.get(typeForKind(item.arrKind)!)!,
      ratingKey: `old-${item.id}`,
      matchedVia: 'tmdb',
      plexAddedAt: old,
    })),
    scopedLibraryIds: [],
  });
}

const callerFactory = createCallerFactory(appRouter);
export type Caller = ReturnType<typeof callerFactory>;

export function caller(ctx: TRPCContext): Caller {
  return callerFactory(ctx);
}

/**
 * A Database stand-in for ladder tests that never reach a resolver: any access is a
 * test failure (the UNAUTHORIZED/FORBIDDEN gate must fire before any query runs).
 */
export function forbidDbAccess(): Database {
  return new Proxy({} as Database, {
    get(_target, prop) {
      throw new Error(
        `unexpected ctx.db access (.${String(prop)}) — the ladder should reject first`,
      );
    },
  });
}

/** permission_audit rows for one action, oldest first (reads are unguarded). */
export async function auditRows(db: Database, action: schema.PermissionAuditAction) {
  return db
    .select({
      actorId: schema.permissionAudit.actorId,
      action: schema.permissionAudit.action,
      subjectUserId: schema.permissionAudit.subjectUserId,
      appId: schema.permissionAudit.appId,
      roleId: schema.permissionAudit.roleId,
      detail: schema.permissionAudit.detail,
    })
    .from(schema.permissionAudit)
    .where(eq(schema.permissionAudit.action, action))
    .orderBy(asc(schema.permissionAudit.createdAt));
}

/**
 * Runs the router's real errorFormatter over a thrown TRPCError — the same code path
 * the HTTP adapter uses to build the wire shape — so tests can assert `data.appCode`
 * (DESIGN-003 D-13) without a server.
 */
export function wireShape(
  error: unknown,
  path: string,
): { message: string; data: { code: string; appCode?: string; refusal?: string } } {
  if (!(error instanceof TRPCError)) {
    throw new Error(`expected a TRPCError, got ${String(error)}`);
  }
  return getErrorShape({
    config: appRouter._def._config,
    error,
    type: 'mutation',
    path,
    input: undefined,
    ctx: undefined,
  }) as { message: string; data: { code: string; appCode?: string; refusal?: string } };
}

/**
 * ADR-093 / DESIGN-052 D-07 — every Trash delete path now takes the Registry Gate, and the walls evaluate against the
 * newest ok registry run. Record a verified run through the real domain single writer over in-memory sources (the
 * owner with an empty list: nothing watchlisted, every pool item evaluable; no live API, ADR-010).
 */
export async function seedWatchlistRegistry(
  db: Database,
  fixture: Partial<StaticWatchlistFixture> = {},
): Promise<void> {
  const { sources } = createStaticWatchlistSources({ ownerId: '1', ...fixture });
  const report = await refreshWatchlistRegistry({
    db,
    sources,
    trigger: 'manual',
    logger: silentDomainLogger,
    sleep: async () => {},
  });
  if (report.status !== 'ok') throw new Error(`seed registry run failed: ${report.status}`);
}

/**
 * DESIGN-055 D-16: an open Fix Run on `episodeIds` that sent for a release under the spare episode. Returns what ends it.
 */
export async function openFixRun(
  db: Database,
  at: { mediaItemId: string; seriesId: number; seasonNumber: number; episodeIds: number[]; spare: { episodeId: number; seasonNumber: number } },
): Promise<() => Promise<void>> {
  const { runId } = await startEpisodeFixRun({
    db, mediaItemId: at.mediaItemId, requesterId: null, seriesId: at.seriesId, seasonNumber: at.seasonNumber,
    episodeId: at.episodeIds[0]!, episodeIds: at.episodeIds, oldFile: { id: 1, path: '/tv/old.mkv', size: 1 }, label: 'The episode',
  });
  const own = { db, runId, owner: 'a-worker' };
  if ((await claimEpisodeFixRun({ db, owner: own.owner })) !== runId) throw new Error('openFixRun: another run is open');
  await moveEpisodeFixRun({ ...own, to: 'choosing', set: { diagnosis: { cause: 'nothing_found' } } });
  await openEpisodeFixAttempt({
    ...own, stagingEpisodeIds: [at.spare.episodeId], stagingSeasonNumber: at.spare.seasonNumber,
    release: { guid: 'g', indexerId: 1, title: 'Show.NEW', body: {} },
  });
  return async () => {
    await finishEpisodeFixRun({ ...own, state: 'stopped', reason: 'Stopped.', report: null });
  };
}
