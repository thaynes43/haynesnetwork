// ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) — WHAT KEPT A PRESS OF FIX FROM STARTING and leaves no Fix Request behind: a setting,
// and what "Try again later" stands for. Each is an audit row (`one_press_fix_obstacle`), and the ticket about it is saved in the same transaction.
//
// Why the audit log and not a table of its own: it is one fact and one ticket for each show and cause, nothing works on it, and a ticket has to
// be found again by what it is about and not by its title. The Ledger would not do, because every member reads that.
import { episodeFixRuns, mediaItems, permissionAudit, tickets, type DbClient } from '@hnet/db';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { inTransaction, resolveDb } from './db-client';
import { consoleDomainLogger } from './domain-logger';
import { FIX_LATER_TITLE, FIX_NOTICE_TITLE, fixLaterTicket, fixNoticeTicket, type FixLaterCause } from './episode-fix-ticket';
import { createTicket } from './tickets';

/** "Try again later" for this long, and staff hear of it. */
export const ONE_PRESS_LATER_TICKET_MS = 24 * 60 * 60_000;
/** So long without the answer, and the next one is about something new. People do not press every day. */
const FORGOTTEN_MS = 7 * 24 * 60 * 60_000;
/** An answer is saved again after this long, so that `FORGOTTEN_MS` can be told. Every answer is in the log. */
const SAVED_AGAIN_MS = 12 * 60 * 60_000;

const ACTION = 'one_press_fix_obstacle' as const;
const OPEN = ['open', 'in_progress'] as const;
interface Obstacle {
  cause: FixLaterCause | 'setting';
  /** Null: it is about every show. */
  mediaItemId: string | null;
  /** Since when it is there, as far as presses can tell. */
  first: string;
  /** For staff, in their terms: a setting's name, a request's number. */
  why: string;
  ticketId: string | null;
}
const cause = sql<string>`${permissionAudit.detail}->>'cause'`;
const ticketIs = sql`${tickets.id}::text = ${permissionAudit.detail}->>'ticketId'`;

/** The open ticket about a setting. */
export async function openSettingNotice(db: DbClient): Promise<string | null> {
  const [row] = await db
    .select({ id: tickets.id })
    .from(permissionAudit)
    .innerJoin(tickets, ticketIs)
    .where(and(eq(permissionAudit.action, ACTION), eq(cause, 'setting'), inArray(tickets.status, [...OPEN])))
    .limit(1);
  return row?.id ?? null;
}

interface Met {
  db?: DbClient;
  requesterId: string;
  why: string;
  now?: Date;
}

/** One notice for everybody, however many people press on however many shows. */
export async function tellOfASetting(input: Met): Promise<void> {
  const now = input.now ?? new Date();
  const told = await inTransaction(input.db, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('one_press_fix'), hashtext('notice'))`);
    if ((await openSettingNotice(tx)) !== null) return false;
    const ticket = await createTicket({ db: tx, authorId: input.requesterId, title: FIX_NOTICE_TITLE, body: fixNoticeTicket(), category: 'other', now: input.now });
    const detail: Obstacle = { cause: 'setting', mediaItemId: null, first: now.toISOString(), why: input.why, ticketId: ticket.id };
    await tx.insert(permissionAudit).values({ actorId: input.requesterId, action: ACTION, detail, createdAt: now });
    return true;
  });
  if (told) consoleDomainLogger.warn('[one-press-fix] a setting keeps Fix from working', { why: input.why });
}

/**
 * "Try again later" was the answer. When it still is after 24 hours, for the same show and the same cause, staff get one ticket about it. It
 * counts from anew once a press on the show got past it, or when nobody met it for a week.
 */
export async function noteTryLater(input: Met & { mediaItemId: string; cause: FixLaterCause }): Promise<void> {
  const now = input.now ?? new Date();
  const said = await inTransaction(input.db, async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('one_press_fix'), hashtext(${input.mediaItemId}))`);
    const rows = await tx
      .select({ detail: permissionAudit.detail, at: permissionAudit.createdAt })
      .from(permissionAudit)
      .where(and(eq(permissionAudit.action, ACTION), eq(cause, input.cause), sql`${permissionAudit.detail}->>'mediaItemId' = ${input.mediaItemId}`, gte(permissionAudit.createdAt, new Date(now.getTime() - FORGOTTEN_MS))))
      .orderBy(desc(permissionAudit.createdAt), desc(permissionAudit.id));
    const last = rows[0];
    const [past] = last ? await tx.select({ id: episodeFixRuns.id }).from(episodeFixRuns).where(and(eq(episodeFixRuns.mediaItemId, input.mediaItemId), gte(episodeFixRuns.createdAt, last.at))).limit(1) : [];
    const before = last && !past ? (last.detail as unknown as Obstacle) : null;
    const first = before?.first ?? now.toISOString();
    let ticketId = before?.ticketId ?? null;
    const due = ticketId === null && now.getTime() - Date.parse(first) >= ONE_PRESS_LATER_TICKET_MS;
    if (due) {
      const [show] = await tx.select({ title: mediaItems.title }).from(mediaItems).where(eq(mediaItems.id, input.mediaItemId));
      ticketId = (await createTicket({ db: tx, authorId: input.requesterId, title: `${FIX_LATER_TITLE}: ${show?.title ?? 'a show'}`.slice(0, 200), body: fixLaterTicket(input.cause), category: 'other', mediaItemId: input.mediaItemId, now: input.now })).id;
    }
    if (before === null || due || now.getTime() - last!.at.getTime() >= SAVED_AGAIN_MS) {
      const detail: Obstacle = { cause: input.cause, mediaItemId: input.mediaItemId, first, why: input.why, ticketId };
      await tx.insert(permissionAudit).values({ actorId: input.requesterId, action: ACTION, detail, createdAt: now });
    }
    return { first, ticketId };
  });
  consoleDomainLogger.warn('[one-press-fix] "try again later" was the answer', { mediaItemId: input.mediaItemId, cause: input.cause, why: input.why, since: said.first, ticketId: said.ticketId });
}

/** The shows that "Try again later" was said about for more than a day, for the admins' Fixes page: what is in the way, while the ticket is open. */
export async function listTryLater(db?: DbClient): Promise<Array<{ mediaItemId: string; title: string; why: string; since: string; ticketId: string }>> {
  const rows = await resolveDb(db)
    .select({ detail: permissionAudit.detail, title: mediaItems.title, mediaItemId: mediaItems.id, ticketId: tickets.id })
    .from(permissionAudit)
    .innerJoin(tickets, ticketIs)
    .innerJoin(mediaItems, eq(mediaItems.id, tickets.mediaItemId))
    .where(and(eq(permissionAudit.action, ACTION), inArray(tickets.status, [...OPEN])))
    .orderBy(desc(permissionAudit.createdAt), desc(permissionAudit.id));
  // The newest row of a ticket has what stood in the way last.
  const seen = new Set<string>();
  return rows.flatMap((r) => {
    if (seen.has(r.ticketId)) return [];
    seen.add(r.ticketId);
    const { why, first } = r.detail as unknown as Obstacle;
    return [{ mediaItemId: r.mediaItemId, title: r.title, why, since: first, ticketId: r.ticketId }];
  });
}
