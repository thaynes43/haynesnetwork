// DESIGN-055 D-16 (OpenProject #1615) — the words of a Fix Run's ticket. Everyone with the Helpdesk reads tickets, so a ticket says what
// happened to the episode and what staff can do, and nothing else: no path, no release, no spare episode, no id and no name of a program behind
// this app. All of that is in the run's report, which only /admin/fixes and staff's tool show (`EpisodeFixReport.body`).
import type { EpisodeFixFinalState } from '@hnet/db';

const DETAILS = 'The details are on the Fixes page for admins.';
const COPY_IS_THERE = 'The current copy is still there.';
const COPY_IS_THERE_FOR_NOW = 'The current copy is still there for now, but another download of this episode is waiting and will probably replace it. Nobody has checked that one.';
const COPY_IS_THERE_AS_FAR_AS_KNOWN = 'The current copy is still there. Whether another download may still replace it could not be told.';
const HANDS_OFF = 'Please change nothing about this episode until then.';
const text = (...parts: Array<string | false>) => parts.filter(Boolean).join(' ');

/** What was wrong, where it helps the person who looks for a better copy and may be said here. Every other cause is in the report only. */
const WHAT_WAS_WRONG: Readonly<Record<string, string>> = {
  another_show_of_the_same_name: 'It is far too long for this show, and as long as the same episode of another show with the same name. So it is very likely that show.',
  dolby_vision_only: 'Its picture is in Dolby Vision only, so many screens show it in green and purple, or not at all.',
  much_longer_than_the_others: 'It is far longer than usual for this show. It may hold another show of the same name or several episodes, or be fine and only long.',
};
/** Nearly every file of the show is another show's. Nobody should look for a copy of one episode. */
const WRONG_SHOW = 'Nearly all episodes of this show are another show, not only this one.';
const PUT_SHOW_RIGHT = 'Another copy of one episode would not help. An admin has to put the whole show right.';
/** Whoever looks for a copy should know that the first ones to turn up may be no use. */
const OTHER_LANGUAGE = 'At least one other copy was no use, because it does not have the language this episode needs.';
/** Another copy was as far too long as the file, so nobody should take a shorter one before the file was looked at. */
const MAY_BE_FINE =
  'It is far longer than usual for this show, and so was another copy that Fix tried. So it may be fine and only long. Someone should play it first. If it is the right episode, leave it as it is. Only if it is not, look for a better copy. While this ticket is open, Fix is not offered on this episode.';

/**
 * A run that has ended and that staff should read about. `settled`: they only hear the end of one they were told about while it was open.
 * `held`: the file still has its Keep Mark. `copies`: how many were tried. `hasFile` undefined: nobody could look.
 * `cause`: of the diagnosis. `longAfterAll`: it stopped because another copy was far too long as well.
 * `otherLanguage`: at least one copy was left out or turned away for its language.
 * `otherWaits`: another download of the episode is on its way, and nothing keeps it off the file any more. `unread`: there may be one.
 */
export function fixEndTicket(o: { state: EpisodeFixFinalState; settled: boolean; copies: number; downloaded: boolean; hasFile?: boolean; unchecked: boolean; oldInDoubt: boolean; held: boolean; cause?: string; longAfterAll?: boolean; otherLanguage?: boolean; otherWaits?: boolean | 'unread' }): string {
  const over = o.settled ? '. Nothing is left to do.' : ', and something about it still needs a person.';
  const what: Record<EpisodeFixFinalState, string> = {
    completed: `Fix put a new copy of this episode in place${over}`,
    stopped: `This Fix was stopped${over}`,
    not_fixed: text(
      o.copies > 1
        ? `Fix tried ${o.copies} other copies of this episode, and none of them could be used.`
        : o.copies === 1
          ? 'Fix tried another copy of this episode, and it could not be used.'
          : o.downloaded
            ? 'Fix could not get another copy of this episode.'
            : 'Fix could not repair this episode, and nothing was downloaded.',
      o.hasFile === true ? (o.otherWaits === 'unread' ? COPY_IS_THERE_AS_FAR_AS_KNOWN : o.otherWaits ? COPY_IS_THERE_FOR_NOW : COPY_IS_THERE) : o.hasFile === false && 'The episode has no copy right now.',
      ...(o.longAfterAll && o.hasFile === true
        ? [MAY_BE_FINE]
        : o.cause === 'show_filed_wrong'
          ? [WRONG_SHOW, PUT_SHOW_RIGHT]
          : [o.hasFile === true && o.cause !== undefined && (WHAT_WAS_WRONG[o.cause] ?? false), o.otherLanguage === true && OTHER_LANGUAGE, 'Someone has to look for a better copy, or clear what was in the way.']),
    ),
    superseded: o.unchecked
      ? 'A new copy came onto this episode before Fix could check it, and the old one is no longer in use. Someone should play it to see whether it is right.'
      : o.hasFile === false
        ? 'The file of this episode went away while Fix was working, so Fix stopped. Someone should find out where it went.'
        : 'The file of this episode was changed by something else while Fix was working, so Fix stopped. Someone should check that it is right.',
    needs_staff: `Fix stopped half way, and a person has to finish it. ${HANDS_OFF}`,
  };
  return text(what[o.state], o.oldInDoubt && o.state !== 'needs_staff' && 'It is not certain where the old copy is.', o.held && o.state !== 'needs_staff' && 'No new copy can come onto this episode by itself until an admin lets it go.', DETAILS);
}

/** A run that is past its end and still open. */
export const fixOverdueTicket = (o: { swapping: boolean; bare?: 'none' | 'unknown' | null }): string =>
  text(
    o.bare
      ? `${o.bare === 'none' ? 'This episode has no file just now, because this Fix stopped half way while it swapped the new copy in.' : 'This Fix stopped while it swapped the new copy in, and it cannot see just now whether the episode has a file.'} It goes on by itself for two days. Someone should look whether the library's disk can be reached.`
      : 'This Fix should have ended by now, and it is still open. It goes on by itself once it can. Someone should look at what holds it up.',
    o.swapping && HANDS_OFF,
    DETAILS,
  );

/** A run that waited for its turn until its time was up. */
export const fixNeverBeganTicket = (o: { hasFile?: boolean }): string =>
  text('This Fix never began, because another Fix of the same show was not done for a whole day.', o.hasFile === true && COPY_IS_THERE, 'Someone should look at that other one. After it, Fix can be pressed again.', DETAILS);

/** What keeps Fix from an episode or its show, each for the Helpdesk. */
export const FIX_HURDLES = {
  downloads: "The app cannot follow this show's downloads, so it could not check a new copy before it replaces the old one.",
  no_place: 'Fix checks a new copy before it replaces the old one, and this show has no room for that.',
  no_place_here: 'Fix checks a new copy before it replaces the old one, and there is no room for that with this episode.',
  show_setting: 'A setting of this show would not keep the current copy safe while Fix works.',
  wrong_show: WRONG_SHOW,
  file: "The app does not know enough about this episode's file to replace it safely.",
} as const;
export type FixHurdle = keyof typeof FIX_HURDLES;

/** A press that was refused, with nothing downloaded. */
export const fixRefusedTicket = (o: { about: 'show' | 'episode'; hurdle: FixHurdle }): string =>
  [
    text(`Someone pressed Fix on this episode, and Fix cannot repair ${o.about === 'show' ? 'this show' : 'it'} by itself.`, FIX_HURDLES[o.hurdle], 'Nothing was downloaded or changed.'),
    text(o.hurdle === 'wrong_show' ? PUT_SHOW_RIGHT : 'Someone has to look for a better copy, or clear what is in the way.', DETAILS),
    `While this ticket is open, Fix is not offered on ${o.about === 'show' ? 'this show' : 'this episode'}. Close it once the cause is gone.`,
  ].join('\n\n');

/** One notice for everybody: a setting keeps Fix from working. */
export const FIX_NOTICE_TITLE = 'Fix cannot work because of a setting';
export const fixNoticeTicket = (): string =>
  [
    'Someone pressed Fix on an episode, and a setting outside this app keeps Fix from working safely. Nothing was downloaded or changed. Until the setting is changed, people read that Fix is not available right now.',
    'The Fixes page for admins names the setting. Fix works again by itself once it is changed, and then this ticket can be closed.',
  ].join('\n\n');

/** What "Try again later" can stand for, each for the Helpdesk. */
export const FIX_LATER_CAUSES = {
  busy: 'Fix checks a new copy in a free place of this show first, and a download or another request has been using it.',
  airs: 'Fix checks a new copy in a free place of this show first, and the only one belongs to an episode that airs about now.',
  staging: 'This show has no free place where Fix could check a new copy, and the one that is kept for such shows cannot be used right now. An earlier Fix may have left something there.',
  asked_for: 'Somebody may still be waiting for more of this show, and Fix could make it look as if that had arrived. So it has to wait until the request is done.',
} as const;
export type FixLaterCause = keyof typeof FIX_LATER_CAUSES;
export const FIX_LATER_TITLE = 'Fix has had to wait for more than a day';
/** The show has been answered with "Try again later" for a whole day. Fix is offered there as before. */
export const fixLaterTicket = (cause: FixLaterCause): string =>
  [
    text('People press Fix on this show and are asked to try again later, and that has been so for more than a day.', FIX_LATER_CAUSES[cause], 'Nothing was downloaded or changed.'),
    text('Someone should look at what is in the way.', DETAILS, 'Fix works again by itself once it is gone, and then this ticket can be closed.'),
  ].join('\n\n');
