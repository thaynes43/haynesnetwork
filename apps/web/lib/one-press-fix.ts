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

/**
 * How long until the page asks again. Also while the dialog waits for a run that the last answer did not have yet: that answer can be older than
 * the press, or have failed, and nothing else would ever ask again.
 */
export function onePressPollMs(status: OnePressStatus | undefined, waitsFor: string | null): number | false {
  if (status?.runs.some((r) => r.open)) return ONE_PRESS_POLL_MS;
  return waitsFor !== null && status?.on !== false && !status?.runs.some((r) => r.runId === waitsFor) ? ONE_PRESS_POLL_MS : false;
}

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

/** `again`: the end of the line that tells the person to press Fix again. It turns invisible once Fix is gone from the row. */
export interface OnePressRowNote {
  runId: string | null;
  text: string;
  again: string | null;
}

/** The lines under the rows, as they are when the page comes; they are not added to later (hard rule 9). */
export function rowNotes(status: OnePressStatus): Map<number, OnePressRowNote> {
  const notes = new Map<number, OnePressRowNote>();
  for (const id of status.forStaff) notes.set(id, { runId: null, text: ONLY_STAFF, again: null });
  for (const run of status.runs) {
    if (run.open) continue;
    const staff = run.episodeIds.some((id) => status.forStaff.includes(id));
    for (const id of run.episodeIds) notes.set(id, { runId: run.runId, text: staff ? `${run.text} ${ONLY_STAFF}` : run.text, again: staff ? null : run.again });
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

/** Seerr's issue types that an action can settle: 1 video, 2 audio, 3 subtitles, 4 other. */
const SETTLES: Partial<Record<MediaActionType, ReadonlySet<number>>> = { audioLanguage: new Set([2]), findSubtitles: new Set([3]) };
const THE_FILE: ReadonlySet<number> = new Set([1, 4]);

/** What a report about one episode with a file opens: the action that its type names. Null: Fix. */
export const namedForReport = (issueType: number, remedies: GuideRemedies | undefined): 'audioLanguage' | 'findSubtitles' | null =>
  issueType === 3 ? 'findSubtitles' : issueType === 2 && remedies?.language_check ? 'audioLanguage' : null;

/**
 * The Seerr report that an action on an episode answers, and that is closed when the action is done: an open one about exactly this episode
 * and about what the action can settle, or the report the person came with when it names no episode or season. A Fix that nobody came to from
 * a report about the sound or the subtitles leaves that report alone: the new copy may have neither. The other reports stay as they are.
 */
export function reportFor(
  reports: ReadonlyArray<GuideEntryIssue & { seerrIssueId: number; status: 'open' | 'resolved' }>,
  arrivedId: number | null,
  episode: { arrChildId: number; seasonNumber: number | null; episodeNumber: number | null },
  action: MediaActionType,
): number | null {
  const settles = (r: GuideEntryIssue) => (SETTLES[action] ?? THE_FILE).has(r.issueType);
  const about = (r: GuideEntryIssue) =>
    r.problemEpisode > 0 &&
    (r.targetChildId !== null ? r.targetChildId === episode.arrChildId : r.problemSeason === episode.seasonNumber && r.problemEpisode === episode.episodeNumber);
  const arrived = reports.find((r) => r.seerrIssueId === arrivedId);
  if (arrived && (action === 'fix' || settles(arrived)) && (about(arrived) || arrived.problemSeason <= 0)) return arrived.seerrIssueId;
  return reports.find((r) => r.status === 'open' && settles(r) && about(r))?.seerrIssueId ?? null;
}
