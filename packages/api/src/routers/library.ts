// ADR-052 / DESIGN-026 D-06 (PLAN-029 — server-side per-user Library preferences). The session-gated
// tRPC pair that reads/writes a user's per-wall view/sort preference. A user reads and writes ONLY their
// OWN row — the userId is bound from the session (ctx.user.id), NEVER the wire; there is no admin or
// cross-user surface (ADR-052 C-04). The URL-precedence RESOLVER (resolveLibraryView) lives in
// @hnet/domain so the wall-load path (server components / the UX agent) composes the stored default with
// the URL override without a round-trip; this router just persists + reads the personal default.
import { and, count } from 'drizzle-orm';
import { z } from 'zod';
import {
  LIBRARY_WALLS,
  LIBRARY_VIEW_SHAPES,
  SORT_DIRECTIONS,
  mediaItems,
  type ArrKind,
  type LibraryWall,
} from '@hnet/db';
import {
  defaultLibraryView,
  getLibraryPreference,
  getLibraryPreferences,
  setLibraryPreference,
  viewerHasBookProgress,
  viewerHasWatchData,
  type LibraryView,
} from '@hnet/domain';
import { buildLibraryWhere } from '../ledger-query';
import { libraryAccessWhere, resolveLibraryAccessGate } from '../library-access';
import { effectiveSectionLevel } from '../middleware/role';
import { authedProcedure, router } from '../trpc';
import { countBooksWallMatches } from './books';

/** The wire shape a preference read returns: the effective (stored, else R2/R6 default) view + source. */
export interface WallPreference extends LibraryView {
  wall: LibraryWall;
  /** 'stored' = the user has a saved preference for this wall; 'default' = the R2/R6 fallback. */
  source: 'stored' | 'default';
}

/** The Library tabs a text search can be counted for here. Peloton and YouTube are read live from Plex, not stored. */
export type SearchCountTab = 'movies' | 'tv' | 'music' | 'books' | 'comics';

/** A tab the caller cannot open is ABSENT. It is never a zero, which would still say that the tab exists. */
export type LibrarySearchCounts = Partial<Record<SearchCountTab, number>>;

const ARR_TABS = [
  { arrKind: 'radarr', tab: 'movies' },
  { arrKind: 'sonarr', tab: 'tv' },
  { arrKind: 'lidarr', tab: 'music' },
] as const satisfies ReadonlyArray<{ arrKind: ArrKind; tab: SearchCountTab }>;

/** The set input — the presentation choice a user is persisting (view + group-by + sort). */
const setInputSchema = z.object({
  wall: z.enum(LIBRARY_WALLS),
  view: z.enum(LIBRARY_VIEW_SHAPES),
  /** The group-by dimension key for a grouped view (null for flat/hierarchy). */
  groupBy: z.string().min(1).max(64).nullish(),
  /** The active sort field key (per-engine; the registry is authoritative on the key set). */
  sortField: z.string().min(1).max(64),
  sortDir: z.enum(SORT_DIRECTIONS),
});

export const libraryRouter = router({
  /**
   * ADR-051 C-06 / DESIGN-026 D-07 (PLAN-029 step 6) — the populated-value gates for the per-user
   * facet chips: the client offers the Watched/In-progress chips only when the viewer has ANY
   * user_media_watch rows, and the Audiobooks Read/In-progress chip only when they have ANY
   * user_book_progress rows (never a dead chip). Session-scoped — a viewer reads only their own gate.
   */
  facetGates: authedProcedure.query(async ({ ctx }): Promise<{ watch: boolean; bookProgress: boolean }> => {
    const [watch, bookProgress] = await Promise.all([
      viewerHasWatchData(ctx.db, ctx.user.id),
      viewerHasBookProgress(ctx.db, ctx.user.id),
    ]);
    return { watch, bookProgress };
  }),

  /**
   * DESIGN-026 D-12 — how many titles each of the caller's OWN tabs holds for a text search, for the empty state that
   * points at the right tab. One grouped count over the ledger and one over the books, asked only after a search has
   * already come up empty (the client waits for the typing to stop). The predicates are the walls' own, and so is the
   * access rule (ADR-047 for Movies, TV and Music; the `books` section for Books and Comics).
   */
  searchCounts: authedProcedure
    .input(z.object({ query: z.string().trim().min(2).max(200) }))
    .query(async ({ ctx, input }): Promise<{ counts: LibrarySearchCounts }> => {
      const gate = await resolveLibraryAccessGate(ctx.user.id, ctx.db);
      const tabs = ARR_TABS.filter((t) => gate.unrestricted || gate.visibleArrKinds.has(t.arrKind));
      const access = libraryAccessWhere(gate);
      const [ledger, books] = await Promise.all([
        tabs.length === 0
          ? []
          : ctx.db
              .select({ arrKind: mediaItems.arrKind, n: count() })
              .from(mediaItems)
              .where(and(...buildLibraryWhere({ query: input.query }), ...(access ? [access] : [])))
              .groupBy(mediaItems.arrKind),
        effectiveSectionLevel(ctx.user.role, 'books') === 'disabled'
          ? null
          : countBooksWallMatches(ctx.db, input.query),
      ]);
      const counts: LibrarySearchCounts = {};
      for (const { arrKind, tab } of tabs) {
        counts[tab] = ledger.find((row) => row.arrKind === arrKind)?.n ?? 0;
      }
      return { counts: { ...counts, ...books } };
    }),

  preferences: router({
    /** The caller's effective preference for ONE wall (their stored row, else the R2/R6 default). */
    get: authedProcedure
      .input(z.object({ wall: z.enum(LIBRARY_WALLS) }))
      .query(async ({ ctx, input }): Promise<WallPreference> => {
        const stored = await getLibraryPreference(ctx.db, ctx.user.id, input.wall);
        const view = stored ?? defaultLibraryView(input.wall);
        return { wall: input.wall, ...view, source: stored ? 'stored' : 'default' };
      }),

    /** ALL walls' effective preferences (defaults merged over the caller's stored rows) — tab hydration. */
    getAll: authedProcedure.query(async ({ ctx }): Promise<WallPreference[]> => {
      const stored = await getLibraryPreferences(ctx.db, ctx.user.id);
      return LIBRARY_WALLS.map((wall) => {
        const row = stored[wall];
        const view = row ?? defaultLibraryView(wall);
        return { wall, ...view, source: row ? 'stored' : 'default' } satisfies WallPreference;
      });
    }),

    /** Persist the caller's OWN preference for a wall (upsert; no audit — descriptive UI state). */
    set: authedProcedure
      .input(setInputSchema)
      .mutation(async ({ ctx, input }): Promise<WallPreference> => {
        const view = await setLibraryPreference({
          db: ctx.db,
          userId: ctx.user.id,
          wall: input.wall,
          view: input.view,
          groupBy: input.groupBy ?? null,
          sortField: input.sortField,
          sortDir: input.sortDir,
        });
        return { wall: input.wall, ...view, source: 'stored' };
      }),
  }),
});
