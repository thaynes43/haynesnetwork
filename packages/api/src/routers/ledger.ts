// DESIGN-005 D-17 — the ledger router (R-42/R-43: browse/search is a Member feature).
// Reads project media_items/ledger_events/wanted_items directly (reads are unguarded);
// `children` is the D-06 LIVE proxy through the @hnet/domain arr bundle. Cursor
// pagination throughout (the documented D-17 deviation from DESIGN-003 D-03).
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import {
  ARR_KINDS,
  RESOLUTIONS,
  fixRequests,
  ledgerEvents,
  mediaItems,
  mediaMetadata,
  users,
  wantedItems,
} from '@hnet/db';
import {
  forceSearchArrCollection,
  isMediaItemAccessible,
  listAlbumTracks,
  listMediaChildren,
  onePressFixLabels,
  provenanceDisplayName,
  savedEpisodeFixSearchEnd,
} from '@hnet/domain';
import {
  authedProcedure,
  mapDomainErrors,
  resolveArrBundle,
  resolvePlexBundle,
  router,
} from '../trpc';
// ADR-047 / DESIGN-025 (PLAN-028) — THE INVARIANT: every media_items read here is gated to the caller's
// accessible Plex libraries SERVER-SIDE (never UI filtering). The gate + predicates live in library-access.
import {
  itemAccessById,
  libraryAccessConditionRaw,
  libraryAccessWhere,
  matchLibraryIdsForItem,
  resolveArtMatchForItem,
  resolveLibraryAccessGate,
  resolvePlexPlayTargets,
} from '../library-access';
import { memberEventPayload, memberTags } from '../member-fields';
// ADR-048 / DESIGN-005 D-22 (PLAN-030) — TV season/episode art from the matched Plex title, served via the
// signed, item-scoped transcode proxy (buildPlexArtUrl). THE INVARIANT holds: the thumb is READ only after
// itemAccessById passes, and the minted URL is bound to this accessible item.
import { buildPlexArtUrl } from '../library-plex-art';
import { decodeCursor, encodeCursor } from '../cursor';
import {
  decodeKeysetCursor,
  encodeKeysetCursor,
  keysetAfter,
  keysetOrderBy,
  type KeysetValue,
} from '../keyset';
// ADR-022 / DESIGN-009 D-04 — the shared library query DSL (extracted so ledgerAdmin.browse
// + the Ledger export route reuse the EXACT same WHERE / sort / metadata assembly).
import {
  LIBRARY_FILTER_SHAPE,
  LIBRARY_SORT_FIELDS,
  METADATA_SELECT,
  SORT_SPECS,
  buildLibraryWhere,
  librarySortShape,
  metadataBlock,
  posterUrlFor,
} from '../ledger-query';

const iso = (d: Date) => d.toISOString();
const isoOrNull = (d: Date | null) => (d === null ? null : d.toISOString());

export { LIBRARY_SORT_FIELDS };

// ADR-048 / DESIGN-005 D-22 (PLAN-030) — the TV season-poster + episode-thumb wire shapes. Both are
// SOURCED FROM PLEX via the *arr→Plex match (ADR-047), keyed by season/episode NUMBER so the client merges
// them onto the existing *arr-driven season groups / episode rows. `available:false` = no Plex match (or
// the caller can access none of the item's libraries) ⇒ the client shows no icons (the pre-030 layout).
export interface LedgerPlexSeason {
  /** The Plex season index = the *arr season number (the merge key with groupBySeason). */
  seasonNumber: number;
  /** The signed season-poster proxy URL (`grid` variant), or null when the season has no Plex art. */
  posterUrl: string | null;
}
export interface LedgerPlexSeasonsResult {
  available: boolean;
  seasons: LedgerPlexSeason[];
}
export interface LedgerPlexEpisodeArt {
  /** The Plex episode index = the *arr episode number (the merge key within a season). */
  episodeNumber: number;
  /** The signed episode-still proxy URL (`still` variant), or null when the episode has no Plex art. */
  stillUrl: string | null;
}
export interface LedgerPlexEpisodeArtResult {
  available: boolean;
  episodes: LedgerPlexEpisodeArt[];
}

// ADR-064 / DESIGN-035 D-03 (PLAN-037) — one aggregate card of the Movies/TV Collections group view
// (the BooksGroup wire shape, so GroupCard renders it unchanged). `key` is the collection's Plex
// rating_key (the ?group= drill key); `count` is the ACCESSIBLE ledger-member count (never the raw
// Plex child_count — counts are leak vectors); `coverUrls` is a bounded member-poster sample for the
// cover fan; `imageUrl` stays null (a collection has no portrait source — the fan is the art).
export interface LedgerCollectionGroup {
  key: string;
  label: string;
  /** Accessible member count = held (on-disk) + wanted (monitored, not-on-disk — DESIGN-035 D-16). */
  count: number;
  /** DESIGN-035 D-16 — of `count`, how many are WANTED (the *arr-native monitored-not-on-disk tiles).
   *  0 for held-only walls (TV, books this pass). The wall badges "N wanted" from this. */
  wantedCount: number;
  coverUrls: string[];
  imageUrl: null;
  /** DESIGN-035 D-10'/D-11 — the collection's OPEN, free-form owner category (T-186), or null when
   *  it carries no owner/section label (no chip; shows only under "All"). */
  category: string | null;
  /**
   * PROVENANCE badge (owner directive 2026-07-16) — the display name of the software that created
   * the collection ("Kometa" / "Plex"), or null when unknown (no badge). Resolved server-side from
   * plex_collections.created_by via provenanceDisplayName.
   */
  provenance: string | null;
}

/** D-11' — the chip row's accessible-collection counts, keyed by the DISTINCT categories actually
 *  present (only non-null categories appear; the client orders them hint-list-then-alphabetical). */
export type LedgerCollectionCategoryCounts = Record<string, number>;

/** DESIGN-035 D-03 — the group-card cover-fan sample size. */
const COLLECTION_COVER_SAMPLE = 4;

export const ledgerRouter = router({
  /**
   * R-43 / DESIGN-008 D-09 — search/browse with metadata sort + filters; keyset-paginated by
   * (sortValue, id) with NULLS LAST (the generalized cursor — packages/api/keyset.ts). LEFT
   * JOINs media_metadata so unharvested rows still list (their metadata block is empty and they
   * sort last on any metadata field). THIS INPUT IS THE SHARED CONTRACT PLAN-005/006 reuse.
   */
  search: authedProcedure
    .input(
      z.object({
        ...LIBRARY_FILTER_SHAPE,
        ...librarySortShape,
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      // ADR-047 THE INVARIANT — filter to the caller's accessible Plex libraries SERVER-SIDE (an item in
      // a library the role can't access never enters the payload). Admin ⇒ unrestricted (no predicate).
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      // The shared WHERE assembly (unaccent search + onDisk grains + metadata facets + rating
      // bounds + tombstone gate) — single-sourced in ledger-query.ts (DESIGN-008 D-09). PLAN-029 adds
      // the Release-Date/Year/Decade facets + the per-user watch-state facet — the latter binds to the
      // SESSION user (never the wire), a facet on content the access gate already filtered (ADR-053 C-07).
      const where: SQL[] = buildLibraryWhere({ ...input, viewerUserId: ctx.user.id });
      const access = libraryAccessWhere(gate);
      if (access !== null) where.push(access);

      const spec = SORT_SPECS[input.sort.field];
      const idCol = sql`${mediaItems.id}`;
      if (input.cursor !== undefined) {
        const { sortValue, id } = decodeKeysetCursor(input.cursor);
        where.push(
          keysetAfter({
            expr: spec.col,
            idCol,
            kind: spec.kind,
            dir: input.sort.dir,
            value: sortValue,
            id,
          }),
        );
      }

      const rows = await ctx.db
        .select({
          id: mediaItems.id,
          arrKind: mediaItems.arrKind,
          title: mediaItems.title,
          sortTitle: mediaItems.sortTitle,
          year: mediaItems.year,
          monitored: mediaItems.monitored,
          onDiskFileCount: mediaItems.onDiskFileCount,
          expectedFileCount: mediaItems.expectedFileCount,
          sizeOnDisk: mediaItems.sizeOnDisk,
          qualityProfileName: mediaItems.qualityProfileName,
          deletedFromArrAt: mediaItems.deletedFromArrAt,
          sortValue: spec.col,
          ...METADATA_SELECT,
        })
        .from(mediaItems)
        .leftJoin(mediaMetadata, eq(mediaMetadata.mediaItemId, mediaItems.id))
        .where(and(...where))
        .orderBy(keysetOrderBy(spec.col, input.sort.dir, idCol))
        .limit(input.limit + 1);

      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      const cursorValueOf = (row: (typeof page)[number]): KeysetValue => {
        const raw = row.sortValue as string | number | Date | null;
        if (raw === null) return null;
        if (spec.kind === 'date') return raw instanceof Date ? raw.toISOString() : String(raw);
        if (spec.kind === 'number') return Number(raw);
        return String(raw);
      };
      return {
        items: page.map((row) => ({
          id: row.id,
          arrKind: row.arrKind,
          title: row.title,
          year: row.year,
          monitored: row.monitored,
          onDiskFileCount: row.onDiskFileCount,
          expectedFileCount: row.expectedFileCount,
          sizeOnDisk: row.sizeOnDisk,
          qualityProfileName: row.qualityProfileName,
          tombstoned: row.deletedFromArrAt !== null,
          posterUrl: posterUrlFor(row.id, row.posterSource),
          metadata: metadataBlock(row),
        })),
        nextCursor:
          rows.length > input.limit && last !== undefined
            ? encodeKeysetCursor(cursorValueOf(last), last.id)
            : null,
      };
    }),

  /**
   * DESIGN-008 D-09 — distinct filter-facet values for the chip bar (genres / resolutions /
   * requesters / source collections). Cheap SELECT DISTINCTs over the harvested jsonb; scoped
   * by arrKind so each media tab offers only its own values. Shared with PLAN-005/006.
   */
  filterFacets: authedProcedure
    .input(z.object({ arrKind: z.enum(ARR_KINDS).optional() }).default({}))
    .query(async ({ ctx, input }) => {
      // ADR-047 THE INVARIANT — facet values are scoped to the caller's accessible items too (a genre /
      // requester name from an inaccessible library must not leak via the chip bar). The predicate reads
      // the `mpx` (media_plex_matches) LEFT JOIN; unrestricted (admin) callers skip both.
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      const accessCond = libraryAccessConditionRaw(gate); // EXISTS over media_plex_matches — no join needed
      const conds: SQL[] = [];
      if (input.arrKind) conds.push(sql`mi.arr_kind = ${input.arrKind}`);
      if (accessCond !== null) conds.push(accessCond);
      const whereOf = (extra?: SQL): SQL => {
        const parts = extra ? [...conds, extra] : conds;
        return parts.length === 0 ? sql`` : sql`WHERE ${sql.join(parts, sql` AND `)}`;
      };
      const distinctText = async (col: 'genres' | 'requesters' | 'source_collections') => {
        const rows = await ctx.db.execute<{ value: string }>(
          sql`SELECT DISTINCT jsonb_array_elements_text(mm.${sql.raw(col)}) AS value
                FROM media_metadata mm JOIN media_items mi ON mi.id = mm.media_item_id
                ${whereOf()}
               ORDER BY value ASC`,
        );
        return (rows.rows ?? (rows as unknown as { value: string }[])).map((r) => r.value);
      };
      const resolutionRows = await ctx.db.execute<{ value: string }>(
        sql`SELECT DISTINCT mm.resolution AS value
              FROM media_metadata mm JOIN media_items mi ON mi.id = mm.media_item_id
             ${whereOf(sql`mm.resolution IS NOT NULL`)}
             ORDER BY value ASC`,
      );
      // Return resolutions in RESOLUTIONS enum order (2160p→sd→unknown), not the DISTINCT's
      // alphabetical order, so the client renders them best-first with no re-sort (fix 2026-07-06).
      const harvestedResolutions = new Set(
        (resolutionRows.rows ?? (resolutionRows as unknown as { value: string }[])).map(
          (r) => r.value,
        ),
      );
      const resolutions = RESOLUTIONS.filter((r) => harvestedResolutions.has(r));
      // DESIGN-026 D-08 (PLAN-029 step 6) — the Decade facet values, derived from the already-synced
      // media_items.year ((year/10)*10 — integer division truncates to the decade start). Same access
      // scoping as every other facet; newest decade first (the exploration order).
      const decadeRows = await ctx.db.execute<{ value: number }>(
        sql`SELECT DISTINCT (mi.year / 10) * 10 AS value
              FROM media_items mi
             ${whereOf(sql`mi.year IS NOT NULL`)}
             ORDER BY value DESC`,
      );
      const decades = (decadeRows.rows ?? (decadeRows as unknown as { value: number }[])).map((r) =>
        Number(r.value),
      );
      return {
        genres: await distinctText('genres'),
        requesters: await distinctText('requesters'),
        sourceCollections: await distinctText('source_collections'),
        resolutions,
        decades,
      };
    }),

  /**
   * ADR-064 / DESIGN-035 D-03 (PLAN-037) — the Movies/TV Collections group listing (the books.groups
   * idiom on the ledger engine): one card per mirrored Plex collection that has ≥ 1 ACCESSIBLE
   * ledger-matched member of the wall's kind. Members resolve member-ratingKey →
   * media_plex_matches (within the collection's own library) → media_items, under the ADR-047 gate
   * (THE INVARIANT): a member in a withheld library is excluded from the count AND the cover fan,
   * and a collection with zero accessible members is ABSENT entirely (no title leak). The count is
   * always the accessible ledger count — never the raw Plex child_count. Covers are the first
   * members' posters in source order (bounded sample). Cards come back label-A–Z; the client
   * re-sorts by the grouped level's registry keys (label | count).
   */
  collectionGroups: authedProcedure
    .input(
      z.object({
        arrKind: z.enum(['radarr', 'sonarr']),
        // DESIGN-035 D-11' — the category chip's SERVER-SIDE card filter (absent = All). OPEN string:
        // the vocabulary is whatever the owner labels, so this is free-form, not an enum.
        category: z.string().min(1).optional(),
      }),
    )
    .query(
      async ({
        ctx,
        input,
      }): Promise<{
        groups: LedgerCollectionGroup[];
        categoryCounts: LedgerCollectionCategoryCounts;
      }> => {
        const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
        const accessCond = libraryAccessConditionRaw(gate); // EXISTS over media_plex_matches ('mi' alias)
        const conds: SQL[] = [
          sql`mi.arr_kind = ${input.arrKind}`,
          sql`mi.deleted_from_arr_at IS NULL`,
        ];
        if (accessCond !== null) conds.push(accessCond);
        // One bounded SELECT (accessible members only), aggregated in-process — the books.groups
        // shape. `cmx` is this query's own match alias; the gate's subqueries use their own `m2`.
        // The `category` narrowing deliberately happens AFTER aggregation (in-process): categoryCounts
        // must cover ALL accessible collections so the chip numbers hold steady while filtering.
        // DESIGN-035 D-16 — the accessible membership is the UNION of HELD (Plex-child rows →
        // media_plex_matches) and WANTED (*arr-native held=false rows → media_items directly). The
        // same gate (`accessCond`, mi alias) covers both: a wanted radarr title has no Plex match, so
        // it rides the gate's `unmatchedAllowed` (visible-kind) branch. `held DESC` orders held tiles
        // first so the cover fan prefers on-disk art. THE INVARIANT is softened: a 0-held/N-wanted
        // collection now has rows → renders (D-03 amendment); a 0-of-both collection still never
        // enters the map.
        type Row = {
          key: string;
          label: string;
          category: string | null;
          provenance: string | null;
          media_item_id: string;
          poster_source: string | null;
          held: boolean;
        };
        const result = await ctx.db.execute<Row>(
          sql`SELECT key, label, category, provenance, media_item_id, poster_source, held FROM (
                SELECT pc.rating_key AS key, pc.title AS label, pc.category AS category,
                       pc.created_by AS provenance, mi.id AS media_item_id,
                       mm.poster_source AS poster_source, TRUE AS held, pcm.sort_order AS sort_order
                  FROM plex_collections pc
                  JOIN plex_collection_members pcm ON pcm.collection_id = pc.id AND pcm.held = TRUE
                  JOIN media_plex_matches cmx
                    ON cmx.plex_library_id = pc.plex_library_id
                   AND cmx.rating_key = pcm.rating_key
                  JOIN media_items mi ON mi.id = cmx.media_item_id
                  LEFT JOIN media_metadata mm ON mm.media_item_id = mi.id
                 WHERE ${sql.join(conds, sql` AND `)}
                UNION ALL
                SELECT pc.rating_key AS key, pc.title AS label, pc.category AS category,
                       pc.created_by AS provenance, mi.id AS media_item_id,
                       mm.poster_source AS poster_source, FALSE AS held, pcm.sort_order AS sort_order
                  FROM plex_collections pc
                  JOIN plex_collection_members pcm ON pcm.collection_id = pc.id AND pcm.held = FALSE
                  JOIN media_items mi ON mi.id = pcm.media_item_id
                  LEFT JOIN media_metadata mm ON mm.media_item_id = mi.id
                 WHERE ${sql.join(conds, sql` AND `)}
              ) u
              ORDER BY label ASC, key ASC, held DESC, sort_order ASC`,
        );
        const rows = result.rows ?? (result as unknown as Row[]);
        const groups = new Map<
          string,
          {
            label: string;
            category: string | null;
            provenance: string | null;
            memberIds: Set<string>;
            wantedIds: Set<string>;
            coverUrls: string[];
          }
        >();
        for (const row of rows) {
          const group =
            groups.get(row.key) ??
            groups
              .set(row.key, {
                label: row.label,
                category: row.category,
                provenance: row.provenance,
                memberIds: new Set(),
                wantedIds: new Set(),
                coverUrls: [],
              })
              .get(row.key)!;
          if (group.memberIds.has(row.media_item_id)) continue; // held wins (ordered first)
          group.memberIds.add(row.media_item_id);
          if (!row.held) group.wantedIds.add(row.media_item_id);
          if (group.coverUrls.length < COLLECTION_COVER_SAMPLE) {
            const cover = posterUrlFor(row.media_item_id, row.poster_source);
            if (cover !== null) group.coverUrls.push(cover);
          }
        }
        // D-11' — accessible-COLLECTION counts per DISTINCT present category (only non-null
        // categories appear; an unlabeled collection contributes no chip). The aggregation above
        // already applied THE INVARIANT (a zero-accessible collection never entered the map), so
        // a chip count can never leak a collection its caller couldn't see as a card (R-214). The
        // client orders the keys hint-list-then-alphabetical and prepends the All chip.
        const categoryCounts: LedgerCollectionCategoryCounts = {};
        for (const g of groups.values()) {
          if (g.category === null) continue;
          categoryCounts[g.category] = (categoryCounts[g.category] ?? 0) + 1;
        }
        return {
          groups: [...groups.entries()]
            .filter(([, g]) => input.category === undefined || g.category === input.category)
            .map(([key, g]) => ({
              key,
              label: g.label,
              count: g.memberIds.size,
              wantedCount: g.wantedIds.size,
              coverUrls: g.coverUrls,
              imageUrl: null,
              category: g.category,
              provenance: provenanceDisplayName(g.provenance),
            })),
          categoryCounts,
        };
      },
    ),

  /**
   * ADR-071 owner ruling 2026-07-19 (DESIGN-035 D-16/D-17 amendment) — the BULK "Search Missing" for a
   * movies/TV (arr-backed) collection: force-search every still-missing member at once (the drill-header
   * button + the all-collections grid badge fire this). Resolves the collection's MISSING members
   * (held=false membership ∩ monitored, not-on-disk, live) UNDER THE ACCESS GATE (THE INVARIANT — a
   * caller can only search what they can see), then fans out the shipped per-item Force Search over them,
   * capped. Gating is EXACTLY the per-item movies/TV path (PR #375): `authedProcedure` + the shared
   * per-requester hourly budget drawn per member inside runForceSearch/recordSearchRequest (admins
   * bypass) — NO new grant. Audit is per member (the 'search_requested' ledger event, same-tx as the
   * *arr command). Returns the honest tally (candidates/searched/failed/rateLimited/cap), what was
   * left out because it is in the download queue already, whether that queue could be read, and how many
   * titles this press did not get to (OP1571). The titles go in the order of their last search on record,
   * never searched first, so the next press goes on with those.
   */
  forceSearchCollection: authedProcedure
    .input(
      z.object({
        ratingKey: z.string().trim().min(1).max(80),
        arrKind: z.enum(['radarr', 'sonarr']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return mapDomainErrors(async () => {
        const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
        const accessCond = libraryAccessConditionRaw(gate); // EXISTS over media_plex_matches ('mi' alias)
        // A wanted member = a held=false collection membership whose media_item is monitored, has no
        // file, and is live (not tombstoned) — the exact onDiskSummary 'Wanted' predicate, gated.
        const conds: SQL[] = [
          sql`mi.arr_kind = ${input.arrKind}`,
          sql`mi.deleted_from_arr_at IS NULL`,
          sql`mi.monitored = TRUE`,
          sql`mi.on_disk_file_count = 0`,
        ];
        if (accessCond !== null) conds.push(accessCond);
        const result = await ctx.db.execute<{ id: string }>(
          sql`SELECT wanted.id
                FROM (SELECT DISTINCT mi.id, mi.sort_title
                        FROM plex_collections pc
                        JOIN plex_collection_members pcm ON pcm.collection_id = pc.id AND pcm.held = FALSE
                        JOIN media_items mi ON mi.id = pcm.media_item_id
                       WHERE pc.rating_key = ${input.ratingKey}
                         AND ${sql.join(conds, sql` AND `)}) wanted
               ORDER BY (SELECT max(le.occurred_at)
                           FROM ledger_events le
                          WHERE le.media_item_id = wanted.id AND le.event_type = 'search_requested') NULLS FIRST,
                        wanted.sort_title, wanted.id`,
        );
        const rows = result.rows ?? (result as unknown as { id: string }[]);
        const report = await forceSearchArrCollection({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          requesterId: ctx.user.id,
          requesterIsAdmin: ctx.user.role.isAdmin,
          mediaItemIds: rows.map((r) => r.id),
        });
        return { ok: true as const, ...report };
      });
    }),

  /** Full item + latest event page + open/recent fixes (the /library/[id] payload). */
  detail: authedProcedure.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    const [item] = await ctx.db.select().from(mediaItems).where(eq(mediaItems.id, input.id));
    if (!item) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Media item ${input.id} not found` });
    }
    // ADR-047 THE INVARIANT — a direct id fetch must re-gate: an item the caller can access NO library of is
    // indistinguishable from "not found" (never reveal its existence + external ids). Admin ⇒ ok.
    const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
    const matchLibraryIds = await matchLibraryIdsForItem(ctx.db, input.id);
    if (
      !isMediaItemAccessible(gate, {
        arrKind: item.arrKind,
        arrInstanceId: item.arrInstanceId,
        matchLibraryIds,
      })
    ) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Media item ${input.id} not found` });
    }
    // ADR-047 Q-D / owner UX ruling — ONE "Watch on Plex — <library>" deep link per library the caller can
    // access, and ONLY for a PRESENT (on-disk) item (a missing/unfiled item gets none). Empty array otherwise.
    const play = await resolvePlexPlayTargets(ctx.db, gate, input.id, item.onDiskFileCount > 0);
    // DESIGN-008 D-09 — the harvested metadata block + poster URL for the detail view.
    const [meta] = await ctx.db
      .select(METADATA_SELECT)
      .from(mediaMetadata)
      .where(eq(mediaMetadata.mediaItemId, input.id));

    const events = await ctx.db
      .select({
        id: ledgerEvents.id,
        eventType: ledgerEvents.eventType,
        source: ledgerEvents.source,
        occurredAt: ledgerEvents.occurredAt,
        payload: ledgerEvents.payload,
        requestedByDisplayName: users.displayName,
      })
      .from(ledgerEvents)
      .leftJoin(users, eq(users.id, ledgerEvents.requestedByUserId))
      .where(eq(ledgerEvents.mediaItemId, input.id))
      .orderBy(desc(ledgerEvents.occurredAt), desc(ledgerEvents.id))
      .limit(20);

    const fixes = await ctx.db
      .select({
        id: fixRequests.id,
        status: fixRequests.status,
        reason: fixRequests.reason,
        reasonText: fixRequests.reasonText,
        targetLabel: fixRequests.targetLabel,
        // ADR-028 / D-21 — the exact grain an open fix locks (scope + child + season)
        // and whether the caller owns it (own fixes poll fix.progress live; others
        // render a static in-flight chip — the progress query is own-or-admin only).
        targetScope: fixRequests.targetScope,
        targetArrChildId: fixRequests.targetArrChildId,
        targetSeason: fixRequests.targetSeason,
        requesterId: fixRequests.requesterId,
        pathTaken: fixRequests.pathTaken,
        actionsTaken: fixRequests.actionsTaken,
        createdAt: fixRequests.createdAt,
        requesterDisplayName: users.displayName,
      })
      .from(fixRequests)
      .leftJoin(users, eq(users.id, fixRequests.requesterId))
      .where(eq(fixRequests.mediaItemId, input.id))
      .orderBy(desc(fixRequests.createdAt))
      .limit(10);
    const runs = await onePressFixLabels({ db: ctx.db, fixRequestIds: fixes.filter((f) => f.pathTaken === 'checked_swap').map((f) => f.id) });

    return {
      item: {
        id: item.id,
        arrKind: item.arrKind,
        arrInstanceId: item.arrInstanceId,
        title: item.title,
        year: item.year,
        monitored: item.monitored,
        qualityProfileName: item.qualityProfileName,
        metadataProfileName: item.metadataProfileName,
        // D-26 — the folder and the tags that name a person are for admins.
        rootFolder: ctx.user.role.isAdmin ? item.rootFolder : null,
        arrTags: ctx.user.role.isAdmin ? item.arrTags : memberTags(item.arrTags),
        onDiskFileCount: item.onDiskFileCount,
        expectedFileCount: item.expectedFileCount,
        sizeOnDisk: item.sizeOnDisk,
        tvdbId: item.tvdbId,
        tmdbId: item.tmdbId,
        imdbId: item.imdbId,
        musicbrainzArtistId: item.musicbrainzArtistId,
        firstSeenAt: iso(item.firstSeenAt),
        lastSeenAt: iso(item.lastSeenAt),
        tombstonedAt: isoOrNull(item.deletedFromArrAt),
        posterUrl: posterUrlFor(item.id, meta?.posterSource ?? null),
        // Always the object shape (all-null when unharvested) — identical to search (fix 2026-07-06).
        metadata: metadataBlock(meta),
        // ADR-047 (PLAN-028) — one "Watch on Plex — <library>" deep link per ACCESSIBLE Plex library the
        // present item lives in (empty when missing/unmatched/inaccessible). Rendered as primary actions.
        play,
      },
      events: events.map((e) => ({
        id: e.id,
        eventType: e.eventType,
        source: e.source,
        occurredAt: iso(e.occurredAt),
        payload: ctx.user.role.isAdmin ? e.payload : memberEventPayload(e),
        requestedByDisplayName: e.requestedByDisplayName,
      })),
      fixes: fixes.map((f) => ({
        id: f.id,
        runLabel: runs.get(f.id) ?? null,
        status: f.status,
        reason: f.reason,
        reasonText: f.reasonText,
        targetLabel: f.targetLabel,
        targetScope: f.targetScope,
        targetArrChildId: f.targetArrChildId,
        targetSeason: f.targetSeason,
        // fix.progress is own-or-admin; watchable ⇒ this caller may poll it live.
        watchable: f.requesterId === ctx.user.id || ctx.user.role.isAdmin,
        pathTaken: f.pathTaken,
        searchOutcome: savedEpisodeFixSearchEnd(f.actionsTaken, f.status),
        createdAt: iso(f.createdAt),
        requesterDisplayName: f.requesterDisplayName,
      })),
    };
  }),

  /** Event page for the detail view's history tab — keyset on (occurred_at, id) desc. */
  events: authedProcedure
    .input(
      z.object({
        mediaItemId: z.uuid(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      // ADR-047 THE INVARIANT — the history of a hidden item must not leak by direct id.
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      if (!(await itemAccessById(ctx.db, gate, input.mediaItemId))) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Media item ${input.mediaItemId} not found`,
        });
      }
      const where: SQL[] = [eq(ledgerEvents.mediaItemId, input.mediaItemId)];
      if (input.cursor !== undefined) {
        const [millis, id] = decodeCursor(input.cursor, ['number', 'string']);
        where.push(
          sql`(${ledgerEvents.occurredAt}, ${ledgerEvents.id}) < (${new Date(Number(millis))}, ${String(id)}::uuid)`,
        );
      }
      const rows = await ctx.db
        .select({
          id: ledgerEvents.id,
          eventType: ledgerEvents.eventType,
          source: ledgerEvents.source,
          occurredAt: ledgerEvents.occurredAt,
          payload: ledgerEvents.payload,
          requestedByDisplayName: users.displayName,
        })
        .from(ledgerEvents)
        .leftJoin(users, eq(users.id, ledgerEvents.requestedByUserId))
        .where(and(...where))
        .orderBy(desc(ledgerEvents.occurredAt), desc(ledgerEvents.id))
        .limit(input.limit + 1);

      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      return {
        events: page.map((e) => ({
          id: e.id,
          eventType: e.eventType,
          source: e.source,
          occurredAt: iso(e.occurredAt),
          payload: ctx.user.role.isAdmin ? e.payload : memberEventPayload(e),
          requestedByDisplayName: e.requestedByDisplayName,
        })),
        nextCursor:
          rows.length > input.limit && last !== undefined
            ? encodeCursor([last.occurredAt.getTime(), last.id])
            : null,
      };
    }),

  /**
   * D-06 LIVE proxy: sonarr episodes / lidarr albums / [] for radarr — the fix
   * target picker. Never synced; always fresher than a mirror.
   */
  children: authedProcedure
    .input(z.object({ mediaItemId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      // ADR-047 THE INVARIANT — the live season/album proxy must not run for a hidden item.
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      if (!(await itemAccessById(ctx.db, gate, input.mediaItemId))) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Media item ${input.mediaItemId} not found`,
        });
      }
      return mapDomainErrors(async () => {
        const children = await listMediaChildren({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
        });
        return children.map(
          ({ arrChildId, label, hasFile, monitored, seasonNumber, episodeNumber }) => ({
            arrChildId,
            label,
            hasFile,
            monitored,
            seasonNumber,
            // PLAN-030 — the merge key for the Plex episode thumb (ledger.plexEpisodeArt), sonarr only.
            episodeNumber,
          }),
        );
      });
    }),

  /**
   * ADR-061 / DESIGN-032 D-02 (PLAN-038) — a lidarr album's TRACKS, live (the compose drill's
   * music leaf; owner ruling Q-02 = track-level ticketing). Same ADR-047 gate as `children`.
   */
  albumTracks: authedProcedure
    .input(z.object({ mediaItemId: z.uuid(), albumId: z.number().int() }))
    .query(async ({ ctx, input }) => {
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      if (!(await itemAccessById(ctx.db, gate, input.mediaItemId))) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Media item ${input.mediaItemId} not found`,
        });
      }
      return mapDomainErrors(() =>
        listAlbumTracks({
          db: ctx.db,
          arr: resolveArrBundle(ctx),
          mediaItemId: input.mediaItemId,
          albumId: input.albumId,
        }),
      );
    }),

  /**
   * ADR-048 / DESIGN-005 D-22 (PLAN-030) — the TV show's SEASON POSTERS, read from the matched Plex title
   * (ADR-047 media_plex_matches → the show's ratingKey → its season children). Keyed by season number so the
   * client merges each poster onto its groupBySeason row. THE INVARIANT: the item is re-gated (itemAccessById,
   * NOT_FOUND for a hidden item) and the art source resolves ONLY from libraries the caller can access
   * (resolveArtMatchForItem). Unmatched / inaccessible / Plex-unreachable ⇒ `available:false` (no icons — the
   * pre-030 layout, PLAN-030 Q-01). Read-only; degrades to no-art, never a crash.
   */
  plexSeasons: authedProcedure
    .input(z.object({ mediaItemId: z.uuid() }))
    .query(async ({ ctx, input }): Promise<LedgerPlexSeasonsResult> => {
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      if (!(await itemAccessById(ctx.db, gate, input.mediaItemId))) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Media item ${input.mediaItemId} not found`,
        });
      }
      const match = await resolveArtMatchForItem(ctx.db, gate, input.mediaItemId);
      if (match === null) return { available: false, seasons: [] };
      try {
        const read = resolvePlexBundle(ctx).read[match.serverSlug];
        const children = await read.listMetadataChildren(match.ratingKey);
        const seasons: LedgerPlexSeason[] = [];
        for (const c of children.items) {
          if (c.type !== 'season' || c.index === undefined || c.index === null) continue;
          seasons.push({
            seasonNumber: c.index,
            posterUrl: c.thumb
              ? buildPlexArtUrl(input.mediaItemId, match.serverSlug, c.thumb, 'grid')
              : null,
          });
        }
        return { available: true, seasons };
      } catch {
        return { available: false, seasons: [] }; // Plex outage / bad match ⇒ no icons, never a crash
      }
    }),

  /**
   * ADR-048 / DESIGN-005 D-22 (PLAN-030) — one TV season's EPISODE STILLS, lazily fetched when a season
   * expands (mirrors the ytdl-sub drill-in's per-season episode load). Navigates the item's OWN matched
   * Plex show → the season whose index = seasonNumber → its episode children, so the art stays confined to
   * the accessible matched title. Keyed by episode number (merges onto the *arr episode row). Same gate +
   * degrade posture as plexSeasons.
   */
  plexEpisodeArt: authedProcedure
    .input(z.object({ mediaItemId: z.uuid(), seasonNumber: z.number().int().min(0) }))
    .query(async ({ ctx, input }): Promise<LedgerPlexEpisodeArtResult> => {
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      if (!(await itemAccessById(ctx.db, gate, input.mediaItemId))) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Media item ${input.mediaItemId} not found`,
        });
      }
      const match = await resolveArtMatchForItem(ctx.db, gate, input.mediaItemId);
      if (match === null) return { available: false, episodes: [] };
      try {
        const read = resolvePlexBundle(ctx).read[match.serverSlug];
        const showChildren = await read.listMetadataChildren(match.ratingKey);
        const season = showChildren.items.find(
          (c) => c.type === 'season' && c.index === input.seasonNumber,
        );
        if (season === undefined) return { available: true, episodes: [] };
        const epChildren = await read.listMetadataChildren(season.ratingKey);
        const episodes: LedgerPlexEpisodeArt[] = [];
        for (const c of epChildren.items) {
          if (c.type !== 'episode' || c.index === undefined || c.index === null) continue;
          episodes.push({
            episodeNumber: c.index,
            stillUrl: c.thumb
              ? buildPlexArtUrl(input.mediaItemId, match.serverSlug, c.thumb, 'still')
              : null,
          });
        }
        return { available: true, episodes };
      } catch {
        return { available: false, episodes: [] };
      }
    }),

  /** R-42 — the wanted_items view (D-08), ordered by sort_title. */
  wanted: authedProcedure
    .input(
      z.object({
        arrKind: z.enum(ARR_KINDS).optional(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      // ADR-047 THE INVARIANT — the wanted (missing) view is media_items too; gate it to accessible libs.
      // Missing items are unmatched, so they resolve via their kind's home library (join media_items for
      // arr_kind/instance; the access predicate's EXISTS subqueries need no extra join).
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      const where: SQL[] = [];
      if (input.arrKind) where.push(eq(wantedItems.arrKind, input.arrKind));
      const access = libraryAccessWhere(gate);
      if (access !== null) where.push(access);
      if (input.cursor !== undefined) {
        const [sortTitle, id] = decodeCursor(input.cursor, ['string', 'string']);
        where.push(
          sql`(${wantedItems.sortTitle}, ${wantedItems.mediaItemId}) > (${sortTitle}, ${String(id)}::uuid)`,
        );
      }
      const rows = await ctx.db
        .select({
          mediaItemId: wantedItems.mediaItemId,
          arrKind: wantedItems.arrKind,
          title: wantedItems.title,
          sortTitle: wantedItems.sortTitle,
          year: wantedItems.year,
          expectedFileCount: wantedItems.expectedFileCount,
          lastSeenAt: wantedItems.lastSeenAt,
        })
        .from(wantedItems)
        .innerJoin(mediaItems, eq(mediaItems.id, wantedItems.mediaItemId))
        .where(where.length > 0 ? and(...where) : undefined)
        .orderBy(asc(wantedItems.sortTitle), asc(wantedItems.mediaItemId))
        .limit(input.limit + 1);

      const page = rows.slice(0, input.limit);
      const last = page[page.length - 1];
      return {
        items: page.map((row) => ({
          mediaItemId: row.mediaItemId,
          arrKind: row.arrKind,
          title: row.title,
          year: row.year,
          expectedFileCount: row.expectedFileCount,
          lastSeenAt: iso(row.lastSeenAt),
        })),
        nextCursor:
          rows.length > input.limit && last !== undefined
            ? encodeCursor([last.sortTitle, last.mediaItemId])
            : null,
      };
    }),
});
