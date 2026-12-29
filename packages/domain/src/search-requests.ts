// DESIGN-005 D-07/D-17 — Force Search single-writer. Missing content ("not broken,
// just missing") gets a search-only action: NO blocklist, NO file delete, NO reason.
// This writer records the audited 'search_requested' ledger event (attributed to the
// requester) in one transaction, under the SAME per-requester advisory lock + hourly
// budget as Fix (countRecentFixBudget) so the two actions can't be alternated to
// dodge the rate limit. The actual *arr search command is fired by runForceSearch
// (search-flow.ts) AFTER this audit row commits — the mutating *arr surface stays in
// packages/domain (D-12/D-18).
import { ledgerEvents, mediaItems, users, type ArrKind, type DbClient } from '@hnet/db';
import { and, eq, sql } from 'drizzle-orm';
import { FixRateLimitError, LedgerItemTombstonedError, NotFoundError } from './errors';
import { inTransaction, resolveDb } from './db-client';
import { countRecentFixBudget } from './fix-requests';
import { effectiveMediaActionBudget, mediaActionBudgetReachedMessage } from './media-action-budgets';
import { resolveSearchTarget, type SearchScope } from './action-scope';
import type { RollupSearch, RollupSent } from './rollup-search';

export interface CreateSearchRequestInput {
  db?: DbClient;
  requesterId: string;
  /** Admins bypass the hourly budget (shared with Fix, D-17). */
  requesterIsAdmin?: boolean;
  mediaItemId: string;
  /**
   * The roll-up scope (media-hierarchy actions): radarr 'item'; sonarr 'show' |
   * 'season' | 'episode'; lidarr 'artist' | 'album'. Omitted ⇒ the legacy per-kind
   * default (sonarr → whole-series when no child, else episode; lidarr → album).
   */
  scope?: SearchScope;
  /**
   * Episode id (sonarr) / album id (lidarr) — for the 'episode'/'album' scopes;
   * forbidden for whole-show/season/artist/movie searches.
   */
  targetArrChildId?: number | null;
  /** Sonarr season number for the 'season' scope. */
  seasonNumber?: number | null;
  /** Display-durable label, e.g. 'S01E10 · Chapter 10' / album title / 'Season 2' (audit copy). */
  targetLabel?: string | null;
  /**
   * ADR-109 C-05 / DESIGN-055 D-07 (PLAN-077 P2) — the stuck download a queue-aware Force Search removes (with blocklist,
   * `skipRedownload`) before it searches once. Recorded in the event's payload, so the removal is audited before the
   * *arr call like the search itself.
   */
  queueRemoval?: { downloadId: string | null; title: string | null; why: 'failed' | 'defect' } | null;
  /** D-17 (OP1563): a season or show search that leaves out what is already in the queue. Recorded in the payload. */
  rollup?: RollupSearch | null;
}

export interface CreateSearchRequestResult {
  eventId: string;
  arrKind: ArrKind;
}

/**
 * DESIGN-005 D-07/D-12/D-17 — the single writer opening a Force Search: the audited
 * 'search_requested' ledger event commits in ONE transaction BEFORE any *arr call,
 * attributed to the requester. Guards inside the same transaction (advisory lock +
 * shared hourly budget, admins bypass): no search on a tombstoned item, and the
 * kind-specific target rule (radarr forbids a child, lidarr requires one, sonarr
 * allows either — a whole-series search or a single episode).
 */
export async function recordSearchRequest(
  input: CreateSearchRequestInput,
): Promise<CreateSearchRequestResult> {
  return inTransaction(input.db, async (tx) => {
    // Serialize this requester's submissions for the shared budget count (D-17) —
    // the SAME lock key Fix uses, so the two actions draw down one allowance.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('fix_requests'), hashtext(${input.requesterId}))`,
    );

    const [requester] = await tx
      .select({ id: users.id, roleId: users.roleId })
      .from(users)
      .where(eq(users.id, input.requesterId));
    if (!requester) {
      throw new NotFoundError(`User ${input.requesterId} not found`);
    }

    const [item] = await tx
      .select({
        id: mediaItems.id,
        arrKind: mediaItems.arrKind,
        deletedFromArrAt: mediaItems.deletedFromArrAt,
      })
      .from(mediaItems)
      .where(eq(mediaItems.id, input.mediaItemId));
    if (!item) {
      throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
    }
    if (item.deletedFromArrAt !== null) {
      throw new LedgerItemTombstonedError(
        `Media item ${input.mediaItemId} is tombstoned — nothing to search in the *arr`,
      );
    }

    // Target rules (D-17 / hierarchy-actions): validate the (kind, scope, child,
    // season) tuple against the shared allow-list — radarr searches the movie; sonarr
    // a whole show / a season / a single episode; lidarr a whole artist / an album.
    const resolved = resolveSearchTarget(item.arrKind, {
      scope: input.scope,
      targetChildId: input.targetArrChildId,
      seasonNumber: input.seasonNumber,
    });

    if (!input.requesterIsAdmin) {
      // ADR-080 C-03/C-04 — the SAME per-role budget as Fix, drawn against the SHARED arr-pool
      // counter (D-17): admin ⇒ null bypass, else the role's row, else fallback 25.
      const limit = await effectiveMediaActionBudget({ db: tx, roleId: requester.roleId });
      if (limit !== null) {
        const used = await countRecentFixBudget(tx, input.requesterId);
        if (used >= limit) {
          throw new FixRateLimitError(mediaActionBudgetReachedMessage(limit));
        }
      }
    }

    const [event] = await tx
      .insert(ledgerEvents)
      .values({
        mediaItemId: input.mediaItemId,
        eventType: 'search_requested',
        source: 'app',
        occurredAt: new Date(),
        requestedByUserId: input.requesterId,
        payload: {
          scope: resolved.scope,
          targetArrChildId: resolved.targetChildId,
          seasonNumber: resolved.seasonNumber,
          targetLabel: input.targetLabel ?? null,
          requesterId: input.requesterId,
          arrKind: item.arrKind,
          ...(input.queueRemoval ? { queueRemoval: input.queueRemoval } : {}),
          ...(input.rollup
            ? {
                leftOut: input.rollup.leftOut,
                unplaced: input.rollup.unplaced,
                planned: { episodeIds: input.rollup.episodes.map((e) => e.episodeId), seasons: input.rollup.seasons },
              }
            : {}),
        },
      })
      .returning({ id: ledgerEvents.id });
    if (!event) {
      throw new Error('ledger_events insert returned no row');
    }

    return { eventId: event.id, arrKind: item.arrKind };
  });
}

/** D-17 (OP1563): completes a season or show search's event with what was really sent, once every command was tried. */
export async function recordRollupSent(input: { db?: DbClient; eventId: string; sent: RollupSent }): Promise<void> {
  const { episodeIds, seasons, failedSeasons } = input.sent;
  const sent = { searchedEpisodeIds: episodeIds, searchedSeasons: seasons, failedSeasons };
  await resolveDb(input.db)
    .update(ledgerEvents)
    .set({ payload: sql`${ledgerEvents.payload} || ${JSON.stringify(sent)}::jsonb` })
    .where(and(eq(ledgerEvents.id, input.eventId), eq(ledgerEvents.eventType, 'search_requested')));
}
