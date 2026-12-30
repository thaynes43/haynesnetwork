// ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) — the pure rules of the one-press Fix on a title's page: which run an
// episode's row shows, when its buttons come back, what its line says after a reload, which other actions its "More" menu
// has, and which Seerr report an action answers. Every word about a run comes from the server (`fix.onePressStatus`), which
// says no more than it knows. The component is app/(app)/library/[id]/one-press-fix.tsx.
import type { MediaActionType } from '@hnet/ui';
import type { RouterOutputs } from './trpc-client';
import type { GuideRemedies } from './repair-guide';
import type { GuideEntryIssue } from './seerr-issues';

export type OnePressStatus = RouterOutputs['fix']['onePressStatus'];
export type OnePressRun = OnePressStatus['runs'][number];
export type OnePressResult = RouterOutputs['fix']['onePressStart'];

/** How often a page with a run that is still at work asks for news. */
export const ONE_PRESS_POLL_MS = 5_000;

export const runOf = (status: OnePressStatus | undefined, episodeId: number): OnePressRun | null =>
  status?.runs.find((r) => r.episodeIds.includes(episodeId)) ?? null;

/** The run that keeps a missing episode out of every search just now. */
export const runKeepingBack = (status: OnePressStatus | undefined, episodeId: number): OnePressRun | null =>
  status?.runs.find((r) => r.open && r.alsoHeld.includes(episodeId)) ?? null;

/**
 * The run whose chip stands where the buttons are: one at work, and one that ended while the page was open until the person
 * has read how. `quiet`: the runs that had ended when the page came, and those that were read since.
 */
export function chipRun(status: OnePressStatus | undefined, episodeId: number, quiet: ReadonlySet<string>): OnePressRun | null {
  const run = runOf(status, episodeId);
  return run !== null && (run.open || !quiet.has(run.runId)) ? run : null;
}

/** Fix would only be refused: the title or this episode is with staff, or Fix is off or used up for now. */
export const fixIsOffered = (status: OnePressStatus | undefined, episodeId: number): boolean =>
  status?.on === true && status.blocked === null && !status.forStaff.includes(episodeId);

const ONLY_STAFF = 'Only a person can help with this one now, so Fix is not here. Use Report a problem if there is more to say.';

/** The lines under the rows, as they are when the page comes; they are not added to later (hard rule 9). */
export function rowNotes(status: OnePressStatus): Map<number, { runId: string | null; text: string }> {
  const notes = new Map<number, { runId: string | null; text: string }>();
  for (const id of status.forStaff) notes.set(id, { runId: null, text: ONLY_STAFF });
  for (const run of status.runs) {
    if (run.open) continue;
    const staff = run.episodeIds.some((id) => status.forStaff.includes(id));
    for (const id of run.episodeIds) notes.set(id, { runId: run.runId, text: staff ? `${run.text} ${ONLY_STAFF}` : run.text });
  }
  return notes;
}

/** What the "More" menu of an episode with a file has. A remedy that staff have switched off is not in it. */
export function episodeMoreActions(o: { remedies: GuideRemedies | undefined; remapOn: boolean; movable: boolean }): MediaActionType[] {
  return [
    ...(o.remedies?.playback_triage ? (['playbackHelp'] as const) : []),
    ...(o.remedies?.language_check ? (['audioLanguage'] as const) : []),
    'findSubtitles',
    ...(o.remapOn && o.movable ? (['moveEpisode'] as const) : []),
    'reportProblem',
  ];
}

/**
 * The Seerr report that an action on an episode answers: an open one about exactly this episode, or the report the person
 * came with when it names no episode or season. The other reports of the title stay as they are.
 */
export function reportFor(
  reports: ReadonlyArray<GuideEntryIssue & { seerrIssueId: number; status: 'open' | 'resolved' }>,
  arrivedId: number | null,
  episode: { arrChildId: number; seasonNumber: number | null; episodeNumber: number | null },
): number | null {
  const about = (r: GuideEntryIssue) =>
    r.problemEpisode > 0 &&
    (r.targetChildId !== null ? r.targetChildId === episode.arrChildId : r.problemSeason === episode.seasonNumber && r.problemEpisode === episode.episodeNumber);
  const arrived = reports.find((r) => r.seerrIssueId === arrivedId);
  if (arrived && (about(arrived) || arrived.problemSeason <= 0)) return arrived.seerrIssueId;
  return reports.find((r) => r.status === 'open' && about(r))?.seerrIssueId ?? null;
}
