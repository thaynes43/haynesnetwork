// ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) — what an episode's row shows: its buttons, the chip of its Fix, the
// line after a reload, the "More" menu, and which Seerr report an action answers.
import { fixRunLine } from '../media';
import { describe, expect, it } from 'vitest';
import type { GuideRemedies } from '../repair-guide';
import { chipRun, episodeMoreActions, fixIsOffered, namedForReport, onePressPollMs, reportFor, rowNotes, runKeepingBack, type OnePressRun, type OnePressStatus } from '../one-press-fix';

const run = (o: Partial<OnePressRun>): OnePressRun => ({
  runId: 'r1',
  fixRequestId: 'f1',
  episodeIds: [3],
  alsoHeld: [],
  still: false,
  label: 'S01E03',
  phase: 'looking',
  look: 'searching',
  chip: 'Looking',
  text: 'Looking for a better copy.',
  again: null,
  percent: null,
  open: true,
  canStop: true,
  startedAt: '2026-12-30T10:00:00.000Z',
  endedAt: null,
  ...o,
});
const ended = (o: Partial<OnePressRun> = {}) => run({ open: false, canStop: false, phase: 'completed', chip: 'Replaced', text: 'Replaced.', again: 'Press Fix again if it is wrong.', ...o });
const status = (o: Partial<OnePressStatus> = {}): OnePressStatus => ({ on: true, blocked: null, forStaff: [], runs: [], ...o });
const NOTHING_READ: ReadonlySet<string> = new Set();

describe('the chip in place of the buttons', () => {
  it('is there while the Fix is at work, on every episode of its file', () => {
    const s = status({ runs: [run({ episodeIds: [3, 4] })] });
    expect(chipRun(s, 3, NOTHING_READ)?.runId).toBe('r1');
    expect(chipRun(s, 4, NOTHING_READ)?.runId).toBe('r1');
    expect(chipRun(s, 5, NOTHING_READ)).toBeNull();
    // A run that is at work is never put away.
    expect(chipRun(s, 3, new Set(['r1']))?.runId).toBe('r1');
  });

  it('stays after the end until the person has read how, and is not there when it ended before the page came', () => {
    const s = status({ runs: [ended()] });
    expect(chipRun(s, 3, NOTHING_READ)?.runId).toBe('r1');
    expect(chipRun(s, 3, new Set(['r1']))).toBeNull();
  });

  it('nothing is known before the first answer', () => {
    expect(chipRun(undefined, 3, NOTHING_READ)).toBeNull();
    expect(fixIsOffered(undefined, 3)).toBe(false);
  });
});

describe('Fix', () => {
  it('is offered, except where it could only be refused', () => {
    expect(fixIsOffered(status(), 3)).toBe(true);
    // An ordinary "not fixed" leaves it: a later press may find another copy.
    expect(fixIsOffered(status({ runs: [ended({ phase: 'not_fixed' })] }), 3)).toBe(true);
    expect(fixIsOffered(status({ forStaff: [3] }), 3)).toBe(false);
    expect(fixIsOffered(status({ forStaff: [3] }), 4)).toBe(true);
    expect(fixIsOffered(status({ blocked: { why: 'off', text: 'Not now.' } }), 3)).toBe(false);
    expect(fixIsOffered(status({ on: false }), 3)).toBe(false);
  });
});

describe('the line after a reload', () => {
  it('says how the last Fix ended, and nothing about one that is at work', () => {
    const notes = rowNotes(status({ runs: [run({ runId: 'open', episodeIds: [1] }), ended({ runId: 'done', episodeIds: [3, 4] })] }));
    expect([...notes.keys()]).toEqual([3, 4]);
    expect(notes.get(3)).toEqual({ runId: 'done', text: 'Replaced.', again: 'Press Fix again if it is wrong.' });
  });

  it('never asks for another press where only staff can help', () => {
    expect(rowNotes(status({ forStaff: [3], runs: [ended()] })).get(3)!.again).toBeNull();
  });

  it('says why there is no Fix where only staff can help', () => {
    const notes = rowNotes(status({ forStaff: [3, 9], runs: [ended({ phase: 'needs_staff', text: 'This one needs a person to finish it.' })] }));
    expect(notes.get(3)!.text).toMatch(/^This one needs a person to finish it\. Only a person can help .*Report a problem/);
    expect(notes.get(9)!.text).toMatch(/^Only a person can help/);
  });
});

describe('the page asks again', () => {
  it('while a Fix is at work, and not when all is done', () => {
    expect(onePressPollMs(status({ runs: [ended(), run({ runId: 'r2' })] }), null)).toBe(5_000);
    expect(onePressPollMs(status({ runs: [ended()] }), null)).toBe(false);
    expect(onePressPollMs(undefined, null)).toBe(false);
  });

  it('while the dialog waits for a run that the last answer did not have, or that never came', () => {
    expect(onePressPollMs(status(), 'r9')).toBe(5_000);
    expect(onePressPollMs(undefined, 'r9')).toBe(5_000);
    expect(onePressPollMs(status({ runs: [ended({ runId: 'r9' })] }), 'r9')).toBe(false);
    // Switched off meanwhile: no answer will ever have it.
    expect(onePressPollMs(status({ on: false }), 'r9')).toBe(false);
  });
});

it('a missing episode that a run keeps back shows that run', () => {
  const s = status({ runs: [run({ alsoHeld: [8] })] });
  expect(runKeepingBack(s, 8)?.runId).toBe('r1');
  expect(runKeepingBack(s, 7)).toBeNull();
  expect(runKeepingBack(status({ runs: [ended({ alsoHeld: [8] })] }), 8)).toBeNull();
});

describe('the "More" menu', () => {
  const on = { playback_triage: true, language_check: true } as GuideRemedies;
  it('has every choice Fix gave up, each under its own name', () => {
    expect(episodeMoreActions({ remedies: on, remapOn: true, movable: true })).toEqual(['playbackHelp', 'audioLanguage', 'findSubtitles', 'moveEpisode', 'reportProblem']);
  });
  it('leaves out what staff have switched off or what cannot be moved', () => {
    expect(episodeMoreActions({ remedies: undefined, remapOn: false, movable: true })).toEqual(['findSubtitles', 'reportProblem']);
    expect(episodeMoreActions({ remedies: on, remapOn: true, movable: false })).not.toContain('moveEpisode');
  });
});

describe('the Seerr report an action answers', () => {
  const report = (seerrIssueId: number, o: Partial<Parameters<typeof reportFor>[0][number]>) =>
    ({ seerrIssueId, issueType: 1, status: 'open', problemSeason: 1, problemEpisode: 3, targetChildId: null, ...o }) as Parameters<typeof reportFor>[0][number];
  const e3 = { arrChildId: 103, seasonNumber: 1, episodeNumber: 3 };

  it('is an open one about exactly this episode', () => {
    expect(reportFor([report(7, {})], null, e3, 'fix')).toBe(7);
    expect(reportFor([report(7, { status: 'resolved' })], null, e3, 'fix')).toBeNull();
    expect(reportFor([report(7, { problemEpisode: 4 })], null, e3, 'fix')).toBeNull();
    // The episode Sonarr has it under wins over the numbers in the report.
    expect(reportFor([report(7, { targetChildId: 104 })], null, e3, 'fix')).toBeNull();
  });

  it('is the one the person came with, when it is about the whole show', () => {
    const whole = report(8, { problemSeason: 0, problemEpisode: 0 });
    expect(reportFor([whole], 8, e3, 'fix')).toBe(8);
    expect(reportFor([whole], null, e3, 'fix')).toBeNull();
    expect(reportFor([report(9, { problemEpisode: 5 })], 9, e3, 'fix')).toBeNull();
  });
});

describe('a report about the sound or the subtitles', () => {
  const report = (seerrIssueId: number, issueType: number) =>
    ({ seerrIssueId, issueType, status: 'open', problemSeason: 1, problemEpisode: 3, targetChildId: null }) as Parameters<typeof reportFor>[0][number];
  const e3 = { arrChildId: 103, seasonNumber: 1, episodeNumber: 3 };

  it('is not closed by a Fix, unless the person came to it from there', () => {
    for (const type of [2, 3]) {
      expect(reportFor([report(7, type)], null, e3, 'fix')).toBeNull();
      expect(reportFor([report(7, type)], 7, e3, 'fix')).toBe(7);
      expect(reportFor([report(7, type), report(8, 1)], null, e3, 'fix')).toBe(8);
    }
    expect(reportFor([report(7, 4)], null, e3, 'fix')).toBe(7);
  });

  it('is answered by the action that has its name, and that action answers no other', () => {
    const all = [report(1, 1), report(2, 2), report(3, 3)];
    expect(reportFor(all, null, e3, 'audioLanguage')).toBe(2);
    expect(reportFor(all, null, e3, 'findSubtitles')).toBe(3);
    expect(reportFor(all, null, e3, 'playbackHelp')).toBe(1);
    expect(reportFor([report(1, 1)], 1, e3, 'findSubtitles')).toBeNull();
  });

  it('opens that action, where staff have it switched on', () => {
    const on = { language_check: true } as GuideRemedies;
    expect([1, 2, 3, 4].map((type) => namedForReport(type, on))).toEqual([null, 'audioLanguage', 'findSubtitles', null]);
    expect(namedForReport(2, undefined)).toBeNull();
  });
});

it("staff's line says a run's end once", () => {
  expect(fixRunLine({ state: 'stopped', reason: 'Stopped by a person.' })).toBe('Stopped by a person.');
  expect(fixRunLine({ state: 'not_fixed', reason: '3 copies were tried and none could be used.' })).toBe('Not fixed: 3 copies were tried and none could be used.');
  expect(fixRunLine({ state: 'downloading', reason: null })).toBe('Downloading a new copy');
});
