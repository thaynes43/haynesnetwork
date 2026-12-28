// ADR-062 / DESIGN-033 (PLAN-041 — books/audiobooks/comics Fix). The single-writer + orchestrator
// for a LANDED-bad-copy remediation: the audited `book_fix_requests` row commits BEFORE any
// external call (fix-flow crash-safety), then the acquisition-layer re-grab fires OUTSIDE the tx —
// books/audiobooks via the confined @hnet/lazylibrarian/write (addBook → queueBook → searchBook;
// queueBook is MANDATORY — addBook alone lands Skipped), comics via @hnet/kapowarr/write
// (idempotent monitor → auto_search). Never Kavita/ABS, never MAM/qB/Prowlarr (ADR-062 C-01).
// The stale bad file is NOT moved (C-03 — the app has no filesystem surface); the row carries
// `stale_file_action` so the UI guides and the deferred Mode-2 has its signal.
import {
  bookFixRequests,
  bookRequests,
  booksItems,
  permissionAudit,
  roleBooksActionGrants,
  roles,
  users,
  BOOK_ACTIONS,
  type BookAction,
  type BookFixReason,
  type BookFixRequestRow,
  type BookFixRoute,
  type DbClient,
  type Transaction,
} from '@hnet/db';
import { and, ne, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import { inTransaction, resolveDb } from './db-client';
import { guardedGbResolve, peekGbQuotaGate } from './gb-quota-breaker';
import { recordGbCalls, type GbCallMeter } from './gb-call-budget';
import { effectiveMediaActionBudget, mediaActionBudgetReachedMessage } from './media-action-budgets';
import { NotFoundError } from './errors';
import type { LazyLibrarianClientBundle } from './lazylibrarian-clients';
import type { KapowarrClientBundle } from './kapowarr-clients';
import { readLlHeldSignals } from './book-requests';

// ---------------------------------------------------------------------------
// Errors (mapped in packages/api trpc.ts: rate → TOO_MANY_REQUESTS, open-dupe → CONFLICT).
// ---------------------------------------------------------------------------

/** The books pool's per-role hourly budget tripped (ADR-080 — the role's number, admins bypass). */
export class BookFixRateLimitError extends Error {
  readonly code = 'BOOK_FIX_RATE_LIMIT' as const;
}

/** A Fix is already OPEN for this (books_item, media_kind) — the real spam guard (Q-08). */
export class BookFixAlreadyOpenError extends Error {
  readonly code = 'BOOK_FIX_ALREADY_OPEN' as const;
}

/** The fix could not resolve an acquisition identity (no request row + GB lookup failed/absent). */
export class BookFixUnroutableError extends Error {
  readonly code = 'BOOK_FIX_UNROUTABLE' as const;
}

// ADR-067 — 'queued' is OPEN: a quota-parked fix still blocks a duplicate on the same (item, kind).
const OPEN_BOOK_FIX_STATUSES = ['pending', 'queued', 'search_triggered'] as const;

/**
 * ADR-080 C-04 — the BOOKS POOL hourly counter for one requester: book Fix rows PLUS the book-item
 * Force Search draws (closing its previously-unbudgeted hole). Force Search leaves no durable row, so
 * its draw is counted from its own `request_book_search` audit rows stamped `via: 'force_search'`
 * (only `runBookItemForceSearch` writes that marker). The pool stays SEPARATE from the arr pool — a
 * books binge can never starve a movie Fix — while the ROLE's one number applies to each independently.
 */
export async function countRecentBooksBudget(
  tx: Transaction,
  requesterId: string,
  now: Date,
): Promise<number> {
  const since = new Date(now.getTime() - 3_600_000);
  const [fixes] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(bookFixRequests)
    .where(
      and(eq(bookFixRequests.requesterId, requesterId), gte(bookFixRequests.createdAt, since)),
    );
  const [searches] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(permissionAudit)
    .where(
      and(
        eq(permissionAudit.action, 'request_book_search'),
        eq(permissionAudit.actorId, requesterId),
        gte(permissionAudit.createdAt, since),
        sql`${permissionAudit.detail} ->> 'via' = 'force_search'`,
      ),
    );
  return (fixes?.n ?? 0) + (searches?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Grants (the ADR-023/059 idiom — setRoleBookActions is the sole writer).
// ---------------------------------------------------------------------------

/** The books actions granted to a role (empty for admin roles — admin implies all; gate handles it). */
export async function bookActionsForRole(input: {
  db?: DbClient;
  roleId: string;
}): Promise<BookAction[]> {
  const rows = await resolveDb(input.db)
    .select({ action: roleBooksActionGrants.action })
    .from(roleBooksActionGrants)
    .where(eq(roleBooksActionGrants.roleId, input.roleId));
  return rows.map((r) => r.action);
}

/**
 * Replace-set a role's books action grants (Admin is immutable — it implies all actions and stores
 * none). Co-writes an `update_book_actions` permission_audit row in the SAME tx (hard rule 6).
 * THE Q-01 FLIP: after the owner validates the Admin-only test window, this is the call that opens
 * `fix_book` to every role.
 */
export async function setRoleBookActions(input: {
  db?: DbClient;
  roleId: string;
  actions: BookAction[];
  actorId: string;
}): Promise<BookAction[]> {
  const unique = [...new Set(input.actions)];
  for (const a of unique) {
    if (!BOOK_ACTIONS.includes(a)) throw new Error(`Unknown book action: ${a}`);
  }
  return inTransaction(input.db, async (tx) => {
    const [role] = await tx
      .select({ id: roles.id, isAdmin: roles.isAdmin, name: roles.name })
      .from(roles)
      .where(eq(roles.id, input.roleId))
      .for('update');
    if (!role) throw new NotFoundError(`Role ${input.roleId} not found`);
    if (role.isAdmin) throw new Error('ROLE_IMMUTABLE: the Admin role implies all book actions');

    await tx.delete(roleBooksActionGrants).where(eq(roleBooksActionGrants.roleId, role.id));
    if (unique.length > 0) {
      await tx
        .insert(roleBooksActionGrants)
        .values(unique.map((action) => ({ roleId: role.id, action })));
    }
    await tx.insert(permissionAudit).values({
      actorId: input.actorId,
      action: 'update_book_actions',
      detail: { role_id: role.id, role_name: role.name, actions: unique },
    });
    return unique;
  });
}

// ---------------------------------------------------------------------------
// The Fix single-writer (tx: rate guard + dedupe + insert + audit) — DESIGN-033 D-04.
// ---------------------------------------------------------------------------

export interface CreateBookFixInput {
  db?: DbClient;
  requesterId: string;
  /** Admins bypass the hourly budget (the *arr Fix precedent). */
  requesterIsAdmin?: boolean;
  booksItemId: string;
  reason: BookFixReason;
  reasonText?: string | null;
  languagePref?: string | null;
  now?: Date;
}

/**
 * Create the audited fix row (BEFORE any external call). Resolves the book identity snapshot from
 * `books_items`, derives the route from media_kind, links a `book_requests` row when one matches
 * (its ll_book_id / kapowarr_volume_id seed the acquisition identity), enforces the books-scoped
 * hourly budget + one-open-per-(item,kind), and co-writes the `request_book_fix` audit — one tx.
 */
export async function createBookFixRequest(input: CreateBookFixInput): Promise<BookFixRequestRow> {
  const now = input.now ?? new Date();
  return inTransaction(input.db, async (tx) => {
    const [item] = await tx
      .select()
      .from(booksItems)
      .where(eq(booksItems.id, input.booksItemId))
      .limit(1);
    if (!item) throw new NotFoundError(`Books item ${input.booksItemId} not found`);
    if (item.deletedAt !== null) throw new NotFoundError(`Books item ${input.booksItemId} is tombstoned`);

    // Rate guard (books pool — separate from the *arr Fix budget; ADR-080 C-04 / owner ruling Q-08).
    // The per-role budget supersedes the retired BOOK_FIX_RATE_LIMIT_PER_HOUR env (C-03): admin ⇒ null
    // bypass, else the role's row, else fallback 25 — the SAME number the arr pool uses, applied here
    // independently. Books Force Search now draws the same counter (countRecentBooksBudget).
    if (!input.requesterIsAdmin) {
      const [requester] = await tx
        .select({ roleId: users.roleId })
        .from(users)
        .where(eq(users.id, input.requesterId));
      const limit = await effectiveMediaActionBudget({ db: tx, roleId: requester?.roleId });
      if (limit !== null) {
        const used = await countRecentBooksBudget(tx, input.requesterId, now);
        if (used >= limit) {
          throw new BookFixRateLimitError(mediaActionBudgetReachedMessage(limit));
        }
      }
    }

    // One OPEN fix per (books_item, media_kind) — the real spam guard.
    const [open] = await tx
      .select({ id: bookFixRequests.id })
      .from(bookFixRequests)
      .where(
        and(
          eq(bookFixRequests.booksItemId, item.id),
          eq(bookFixRequests.mediaKind, item.mediaKind),
          inArray(bookFixRequests.status, [...OPEN_BOOK_FIX_STATUSES]),
        ),
      )
      .limit(1);
    if (open) throw new BookFixAlreadyOpenError(`A Fix is already in progress for "${item.title}"`);

    // Optional request-row link — seeds the acquisition identity when present.
    const [request] = await tx
      .select({
        id: bookRequests.id,
        llBookId: bookRequests.llBookId,
        kapowarrVolumeId: bookRequests.kapowarrVolumeId,
      })
      .from(bookRequests)
      .where(and(ne(bookRequests.origin, 'list'), eq(bookRequests.matchedBooksItemId, item.id)))
      .limit(1);

    const route: BookFixRoute = item.mediaKind === 'comic' ? 'kapowarr' : 'lazylibrarian';
    const [row] = await tx
      .insert(bookFixRequests)
      .values({
        requesterId: input.requesterId,
        booksItemId: item.id,
        source: item.source,
        externalId: item.externalId,
        mediaKind: item.mediaKind,
        titleSnapshot: item.title,
        route,
        reason: input.reason,
        reasonText: input.reason === 'other' ? (input.reasonText ?? null) : null,
        languagePref: input.reason === 'wrong_language' ? (input.languagePref ?? 'English') : null,
        // A landed bad copy means the old file sits on disk until quarantined (ADR-062 C-03).
        staleFileAction: 'owner_quarantine',
        status: 'pending',
        actionsTaken: [
          { step: 'requested', at: now.toISOString(), requester: input.requesterId, reason: input.reason },
        ],
        llBookId: request?.llBookId ?? null,
        kapowarrVolumeId: request?.kapowarrVolumeId != null ? Number(request.kapowarrVolumeId) : null,
        bookRequestId: request?.id ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!row) throw new Error('book fix insert returned no row');

    await tx.insert(permissionAudit).values({
      actorId: input.requesterId,
      action: 'request_book_fix',
      detail: {
        fix_id: row.id,
        books_item_id: item.id,
        media_kind: item.mediaKind,
        title: item.title,
        reason: input.reason,
        route,
      },
    });
    return row;
  });
}

/** Append external steps (+ raw sanitized responses) and advance the status — the sole updater. */
export async function recordBookFixAction(input: {
  db?: DbClient;
  fixId: string;
  status?: 'queued' | 'search_triggered' | 'failed' | 'completed';
  actions: Record<string, unknown>[];
  llBookId?: string | null;
  kapowarrVolumeId?: number | null;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  await inTransaction(input.db, async (tx) => {
    const [row] = await tx
      .select({ id: bookFixRequests.id, actionsTaken: bookFixRequests.actionsTaken })
      .from(bookFixRequests)
      .where(eq(bookFixRequests.id, input.fixId))
      .for('update');
    if (!row) throw new NotFoundError(`Book fix ${input.fixId} not found`);
    await tx
      .update(bookFixRequests)
      .set({
        actionsTaken: [...(row.actionsTaken ?? []), ...input.actions],
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.status === 'completed' ? { completedAt: now } : {}),
        ...(input.llBookId !== undefined ? { llBookId: input.llBookId } : {}),
        ...(input.kapowarrVolumeId !== undefined ? { kapowarrVolumeId: input.kapowarrVolumeId } : {}),
        updatedAt: now,
      })
      .where(eq(bookFixRequests.id, row.id));
  });
}

// ---------------------------------------------------------------------------
// The orchestrator (OUTSIDE any tx — the fix-flow discipline) — DESIGN-033 D-04.
// ---------------------------------------------------------------------------

/** The GB resolver seam ({ resolveVolume }) — injected so tests stay offline (ADR-010). */
export interface BookFixGbResolver {
  resolveVolume(input: { isbn?: string | null; title: string; author?: string | null }): Promise<{ volumeId: string } | null>;
}

export interface RunBookFixInput {
  db?: DbClient;
  fix: BookFixRequestRow;
  ll?: LazyLibrarianClientBundle;
  kapowarr?: KapowarrClientBundle;
  /** GB fallback for the LL identity when no request row seeded it (quota-fragile — fail honest). */
  gb?: BookFixGbResolver | null;
  logger?: { info?: (m: string, x?: Record<string, unknown>) => void; error?: (m: string, x?: Record<string, unknown>) => void };
}


/**
 * The fix's item author for the GB resolve (the "Whispers" wrong-book incident, 2026-07-17: a
 * title-only resolve returned a DIFFERENT author's similarly-titled work). Read at execute time
 * from the fix's books_item — no schema change; a missing/tombstoned item degrades to null
 * (the resolve then runs title-only exactly as before).
 */
async function bookFixItemAuthor(db: DbClient | undefined, booksItemId: string): Promise<string | null> {
  const [item] = await resolveDb(db)
    .select({ author: booksItems.author })
    .from(booksItems)
    .where(eq(booksItems.id, booksItemId))
    .limit(1);
  return item?.author ?? null;
}

/**
 * Fire the acquisition-layer re-grab for a created fix. Books/audiobooks: resolve the LL book id
 * (fix row seed → GB lookup fallback) → addBook → queueBook(format) → searchBook(format). Comics:
 * resolve the Kapowarr volume (fix row seed only in v1) → setMonitored → auto_search. Each step's
 * raw response is appended; any failure lands the fix `failed` with the honest error — EXCEPT
 * quota weather (ADR-067 C-05): an open/tripping GB quota breaker lands the fix `queued` for the
 * retryQueuedBookFixes pass instead.
 */
export async function runBookFixRequest(input: RunBookFixInput): Promise<{ status: string }> {
  const fix = input.fix;
  const log = input.logger ?? {};
  const steps: Record<string, unknown>[] = [];
  const stamp = () => new Date().toISOString();

  try {
    if (fix.route === 'kapowarr') {
      if (!input.kapowarr) throw new BookFixUnroutableError('Kapowarr is not configured');
      const volumeId = fix.kapowarrVolumeId;
      if (volumeId == null) {
        throw new BookFixUnroutableError(
          'This comic has no Kapowarr volume yet — request it via Integrations first',
        );
      }
      await input.kapowarr.write.setMonitored(volumeId, true);
      steps.push({ step: 'kapowarr_monitored', at: stamp(), volumeId });
      await input.kapowarr.write.searchVolume(volumeId);
      steps.push({ step: 'kapowarr_auto_search', at: stamp(), volumeId });
      await recordBookFixAction({ db: input.db, fixId: fix.id, status: 'search_triggered', actions: steps });
      return { status: 'search_triggered' };
    }

    // lazylibrarian — books/audiobooks.
    if (!input.ll) throw new BookFixUnroutableError('LazyLibrarian is not configured');
    let llBookId = fix.llBookId;
    if (llBookId == null) {
      if (!input.gb) {
        throw new BookFixUnroutableError(
          'Could not resolve this book against Google Books (no request row to reuse) — try again later',
        );
      }
      // ADR-067 C-05 — the GB fallback rides the shared quota breaker: quota weather QUEUES the
      // fix (the goodreads-sync-hosted retry pass completes it) instead of failing it; a real
      // no-match still fails honestly below.
      const guarded = await guardedGbResolve({
        db: input.db,
        consumer: 'bookfix',
        gb: input.gb,
        query: {
          title: fix.titleSnapshot,
          author: await bookFixItemAuthor(input.db, fix.booksItemId),
        },
      });
      if (guarded.outcome === 'quota_blocked' || guarded.outcome === 'quota_tripped') {
        steps.push({
          step: 'queued',
          at: stamp(),
          reason: 'gb_quota',
          ...(guarded.outcome === 'quota_tripped' ? { kind: guarded.kind } : {}),
          retryAfter: guarded.until.toISOString(),
        });
        log.info?.('book-fix: GB quota exhausted — fix queued for the retry pass', {
          fixId: fix.id,
          retryAfter: guarded.until.toISOString(),
        });
        await recordBookFixAction({ db: input.db, fixId: fix.id, status: 'queued', actions: steps });
        return { status: 'queued' };
      }
      if (guarded.outcome === 'no_match') {
        throw new BookFixUnroutableError(
          'Could not resolve this book against Google Books (no request row to reuse) — try again later',
        );
      }
      llBookId = guarded.volume.volumeId;
      steps.push({ step: 'gb_resolved', at: stamp(), llBookId });
    }
    const format = fix.mediaKind === 'audiobook' ? ('audiobook' as const) : ('ebook' as const);
    // addBook only seats a book LazyLibrarian does not hold (DESIGN-039 D-18; issue #665): on a held book its
    // upsert resets BOTH formats to the new-book status, so a Fix of the eBook would drop the audiobook's state.
    // A failed read reads as "not held", so addBook still runs, as before.
    if ((await readLlHeldSignals(input.ll, llBookId)) === undefined) {
      await input.ll.write.addBook(llBookId);
      steps.push({ step: 'll_add_book', at: stamp(), llBookId });
    }
    await input.ll.write.queueBook(llBookId, format); // MANDATORY — addBook alone lands Skipped.
    steps.push({ step: 'll_queue_book', at: stamp(), llBookId, format });
    await input.ll.write.searchBook(llBookId, format);
    steps.push({ step: 'll_search_book', at: stamp(), llBookId, format });
    await recordBookFixAction({
      db: input.db,
      fixId: fix.id,
      status: 'search_triggered',
      actions: steps,
      llBookId,
    });
    return { status: 'search_triggered' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error?.('book-fix: acquisition step failed', { fixId: fix.id, error: message });
    steps.push({ step: 'failed', at: stamp(), error: message });
    await recordBookFixAction({ db: input.db, fixId: fix.id, status: 'failed', actions: steps });
    return { status: 'failed' };
  }
}

// ---------------------------------------------------------------------------
// The retry pass (ADR-067 C-06 / DESIGN-039 D-05) — completes queued fixes once the quota returns.
// Hosted in the goodreads-sync run (it already holds the GB client + the confined LL bundle).
// ---------------------------------------------------------------------------

/** The per-run queued-fix retry budget (ADR-067 C-06; env-tunable). */
export const BOOK_FIX_RETRY_CAP_PER_RUN = Number(process.env.BOOK_FIX_RETRY_CAP_PER_RUN ?? 10);

export interface RetryQueuedBookFixesReport {
  /** Queued fixes found (pre-cap). */
  queued: number;
  /** Fixes this run actually worked (≤ cap). */
  attempted: number;
  /** Fixes that reached search_triggered. */
  completed: number;
  /** Permanent failures (GB no-match, non-429 errors, LL step errors) — landed `failed` honestly. */
  failed: number;
  /** Fixes left `queued` because the breaker was/went open (no churn — retried next run). */
  skippedQuota: number;
}

const defaultRetryPacer = (index: number): Promise<void> =>
  index === 0 ? Promise.resolve() : new Promise((r) => setTimeout(r, 250));

/**
 * Complete `queued` book fixes: oldest-first (created_at), capped at BOOK_FIX_RETRY_CAP_PER_RUN,
 * breaker-honoring — an OPEN gate skips the whole pass with one log line; a mid-pass
 * blocked/tripped outcome stops it (remaining fixes stay queued, nothing is churned). On a
 * successful resolve the NORMAL ADR-062 chain continues (addBook → queueBook(format) →
 * searchBook(format) → `search_triggered`) with the steps APPENDED to the fix's existing
 * actions_taken trail. Permanent failures (a GB no-match, a non-429 resolve error, an LL step
 * error) land `failed` honestly — `queued` is for quota weather only. Paced (250ms politeness).
 */
export async function retryQueuedBookFixes(input: {
  db?: DbClient;
  ll?: LazyLibrarianClientBundle;
  gb?: BookFixGbResolver | null;
  cap?: number;
  /**
   * DESIGN-039 D-24 — the daily GB CALL BUDGET meter (consumer 'bookfix'). Present ⇒ each resolve's GB
   * legs are persisted to gb_call_budget for a complete daily accounting; the retry pass is METERED
   * but never budget-blocked (completing a user's queued Fix rides the reserved headroom). Absent ⇒ no
   * metering (tests / degraded) — pre-budget behaviour.
   */
  meter?: GbCallMeter;
  now?: Date;
  logger?: { info?: (m: string, x?: Record<string, unknown>) => void; error?: (m: string, x?: Record<string, unknown>) => void };
  pacer?: (index: number) => Promise<void>;
}): Promise<RetryQueuedBookFixesReport> {
  const cap = input.cap ?? BOOK_FIX_RETRY_CAP_PER_RUN;
  const log = input.logger ?? {};
  const pace = input.pacer ?? defaultRetryPacer;
  const report: RetryQueuedBookFixesReport = {
    queued: 0,
    attempted: 0,
    completed: 0,
    failed: 0,
    skippedQuota: 0,
  };

  const queued = await resolveDb(input.db)
    .select()
    .from(bookFixRequests)
    .where(eq(bookFixRequests.status, 'queued'))
    .orderBy(asc(bookFixRequests.createdAt), asc(bookFixRequests.id));
  report.queued = queued.length;
  if (queued.length === 0) return report;

  if (!input.ll || !input.gb) {
    log.info?.('book-fix retry: LL/GB not configured — queued fixes wait for the next run', {
      queued: queued.length,
    });
    report.skippedQuota = queued.length;
    return report;
  }

  // Honor the breaker up front (one line, zero churn). An EXPIRED window peeks closed — the first
  // guardedGbResolve below is then the half-open probe.
  const gate = await peekGbQuotaGate({ db: input.db, ...(input.now ? { now: input.now } : {}) });
  if (gate.open) {
    log.info?.('book-fix retry: GB quota exhausted — pass skipped this run', {
      queued: queued.length,
      until: gate.until?.toISOString(),
    });
    report.skippedQuota = queued.length;
    return report;
  }

  const worklist = queued.slice(0, cap);
  for (let i = 0; i < worklist.length; i += 1) {
    const fix = worklist[i]!;
    await pace(i);
    report.attempted += 1;
    const steps: Record<string, unknown>[] = [];
    const stamp = () => new Date().toISOString();
    try {
      let llBookId = fix.llBookId;
      if (llBookId == null) {
        const before = input.meter?.taken() ?? 0;
        const guarded = await guardedGbResolve({
          db: input.db,
          consumer: 'bookfix',
          gb: input.gb,
          query: {
            title: fix.titleSnapshot,
            author: await bookFixItemAuthor(input.db, fix.booksItemId),
          },
        });
        // D-24 — persist the GB legs this resolve spent to the 'bookfix' slice (metered, not blocked).
        if (input.meter) {
          await recordGbCalls({
            db: input.db,
            consumer: 'bookfix',
            count: (input.meter.taken() ?? 0) - before,
            ...(input.now ? { now: input.now } : {}),
          });
        }
        if (guarded.outcome === 'quota_blocked' || guarded.outcome === 'quota_tripped') {
          // Quota weather again — stop the pass; everything not yet worked stays queued unchanged.
          report.attempted -= 1;
          report.skippedQuota = queued.length - report.completed - report.failed;
          log.info?.('book-fix retry: GB quota tripped mid-pass — remaining fixes stay queued', {
            retryAfter: guarded.until.toISOString(),
          });
          return report;
        }
        if (guarded.outcome === 'no_match') {
          throw new BookFixUnroutableError(
            'Could not resolve this book against Google Books (no request row to reuse)',
          );
        }
        llBookId = guarded.volume.volumeId;
        steps.push({ step: 'gb_resolved', at: stamp(), llBookId, via: 'retry_pass' });
      }
      const format = fix.mediaKind === 'audiobook' ? ('audiobook' as const) : ('ebook' as const);
      // addBook only seats a book LazyLibrarian does not hold (see the first-attempt path above).
      if ((await readLlHeldSignals(input.ll, llBookId)) === undefined) {
        await input.ll.write.addBook(llBookId);
        steps.push({ step: 'll_add_book', at: stamp(), llBookId });
      }
      await input.ll.write.queueBook(llBookId, format); // MANDATORY — addBook alone lands Skipped.
      steps.push({ step: 'll_queue_book', at: stamp(), llBookId, format });
      await input.ll.write.searchBook(llBookId, format);
      steps.push({ step: 'll_search_book', at: stamp(), llBookId, format });
      await recordBookFixAction({
        db: input.db,
        fixId: fix.id,
        status: 'search_triggered',
        actions: steps,
        llBookId,
      });
      report.completed += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error?.('book-fix retry: permanent failure — fix failed honestly', {
        fixId: fix.id,
        error: message,
      });
      steps.push({ step: 'failed', at: stamp(), error: message, via: 'retry_pass' });
      await recordBookFixAction({ db: input.db, fixId: fix.id, status: 'failed', actions: steps });
      report.failed += 1;
    }
  }
  return report;
}

// ---------------------------------------------------------------------------
// Reads.
// ---------------------------------------------------------------------------

/** A user's fixes newest-first (parity with fix.myFixes). */
export async function listBookFixes(input: {
  db?: DbClient;
  requesterId?: string;
  limit?: number;
}): Promise<BookFixRequestRow[]> {
  const db = resolveDb(input.db);
  const base = db.select().from(bookFixRequests);
  const rows = await (input.requesterId !== undefined
    ? base.where(eq(bookFixRequests.requesterId, input.requesterId))
    : base
  )
    .orderBy(sql`${bookFixRequests.createdAt} DESC`)
    .limit(input.limit ?? 50);
  return rows;
}

/** One fix row (progress joins live Activity state in the API layer). */
export async function getBookFix(input: { db?: DbClient; fixId: string }): Promise<BookFixRequestRow | null> {
  const [row] = await resolveDb(input.db)
    .select()
    .from(bookFixRequests)
    .where(eq(bookFixRequests.id, input.fixId))
    .limit(1);
  return row ?? null;
}
