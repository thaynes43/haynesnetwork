import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPostgres, withMigratedDb, type StartedPostgres } from '@hnet/test-utils';
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from '../src/migrate';
import {
  OAUTH_CODE_CHALLENGE_METHODS,
  OAUTH_GRANT_TYPES,
  OAUTH_RESPONSE_TYPES,
  OAUTH_SCOPES,
  OAUTH_AUDIT_EVENTS,
  OAUTH_TOKEN_ENDPOINT_AUTH_METHODS,
  PLEX_SERVER_SLUGS,
  QUEUE_CLEANUP_ACTION_CLASSES,
  QUEUE_CLEANUP_INSTANCES,
  QUEUE_CLEANUP_ACTIONS,
  LEDGER_EVENT_TYPES,
  REPAIR_REQUEST_KINDS,
  REPAIR_REQUEST_SCOPES,
  REPAIR_REQUEST_STATUSES,
  PERMISSION_AUDIT_ACTIONS,
  SEERR_ISSUE_MEDIA_TYPES,
  SEERR_ISSUE_STATUSES,
  SEERR_ISSUE_TYPES,
  TITLE_CHECK_VERDICTS,
  TITLE_CHECK_ORIGINS,
  MISLABEL_TERM_STATES,
  MISLABEL_TERM_ORIGINS,
  MISLABEL_TERM_KINDS,
  SYNC_RUN_KINDS,
  WATCH_ACCOUNT_ROLES,
  WATCH_EVENT_KINDS,
  WATCH_MARK_ACTIONS,
  WATCH_MARK_PLEX_RESULTS,
  WATCH_MARK_REVERT_RESULTS,
  WATCH_MARK_SCOPES,
  WATCH_RECO_SOURCES,
  WATCH_SHOW_STATUSES,
  WATCH_TITLE_KINDS,
  APP_SETTING_KEYS,
  SEERR_ISSUE_WRITE_KINDS,
  SEERR_ISSUE_WRITE_STATES,
  DELETED_RELEASE_ARR_KINDS,
  DELETED_RELEASE_IDENTITY_SOURCES,
  LEGACY_RELEASE_RECORD_KINDS,
  TITLE_EXCLUSION_ARR_KINDS,
  TITLE_EXCLUSION_ORIGINS,
  LL_RELEASE_FORMATS,
  BOOK_REQUEST_EVENT_ACTORS,
  BOOK_REQUEST_EVENT_KINDS,
  DELETED_RELEASE_ORIGINS,
  DELETED_RELEASE_STATES,
  DELETED_RELEASE_TERM_CONFIDENCES,
  TRASH_KEEP_REASONS,
  TRASH_SWEEP_OUTCOMES,
  WATCHLIST_ACCOUNT_CLASSES,
  WATCHLIST_ACCOUNT_STATUSES,
  WATCHLIST_ITEM_KINDS,
  WATCHLIST_REGISTRY_RUN_FAILURES,
  WATCHLIST_REGISTRY_RUN_STATUSES,
  WATCHLIST_REGISTRY_TRIGGERS,
  WATCHLIST_SOURCE_OUTCOMES,
  WATCHLIST_SOURCE_STATUSES,
  WATCHLIST_SOURCES,
} from '../src/schema/enums';

// NOTE: this file exercises schema-level invariants (CHECK constraints, seed
// semantics) with direct SQL on purpose — it is on the ALLOWED_FILES list of the
// no-direct-state-writes guard (packages/domain/__tests__), donor pattern.

// The catalog slugs after ALL migrations. The three direct Plex server cards
// (plex/k8plex/plexops) were seeded by 0002 but DELETED by migration 0061 (owner ruling,
// DESIGN-004 Q-04, 2026-07-17) — so they are absent from the final state asserted here.
const SEED_SLUGS = [
  'seerr',
  'immich',
  'open-webui',
  'paperless',
  'tautulli',
  // ADR-046 (PLAN-023, migration 0037) — the two book-server cards (seeded rows; no role grants).
  'kavita',
  'audiobookshelf',
  // PRD R-254 / DESIGN-004 D-26 (migration 0079) — the Haynes Quest card (seeded row + a Family grant).
  'haynes-quest',
];
describe('withMigratedDb', () => {
  it('boots an embedded Postgres 16, applies both migrations, and tears down', async () => {
    const version = await withMigratedDb(async (connectionString) => {
      const client = new Client({ connectionString });
      await client.connect();
      try {
        const seeded = await client.query('SELECT count(*)::int AS n FROM app_catalog');
        expect(seeded.rows[0].n).toBe(8);
        const v = await client.query('SHOW server_version');
        return String(v.rows[0].server_version);
      } finally {
        await client.end();
      }
    });
    expect(version.startsWith('16.')).toBe(true); // CLAUDE.md rule 1: PostgreSQL 16, no substitutes
  });
});

describe('migrations against embedded Postgres 16', () => {
  let pg: StartedPostgres;
  let client: Client;

  beforeAll(async () => {
    pg = await startPostgres();
    await runMigrations({ databaseUrl: pg.connectionString });
    client = new Client({ connectionString: pg.connectionString });
    await client.connect();
  });

  afterAll(async () => {
    await client?.end();
    await pg?.stop();
  });

  it('creates the Phase 1 tables (ADR-012 roles model) and drops the tag/grant surface', async () => {
    const tables = await client.query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    const names = tables.rows.map((r) => r.table_name as string);
    for (const expected of [
      'users',
      'session',
      'account',
      'verification',
      'roles',
      'role_app_grants',
      'user_role_transitions',
      'app_catalog',
      'permission_audit',
    ]) {
      expect(names).toContain(expected);
    }
    // ADR-012 dropped the tag/grant tables and the derivation view.
    for (const gone of ['tags', 'tag_app_grants', 'user_tags', 'user_app_grants']) {
      expect(names).not.toContain(gone);
    }
    const view = await client.query(
      `SELECT table_name FROM information_schema.views
        WHERE table_schema = 'public' AND table_name = 'effective_app_grants'`,
    );
    expect(view.rowCount).toBe(0);
  });

  it('is idempotent: re-running runMigrations applies nothing new', async () => {
    await runMigrations({ databaseUrl: pg.connectionString });
    const seeded = await client.query('SELECT count(*)::int AS n FROM app_catalog');
    expect(seeded.rows[0].n).toBe(8);
  });

  it('seeds the catalog exactly per DESIGN-001 D-14', async () => {
    const rows = await client.query(
      'SELECT slug, name, url, icon, sort_order FROM app_catalog ORDER BY sort_order',
    );
    expect(rows.rows.map((r) => r.slug)).toEqual(SEED_SLUGS);
    const bySlug = new Map(rows.rows.map((r) => [r.slug, r]));
    expect(bySlug.get('seerr').url).toBe('https://overseerr.haynesnetwork.com');
    // plex/k8plex/plexops were deleted by migration 0061 (DESIGN-004 Q-04) — absent here.
    expect(bySlug.has('plex')).toBe(false);
    expect(bySlug.has('k8plex')).toBe(false);
    expect(bySlug.has('plexops')).toBe(false);
    expect(bySlug.get('immich').url).toBe('https://immich.haynesnetwork.com');
    expect(bySlug.get('open-webui').url).toBe('https://ai.haynesnetwork.com');
    expect(bySlug.get('paperless').url).toBe('https://paperless.haynesnetwork.com');
    expect(bySlug.get('tautulli').url).toBe('https://tautulli.haynesnetwork.com');
    // ADR-046 (PLAN-023, migration 0037) — the book-server cards.
    expect(bySlug.get('kavita').url).toBe('https://kavita.haynesnetwork.com');
    expect(bySlug.get('kavita').icon).toBe('kavita');
    expect(bySlug.get('audiobookshelf').url).toBe('https://audiobookshelf.haynesnetwork.com');
    expect(bySlug.get('audiobookshelf').icon).toBe('audiobookshelf');
    // PRD R-254 / DESIGN-004 D-26 (migration 0079) — the Haynes Quest card.
    expect(bySlug.get('haynes-quest')).toMatchObject({
      name: 'Haynes Quest',
      url: 'https://quest.haynesnetwork.com',
      icon: 'haynes-quest',
    });
    // 20/30/40 (plex/k8plex/plexops) removed by 0061; the surviving rows keep their seed order.
    expect(rows.rows.map((r) => r.sort_order)).toEqual([10, 50, 60, 70, 80, 90, 100, 110]);
  });

  it('seeds Admin + Default + Family roles with the right app sets (ADR-012)', async () => {
    const roleRows = await client.query(
      'SELECT name, is_admin, is_default, grants_all FROM roles ORDER BY sort_order',
    );
    expect(roleRows.rows.map((r) => r.name)).toEqual(['Admin', 'Default', 'Family']);
    expect(roleRows.rows.find((r) => r.name === 'Admin').is_admin).toBe(true);
    expect(roleRows.rows.find((r) => r.name === 'Default').is_default).toBe(true);
    expect(roleRows.rows.every((r) => r.grants_all === false)).toBe(true); // none are all-apps

    const grantsFor = async (name: string) => {
      const res = await client.query(
        `SELECT ac.slug FROM role_app_grants rag
           JOIN roles r ON r.id = rag.role_id AND r.name = $1
           JOIN app_catalog ac ON ac.id = rag.app_id
          ORDER BY ac.sort_order`,
        [name],
      );
      return res.rows.map((r) => r.slug);
    };
    // Default was seeded {seerr, plex, k8plex, plexops}; migration 0061 deleted the three
    // Plex cards and their grants cascaded away (ON DELETE cascade), leaving just seerr.
    expect(await grantsFor('Default')).toEqual(['seerr']);
    // Family was every app except tautulli; the three Plex grants likewise cascaded away.
    // Migration 0079 (PRD R-254) then granted Family the Haynes Quest card it seeded.
    expect(await grantsFor('Family')).toEqual([
      'seerr',
      'immich',
      'open-webui',
      'paperless',
      'haynes-quest',
    ]);
    // Admin stores NO explicit grants (all-apps is implicit via is_admin).
    expect(await grantsFor('Admin')).toEqual([]);
  });

  // (The 0002 seed's idempotency / empty-table guard was validated when it shipped and is
  // re-proven by "re-running runMigrations applies nothing new" above. Manually replaying
  // the raw 0002 SQL is no longer possible: migration 0007 drops app_catalog.default_visible,
  // which that historical INSERT references — and shipped migrations are never edited.)

  it('0011 corrects the haynestower registry base_url to the external ingress (live defect fix)', async () => {
    const rows = await client.query('SELECT slug, base_url FROM plex_servers ORDER BY slug');
    const bySlug = new Map(rows.rows.map((r) => [r.slug as string, r.base_url as string]));
    // haynestower is the EXTERNAL Unraid box — reachable via its public ingress, NOT an
    // in-cluster Service (the 0010 seed's svc.cluster.local URL did not resolve).
    expect(bySlug.get('haynestower')).toBe('https://plex.haynesnetwork.com');
    // The other two ARE genuine in-cluster Services and are left untouched by 0011.
    expect(bySlug.get('haynesops')).toBe('http://plexops.media.svc.cluster.local:32400');
    expect(bySlug.get('hayneskube')).toBe('http://plex.media.svc.cluster.local:32400');
  });

  describe('app_catalog_url_scheme CHECK (ADR-013 — scheme backstop only, arbitrary hosts)', () => {
    const insert = (slug: string, url: string) =>
      client.query({
        text: `INSERT INTO app_catalog (slug, name, url) VALUES ($1, $2, $3)`,
        values: [slug, slug, url],
      });

    it('accepts arbitrary hosts, including *.haynesops.com (host no longer restricted)', async () => {
      await insert('ok-google', 'https://google.com');
      await insert('ok-http', 'http://foo.com');
      await insert('ok-ops', 'https://x.haynesops.com');
      await client.query(`DELETE FROM app_catalog WHERE slug IN ('ok-google','ok-http','ok-ops')`);
    });

    it('rejects a non-http(s) scheme', async () => {
      await expect(insert('bad-ftp', 'ftp://x.com')).rejects.toMatchObject({ code: '23514' });
    });

    it('rejects a value with no http(s):// prefix', async () => {
      await expect(insert('bad-bare', 'notaurl')).rejects.toMatchObject({ code: '23514' });
    });
  });

  describe('constraints (roles model — DESIGN-001 D-01.5 + ADR-012)', () => {
    it('roles_not_admin_and_default rejects a role that is both', async () => {
      await expect(
        client.query(`INSERT INTO roles (name, is_admin, is_default) VALUES ('both', true, true)`),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it('roles_single_admin_idx allows only one Admin role', async () => {
      await expect(
        client.query(`INSERT INTO roles (name, is_admin) VALUES ('admin2', true)`),
      ).rejects.toMatchObject({ code: '23505' }); // partial unique index (the seeded Admin exists)
    });

    it('user_role_transitions_initiator_kind_enum rejects "user" (users never change their own role)', async () => {
      const user = await client.query(
        `INSERT INTO users (email, display_name, role_id)
           VALUES ('kind@example.com', 'Kind', (SELECT id FROM roles WHERE is_default)) RETURNING id`,
      );
      await expect(
        client.query({
          text: `INSERT INTO user_role_transitions (user_id, to_role_id, initiator_kind)
                   VALUES ($1, (SELECT id FROM roles WHERE is_admin), 'user')`,
          values: [user.rows[0].id],
        }),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it('permission_audit_action_enum rejects unknown actions', async () => {
      await expect(
        client.query(`INSERT INTO permission_audit (action) VALUES ('grant_everything')`),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  // ADR-026 / DESIGN-012 (migration 0018) — the Bulletin widening: the rebuilt CHECKs preserve the
  // prior values AND admit the new ones, and the widened notifications columns + dedupe index exist.
  describe('0018 Bulletin widening (ADR-026 — CHECK preservation + new tables/columns)', () => {
    it('notifications_source_enum admits maintainerr + the new seerr/tautulli, rejects unknown', async () => {
      for (const src of ['maintainerr', 'seerr', 'tautulli']) {
        await client.query({
          text: `INSERT INTO notifications (source, type, title) VALUES ($1, 'ev', 't')`,
          values: [src],
        });
      }
      await expect(
        client.query(
          `INSERT INTO notifications (source, type, title) VALUES ('overseerr', 'ev', 't')`,
        ),
      ).rejects.toMatchObject({ code: '23514' }); // 'overseerr' folds into 'seerr' — not its own value
      await client.query(`DELETE FROM notifications WHERE type = 'ev'`);
    });

    it('the widened notification columns + partial-unique dedupe index exist', async () => {
      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'notifications'`,
      );
      const names = cols.rows.map((r) => r.column_name as string);
      for (const c of [
        'media_item_id',
        'tmdb_id',
        'tvdb_id',
        'actor_user_id',
        'occurred_at',
        'source_event_id',
      ]) {
        expect(names).toContain(c);
      }
      // occurred_at is NOT NULL with a default (backfilled from created_at).
      const occ = await client.query(
        `SELECT is_nullable, column_default FROM information_schema.columns
           WHERE table_name = 'notifications' AND column_name = 'occurred_at'`,
      );
      expect(occ.rows[0].is_nullable).toBe('NO');
      expect(String(occ.rows[0].column_default)).toContain('now()');
      // The (source, source_event_id) partial-unique dedupe index enforces idempotent re-delivery.
      await client.query(
        `INSERT INTO notifications (source, type, title, source_event_id) VALUES ('seerr','ev','a','X1')`,
      );
      await expect(
        client.query(
          `INSERT INTO notifications (source, type, title, source_event_id) VALUES ('seerr','ev','b','X1')`,
        ),
      ).rejects.toMatchObject({ code: '23505' });
      // ...but two NULL source_event_ids are allowed (partial index — WHERE source_event_id IS NOT NULL).
      await client.query(
        `INSERT INTO notifications (source, type, title) VALUES ('maintainerr','ev','n1')`,
      );
      await client.query(
        `INSERT INTO notifications (source, type, title) VALUES ('maintainerr','ev','n2')`,
      );
      await client.query(`DELETE FROM notifications WHERE type = 'ev'`);
    });

    // NOTE: 0018's `messages` board table (and its messages_status_enum test that lived here) was
    // retired by migration 0040 (ADR-050 — the Helpdesk ticket system replaced the board; owner
    // ruling Q-03: the rows were test data). The 0040 block below asserts the drop.

    it('role_message_action_grants_action_enum admits post/moderate, rejects unknown', async () => {
      const role = await client.query(`SELECT id FROM roles WHERE is_default`);
      const roleId = role.rows[0].id as string;
      for (const a of ['post', 'moderate']) {
        await client.query({
          text: `INSERT INTO role_message_action_grants (role_id, action) VALUES ($1, $2)`,
          values: [roleId, a],
        });
      }
      await expect(
        client.query({
          text: `INSERT INTO role_message_action_grants (role_id, action) VALUES ($1, 'admin')`,
          values: [roleId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM role_message_action_grants WHERE role_id = '${roleId}'`);
    });

    it('permission_audit_action_enum admits the new update_message_actions (preservation)', async () => {
      await client.query(`INSERT INTO permission_audit (action) VALUES ('update_message_actions')`);
      // The prior values still validate (rebuild preserved them).
      await client.query(`INSERT INTO permission_audit (action) VALUES ('update_app_setting')`);
    });

    it('role_section_permissions_section_enum admits the new bulletin section', async () => {
      const role = await client.query(`SELECT id FROM roles WHERE is_default`);
      const roleId = role.rows[0].id as string;
      await client.query({
        text: `INSERT INTO role_section_permissions (role_id, section_id, level)
                 VALUES ($1, 'bulletin', 'read_only')`,
        values: [roleId],
      });
      await expect(
        client.query({
          text: `INSERT INTO role_section_permissions (role_id, section_id, level)
                   VALUES ($1, 'nonesuch', 'read_only')`,
          values: [roleId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM role_section_permissions WHERE role_id = '${roleId}' AND section_id = 'bulletin'`,
      );
    });
  });

  // ADR-049 / DESIGN-012 amend (migration 0039, PLAN-027) — the Bulletin SUB-VIEW grants: the new
  // role_bulletin_view_grants table + CHECK, the preserved+extended permission_audit CHECK, and the
  // Default-role messages-only seed (the owner's intent).
  describe('0039 Bulletin sub-view grants (ADR-049 — new table/CHECK + audit + Default seed)', () => {
    it('role_bulletin_view_grants_view_enum admits feed/messages, rejects unknown', async () => {
      const role = await client.query(`SELECT id FROM roles WHERE is_admin`); // a role with no seed row
      const roleId = role.rows[0].id as string;
      for (const v of ['feed', 'messages']) {
        await client.query({
          text: `INSERT INTO role_bulletin_view_grants (role_id, view) VALUES ($1, $2)`,
          values: [roleId, v],
        });
      }
      await expect(
        client.query({
          text: `INSERT INTO role_bulletin_view_grants (role_id, view) VALUES ($1, 'comments')`,
          values: [roleId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM role_bulletin_view_grants WHERE role_id = '${roleId}'`);
    });

    it('permission_audit_action_enum admits update_bulletin_views (preservation)', async () => {
      await client.query(`INSERT INTO permission_audit (action) VALUES ('update_bulletin_views')`);
      // The prior values still validate (rebuild preserved them).
      await client.query(`INSERT INTO permission_audit (action) VALUES ('assign_pending_role')`);
    });

    it('seeds the Default role with the messages view ONLY (Feed off; other roles untouched)', async () => {
      const rows = await client.query(
        `SELECT view FROM role_bulletin_view_grants
           WHERE role_id = '11111111-1111-4111-8111-111111111111' ORDER BY view`,
      );
      expect(rows.rows.map((r: { view: string }) => r.view)).toEqual(['messages']);
      // No other role got a seed row (Family/Admin keep the no-row "both" default).
      const others = await client.query(
        `SELECT count(*)::int AS n FROM role_bulletin_view_grants
           WHERE role_id <> '11111111-1111-4111-8111-111111111111'`,
      );
      expect(others.rows[0].n).toBe(0);
    });
  });

  // ADR-050 / DESIGN-012 D-10 (migration 0040, PLAN-034) — the Helpdesk ticket domain: the three
  // ticket tables + their CHECKs, the notification_outbox event-type CHECK relax, and the DROP of
  // the retired `messages` board table (owner ruling Q-03 — its rows were test data).
  describe('0040 Helpdesk tickets (ADR-050 — ticket tables + outbox CHECK + messages drop)', () => {
    let authorId: string;

    beforeAll(async () => {
      const u = await client.query(
        `INSERT INTO users (email, display_name, role_id)
           VALUES ('tick@example.com', 'Tick', (SELECT id FROM roles WHERE is_default)) RETURNING id`,
      );
      authorId = u.rows[0].id as string;
    });

    it('tickets_status_enum + tickets_category_enum admit the sets, reject unknown', async () => {
      for (const st of ['open', 'in_progress', 'complete', 'rejected']) {
        await client.query({
          text: `INSERT INTO tickets (author_user_id, title, body, category, status)
                   VALUES ($1, 't', 'b', 'playback', $2)`,
          values: [authorId, st],
        });
      }
      for (const cat of ['playback', 'audio', 'subtitles', 'quality', 'missing', 'other']) {
        await client.query({
          text: `INSERT INTO tickets (author_user_id, title, body, category) VALUES ($1, 't', 'b', $2)`,
          values: [authorId, cat],
        });
      }
      await expect(
        client.query({
          text: `INSERT INTO tickets (author_user_id, title, body, category, status)
                   VALUES ($1, 't', 'b', 'playback', 'triage')`,
          values: [authorId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        client.query({
          text: `INSERT INTO tickets (author_user_id, title, body, category) VALUES ($1, 't', 'b', 'website')`,
          values: [authorId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it('ticket_events admits a NULL from_status (creation) + valid transitions, rejects unknown', async () => {
      const tk = await client.query({
        text: `INSERT INTO tickets (author_user_id, title, body, category) VALUES ($1, 'ev', 'b', 'other') RETURNING id`,
        values: [authorId],
      });
      const ticketId = tk.rows[0].id as string;
      await client.query({
        text: `INSERT INTO ticket_events (ticket_id, actor_user_id, from_status, to_status)
                 VALUES ($1, $2, NULL, 'open')`,
        values: [ticketId, authorId],
      });
      await client.query({
        text: `INSERT INTO ticket_events (ticket_id, actor_user_id, from_status, to_status, note)
                 VALUES ($1, $2, 'open', 'in_progress', 'why')`,
        values: [ticketId, authorId],
      });
      await expect(
        client.query({
          text: `INSERT INTO ticket_events (ticket_id, from_status, to_status) VALUES ($1, 'open', 'archived')`,
          values: [ticketId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      // Replies FK-cascade off the ticket.
      await client.query({
        text: `INSERT INTO ticket_replies (ticket_id, author_user_id, body) VALUES ($1, $2, 'r')`,
        values: [ticketId, authorId],
      });
    });

    it('notification_outbox_event_type_enum admits ticket_created (preservation)', async () => {
      await client.query(
        `INSERT INTO notification_outbox (event_type, payload) VALUES ('ticket_created', '{}'::jsonb)`,
      );
      // The prior values still validate (rebuild preserved them).
      await client.query(
        `INSERT INTO notification_outbox (event_type, payload) VALUES ('smart_degraded', '{}'::jsonb)`,
      );
      // (`ticket_replied` was this test's rejected example until migration 0049 legalized it — ADR-060.)
      await expect(
        client.query(
          `INSERT INTO notification_outbox (event_type, payload) VALUES ('ticket_eaten', '{}'::jsonb)`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM notification_outbox WHERE event_type IN ('ticket_created','smart_degraded')`,
      );
    });

    it('the retired messages board table is GONE (Q-03 — rows were test data)', async () => {
      const reg = await client.query(`SELECT to_regclass('public.messages') AS t`);
      expect(reg.rows[0].t).toBeNull();
      // The grant tables that now gate the Helpdesk survived untouched.
      const grants = await client.query(
        `SELECT to_regclass('public.role_message_action_grants') AS a,
                to_regclass('public.role_bulletin_view_grants') AS b`,
      );
      expect(grants.rows[0].a).not.toBeNull();
      expect(grants.rows[0].b).not.toBeNull();
    });
  });

  // ADR-027 / DESIGN-004 D-15 (migration 0019) — the MOTD reuses the app_settings store, so the
  // app_settings.key CHECK is relaxed to admit 'motd' (preserving the prior two keys).
  describe('0019 MOTD app_setting key (ADR-027 — CHECK relax, preservation)', () => {
    it('app_settings_key_enum admits motd + the prior keys, rejects unknown', async () => {
      for (const key of ['trash_skip_admin_gate', 'trash_default_window_days', 'motd']) {
        await client.query({
          text: `INSERT INTO app_settings (key, value) VALUES ($1, '{}'::jsonb)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          values: [key],
        });
      }
      await expect(
        client.query(`INSERT INTO app_settings (key, value) VALUES ('bogus_key', '{}'::jsonb)`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM app_settings WHERE key IN ('trash_skip_admin_gate','trash_default_window_days','motd')`,
      );
    });
  });

  // ADR-034 / DESIGN-015 (migration 0024) — the Pushover notification outbox + two CHECK relaxes.
  describe('0024 Pushover notify outbox (ADR-034 — new table + CHECK relaxes)', () => {
    it('creates notification_outbox with the partial due index', async () => {
      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'notification_outbox'`,
      );
      const names = cols.rows.map((r) => r.column_name as string);
      for (const c of [
        'id',
        'channel',
        'event_type',
        'payload',
        'created_at',
        'earliest_send_at',
        'sent_at',
        'attempts',
        'last_error',
      ]) {
        expect(names).toContain(c);
      }
      const idx = await client.query(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'notification_outbox'`,
      );
      expect(idx.rows.map((r) => r.indexname)).toContain('notification_outbox_due_idx');
    });

    it('notification_outbox CHECKs admit the known channel/event types, reject unknown', async () => {
      await client.query(`INSERT INTO notification_outbox (event_type) VALUES ('batch_created')`);
      await client.query(
        `INSERT INTO notification_outbox (channel, event_type) VALUES ('pushover', 'batch_leaving_soon_reminder')`,
      );
      await expect(
        client.query(
          `INSERT INTO notification_outbox (channel, event_type) VALUES ('sms', 'batch_created')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        client.query(`INSERT INTO notification_outbox (event_type) VALUES ('bogus_event')`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM notification_outbox`);
    });

    it('app_settings_key_enum admits notify_window + the prior keys (preservation)', async () => {
      for (const key of ['trash_skip_admin_gate', 'space_policy', 'notify_window']) {
        await client.query({
          text: `INSERT INTO app_settings (key, value) VALUES ($1, '{}'::jsonb)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          values: [key],
        });
      }
      await expect(
        client.query(`INSERT INTO app_settings (key, value) VALUES ('nope_key', '{}'::jsonb)`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM app_settings WHERE key IN ('trash_skip_admin_gate','space_policy','notify_window')`,
      );
    });

    it('sync_runs_run_kind_enum admits notify-outbox + the prior kinds (preservation)', async () => {
      for (const kind of ['full', 'trash-batch-sweep', 'space-policy', 'notify-outbox']) {
        await client.query({
          text: `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', $1, 'running')`,
          values: [kind],
        });
      }
      await expect(
        client.query(
          `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'bogus-mode', 'running')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'notify-outbox'`);
    });
  });

  describe('0027 Trash candidate read-model (ADR-035 — snapshot + state tables)', () => {
    it('creates trash_candidates (kind CHECK + kind index) and trash_candidates_state', async () => {
      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'trash_candidates'`,
      );
      const names = cols.rows.map((r) => r.column_name as string);
      for (const c of [
        'id',
        'media_kind',
        'collection_id',
        'collection_title',
        'delete_after_days',
        'maintainerr_media_id',
        'tmdb_id',
        'tvdb_id',
        'size_bytes',
        'add_date',
        'ord',
      ]) {
        expect(names).toContain(c);
      }
      const idx = await client.query(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'trash_candidates'`,
      );
      expect(idx.rows.map((r) => r.indexname)).toContain('trash_candidates_kind_idx');
      const stateCols = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'trash_candidates_state'`,
      );
      expect(stateCols.rows.map((r) => r.column_name as string).sort()).toEqual([
        'item_count',
        'media_kind',
        'refreshed_at',
        'total_size_bytes',
      ]);
    });

    it('both tables reject an unknown media_kind (movie|tv only — R-87)', async () => {
      await client.query(
        `INSERT INTO trash_candidates (media_kind, collection_id) VALUES ('movie', 1)`,
      );
      await expect(
        client.query(
          `INSERT INTO trash_candidates (media_kind, collection_id) VALUES ('music', 1)`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        client.query(
          `INSERT INTO trash_candidates_state (media_kind, refreshed_at, item_count, total_size_bytes)
           VALUES ('music', now(), 0, 0)`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM trash_candidates`);
    });
  });

  // DESIGN-015 amendment (migration 0030) — the final-warning push + honest sweep copy: two CHECK
  // relaxes that must admit the new values AND preserve every prior one.
  describe('0030 final-warning outbox (DESIGN-015 amendment — CHECK relaxes, preservation)', () => {
    it('notification_outbox event_type admits batch_final_warning + the prior events, rejects unknown', async () => {
      for (const evt of [
        'batch_created',
        'batch_leaving_soon',
        'batch_leaving_soon_reminder',
        'batch_final_warning',
        'batch_swept',
      ]) {
        await client.query({
          text: `INSERT INTO notification_outbox (event_type) VALUES ($1)`,
          values: [evt],
        });
      }
      await expect(
        client.query(`INSERT INTO notification_outbox (event_type) VALUES ('bogus_event')`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM notification_outbox`);
    });

    it('app_settings_key_enum admits final_warning + the prior keys (preservation)', async () => {
      for (const key of ['motd', 'notify_window', 'pool_refresh_after_save', 'final_warning']) {
        await client.query({
          text: `INSERT INTO app_settings (key, value) VALUES ($1, '{}'::jsonb)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          values: [key],
        });
      }
      await expect(
        client.query(`INSERT INTO app_settings (key, value) VALUES ('nope_key', '{}'::jsonb)`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM app_settings WHERE key IN ('motd','notify_window','pool_refresh_after_save','final_warning')`,
      );
    });
  });

  // ADR-037 / DESIGN-016 (migration 0031) — the Metrics foundation: a new roles.metrics_level column +
  // three CHECK relaxes (permission_audit action, role_section_permissions section, app_settings key).
  describe('0031 metrics foundation (ADR-037 — column + CHECK relaxes, preservation)', () => {
    const DEFAULT_ROLE = '11111111-1111-4111-8111-111111111111';
    const ADMIN_ROLE = '22222222-2222-4222-8222-222222222222';

    it('roles.metrics_level exists, defaults limited, seeds admin to full, and is CHECK-enforced', async () => {
      const seed = await client.query(`SELECT metrics_level FROM roles WHERE id = '${ADMIN_ROLE}'`);
      expect(seed.rows[0].metrics_level).toBe('full'); // migration seeds is_admin ⇒ full
      const def = await client.query(
        `SELECT metrics_level FROM roles WHERE id = '${DEFAULT_ROLE}'`,
      );
      expect(def.rows[0].metrics_level).toBe('limited'); // column default
      for (const level of ['full', 'limited']) {
        await client.query({
          text: `UPDATE roles SET metrics_level = $1 WHERE id = '${DEFAULT_ROLE}'`,
          values: [level],
        });
      }
      await expect(
        client.query(`UPDATE roles SET metrics_level = 'bogus' WHERE id = '${DEFAULT_ROLE}'`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`UPDATE roles SET metrics_level = 'limited' WHERE id = '${DEFAULT_ROLE}'`);
    });

    it('role_section_permissions_section_enum admits the new metrics section, rejects unknown', async () => {
      await client.query(
        `INSERT INTO role_section_permissions (role_id, section_id, level)
           VALUES ('${DEFAULT_ROLE}', 'metrics', 'read_only')
           ON CONFLICT (role_id, section_id) DO UPDATE SET level = EXCLUDED.level`,
      );
      await expect(
        client.query({
          text: `INSERT INTO role_section_permissions (role_id, section_id, level)
                   VALUES ('${DEFAULT_ROLE}', 'nope_section', 'read_only')`,
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM role_section_permissions WHERE role_id = '${DEFAULT_ROLE}' AND section_id = 'metrics'`,
      );
    });

    it('permission_audit_action_enum admits update_role_metrics_level + prior actions', async () => {
      for (const action of ['update_message_actions', 'update_role_metrics_level']) {
        await client.query({
          text: `INSERT INTO permission_audit (action) VALUES ($1)`,
          values: [action],
        });
      }
      await expect(
        client.query(`INSERT INTO permission_audit (action) VALUES ('bogus_action')`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM permission_audit WHERE action IN ('update_message_actions','update_role_metrics_level')`,
      );
    });

    it('app_settings_key_enum admits the WAN capacity keys + the prior keys (preservation)', async () => {
      for (const key of ['final_warning', 'upload_capacity_mbps', 'download_capacity_mbps']) {
        await client.query({
          text: `INSERT INTO app_settings (key, value) VALUES ($1, '300'::jsonb)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          values: [key],
        });
      }
      await expect(
        client.query(`INSERT INTO app_settings (key, value) VALUES ('nope_key', '{}'::jsonb)`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM app_settings WHERE key IN ('final_warning','upload_capacity_mbps','download_capacity_mbps')`,
      );
    });
  });

  // ADR-038 / DESIGN-017 (migration 0032) — the ytdl-sub Library section: ONE CHECK relax admitting the
  // new 'ytdlsub' role_section_permissions section (visibility; ships Admin-only). No new column/table.
  describe('0032 ytdl-sub section (ADR-038 — role_section_permissions CHECK relax, preservation)', () => {
    const DEFAULT_ROLE = '11111111-1111-4111-8111-111111111111';

    it('role_section_permissions_section_enum admits the new ytdlsub section + prior sections, rejects unknown', async () => {
      for (const section of ['metrics', 'ytdlsub']) {
        await client.query(
          `INSERT INTO role_section_permissions (role_id, section_id, level)
             VALUES ('${DEFAULT_ROLE}', '${section}', 'read_only')
             ON CONFLICT (role_id, section_id) DO UPDATE SET level = EXCLUDED.level`,
        );
      }
      await expect(
        client.query({
          text: `INSERT INTO role_section_permissions (role_id, section_id, level)
                   VALUES ('${DEFAULT_ROLE}', 'nope_section', 'read_only')`,
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM role_section_permissions WHERE role_id = '${DEFAULT_ROLE}' AND section_id IN ('metrics','ytdlsub')`,
      );
    });
  });

  // ADR-044 / DESIGN-022 (migration 0035) — the AI usage mirror: a new ai_usage_chats table + ONE
  // sync_runs.run_kind CHECK relax admitting 'ai-usage-sync'. Additive; no existing table altered.
  describe('0035 AI usage chats (ADR-044 — new table + run_kind CHECK relax, preservation)', () => {
    it('creates ai_usage_chats with the identity + aggregate columns and both indexes', async () => {
      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'ai_usage_chats'`,
      );
      const names = cols.rows.map((r) => r.column_name as string);
      for (const expected of [
        'owui_chat_id',
        'owui_user_id',
        'user_name',
        'title',
        'models',
        'image_count',
        'total_duration_ms',
        'chat_created_at',
      ]) {
        expect(names).toContain(expected);
      }
      const idx = await client.query(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'ai_usage_chats'`,
      );
      const idxNames = idx.rows.map((r) => r.indexname as string);
      expect(idxNames).toContain('ai_usage_chats_created_idx');
      expect(idxNames).toContain('ai_usage_chats_user_idx');
    });

    it('upserts a row by owui_chat_id (models jsonb round-trips)', async () => {
      await client.query(
        `INSERT INTO ai_usage_chats
           (owui_chat_id, owui_user_id, models, image_count, total_duration_ms, chat_created_at, chat_updated_at)
         VALUES ('c1', 'u1', '["gpt-oss:latest"]'::jsonb, 2, 1500, now(), now())
         ON CONFLICT (owui_chat_id) DO UPDATE SET image_count = EXCLUDED.image_count`,
      );
      const row = await client.query(
        `SELECT models, image_count FROM ai_usage_chats WHERE owui_chat_id = 'c1'`,
      );
      expect(row.rows[0].image_count).toBe(2);
      expect(row.rows[0].models).toEqual(['gpt-oss:latest']);
      await client.query(`DELETE FROM ai_usage_chats WHERE owui_chat_id = 'c1'`);
    });

    it('sync_runs_run_kind_enum admits ai-usage-sync + the prior kinds (preservation)', async () => {
      for (const kind of ['smart-alerts', 'poster-guard', 'ai-usage-sync']) {
        await client.query({
          text: `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', $1, 'running')`,
          values: [kind],
        });
      }
      await expect(
        client.query(
          `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'bogus-mode', 'running')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'ai-usage-sync'`);
    });
  });

  // ADR-045 / DESIGN-023 (migration 0036) — the Authentik role portal: roles.synced_tier column (Family
  // backfilled true) + three new tables (authentik_users / pending_role_assignments / authentik_group_audit)
  // + three CHECK relaxes (sync_runs.run_kind, permission_audit.action, app_settings.key). Additive.
  describe('0036 authentik role portal (ADR-045 — column + new tables + CHECK relaxes, preservation)', () => {
    const DEFAULT_ROLE = '11111111-1111-4111-8111-111111111111';

    it('roles.synced_tier exists (default false); the seeded Family role is backfilled true', async () => {
      const fam = await client.query(`SELECT synced_tier FROM roles WHERE name = 'Family'`);
      expect(fam.rows[0].synced_tier).toBe(true); // migration backfills Family
      const def = await client.query(`SELECT synced_tier FROM roles WHERE id = '${DEFAULT_ROLE}'`);
      expect(def.rows[0].synced_tier).toBe(false); // Admin/Default stay app-local (column default)
    });

    it('creates the three portal tables', async () => {
      const tables = await client.query(
        `SELECT table_name FROM information_schema.tables
           WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      );
      const names = tables.rows.map((r) => r.table_name as string);
      for (const expected of [
        'authentik_users',
        'pending_role_assignments',
        'authentik_group_audit',
      ]) {
        expect(names).toContain(expected);
      }
    });

    it('authentik_users_type_enum admits the 3 types, rejects unknown', async () => {
      let pk = 900100;
      for (const type of ['external', 'internal', 'internal_service_account']) {
        await client.query({
          text: `INSERT INTO authentik_users (pk, username, user_type) VALUES ($1, 'u', $2)`,
          values: [pk++, type],
        });
      }
      await expect(
        client.query(
          `INSERT INTO authentik_users (pk, username, user_type) VALUES (900199, 'u', 'robot')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM authentik_users WHERE pk >= 900100 AND pk < 900200`);
    });

    it('authentik_group_audit_action_enum admits the 4 actions, rejects unknown', async () => {
      for (const action of ['add_member', 'remove_member', 'create_group', 'ensure_owui_group']) {
        await client.query({
          text: `INSERT INTO authentik_group_audit (action, group_name) VALUES ($1, 'family')`,
          values: [action],
        });
      }
      await expect(
        client.query(
          `INSERT INTO authentik_group_audit (action, group_name) VALUES ('nuke_group', 'family')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM authentik_group_audit WHERE group_name = 'family'`);
    });

    it('sync_runs_run_kind_enum admits authentik-users + the prior kinds (preservation)', async () => {
      for (const kind of ['ai-usage-sync', 'authentik-users']) {
        await client.query({
          text: `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', $1, 'running')`,
          values: [kind],
        });
      }
      await expect(
        client.query(
          `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'bogus-mode', 'running')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'authentik-users'`);
    });

    it('permission_audit_action_enum admits assign_pending_role + the prior actions (preservation)', async () => {
      for (const action of ['update_role_metrics_level', 'assign_pending_role']) {
        await client.query({
          text: `INSERT INTO permission_audit (action) VALUES ($1)`,
          values: [action],
        });
      }
      await expect(
        client.query(`INSERT INTO permission_audit (action) VALUES ('bogus_action')`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM permission_audit WHERE action IN ('update_role_metrics_level','assign_pending_role')`,
      );
    });

    it('app_settings_key_enum admits the two Authentik keys + the prior keys (preservation)', async () => {
      for (const key of [
        'download_capacity_mbps',
        'authentik_owned_groups',
        'authentik_group_map',
      ]) {
        await client.query({
          text: `INSERT INTO app_settings (key, value) VALUES ($1, '{}'::jsonb)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          values: [key],
        });
      }
      await expect(
        client.query(`INSERT INTO app_settings (key, value) VALUES ('nope_key', '{}'::jsonb)`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM app_settings WHERE key IN ('download_capacity_mbps','authentik_owned_groups','authentik_group_map')`,
      );
    });
  });

  // ADR-054 / DESIGN-027 (migration 0041, PLAN-039) — the MAM governor gate state: a new single-row
  // mam_gate_state table (singleton CHECK) + two CHECK relaxes (sync_runs.run_kind admits 'mam-governor';
  // notification_outbox.event_type admits the three governor push types). Additive; preservation-checked.
  describe('0041 MAM governor gate state (ADR-054 — new table + CHECK relaxes, preservation)', () => {
    it('creates mam_gate_state with the singleton CHECK (id must be mam)', async () => {
      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'mam_gate_state'`,
      );
      const names = cols.rows.map((r) => r.column_name as string);
      for (const c of [
        'id',
        'gate_open',
        'count_ok',
        'unsatisfied_count',
        'downloading_count',
        'seeding_under72_count',
        'limit_value',
        'buffer_value',
        'threshold',
        'headroom',
        'zero_headroom_since',
        'pinned_alerted_at',
        'last_event_type',
        'updated_at',
      ]) {
        expect(names).toContain(c);
      }
      // The singleton row inserts; a second (id <> 'mam') row is rejected by the CHECK.
      await client.query(
        `INSERT INTO mam_gate_state (gate_open, count_ok, unsatisfied_count, downloading_count,
           seeding_under72_count, limit_value, buffer_value, threshold, headroom)
         VALUES (true, true, 13, 0, 13, 20, 5, 15, 7)`,
      );
      await expect(
        client.query(
          `INSERT INTO mam_gate_state (id, gate_open, count_ok, unsatisfied_count, downloading_count,
             seeding_under72_count, limit_value, buffer_value, threshold, headroom)
           VALUES ('other', true, true, 0, 0, 0, 20, 5, 15, 20)`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM mam_gate_state`);
    });

    it('sync_runs_run_kind_enum admits mam-governor + the prior kinds (preservation)', async () => {
      for (const kind of ['plex-match', 'books-sync', 'mam-governor']) {
        await client.query({
          text: `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', $1, 'running')`,
          values: [kind],
        });
      }
      await expect(
        client.query(
          `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'bogus-mode', 'running')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'mam-governor'`);
    });

    it('notification_outbox_event_type_enum admits the three governor events + the prior ones', async () => {
      for (const evt of [
        'mam_gate_paused',
        'mam_gate_resumed',
        'mam_gate_stuck',
        'ticket_created',
        'smart_degraded',
      ]) {
        await client.query({
          text: `INSERT INTO notification_outbox (event_type) VALUES ($1)`,
          values: [evt],
        });
      }
      await expect(
        client.query(`INSERT INTO notification_outbox (event_type) VALUES ('mam_bogus')`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM notification_outbox`);
    });
  });

  // ADR-082 / DESIGN-027 D-09+D-10 (migration 0074, PLAN-040) — the trend-aware dead band + DB-backed
  // config: three new NULLABLE mam_gate_state columns (last_observed_count/at + last_delta) and ONE
  // app_settings.key CHECK relax admitting 'mam_governor_config'. Additive; preservation-checked.
  describe('0074 MAM governor trend + config (ADR-082 — new columns + app_settings CHECK relax)', () => {
    it('mam_gate_state gains the three nullable trend columns (existing rows validate with NULLs)', async () => {
      const cols = await client.query(
        `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'mam_gate_state'`,
      );
      const byName = new Map(cols.rows.map((r) => [r.column_name as string, r.is_nullable as string]));
      for (const c of ['last_observed_count', 'last_observed_at', 'last_delta']) {
        expect(byName.has(c)).toBe(true);
        expect(byName.get(c)).toBe('YES'); // nullable — the trend override is disabled until a good sample
      }
      // The singleton row still inserts WITHOUT the new columns (they default NULL) — first sight is safe.
      await client.query(
        `INSERT INTO mam_gate_state (gate_open, count_ok, unsatisfied_count, downloading_count,
           seeding_under72_count, limit_value, buffer_value, threshold, headroom)
         VALUES (true, true, 8, 0, 8, 20, 5, 15, 12)`,
      );
      const row = await client.query(
        `SELECT last_observed_count, last_observed_at, last_delta FROM mam_gate_state WHERE id = 'mam'`,
      );
      expect(row.rows[0].last_observed_count).toBeNull();
      expect(row.rows[0].last_observed_at).toBeNull();
      expect(row.rows[0].last_delta).toBeNull();
      // ...and the trend columns accept integers / a timestamp.
      await client.query(
        `UPDATE mam_gate_state SET last_observed_count = 8, last_observed_at = now(), last_delta = -3 WHERE id = 'mam'`,
      );
      await client.query(`DELETE FROM mam_gate_state`);
    });

    it('app_settings_key_enum admits mam_governor_config + the prior keys, rejects unknown', async () => {
      for (const key of ['collection_size_cap', 'space_policy', 'mam_governor_config']) {
        await client.query({
          text: `INSERT INTO app_settings (key, value) VALUES ($1, '{}'::jsonb)
                   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          values: [key],
        });
      }
      await expect(
        client.query(`INSERT INTO app_settings (key, value) VALUES ('bogus_gov_key', '{}'::jsonb)`),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(
        `DELETE FROM app_settings WHERE key IN ('collection_size_cap','space_policy','mam_governor_config')`,
      );
    });
  });

  // ADR-055 / DESIGN-028 (migration 0045) — the Integration tables + three CHECK relaxes. Additive.
  describe('0045 Goodreads integrations (ADR-055 — three tables + section/run-kind/audit CHECKs)', () => {
    const DEFAULT_ROLE = '11111111-1111-4111-8111-111111111111';

    it('creates the three tables with their key columns', async () => {
      const cols = await client.query(
        `SELECT table_name, column_name FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name IN ('user_integrations','integration_shelf_items','book_requests')`,
      );
      const has = (t: string, c: string) =>
        cols.rows.some((r) => r.table_name === t && r.column_name === c);
      expect(has('user_integrations', 'external_user_id')).toBe(true);
      expect(has('user_integrations', 'status')).toBe(true);
      expect(has('integration_shelf_items', 'gb_volume_id')).toBe(true);
      expect(has('integration_shelf_items', 'deleted_at')).toBe(true);
      expect(has('book_requests', 'ebook_status')).toBe(true);
      expect(has('book_requests', 'audio_status')).toBe(true);
      expect(has('book_requests', 'unroutable_reason')).toBe(true);
    });

    it('book_requests status CHECKs reject an unknown status', async () => {
      const user = await client.query(
        `INSERT INTO users (email, display_name) VALUES ('int-mig@example.com', 'Int') RETURNING id`,
      );
      const uid = user.rows[0].id as string;
      const integ = await client.query({
        text: `INSERT INTO user_integrations (user_id, provider, external_user_id, status)
                 VALUES ($1, 'goodreads', '202652880', 'linked') RETURNING id`,
        values: [uid],
      });
      const iid = integ.rows[0].id as string;
      const shelf = await client.query({
        text: `INSERT INTO integration_shelf_items (integration_id, shelf, external_book_id, title)
                 VALUES ($1, 'to-read', 'b1', 'A Book') RETURNING id`,
        values: [iid],
      });
      const sid = shelf.rows[0].id as string;
      await expect(
        client.query({
          text: `INSERT INTO book_requests (integration_id, shelf_item_id, title, ebook_status)
                   VALUES ($1, $2, 'A Book', 'bogus')`,
          values: [iid, sid],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query({ text: `DELETE FROM user_integrations WHERE id = $1`, values: [iid] });
      await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [uid] });
    });

    it('role_section_permissions admits integrations, rejects unknown', async () => {
      await client.query(
        `INSERT INTO role_section_permissions (role_id, section_id, level)
           VALUES ('${DEFAULT_ROLE}', 'integrations', 'read_only')
           ON CONFLICT (role_id, section_id) DO UPDATE SET level = EXCLUDED.level`,
      );
      await client.query(
        `DELETE FROM role_section_permissions WHERE role_id = '${DEFAULT_ROLE}' AND section_id = 'integrations'`,
      );
    });

    it('sync_runs admits goodreads-sync', async () => {
      await client.query(
        `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'goodreads-sync', 'running')`,
      );
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'goodreads-sync'`);
    });

    it('permission_audit admits the three integration actions', async () => {
      for (const action of ['link_integration', 'unlink_integration', 'request_book_search']) {
        await client.query({
          text: `INSERT INTO permission_audit (action) VALUES ($1)`,
          values: [action],
        });
      }
      await client.query(
        `DELETE FROM permission_audit WHERE action IN ('link_integration','unlink_integration','request_book_search')`,
      );
    });
  });

  describe('0049 ticket email notifications (ADR-060 — notification_preferences + channel/event CHECK relaxes)', () => {
    it('notification_preferences exists with the one-row-per-user unique + cascade', async () => {
      const userId = (
        await client.query(
          `INSERT INTO users (email, display_name) VALUES ('pref-mig@example.com', 'Pref Mig') RETURNING id`,
        )
      ).rows[0].id;
      await client.query({
        text: `INSERT INTO notification_preferences (user_id, email_ticket_updates) VALUES ($1, true)`,
        values: [userId],
      });
      // Unique per user — a second row for the same user violates.
      await expect(
        client.query({
          text: `INSERT INTO notification_preferences (user_id) VALUES ($1)`,
          values: [userId],
        }),
      ).rejects.toMatchObject({ code: '23505' });
      // Cascade on user delete.
      await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [userId] });
      const left = await client.query({
        text: `SELECT count(*)::int AS n FROM notification_preferences WHERE user_id = $1`,
        values: [userId],
      });
      expect(left.rows[0].n).toBe(0);
    });

    it('the channel CHECK admits email (and still rejects an unknown channel)', async () => {
      await client.query(
        `INSERT INTO notification_outbox (channel, event_type, payload) VALUES ('email', 'ticket_created', '{"to":"a@x.com"}'::jsonb)`,
      );
      await expect(
        client.query(
          `INSERT INTO notification_outbox (channel, event_type, payload) VALUES ('sms', 'ticket_created', '{}'::jsonb)`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query(`DELETE FROM notification_outbox WHERE channel = 'email'`);
    });

    it('the event-type CHECK admits ticket_replied + ticket_status_changed (preservation intact)', async () => {
      for (const et of ['ticket_replied', 'ticket_status_changed', 'ticket_created']) {
        await client.query({
          text: `INSERT INTO notification_outbox (event_type, payload) VALUES ($1, '{}'::jsonb)`,
          values: [et],
        });
      }
      await client.query(
        `DELETE FROM notification_outbox WHERE event_type IN ('ticket_replied','ticket_status_changed','ticket_created')`,
      );
    });
  });

  describe('0050 failure digest (ADR-060 follow-up — event-type + run-kind CHECK relaxes)', () => {
    it('admits activity_failure_digest + failure-digest (preservation intact)', async () => {
      await client.query(
        `INSERT INTO notification_outbox (channel, event_type, payload) VALUES ('email', 'activity_failure_digest', '{"to":"a@x.com"}'::jsonb)`,
      );
      await client.query(
        `DELETE FROM notification_outbox WHERE event_type = 'activity_failure_digest'`,
      );
      await client.query(
        `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'failure-digest', 'running')`,
      );
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'failure-digest'`);
    });
  });

  describe('0051 ticket media locator (ADR-061 — columns + kind CHECK + the Q-03 delete)', () => {
    it('accepts a locator row, rejects an unknown kind, and the old tickets are GONE', async () => {
      const authorId = (
        await client.query(
          `INSERT INTO users (email, display_name) VALUES ('locator-mig@example.com', 'Loc Mig') RETURNING id`,
        )
      ).rows[0].id;
      await client.query({
        text: `INSERT INTO tickets (author_user_id, title, body, category, target_kind, target_child_id, target_season, target_episode, target_label)
               VALUES ($1, 't', 'b', 'audio', 'episode', 42, 6, 2, 'S06E02 · Rich')`,
        values: [authorId],
      });
      await expect(
        client.query({
          text: `INSERT INTO tickets (author_user_id, title, body, category, target_kind) VALUES ($1, 't', 'b', 'audio', 'scene')`,
          values: [authorId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [authorId] });
    });
  });

  describe('0052 books fix (ADR-062 — fix aggregate + grants + audit CHECK)', () => {
    it('accepts a fix row, enforces reason-text-iff-other, and admits the new audit actions', async () => {
      const userId = (
        await client.query(
          `INSERT INTO users (email, display_name) VALUES ('bookfix-mig@example.com', 'Fix Mig') RETURNING id`,
        )
      ).rows[0].id;
      const itemId = (
        await client.query(
          `INSERT INTO books_items (source, media_kind, external_id, library_id, library_name, title, sort_title, deep_link_url)
           VALUES ('kavita', 'book', 'mig-ext-1', '1', 'EBooks', 'Fix Target', 'fix target', 'http://kavita/x') RETURNING id`,
        )
      ).rows[0].id;
      await client.query({
        text: `INSERT INTO book_fix_requests (requester_id, books_item_id, source, external_id, media_kind, title_snapshot, route, reason)
               VALUES ($1, $2, 'kavita', 'mig-ext-1', 'book', 'Fix Target', 'lazylibrarian', 'wrong_language')`,
        values: [userId, itemId],
      });
      // reason 'other' REQUIRES reason_text (and vice versa).
      await expect(
        client.query({
          text: `INSERT INTO book_fix_requests (requester_id, books_item_id, source, external_id, media_kind, title_snapshot, route, reason)
                 VALUES ($1, $2, 'kavita', 'mig-ext-1', 'book', 'Fix Target', 'lazylibrarian', 'other')`,
          values: [userId, itemId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      // grants: a fix_book row inserts; an unknown action rejects.
      const roleId = (await client.query(`SELECT id FROM roles WHERE name = 'Default'`)).rows[0].id;
      await client.query({
        text: `INSERT INTO role_books_action_grants (role_id, action) VALUES ($1, 'fix_book')`,
        values: [roleId],
      });
      await expect(
        client.query({
          text: `INSERT INTO role_books_action_grants (role_id, action) VALUES ($1, 'delete_book')`,
          values: [roleId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      for (const action of ['request_book_fix', 'update_book_actions']) {
        await client.query({
          text: `INSERT INTO permission_audit (action) VALUES ($1)`,
          values: [action],
        });
      }
      // cleanup (books_item is RESTRICT-referenced — remove the fix rows first).
      await client.query({
        text: `DELETE FROM role_books_action_grants WHERE role_id = $1`,
        values: [roleId],
      });
      await client.query(
        `DELETE FROM permission_audit WHERE action IN ('request_book_fix','update_book_actions')`,
      );
      await client.query({
        text: `DELETE FROM book_fix_requests WHERE books_item_id = $1`,
        values: [itemId],
      });
      await client.query({ text: `DELETE FROM books_items WHERE id = $1`, values: [itemId] });
      await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [userId] });
    });
  });

  describe('0053 mirrored Plex collections (ADR-064 — two derived-cache tables + run-kind CHECK)', () => {
    it('accepts a collection + member, enforces the identity uniques, and cascades cleanly', async () => {
      // A plex_libraries row to hang the collection off (the servers are seeded by migration 0010).
      const serverId = (await client.query(`SELECT id FROM plex_servers WHERE slug = 'haynesops'`))
        .rows[0].id;
      const libId = (
        await client.query({
          text: `INSERT INTO plex_libraries (server_id, section_key, name, media_type)
                 VALUES ($1, '91', 'HOps Movies (mig)', 'movie') RETURNING id`,
          values: [serverId],
        })
      ).rows[0].id;
      const colId = (
        await client.query({
          text: `INSERT INTO plex_collections (plex_library_id, rating_key, title, child_count)
                 VALUES ($1, '77001', 'IMDb Top 250', 250) RETURNING id`,
          values: [libId],
        })
      ).rows[0].id;
      // Identity — a second row for the same (library, rating_key) violates.
      await expect(
        client.query({
          text: `INSERT INTO plex_collections (plex_library_id, rating_key, title) VALUES ($1, '77001', 'Renamed')`,
          values: [libId],
        }),
      ).rejects.toMatchObject({ code: '23505' });
      await client.query({
        text: `INSERT INTO plex_collection_members (collection_id, rating_key, sort_order) VALUES ($1, '9001', 0)`,
        values: [colId],
      });
      await expect(
        client.query({
          text: `INSERT INTO plex_collection_members (collection_id, rating_key, sort_order) VALUES ($1, '9001', 1)`,
          values: [colId],
        }),
      ).rejects.toMatchObject({ code: '23505' });
      // Cascade: deleting the LIBRARY removes the collection AND its members.
      await client.query({ text: `DELETE FROM plex_libraries WHERE id = $1`, values: [libId] });
      const left = await client.query({
        text: `SELECT (SELECT count(*)::int FROM plex_collections WHERE id = $1) AS cols,
                      (SELECT count(*)::int FROM plex_collection_members WHERE collection_id = $1) AS members`,
        values: [colId],
      });
      expect(left.rows[0]).toEqual({ cols: 0, members: 0 });
    });

    it('sync_runs.run_kind admits collections-sync (parity — the mode writes no row itself)', async () => {
      await client.query(
        `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'collections-sync', 'running')`,
      );
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'collections-sync'`);
    });
  });

  // ADR-065 / DESIGN-036 (migration 0054) — the format-pairing surfaces: books_format_pairs + the
  // book_requests system-want widening + the run-kind CHECK relax. Additive.
  describe('0054 format pairing (ADR-065 — pair cache + system wants + run-kind CHECK)', () => {
    async function seedBooksItem(
      externalId: string,
      mediaKind: 'book' | 'audiobook',
    ): Promise<string> {
      const source = mediaKind === 'audiobook' ? 'audiobookshelf' : 'kavita';
      const row = await client.query({
        text: `INSERT INTO books_items (source, media_kind, external_id, library_id, library_name, title, sort_title, author, deep_link_url)
               VALUES ($1, $2, $3, '1', 'Lib', 'Pairing Target', 'pairing target', 'An Author', 'http://x') RETURNING id`,
        values: [source, mediaKind, externalId],
      });
      return row.rows[0].id as string;
    }

    it('books_format_pairs accepts a pair, enforces per-side uniques + the matched_via CHECK, cascades', async () => {
      const bookId = await seedBooksItem('pair-b1', 'book');
      const audioId = await seedBooksItem('pair-a1', 'audiobook');
      const audioId2 = await seedBooksItem('pair-a2', 'audiobook');
      await client.query({
        text: `INSERT INTO books_format_pairs (book_item_id, audio_item_id, matched_via) VALUES ($1, $2, 'title_author')`,
        values: [bookId, audioId],
      });
      // The book side is UNIQUE — a second pair for the same book violates.
      await expect(
        client.query({
          text: `INSERT INTO books_format_pairs (book_item_id, audio_item_id, matched_via) VALUES ($1, $2, 'title_author')`,
          values: [bookId, audioId2],
        }),
      ).rejects.toMatchObject({ code: '23505' });
      // matched_via is CHECK-constrained.
      const bookId2 = await seedBooksItem('pair-b2', 'book');
      await expect(
        client.query({
          text: `INSERT INTO books_format_pairs (book_item_id, audio_item_id, matched_via) VALUES ($1, $2, 'vibes')`,
          values: [bookId2, audioId2],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      // Deleting a side cascades the pair away.
      await client.query({ text: `DELETE FROM books_items WHERE id = $1`, values: [audioId] });
      const left = await client.query({
        text: `SELECT count(*)::int AS n FROM books_format_pairs WHERE book_item_id = $1`,
        values: [bookId],
      });
      expect(left.rows[0].n).toBe(0);
      await client.query(
        `DELETE FROM books_items WHERE external_id IN ('pair-b1','pair-a2','pair-b2')`,
      );
    });

    it('book_requests admits an origin=pairing SYSTEM want (null keys) and enforces origin coherence + the partial unique', async () => {
      const anchorId = await seedBooksItem('pair-anchor', 'book');
      // A pairing want: no integration, no shelf item — the anchor carries the identity.
      await client.query({
        text: `INSERT INTO book_requests (origin, pairing_books_item_id, title, author, ebook_status, audio_status)
               VALUES ('pairing', $1, 'Pairing Target', 'An Author', 'landed', 'requested')`,
        values: [anchorId],
      });
      // ONE pairing want per anchor item (lifetime) — the partial unique rejects a second.
      await expect(
        client.query({
          text: `INSERT INTO book_requests (origin, pairing_books_item_id, title) VALUES ('pairing', $1, 'Pairing Target')`,
          values: [anchorId],
        }),
      ).rejects.toMatchObject({ code: '23505' });
      // Coherence: a pairing want without its anchor is not representable …
      await expect(
        client.query(`INSERT INTO book_requests (origin, title) VALUES ('pairing', 'No Anchor')`),
      ).rejects.toMatchObject({ code: '23514' });
      // … nor a goodreads want without its shelf/integration keys …
      await expect(
        client.query(`INSERT INTO book_requests (title) VALUES ('Keyless Goodreads')`),
      ).rejects.toMatchObject({ code: '23514' });
      // … nor an unknown origin.
      await expect(
        client.query({
          text: `INSERT INTO book_requests (origin, pairing_books_item_id, title) VALUES ('estate', $1, 'Bad Origin')`,
          values: [anchorId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      // The anchor cascade cleans the want up.
      await client.query({ text: `DELETE FROM books_items WHERE id = $1`, values: [anchorId] });
      const left = await client.query({
        text: `SELECT count(*)::int AS n FROM book_requests WHERE pairing_books_item_id = $1`,
        values: [anchorId],
      });
      expect(left.rows[0].n).toBe(0);
    });

    it('sync_runs admits format-pairing (preservation intact)', async () => {
      await client.query(
        `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'format-pairing', 'running')`,
      );
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'format-pairing'`);
    });
  });

  // DESIGN-038 D-13 (migration 0068) — the COLLECTION-WANT seat: book_requests.origin admits 'collection',
  // collection_id + collection_member_ref carry the identity (coherence CHECK), the partial unique keys it,
  // and books_collections gains libretto_recipe_id.
  describe('0068 collection wanted book_requests (DESIGN-038 D-13)', () => {
    async function seedCollection(externalId: string): Promise<string> {
      const row = await client.query({
        text: `INSERT INTO books_collections (source, external_id, kind, title, libretto_recipe_id)
               VALUES ('kavita', $1, 'collection', 'Wanted Coll', 'recipe-x') RETURNING id`,
        values: [externalId],
      });
      return row.rows[0].id as string;
    }

    it('admits an origin=collection want, enforces coherence + the (collection, member) unique + cascade', async () => {
      const collId = await seedCollection('cw-1');
      // A collection want: no integration / shelf / anchor — collection_id + member_ref are the identity.
      await client.query({
        text: `INSERT INTO book_requests (origin, collection_id, collection_member_ref, title, ebook_status, audio_status)
               VALUES ('collection', $1, 'isbn:1', 'Missing One', 'requested', 'landed')`,
        values: [collId],
      });
      // ONE want per (collection, member) — the partial unique rejects a duplicate ref.
      await expect(
        client.query({
          text: `INSERT INTO book_requests (origin, collection_id, collection_member_ref, title) VALUES ('collection', $1, 'isbn:1', 'Dup')`,
          values: [collId],
        }),
      ).rejects.toMatchObject({ code: '23505' });
      // A DIFFERENT member ref in the same collection is fine.
      await client.query({
        text: `INSERT INTO book_requests (origin, collection_id, collection_member_ref, title) VALUES ('collection', $1, 'isbn:2', 'Missing Two')`,
        values: [collId],
      });
      // Coherence: a collection want without collection_id + member_ref is not representable.
      await expect(
        client.query(`INSERT INTO book_requests (origin, title) VALUES ('collection', 'No Keys')`),
      ).rejects.toMatchObject({ code: '23514' });
      // The collection cascade cleans the wants up.
      await client.query({ text: `DELETE FROM books_collections WHERE id = $1`, values: [collId] });
      const left = await client.query({
        text: `SELECT count(*)::int AS n FROM book_requests WHERE collection_id = $1`,
        values: [collId],
      });
      expect(left.rows[0].n).toBe(0);
    });

    it('the (collection, member) unique is PER-collection — the same ref in two collections is fine', async () => {
      const a = await seedCollection('cw-a');
      const b = await seedCollection('cw-b');
      for (const id of [a, b]) {
        await client.query({
          text: `INSERT INTO book_requests (origin, collection_id, collection_member_ref, title) VALUES ('collection', $1, 'isbn:same', 'Shared Member')`,
          values: [id],
        });
      }
      const n = await client.query(
        `SELECT count(*)::int AS n FROM book_requests WHERE collection_member_ref = 'isbn:same'`,
      );
      expect(n.rows[0].n).toBe(2);
      await client.query(`DELETE FROM books_collections WHERE external_id IN ('cw-a','cw-b')`);
    });
  });

  // DESIGN-035 D-10' / R-214 (migration 0055 then 0062): the Collection Type annotation started as a
  // NOT-NULL DEFAULT-'other' six-bucket CHECK enum column `collection_type` (0055). Migration 0062
  // retired the closed enum for the OPEN, label-driven `category` (nullable free text, no CHECK). The
  // final state after ALL migrations is what this block asserts.
  describe("0062 collection category (DESIGN-035 D-10' — open free-form category, no enum)", () => {
    it('renamed collection_type -> category (nullable, no CHECK): any free-form label is accepted', async () => {
      const serverId = (await client.query(`SELECT id FROM plex_servers WHERE slug = 'haynesops'`))
        .rows[0].id;
      const libId = (
        await client.query({
          text: `INSERT INTO plex_libraries (server_id, section_key, name, media_type)
                 VALUES ($1, '92', 'HOps Movies (0062)', 'movie') RETURNING id`,
          values: [serverId],
        })
      ).rows[0].id;
      // The old collection_type column is GONE; `category` replaced it.
      const cols = await client.query(
        `SELECT column_name, is_nullable, column_default FROM information_schema.columns
           WHERE table_name = 'plex_collections' AND column_name IN ('collection_type','category')`,
      );
      const byName = new Map(cols.rows.map((r) => [r.column_name as string, r]));
      expect(byName.has('collection_type')).toBe(false);
      expect(byName.get('category')?.is_nullable).toBe('YES');
      expect(byName.get('category')?.column_default).toBeNull();
      // No collection_type CHECK survives.
      const check = await client.query(
        `SELECT 1 FROM pg_constraint WHERE conname = 'plex_collections_collection_type_enum'`,
      );
      expect(check.rowCount).toBe(0);
      // A row inserted without the column lands NULL (no owner/section label yet).
      const defaulted = await client.query({
        text: `INSERT INTO plex_collections (plex_library_id, rating_key, title)
               VALUES ($1, '78001', 'Curated for Jackson') RETURNING category`,
        values: [libId],
      });
      expect(defaulted.rows[0].category).toBeNull();
      // The vocabulary is OPEN — any free-form category the owner coins is accepted (no CHECK).
      for (const [i, category] of [
        'Universe',
        'Sequels',
        'Studio',
        'Audio',
        'A Coined One',
      ].entries()) {
        await client.query({
          text: `INSERT INTO plex_collections (plex_library_id, rating_key, title, category)
                 VALUES ($1, $2, 'Category Fixture', $3)`,
          values: [libId, `781${i}0`, category],
        });
      }
      // Cleanup via the library cascade.
      await client.query({ text: `DELETE FROM plex_libraries WHERE id = $1`, values: [libId] });
    });
  });

  // ADR-066 / DESIGN-038 (migration 0056) — the books collections mirror: two derived-cache tables
  // (identity uniques, source/kind CHECKs, collection CASCADE, member SET NULL) + the run-kind
  // CHECK relax. Additive.
  describe('0056 books collections (ADR-066 — mirror tables + run-kind CHECK)', () => {
    it('accepts a collection + member, enforces identity + enum CHECKs, cascades and SET-NULLs cleanly', async () => {
      // A books_items row for the member resolution FK.
      const itemId = (
        await client.query(
          `INSERT INTO books_items (source, media_kind, external_id, library_id, library_name, title, sort_title, deep_link_url)
           VALUES ('kavita', 'book', 'col-series-1', '1', 'EBooks', 'Collected Book', 'collected book', 'http://x')
           RETURNING id`,
        )
      ).rows[0].id;
      const colId = (
        await client.query(
          `INSERT INTO books_collections (source, external_id, kind, title, item_count, ordered)
           VALUES ('kavita', '5', 'reading_list', 'HP Reading Order', 7, true) RETURNING id`,
        )
      ).rows[0].id;
      // Identity — the same (source, external_id, kind) violates …
      await expect(
        client.query(
          `INSERT INTO books_collections (source, external_id, kind, title) VALUES ('kavita', '5', 'reading_list', 'Renamed')`,
        ),
      ).rejects.toMatchObject({ code: '23505' });
      // … but the SAME id in the OTHER kind space is a different row (reading lists ≠ collections).
      await client.query(
        `INSERT INTO books_collections (source, external_id, kind, title) VALUES ('kavita', '5', 'collection', 'HP Collection')`,
      );
      // The source/kind CHECKs bite.
      await expect(
        client.query(
          `INSERT INTO books_collections (source, external_id, kind, title) VALUES ('plex', '9', 'collection', 'Bad Source')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        client.query(
          `INSERT INTO books_collections (source, external_id, kind, title) VALUES ('kavita', '9', 'playlist', 'Bad Kind')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      // Members: RAW ref + resolved id; the (collection, external_ref) identity bites.
      await client.query({
        text: `INSERT INTO books_collection_members (collection_id, external_ref, books_item_id, position) VALUES ($1, 'col-series-1', $2, 0)`,
        values: [colId, itemId],
      });
      await expect(
        client.query({
          text: `INSERT INTO books_collection_members (collection_id, external_ref, position) VALUES ($1, 'col-series-1', 1)`,
          values: [colId],
        }),
      ).rejects.toMatchObject({ code: '23505' });
      // Deleting the resolved ITEM nulls the resolution but keeps the raw member row (SET NULL).
      await client.query({ text: `DELETE FROM books_items WHERE id = $1`, values: [itemId] });
      const member = await client.query({
        text: `SELECT external_ref, books_item_id FROM books_collection_members WHERE collection_id = $1`,
        values: [colId],
      });
      expect(member.rows).toEqual([{ external_ref: 'col-series-1', books_item_id: null }]);
      // Deleting the COLLECTION cascades its members away.
      await client.query({ text: `DELETE FROM books_collections WHERE id = $1`, values: [colId] });
      const left = await client.query({
        text: `SELECT count(*)::int AS n FROM books_collection_members WHERE collection_id = $1`,
        values: [colId],
      });
      expect(left.rows[0].n).toBe(0);
      await client.query(
        `DELETE FROM books_collections WHERE source = 'kavita' AND external_id = '5'`,
      );
    });

    it('sync_runs.run_kind admits books-collections-sync (parity — the mode writes no row itself)', async () => {
      await client.query(
        `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'books-collections-sync', 'running')`,
      );
      await client.query(`DELETE FROM sync_runs WHERE run_kind = 'books-collections-sync'`);
    });
  });

  // ADR-067 / DESIGN-039 (PLAN-055 — migration 0057, journal idx 56): the GB quota breaker
  // singleton + the book_fix_requests status CHECK rebuild.
  describe('0057 gb quota state (ADR-067 — breaker singleton + queued fix status)', () => {
    it('creates gb_quota_state with the singleton CHECK (id must be gb, one row ever)', async () => {
      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'gb_quota_state'`,
      );
      expect(cols.rows.map((r) => r.column_name).sort()).toEqual([
        'exhausted_until',
        'id',
        'trip_reason',
        'tripped_at',
        'updated_at',
      ]);
      // The default-id row inserts (nullable state columns — the clear shape)…
      await client.query(
        `INSERT INTO gb_quota_state (exhausted_until, tripped_at, trip_reason)
         VALUES (now() + interval '1 hour', now(), 'daily')`,
      );
      // …a non-'gb' id violates the singleton CHECK…
      await expect(
        client.query(`INSERT INTO gb_quota_state (id) VALUES ('gb2')`),
      ).rejects.toMatchObject({ code: '23514' });
      // …and a second 'gb' row violates the PK.
      await expect(
        client.query(`INSERT INTO gb_quota_state (id) VALUES ('gb')`),
      ).rejects.toMatchObject({ code: '23505' });
      await client.query(`DELETE FROM gb_quota_state`);
    });

    it("the rebuilt book_fix_requests status CHECK admits 'queued' and still rejects garbage", async () => {
      const userId = (
        await client.query(
          `INSERT INTO users (email, display_name) VALUES ('gbq-mig@example.com', 'GBQ Mig') RETURNING id`,
        )
      ).rows[0].id;
      const itemId = (
        await client.query(
          `INSERT INTO books_items (source, media_kind, external_id, library_id, library_name, title, sort_title, deep_link_url)
           VALUES ('kavita', 'book', 'gbq-ext-1', '1', 'EBooks', 'Queued Target', 'queued target', 'http://kavita/q') RETURNING id`,
        )
      ).rows[0].id;
      await client.query({
        text: `INSERT INTO book_fix_requests (requester_id, books_item_id, source, external_id, media_kind, title_snapshot, route, reason, status)
               VALUES ($1, $2, 'kavita', 'gbq-ext-1', 'book', 'Queued Target', 'lazylibrarian', 'corrupt_file', 'queued')`,
        values: [userId, itemId],
      });
      await expect(
        client.query({
          text: `INSERT INTO book_fix_requests (requester_id, books_item_id, source, external_id, media_kind, title_snapshot, route, reason, status)
                 VALUES ($1, $2, 'kavita', 'gbq-ext-1', 'book', 'Queued Target', 'lazylibrarian', 'corrupt_file', 'parked')`,
          values: [userId, itemId],
        }),
      ).rejects.toMatchObject({ code: '23514' });
      // cleanup (books_item is RESTRICT-referenced — remove the fix rows first).
      await client.query({
        text: `DELETE FROM book_fix_requests WHERE books_item_id = $1`,
        values: [itemId],
      });
      await client.query({ text: `DELETE FROM books_items WHERE id = $1`, values: [itemId] });
      await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [userId] });
    });
  });

  // Collection PROVENANCE (owner directive 2026-07-16 — migration 0058, journal idx 57): the
  // additive, NULLABLE, OPEN (no CHECK) created_by column on both collection-mirror tables.
  describe('0058 collection provenance (created_by on plex_collections + books_collections)', () => {
    it('adds a nullable, open created_by column to both mirror tables (defaults NULL, any token)', async () => {
      for (const table of ['plex_collections', 'books_collections']) {
        const col = await client.query({
          text: `SELECT data_type, is_nullable FROM information_schema.columns
                 WHERE table_name = $1 AND column_name = 'created_by'`,
          values: [table],
        });
        expect(col.rows[0]).toMatchObject({ data_type: 'text', is_nullable: 'YES' });
      }
      const serverId = (await client.query(`SELECT id FROM plex_servers WHERE slug = 'haynesops'`))
        .rows[0].id;
      const libId = (
        await client.query({
          text: `INSERT INTO plex_libraries (server_id, section_key, name, media_type)
                 VALUES ($1, '93', 'HOps Movies (0058)', 'movie') RETURNING id`,
          values: [serverId],
        })
      ).rows[0].id;
      // A pre-existing-style row lands created_by NULL (no default); a synced row carries any token.
      const defaulted = await client.query({
        text: `INSERT INTO plex_collections (plex_library_id, rating_key, title)
               VALUES ($1, '79001', 'Legacy Row') RETURNING created_by`,
        values: [libId],
      });
      expect(defaulted.rows[0].created_by).toBeNull();
      const tagged = await client.query({
        text: `INSERT INTO plex_collections (plex_library_id, rating_key, title, created_by)
               VALUES ($1, '79002', 'Kometa Row', 'kometa') RETURNING created_by`,
        values: [libId],
      });
      expect(tagged.rows[0].created_by).toBe('kometa');
      // OPEN — an unknown token is accepted (no CHECK; the vocabulary is external software's).
      await client.query({
        text: `INSERT INTO plex_collections (plex_library_id, rating_key, title, created_by)
               VALUES ($1, '79003', 'Future Builder', 'some_new_builder')`,
        values: [libId],
      });
      await client.query({ text: `DELETE FROM plex_libraries WHERE id = $1`, values: [libId] });

      const colId = (
        await client.query(
          `INSERT INTO books_collections (source, external_id, kind, title, created_by)
           VALUES ('audiobookshelf', 'prov-1', 'collection', 'Marked Collection', 'libretto') RETURNING created_by`,
        )
      ).rows[0].created_by;
      expect(colId).toBe('libretto');
      await client.query(
        `DELETE FROM books_collections WHERE source = 'audiobookshelf' AND external_id = 'prov-1'`,
      );
    });
  });

  // DESIGN-038 D-12 (migration 0064) — the books collection CATEGORY: an OPEN, free-form owner
  // category (nullable, no CHECK), completing the label-driven dynamic-chip story across all three
  // walls. Additive; every pre-existing row starts NULL until an agent labels it.
  describe('0064 books collection category (DESIGN-038 D-12 — open free-form category, no enum)', () => {
    it('adds a nullable, no-CHECK `category` column: null by default, any free-form value accepted', async () => {
      // A row inserted without the column lands NULL (no category yet — shows under "All", no chip).
      const defaulted = await client.query(
        `INSERT INTO books_collections (source, external_id, kind, title)
         VALUES ('kavita', 'cat-0064', 'reading_list', 'Category Fixture') RETURNING category`,
      );
      expect(defaulted.rows[0].category).toBeNull();
      // Verify the column metadata: nullable, no default.
      const cols = await client.query(
        `SELECT is_nullable, column_default FROM information_schema.columns
         WHERE table_name = 'books_collections' AND column_name = 'category'`,
      );
      expect(cols.rowCount).toBe(1);
      expect(cols.rows[0].is_nullable).toBe('YES');
      expect(cols.rows[0].column_default).toBeNull();
      // The vocabulary is OPEN — any agent-coined category is accepted (no CHECK).
      for (const [i, category] of ['Series', 'List', 'Event', 'A Coined One'].entries()) {
        await client.query({
          text: `INSERT INTO books_collections (source, external_id, kind, title, category)
                 VALUES ('kavita', $1, 'reading_list', 'Category Fixture', $2)`,
          values: [`cat-0064-${i}`, category],
        });
      }
      await client.query(`DELETE FROM books_collections WHERE external_id LIKE 'cat-0064%'`);
    });
  });

  // DESIGN-035 D-16 (migration 0065) — Wanted-tile membership: plex_collection_members grows a
  // nullable media_item_id + a held flag, rating_key becomes nullable, and a PARTIAL unique keys the
  // wanted rows. Held (rating_key) and wanted (media_item_id) rows coexist in one table.
  describe('0065 collection wanted membership (DESIGN-035 D-16 — held + wanted member rows)', () => {
    it('adds media_item_id + held, makes rating_key nullable, and keys held vs wanted separately', async () => {
      // A movies library + collection + two media_items (one held on disk, one wanted).
      const libId = (
        await client.query(
          `INSERT INTO plex_libraries (server_id, section_key, name, media_type)
             SELECT id, '1', 'Movies 0065', 'movie' FROM plex_servers LIMIT 1 RETURNING id`,
        )
      ).rows[0].id;
      const colId = (
        await client.query({
          text: `INSERT INTO plex_collections (plex_library_id, rating_key, title)
                 VALUES ($1, 'wm-0065', 'Wanted Fixture') RETURNING id`,
          values: [libId],
        })
      ).rows[0].id;
      const mkItem = async (tmdb: number, onDisk: number) =>
        (
          await client.query({
            text: `INSERT INTO media_items (arr_kind, arr_item_id, title, sort_title, monitored,
                     quality_profile_id, quality_profile_name, root_folder, tmdb_id, on_disk_file_count)
                   VALUES ('radarr', $1, 't', 't', true, 1, 'HD', '/m', $2, $3) RETURNING id`,
            values: [tmdb, tmdb, onDisk],
          })
        ).rows[0].id;
      const wantedItem = await mkItem(70650, 0);

      // Column metadata: media_item_id nullable, held NOT NULL default true, rating_key now nullable.
      const cols = await client.query(
        `SELECT column_name, is_nullable, column_default FROM information_schema.columns
           WHERE table_name = 'plex_collection_members'
             AND column_name IN ('rating_key','media_item_id','held')`,
      );
      const byName = new Map(
        (
          cols.rows as Array<{
            column_name: string;
            is_nullable: string;
            column_default: string | null;
          }>
        ).map((r) => [r.column_name, r]),
      );
      expect(byName.get('rating_key')?.is_nullable).toBe('YES');
      expect(byName.get('media_item_id')?.is_nullable).toBe('YES');
      expect(byName.get('held')?.is_nullable).toBe('NO');
      expect(byName.get('held')?.column_default).toMatch(/true/);

      // A HELD row (rating_key set, held default true) and a WANTED row (media_item_id set, rating_key
      // null, held false) coexist.
      await client.query({
        text: `INSERT INTO plex_collection_members (collection_id, rating_key) VALUES ($1, '9001')`,
        values: [colId],
      });
      await client.query({
        text: `INSERT INTO plex_collection_members (collection_id, media_item_id, held) VALUES ($1, $2, false)`,
        values: [colId, wantedItem],
      });
      // The PARTIAL unique bites a duplicate wanted member…
      await expect(
        client.query({
          text: `INSERT INTO plex_collection_members (collection_id, media_item_id, held) VALUES ($1, $2, false)`,
          values: [colId, wantedItem],
        }),
      ).rejects.toMatchObject({ code: '23505' });
      // …and ON DELETE SET NULL nulls the link when the item leaves the ledger (the row survives).
      await client.query({ text: `DELETE FROM media_items WHERE id = $1`, values: [wantedItem] });
      const survived = await client.query({
        text: `SELECT media_item_id FROM plex_collection_members WHERE collection_id = $1 AND held = false`,
        values: [colId],
      });
      expect(survived.rows[0].media_item_id).toBeNull();

      await client.query({ text: `DELETE FROM plex_libraries WHERE id = $1`, values: [libId] });
    });
  });

  describe('0069 collections direct-add (ADR-072 — teardown + find_missing + ticket payload)', () => {
    it('rebuilds the grant CHECK to find_missing, drops collection_suggestions, adds the ticket payload + audit actions', async () => {
      const roleId = (await client.query(`SELECT id FROM roles WHERE name = 'Default'`)).rows[0].id;
      // Grants: the rebuilt action set is a single `find_missing`; the retired triad now REJECTS (CHECK 23514).
      await client.query({
        text: `INSERT INTO role_collection_action_grants (role_id, action) VALUES ($1, 'find_missing')`,
        values: [roleId],
      });
      for (const gone of ['suggest', 'manage', 'acquire', 'delete_everything']) {
        await expect(
          client.query({
            text: `INSERT INTO role_collection_action_grants (role_id, action) VALUES ($1, $2)`,
            values: [roleId, gone],
          }),
        ).rejects.toMatchObject({ code: '23514' });
      }

      // The retired collection_suggestions table is DROPPED (migration 0069).
      const suggestionsTable = await client.query(
        `SELECT to_regclass('public.collection_suggestions') AS reg`,
      );
      expect(suggestionsTable.rows[0].reg).toBeNull();

      // tickets carries the nullable collection_override_payload jsonb — a full definition round-trips.
      const userId = (
        await client.query(
          `INSERT INTO users (email, display_name) VALUES ('collmgr-mig@example.com', 'Coll Mig') RETURNING id`,
        )
      ).rows[0].id;
      const payload = { provider: 'libretto', mediaType: 'books', recipeId: 'x', name: 'X', builderType: 'nyt_list', builderRef: 'top', size: 200 };
      const tid = (
        await client.query({
          text: `INSERT INTO tickets (author_user_id, title, body, category, collection_override_payload)
                 VALUES ($1, 'Collection request: X', 'body', 'collection_override', $2) RETURNING id, collection_override_payload`,
          values: [userId, JSON.stringify(payload)],
        })
      ).rows[0];
      expect(tid.collection_override_payload.recipeId).toBe('x');
      expect(tid.collection_override_payload.size).toBe(200);

      // The direct-add permission_audit actions admit (alongside the retained historical suggestion ones).
      for (const action of ['update_collection_actions', 'upsert_collection', 'delete_collection']) {
        await client.query({ text: `INSERT INTO permission_audit (action) VALUES ($1)`, values: [action] });
      }

      // cleanup.
      await client.query({ text: `DELETE FROM role_collection_action_grants WHERE role_id = $1`, values: [roleId] });
      await client.query(
        `DELETE FROM permission_audit WHERE action IN ('update_collection_actions','upsert_collection','delete_collection')`,
      );
      await client.query({ text: `DELETE FROM tickets WHERE id = $1`, values: [tid.id] });
      await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [userId] });
    });
  });

  // DESIGN-024 D-01 amendment (migration 0060) — the books detail-page enrichment: five ADDITIVE,
  // nullable columns on books_items. No CHECK (external vocabulary); every column degrades to null.
  describe('0060 books detail enrichment (summary/publisher/isbn/file_count/metadata_synced_at)', () => {
    it('adds the five nullable columns; a row inserts with all null and accepts populated values', async () => {
      const cols = await client.query(
        `SELECT column_name, data_type, is_nullable FROM information_schema.columns
           WHERE table_name = 'books_items'
             AND column_name IN ('summary','publisher','isbn','file_count','metadata_synced_at')
           ORDER BY column_name`,
      );
      expect(cols.rows.map((r) => r.column_name as string)).toEqual([
        'file_count',
        'isbn',
        'metadata_synced_at',
        'publisher',
        'summary',
      ]);
      expect(cols.rows.every((r) => r.is_nullable === 'YES')).toBe(true);
      const fileCount = cols.rows.find((r) => r.column_name === 'file_count');
      expect(fileCount?.data_type).toBe('integer');

      // A legacy-style row lands all-null (no defaults); an enriched row carries values.
      const legacy = await client.query(
        `INSERT INTO books_items (source, media_kind, external_id, library_id, library_name, title, sort_title, deep_link_url)
           VALUES ('kavita', 'book', 'enrich-legacy', '1', 'Books', 'Legacy', 'legacy', 'https://k/library/1/series/9')
           RETURNING summary, publisher, isbn, file_count, metadata_synced_at`,
      );
      expect(legacy.rows[0]).toMatchObject({
        summary: null,
        publisher: null,
        isbn: null,
        file_count: null,
        metadata_synced_at: null,
      });
      const enriched = await client.query(
        `INSERT INTO books_items (source, media_kind, external_id, library_id, library_name, title, sort_title, deep_link_url,
             summary, publisher, isbn, file_count, metadata_synced_at)
           VALUES ('audiobookshelf', 'audiobook', 'enrich-abs', 'l', 'Audio Books', 'Enriched', 'enriched', 'https://abs/item/x',
             'A blurb.', 'Penguin Audio', '9780140620481', 9, now())
           RETURNING summary, publisher, isbn, file_count`,
      );
      expect(enriched.rows[0]).toMatchObject({
        summary: 'A blurb.',
        publisher: 'Penguin Audio',
        isbn: '9780140620481',
        file_count: 9,
      });
      await client.query(
        `DELETE FROM books_items WHERE external_id IN ('enrich-legacy','enrich-abs')`,
      );
    });
  });

  // ADR-067 / DESIGN-039 (PLAN-055 amend — migration 0070, journal idx 69): the daily GB CALL BUDGET
  // ledger singleton (the gb_quota_state sibling).
  describe('0070 gb call budget (DESIGN-039 D-21 — daily call-budget singleton)', () => {
    it('creates gb_call_budget with the singleton CHECK and per-consumer counters', async () => {
      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'gb_call_budget'`,
      );
      expect(cols.rows.map((r) => r.column_name).sort()).toEqual([
        'bookfix_calls',
        'goodreads_calls',
        'id',
        'pairing_calls',
        'quota_day',
        'updated_at',
      ]);
      // The default-id row inserts; counters default to 0.
      const inserted = await client.query(
        `INSERT INTO gb_call_budget (quota_day) VALUES (DATE '2026-07-19')
         RETURNING id, pairing_calls, goodreads_calls, bookfix_calls`,
      );
      expect(inserted.rows[0]).toMatchObject({
        id: 'gb',
        pairing_calls: 0,
        goodreads_calls: 0,
        bookfix_calls: 0,
      });
      // A non-'gb' id violates the singleton CHECK…
      await expect(
        client.query(`INSERT INTO gb_call_budget (id, quota_day) VALUES ('gb2', DATE '2026-07-19')`),
      ).rejects.toMatchObject({ code: '23514' });
      // …and a second 'gb' row violates the PK.
      await expect(
        client.query(`INSERT INTO gb_call_budget (id, quota_day) VALUES ('gb', DATE '2026-07-19')`),
      ).rejects.toMatchObject({ code: '23505' });
      await client.query(`DELETE FROM gb_call_budget`);
    });
  });

  // ADR-088 / ADR-089 / DESIGN-049 D-07 (PLAN-068 S2 — migration 0077, journal idx 76): the Watch Companion's
  // five tables + the sync_runs.run_kind relax admitting 'watch'. Additive; every enumerated column's CHECK is
  // exercised against its enums.ts const array (parity both ways: each value admitted, a bogus one rejected).
  describe('0077 watch companion (ADR-088/089 — five tables + run-kind CHECK)', () => {
    const OWNER = 12874060;

    async function columnsOf(table: string): Promise<Map<string, { type: string; nullable: string }>> {
      const cols = await client.query({
        text: `SELECT column_name, data_type, is_nullable FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = $1`,
        values: [table],
      });
      return new Map(
        cols.rows.map((r) => [
          r.column_name as string,
          { type: r.data_type as string, nullable: r.is_nullable as string },
        ]),
      );
    }

    async function withOwner<T>(fn: () => Promise<T>): Promise<T> {
      await client.query({
        text: `INSERT INTO watch_accounts (plex_account_id, username, role) VALUES ($1, 'manofoz', 'owner')`,
        values: [OWNER],
      });
      try {
        return await fn();
      } finally {
        // Marks RESTRICT an account delete (they are not rebuildable), so a fixture clears its marks first;
        // ON DELETE CASCADE then clears the account's events/titles/signals with it.
        await client.query({ text: `DELETE FROM watch_marks WHERE plex_account_id = $1`, values: [OWNER] });
        await client.query({ text: `DELETE FROM watch_accounts WHERE plex_account_id = $1`, values: [OWNER] });
      }
    }

    it('creates the five tables with the D-07 columns; FKs to users/media_items are uuid', async () => {
      const accounts = await columnsOf('watch_accounts');
      for (const c of ['plex_account_id', 'username', 'role', 'app_user_id', 'tracked', 'resolved_at', 'created_at', 'updated_at']) {
        expect(accounts.has(c), `watch_accounts.${c}`).toBe(true);
      }
      expect(accounts.get('plex_account_id')?.type).toBe('bigint');
      // users.id is uuid (Better Auth's model here is DESIGN-001 D-02 uuid) — the FK column matches.
      expect(accounts.get('app_user_id')).toEqual({ type: 'uuid', nullable: 'YES' });

      const events = await columnsOf('watch_events');
      for (const c of [
        'id', 'plex_account_id', 'instance', 'tautulli_row_id', 'kind', 'item_guid', 'show_guid', 'title',
        'show_title', 'season', 'episode', 'year', 'rating_key', 'grandparent_rating_key', 'started_at',
        'stopped_at', 'percent_complete', 'watched', 'ingested_at',
      ]) {
        expect(events.has(c), `watch_events.${c}`).toBe(true);
      }
      expect(events.get('id')?.type).toBe('bigint');
      expect(events.get('tautulli_row_id')).toEqual({ type: 'bigint', nullable: 'NO' });
      expect(events.get('percent_complete')?.type).toBe('smallint');
      expect(events.get('started_at')?.nullable).toBe('NO');

      const titles = await columnsOf('watch_titles');
      for (const c of [
        'id', 'plex_account_id', 'kind', 'title_key', 'plex_guid', 'tmdb_id', 'tvdb_id', 'imdb_id',
        'media_item_id', 'title', 'year', 'genres', 'content_rating', 'is_kids', 'on_plex', 'plex_counts',
        'episode_map', 'episodes_total', 'episodes_watched', 'furthest_season', 'furthest_episode',
        'next_season', 'next_episode', 'next_title', 'next_server', 'next_rating_key', 'next_resume',
        'resume_percent', 'plex_watched', 'plex_last_viewed_at', 'event_plays', 'event_watched_episodes',
        'first_watched_at', 'last_watched_at', 'rewatch', 'show_status', 'refreshed_at',
      ]) {
        expect(titles.has(c), `watch_titles.${c}`).toBe(true);
      }
      expect(titles.get('media_item_id')).toEqual({ type: 'uuid', nullable: 'YES' });
      expect(titles.get('genres')).toEqual({ type: 'jsonb', nullable: 'NO' });
      expect(titles.get('episode_map')).toEqual({ type: 'jsonb', nullable: 'YES' });

      const marks = await columnsOf('watch_marks');
      for (const c of [
        'id', 'plex_account_id', 'action', 'scope', 'title_key', 'kind', 'title', 'year', 'plex_guid',
        'tmdb_id', 'tvdb_id', 'imdb_id', 'season', 'episode', 'query', 'consumer', 'actor_user_id', 'flipped',
        'plex_result', 'plex_error', 'created_at', 'reverted_at', 'revert_result',
      ]) {
        expect(marks.has(c), `watch_marks.${c}`).toBe(true);
      }
      expect(marks.get('actor_user_id')).toEqual({ type: 'uuid', nullable: 'YES' });

      const signals = await columnsOf('watch_reco_signals');
      for (const c of [
        'id', 'plex_account_id', 'source', 'kind', 'title', 'year', 'tmdb_id', 'tvdb_id', 'imdb_id',
        'plex_guid', 'seed_title_key', 'seed_title', 'rank', 'added_at', 'fetched_at',
      ]) {
        expect(signals.has(c), `watch_reco_signals.${c}`).toBe(true);
      }
      expect(signals.get('rank')).toEqual({ type: 'smallint', nullable: 'NO' });

      const idx = await client.query(
        `SELECT indexname FROM pg_indexes WHERE tablename IN
           ('watch_accounts','watch_events','watch_titles','watch_marks','watch_reco_signals')`,
      );
      const idxNames = idx.rows.map((r) => r.indexname as string);
      for (const name of [
        'watch_accounts_one_owner',
        'watch_events_instance_row_unique',
        'watch_events_account_started_idx',
        'watch_events_account_show_idx',
        'watch_titles_account_title_key_unique',
        'watch_marks_account_created_idx',
      ]) {
        expect(idxNames, name).toContain(name);
      }
    });

    it('watch_accounts: one owner at most (partial unique); many household rows; role CHECK', async () => {
      await withOwner(async () => {
        await expect(
          client.query(`INSERT INTO watch_accounts (plex_account_id, username, role) VALUES (1, 'second', 'owner')`),
        ).rejects.toMatchObject({ code: '23505' });
        // Every non-owner role is admitted, any number of times (the owner row above proves 'owner').
        expect(WATCH_ACCOUNT_ROLES).toContain('owner');
        const others = WATCH_ACCOUNT_ROLES.filter((r) => r !== 'owner');
        for (const [i, role] of others.entries()) {
          await client.query({
            text: `INSERT INTO watch_accounts (plex_account_id, username, role) VALUES ($1, 'kid-a', $2), ($3, 'kid-b', $2)`,
            values: [100 + 2 * i, role, 101 + 2 * i],
          });
        }
        await expect(
          client.query(`INSERT INTO watch_accounts (plex_account_id, username, role) VALUES (4, 'x', 'friend')`),
        ).rejects.toMatchObject({ code: '23514' });
        await client.query(`DELETE FROM watch_accounts WHERE plex_account_id <> ${OWNER}`);
      });
    });

    it('watch_events: insert-or-ignore on (instance, tautulli_row_id); CHECKs from PLEX_SERVER_SLUGS / WATCH_EVENT_KINDS', async () => {
      await withOwner(async () => {
        const insert = (instance: string, rowId: number, kind = 'episode') =>
          client.query({
            text: `INSERT INTO watch_events (plex_account_id, instance, tautulli_row_id, kind, title, started_at, watched)
                   VALUES ($1, $2, $3, $4, 't', now(), true)
                   ON CONFLICT (instance, tautulli_row_id) DO NOTHING`,
            values: [OWNER, instance, rowId, kind],
          });
        for (const instance of PLEX_SERVER_SLUGS) {
          expect((await insert(instance, 42)).rowCount, instance).toBe(1); // same row id, different instance
        }
        expect((await insert('haynesops', 42)).rowCount).toBe(0); // the re-read row is ignored
        for (const [i, kind] of WATCH_EVENT_KINDS.entries()) {
          expect((await insert('haynesops', 1000 + i, kind)).rowCount, kind).toBe(1);
        }
        await expect(insert('plexops', 7)).rejects.toMatchObject({ code: '23514' }); // ingress name ≠ slug
        await expect(insert('haynesops', 8, 'track')).rejects.toMatchObject({ code: '23514' });
        // An event must belong to a tracked account (FK).
        await expect(
          client.query(
            `INSERT INTO watch_events (plex_account_id, instance, tautulli_row_id, kind, title, started_at, watched)
             VALUES (999, 'haynesops', 9, 'movie', 't', now(), true)`,
          ),
        ).rejects.toMatchObject({ code: '23503' });
      });
      const left = await client.query(`SELECT count(*)::int AS n FROM watch_events`);
      expect(left.rows[0].n).toBe(0); // the account delete cascaded
    });

    it('watch_titles: unique (account, title_key); kind/next_server/show_status CHECKs; jsonb defaults', async () => {
      await withOwner(async () => {
        const inserted = await client.query({
          text: `INSERT INTO watch_titles (plex_account_id, kind, title_key, title)
                 VALUES ($1, 'show', 'plex:plex://show/abc', 'Silo')
                 RETURNING genres, on_plex, plex_counts, episode_map, next_resume, plex_watched, event_plays, rewatch`,
          values: [OWNER],
        });
        expect(inserted.rows[0]).toMatchObject({
          genres: [],
          on_plex: [],
          plex_counts: {},
          episode_map: null,
          next_resume: false,
          plex_watched: false,
          event_plays: 0,
          rewatch: false,
        });
        await expect(
          client.query({
            text: `INSERT INTO watch_titles (plex_account_id, kind, title_key, title) VALUES ($1, 'show', 'plex:plex://show/abc', 'dup')`,
            values: [OWNER],
          }),
        ).rejects.toMatchObject({ code: '23505' });
        for (const [i, kind] of WATCH_TITLE_KINDS.entries()) {
          await client.query({
            text: `INSERT INTO watch_titles (plex_account_id, kind, title_key, title) VALUES ($1, $2, $3, 'k')`,
            values: [OWNER, kind, `name:k${i}|`],
          });
        }
        for (const [i, server] of PLEX_SERVER_SLUGS.entries()) {
          await client.query({
            text: `INSERT INTO watch_titles (plex_account_id, kind, title_key, title, next_server) VALUES ($1, 'show', $2, 'n', $3)`,
            values: [OWNER, `name:n${i}|`, server],
          });
        }
        for (const [i, status] of WATCH_SHOW_STATUSES.entries()) {
          await client.query({
            text: `INSERT INTO watch_titles (plex_account_id, kind, title_key, title, show_status) VALUES ($1, 'show', $2, 's', $3)`,
            values: [OWNER, `name:s${i}|`, status],
          });
        }
        const bad = (column: string, value: string) =>
          client.query({
            text: `INSERT INTO watch_titles (plex_account_id, kind, title_key, title, ${column}) VALUES ($1, 'show', $2, 'b', $3)`,
            values: [OWNER, `name:bad-${column}|`, value],
          });
        await expect(
          client.query({
            text: `INSERT INTO watch_titles (plex_account_id, kind, title_key, title) VALUES ($1, 'season', 'name:bad-kind|', 'b')`,
            values: [OWNER],
          }),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(bad('next_server', 'k8plex')).rejects.toMatchObject({ code: '23514' });
        await expect(bad('show_status', 'cancelled')).rejects.toMatchObject({ code: '23514' });
      });
    });

    it('watch_marks: action/scope/kind/plex_result/revert_result CHECKs from their const arrays', async () => {
      await withOwner(async () => {
        const mark = (overrides: Record<string, string | null>) => {
          const row: Record<string, string | null> = {
            action: 'watched',
            scope: 'show',
            kind: 'show',
            plex_result: 'pending',
            revert_result: null,
            ...overrides,
          };
          return client.query({
            text: `INSERT INTO watch_marks (plex_account_id, action, scope, title_key, kind, title, query, consumer,
                                            plex_result, revert_result)
                   VALUES ($1, $2, $3, 'plex:plex://show/abc', $4, 'Silo', 'i already watched silo', 'hop', $5, $6)
                   RETURNING flipped, created_at`,
            values: [OWNER, row.action, row.scope, row.kind, row.plex_result, row.revert_result],
          });
        };
        const first = await mark({});
        expect(first.rows[0].flipped).toEqual([]);
        for (const action of WATCH_MARK_ACTIONS) await mark({ action });
        for (const scope of WATCH_MARK_SCOPES) await mark({ scope });
        for (const kind of WATCH_TITLE_KINDS) await mark({ kind });
        for (const plexResult of WATCH_MARK_PLEX_RESULTS) await mark({ plex_result: plexResult });
        for (const revertResult of WATCH_MARK_REVERT_RESULTS) await mark({ revert_result: revertResult });
        await expect(mark({ action: 'unwatched' })).rejects.toMatchObject({ code: '23514' });
        await expect(mark({ scope: 'series' })).rejects.toMatchObject({ code: '23514' });
        await expect(mark({ kind: 'episode' })).rejects.toMatchObject({ code: '23514' });
        await expect(mark({ plex_result: 'ok' })).rejects.toMatchObject({ code: '23514' });
        await expect(mark({ revert_result: 'pending' })).rejects.toMatchObject({ code: '23514' });

        // actor_user_id → users.id (uuid) ON DELETE SET NULL: a deleted user never orphans a mark.
        const user = await client.query(
          `INSERT INTO users (email, display_name) VALUES ('watch-mig@example.com', 'Watch Mig') RETURNING id`,
        );
        const userId = user.rows[0].id as string;
        const withActor = await client.query({
          text: `INSERT INTO watch_marks (plex_account_id, action, scope, title_key, kind, title, query, consumer,
                                          plex_result, actor_user_id)
                 VALUES ($1, 'not_mine', 'show', 'name:bluey|2018', 'show', 'Bluey', 'bluey', 'hop', 'none', $2)
                 RETURNING id`,
          values: [OWNER, userId],
        });
        await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [userId] });
        const after = await client.query({
          text: `SELECT actor_user_id FROM watch_marks WHERE id = $1`,
          values: [withActor.rows[0].id],
        });
        expect(after.rows[0].actor_user_id).toBeNull();
      });
    });

    it('an account delete: RESTRICTED by a watch mark (not rebuildable), CASCADES events/titles/signals', async () => {
      // The four account FKs: marks RESTRICT (OPS-015 §7 — the owner's corrections and the undo record),
      // the rebuildable tables CASCADE.
      const rules = await client.query(
        `SELECT conrelid::regclass::text AS tbl, confdeltype FROM pg_constraint
          WHERE contype = 'f' AND confrelid = 'watch_accounts'::regclass`,
      );
      expect(Object.fromEntries(rules.rows.map((r) => [r.tbl as string, r.confdeltype as string]))).toEqual({
        watch_events: 'c',
        watch_titles: 'c',
        watch_marks: 'r',
        watch_reco_signals: 'c',
      });

      const seed = async (account: number, withMark: boolean) => {
        await client.query({
          text: `INSERT INTO watch_accounts (plex_account_id, username, role) VALUES ($1, $2, 'household')`,
          values: [account, `acct-${account}`],
        });
        await client.query({
          text: `INSERT INTO watch_events (plex_account_id, instance, tautulli_row_id, kind, title, started_at, watched)
                 VALUES ($1, 'haynestower', $1, 'episode', 'e', now(), true)`,
          values: [account],
        });
        await client.query({
          text: `INSERT INTO watch_titles (plex_account_id, kind, title_key, title) VALUES ($1, 'show', 'name:s|', 's')`,
          values: [account],
        });
        await client.query({
          text: `INSERT INTO watch_reco_signals (plex_account_id, source, kind, title, rank) VALUES ($1, 'watchlist', 'movie', 'm', 1)`,
          values: [account],
        });
        if (withMark) {
          await client.query({
            text: `INSERT INTO watch_marks (plex_account_id, action, scope, title_key, kind, title, query, consumer, plex_result)
                   VALUES ($1, 'not_interested', 'show', 'name:s|', 'show', 's', 's', 'hop', 'none')`,
            values: [account],
          });
        }
      };
      const counts = async (account: number) => {
        const r = await client.query({
          text: `SELECT (SELECT count(*)::int FROM watch_accounts WHERE plex_account_id = $1) AS accounts,
                        (SELECT count(*)::int FROM watch_events WHERE plex_account_id = $1) AS events,
                        (SELECT count(*)::int FROM watch_titles WHERE plex_account_id = $1) AS titles,
                        (SELECT count(*)::int FROM watch_reco_signals WHERE plex_account_id = $1) AS signals,
                        (SELECT count(*)::int FROM watch_marks WHERE plex_account_id = $1) AS marks`,
          values: [account],
        });
        return r.rows[0];
      };

      // WITH a mark: the delete is refused (FK violation) and nothing — not even the rebuildable rows — goes.
      await seed(910001, true);
      await expect(client.query(`DELETE FROM watch_accounts WHERE plex_account_id = 910001`)).rejects.toMatchObject({
        code: '23503',
      });
      expect(await counts(910001)).toEqual({ accounts: 1, events: 1, titles: 1, signals: 1, marks: 1 });

      // WITHOUT marks: the delete cascades the account's events, titles and signals.
      await seed(910002, false);
      await client.query(`DELETE FROM watch_accounts WHERE plex_account_id = 910002`);
      expect(await counts(910002)).toEqual({ accounts: 0, events: 0, titles: 0, signals: 0, marks: 0 });

      // Cleanup: only an explicit mark delete (never a writer's job) releases the first account.
      await client.query(`DELETE FROM watch_marks WHERE plex_account_id = 910001`);
      await client.query(`DELETE FROM watch_accounts WHERE plex_account_id = 910001`);
      expect(await counts(910001)).toEqual({ accounts: 0, events: 0, titles: 0, signals: 0, marks: 0 });
    });

    it('watch_reco_signals: source/kind CHECKs; rank is required', async () => {
      await withOwner(async () => {
        const signal = (source: string, kind: string, rank: number | null = 1) =>
          client.query({
            text: `INSERT INTO watch_reco_signals (plex_account_id, source, kind, title, rank) VALUES ($1, $2, $3, 'Severance', $4)`,
            values: [OWNER, source, kind, rank],
          });
        for (const source of WATCH_RECO_SOURCES) {
          for (const kind of WATCH_TITLE_KINDS) await signal(source, kind);
        }
        await expect(signal('trakt', 'show')).rejects.toMatchObject({ code: '23514' });
        await expect(signal('watchlist', 'person')).rejects.toMatchObject({ code: '23514' });
        await expect(signal('watchlist', 'show', null)).rejects.toMatchObject({ code: '23502' });
      });
    });

    it('sync_runs_run_kind_enum admits watch + EVERY SYNC_RUN_KINDS value (const↔CHECK parity)', async () => {
      expect(SYNC_RUN_KINDS).toContain('watch');
      const ids: string[] = [];
      for (const kind of SYNC_RUN_KINDS) {
        const row = await client.query({
          text: `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', $1, 'running') RETURNING id`,
          values: [kind],
        });
        ids.push(row.rows[0].id as string);
      }
      await expect(
        client.query(
          `INSERT INTO sync_runs (source, run_kind, status) VALUES ('radarr', 'bogus-mode', 'running')`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query({ text: `DELETE FROM sync_runs WHERE id = ANY ($1::uuid[])`, values: [ids] });
    });
  });

  // ADR-091 / DESIGN-050 D-03 (PLAN-069 S2 — migration 0078, journal idx 77): the in-app OAuth 2.1 authorization
  // server's five state tables + the append-only oauth_audit. Additive; every CHECK is exercised against its
  // enums.ts const array (each value admitted, a bogus one rejected), the hash-only invariant (plaintext is
  // refused), the bounded inputs, NOT NULL expires_at everywhere, and the FK cascades from users and clients.
  describe('0078 oauth connectors (ADR-091 — five state tables + oauth_audit)', () => {
    const HEX64 = 'a'.repeat(64);
    const hex64 = (n: number) => n.toString(16).padStart(64, '0');
    let userId: string;
    let seq = 0;

    beforeAll(async () => {
      const u = await client.query(
        `INSERT INTO users (email, display_name) VALUES ('oauth-0078@example.test', 'OAuth 0078') RETURNING id`,
      );
      userId = u.rows[0].id as string;
    });

    async function insertClient(overrides: Record<string, unknown> = {}): Promise<string> {
      const clientId = (overrides.client_id as string) ?? (++seq).toString(16).padStart(32, '0');
      const row = {
        client_id: clientId,
        client_secret_hash: null,
        client_name: 'ChatGPT',
        redirect_uris: JSON.stringify(['https://chatgpt.com/connector/oauth/abc']),
        grant_types: JSON.stringify(['authorization_code', 'refresh_token']),
        response_types: JSON.stringify(['code']),
        token_endpoint_auth_method: 'none',
        ...overrides,
      };
      await client.query({
        text: `INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, grant_types,
                 response_types, token_endpoint_auth_method)
               VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7)`,
        values: [
          row.client_id,
          row.client_secret_hash,
          row.client_name,
          row.redirect_uris,
          row.grant_types,
          row.response_types,
          row.token_endpoint_auth_method,
        ],
      });
      return clientId;
    }

    const tokenInsert = (table: 'oauth_access_tokens' | 'oauth_refresh_tokens', clientId: string, over: Record<string, unknown> = {}) => {
      const v = { hash: hex64(++seq), scopes: '["watch:read"]', expires: 'now() + interval \'1 hour\'', ...over };
      const family = table === 'oauth_refresh_tokens' ? `, family_id` : '';
      const familyVal = table === 'oauth_refresh_tokens' ? `, gen_random_uuid()` : '';
      return client.query({
        text: `INSERT INTO ${table} (token_hash, client_id, user_id, scopes, resource, expires_at${family})
               VALUES ($1, $2, $3, $4::jsonb, 'https://haynesnetwork.com/mcp', ${String(v.expires)}${familyVal})`,
        values: [v.hash, clientId, userId, v.scopes],
      });
    };

    it('creates the five tables with the D-03 columns, indexes and NOT NULL expires_at everywhere', async () => {
      const cols = await client.query(
        `SELECT table_name, column_name, is_nullable, data_type FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name LIKE 'oauth\\_%'`,
      );
      const byTable = new Map<string, Map<string, { nullable: string; type: string }>>();
      for (const r of cols.rows) {
        const t = byTable.get(r.table_name) ?? new Map();
        t.set(r.column_name, { nullable: r.is_nullable, type: r.data_type });
        byTable.set(r.table_name, t);
      }
      expect([...byTable.keys()].sort()).toEqual([
        'oauth_access_tokens',
        'oauth_audit',
        'oauth_authorization_codes',
        'oauth_authorizations',
        'oauth_clients',
        'oauth_refresh_tokens',
      ]);
      const expected: Record<string, string[]> = {
        oauth_clients: ['id', 'client_id', 'client_secret_hash', 'client_name', 'redirect_uris', 'grant_types',
          'response_types', 'scope', 'token_endpoint_auth_method', 'registered_ip', 'last_used_at', 'created_at'],
        oauth_authorizations: ['id', 'client_id', 'user_id', 'redirect_uri', 'scopes', 'resource', 'state',
          'code_challenge', 'code_challenge_method', 'expires_at', 'created_at'],
        oauth_authorization_codes: ['id', 'code_hash', 'client_id', 'user_id', 'redirect_uri', 'scopes', 'resource',
          'code_challenge', 'code_challenge_method', 'expires_at', 'consumed_at', 'family_id', 'created_at'],
        oauth_refresh_tokens: ['id', 'token_hash', 'family_id', 'parent_id', 'client_id', 'user_id', 'scopes',
          'resource', 'expires_at', 'rotated_at', 'revoked_at', 'created_at'],
        oauth_access_tokens: ['id', 'token_hash', 'family_id', 'client_id', 'user_id', 'scopes', 'resource',
          'expires_at', 'revoked_at', 'last_used_at', 'created_at'],
        oauth_audit: ['id', 'event', 'user_id', 'client_id', 'family_id', 'details', 'at'],
      };
      for (const [table, columns] of Object.entries(expected)) {
        expect([...byTable.get(table)!.keys()].sort(), table).toEqual([...columns].sort());
      }
      // ADR-091 option 5: no never-expiring row anywhere.
      for (const table of ['oauth_authorizations', 'oauth_authorization_codes', 'oauth_refresh_tokens', 'oauth_access_tokens']) {
        expect(byTable.get(table)!.get('expires_at'), table).toEqual({ nullable: 'NO', type: 'timestamp with time zone' });
      }
      expect(byTable.get('oauth_authorizations')!.get('state')!.nullable).toBe('NO'); // D-05: state required
      expect(byTable.get('oauth_clients')!.get('client_name')!.nullable).toBe('NO');
      expect(byTable.get('oauth_access_tokens')!.get('user_id')!.type).toBe('uuid');

      const idx = await client.query(`SELECT indexname FROM pg_indexes WHERE tablename LIKE 'oauth\\_%'`);
      const names = idx.rows.map((r) => r.indexname as string);
      for (const name of [
        'oauth_clients_client_id_unique',
        'oauth_authorizations_expires_idx',
        'oauth_authorizations_client_user_idx',
        'oauth_authorization_codes_code_hash_unique',
        'oauth_authorization_codes_expires_idx',
        'oauth_refresh_tokens_token_hash_unique',
        'oauth_refresh_tokens_family_idx',
        'oauth_refresh_tokens_client_user_idx',
        'oauth_refresh_tokens_expires_idx',
        'oauth_access_tokens_token_hash_unique',
        'oauth_access_tokens_family_idx',
        'oauth_access_tokens_client_user_idx',
        'oauth_access_tokens_expires_idx',
        'oauth_audit_user_at_idx',
        'oauth_audit_client_idx',
        'oauth_authorizations_user_idx',
        'oauth_authorization_codes_user_idx',
        'oauth_refresh_tokens_user_idx',
        'oauth_access_tokens_user_idx',
      ]) {
        expect(names, name).toContain(name);
      }
    });

    it('oauth_clients: every OAUTH_TOKEN_ENDPOINT_AUTH_METHODS value admitted, a bogus one refused; secret ⇔ confidential', async () => {
      for (const method of OAUTH_TOKEN_ENDPOINT_AUTH_METHODS) {
        await insertClient({ token_endpoint_auth_method: method, client_secret_hash: method === 'none' ? null : HEX64 });
      }
      await expect(insertClient({ token_endpoint_auth_method: 'private_key_jwt', client_secret_hash: HEX64 })).rejects.toMatchObject({ code: '23514' });
      // A public client carries no secret; a confidential one must.
      await expect(insertClient({ token_endpoint_auth_method: 'none', client_secret_hash: HEX64 })).rejects.toMatchObject({ code: '23514' });
      await expect(insertClient({ token_endpoint_auth_method: 'client_secret_post', client_secret_hash: null })).rejects.toMatchObject({ code: '23514' });
    });

    it('oauth_clients: the D-04 bounds are schema invariants (client_id format, name 1–80, 1–5 redirect URIs, grant/response subsets, hashed secret)', async () => {
      await expect(insertClient({ client_id: 'not-hex' })).rejects.toMatchObject({ code: '23514' });
      await expect(insertClient({ client_id: 'A'.repeat(32) })).rejects.toMatchObject({ code: '23514' });
      await insertClient({ client_name: 'x'.repeat(80) });
      await expect(insertClient({ client_name: 'x'.repeat(81) })).rejects.toMatchObject({ code: '23514' });
      await expect(insertClient({ client_name: '' })).rejects.toMatchObject({ code: '23514' });
      await expect(insertClient({ client_name: null })).rejects.toMatchObject({ code: '23502' });
      const uris = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => `https://a.example/${i}`));
      await insertClient({ redirect_uris: uris(5) });
      await expect(insertClient({ redirect_uris: uris(6) })).rejects.toMatchObject({ code: '23514' });
      await expect(insertClient({ redirect_uris: uris(0) })).rejects.toMatchObject({ code: '23514' });
      await expect(insertClient({ redirect_uris: '"https://a.example"' })).rejects.toMatchObject({ code: '23514' });
      for (const g of OAUTH_GRANT_TYPES) await insertClient({ grant_types: JSON.stringify([g]) });
      await expect(insertClient({ grant_types: '["client_credentials"]' })).rejects.toMatchObject({ code: '23514' });
      await expect(insertClient({ grant_types: '[]' })).rejects.toMatchObject({ code: '23514' });
      for (const r of OAUTH_RESPONSE_TYPES) await insertClient({ response_types: JSON.stringify([r]) });
      await expect(insertClient({ response_types: '["token"]' })).rejects.toMatchObject({ code: '23514' });
      // A plaintext secret can never be stored: only 64 lowercase hex characters pass.
      await expect(
        insertClient({ token_endpoint_auth_method: 'client_secret_post', client_secret_hash: 'plain-secret-base64url' }),
      ).rejects.toMatchObject({ code: '23514' });
    });

    it('tokens and codes: hash-only (plaintext refused), scopes ⊆ OAUTH_SCOPES and non-empty, S256 only', async () => {
      const clientId = await insertClient();
      for (const scope of OAUTH_SCOPES) {
        await tokenInsert('oauth_access_tokens', clientId, { scopes: JSON.stringify([scope]) });
        await tokenInsert('oauth_refresh_tokens', clientId, { scopes: JSON.stringify([scope]) });
      }
      await tokenInsert('oauth_access_tokens', clientId, { scopes: JSON.stringify(OAUTH_SCOPES) });
      for (const table of ['oauth_access_tokens', 'oauth_refresh_tokens'] as const) {
        await expect(tokenInsert(table, clientId, { scopes: '["admin"]' })).rejects.toMatchObject({ code: '23514' });
        await expect(tokenInsert(table, clientId, { scopes: '[]' })).rejects.toMatchObject({ code: '23514' });
        await expect(tokenInsert(table, clientId, { scopes: '"watch:read"' })).rejects.toMatchObject({ code: '23514' });
        // A base64url token (43 chars) is not a SHA-256 hex digest.
        await expect(tokenInsert(table, clientId, { hash: 'x'.repeat(43) })).rejects.toMatchObject({ code: '23514' });
        await expect(tokenInsert(table, clientId, { expires: 'NULL' })).rejects.toMatchObject({ code: '23502' });
      }
      const code = (hash: string, method: string, scopes = '["watch:read"]') =>
        client.query({
          text: `INSERT INTO oauth_authorization_codes (code_hash, client_id, user_id, redirect_uri, scopes, resource,
                   code_challenge, code_challenge_method, expires_at)
                 VALUES ($1, $2, $3, 'https://chatgpt.com/cb', $4::jsonb, 'https://haynesnetwork.com/mcp', 'c', $5, now())`,
          values: [hash, clientId, userId, scopes, method],
        });
      for (const method of OAUTH_CODE_CHALLENGE_METHODS) await code(hex64(++seq), method);
      await expect(code(hex64(++seq), 'plain')).rejects.toMatchObject({ code: '23514' });
      await expect(code('not-a-hash', 'S256')).rejects.toMatchObject({ code: '23514' });
      await expect(code(hex64(++seq), 'S256', '["watch:delete"]')).rejects.toMatchObject({ code: '23514' });
      const txn = (state: string | null, method = 'S256') =>
        client.query({
          text: `INSERT INTO oauth_authorizations (client_id, user_id, redirect_uri, scopes, resource, state,
                   code_challenge, code_challenge_method, expires_at)
                 VALUES ($1, $2, 'https://chatgpt.com/cb', '["watch:read"]'::jsonb, 'https://haynesnetwork.com/mcp', $3, 'c', $4,
                   now() + interval '10 minutes')`,
          values: [clientId, userId, state, method],
        });
      await txn('xyz');
      await expect(txn(null)).rejects.toMatchObject({ code: '23502' });
      await expect(txn('xyz', 'plain')).rejects.toMatchObject({ code: '23514' });
    });

    it('a token must reference a registered client and a user (FKs); deleting either cascades every dependent row', async () => {
      await expect(tokenInsert('oauth_access_tokens', 'f'.repeat(32))).rejects.toMatchObject({ code: '23503' });
      const clientId = await insertClient();
      await tokenInsert('oauth_access_tokens', clientId);
      await tokenInsert('oauth_refresh_tokens', clientId);
      const count = async (table: string) =>
        (await client.query({ text: `SELECT count(*)::int AS n FROM ${table} WHERE client_id = $1`, values: [clientId] })).rows[0].n as number;
      expect(await count('oauth_access_tokens')).toBe(1);
      await client.query({ text: `DELETE FROM oauth_clients WHERE client_id = $1`, values: [clientId] });
      expect(await count('oauth_access_tokens')).toBe(0);
      expect(await count('oauth_refresh_tokens')).toBe(0);

      const other = await client.query(
        `INSERT INTO users (email, display_name) VALUES ('oauth-0078-b@example.test', 'B') RETURNING id`,
      );
      const otherId = other.rows[0].id as string;
      const c2 = await insertClient();
      await client.query({
        text: `INSERT INTO oauth_access_tokens (token_hash, client_id, user_id, scopes, resource, expires_at)
               VALUES ($1, $2, $3, '["watch:read"]'::jsonb, 'r', now())`,
        values: [hex64(++seq), c2, otherId],
      });
      await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [otherId] });
      expect(await count('oauth_access_tokens')).toBe(0);
    });

    it('oauth_refresh_tokens.parent_id is a self-FK that SETs NULL when the parent is deleted', async () => {
      const clientId = await insertClient();
      const parent = await client.query({
        text: `INSERT INTO oauth_refresh_tokens (token_hash, family_id, client_id, user_id, scopes, resource, expires_at)
               VALUES ($1, gen_random_uuid(), $2, $3, '["offline_access"]'::jsonb, 'r', now()) RETURNING id, family_id`,
        values: [hex64(++seq), clientId, userId],
      });
      const child = await client.query({
        text: `INSERT INTO oauth_refresh_tokens (token_hash, family_id, parent_id, client_id, user_id, scopes, resource, expires_at)
               VALUES ($1, $2, $3, $4, $5, '["offline_access"]'::jsonb, 'r', now()) RETURNING id`,
        values: [hex64(++seq), parent.rows[0].family_id, parent.rows[0].id, clientId, userId],
      });
      await client.query({ text: `DELETE FROM oauth_refresh_tokens WHERE id = $1`, values: [parent.rows[0].id] });
      const left = await client.query({ text: `SELECT parent_id FROM oauth_refresh_tokens WHERE id = $1`, values: [child.rows[0].id] });
      expect(left.rows[0].parent_id).toBeNull();
    });

    it('oauth_audit: every OAUTH_AUDIT_EVENTS value admitted, a bogus one refused; client_id has NO FK (the audit outlives a pruned client); user_id SETs NULL (it outlives the user)', async () => {
      expect([...OAUTH_AUDIT_EVENTS]).toEqual([
        'consent_granted',
        'consent_denied',
        'client_disconnected',
        'family_revoked_on_reuse',
      ]);
      const other = await client.query(
        `INSERT INTO users (email, display_name) VALUES ('oauth-0078-audit@example.test', 'A') RETURNING id`,
      );
      const auditUser = other.rows[0].id as string;
      const insert = (event: string, clientId = 'f'.repeat(32)) =>
        client.query({
          text: `INSERT INTO oauth_audit (event, user_id, client_id) VALUES ($1, $2, $3) RETURNING details, at`,
          values: [event, auditUser, clientId],
        });
      for (const event of OAUTH_AUDIT_EVENTS) {
        const row = await insert(event);
        expect(row.rows[0].details).toEqual({});
        expect(row.rows[0].at).toBeInstanceOf(Date);
      }
      // A client id that no oauth_clients row carries is fine — the pruner may have removed the client.
      await insert('consent_granted', '0'.repeat(32));
      await expect(insert('token_minted')).rejects.toMatchObject({ code: '23514' });
      await expect(
        client.query({ text: `INSERT INTO oauth_audit (event, user_id, client_id) VALUES ('consent_denied', $1, NULL)`, values: [auditUser] }),
      ).rejects.toMatchObject({ code: '23502' });
      // A NULL user (a deleted one) is admitted.
      await client.query(`INSERT INTO oauth_audit (event, user_id, client_id) VALUES ('consent_denied', NULL, '${'0'.repeat(32)}')`);
      const fks = await client.query(
        `SELECT conname FROM pg_constraint WHERE conrelid = 'oauth_audit'::regclass AND contype = 'f'`,
      );
      expect(fks.rows.map((r) => r.conname)).toEqual(['oauth_audit_user_id_users_id_fk']);
      const before = await client.query(`SELECT count(*)::int AS n FROM oauth_audit`);
      await client.query({ text: `DELETE FROM users WHERE id = $1`, values: [auditUser] });
      const left = await client.query({ text: `SELECT count(*)::int AS n FROM oauth_audit WHERE user_id = $1`, values: [auditUser] });
      expect(left.rows[0].n).toBe(0);
      const after = await client.query(`SELECT count(*)::int AS n, count(user_id)::int AS with_user FROM oauth_audit`);
      expect(after.rows[0].n).toBe(before.rows[0].n); // every row survived the user…
      expect(after.rows[0].with_user).toBe(0); // …with its user_id nulled
    });
  });

  // PRD R-254 / DESIGN-004 D-26 — the Haynes Quest card: seeded per slug, granted to Family only.
  describe('0079 haynes quest catalog card (per-slug seed + a Family grant that rides the insert)', () => {
    const FAMILY_ROLE_ID = '33333333-3333-4333-8333-333333333333';
    const seedSql = readFileSync(
      join(DEFAULT_MIGRATIONS_FOLDER, '0079_haynes_quest_catalog_card.sql'),
      'utf8',
    );
    const cardGrants = async () => {
      const res = await client.query(
        `SELECT rag.role_id FROM role_app_grants rag
           JOIN app_catalog ac ON ac.id = rag.app_id AND ac.slug = 'haynes-quest'`,
      );
      return res.rows.map((r) => r.role_id as string);
    };
    // Each scenario runs in a transaction that is rolled back, so the migrated state stays pristine.
    const inRolledBackTx = async (fn: () => Promise<void>) => {
      await client.query('BEGIN');
      try {
        await fn();
      } finally {
        await client.query('ROLLBACK');
      }
    };

    it('the migrated state grants the card to the Family role only (Admin implicit, no Default row)', async () => {
      expect(await cardGrants()).toEqual([FAMILY_ROLE_ID]);
    });

    it('a fresh insert writes the card and exactly one grant, for Family', async () => {
      await inRolledBackTx(async () => {
        await client.query(`DELETE FROM app_catalog WHERE slug = 'haynes-quest'`); // grant cascades
        expect(await cardGrants()).toEqual([]);
        await client.query(seedSql);
        const card = await client.query(
          `SELECT name, description, url, icon, sort_order FROM app_catalog WHERE slug = 'haynes-quest'`,
        );
        expect(card.rows).toEqual([
          {
            name: 'Haynes Quest',
            description: 'Play — our family adventure game',
            url: 'https://quest.haynesnetwork.com',
            icon: 'haynes-quest',
            sort_order: 110,
          },
        ]);
        expect(await cardGrants()).toEqual([FAMILY_ROLE_ID]);
      });
    });

    it('an existing haynes-quest card wins: no second row, its edits and revoked grant stay as the admin left them', async () => {
      await inRolledBackTx(async () => {
        await client.query(
          `UPDATE app_catalog SET description = 'admin copy', url = 'https://example.com/quest' WHERE slug = 'haynes-quest'`,
        );
        await client.query(
          `DELETE FROM role_app_grants WHERE role_id = $1
             AND app_id = (SELECT id FROM app_catalog WHERE slug = 'haynes-quest')`,
          [FAMILY_ROLE_ID],
        );
        await client.query(seedSql);
        const rows = await client.query(
          `SELECT description, url FROM app_catalog WHERE slug = 'haynes-quest'`,
        );
        expect(rows.rows).toEqual([
          { description: 'admin copy', url: 'https://example.com/quest' },
        ]);
        expect(await cardGrants()).toEqual([]); // never re-granted behind the admin's back
      });
    });

    it('an all-apps Family role gets no grant row (grants_all roles store none)', async () => {
      await inRolledBackTx(async () => {
        await client.query(`DELETE FROM app_catalog WHERE slug = 'haynes-quest'`);
        await client.query(`UPDATE roles SET grants_all = true WHERE id = $1`, [FAMILY_ROLE_ID]);
        await client.query(seedSql);
        const card = await client.query(
          `SELECT count(*)::int AS n FROM app_catalog WHERE slug = 'haynes-quest'`,
        );
        expect(card.rows[0].n).toBe(1);
        expect(await cardGrants()).toEqual([]);
      });
    });
  });

  // ADR-092 / DESIGN-051 D-07 (PLAN-071 S2 — migration 0080, journal idx 79): watch_marks.action admits the two
  // Watchlist Change actions, built from WATCH_MARK_ACTIONS; nothing else about the table changes.
  describe('0080 watchlist marks (ADR-092 — the action CHECK admits watchlist_add / watchlist_remove)', () => {
    const OWNER = 12874061;

    it('admits both new actions with the D-03 row shape, still refuses a bogus action, and matches enums.ts', async () => {
      await client.query({
        text: `INSERT INTO watch_accounts (plex_account_id, username, role) VALUES ($1, 'owner-0080', 'household')`,
        values: [OWNER],
      });
      try {
        const insert = (action: string, plexResult = 'pending') =>
          client.query({
            text: `INSERT INTO watch_marks (plex_account_id, action, scope, title_key, kind, title, plex_guid, query,
                                            consumer, plex_result)
                   VALUES ($1, $2, 'movie', 'plex:plex://movie/5d776824151a60001f24a29e', 'movie', 'The Terminator',
                           'plex://movie/5d776824151a60001f24a29e', 'add the terminator', 'hop', $3)
                   RETURNING flipped`,
            values: [OWNER, action, plexResult],
          });
        for (const action of ['watchlist_add', 'watchlist_remove']) {
          expect(WATCH_MARK_ACTIONS).toContain(action);
          for (const plexResult of ['pending', 'written', 'failed']) {
            const r = await insert(action, plexResult);
            expect(r.rows[0].flipped).toEqual([]);
          }
        }
        for (const action of WATCH_MARK_ACTIONS) await insert(action);
        await expect(insert('watchlist')).rejects.toMatchObject({ code: '23514' });
        await expect(insert('watchlist_clear')).rejects.toMatchObject({ code: '23514' });

        // The live CHECK names exactly WATCH_MARK_ACTIONS (parity both ways).
        const def = await client.query(
          `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'watch_marks_action_enum'`,
        );
        const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
        expect(listed.sort()).toEqual([...WATCH_MARK_ACTIONS].sort());
      } finally {
        await client.query({ text: `DELETE FROM watch_marks WHERE plex_account_id = $1`, values: [OWNER] });
        await client.query({ text: `DELETE FROM watch_accounts WHERE plex_account_id = $1`, values: [OWNER] });
      }
    });
  });

  // ADR-093 / DESIGN-052 D-05 (PLAN-072 S2 — migration 0081, journal idx 80): the Watchlist Registry, the
  // Deleted-Release Record, the Seerr enrollments, trash_sweep_status, three new columns and two CHECK relaxes.
  // Additive; every enumerated column's CHECK is compared against its enums.ts const array (parity both ways).
  describe('0081 watchlist protection (ADR-093 — registry, release record, sweep status, CHECK relaxes)', () => {
    async function checkValues(conname: string): Promise<string[]> {
      const def = await client.query({
        text: `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
        values: [conname],
      });
      expect(def.rows.length, conname).toBe(1);
      return [...String(def.rows[0].def).matchAll(/'([a-z_-]+)'/g)].map((m) => m[1]!).sort();
    }
    async function columnsOf(table: string): Promise<Set<string>> {
      const cols = await client.query({
        text: `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
        values: [table],
      });
      return new Set(cols.rows.map((r) => r.column_name as string));
    }

    it('creates the eight tables with the D-05 columns (no URL column on the release record)', async () => {
      const expected: Record<string, string[]> = {
        watchlist_registry_runs: ['id', 'trigger', 'status', 'failure', 'started_at', 'finished_at', 'counts'],
        watchlist_registry_accounts: [
          'plex_account_id', 'class', 'plex_uuid', 'seerr_user_id', 'status', 'first_seen_at', 'left_at',
          'item_count', 'updated_at',
        ],
        watchlist_registry_sources: [
          'plex_account_id', 'source', 'status', 'last_outcome', 'last_error_class', 'last_attempt_at',
          'last_ok_at', 'failing_since', 'last_ok_count', 'empty_unverified', 'hidden_logged_at', 'updated_at',
        ],
        watchlist_registry_items: [
          'plex_account_id', 'discover_id', 'kind', 'source', 'tmdb_id', 'tvdb_id', 'imdb_id', 'first_seen_at',
          'last_seen_at',
        ],
        plex_discover_ids: ['discover_id', 'kind', 'tmdb_id', 'tvdb_id', 'imdb_id', 'resolved_at', 'not_found_at', 'attempts'],
        trash_deleted_releases: [
          'id', 'arr_kind', 'arr_item_id', 'media_item_id', 'batch_item_id', 'tmdb_id', 'tvdb_id', 'imdb_id', 'title',
          'year', 'season', 'identity_source', 'release_title', 'release_group', 'quality', 'resolution',
          'size_bytes', 'file_name', 'indexer', 'years', 'term', 'term_confidence', 'state', 'origin', 'recorded_at',
          'activated_at', 'expires_at', 'ended_at', 'readd_seen_at', 'readd_same_release',
        ],
        seerr_watchlist_enrollments: [
          'seerr_user_id', 'plex_account_id', 'enrolled_at', 'already_on', 'optout_observed_at', 'last_checked_at',
          'confirmed_at', // DESIGN-052 D-25bs — null = pending (inserted before the app's write)
          'movies_before', // DESIGN-052 D-25cj — the user's own flags before the app's write (what a rollback restores)
          'tv_before',
        ],
        trash_sweep_status: ['id', 'last_outcome', 'last_reason', 'last_at', 'paused_since', 'last_ok_at'],
      };
      for (const [table, cols] of Object.entries(expected)) {
        const have = await columnsOf(table);
        for (const c of cols) expect(have.has(c), `${table}.${c}`).toBe(true);
        expect(have.size, `${table} has exactly the D-05 columns`).toBe(cols.length);
      }
      const release = await columnsOf('trash_deleted_releases');
      expect([...release].filter((c) => c.includes('url'))).toEqual([]);
      expect(await columnsOf('trash_batch_items')).toContain('keep_reason');
      const candidates = await columnsOf('trash_candidates');
      expect(candidates).toContain('plex_guid');
      expect(candidates).toContain('rule_evaluation_failed');
    });

    it('every enumerated CHECK names exactly its enums.ts const array', async () => {
      const pairs: Array<[string, readonly string[]]> = [
        ['watchlist_registry_runs_trigger_enum', WATCHLIST_REGISTRY_TRIGGERS],
        ['watchlist_registry_runs_status_enum', WATCHLIST_REGISTRY_RUN_STATUSES],
        ['watchlist_registry_runs_failure_enum', WATCHLIST_REGISTRY_RUN_FAILURES],
        ['watchlist_registry_accounts_class_enum', WATCHLIST_ACCOUNT_CLASSES],
        ['watchlist_registry_accounts_status_enum', WATCHLIST_ACCOUNT_STATUSES],
        ['watchlist_registry_sources_source_enum', WATCHLIST_SOURCES],
        ['watchlist_registry_sources_status_enum', WATCHLIST_SOURCE_STATUSES],
        ['watchlist_registry_sources_outcome_enum', WATCHLIST_SOURCE_OUTCOMES],
        ['watchlist_registry_items_kind_enum', WATCHLIST_ITEM_KINDS],
        ['watchlist_registry_items_source_enum', WATCHLIST_SOURCES],
        ['plex_discover_ids_kind_enum', WATCHLIST_ITEM_KINDS],
        ['trash_deleted_releases_arr_kind_enum', DELETED_RELEASE_ARR_KINDS],
        ['trash_deleted_releases_identity_source_enum', DELETED_RELEASE_IDENTITY_SOURCES],
        ['trash_deleted_releases_term_confidence_enum', DELETED_RELEASE_TERM_CONFIDENCES],
        ['trash_deleted_releases_state_enum', DELETED_RELEASE_STATES],
        ['trash_deleted_releases_origin_enum', DELETED_RELEASE_ORIGINS],
        ['trash_sweep_status_outcome_enum', TRASH_SWEEP_OUTCOMES],
        ['trash_batch_items_keep_reason_enum', TRASH_KEEP_REASONS],
        ['sync_runs_run_kind_enum', SYNC_RUN_KINDS],
        ['app_settings_key_enum', APP_SETTING_KEYS],
        ['seerr_issue_writes_kind_enum', SEERR_ISSUE_WRITE_KINDS],
        ['seerr_issue_writes_state_enum', SEERR_ISSUE_WRITE_STATES],
      ];
      for (const [conname, values] of pairs) {
        expect(await checkValues(conname), conname).toEqual([...values].sort());
      }
      expect(SYNC_RUN_KINDS).toContain('watchlist-registry');
      expect(APP_SETTING_KEYS).toContain('seerr_watchlist_enroll');
      expect(APP_SETTING_KEYS).toContain('age_guard_ignore_library_fill');
    });

    it('rejects a malformed discover id, a bogus status, a second sweep-status row; cascades an account', async () => {
      const ACCT = 'test-0081-acct';
      await client.query({
        text: `INSERT INTO watchlist_registry_accounts (plex_account_id, class) VALUES ($1, 'friend')`,
        values: [ACCT],
      });
      try {
        await client.query({
          text: `INSERT INTO watchlist_registry_sources (plex_account_id, source, status, last_outcome, last_attempt_at)
                 VALUES ($1, 'community', 'read', 'ok', now())`,
          values: [ACCT],
        });
        await client.query({
          text: `INSERT INTO watchlist_registry_items (plex_account_id, discover_id, kind, source)
                 VALUES ($1, '5d776824151a60001f24a29e', 'movie', 'community')`,
          values: [ACCT],
        });
        await expect(
          client.query({
            text: `INSERT INTO watchlist_registry_items (plex_account_id, discover_id, kind, source)
                   VALUES ($1, '5D776824151A60001F24A29E', 'movie', 'community')`,
            values: [ACCT],
          }),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          client.query({
            text: `INSERT INTO watchlist_registry_items (plex_account_id, discover_id, kind, source)
                   VALUES ($1, '5d776824151a60001f24a29f', 'MOVIE', 'community')`,
            values: [ACCT],
          }),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          client.query({
            text: `UPDATE watchlist_registry_sources SET status = 'hidden' WHERE plex_account_id = $1`,
            values: [ACCT],
          }),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.query({ text: `DELETE FROM watchlist_registry_accounts WHERE plex_account_id = $1`, values: [ACCT] });
      }
      const left = await client.query({
        text: `SELECT (SELECT count(*)::int FROM watchlist_registry_sources WHERE plex_account_id = $1) AS s,
                      (SELECT count(*)::int FROM watchlist_registry_items WHERE plex_account_id = $1) AS i`,
        values: [ACCT],
      });
      expect(left.rows[0]).toEqual({ s: 0, i: 0 });

      await client.query(`INSERT INTO trash_sweep_status (id, last_outcome, last_at) VALUES (1, 'ok', now())`);
      try {
        await expect(
          client.query(`INSERT INTO trash_sweep_status (id, last_outcome, last_at) VALUES (2, 'ok', now())`),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.query(`DELETE FROM trash_sweep_status`);
      }
    });
  });

  // ADR-083 / DESIGN-046 D-11 (PLAN-065, issue #583 item 1 — migration 0082, journal idx 81): the janitor acts once
  // per download, so arr_queue_cleanup_actions.action admits `skipped_mixed` and `skipped_gone`. Additive.
  describe('0082 janitor download actions (DESIGN-046 D-11 — the action CHECK admits skipped_mixed / skipped_gone)', () => {
    it('admits both new actions, still refuses a bogus action, and matches enums.ts', async () => {
      const insert = (action: string) =>
        client.query({
          text: `INSERT INTO arr_queue_cleanup_actions (instance, queue_item_id, download_id, action_class, mode, action, outcome)
                 VALUES ('sonarr', 1, 'dl-0082', 'have_better', 'enforce', $1, 'observed')`,
          values: [action],
        });
      try {
        expect(QUEUE_CLEANUP_ACTIONS).toContain('skipped_mixed');
        expect(QUEUE_CLEANUP_ACTIONS).toContain('skipped_gone');
        for (const action of QUEUE_CLEANUP_ACTIONS) await insert(action);
        await expect(insert('skipped_pack')).rejects.toMatchObject({ code: '23514' });
        await expect(insert('covered')).rejects.toMatchObject({ code: '23514' });

        // The live CHECK names exactly QUEUE_CLEANUP_ACTIONS (parity both ways).
        const def = await client.query(
          `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'arr_queue_cleanup_actions_action_enum'`,
        );
        const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
        expect(listed.sort()).toEqual([...QUEUE_CLEANUP_ACTIONS].sort());
      } finally {
        await client.query(`DELETE FROM arr_queue_cleanup_actions WHERE download_id = 'dl-0082'`);
      }
    });
  });

  // ADR-083 / DESIGN-046 D-12 (PLAN-065, Q-01 — migration 0083, journal idx 82): Lidarr's match rejections classify
  // as the report-only `manual_match`, so arr_queue_cleanup_actions.action_class admits it. Additive.
  describe('0083 janitor manual match (DESIGN-046 D-12 — the class CHECK admits manual_match)', () => {
    it('admits every class incl. manual_match, still refuses a bogus class, and matches enums.ts', async () => {
      const insert = (actionClass: string) =>
        client.query({
          text: `INSERT INTO arr_queue_cleanup_actions (instance, queue_item_id, download_id, action_class, mode, action, outcome)
                 VALUES ('lidarr', 1, 'dl-0083', $1, 'census', 'none', 'observed')`,
          values: [actionClass],
        });
      try {
        expect(QUEUE_CLEANUP_ACTION_CLASSES).toContain('manual_match');
        for (const actionClass of QUEUE_CLEANUP_ACTION_CLASSES) await insert(actionClass);
        await expect(insert('manual_import')).rejects.toMatchObject({ code: '23514' });
        await expect(insert('match')).rejects.toMatchObject({ code: '23514' });

        // The live CHECK names exactly QUEUE_CLEANUP_ACTION_CLASSES (parity both ways).
        const def = await client.query(
          `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'arr_queue_cleanup_actions_class_enum'`,
        );
        const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
        expect(listed.sort()).toEqual([...QUEUE_CLEANUP_ACTION_CLASSES].sort());
      } finally {
        await client.query(`DELETE FROM arr_queue_cleanup_actions WHERE download_id = 'dl-0083'`);
      }
    });
  });

  // ADR-094 / DESIGN-046 D-13 + D-14 (PLAN-065 — migration 0084, journal idx 83): the action CHECK admits `skipped_loop`
  // and `skipped_unblockable`; arr_queue_cleanup_actions gains `target_id` and a partial index on the rows that landed;
  // arr_queue_cleanup_block_terms holds the janitor release block's term records. Additive.
  describe('0084 janitor manual_match enforce (DESIGN-046 D-13 + D-14)', () => {
    it('admits the new actions, stores target_id, indexes landed rows per target, and matches enums.ts', async () => {
      const insert = (action: string, outcome = 'observed', targetId: number | null = null) =>
        client.query({
          text: `INSERT INTO arr_queue_cleanup_actions (instance, queue_item_id, download_id, action_class, mode, action, outcome, target_id)
                 VALUES ('lidarr', 1, 'dl-0084', 'manual_match', 'enforce', $1, $2, $3)`,
          values: [action, outcome, targetId],
        });
      try {
        expect(QUEUE_CLEANUP_ACTIONS).toContain('skipped_loop');
        expect(QUEUE_CLEANUP_ACTIONS).toContain('skipped_unblockable');
        for (const action of QUEUE_CLEANUP_ACTIONS) await insert(action);
        await insert('blocklisted_searched', 'done', 5440);
        await expect(insert('skipped_forever')).rejects.toMatchObject({ code: '23514' });
        const stored = await client.query(
          `SELECT target_id FROM arr_queue_cleanup_actions WHERE download_id = 'dl-0084' AND target_id IS NOT NULL`,
        );
        expect(stored.rows).toEqual([{ target_id: 5440 }]);

        const def = await client.query(
          `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'arr_queue_cleanup_actions_action_enum'`,
        );
        const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
        expect(listed.sort()).toEqual([...QUEUE_CLEANUP_ACTIONS].sort());

        const idx = await client.query(
          `SELECT indexdef FROM pg_indexes WHERE indexname = 'arr_queue_cleanup_actions_target_done_idx'`,
        );
        expect(String(idx.rows[0].indexdef)).toMatch(/WHERE \(\(outcome = 'done'::text\) AND \(target_id IS NOT NULL\)\)/);
      } finally {
        await client.query(`DELETE FROM arr_queue_cleanup_actions WHERE download_id = 'dl-0084'`);
      }
    });

    it('creates arr_queue_cleanup_block_terms: an instance CHECK, a required term and expiry, the live index', async () => {
      const insert = (instance: string, term: string | null = '/^[^a-z0-9]*a[^a-z0-9]*$/i') =>
        client.query({
          text: `INSERT INTO arr_queue_cleanup_block_terms (instance, term, release_title, download_id, target_id, expires_at)
                 VALUES ($1, $2, 'A', 'dl-0084', 1, now() + interval '365 days')`,
          values: [instance, term],
        });
      try {
        await insert('lidarr');
        await expect(insert('plex')).rejects.toMatchObject({ code: '23514' });
        await expect(insert('lidarr', null)).rejects.toMatchObject({ code: '23502' });
        const idx = await client.query(
          `SELECT indexname FROM pg_indexes WHERE tablename = 'arr_queue_cleanup_block_terms'`,
        );
        expect(idx.rows.map((r) => r.indexname).sort()).toEqual([
          'arr_queue_cleanup_block_terms_live_idx',
          'arr_queue_cleanup_block_terms_pkey',
        ]);
      } finally {
        await client.query(`DELETE FROM arr_queue_cleanup_block_terms WHERE download_id = 'dl-0084'`);
      }
    });
  });

  // ADR-095 / DESIGN-046 D-15..D-20 (PLAN-065 — migration 0085, journal idx 84): the janitor covers the download suite.
  // The instance CHECK admits lazylibrarian + kapowarr, queue_item_id is nullable, item_ref + attempts are new, the
  // class and action CHECKs admit leftover / fail_loop and removed_leftover / skipped_seeding. Additive.
  describe('0085 janitor suite sources (DESIGN-046 D-15..D-20)', () => {
    it('admits the new instances, classes and actions, a null queue_item_id with an item_ref, and matches enums.ts', async () => {
      const insert = (
        instance: string,
        actionClass: string,
        action = 'none',
        queueItemId: number | null = null,
        itemRef: string | null = 'bk1/ebook',
        attempts: number | null = null,
      ) =>
        client.query({
          text: `INSERT INTO arr_queue_cleanup_actions (instance, queue_item_id, item_ref, attempts, download_id, action_class, mode, action, outcome)
                 VALUES ($1, $2, $3, $4, 'dl-0085', $5, 'census', $6, 'observed')`,
          values: [instance, queueItemId, itemRef, attempts, actionClass, action],
        });
      try {
        expect(QUEUE_CLEANUP_INSTANCES).toEqual(['sonarr', 'radarr', 'lidarr', 'lazylibrarian', 'kapowarr']);
        for (const instance of QUEUE_CLEANUP_INSTANCES) await insert(instance, 'unknown', 'none', 7);
        for (const actionClass of QUEUE_CLEANUP_ACTION_CLASSES) await insert('lazylibrarian', actionClass);
        for (const action of QUEUE_CLEANUP_ACTIONS) await insert('lazylibrarian', 'leftover', action);
        await insert('lazylibrarian', 'fail_loop', 'none', null, 'bk2/audiobook', 173);
        await expect(insert('bazarr', 'unknown')).rejects.toMatchObject({ code: '23514' });
        await expect(insert('lazylibrarian', 'looping')).rejects.toMatchObject({ code: '23514' });
        await expect(insert('lazylibrarian', 'leftover', 'deleted_everything')).rejects.toMatchObject({ code: '23514' });
        const stored = await client.query(
          `SELECT queue_item_id, item_ref, attempts FROM arr_queue_cleanup_actions WHERE download_id = 'dl-0085' AND attempts IS NOT NULL`,
        );
        expect(stored.rows).toEqual([{ queue_item_id: null, item_ref: 'bk2/audiobook', attempts: 173 }]);

        // Every live CHECK names exactly its enums.ts list (parity both ways).
        for (const [name, values] of [
          ['arr_queue_cleanup_actions_instance_enum', QUEUE_CLEANUP_INSTANCES],
          ['arr_queue_cleanup_actions_class_enum', QUEUE_CLEANUP_ACTION_CLASSES],
          ['arr_queue_cleanup_actions_action_enum', QUEUE_CLEANUP_ACTIONS],
        ] as const) {
          const def = await client.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [
            name,
          ]);
          const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
          expect(listed.sort()).toEqual([...values].sort());
        }

        const idx = await client.query(
          `SELECT indexdef FROM pg_indexes WHERE indexname = 'arr_queue_cleanup_actions_item_ref_idx'`,
        );
        expect(String(idx.rows[0].indexdef)).toMatch(/\(instance, item_ref, created_at\) WHERE \(item_ref IS NOT NULL\)/);
      } finally {
        await client.query(`DELETE FROM arr_queue_cleanup_actions WHERE download_id = 'dl-0085'`);
      }
    });
  });

  // ADR-097 / DESIGN-052 D-27 (migration 0087, journal idx 86): the Title Exclusion audit table. Additive.
  describe('0087 trash title exclusions (ADR-097 — the app-written import-list exclusion audit)', () => {
    it('creates trash_title_exclusions: kind and origin CHECKs matching enums.ts, the key CHECK, the index', async () => {
      const insert = (kind: string, origin: string, tmdbId: number | null, tvdbId: number | null) =>
        client.query({
          text: `INSERT INTO trash_title_exclusions (arr_kind, tmdb_id, tvdb_id, title, year, arr_exclusion_id, origin)
                 VALUES ($1, $2, $3, 'T-0087', 2024, 1, $4)`,
          values: [kind, tmdbId, tvdbId, origin],
        });
      try {
        for (const origin of TITLE_EXCLUSION_ORIGINS) await insert('radarr', origin, 420634, null);
        await insert('sonarr', 'sweep', null, 81189);
        await expect(insert('lidarr', 'sweep', 1, 1)).rejects.toMatchObject({ code: '23514' });
        await expect(insert('radarr', 'seerr', 1, null)).rejects.toMatchObject({ code: '23514' });
        // the *arr's own key is required: a tmdb id on Radarr, a tvdb id on Sonarr
        await expect(insert('radarr', 'sweep', null, 81189)).rejects.toMatchObject({ code: '23514' });
        await expect(insert('sonarr', 'sweep', 420634, null)).rejects.toMatchObject({ code: '23514' });
        await expect(insert('radarr', 'sweep', 0, null)).rejects.toMatchObject({ code: '23514' });
        for (const [name, values] of [
          ['trash_title_exclusions_arr_kind_enum', TITLE_EXCLUSION_ARR_KINDS],
          ['trash_title_exclusions_origin_enum', TITLE_EXCLUSION_ORIGINS],
        ] as const) {
          const def = await client.query(
            `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
            [name],
          );
          const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
          expect(listed.sort()).toEqual([...values].sort());
        }
        const idx = await client.query(
          `SELECT indexname FROM pg_indexes WHERE tablename = 'trash_title_exclusions'`,
        );
        expect(idx.rows.map((r) => r.indexname).sort()).toEqual([
          'trash_title_exclusions_kind_created_idx',
          'trash_title_exclusions_pkey',
        ]);
      } finally {
        await client.query(`DELETE FROM trash_title_exclusions WHERE title = 'T-0087'`);
      }
    });
  });

  describe('0102 mislabel_block_terms name terms (ADR-113 / DESIGN-055 Q-10 ruling)', () => {
    it('adds the term kind and the name token, ties each kind to its fields and origins, and keys one live term per kind', async () => {
      const insert = (series: number, fields: Record<string, unknown> = {}) => {
        const row = { kind: 'pair', release_group: null, name_token: 'S01E11 Secret Menu', origin: 'staff', state: 'active', ended_at: null, ...fields };
        return client.query({
          text: `INSERT INTO mislabel_block_terms (series_id, series_title, kind, release_group, name_token, term, state, origin, expires_at, ended_at)
                 VALUES ($1, 'Regular Show: The Lost Tapes', $2, $3, $4, '/x/i', $5, $6, now() + interval '365 days', $7)`,
          values: [series, row.kind, row.release_group, row.name_token, row.state, row.origin, row.ended_at],
        });
      };
      try {
        // An existing-style group row (no kind given) is a group term.
        await client.query(
          `INSERT INTO mislabel_block_terms (series_id, series_title, release_group, term, origin, expires_at)
           VALUES (9102000, 'Regular Show: The Lost Tapes', 'BiOMA', '/x/i', 'adoption', now() + interval '365 days')`,
        );
        const kind = await client.query(`SELECT kind, name_token FROM mislabel_block_terms WHERE series_id = 9102000`);
        expect(kind.rows).toEqual([{ kind: 'group', name_token: null }]);
        for (const k of MISLABEL_TERM_KINDS.filter((x) => x !== 'group')) {
          for (const origin of ['staff', 'adoption']) await insert(9_102_001, { kind: k, name_token: `${k} ${origin}`, origin });
        }
        expect(MISLABEL_TERM_ORIGINS).toContain('staff');
        await expect(insert(9_102_002, { kind: 'title' })).rejects.toMatchObject({ code: '23514' });
        // A name term names no group, a group term no name; each needs its own.
        await expect(insert(9_102_002, { release_group: 'BiOMA' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_102_002, { name_token: null })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_102_002, { kind: 'group', name_token: null })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_102_002, { kind: 'group', release_group: 'BiOMA' })).rejects.toMatchObject({ code: '23514' });
        // A name term comes from staff or the adoption, a group term from a re-map or the adoption.
        await expect(insert(9_102_002, { origin: 'remap' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_102_002, { kind: 'group', release_group: 'BiOMA', name_token: null, origin: 'staff' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_102_002, { origin: 'janitor' })).rejects.toMatchObject({ code: '23514' });
        // One live term per (series, kind, group or name), case-insensitive; an ended one does not count.
        await insert(9_102_003);
        await expect(insert(9_102_003, { name_token: 's01e11 secret menu' })).rejects.toMatchObject({ code: '23505' });
        await insert(9_102_003, { state: 'removed', ended_at: new Date() });
        await insert(9_102_003, { name_token: 'S01E13 Smoke Alarm' });
        // The same text under another kind, or as a group, is another term.
        await insert(9_102_003, { kind: 'alias' });
        await insert(9_102_003, { kind: 'group', release_group: 'S01E11 Secret Menu', name_token: null, origin: 'adoption' });
        const nullable = await client.query(
          `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'mislabel_block_terms' AND column_name = 'release_group'`,
        );
        expect(nullable.rows[0].is_nullable).toBe('YES');
      } finally {
        await client.query(`DELETE FROM mislabel_block_terms WHERE series_id BETWEEN 9102000 AND 9102099`);
      }
    });
  });

  describe('0105 seerr_issue_writes (ADR-111 C-03 / DESIGN-055 D-10, PLAN-077 P7)', () => {
    it('creates the bridge write rows with their CHECKs (one per issue and kind, never user 1), the Fix link column and the setting key', async () => {
      await client.query(
        `INSERT INTO seerr_issues (seerr_issue_id, issue_type, status, seerr_created_at, seerr_updated_at, read_at)
         VALUES (990105, 1, 'open', now(), now(), now())`,
      );
      const write = (kind: string, state: string, user: number, doneAt: string | null) =>
        client.query({
          text: `INSERT INTO seerr_issue_writes (seerr_issue_id, kind, state, body, seerr_user_id, done_at)
                 VALUES (990105, $1, $2, 'Thanks for the report.', $3, $4::timestamptz) RETURNING id`,
          values: [kind, state, user, doneAt],
        });
      try {
        await write('comment', 'intended', 19, null);
        // One per issue and kind, ever.
        await expect(write('comment', 'done', 19, new Date().toISOString())).rejects.toMatchObject({ code: '23505' });
        await write('resolve', 'done', 19, new Date().toISOString());
        await client.query(`DELETE FROM seerr_issue_writes WHERE seerr_issue_id = 990105 AND kind = 'resolve'`);
        // Never the owner's account; `done` iff done_at; known kinds and states only.
        await expect(write('resolve', 'intended', 1, null)).rejects.toMatchObject({ code: '23514' });
        await expect(write('resolve', 'done', 19, null)).rejects.toMatchObject({ code: '23514' });
        await expect(write('resolve', 'failed', 19, new Date().toISOString())).rejects.toMatchObject({ code: '23514' });
        await expect(write('delete', 'intended', 19, null)).rejects.toMatchObject({ code: '23514' });
        await expect(write('resolve', 'posted', 19, null)).rejects.toMatchObject({ code: '23514' });
        // The mirror row cannot go while a write names it.
        await expect(client.query(`DELETE FROM seerr_issues WHERE seerr_issue_id = 990105`)).rejects.toMatchObject({ code: '23503' });
        const col = await client.query(
          `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'fix_requests' AND column_name = 'seerr_issue_id'`,
        );
        expect(col.rows[0].is_nullable).toBe('YES');
        await client.query(`INSERT INTO app_settings (key, value) VALUES ('seerr_issue_bridge', '{}'::jsonb)`);
        await client.query(`DELETE FROM app_settings WHERE key = 'seerr_issue_bridge'`);
      } finally {
        await client.query(`DELETE FROM seerr_issue_writes WHERE seerr_issue_id = 990105`);
        await client.query(`DELETE FROM seerr_issues WHERE seerr_issue_id = 990105`);
      }
    });
  });

  describe('0106 watch_carries kind wrong_content (DESIGN-055 P4 decision 38)', () => {
    it('admits the Wrong-Content Replace carry and still refuses an unknown kind', async () => {
      const insert = (kind: string) =>
        client.query({ text: `INSERT INTO watch_carries (kind, series_id, status, taken_at) VALUES ($1, 990106, 'snapshot', now())`, values: [kind] });
      try {
        await insert('wrong_content');
        await expect(insert('replace')).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.query(`DELETE FROM watch_carries WHERE series_id = 990106`);
      }
    });
  });

  // ADR-117 / DESIGN-052 D-29 (migration 0110): the legacy release names and download jobs. Additive.
  describe('0110 legacy release names (ADR-117 / DESIGN-052 D-29)', () => {
    it('creates legacy_release_names and legacy_download_jobs with their columns', async () => {
      const cols = await client.query(
        `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
          WHERE table_name IN ('legacy_release_names', 'legacy_download_jobs')
          ORDER BY table_name, ordinal_position`,
      );
      const of = (table: string) =>
        cols.rows.filter((r) => r.table_name === table).map((r) => `${r.column_name} ${r.data_type} ${r.is_nullable}`);
      expect(of('legacy_release_names')).toEqual([
        'id uuid NO',
        'arr_kind text NO',
        'external_id integer NO',
        'record_kind text NO',
        'release_name text NO',
        'size_bytes bigint YES',
        'occurred_at timestamp with time zone YES',
        'release_group text YES',
        'season integer YES',
        'quality text YES',
        'title text YES',
        'dedupe_key text NO',
        'loaded_at timestamp with time zone NO',
      ]);
      expect(of('legacy_download_jobs')).toEqual([
        'id uuid NO',
        'source text NO',
        'name text NO',
        'bytes bigint NO',
        'completed_at timestamp with time zone NO',
        'category text YES',
        'status text YES',
        'dedupe_key text NO',
        'loaded_at timestamp with time zone NO',
      ]);
    });

    it('refuses a URL or blank name, a file row without a size and a bad kind; dedupe_key is unique', async () => {
      const name = (key: string, fields: Record<string, unknown> = {}) => {
        const row = { arr_kind: 'radarr', external_id: 1, record_kind: 'grabbed', release_name: 'Some.Name.2020-GRP', size_bytes: null, ...fields };
        return client.query({
          text: `INSERT INTO legacy_release_names (arr_kind, external_id, record_kind, release_name, size_bytes, dedupe_key)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
          values: [row.arr_kind, row.external_id, row.record_kind, row.release_name, row.size_bytes, `test-0110-${key}`],
        });
      };
      const job = (key: string, fields: Record<string, unknown> = {}) => {
        const row = { name: 'Some.Name.2020-GRP', bytes: 100, ...fields };
        return client.query({
          text: `INSERT INTO legacy_download_jobs (source, name, bytes, completed_at, dedupe_key)
                 VALUES ('test-0110', $1, $2, now(), $3)`,
          values: [row.name, row.bytes, `test-0110-${key}`],
        });
      };
      try {
        for (const kind of LEGACY_RELEASE_RECORD_KINDS) {
          await name(`ok-${kind}`, { record_kind: kind, size_bytes: kind === 'file' ? 10 : null });
        }
        await name('ok-sonarr', { arr_kind: 'sonarr', release_name: ' Spaced.Name ' });
        await job('ok');
        // No URL, anywhere in the name; no blank name.
        await expect(name('url', { release_name: 'Some.Name https://example.invalid/x' })).rejects.toMatchObject({ code: '23514' });
        await expect(name('blank', { release_name: '   ' })).rejects.toMatchObject({ code: '23514' });
        await expect(job('url', { name: 'https://example.invalid/x' })).rejects.toMatchObject({ code: '23514' });
        await expect(job('blank', { name: ' ' })).rejects.toMatchObject({ code: '23514' });
        // A file row carries its exact byte size; a job its bytes.
        await expect(name('file-null', { record_kind: 'file' })).rejects.toMatchObject({ code: '23514' });
        await expect(name('file-zero', { record_kind: 'file', size_bytes: 0 })).rejects.toMatchObject({ code: '23514' });
        await expect(job('zero', { bytes: 0 })).rejects.toMatchObject({ code: '23514' });
        // Known kinds and a positive id only.
        await expect(name('lidarr', { arr_kind: 'lidarr' })).rejects.toMatchObject({ code: '23514' });
        await expect(name('deleted', { record_kind: 'deleted' })).rejects.toMatchObject({ code: '23514' });
        await expect(name('zero-id', { external_id: 0 })).rejects.toMatchObject({ code: '23514' });
        // One row per key.
        await expect(name('ok-grabbed')).rejects.toMatchObject({ code: '23505' });
        await expect(job('ok')).rejects.toMatchObject({ code: '23505' });
        for (const [conname, values] of [
          ['legacy_release_names_arr_kind_enum', DELETED_RELEASE_ARR_KINDS],
          ['legacy_release_names_record_kind_enum', LEGACY_RELEASE_RECORD_KINDS],
        ] as const) {
          const def = await client.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`, [conname]);
          const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
          expect(listed.sort(), conname).toEqual([...values].sort());
        }
      } finally {
        await client.query(`DELETE FROM legacy_release_names WHERE dedupe_key LIKE 'test-0110-%'`);
        await client.query(`DELETE FROM legacy_download_jobs WHERE dedupe_key LIKE 'test-0110-%'`);
      }
    });
  });

  describe('0104 watch_carries (ADR-114 / DESIGN-055 P4 decisions 26-34)', () => {
    it('creates the Watch Carry, its snapshot states and its mark audit with their CHECKs, and cascades', async () => {
      const item = await client.query(
        `INSERT INTO media_items (arr_kind, arr_item_id, title, sort_title, monitored, quality_profile_id, quality_profile_name, root_folder, tvdb_id)
         VALUES ('sonarr', 990104, 'Watch Carry 0104', 'watch carry 0104', true, 1, 'HD', '/tv', 990104) RETURNING id`,
      );
      const mediaItemId = item.rows[0].id as string;
      const carry = (kind: string, status: string) =>
        client.query({
          text: `INSERT INTO watch_carries (kind, media_item_id, series_id, season_numbers, status, taken_at)
                 VALUES ($1, $2, 192, '{5}', $3, now()) RETURNING id`,
          values: [kind, mediaItemId, status],
        });
      try {
        const id = (await carry('season_remap', 'snapshot')).rows[0].id as string;
        await carry('show_ordering', 'verified');
        await carry('second_copy', 'mismatch');
        await expect(carry('episode_remap', 'snapshot')).rejects.toMatchObject({ code: '23514' });
        await expect(carry('season_remap', 'done')).rejects.toMatchObject({ code: '23514' });
        const state = (account: string, count: number, offset: number) =>
          client.query({
            text: `INSERT INTO watch_carry_states (carry_id, server, plex_account_id, rating_key, season_number, episode_number,
                     parts, view_count, view_offset_ms, last_viewed_at)
                   VALUES ($1, 'haynestower', $2, '46420', 5, 10, '[{"name":"x.mkv","size":1}]', $3, $4, now())`,
            values: [id, account, count, offset],
          });
        await state('9000', 1, 0);
        await state('1001', 0, 421000);
        // A row holds state, and one account has one row per item.
        await expect(state('1002', 0, 0)).rejects.toMatchObject({ code: '23514' });
        await expect(state('9000', 2, 0)).rejects.toMatchObject({ code: '23505' });
        const mark = (phase: string, reason: string) =>
          client.query({
            text: `INSERT INTO watch_carry_marks (carry_id, server, plex_account_id, rating_key, phase, reason,
                     before_state, target_state, calls, ok)
                   VALUES ($1, 'haynestower', '9000', '46420', $2, $3, '{"viewCount":1,"viewOffset":0,"lastViewedAt":null}',
                     '{"viewCount":0,"viewOffset":0,"lastViewedAt":null}', '{unscrobble}', true)`,
            values: [id, phase, reason],
          });
        await mark('pre_clear', 'pre_clear');
        await mark('carry', 'stale');
        await mark('revert', 'restore');
        await expect(mark('later', 'stale')).rejects.toMatchObject({ code: '23514' });
        await expect(mark('carry', 'moved')).rejects.toMatchObject({ code: '23514' });
        // A deleted series keeps its carries (the audit outlives the item); deleting a carry takes its rows.
        await client.query(`DELETE FROM media_items WHERE id = $1`, [mediaItemId]);
        const kept = await client.query(`SELECT count(*)::int AS n FROM watch_carries WHERE id = $1 AND media_item_id IS NULL`, [id]);
        expect(kept.rows[0].n).toBe(1);
        await client.query(`DELETE FROM watch_carries WHERE id = $1`, [id]);
        const left = await client.query(
          `SELECT (SELECT count(*) FROM watch_carry_states WHERE carry_id = $1)::int AS s, (SELECT count(*) FROM watch_carry_marks WHERE carry_id = $1)::int AS m`,
          [id],
        );
        expect(left.rows[0]).toEqual({ s: 0, m: 0 });
      } finally {
        await client.query(`DELETE FROM watch_carries WHERE series_id = 192 AND taken_at IS NOT NULL AND (media_item_id = $1 OR media_item_id IS NULL)`, [mediaItemId]);
        await client.query(`DELETE FROM media_items WHERE id = $1`, [mediaItemId]);
      }
    });
  });

  describe('0103 release_pick_lists (ADR-109 C-04, C-06 / DESIGN-055 D-06, PLAN-077 P5)', () => {
    it('creates the Release List with its CHECKs, cascades with its item, and admits release_list_requested', async () => {
      const users = await client.query(`SELECT id FROM users LIMIT 1`);
      const item = await client.query(
        `INSERT INTO media_items (arr_kind, arr_item_id, title, sort_title, monitored, quality_profile_id, quality_profile_name, root_folder, tvdb_id)
         VALUES ('sonarr', 990103, 'Release Pick 0103', 'release pick 0103', true, 1, 'HD', '/tv', 990103) RETURNING id`,
      );
      const mediaItemId = item.rows[0].id as string;
      const insert = (kind: string, child: number | null, season: number | null) =>
        client.query({
          text: `INSERT INTO release_pick_lists (requester_id, media_item_id, arr_kind, target_child_id, season_number,
                   target_label, searched_at, reasons_version, rows, offers, counts)
                 VALUES ($1, $2, $3, $4, $5, 'S01E11 · Spice It Up', now(), 1, '[]', '[]', '{"grab":0}')`,
          values: [users.rows[0]?.id ?? null, mediaItemId, kind, child, season],
        });
      try {
        await insert('sonarr', 118407, 1);
        await insert('radarr', null, null);
        await expect(insert('lidarr', null, null)).rejects.toMatchObject({ code: '23514' });
        // An episode names its season; a movie names neither.
        await expect(insert('sonarr', 118407, null)).rejects.toMatchObject({ code: '23514' });
        await expect(insert('sonarr', null, 1)).rejects.toMatchObject({ code: '23514' });
        await expect(insert('radarr', 2934, null)).rejects.toMatchObject({ code: '23514' });
        const def = await client.query({
          text: `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
          values: ['ledger_events_event_type_enum'],
        });
        const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
        expect(listed.sort()).toEqual([...LEDGER_EVENT_TYPES].sort());
        expect(LEDGER_EVENT_TYPES).toContain('release_list_requested');
        await client.query(`DELETE FROM media_items WHERE id = $1`, [mediaItemId]);
        const left = await client.query(`SELECT count(*)::int AS n FROM release_pick_lists WHERE media_item_id = $1`, [mediaItemId]);
        expect(left.rows[0].n).toBe(0);
      } finally {
        await client.query(`DELETE FROM release_pick_lists WHERE media_item_id = $1`, [mediaItemId]);
        await client.query(`DELETE FROM media_items WHERE id = $1`, [mediaItemId]);
      }
    });
  });

  describe('0101 title_checks + mislabel_block_terms (ADR-110 C-03, C-04 / DESIGN-055 D-05, PLAN-077 P4)', () => {
    it('creates the Title Check census with its CHECKs and one row per file', async () => {
      const insert = (fileId: number, fields: Record<string, unknown> = {}) => {
        const row = { verdict: 'disagrees', origin: 'history', episode_ids: '{118419}', instance: 'sonarr', ...fields };
        return client.query({
          text: `INSERT INTO title_checks (instance, series_id, season_number, episode_id, episode_number, episode_ids,
                   episode_file_id, source_title, verdict, best_episode_id, best_episode_number, score, best_score,
                   evidence_version, origin, imported_at)
                 VALUES ($1, 1061, 1, 118419, 24, $2, $3, 'Regular.Show..The.Lost.Tapes.S01E24.All.You.Can.Fit.1080p', $4,
                   118418, 23, 0, 1, 1, $5, now())`,
          values: [row.instance, row.episode_ids, fileId, row.verdict, row.origin],
        });
      };
      try {
        for (const verdict of TITLE_CHECK_VERDICTS) await insert(9_101_000 + TITLE_CHECK_VERDICTS.indexOf(verdict), { verdict });
        for (const origin of TITLE_CHECK_ORIGINS) await insert(9_101_010 + TITLE_CHECK_ORIGINS.indexOf(origin), { origin });
        await expect(insert(9_101_020, { verdict: 'maybe' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_101_021, { origin: 'janitor' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_101_022, { instance: 'radarr' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_101_023, { episode_ids: '{}' })).rejects.toMatchObject({ code: '23514' });
        // One row per (instance, episode file).
        await expect(insert(9_101_000)).rejects.toMatchObject({ code: '23505' });
      } finally {
        await client.query(`DELETE FROM title_checks WHERE episode_file_id BETWEEN 9101000 AND 9101099`);
      }
    });

    it('creates mislabel_block_terms with one live term per (series, group) and widens the run-kind and audit CHECKs', async () => {
      const insert = (series: number, group: string, fields: Record<string, unknown> = {}) => {
        const row = { state: 'active', origin: 'remap', ended_at: null, ...fields };
        return client.query({
          text: `INSERT INTO mislabel_block_terms (series_id, series_title, release_group, term, state, origin, expires_at, ended_at)
                 VALUES ($1, 'Regular Show: The Lost Tapes', $2, '/x/i', $3, $4, now() + interval '365 days', $5)`,
          values: [series, group, row.state, row.origin, row.ended_at],
        });
      };
      try {
        // A group term's origins (0102 adds `staff`, for mislabelled-name terms only).
        for (const [i, origin] of (['remap', 'adoption'] as const).entries()) await insert(9_101_100 + i, 'BiOMA', { origin });
        for (const state of MISLABEL_TERM_STATES.filter((s) => s !== 'active')) {
          await insert(9_101_100, 'BiOMA', { state, ended_at: new Date() });
        }
        // One live term per (series, group), case-insensitive; an ended one does not count.
        await expect(insert(9_101_100, 'bioma')).rejects.toMatchObject({ code: '23505' });
        await insert(9_101_100, 'LAZY');
        await expect(insert(9_101_102, 'X', { state: 'gone' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_101_102, 'X', { origin: 'janitor' })).rejects.toMatchObject({ code: '23514' });
        // ended_at is set exactly when the term is no longer active.
        await expect(insert(9_101_102, 'X', { state: 'expired' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9_101_102, 'X', { ended_at: new Date() })).rejects.toMatchObject({ code: '23514' });
        for (const [name, values] of [
          ['sync_runs_run_kind_enum', SYNC_RUN_KINDS],
          ['permission_audit_action_enum', PERMISSION_AUDIT_ACTIONS],
        ] as const) {
          const def = await client.query({
            text: `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
            values: [name],
          });
          const listed = [...String(def.rows[0].def).matchAll(/'([a-z_-]+)'/g)].map((m) => m[1]);
          expect(listed.sort()).toEqual([...values].sort());
        }
        expect(SYNC_RUN_KINDS).toContain('title-check');
        expect(PERMISSION_AUDIT_ACTIONS).toContain('remove_mislabel_term');
      } finally {
        await client.query(`DELETE FROM mislabel_block_terms WHERE series_id BETWEEN 9101100 AND 9101199`);
      }
    });
  });

  describe('0100 seerr_issues (ADR-111 C-01 / DESIGN-055 D-10, D-12, PLAN-077 P3)', () => {
    it('creates the Seerr Issue mirror with its CHECKs and widens the run-kind and audit-action CHECKs', async () => {
      const insert = (id: number, fields: Record<string, unknown> = {}) => {
        const row = {
          issue_type: 1,
          status: 'open',
          problem_season: 2,
          problem_episode: 6,
          media_type: 'tv',
          staff_handled_at: null,
          staff_note: null,
          ...fields,
        };
        return client.query({
          text: `INSERT INTO seerr_issues (seerr_issue_id, issue_type, status, problem_season, problem_episode, media_type,
                   seerr_created_at, seerr_updated_at, read_at, staff_handled_at, staff_note)
                 VALUES ($1, $2, $3, $4, $5, $6, now(), now(), now(), $7, $8)`,
          values: [id, row.issue_type, row.status, row.problem_season, row.problem_episode, row.media_type, row.staff_handled_at, row.staff_note],
        });
      };
      try {
        for (const type of SEERR_ISSUE_TYPES) await insert(9100 + type, { issue_type: type });
        await insert(9110, { status: 'resolved', media_type: 'movie', problem_season: 0, problem_episode: 0 });
        await insert(9111, { media_type: null });
        await insert(9112, { staff_handled_at: new Date(), staff_note: 'Fixed by hand: the download needed unpacking.' });
        await expect(insert(9120, { issue_type: 5 })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9121, { status: 'pending' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9122, { media_type: 'music' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9123, { problem_episode: -1 })).rejects.toMatchObject({ code: '23514' });
        // "Fixed by hand" always names what was missing.
        await expect(insert(9124, { staff_handled_at: new Date(), staff_note: '  ' })).rejects.toMatchObject({ code: '23514' });
        await expect(insert(9125, { staff_handled_at: new Date() })).rejects.toMatchObject({ code: '23514' });
        // A note alone (not yet marked) is fine.
        await insert(9126, { staff_note: 'Looking into it.' });
        await expect(insert(9101)).rejects.toMatchObject({ code: '23505' });
        for (const [name, values] of [
          ['seerr_issues_status_enum', SEERR_ISSUE_STATUSES],
          ['seerr_issues_media_type_enum', SEERR_ISSUE_MEDIA_TYPES],
        ] as const) {
          const def = await client.query({
            text: `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
            values: [name],
          });
          const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
          expect(listed.sort()).toEqual([...values].sort());
        }
        for (const [name, values] of [
          ['sync_runs_run_kind_enum', SYNC_RUN_KINDS],
          ['permission_audit_action_enum', PERMISSION_AUDIT_ACTIONS],
        ] as const) {
          const def = await client.query({
            text: `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
            values: [name],
          });
          const listed = [...String(def.rows[0].def).matchAll(/'([a-z_-]+)'/g)].map((m) => m[1]);
          expect(listed.sort()).toEqual([...values].sort());
        }
        expect(SYNC_RUN_KINDS).toContain('seerr-issues');
        expect(PERMISSION_AUDIT_ACTIONS).toContain('update_seerr_issue_note');
      } finally {
        await client.query(`DELETE FROM seerr_issues WHERE seerr_issue_id BETWEEN 9100 AND 9199`);
      }
    });
  });

  describe('0099 repair_requests (ADR-109 C-04 / DESIGN-055 D-02, PLAN-077 P2)', () => {
    it('creates repair_requests with CHECKs matching enums.ts and widens the ledger and janitor CHECKs', async () => {
      const users = await client.query(`SELECT id FROM users LIMIT 1`);
      const item = await client.query(
        `INSERT INTO media_items (arr_kind, arr_item_id, title, sort_title, monitored, quality_profile_id, quality_profile_name, root_folder, tvdb_id)
         VALUES ('sonarr', 990099, 'Repair 0099', 'repair 0099', true, 1, 'HD', '/tv', 990099) RETURNING id`,
      );
      const mediaItemId = item.rows[0].id as string;
      const insert = (kind: string, scope: string, season: number | null, status = 'pending') =>
        client.query({
          text: `INSERT INTO repair_requests (requester_id, media_item_id, kind, scope, season_number, target_child_ids, status)
                 VALUES ($1, $2, $3, $4, $5, '{85215}', $6)`,
          values: [users.rows[0]?.id ?? null, mediaItemId, kind, scope, season, status],
        });
      try {
        for (const kind of REPAIR_REQUEST_KINDS) await insert(kind, 'episode', 2);
        for (const status of REPAIR_REQUEST_STATUSES) await insert('import_download', 'season', 2, status);
        await insert('import_download', 'item', null);
        await expect(insert('reboot', 'episode', 2)).rejects.toMatchObject({ code: '23514' });
        await expect(insert('import_download', 'show', 2)).rejects.toMatchObject({ code: '23514' });
        await expect(insert('import_download', 'episode', 2, 'open')).rejects.toMatchObject({ code: '23514' });
        // A season or an episode names its season; a movie names none.
        await expect(insert('import_download', 'episode', null)).rejects.toMatchObject({ code: '23514' });
        await expect(insert('import_download', 'item', 1)).rejects.toMatchObject({ code: '23514' });
        for (const [name, values] of [
          ['repair_requests_kind_enum', REPAIR_REQUEST_KINDS],
          ['repair_requests_scope_enum', REPAIR_REQUEST_SCOPES],
          ['repair_requests_status_enum', REPAIR_REQUEST_STATUSES],
          ['ledger_events_event_type_enum', LEDGER_EVENT_TYPES],
          ['arr_queue_cleanup_actions_class_enum', QUEUE_CLEANUP_ACTION_CLASSES],
          ['arr_queue_cleanup_actions_action_enum', QUEUE_CLEANUP_ACTIONS],
        ] as const) {
          const def = await client.query({
            text: `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
            values: [name],
          });
          const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
          expect(listed.sort()).toEqual([...values].sort());
        }
        expect(LEDGER_EVENT_TYPES).toEqual(expect.arrayContaining(['repair_requested', 'repair_completed', 'repair_failed']));
        expect(QUEUE_CLEANUP_ACTION_CLASSES).toEqual(expect.arrayContaining(['importable', 'title_mismatch']));
        expect(QUEUE_CLEANUP_ACTIONS).toContain('imported');
      } finally {
        await client.query(`DELETE FROM repair_requests WHERE media_item_id = $1`, [mediaItemId]);
        await client.query(`DELETE FROM media_items WHERE id = $1`, [mediaItemId]);
      }
    });
  });

  describe('0096 book_request_events (issue #741 / ADR-101 — the Request Event)', () => {
    it('creates the append-only history: no FK on request_id, kind and actor CHECKs matching their arrays, reason free', async () => {
      const insert = (kind: string, actor: string, reason = 'parked') =>
        client.query({
          text: `INSERT INTO book_request_events (request_id, kind, reason, writer, actor, before, after)
                 VALUES ('00000000-0000-4000-8000-000000000096', $1, $3, 'test', $2, '{}', '{"ll_book_id":"x"}')`,
          values: [kind, actor, reason],
        });
      try {
        // A request id that names no book_requests row is accepted (a dropped want keeps its history).
        for (const kind of BOOK_REQUEST_EVENT_KINDS) await insert(kind, 'sync');
        for (const actor of BOOK_REQUEST_EVENT_ACTORS) await insert('update', actor);
        await insert('update', 'sync', 'a_reason_added_later_in_code');
        await expect(insert('upsert', 'sync')).rejects.toMatchObject({ code: '23514' });
        await expect(insert('update', 'cron')).rejects.toMatchObject({ code: '23514' });
        for (const [name, values] of [
          ['book_request_events_kind_enum', BOOK_REQUEST_EVENT_KINDS],
          ['book_request_events_actor_enum', BOOK_REQUEST_EVENT_ACTORS],
        ] as const) {
          const def = await client.query({
            text: `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1`,
            values: [name],
          });
          const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
          expect(listed.sort()).toEqual([...values].sort());
        }
        const idx = await client.query(
          `SELECT indexname FROM pg_indexes WHERE tablename = 'book_request_events' ORDER BY indexname`,
        );
        expect(idx.rows.map((r) => r.indexname)).toEqual([
          'book_request_events_pkey',
          'book_request_events_reason_created_idx',
          'book_request_events_request_created_idx',
        ]);
      } finally {
        await client.query(
          `DELETE FROM book_request_events WHERE request_id = '00000000-0000-4000-8000-000000000096'`,
        );
      }
    });
  });

  describe('0095 book_requests wrong_author_ll_book_id (issue #771 — the Author Check)', () => {
    it('adds one nullable text column', async () => {
      const cols = await client.query(
        `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_name = 'book_requests' AND column_name = 'wrong_author_ll_book_id'`,
      );
      expect(cols.rows).toEqual([
        { column_name: 'wrong_author_ll_book_id', data_type: 'text', is_nullable: 'YES', column_default: null },
      ]);
    });
  });

  describe('0123 book_requests list_add_failures (OP1648, DESIGN-056 D-11)', () => {
    it('adds the count, not null, defaulting to 0', async () => {
      const cols = await client.query(
        `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_name = 'book_requests' AND column_name = 'list_add_failures'`,
      );
      expect(cols.rows).toEqual([
        { column_name: 'list_add_failures', data_type: 'integer', is_nullable: 'NO', column_default: '0' },
      ]);
    });
  });

  describe('0094 book_requests Mint Backoff (issue #740)', () => {
    it('adds the three columns: the count defaults to 0, the time and key are nullable', async () => {
      const cols = await client.query(
        `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_name = 'book_requests' AND column_name LIKE 'mint_backoff_%' ORDER BY column_name`,
      );
      expect(cols.rows).toEqual([
        { column_name: 'mint_backoff_count', data_type: 'integer', is_nullable: 'NO', column_default: '0' },
        { column_name: 'mint_backoff_key', data_type: 'text', is_nullable: 'YES', column_default: null },
        { column_name: 'mint_backoff_until', data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null },
      ]);
    });
  });

  describe('0093 ll_format_releases (issue #735 — the LazyLibrarian Release)', () => {
    it('creates ll_format_releases: one row per (book, format), the format CHECK matching LL_RELEASE_FORMATS', async () => {
      const insert = (format: string) =>
        client.query({
          text: `INSERT INTO ll_format_releases (ll_book_id, format, reason) VALUES ('T-0093', $1, 'reidentified')`,
          values: [format],
        });
      try {
        for (const format of LL_RELEASE_FORMATS) await insert(format);
        // One pending release per book and format.
        await expect(insert('ebook')).rejects.toMatchObject({ code: '23505' });
        await expect(insert('comic')).rejects.toMatchObject({ code: '23514' });
        const def = await client.query(
          `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'll_format_releases_format_enum'`,
        );
        const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
        expect(listed.sort()).toEqual([...LL_RELEASE_FORMATS].sort());
      } finally {
        await client.query(`DELETE FROM ll_format_releases WHERE ll_book_id = 'T-0093'`);
      }
    });
  });

  // ADR-099 (migration 0088, journal idx 87): a Save is recorded first; its intent carries the enforcement state.
  describe('0088 trash save record-first (ADR-099 — the exclusion follows the recorded Save)', () => {
    it('adds the enforcement columns to trash_save_intents: nullable confirmation, counted attempts', async () => {
      const cols = await client.query(
        `SELECT column_name, is_nullable, column_default, data_type FROM information_schema.columns
          WHERE table_name = 'trash_save_intents'
            AND column_name IN ('exclusion_confirmed_at','apply_attempts','last_apply_attempt_at','last_apply_error')
          ORDER BY column_name`,
      );
      expect(cols.rows).toEqual([
        { column_name: 'apply_attempts', is_nullable: 'NO', column_default: '0', data_type: 'integer' },
        { column_name: 'exclusion_confirmed_at', is_nullable: 'YES', column_default: null, data_type: 'timestamp with time zone' },
        { column_name: 'last_apply_attempt_at', is_nullable: 'YES', column_default: null, data_type: 'timestamp with time zone' },
        { column_name: 'last_apply_error', is_nullable: 'YES', column_default: null, data_type: 'text' },
      ]);
    });

    it('admits keep_reason `saved` on trash_batch_items and still rejects an unknown reason', async () => {
      const def = await client.query(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'trash_batch_items_keep_reason_enum'`,
      );
      const listed = [...String(def.rows[0].def).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
      expect(listed).toContain('saved');
      expect(listed.sort()).toEqual([...TRASH_KEEP_REASONS].sort());
    });
  });

  // Issue #668 (migration 0089, journal idx 88): a want lost by LazyLibrarian is re-requested once.
  describe('0089 book_requests ll_rerequested_at (issue #668 — one re-request per lost want)', () => {
    it('adds the re-request columns to book_requests: the end stamp, the refusal count and the last refusal', async () => {
      const cols = await client.query(
        `SELECT column_name, is_nullable, column_default, data_type FROM information_schema.columns
          WHERE table_name = 'book_requests' AND column_name LIKE 'll_rerequest%'
          ORDER BY column_name`,
      );
      expect(cols.rows).toEqual([
        { column_name: 'll_rerequest_added_at', is_nullable: 'YES', column_default: null, data_type: 'timestamp with time zone' },
        { column_name: 'll_rerequest_failed_at', is_nullable: 'YES', column_default: null, data_type: 'timestamp with time zone' },
        { column_name: 'll_rerequest_failures', is_nullable: 'NO', column_default: '0', data_type: 'integer' },
        { column_name: 'll_rerequested_at', is_nullable: 'YES', column_default: null, data_type: 'timestamp with time zone' },
      ]);
    });
  });
});

// REGRESSION GUARD (2026-07-18) — the drizzle node-postgres migrator applies a journaled migration
// ONLY when its `when` (folderMillis) is STRICTLY GREATER than the created_at of the last row in
// drizzle.__drizzle_migrations (pg-core dialect.js: `Number(lastDbMigration.created_at) < migration.folderMillis`).
// So a migration whose `_journal.json` `when` is <= its predecessor's is SILENTLY SKIPPED on any
// incremental (already-migrated) database — even though a fresh DB applies every journaled entry in
// order and looks fine. That trap shipped once (0067_collection_size_cap reused 0066's timestamp, so
// prod stayed at 0066 while every test on a fresh DB passed). These pure checks would have caught it.
describe('migration journal integrity (_journal.json — the incremental-apply invariant)', () => {
  interface JournalEntry { idx: number; when: number; tag: string }
  const journal = JSON.parse(
    readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] };

  // One historical collision predates this guard and is BENIGN: 0056 + 0057 shipped in the SAME
  // release, so the migrator (which compares every migration in a run against the single pre-loop
  // lastDbMigration, not updated per-iteration) applied both. It is already applied on every DB and
  // shipped migrations are immutable (CLAUDE.md), so it is grandfathered — NOT a licence for new ones.
  const GRANDFATHERED_EQUAL = new Set(['0057_gb_quota_state']);

  it('every entry `when` is STRICTLY greater than the previous (else the migrator skips it incrementally)', () => {
    const byIdx = [...journal.entries].sort((a, b) => a.idx - b.idx);
    const offenders: string[] = [];
    for (let i = 1; i < byIdx.length; i++) {
      const prev = byIdx[i - 1]!;
      const cur = byIdx[i]!;
      if (cur.when <= prev.when && !GRANDFATHERED_EQUAL.has(cur.tag)) {
        offenders.push(`${cur.tag} (when=${cur.when}) must be > ${prev.tag} (when=${prev.when})`);
      }
    }
    expect(offenders, offenders.join('; ')).toEqual([]);
  });

  it('idx values are contiguous from 0 (no gap/duplicate that would desync journal order)', () => {
    const idxs = journal.entries.map((e) => e.idx).sort((a, b) => a - b);
    expect(idxs).toEqual(idxs.map((_, i) => i));
  });

  // PLAN-068 S2 gate — the Watch Companion migration is journaled (idx 76), after 0076, and its SQL exists.
  it('lists 0077_watch_companion at idx 76, strictly after 0076_trash_save_intents', () => {
    const entry = journal.entries.find((e) => e.tag === '0077_watch_companion');
    const prev = journal.entries.find((e) => e.tag === '0076_trash_save_intents');
    expect(entry?.idx).toBe(76);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0077_watch_companion.sql'), 'utf8')).toContain(
      'CREATE TABLE "watch_events"',
    );
  });

  // PLAN-069 S2 gate — the OAuth connector migration is journaled (idx 77), strictly after 0077, and its SQL exists.
  it('lists 0078_oauth_connectors at idx 77, strictly after 0077_watch_companion', () => {
    const entry = journal.entries.find((e) => e.tag === '0078_oauth_connectors');
    const prev = journal.entries.find((e) => e.tag === '0077_watch_companion');
    expect(entry?.idx).toBe(77);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0078_oauth_connectors.sql'), 'utf8')).toContain(
      'CREATE TABLE "oauth_access_tokens"',
    );
  });

  // PRD R-254 gate — the Haynes Quest card seed is journaled (idx 78), strictly after 0078, and its SQL exists.
  it('lists 0079_haynes_quest_catalog_card at idx 78, strictly after 0078_oauth_connectors', () => {
    const entry = journal.entries.find((e) => e.tag === '0079_haynes_quest_catalog_card');
    const prev = journal.entries.find((e) => e.tag === '0078_oauth_connectors');
    expect(entry?.idx).toBe(78);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(
      readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0079_haynes_quest_catalog_card.sql'), 'utf8'),
    ).toContain('INSERT INTO role_app_grants');
  });

  // PLAN-071 S2 gate — the watchlist-marks migration is journaled (idx 79), strictly after 0079, and its SQL exists.
  it('lists 0080_watchlist_marks at idx 79, strictly after 0079_haynes_quest_catalog_card', () => {
    const entry = journal.entries.find((e) => e.tag === '0080_watchlist_marks');
    const prev = journal.entries.find((e) => e.tag === '0079_haynes_quest_catalog_card');
    expect(entry?.idx).toBe(79);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0080_watchlist_marks.sql'), 'utf8')).toContain(
      "'watchlist_add','watchlist_remove'",
    );
  });

  // PLAN-072 S2 gate — the watchlist-protection migration is journaled (idx 80), strictly after 0080, and its SQL exists.
  it('lists 0081_watchlist_protection at idx 80, strictly after 0080_watchlist_marks', () => {
    const entry = journal.entries.find((e) => e.tag === '0081_watchlist_protection');
    const prev = journal.entries.find((e) => e.tag === '0080_watchlist_marks');
    expect(entry?.idx).toBe(80);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0081_watchlist_protection.sql'), 'utf8')).toContain(
      'CREATE TABLE "watchlist_registry_items"',
    );
  });

  // PLAN-065 / DESIGN-046 D-11 gate — the janitor download-actions migration is journaled (idx 81), strictly after 0081.
  it('lists 0082_janitor_download_actions at idx 81, strictly after 0081_watchlist_protection', () => {
    const entry = journal.entries.find((e) => e.tag === '0082_janitor_download_actions');
    const prev = journal.entries.find((e) => e.tag === '0081_watchlist_protection');
    expect(entry?.idx).toBe(81);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(
      readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0082_janitor_download_actions.sql'), 'utf8'),
    ).toContain("'skipped_mixed','skipped_gone'");
  });

  // PLAN-065 / DESIGN-046 D-12 gate — the janitor manual-match migration is journaled (idx 82), strictly after 0082.
  it('lists 0083_janitor_manual_match at idx 82, strictly after 0082_janitor_download_actions', () => {
    const entry = journal.entries.find((e) => e.tag === '0083_janitor_manual_match');
    const prev = journal.entries.find((e) => e.tag === '0082_janitor_download_actions');
    expect(entry?.idx).toBe(82);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0083_janitor_manual_match.sql'), 'utf8')).toContain(
      "'bad_release','manual_match','unknown'",
    );
  });

  // PLAN-065 / DESIGN-046 D-13 + D-14 gate — the janitor manual_match enforce migration is journaled (idx 83), after 0083.
  it('lists 0084_janitor_manual_match_enforce at idx 83, strictly after 0083_janitor_manual_match', () => {
    const entry = journal.entries.find((e) => e.tag === '0084_janitor_manual_match_enforce');
    const prev = journal.entries.find((e) => e.tag === '0083_janitor_manual_match');
    expect(entry?.idx).toBe(83);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0084_janitor_manual_match_enforce.sql'), 'utf8');
    expect(sqlText).toContain("'skipped_gone','skipped_loop','skipped_unblockable'");
    expect(sqlText).toContain('CREATE TABLE "arr_queue_cleanup_block_terms"');
  });

  // PLAN-065 / DESIGN-046 D-15..D-20 gate — the janitor suite-sources migration is journaled (idx 84), after 0084.
  it('lists 0085_janitor_suite_sources at idx 84, strictly after 0084_janitor_manual_match_enforce', () => {
    const entry = journal.entries.find((e) => e.tag === '0085_janitor_suite_sources');
    const prev = journal.entries.find((e) => e.tag === '0084_janitor_manual_match_enforce');
    expect(entry?.idx).toBe(84);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0085_janitor_suite_sources.sql'), 'utf8');
    expect(sqlText).toContain("'sonarr','radarr','lidarr','lazylibrarian','kapowarr'");
    expect(sqlText).toContain('ALTER COLUMN "queue_item_id" DROP NOT NULL');
  });

  // DESIGN-052 D-26 gate — the Trash Age Guard migration is journaled (idx 85), after 0085.
  it('lists 0086_trash_age_guard at idx 85, strictly after 0085_janitor_suite_sources', () => {
    const entry = journal.entries.find((e) => e.tag === '0086_trash_age_guard');
    const prev = journal.entries.find((e) => e.tag === '0085_janitor_suite_sources');
    expect(entry?.idx).toBe(85);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0086_trash_age_guard.sql'), 'utf8');
    expect(sqlText).toContain('ADD COLUMN "plex_added_at" timestamp with time zone');
    expect(sqlText).toContain("'release_unrecorded','recently_added'");
  });

  // ADR-097 / DESIGN-052 D-27 gate — the title-exclusion migration is journaled (idx 86), after 0086.
  it('lists 0087_trash_title_exclusions at idx 86, strictly after 0086_trash_age_guard', () => {
    const entry = journal.entries.find((e) => e.tag === '0087_trash_title_exclusions');
    const prev = journal.entries.find((e) => e.tag === '0086_trash_age_guard');
    expect(entry?.idx).toBe(86);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0087_trash_title_exclusions.sql'), 'utf8');
    expect(sqlText).toContain('CREATE TABLE "trash_title_exclusions"');
  });

  // Issue #771 gate — the Author Check column is journaled (idx 94), after 0094; additive.
  it('lists 0095_book_requests_wrong_author at idx 94, strictly after 0094_book_requests_mint_backoff', () => {
    const entry = journal.entries.find((e) => e.tag === '0095_book_requests_wrong_author');
    const prev = journal.entries.find((e) => e.tag === '0094_book_requests_mint_backoff');
    expect(entry?.idx).toBe(94);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0095_book_requests_wrong_author.sql'), 'utf8');
    expect(sqlText).toContain('ADD COLUMN "wrong_author_ll_book_id" text');
    expect(sqlText).not.toMatch(/DROP |UPDATE /);
  });

  // Issue #740 gate — the Mint Backoff columns are journaled (idx 93), after 0093; additive.
  it('lists 0094_book_requests_mint_backoff at idx 93, strictly after 0093_ll_format_releases', () => {
    const entry = journal.entries.find((e) => e.tag === '0094_book_requests_mint_backoff');
    const prev = journal.entries.find((e) => e.tag === '0093_ll_format_releases');
    expect(entry?.idx).toBe(93);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0094_book_requests_mint_backoff.sql'), 'utf8');
    expect(sqlText).toContain('ADD COLUMN "mint_backoff_count" integer DEFAULT 0 NOT NULL');
    expect(sqlText).toContain('ADD COLUMN "mint_backoff_until" timestamp with time zone');
    expect(sqlText).toContain('ADD COLUMN "mint_backoff_key" text');
    expect(sqlText).not.toMatch(/DROP |UPDATE /);
  });

  // ADR-099 gate — the record-first Save migration is journaled (idx 87), after 0087.
  // Issue #735 gate — the LazyLibrarian Release table is journaled (idx 92), after 0092; additive.
  it('lists 0093_ll_format_releases at idx 92, strictly after 0092_book_requests_english_edition_retry', () => {
    const entry = journal.entries.find((e) => e.tag === '0093_ll_format_releases');
    const prev = journal.entries.find((e) => e.tag === '0092_book_requests_english_edition_retry');
    expect(entry?.idx).toBe(92);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0093_ll_format_releases.sql'), 'utf8');
    expect(sqlText).toContain('CREATE TABLE "ll_format_releases"');
    expect(sqlText).not.toMatch(/ALTER TABLE|DROP /);
  });

  // Issue #719 follow-up gate — the retry of the first run's parks is journaled (idx 91), after 0091; data only.
  it('lists 0092_book_requests_english_edition_retry at idx 91, strictly after 0091, and clears only the non-pairing no_english_edition stamps', () => {
    const entry = journal.entries.find((e) => e.tag === '0092_book_requests_english_edition_retry');
    const prev = journal.entries.find((e) => e.tag === '0091_book_requests_english_edition');
    expect(entry?.idx).toBe(91);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0092_book_requests_english_edition_retry.sql'), 'utf8');
    expect(sqlText).toContain(`SET "english_edition_tried_at" = NULL WHERE "unroutable_reason" = 'no_english_edition' AND "origin" <> 'pairing'`);
    expect(sqlText).not.toMatch(/ALTER TABLE|DROP /);
  });

  // Issue #719 gate — the English-edition attempt stamp is journaled (idx 90), after 0090.
  it('lists 0091_book_requests_english_edition at idx 90, strictly after 0090_book_requests_ll_rerequest_added', () => {
    const entry = journal.entries.find((e) => e.tag === '0091_book_requests_english_edition');
    const prev = journal.entries.find((e) => e.tag === '0090_book_requests_ll_rerequest_added');
    expect(entry?.idx).toBe(90);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0091_book_requests_english_edition.sql'), 'utf8');
    expect(sqlText).toContain('ADD COLUMN "english_edition_tried_at" timestamp with time zone');
  });

  // Issue #668 follow-up gate — the add-evidence column is journaled (idx 89), after 0089.
  it('lists 0090_book_requests_ll_rerequest_added at idx 89, strictly after 0089_book_requests_ll_rerequest', () => {
    const entry = journal.entries.find((e) => e.tag === '0090_book_requests_ll_rerequest_added');
    const prev = journal.entries.find((e) => e.tag === '0089_book_requests_ll_rerequest');
    expect(entry?.idx).toBe(89);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0090_book_requests_ll_rerequest_added.sql'), 'utf8');
    expect(sqlText).toContain('ADD COLUMN "ll_rerequest_added_at" timestamp with time zone');
  });

  // PLAN-077 P7 gate — the Seerr Issue bridge's writes are journaled (idx 104), after 0104.
  it('lists 0105_seerr_issue_writes at idx 104, strictly after 0104_watch_carries', () => {
    const entry = journal.entries.find((e) => e.tag === '0105_seerr_issue_writes');
    const prev = journal.entries.find((e) => e.tag === '0104_watch_carries');
    expect(entry?.idx).toBe(104);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0105_seerr_issue_writes.sql'), 'utf8');
    expect(sqlText).toContain('CREATE TABLE "seerr_issue_writes"');
    expect(sqlText).toContain("'seerr_issue_bridge'");
  });

  // ADR-117 / DESIGN-052 D-29 gate — 0110 follows 0109 (idx 107, when 1791460000000 on main).
  it('lists 0110_legacy_release_names at idx 108, strictly after 0109_age_guard_library_fill', () => {
    const entry = journal.entries.find((e) => e.tag === '0110_legacy_release_names');
    const prev = journal.entries.find((e) => e.tag === '0109_age_guard_library_fill');
    expect(prev?.idx).toBe(107);
    expect(prev?.when).toBe(1791460000000);
    expect(entry?.idx).toBe(108);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(entry!.when).toBe(1791470000000);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0110_legacy_release_names.sql'), 'utf8');
    expect(sqlText).toContain('CREATE TABLE "legacy_release_names"');
    expect(sqlText).toContain('CREATE TABLE "legacy_download_jobs"');
    expect(sqlText).toContain("'release_unverified','release_block_full'");
    // Every keep reason on main, plus the two this migration adds. media_request is not on main.
    for (const reason of [
      'tag',
      'recently_watched',
      'watchlisted',
      'unevaluable',
      'not_in_pool',
      'live_excluded',
      'release_unrecorded',
      'recently_added',
      'saved',
    ]) {
      expect(sqlText).toContain(`'${reason}'`);
    }
    expect(sqlText).not.toContain('media_request');
    for (const source of ['arr_grab_history', 'arr_file', 'ledger_grab', 'legacy_sab', 'none', 'legacy_arr']) {
      expect(sqlText).toContain(`'${source}'`);
    }
  });

  // ADR-118 / DESIGN-052 D-30 — 0111 follows 0110 and adds media_request to every value 0110 allows.
  it('lists 0111_trash_request_keep at idx 109, strictly after 0110_legacy_release_names', () => {
    const entry = journal.entries.find((e) => e.tag === '0111_trash_request_keep');
    const prev = journal.entries.find((e) => e.tag === '0110_legacy_release_names');
    expect(prev?.idx).toBe(108);
    expect(prev?.when).toBe(1791470000000);
    expect(entry?.idx).toBe(109);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    expect(entry!.when).toBe(1791480000000);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0111_trash_request_keep.sql'), 'utf8');
    const prevSql = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0110_legacy_release_names.sql'), 'utf8');
    const prevList = prevSql.match(
      /trash_batch_items_keep_reason_enum" CHECK \("trash_batch_items"\."keep_reason" IS NULL OR "trash_batch_items"\."keep_reason" = ANY \(ARRAY\[([^\]]+)\]\)/,
    );
    const listed = prevList?.[1];
    expect(listed).toEqual(expect.stringContaining("'release_unverified'"));
    for (const reason of listed!.split(',')) {
      expect(sqlText).toContain(reason);
    }
    expect(sqlText).toContain("'media_request'");
  });

  // PLAN-077 P5 gate — the Release Pick's lists are journaled (idx 102), after 0102.
  it('lists 0103_release_pick_lists at idx 102, strictly after 0102_mislabel_name_terms', () => {
    const entry = journal.entries.find((e) => e.tag === '0103_release_pick_lists');
    const prev = journal.entries.find((e) => e.tag === '0102_mislabel_name_terms');
    expect(entry?.idx).toBe(102);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0103_release_pick_lists.sql'), 'utf8');
    expect(sqlText).toContain('CREATE TABLE "release_pick_lists"');
    expect(sqlText).toContain("'release_list_requested'");
  });

  // PLAN-077 P4 gate — the Title Check and Mislabel Block migration is journaled (idx 100), after 0100.
  it('lists 0101_title_check_mislabel_block at idx 100, strictly after 0100_seerr_issues', () => {
    const entry = journal.entries.find((e) => e.tag === '0101_title_check_mislabel_block');
    const prev = journal.entries.find((e) => e.tag === '0100_seerr_issues');
    expect(entry?.idx).toBe(100);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0101_title_check_mislabel_block.sql'), 'utf8');
    expect(sqlText).toContain('CREATE TABLE "title_checks"');
    expect(sqlText).toContain('CREATE TABLE "mislabel_block_terms"');
  });

  // PLAN-077 P3 gate — the Seerr Issue mirror migration is journaled (idx 99), after 0099.
  it('lists 0100_seerr_issues at idx 99, strictly after 0099_repair_requests', () => {
    const entry = journal.entries.find((e) => e.tag === '0100_seerr_issues');
    const prev = journal.entries.find((e) => e.tag === '0099_repair_requests');
    expect(entry?.idx).toBe(99);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0100_seerr_issues.sql'), 'utf8');
    expect(sqlText).toContain('CREATE TABLE "seerr_issues"');
  });

  // PLAN-077 P2 gate — the Repair Request migration is journaled (idx 98), after 0098.
  it('lists 0099_repair_requests at idx 98, strictly after 0098_repair_guide_settings', () => {
    const entry = journal.entries.find((e) => e.tag === '0099_repair_requests');
    const prev = journal.entries.find((e) => e.tag === '0098_repair_guide_settings');
    expect(entry?.idx).toBe(98);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0099_repair_requests.sql'), 'utf8');
    expect(sqlText).toContain('CREATE TABLE "repair_requests"');
  });

  // Issue #668 gate — the one-re-request column is journaled (idx 88), after 0088.
  it('lists 0089_book_requests_ll_rerequest at idx 88, strictly after 0088_trash_save_record_first', () => {
    const entry = journal.entries.find((e) => e.tag === '0089_book_requests_ll_rerequest');
    const prev = journal.entries.find((e) => e.tag === '0088_trash_save_record_first');
    expect(entry?.idx).toBe(88);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0089_book_requests_ll_rerequest.sql'), 'utf8');
    expect(sqlText).toContain('ADD COLUMN "ll_rerequested_at" timestamp with time zone');
    expect(sqlText).toContain('ADD COLUMN "ll_rerequest_failures" integer DEFAULT 0 NOT NULL');
  });

  it('lists 0088_trash_save_record_first at idx 87, strictly after 0087_trash_title_exclusions', () => {
    const entry = journal.entries.find((e) => e.tag === '0088_trash_save_record_first');
    const prev = journal.entries.find((e) => e.tag === '0087_trash_title_exclusions');
    expect(entry?.idx).toBe(87);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0088_trash_save_record_first.sql'), 'utf8');
    expect(sqlText).toContain('ADD COLUMN "exclusion_confirmed_at" timestamp with time zone');
    expect(sqlText).toContain("'recently_added','saved'");
    expect(sqlText).toContain('SET "exclusion_confirmed_at" = COALESCE("last_relinked_at", "saved_at")');
  });

  it('lists 0119_episode_fix_runs at idx 112, strictly after 0117_native_book_lists', () => {
    const entry = journal.entries.find((e) => e.tag === '0119_episode_fix_runs');
    const prev = journal.entries.find((e) => e.tag === '0117_native_book_lists');
    expect(entry?.idx).toBe(112);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const sqlText = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0119_episode_fix_runs.sql'), 'utf8');
    expect(sqlText).toContain('CREATE UNIQUE INDEX "episode_fix_runs_open_uq"');
    // Additive: the only things dropped are the four CHECKs it widens.
    expect(sqlText.match(/\bDROP\b[^;]*/g)).toEqual([
      'DROP CONSTRAINT "fix_requests_reason_enum"',
      'DROP CONSTRAINT "fix_requests_path_enum"',
      'DROP CONSTRAINT "app_settings_key_enum"',
      'DROP CONSTRAINT "sync_runs_run_kind_enum"',
    ]);
  });

  it('lists 0120_episode_fix_keep_mark at idx 113, strictly after 0119_episode_fix_runs, and only adds a column that may be empty', () => {
    const entry = journal.entries.find((e) => e.tag === '0120_episode_fix_keep_mark');
    const prev = journal.entries.find((e) => e.tag === '0119_episode_fix_runs');
    expect(entry?.idx).toBe(113);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const statements = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0120_episode_fix_keep_mark.sql'), 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('--'));
    expect(statements).toEqual(['ALTER TABLE "episode_fix_runs" ADD COLUMN "keep_mark" jsonb;']);
  });

  it('lists 0121_one_press_fix at idx 114, strictly after 0120_episode_fix_keep_mark, and only adds the switch and a column that may be empty', () => {
    const entry = journal.entries.find((e) => e.tag === '0121_one_press_fix');
    const prev = journal.entries.find((e) => e.tag === '0120_episode_fix_keep_mark');
    expect(entry?.idx).toBe(114);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const keys = (file: string) => readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, file), 'utf8').match(/"app_settings_key_enum" CHECK[^;]*ARRAY\[([^\]]*)\]/)![1]!.split(',');
    expect(keys('0121_one_press_fix.sql')).toEqual([...keys('0119_episode_fix_runs.sql'), "'one_press_fix'"]);
    const rest = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0121_one_press_fix.sql'), 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('--') && !l.includes('app_settings_key_enum'));
    expect(rest).toEqual(['ALTER TABLE "episode_fix_runs" ADD COLUMN "seen_at" timestamp with time zone;']);
  });

  it('lists 0122_one_press_fix_obstacles at idx 115, strictly after 0121_one_press_fix, and only adds one audit action and its index', () => {
    const entry = journal.entries.find((e) => e.tag === '0122_one_press_fix_obstacles');
    const prev = journal.entries.find((e) => e.tag === '0121_one_press_fix');
    expect(entry?.idx).toBe(115);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const actions = (file: string) => readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, file), 'utf8').match(/"permission_audit_action_enum" CHECK[^;]*ARRAY\[([^\]]*)\]/)![1]!.split(',').map((a) => a.trim());
    const before = readdirSync(DEFAULT_MIGRATIONS_FOLDER).filter((f) => f < '0122' && f.endsWith('.sql') && readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, f), 'utf8').includes('"permission_audit_action_enum" CHECK')).sort().at(-1)!;
    expect(actions('0122_one_press_fix_obstacles.sql')).toEqual([...actions(before), "'one_press_fix_obstacle'"]);
    const rest = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0122_one_press_fix_obstacles.sql'), 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('--') && !l.includes('permission_audit_action_enum'));
    expect(rest).toEqual([expect.stringMatching(/^CREATE INDEX "permission_audit_one_press_idx" /)]);
  });

  it('lists 0123_list_add_failures at idx 116, strictly after 0122_one_press_fix_obstacles, and only adds a column that defaults to 0', () => {
    const entry = journal.entries.find((e) => e.tag === '0123_list_add_failures');
    const prev = journal.entries.find((e) => e.tag === '0122_one_press_fix_obstacles');
    expect(entry?.idx).toBe(116);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const statements = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0123_list_add_failures.sql'), 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('--'));
    expect(statements).toEqual(['ALTER TABLE "book_requests" ADD COLUMN "list_add_failures" integer DEFAULT 0 NOT NULL;']);
  });

  it('lists 0124_fix_staging_show at idx 117, strictly after 0123_list_add_failures, and adds the setting and what a run keeps about the staging show', () => {
    const entry = journal.entries.find((e) => e.tag === '0124_fix_staging_show');
    const prev = journal.entries.find((e) => e.tag === '0123_list_add_failures');
    expect(entry?.idx).toBe(117);
    expect(entry!.when).toBeGreaterThan(prev!.when);
    const keys = (file: string) => readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, file), 'utf8').match(/"app_settings_key_enum" CHECK[^;]*ARRAY\[([^\]]*)\]/)![1]!.split(',');
    expect(keys('0124_fix_staging_show.sql')).toEqual([...keys('0121_one_press_fix.sql'), "'fix_staging_show'"]);
    const rest = readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, '0124_fix_staging_show.sql'), 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('--') && !l.includes('app_settings_key_enum'));
    expect(rest.map((l) => l.replace(/^(ALTER TABLE "episode_fix_runs" ADD (?:COLUMN|CONSTRAINT)|CREATE UNIQUE INDEX) "(\w+)".*$/, '$2'))).toEqual(['staging_series_id', 'staging_folder', 'safe_episode_ids', 'safe_copy', 'staging_cleared_at', 'lease_knows', 'episode_fix_runs_lease_knows', 'episode_fix_runs_staging_show_uq']);
  });
});
