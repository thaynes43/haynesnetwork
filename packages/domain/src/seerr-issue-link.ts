// ADR-111 C-03 / DESIGN-055 D-10 (PLAN-077 P7) — the link from a Repair Request or a Fix to the Seerr issue it answers.
// Its own small module (no client, no setting) so the repair and Fix writers can read it inside their transactions.
import { seerrIssues, type DbClient } from '@hnet/db';
import { and, eq, isNull } from 'drizzle-orm';
import { resolveDb } from './db-client';

/**
 * What the repair is about, where one press starts it (DESIGN-055 D-16). An issue fits when it names this episode, or no episode and no
 * season at all, and has one of `types`. Absent: any issue of the title, as the guide that asks its own questions has it.
 */
export interface SeerrIssueAbout {
  /** The episodes of the file. */
  episodeIds: readonly number[];
  /** "S02E06", for an issue whose episode the mirror could not find in the library. */
  code: string | null;
  types?: readonly number[];
}

/**
 * PLAN-077 P7 — the Seerr issue a new Repair Request or Fix may name: only an open, mirrored issue on the SAME title
 * (the guide was opened from that report), and with `about` only one that fits it. Anything else links nothing (null), and the repair itself goes ahead: the
 * link only lets the bridge resolve the issue later. Read inside the writer's transaction.
 */
export async function seerrIssueLinkFor(
  exec: DbClient | undefined,
  input: { seerrIssueId: number | null | undefined; mediaItemId: string; about?: SeerrIssueAbout },
): Promise<number | null> {
  const id = input.seerrIssueId;
  if (id === null || id === undefined || !Number.isSafeInteger(id) || id <= 0) return null;
  const [row] = await resolveDb(exec)
    .select({ id: seerrIssues.seerrIssueId, type: seerrIssues.issueType, season: seerrIssues.problemSeason, episode: seerrIssues.problemEpisode, childId: seerrIssues.targetChildId })
    .from(seerrIssues)
    .where(
      and(
        eq(seerrIssues.seerrIssueId, id),
        eq(seerrIssues.mediaItemId, input.mediaItemId),
        eq(seerrIssues.status, 'open'),
        isNull(seerrIssues.removedAt),
      ),
    );
  if (!row) return null;
  const { about } = input;
  if (about) {
    const code = about.code?.match(/^S(\d+)E(\d+)\b/i);
    const here = row.episode > 0 && (row.childId !== null ? about.episodeIds.includes(row.childId) : code != null && Number(code[1]) === row.season && Number(code[2]) === row.episode);
    const whole = row.season <= 0 && row.episode <= 0;
    if (!(here || whole) || (about.types && !about.types.includes(row.type))) return null;
  }
  return row.id;
}
