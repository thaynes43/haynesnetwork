// ADR-109 C-05 / DESIGN-055 D-01, D-07 (PLAN-077 P2) — the queue-aware Force Search step's pure rules
// (lib/force-search-guide.ts): which presses read the queue first, the words for each plan state and each Import Check
// reason, the confirm and "gone afterwards" wording, the outcome lines, and the staff ticket's text. The copy rules are
// checked over every string the module can produce: no em-dashes, no time-grounding.
import { describe, expect, it } from 'vitest';
import { MEDIA_ACTIONS } from '@hnet/ui';
import {
  arrMessages,
  confirmText,
  defectText,
  downloadStatusText,
  fileFacts,
  importTargetLabels,
  joinLabels,
  outcomeSearched,
  outcomeText,
  collectionNotSearchedText,
  searchLeftOutLines,
  searchNotes,
  progressDetail,
  progressPercent,
  readsQueueFirst,
  followQueuedDownload,
  removalGoneLine,
  stoppedTicketText,
  replacedGoneLine,
  staffText,
  staffTicketText,
  stepHeading,
  timeLeftText,
  titleEvidenceText,
  type ImportCheckReasonCode,
  type SearchPlan,
  type SearchPlanCheck,
} from '../force-search-guide';

const EPISODE = { scope: 'episode' as const, childId: 50110, label: 'S01E10 · Chapter 10' };
const PAPER_FILE = 'The_Paper_2025_S02E06_125_Years_Young_2160p_PCOK_WEB-DL_DDP5_1_Atmos_DV_HDR_H_265-FLUX.mkv';

function check(o: Partial<SearchPlanCheck> = {}): SearchPlanCheck {
  return {
    verdict: 'importable',
    reason: 'ok',
    detail: null,
    file: {
      fileName: PAPER_FILE,
      sizeBytes: 6_442_450_944,
      qualityName: 'WEBDL-2160p',
      languages: ['English'],
      releaseGroup: 'FLUX',
      targetIds: [85215],
    },
    title: { verdict: 'agrees', bestEpisodeId: 85215, bestScore: 1, againstScore: 1, conflictingYear: null },
    ...o,
  };
}

function plan(o: Partial<SearchPlan> = {}): SearchPlan {
  return {
    queueAware: true,
    state: 'import',
    targetLabel: 'S02E06 · 125 Years Young',
    download: {
      downloadId: 'SABnzbd_nzo_paper',
      title: 'The.Paper.2025.S02E06.2160p.PCOK.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX',
      status: 'completed',
      trackedState: 'importBlocked',
      progress: 1,
      timeLeft: null,
      messages: ['Episodes 2x07, 2x08, 2x09, 2x10 were unexpected considering the The_Paper_2025 folder name'],
    },
    check: check(),
    ontoChoices: [],
    replaces: [],
    removeWhy: null,
    digest: 'abc123abc123abc123abc123',
    ...o,
  };
}

const ALL_REASONS: ImportCheckReasonCode[] = [
  'ok',
  'archive',
  'no_files',
  'only_sample',
  'defect',
  'have_better',
  'temporary',
  'rejected',
  'no_mapping',
  'other_series',
  'no_file_for_target',
  'several_files',
  'missing_quality',
  'mapping_conflict',
  'uncovered_targets',
  'title_disagrees',
  'title_ambiguous',
  'year_conflict',
];

describe('readsQueueFirst: which presses read the queue (the client mirror of queueAwareEligible)', () => {
  it('one episode or the movie, only with the import_check remedy on', () => {
    expect(readsQueueFirst({ arrKind: 'sonarr', target: EPISODE, importCheckOn: true })).toBe(true);
    expect(readsQueueFirst({ arrKind: 'radarr', target: null, importCheckOn: true })).toBe(true);
    expect(readsQueueFirst({ arrKind: 'radarr', target: { scope: 'item', label: 'Stub Runner' }, importCheckOn: true })).toBe(true);
    expect(readsQueueFirst({ arrKind: 'sonarr', target: EPISODE, importCheckOn: false })).toBe(false);
    expect(readsQueueFirst({ arrKind: 'radarr', target: null, importCheckOn: false })).toBe(false);
  });

  it('a season, a whole show, an album or music keep today search-only dialog', () => {
    expect(readsQueueFirst({ arrKind: 'sonarr', target: { scope: 'season', seasonNumber: 2, label: 'Season 2' }, importCheckOn: true })).toBe(false);
    expect(readsQueueFirst({ arrKind: 'sonarr', target: { scope: 'show', label: 'Whole show' }, importCheckOn: true })).toBe(false);
    expect(readsQueueFirst({ arrKind: 'sonarr', target: null, importCheckOn: true })).toBe(false);
    expect(readsQueueFirst({ arrKind: 'lidarr', target: { scope: 'album', childId: 1, label: 'An album' }, importCheckOn: true })).toBe(false);
  });
});

describe('the download on its way', () => {
  it('says where the download is in plain words', () => {
    expect(downloadStatusText({ status: 'downloading', trackedState: 'downloading' })).toBe('Downloading');
    expect(downloadStatusText({ status: 'queued', trackedState: 'downloading' })).toBe('Waiting its turn in the download queue');
    expect(downloadStatusText({ status: 'delay', trackedState: null })).toBe('Waiting a little while in case a better release turns up');
    expect(downloadStatusText({ status: 'completed', trackedState: 'importing' })).toBe('Downloaded and being added to the library');
    expect(downloadStatusText({ status: null, trackedState: null })).toBe('In the download queue');
  });

  it('reads the *arr timeleft roughly, and the progress as a whole percent', () => {
    expect(timeLeftText('00:12:20')).toBe('about 12 minutes left');
    expect(timeLeftText('02:31:00')).toBe('about 3 hours left');
    expect(timeLeftText('1.04:00:00')).toBe('about 1 day left');
    expect(timeLeftText('00:00:40')).toBe('less than a minute left');
    expect(timeLeftText('00:00:00')).toBeNull();
    expect(timeLeftText('soon')).toBeNull();
    expect(timeLeftText(null)).toBeNull();
    expect(progressPercent(0.454)).toBe(45);
    expect(progressPercent(null)).toBeNull();
    expect(progressDetail({ progress: 0.45, timeLeft: '00:12:00' })).toBe('45% · about 12 minutes left');
    expect(progressDetail({ progress: null, timeLeft: null })).toBe('');
  });
});

describe('what it found: the evidence', () => {
  it('lists the file facts the Import Check judged, each one labelled', () => {
    expect(fileFacts(check().file)).toEqual([
      { label: 'File', value: PAPER_FILE },
      { label: 'Size', value: '6.0 GB' },
      { label: 'Quality', value: 'WEBDL-2160p' },
      { label: 'Audio', value: 'English' },
      { label: 'Release group', value: 'FLUX' },
    ]);
    expect(fileFacts(null)).toEqual([]);
  });

  it('keeps the *arr words, without the lines that only name the file or the download', () => {
    const d = plan().download!;
    const withFile = { ...d, messages: [PAPER_FILE, ...d.messages, d.title!, 'Some.Release/file.part1.rar'] };
    expect(arrMessages(withFile, check())).toEqual(d.messages);
    expect(arrMessages(null, null)).toEqual([]);
  });

  it('says what the file name says about the title: agrees or silent, never a mismatch', () => {
    expect(titleEvidenceText(check(), 'sonarr')).toBe('The file name matches the episode title');
    expect(titleEvidenceText(check({ title: { verdict: 'silent', bestEpisodeId: null, bestScore: null, againstScore: null, conflictingYear: null } }), 'sonarr')).toBe(
      'The file name carries no episode title',
    );
    expect(titleEvidenceText(check(), 'radarr')).toBe('The file name matches the movie title');
    expect(titleEvidenceText(check({ title: null }), 'sonarr')).toBeNull();
  });

  it('names every episode a multi-episode file lands on, the target first', () => {
    const labels: Record<number, string> = { 11: 'S01E11 · Two', 12: 'S01E12 · Three' };
    expect(importTargetLabels([10], { id: 10, label: 'S01E10 · One' }, () => null)).toEqual([
      'S01E10 · One',
    ]);
    expect(
      importTargetLabels(
        [12, 10, 11],
        { id: 10, label: 'S01E10 · One' },
        (id) => labels[id] ?? null,
      ),
    ).toEqual(['S01E10 · One', 'S01E12 · Three', 'S01E11 · Two']);
    expect(importTargetLabels([10, 99], { id: 10, label: 'S01E10 · One' }, () => null)).toEqual([
      'S01E10 · One',
      'another episode',
    ]);
    expect(joinLabels(['A', 'B', 'C'])).toBe('A, B and C');
    expect(joinLabels(['A'])).toBe('A');
  });
});

describe('the step for each state (D-07)', () => {
  const t = 'S02E06 · 125 Years Young';
  it('heads each step with what it found', () => {
    expect(stepHeading(plan({ state: 'search' }), t, null)).toBe(`Nothing for ${t} is in the download queue.`);
    expect(stepHeading(plan({ state: 'on_its_way' }), t, null)).toBe('Already on its way');
    expect(stepHeading(plan({ state: 'on_its_way', activeRequest: true }), t, null)).toBe(
      'A repair is already running',
    );
    expect(stepHeading(plan({ state: 'staff', activeRequest: true }), t, null)).toBe(
      'This repair needs staff',
    );
    expect(stepHeading(plan({ state: 'import' }), t, null)).toBe(
      `A finished download for ${t} is waiting to be added`,
    );
    const needsTargetCheck = plan({
      state: 'import', needsTargetCheck: true, intendedImportTargetIds: [85215],
      check: check({ verdict: 'not_importable', reason: 'have_better', detail: 'Not a Custom Format upgrade for existing episode file(s).' }),
    });
    expect(stepHeading(needsTargetCheck, t, null)).toBe(`Check this download for ${t}`);
    expect(needsTargetCheck.check?.reason).toBe('have_better');
    expect(stepHeading(plan({ state: 'import_onto' }), t, 'S02E07 · Dueling Pencils')).toBe(
      "This download's name says it is S02E07 · Dueling Pencils",
    );
    expect(stepHeading(plan({ state: 'remove_and_search', removeWhy: 'failed' }), t, null)).toBe(`The last download for ${t} failed.`);
    expect(stepHeading(plan({ state: 'remove_and_search', removeWhy: 'defect' }), t, null)).toBe(`The download for ${t} is broken.`);
  });

  it('names the confirm after the action; "Import it" is the registry verb', () => {
    expect(confirmText('import', null)).toBe(MEDIA_ACTIONS.importDownload.label);
    expect(confirmText('import', null)).toBe('Import it');
    expect(confirmText('import_onto', 'S02E07 · Dueling Pencils')).toBe('Import onto S02E07 · Dueling Pencils');
    expect(confirmText('remove_and_search', null)).toBe('Remove it and search again');
    expect(confirmText('search', null)).toBe('Force search');
    expect(confirmText('on_its_way', null)).toBeNull();
    expect(confirmText('staff', null)).toBeNull();
  });

  it('a file the import replaces is named as gone, with its quality and size (D-01 preview contract)', () => {
    expect(
      replacedGoneLine({ label: 'S01E03 · Episode 3', qualityName: 'Bluray-1080p', sizeBytes: 829_771_748 }),
    ).toMatch(/^The current file of S01E03 · Episode 3 \(Bluray-1080p, [\d.]+ MB\), which this download replaces$/);
    expect(replacedGoneLine({ label: 'GoodFellas', qualityName: null, sizeBytes: null })).toBe(
      'The current file of GoodFellas, which this download replaces',
    );
  });

  it('the removal line names the release it blocks', () => {
    expect(removalGoneLine(plan().download)).toBe(
      'Remove The.Paper.2025.S02E06.2160p.PCOK.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX and block that release so it is not downloaded again',
    );
    expect(removalGoneLine(null)).toBe('Remove this download and block that release so it is not downloaded again');
  });

  it('puts a release defect in plain words, with the *arr text as the fallback', () => {
    expect(defectText('Sample', 'sonarr')).toBe('It is only a short sample, not the episode.');
    expect(defectText('Unable to parse file', 'radarr')).toBe('Radarr cannot read its file name.');
    expect(defectText('Password protected archive', 'sonarr')).toBe('It is locked with a password.');
    expect(defectText('Something odd', 'sonarr')).toBe('Sonarr says: “Something odd”');
    expect(defectText(null, 'sonarr')).toBeNull();
  });
});

describe('the staff path: one sentence per Import Check reason', () => {
  const t = 'S02E06 · 125 Years Young';
  it('the archive and the name mismatches use the D-07 words', () => {
    expect(staffText({ check: check({ reason: 'archive' }), targetLabel: t, kind: 'sonarr' })).toBe(
      'This download has to be unpacked before it can be added, and that needs staff for now.',
    );
    for (const reason of ['title_ambiguous', 'mapping_conflict', 'title_disagrees'] as const) {
      expect(staffText({ check: check({ reason }), targetLabel: t, kind: 'sonarr' })).toBe(
        `This download's name does not match ${t}, so it will not be added automatically.`,
      );
    }
    const year = check({
      reason: 'year_conflict',
      title: { verdict: 'agrees', bestEpisodeId: null, bestScore: null, againstScore: null, conflictingYear: 1991 },
    });
    expect(staffText({ check: year, targetLabel: t, kind: 'sonarr' })).toBe(
      `This download's name does not match ${t}, so it will not be added automatically. It names a show from 1991.`,
    );
    expect(staffText({ check: check({ reason: 'rejected', detail: 'Not enough free space' }), targetLabel: t, kind: 'radarr' })).toBe(
      'Radarr turned this download down: “Not enough free space”',
    );
  });

  it('every reason has a sentence, and none breaks the copy rules', () => {
    for (const reason of ALL_REASONS) {
      const text = staffText({ check: check({ reason, detail: 'detail' }), targetLabel: t, kind: 'sonarr' });
      expect(text.length, reason).toBeGreaterThan(10);
      expect(text, reason).not.toMatch(/—|\btoday\b|\byesterday\b|\btomorrow\b|Kubernetes/i);
    }
    expect(staffText({ check: null, targetLabel: t, kind: 'sonarr' })).toBe(
      `A download for ${t} is stuck in the queue, and it cannot be added on its own.`,
    );
    // OP1572: the repair that is open is another episode's.
    const other = plan({ state: 'staff', otherRepair: true });
    expect(stepHeading(other, t, null)).toBe(`A download for ${t} needs staff`);
    expect(staffText({ check: check({ reason: 'ok' }), targetLabel: t, kind: 'sonarr', otherRepair: true })).toBe(
      'This download also holds an episode that is being repaired, so staff need to look at it.',
    );
    expect(staffText({ check: null, targetLabel: t, kind: 'sonarr', activeRequest: true })).toBe(
      `A repair is already open for ${t}. Staff can check its progress and the download.`,
    );
  });
  it('an episode that has its file now says so (OP1559 P3)', () => {
    expect(stepHeading(plan({ state: 'has_file' }), t, null)).toBe(`${t} has its file now`);
    expect(confirmText('has_file', null)).toBeNull();
  });
  it('an open repair with nothing in the queue is never called a stuck download (OP1559 N1)', () => {
    const empty = plan({ state: 'staff', activeRequest: true, check: null, download: null });
    expect(stepHeading(empty, t, null)).toBe('A repair is still open');
    const why = staffText({ check: null, targetLabel: t, kind: 'sonarr', activeRequest: true, hasDownload: false });
    expect(why).toBe(`An earlier repair of ${t} is still being checked. No download for it is in the queue.`);
    const ticket = staffTicketText({ plan: empty, targetLabel: t, kind: 'sonarr', reasonLine: why });
    expect(ticket).toEqual({ subject: `Open repair: ${t}`, note: why });
    // With a download there, staff are still told about it.
    expect(stepHeading(plan({ state: 'staff', activeRequest: true }), t, null)).toBe('This repair needs staff');
  });
});

describe('the outcome line (D-07)', () => {
  const t = 'S02E06 · 125 Years Young';
  it('says what happened in plain words', () => {
    expect(outcomeText({ outcome: 'imported', removeWhy: null, targetLabel: t })).toBe('Found a finished download and imported it.');
    expect(outcomeText({ outcome: 'importing', removeWhy: null, targetLabel: t })).toBe(
      `Found a finished download and started the import. ${t} shows up here when it finishes.`,
    );
    expect(
      outcomeText({ outcome: 'removed_and_searched', removeWhy: 'failed', targetLabel: t }),
    ).toBe('Removed a failed download and searched again.');
    expect(
      outcomeText({ outcome: 'removed_and_searched', removeWhy: 'defect', targetLabel: t }),
    ).toBe('Removed a bad download and searched again.');
    expect(outcomeText({ outcome: 'on_its_way', removeWhy: null, targetLabel: t })).toBe(
      'Already on its way.',
    );
    expect(outcomeText({ outcome: 'searched', removeWhy: null, targetLabel: t })).toBe(
      // OP1559: true before and after the result is known, because the live status under it says the rest.
      `Force Search asked for ${t}. The status below shows what it finds.`,
    );
  });

  it('OP1563: names what a season or show search left out', () => {
    const ep = (season: number, n: number, state: 'on_its_way' | 'stopped' = 'on_its_way') => ({ episodeId: season * 100 + n, label: `S0${season}E0${n}`, state, seasonNumber: season });
    const text = (found: Parameters<typeof searchLeftOutLines>[0]) => searchLeftOutLines(found, 'The Show').map((l) => l.text);
    expect(text({})).toEqual([]);
    expect(text({ leftOut: [ep(1, 1), ep(1, 2)] })).toEqual(['S01E01 and S01E02 already have new copies on their way, so they were not searched again.']);
    const stopped = searchLeftOutLines({ leftOut: [ep(1, 3, 'stopped')] }, 'The Show');
    expect(stopped).toEqual([
      {
        text: 'A new copy of S01E03 was found, but its download has stopped, so it was not searched again. Staff can get it going again.',
        stopped: { label: 'S01E03', episodeId: 103 },
      },
    ]);
    // A long list is counted by season.
    const many = [1, 2, 3, 4, 5, 6].map((n) => ep(1, n));
    expect(text({ leftOut: [...many, ep(2, 1)] })).toEqual([
      '6 episodes of Season 1 and 1 episode of Season 2 already have new copies on their way, so they were not searched again.',
    ]);
    expect(searchLeftOutLines({ leftOut: [...many, ep(2, 1)].map((e) => ({ ...e, state: 'stopped' as const })) }, 'The Show')).toEqual([
      {
        text: 'New copies of 6 episodes of Season 1 and 1 episode of Season 2 were found, but their downloads have stopped, so they were not searched again. Staff can get them going again.',
        stopped: { label: 'The Show', episodeId: null },
      },
    ]);
    expect(text({ unplaced: [{ label: 'Season 1', state: 'on_its_way' }] })).toEqual([
      'A download for Season 1 is on its way, but the media manager does not say which episodes it holds, so Season 1 was not searched. Use Force Search again once it is in.',
    ]);
    expect(searchLeftOutLines({ unplaced: [{ label: 'Season 1', state: 'stopped' }] }, 'The Show')[0]).toEqual({
      text: 'A download for Season 1 has stopped, and the media manager does not say which episodes it holds, so Season 1 was not searched. Staff can get it going again.',
      stopped: { label: 'Season 1', episodeId: null },
    });
  });

  it('says which episodes are being repaired (DESIGN-055 D-16)', () => {
    const ep = (n: number, state: 'on_its_way' | 'being_repaired' = 'being_repaired') => ({ episodeId: n, label: `S01E0${n}`, state, seasonNumber: 1 });
    expect(searchLeftOutLines({ leftOut: [ep(1)] }, 'The Show')).toEqual([{ text: 'S01E01 is being repaired, so it was not searched.', stopped: null }]);
    expect(searchLeftOutLines({ leftOut: [ep(1), ep(2, 'on_its_way'), ep(3)] }, 'The Show').map((l) => l.text)).toEqual([
      'S01E01 and S01E03 are being repaired, so they were not searched.',
      'S01E02 already has a new copy on its way, so it was not searched again.',
    ]);
    expect(searchNotes({ missingOnly: ['Season 1'], leftOut: [ep(1)] })).toEqual(['While an episode is being repaired, only missing episodes are searched for in Season 1.']);
    expect(searchNotes({ missingOnly: ['Season 1'], leftOut: [ep(1), ep(2, 'on_its_way')] })).toEqual([
      'While a copy is in the queue or an episode is being repaired, only missing episodes are searched for in Season 1.',
    ]);
    const row = { mediaItemId: 'x', title: 'The Show', onItsWay: 0, stopped: 0, unplaced: null, failedSeasons: 0 };
    expect(collectionNotSearchedText({ ...row, beingRepaired: 1 }, true)).toBe('1 episode is being repaired.');
    expect(collectionNotSearchedText({ ...row, onItsWay: 1, beingRepaired: 2 }, true)).toBe('1 episode already has a new copy on its way. 2 episodes are being repaired.');
  });

  it('OP1563: says what is searched in a season with a copy, and which seasons failed', () => {
    expect(searchNotes({})).toEqual([]);
    expect(searchNotes({ unplaced: [{ label: 'Season 1', state: 'on_its_way' }] })).toEqual([]);
    expect(searchNotes({ missingOnly: ['Season 1', 'Season 3'] })).toEqual([
      'While a copy is in the queue, only missing episodes are searched for in Season 1 and Season 3.',
    ]);
    expect(searchNotes({ missingOnly: ['Season 1'], fixing: true })).toEqual([
      'While a copy is in the queue, only missing episodes and the ones being fixed are searched for in Season 1.',
    ]);
    expect(searchNotes({ failed: ['Season 2'] })).toEqual([
      'The search for Season 2 may not have started. Use Force Search on that season to try again.',
    ]);
    expect(searchNotes({ failed: ['Season 2', 'Season 4'] })).toEqual([
      'The searches for Season 2 and Season 4 may not have started. Use Force Search on each of those seasons to try again.',
    ]);
  });

  it('only a search hands over to the live progress view', () => {
    expect(outcomeSearched('searched')).toBe(true);
    expect(outcomeSearched('removed_and_searched')).toBe(true);
    expect(outcomeSearched('imported')).toBe(false);
    expect(outcomeSearched('importing')).toBe(false);
    expect(outcomeSearched('on_its_way')).toBe(false);
  });
});

describe('OP1559 M3: a download that has stopped', () => {
  const t = 'S02E06 · 125 Years Young';
  it('is named as found but stopped, never as on its way', () => {
    expect(stepHeading(plan({ state: 'stopped' }), t, null)).toBe('A copy was found, but its download has stopped');
    expect(outcomeText({ outcome: 'stopped', removeWhy: null, targetLabel: t })).toBe('A copy was found, but its download has stopped.');
    expect(outcomeSearched('stopped')).toBe(false);
    expect(confirmText('stopped', null)).toBeNull();
    expect(downloadStatusText({ status: 'paused', trackedState: 'downloading' })).toBe('Paused in the download client');
    expect(downloadStatusText({ status: 'warning', trackedState: 'downloading' })).toBe('Stopped, or not getting any data');
  });

  it('asks staff with the download named', () => {
    expect(stoppedTicketText({ targetLabel: t, download: { title: 'X-FLUX', messages: ['The download is stalled with no connections'] } })).toEqual({
      subject: `Stopped download: ${t}`,
      note: `A copy of ${t} was found, but its download has stopped. Please get it going again, or remove it so another copy can be found.\n\nDownload: X-FLUX\nThe download client says: The download is stalled with no connections`,
    });
    expect(stoppedTicketText({ targetLabel: t, download: null }).note).not.toContain('Download:');
  });
});

describe('OP1559 L4: following the download "Search again" found', () => {
  const found = { state: 'on_its_way' as const, download: plan().download, at: 1 };
  const later = { ...plan().download!, progress: 0.9 };
  it('shows what was found until the queue is read again, then the queue', () => {
    const asFound = { state: found.state, download: found.download };
    expect(followQueuedDownload(found, undefined)).toEqual(asFound);
    expect(followQueuedDownload(found, plan({ state: 'on_its_way', download: later }))).toEqual({ state: 'on_its_way', download: later });
    expect(followQueuedDownload(found, plan({ state: 'stopped', download: later }))).toEqual({ state: 'stopped', download: later });
  });
  it('says when it left the queue, or needs a look', () => {
    expect(followQueuedDownload(found, plan({ state: 'search', download: null }))).toEqual({ state: 'left', download: null });
    // OP1559 N1: with the Fix still open, an empty queue is not a search; the download left all the same.
    expect(followQueuedDownload(found, plan({ state: 'staff', activeRequest: true, download: null }))).toEqual({ state: 'left', download: null });
    expect(followQueuedDownload(found, plan({ state: 'staff', activeRequest: true, download: later }))).toEqual({ state: 'needs_look', download: later });
    for (const state of ['import', 'import_onto', 'remove_and_search', 'staff'] as const) {
      expect(followQueuedDownload(found, plan({ state, download: later }))).toEqual({ state: 'needs_look', download: later });
    }
    // OP1559 P3: the episode has its file, while Sonarr's queue may still list the finished download.
    expect(followQueuedDownload(found, plan({ state: 'has_file', activeRequest: true, download: later }))).toEqual({ state: 'landed', download: null });
    // The queue is not read for this target any more (the remedy went off): keep what was found.
    expect(followQueuedDownload(found, plan({ queueAware: false, state: 'search', download: null }))).toEqual({ state: found.state, download: found.download });
  });
});

describe('the staff ticket text', () => {
  it('says what Force Search found, with the download, the file and the *arr words', () => {
    const text = staffTicketText({
      plan: plan({ state: 'staff', check: check({ reason: 'archive', verdict: 'archive' }) }),
      targetLabel: 'S02E06 · 125 Years Young',
      kind: 'sonarr',
      reasonLine: 'This download has to be unpacked before it can be added, and that needs staff for now.',
    });
    expect(text.subject).toBe('Stuck download: S02E06 · 125 Years Young');
    expect(text.note.split('\n')).toEqual([
      'Force Search found a download for S02E06 · 125 Years Young that it could not add on its own.',
      '',
      'This download has to be unpacked before it can be added, and that needs staff for now.',
      '',
      'Download: The.Paper.2025.S02E06.2160p.PCOK.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX',
      `File: ${PAPER_FILE}`,
      'Sonarr says: Episodes 2x07, 2x08, 2x09, 2x10 were unexpected considering the The_Paper_2025 folder name',
    ]);
  });
});
