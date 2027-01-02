// ADR-109 / DESIGN-055 (PLAN-077 P1) — the Repair Guide's in-cluster tool parses its commands strictly: a read can never
// be mistaken for a write, and `settings` writes only with --set / --known-issue.
import { describe, expect, it } from 'vitest';
import rootPackage from '../../../package.json';
import { formatAudioScan, formatCarryResult, formatFixCensus, formatFixClose, formatFixPlan, formatKeepMarks, formatReleaseList, formatSeasonPlan, formatStagingClear, formatStagingShow, formatTitleCheckBackfill, openFixRunsCheck, parseRepairGuideArgs, runningRelease } from '../src/scripts/repair-guide';
import type { EpisodeFixPlan, FixCensus, SeasonRemapView, StagingShow, WatchCarryResult } from '@hnet/domain';
import { EPISODE_FIX_LAST_IMAGE_BEFORE, ONE_PRESS_LAST_IMAGE_BEFORE, STAGING_SHOW_LAST_IMAGE_BEFORE } from '@hnet/domain';

const RUN = '123e4567-e89b-12d3-a456-426614174000';

describe('repair-guide.ts arguments', () => {
  it('staff failed-grab retry derives scope only from the original Fix and requires physical discard proof', () => {
    const p = 'fix:123e4567-e89b-12d3-a456-426614174000';
    expect(parseRepairGuideArgs([
      'replace-retry-plan', '--parent', p, '--discard-download', 'f707', '--key', '0123456789abcdef',
    ])).toMatchObject({
      command: 'replace-retry-plan', parent: { kind: 'fix' },
      conflictingDownload: 'f707', key: '0123456789abcdef',
    });
    expect(() => parseRepairGuideArgs([
      'replace-retry-plan', '--parent', p, '--episode', 'S01E07',
    ])).toThrow(/scope comes/);
    expect(() => parseRepairGuideArgs([
      'replace-retry-plan', '--parent', p, '--download', 'old-failed',
    ])).toThrow(/scope comes/);
    expect(() => parseRepairGuideArgs([
      'replace-retry-plan', '--parent', p.replace('fix:', 'release_pick:'),
    ])).toThrow(/scope comes/);
    const run = [
      'replace-retry-run', '--parent', p, '--key', '0123456789abcdef',
      '--digest', 'abcdef0123456789', '--evidence', 'Correct whole-pair physical proof before import',
    ];
    expect(() => parseRepairGuideArgs([...run, '--discard-download', 'f707'])).toThrow(/physical/);
    expect(parseRepairGuideArgs([
      ...run, '--discard-download', 'f707', '--conflict-evidence',
      'Actual wrong stories and original byte identity proved',
    ])).toMatchObject({ command: 'replace-retry-run' });
  });

  it('owned import derives targets from its parent and requires reviewed confirmation only for run', () => {
    const p = 'fix:ac29d8ad-fd56-439f-810d-51a86e170ae3';
    expect(parseRepairGuideArgs(['owned-import-plan', '--parent', p, '--download', 'owned-dl']))
      .toMatchObject({ command: 'owned-import-plan', parent: { kind: 'fix' }, download: 'owned-dl' });
    expect(() => parseRepairGuideArgs(['owned-import-run', '--parent', p, '--download', 'owned-dl']))
      .toThrow(/reviewed/);
    expect(() => parseRepairGuideArgs(['owned-import-plan', '--parent', p, '--download', 'owned-dl', '--episode', 'S03E12']))
      .toThrow(/needs only/);
    expect(parseRepairGuideArgs(['owned-import-run', '--parent', p, '--download', 'owned-dl', '--digest', 'abcdef012345',
      '--evidence', 'Physical episode and English audio confirmed'])).toMatchObject({ command: 'owned-import-run' });
  });
  it('fix-plan reads one episode, searches only with --search; fix-census takes no title (DESIGN-055 D-16 step 1)', () => {
    const plan = ['fix-plan', '--tvdb', '1', '--episode', 'S06E03'];
    expect(parseRepairGuideArgs(plan)).toMatchObject({ command: 'fix-plan', tvdb: 1, episode: { season: 6, episode: 3 } });
    expect((parseRepairGuideArgs(plan) as { search?: boolean }).search).toBeUndefined();
    expect(parseRepairGuideArgs([...plan, '--search', '--json'])).toMatchObject({ search: true, json: true });
    expect(() => parseRepairGuideArgs(['fix-plan', '--tvdb', '1', '--season', '6'])).toThrow(/needs --tvdb and --episode/);
    expect(() => parseRepairGuideArgs([...plan, '--digest', 'abcdef012345'])).toThrow(/fix-plan needs/);
    expect(parseRepairGuideArgs(['fix-census', '--concurrency', '3'])).toMatchObject({ command: 'fix-census', concurrency: 3 });
    expect(() => parseRepairGuideArgs(['fix-census', '--concurrency', '20'])).toThrow(/1 to 4/);
    expect(() => parseRepairGuideArgs(['fix-census', '--tvdb', '1'])).toThrow(/fix-census takes only/);
    expect(() => parseRepairGuideArgs(['release-list', '--tvdb', '1', '--episode', 'S06E03', '--search'])).toThrow(/--search is for fix-plan/);
  });

  it('preview a movie, an episode, a season with chosen episodes', () => {
    expect(parseRepairGuideArgs(['preview', '--tmdb', '769'])).toMatchObject({ command: 'preview', tmdb: 769 });
    expect(parseRepairGuideArgs(['preview', '--tvdb', '1', '--episode', 'S01E05'])).toMatchObject({
      episode: { season: 1, episode: 5 },
    });
    expect(
      parseRepairGuideArgs(['preview', '--tvdb', '1', '--season', '1', '--episodes', '1,5', '--replace-file']),
    ).toMatchObject({ season: 1, episodes: [1, 5], replaceFile: true });
  });

  it('evidence needs a person; settings parses the switch', () => {
    expect(() => parseRepairGuideArgs(['evidence', '--tmdb', '769'])).toThrow(/--email/);
    expect(parseRepairGuideArgs(['evidence', '--tmdb', '769', '--email', 'A@B.C'])).toMatchObject({ email: 'a@b.c' });
    expect(
      parseRepairGuideArgs(['evidence', '--tmdb', '769', '--email', 'a@b.c', '--plex-user-id', '77', '--plex-username', 'Member']),
    ).toMatchObject({ plexUserId: '77', plexUsername: 'member' });
    expect(() => parseRepairGuideArgs(['evidence', '--tmdb', '769', '--email', 'a@b.c', '--plex-user-id', 'x'])).toThrow(
      /numeric/,
    );
    expect(parseRepairGuideArgs(['settings'])).toMatchObject({ command: 'settings' });
    expect(
      parseRepairGuideArgs(['settings', '--set', 'replacement_preview=on,season_guard=off', '--known-issue', 'haynesops']),
    ).toMatchObject({ set: { replacement_preview: true, season_guard: false }, knownIssue: ['haynesops'] });
    expect(parseRepairGuideArgs(['settings', '--known-issue', 'none'])).toMatchObject({ knownIssue: [] });
  });

  it('search-plan reads a movie or one episode (DESIGN-055 D-07, PLAN-077 P2)', () => {
    expect(parseRepairGuideArgs(['search-plan', '--tmdb', '9428'])).toMatchObject({ command: 'search-plan', tmdb: 9428 });
    expect(parseRepairGuideArgs(['search-plan', '--tvdb', '425007', '--episode', 'S02E06'])).toMatchObject({
      command: 'search-plan',
      episode: { season: 2, episode: 6 },
    });
    expect(() => parseRepairGuideArgs(['search-plan', '--tvdb', '425007', '--season', '2'])).toThrow(/--episode/);
    expect(parseRepairGuideArgs(['settings', '--set', 'import_check=on'])).toMatchObject({ set: { import_check: true } });
    expect(parseRepairGuideArgs(['queue-check'])).toMatchObject({ command: 'queue-check' });
  });

  it('remap-plan reads a season, or plans a shift or a single move, read-only (DESIGN-055 D-04, PLAN-077 P4)', () => {
    expect(parseRepairGuideArgs(['remap-plan', '--tvdb', '451113', '--season', '1'])).toMatchObject({
      command: 'remap-plan',
      tvdb: 451113,
      season: 1,
    });
    expect(parseRepairGuideArgs(['remap-plan', '--tvdb', '451113', '--season', '1', '--shift', '11:+1:18'])).toMatchObject({
      remap: { kind: 'shift', from: 11, by: 1, through: 18 },
    });
    expect(parseRepairGuideArgs(['remap-plan', '--tvdb', '451113', '--season', '1', '--shift', '3:-1'])).toMatchObject({
      remap: { kind: 'shift', from: 3, by: -1, through: null },
    });
    expect(parseRepairGuideArgs(['remap-plan', '--tvdb', '451113', '--season', '1', '--move', '24:23'])).toMatchObject({
      remap: { kind: 'single', from: 24, to: 23 },
    });
    expect(() => parseRepairGuideArgs(['remap-plan', '--tvdb', '451113'])).toThrow(/a show needs --episode or --season|remap-plan needs/);
    expect(() => parseRepairGuideArgs(['remap-plan', '--tvdb', '1', '--season', '1', '--shift', '11:+2'])).toThrow(/--shift needs/);
    expect(() => parseRepairGuideArgs(['preview', '--tvdb', '1', '--season', '1', '--move', '1:2'])).toThrow(/for remap-plan/);
  });

  it('remap-run needs a claim and the digest of the plan staff checked (DESIGN-055 P4 decision 17)', () => {
    expect(
      parseRepairGuideArgs(['remap-run', '--tvdb', '475718', '--season', '1', '--move', '24:23', '--digest', 'a1b2c3d4e5f6a7b8']),
    ).toMatchObject({ command: 'remap-run', remap: { kind: 'single', from: 24, to: 23 }, digest: 'a1b2c3d4e5f6a7b8' });
    expect(() => parseRepairGuideArgs(['remap-run', '--tvdb', '1', '--season', '1', '--move', '2:1'])).toThrow(/--digest of the plan/);
    expect(() => parseRepairGuideArgs(['remap-run', '--tvdb', '1', '--season', '1', '--digest', 'a1b2c3d4'])).toThrow(/needs a claim/);
    expect(() => parseRepairGuideArgs(['remap-plan', '--tvdb', '1', '--season', '1', '--digest', 'a1b2c3d4'])).toThrow(/--digest is for remap-run/);
    expect(() => parseRepairGuideArgs(['remap-run', '--tvdb', '1', '--season', '1', '--move', '2:1', '--digest', 'nope'])).toThrow(/plan digest/);
  });

  it('says before a rollout whether a one-press Fix is open, and its exit code says it too (OPS-020)', () => {
    const open = { id: 'run-1', state: 'downloading' as const, createdAt: new Date('2026-12-29T12:00:00Z'), finishedAt: null, keepMark: null, oldPath: '/tv/a.mkv' };
    expect(openFixRunsCheck([], { on: false })).toEqual({ code: 0, lines: ['No Fix run is open.'] });
    expect(openFixRunsCheck([], { on: true })).toEqual({ code: 3, lines: ['No Fix run is open.', expect.stringContaining('--fix-engine off') as string] });
    const { code, lines } = openFixRunsCheck([open], { on: false });
    expect(code).toBe(2);
    expect(lines[0]).toBe('DO NOT CHANGE THE IMAGE: 1 Fix run is open.');
    expect(lines.join('\n')).toContain('run-1  2026-12-29T12:00:00.000Z  downloading');
  });

  it('lets an image roll out beside open runs when it can take them over, and only then (D-16 decision 15)', () => {
    const open = { id: 'run-1', state: 'downloading' as const, createdAt: new Date('2026-12-29T12:00:00Z'), finishedAt: null, keepMark: null, oldPath: '/tv/a.mkv' };
    const last = EPISODE_FIX_LAST_IMAGE_BEFORE.release;
    const [major, minor, patch] = last.slice(1).split('.').map(Number) as [number, number, number];
    const next = `v${major}.${minor}.${patch + 1}`;
    const now = `v${major}.${minor + 2}.0`;
    const at = (to: string, on: boolean, running: string | null = now) => [[], [open]].map((runs) => openFixRunsCheck(runs, { on }, [], to, running));
    const codes = (to: string, running?: string | null) => [true, false].map((on) => at(to, on, running).map((x) => x.code));
    for (const to of [next, `v${major}.${minor + 1}.0`, now]) expect(codes(to)).toEqual([[0, 0], [0, 0]]);
    // It does not know the cause of #1629, and before v0.136.0 it looked for a download of the second SABnzbd in the first one (#1623).
    for (const to of [last, 'v0.138.0', 'v0.133.9']) expect(codes(to)).toEqual([[3, 2], [0, 2]]);
    // This image cannot know what a newer one needs.
    for (const to of [`v${major}.${minor + 2}.1`, `v${major + 1}.0.0`]) expect(codes(to)).toEqual([[4, 4], [4, 4]]);
    expect(at(`v${major + 1}.0.0`, true)[1]!.lines[0]).toContain(`CANNOT KNOW: v${major + 1}.0.0 is newer than ${now}. Its release notes decide.`);
    // One that does not know its own release speaks only for what it names.
    expect([codes(next, null)[0], codes(last, null)[0]]).toEqual([[4, 4], [3, 2]]);
    expect(runningRelease()).toBe(`v${rootPackage.version}`);
    const old = (runs: (typeof open)[], on: boolean) => openFixRunsCheck(runs, { on }, [], 'v0.133.1');
    expect([old([open], true).code, old([], true).code, old([], false).code]).toEqual([2, 3, 0]);
    expect(old([open], true).lines[0]).toContain('v0.133.1 is not newer than');
    // An image from before v0.135.0 must not run with the engine on at all, whatever the code is.
    const stayOff = (to: string) => [at(to, true), at(to, false)].flat().map((x) => x.lines.some((l) => l.startsWith(`Leave the engine off for as long as ${to} runs`)));
    expect([stayOff('v0.134.9'), stayOff('v0.133.1')].flat()).toEqual(Array(8).fill(true));
    expect([stayOff('v0.135.0'), stayOff(next)].flat()).toEqual(Array(8).fill(false));
    expect(openFixRunsCheck([], { on: false }).lines).toEqual(['No Fix run is open.']);
  });

  it('keeps an image that does not know the staging show away from a run that uses it, and from no other (D-16 decision 16)', () => {
    const open = { id: 'run-1', state: 'downloading' as const, createdAt: new Date('2027-01-01T12:00:00Z'), finishedAt: null, keepMark: null, oldPath: '/tv/a.mkv', stagingSeriesId: null };
    const there = { ...open, id: 'run-2', state: 'exchanging' as const, stagingSeriesId: 88 };
    const { release: last } = STAGING_SHOW_LAST_IMAGE_BEFORE;
    const after = last.replace(/\.(\d+)\.\d+$/, (_, minor: string) => `.${Number(minor) + 1}`);
    const at = (to: string, runs: (typeof open | typeof there)[], on: boolean, staging: boolean) => openFixRunsCheck(runs, { on }, [], to, `${after}.5`, { on: false }, { on: staging });
    const codes = (to: string) => [at(to, [], true, false), at(to, [], true, true), at(to, [], false, true), at(to, [open], true, false), at(to, [open, there], true, false), at(to, [there], false, true)].map((x) => x.code);
    expect(codes(last)).toEqual([0, 3, 0, 0, 2, 2]);
    expect(codes('v0.138.2')).toEqual([0, 3, 0, 0, 2, 2]);
    // The first one that knows it, and the one that runs now.
    for (const to of [`${after}.0`, `${after}.5`]) expect(codes(to)).toEqual([0, 0, 0, 0, 0, 0]);
    // One from before decision 15 takes over nothing, with the staging show or without it.
    expect(codes(EPISODE_FIX_LAST_IMAGE_BEFORE.release)).toEqual([3, 3, 0, 2, 2, 2]);
    const lines = at(last, [open, there], true, true).lines.join('\n');
    expect(lines).toContain('DO NOT CHANGE THE IMAGE: a Fix run that uses the staging show is open');
    expect(lines).toContain('run-2  2027-01-01T12:00:00.000Z  exchanging');
    expect(at(last, [], true, true).lines.join('\n')).toContain('NOT YET: the staging show is on');
  });

  it('reads the staging show and clears it, and takes nothing that is not for that (D-16 decision 16)', () => {
    const ok = (...argv: string[]) => expect(parseRepairGuideArgs(argv));
    const no = (...argv: string[]) => expect(() => parseRepairGuideArgs(argv), argv.join(' ')).toThrow(/staging-show|--run/);
    ok('staging-show').toMatchObject({ command: 'staging-show' });
    ok('staging-show', '--tvdb', '75713').toMatchObject({ tvdb: 75713 });
    ok('staging-show', '--tvdb', '75713', '--series', '2000', '--switch', 'on').toMatchObject({ tvdb: 75713, series: 2000, switch: true });
    ok('staging-show', '--switch', 'off').toMatchObject({ switch: false });
    ok('staging-show', '--forget').toMatchObject({ forget: true });
    ok('staging-clear', '--run', RUN).toMatchObject({ run: RUN });
    ok('staging-clear', '--run', RUN, '--apply').toMatchObject({ run: RUN, apply: true });
    ok('staging-clear', '--run', RUN, '--give-up', '/x/a.mkv', '--apply').toMatchObject({ run: RUN, giveUp: '/x/a.mkv', apply: true });
    no('staging-show', '--series', '2000');
    no('staging-show', '--forget', '--switch', 'off');
    no('staging-show', '--apply');
    no('staging-show', '--season', '1');
    no('staging-clear');
    no('staging-show', '--give-up', '/x/a.mkv');
    for (const args of [['staging-clear', '--run', RUN, '--give-up'], ['fix-show', '--run', RUN, '--give-up', '/x/a.mkv']]) expect(() => parseRepairGuideArgs(args)).toThrow(/--give-up/);
    no('staging-clear', '--run', RUN, '--tvdb', '1');
    no('fix-show', '--run', RUN, '--series', '1');
    no('settings', '--switch', 'on');
  });

  it('says what the staging show is, who uses it, what lies there, and what clearing it would delete', () => {
    const named = { enabled: true, seriesId: 88, tvdbId: 75713 };
    const show = { seriesId: 88, title: 'Hot Show', path: '/media/Hot Show', problems: [], files: [], onDisk: [], episodes: [] } as unknown as StagingShow;
    const text = (...a: Parameters<typeof formatStagingShow>) => formatStagingShow(...a).join('\n');
    expect(text({ enabled: false, seriesId: null, tvdbId: null }, null, null)).toContain('No staging show is named');
    expect(text({ enabled: false, seriesId: null, tvdbId: 75713 }, null, null)).toContain('name it again with --tvdb and --series');
    expect(text(named, show, null)).toContain('Its switch is ON.');
    expect(text(named, show, null)).toContain('It is as it has to be, and empty.');
    expect(text(named, { ...show, problems: ['it is monitored'] }, null)).toContain('NOT RIGHT:\n  it is monitored');
    const user = (finishedAt: Date | null) => ({ run: { id: 'run-2', state: finishedAt ? 'needs_staff' : 'staging', finishedAt }, episode: 'S01E03' }) as unknown as Parameters<typeof formatStagingShow>[2];
    expect(text(named, { ...show, problems: ['it has files'] }, user(null))).toContain('IN USE by Fix run run-2 (S01E03, staging)');
    expect(text(named, { ...show, problems: ['it has files'] }, user(null))).not.toContain('NOT RIGHT');
    expect(text(named, show, user(new Date()))).toContain('staging-clear --run run-2');

    const safe = { id: 9, path: '/media/Hot Show/old.mkv', size: 5 } as never;
    const clear = (r: object, apply: boolean) => formatStagingClear({ episodeHas: { path: '/tv/a.mkv', size: 7 }, gone: null, deletes: [safe], leaves: [], waiting: [], ofFixes: [], notLookedInto: [], cleared: false, ...r } as never, apply).join('\n');
    expect(clear({}, false)).toMatch(/Nobody has checked here whether that is the right one[\s\S]*This would delete:\n {2}\/media\/Hot Show\/old.mkv \(5 bytes\)[\s\S]*Nothing was written/);
    expect(clear({ cleared: true }, true)).toMatch(/Deleted:[\s\S]*The next Fix may use it/);
    expect(clear({ episodeHas: null, deletes: [] }, true)).toMatch(/THE EPISODE HAS NO FILE[\s\S]*NOT CLEARED/);
    expect(clear({ leaves: [safe] }, false)).toContain('left alone');
    expect(clear({}, false)).toContain('No other download waits for the episode.');
    expect(clear({ waiting: [{ id: 'abc', title: 'Some.Show.S01E03' }] }, false)).toMatch(/ANOTHER DOWNLOAD WAITS FOR THE EPISODE[\s\S]*"Some.Show.S01E03" \(abc\)/);
    expect(clear({ waiting: 'HTTP 503' }, false)).toContain('COULD NOT BE READ: HTTP 503');
    expect(clear({ ofFixes: ['nzo1'] }, false)).toMatch(/A DOWNLOAD OF A FIX FOR THIS EPISODE IS THERE AGAIN[\s\S]*\n {2}nzo1/);
    expect(clear({ notLookedInto: ['qBittorrent (this app cannot read it)'] }, false)).toContain('Not looked into for other downloads of this episode: qBittorrent (this app cannot read it).');
    const away = clear({ gone: 'show', episodeHas: null }, false);
    expect(away).toMatch(/THE SHOW IS NO LONGER IN SONARR[\s\S]*--give-up/);
    expect(away).not.toContain('No other download waits');
    expect(clear({ gone: 'show', episodeHas: null, cleared: true }, true)).not.toContain('--give-up');
  });

  it('says for an image from before the button that it has to be off too, as long as a run can be open', () => {
    const open = { id: 'run-1', state: 'downloading' as const, createdAt: new Date('2026-12-29T12:00:00Z'), finishedAt: null, keepMark: null, oldPath: '/tv/a.mkv' };
    const at = (to: string, runs: (typeof open)[], engine: boolean, on = true) => openFixRunsCheck(runs, { on: engine }, [], to, 'v0.139.0', { on });
    const said = (r: ReturnType<typeof at>) => [r.code, r.lines.some((l) => l.startsWith('Turn one-press Fix off first') && l.includes('technical text'))];
    const { release: last } = ONE_PRESS_LAST_IMAGE_BEFORE;
    for (const to of [last, 'v0.135.0']) expect([at(to, [open], true), at(to, [], true), at(to, [], false), at(to, [open], true, false)].map(said)).toEqual([[2, true], [3, true], [0, false], [2, false]]);
    // A later one knows the button, and still cannot take a run over.
    expect(said(at('v0.137.0', [open], true))).toEqual([2, false]);
  });

  it('says what fix-close ends, where the old file was and that it has not looked, before it writes (D-16 decision 15)', () => {
    const fresh = { original: {}, path: '/tv/new.mkv', size: 7 };
    const run = { oldPath: '/tv/a.mkv', keepMark: { original: {}, marks: [], propers: null, calls: [], fresh } };
    const dry = formatFixClose(run, ['needs_staff', 'old_file'], false).join('\n');
    for (const text of ['needs_staff (the run stopped half way), old_file (', 'The old file: /tv/a.mkv', '/tv/new.mkv', 'has not looked at Sonarr or at the disk', 'Nothing was written. Look first, then add --apply.']) expect(dry).toContain(text);
    expect(formatFixClose(run, ['old_file'], true).join('\n')).not.toContain('Nothing was written');
    expect(formatFixClose(run, [], true)).toEqual(['Nothing of this run needs a person. Nothing was changed.']);
  });

  it('names every file that is marked in Sonarr, and a mark that was left holds no rollout up (D-16 decision 14)', () => {
    const quality = (name: string, n = 1) => ({ quality: { id: n, name }, revision: { version: n, real: n === 1 ? 0 : n } });
    const call = { id: 'mark-1', kind: 'mark', at: '2026-12-29T12:00:00.000Z', intent: {}, result: { on: true } };
    const keepMark = { original: quality('WEBDL-1080p'), marks: [quality('Bluray-2160p Remux', 99)], propers: null, calls: [call] };
    const open = { id: 'run-1', state: 'downloading' as const, createdAt: new Date('2026-12-29T12:00:00Z'), finishedAt: null, keepMark, oldPath: '/tv/a.mkv' };
    expect(openFixRunsCheck([open], { on: true }).lines.join('\n')).toContain('marked in Sonarr as Bluray-2160p Remux, version 99, real 99, so that nothing is imported over it. Its own quality is WEBDL-1080p, and goes back when the run ends.');
    const ended = { ...open, id: 'run-2', state: 'needs_staff' as const, finishedAt: new Date(), keepMark: { ...keepMark, kept: true } };
    const { code, lines } = openFixRunsCheck([], { on: false }, [ended]);
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('1 ended run has left a file marked. This does not hold up a rollout.');
    expect(lines.join('\n')).toContain('fix-unmark --run run-2 --apply');
    // From the exchange on the new copy has the mark as well, and each of the two is named for itself.
    const fresh = { original: quality('HDTV-720p'), path: '/tv/new.mkv', size: 7 };
    expect(openFixRunsCheck([{ ...open, keepMark: { ...keepMark, fresh } }], { on: true }).lines.join('\n')).toContain('The new copy has the mark as well until the old file is deleted. Its own quality is HDTV-720p.');
    const says = (kept: boolean, freshKept: boolean) => openFixRunsCheck([], { on: false }, [{ ...ended, keepMark: { ...keepMark, kept, fresh: { ...fresh, kept: freshKept } } }]).lines.join('\n');
    expect(says(true, true)).toMatch(/The old file is still .* The new copy \(\/tv\/new.mkv\) is still .* Its own quality is HDTV-720p. Take each mark off/);
    expect(says(false, true)).not.toContain('The old file is still');
    expect(says(true, false)).not.toContain('The new copy');
    expect(openFixRunsCheck([], { on: false }, [{ ...ended, keepMark: { ...keepMark, kept: false } }]).lines).toEqual(['No Fix run is open.']);

    const m = { series: 'Some Show', seriesId: 1, fileId: 30, path: '/tv/a.mkv', size: 5, quality: 'Bluray-2160p Remux, version 99, real 99' };
    const text = formatKeepMarks({ shows: 2, files: 9, failed: ['Other: HTTP 500'], marks: [{ ...m, run: { id: 'run-2', open: false, state: 'needs_staff', ownQuality: 'WEBDL-1080p' } }, { ...m, fileId: 31, run: null }, { ...m, fileId: 32, run: { id: 'run-1', open: true, state: 'staging', ownQuality: 'WEBDL-1080p' } }] });
    expect(text).toContain('Marked: 3, of which 2 belong to no open Fix run.');
    expect(text).toContain('fix-unmark --run run-2 --file 30 --apply');
    expect(text).toContain('Could not read 1 show(s)');
  });

  it('lists the marks and takes one off only with a run (D-16 decision 14)', () => {
    const id = '0f14451a-8294-42c4-ae83-2465a425dd2a';
    expect(parseRepairGuideArgs(['fix-marks', '--json'])).toMatchObject({ command: 'fix-marks', json: true });
    const plan = parseRepairGuideArgs(['fix-unmark', '--run', id]);
    expect(plan).toMatchObject({ command: 'fix-unmark', run: id });
    expect((plan as { apply?: boolean }).apply).toBeUndefined();
    expect(parseRepairGuideArgs(['fix-unmark', '--run', id, '--file', '30', '--apply'])).toMatchObject({ run: id, file: 30, apply: true });
    for (const bad of [['fix-unmark'], ['fix-unmark', '--apply'], ['fix-marks', '--run', id], ['fix-unmark', '--run', id, '--json']]) expect(() => parseRepairGuideArgs(bad)).toThrow(/fix-unmark needs --run/);
    expect(() => parseRepairGuideArgs(['fix-stop', '--run', id, '--apply'])).toThrow(/is for fix-unmark/);
    expect(() => parseRepairGuideArgs(['fix-unmark', '--run', id, '--file', '0'])).toThrow(/--file needs/);
  });

  it('starts, shows and stops a one-press Fix, and turns its engine on or off (DESIGN-055 D-16)', () => {
    const id = '0f14451a-8294-42c4-ae83-2465a425dd2a';
    expect(parseRepairGuideArgs(['fix-start', '--tvdb', '1', '--episode', 'S06E03'])).toMatchObject({ command: 'fix-start', tvdb: 1, episode: { season: 6, episode: 3 } });
    expect(parseRepairGuideArgs(['fix-show'])).toMatchObject({ command: 'fix-show' });
    expect(parseRepairGuideArgs(['fix-show', '--run', id, '--json'])).toMatchObject({ run: id, json: true });
    expect(parseRepairGuideArgs(['fix-stop', '--run', id])).toMatchObject({ command: 'fix-stop', run: id });
    expect(parseRepairGuideArgs(['settings', '--fix-engine', 'on'])).toMatchObject({ fixEngine: true });
    expect(parseRepairGuideArgs(['settings', '--fix-engine', 'off'])).toMatchObject({ fixEngine: false });
    for (const bad of [['fix-start', '--tvdb', '1'], ['fix-start', '--tvdb', '1', '--episode', 'S06E03', '--search'], ['fix-start', '--tvdb', '1', '--episode', 'S06E03', '--replace-file'], ['fix-stop'], ['fix-stop', '--run', id, '--json']]) {
      expect(() => parseRepairGuideArgs(bad)).toThrow(/fix-start needs only|--search/);
    }
    expect(() => parseRepairGuideArgs(['fix-show', '--run', 'x'])).toThrow(/--run needs the id/);
    expect(parseRepairGuideArgs(['fix-open'])).toMatchObject({ command: 'fix-open' });
    expect(parseRepairGuideArgs(['fix-open', '--to', 'v0.134.0'])).toMatchObject({ command: 'fix-open', to: 'v0.134.0' });
    expect(() => parseRepairGuideArgs(['fix-open', '--run', id])).toThrow(/fix-open takes only --to/);
    expect(() => parseRepairGuideArgs(['fix-open', '--to', 'latest'])).toThrow(/--to needs a release/);
    expect(() => parseRepairGuideArgs(['fix-show', '--to', 'v0.134.0'])).toThrow(/--to is for fix-open/);
    expect(parseRepairGuideArgs(['fix-close', '--run', id])).toMatchObject({ command: 'fix-close', run: id });
    for (const bad of [['fix-close'], ['fix-close', '--run', id, '--json']]) expect(() => parseRepairGuideArgs(bad)).toThrow(/fix-close only --run and --apply/);
    expect(parseRepairGuideArgs(['fix-close', '--run', id, '--apply'])).toMatchObject({ run: id, apply: true });
    expect(() => parseRepairGuideArgs(['fix-stop', '--run', id, '--apply'])).toThrow(/--apply for fix-unmark and fix-close/);
    expect(() => parseRepairGuideArgs(['queue-check', '--run', id])).toThrow(/--run is for/);
    expect(() => parseRepairGuideArgs(['queue-check', '--fix-engine', 'on'])).toThrow(/is for settings/);
    expect(() => parseRepairGuideArgs(['settings', '--fix-engine', 'yes'])).toThrow(/needs on or off/);
  });

  it('title-check runs the backfill (optionally dry) or lists one series\' flags (DESIGN-055 D-05, PLAN-077 P4)', () => {
    expect(parseRepairGuideArgs(['title-check', '--backfill', '--dry-run', '--json'])).toMatchObject({
      command: 'title-check',
      backfill: true,
      dryRun: true,
      json: true,
    });
    expect(parseRepairGuideArgs(['title-check', '--flags', '1061'])).toMatchObject({ command: 'title-check', flagsSeriesId: 1061 });
    expect(() => parseRepairGuideArgs(['title-check'])).toThrow(/exactly one of --backfill or --flags/);
    expect(() => parseRepairGuideArgs(['title-check', '--backfill', '--flags', '1'])).toThrow(/exactly one/);
    expect(() => parseRepairGuideArgs(['title-check', '--flags', '1', '--dry-run'])).toThrow(/--dry-run goes with --backfill/);
    expect(() => parseRepairGuideArgs(['title-check', '--flags', 'x'])).toThrow(/whole number/);
    expect(() => parseRepairGuideArgs(['queue-check', '--backfill'])).toThrow(/are for title-check/);
  });

  it('prints the backfill counts, then one line per file whose name says it is another episode', () => {
    const lines = formatTitleCheckBackfill({
      dryRun: true,
      historyRecords: 22_500,
      historyFiles: 18_000,
      series: 950,
      filesJudged: 17_000,
      fromHistory: 16_500,
      fromSceneName: 500,
      noEvidence: 300,
      verdicts: { agrees: 9_000, disagrees: 1, ambiguous: 500, silent: 7_499 },
      written: 0,
      flagsOpened: 1,
      errors: 0,
      errorSamples: [],
      disagrees: [
        {
          seriesId: 1061,
          seriesTitle: 'Regular Show: The Lost Tapes',
          seasonNumber: 1,
          episodeFileId: 9024,
          episode: { episodeId: 118420, episodeNumber: 24, title: "Don's Back" },
          episodeIds: [118420],
          best: { episodeId: 118419, episodeNumber: 23, title: 'All You Can Fit' },
          score: 0,
          bestScore: 1,
          name: 'Regular.Show..The.Lost.Tapes.S01E24.All.You.Can.Fit.1080p.DSNP.WEB-DL.DDP5.1.H.264-AndreMor',
          nameFrom: 'history',
        },
      ],
    });
    expect(lines[0]).toMatch(/dry run, nothing written.*22500 import records/);
    expect(lines[2]).toBe('agrees 9000, disagrees 1, ambiguous 500, silent 7499; would open 1 flags, wrote 0 rows');
    expect(lines[3]).toBe(
      'Regular Show: The Lost Tapes S01E24 "Don\'s Back" -> S01E23 "All You Can Fit" (score 0.00, best 1.00) file 9024 ' +
        '[history]: Regular.Show..The.Lost.Tapes.S01E24.All.You.Can.Fit.1080p.DSNP.WEB-DL.DDP5.1.H.264-AndreMor',
    );
  });

  it('season-plan and season-run take placements, kept episodes, the digest and the Plex override (DESIGN-055 P4 decisions 18-24)', () => {
    expect(parseRepairGuideArgs(['season-plan', '--tvdb', '279257', '--season', '20'])).toMatchObject({ command: 'season-plan', tvdb: 279257, season: 20 });
    expect(
      parseRepairGuideArgs(['season-plan', '--tvdb', '1', '--season', '5', '--place', '14:13,19:21', '--place', '53-54:27-28', '--keep', '4,5', '--json']),
    ).toMatchObject({
      placements: [
        { from: [14], to: [13] },
        { from: [19], to: [21] },
        { from: [53, 54], to: [27, 28] },
      ],
      keep: [4, 5],
      json: true,
    });
    expect(
      parseRepairGuideArgs(['season-run', '--tvdb', '1', '--season', '5', '--place', '14:13', '--digest', 'abcdef0123456789', '--ignore-plex']),
    ).toMatchObject({ command: 'season-run', digest: 'abcdef0123456789', ignorePlex: true });
    expect(() => parseRepairGuideArgs(['season-run', '--tvdb', '1', '--season', '5'])).toThrow(/--digest/);
    expect(() => parseRepairGuideArgs(['season-plan', '--tvdb', '1'])).toThrow(/--season/);
    // P4 decision 35: the sides may name different counts, and a target may list episodes apart.
    expect(parseRepairGuideArgs(['season-plan', '--tvdb', '1', '--season', '5', '--place', '17:33-34,5-8:3-4,29-30:25+32'])).toMatchObject({
      placements: [
        { from: [17], to: [33, 34] },
        { from: [5, 6, 7, 8], to: [3, 4] },
        { from: [29, 30], to: [25, 32] },
      ],
    });
    expect(() => parseRepairGuideArgs(['season-plan', '--tvdb', '1', '--season', '5', '--place', '14-15'])).toThrow(/--place/);
    expect(() => parseRepairGuideArgs(['season-plan', '--tvdb', '1', '--season', '5', '--place', '14:13+13'])).toThrow(/--place/);
    expect(() => parseRepairGuideArgs(['season-plan', '--tvdb', '1', '--season', '5', '--ignore-plex'])).toThrow(/season-run/);
    expect(() => parseRepairGuideArgs(['season-plan', '--tvdb', '1', '--season', '5', '--shift', '11:+1'])).toThrow(/remap-plan/);
    expect(() => parseRepairGuideArgs(['remap-plan', '--tvdb', '1', '--season', '5', '--place', '1:2'])).toThrow(/season-plan/);
  });

  it('prints the season plan: steps, files that stay, files to place, the Plex check and the digest', () => {
    const ref = (n: number, title: string) => ({ id: 100 + n, episodeNumber: n, title, label: `S01E0${n} · ${title}` });
    const view = {
      seasonNumber: 1,
      seriesId: 777,
      seriesTitle: 'Show',
      steps: [
        { kind: 'park', fileId: 1, fileName: 'a.mkv', size: 1, releaseGroup: 'GRP', from: [ref(2, 'Bravo')], to: [{ ...ref(1, 'Special'), label: 'S00E01 · Special' }], why: 'name', nameSays: { name: 'Show.S01E02.Charlie', verdict: 'agrees', best: ref(3, 'Charlie') } },
      ],
      moved: 2,
      held: [{ fileId: 9, fileName: 'x.mkv', on: [ref(5, 'Echo')], reason: 'duplicate', names: ref(4, 'Delta'), name: 'Show.S01E05.Delta' }],
      unplaced: [{ fileId: 8, fileName: 'y.mkv', on: [ref(6, 'Foxtrot')], name: 'Show.S01E06', verdict: 'silent', suggestion: ref(7, 'Golf') }],
      open: [ref(7, 'Golf')],
      vacated: [],
      parking: { ...ref(1, 'Special'), label: 'S00E01 · Special', seasonNumber: 0 },
      parkings: [{ ...ref(1, 'Special'), label: 'S00E01 · Special', seasonNumber: 0 }],
      refusal: null,
      refusalDetail: null,
      digest: 'abc123',
      plexCheck: { servers: [{ server: 'haynestower', items: 7, followsTvdb: 7, differs: 0, unknown: 0 }], wrongAfter: [], worse: 0, ok: true },
      plexError: null,
      remapOn: true,
      refusalText: null,
    } as unknown as SeasonRemapView;
    const out = formatSeasonPlan('Show', view);
    expect(out).toContain('Show, season 1 (Sonarr series 777): 2 files move in 1 steps, passing through S00E01 · Special (season 0).');
    expect(out).toContain('Plex haynestower: 7 of 7 titled items carry the TVDB title (0 untitled).');
    expect(out).toContain('Plex check: ok (no move makes a Plex title worse).');
    expect(out).toContain('  1. park   S01E02 · Bravo -> S00E01 · Special [name; name agrees] Show.S01E02.Charlie');
    expect(out).toContain('stays S01E05 · Echo (duplicate), its name says S01E04 · Delta: Show.S01E05.Delta');
    expect(out).toContain('unplaced S01E06 · Foxtrot (name silent): Show.S01E06 -> suggestion --place 6:7');
    expect(out).toContain('digest abc123');
  });

  it('release-list reads a movie or one episode, read-only, optionally as JSON (DESIGN-055 D-06, PLAN-077 P5)', () => {
    expect(parseRepairGuideArgs(['release-list', '--tmdb', '9428'])).toMatchObject({ command: 'release-list', tmdb: 9428 });
    expect(parseRepairGuideArgs(['release-list', '--tvdb', '475718', '--episode', 'S01E11', '--json'])).toMatchObject({
      command: 'release-list',
      tvdb: 475718,
      episode: { season: 1, episode: 11 },
      json: true,
    });
    expect(() => parseRepairGuideArgs(['release-list', '--tvdb', '475718', '--season', '1'])).toThrow(/--episode/);
    expect(() => parseRepairGuideArgs(['search-plan', '--tmdb', '1', '--json'])).toThrow(/--json/);
  });

  it("release-grab is staff's Release Pick: it needs the row key release-list printed (DESIGN-055 P5 decision 14)", () => {
    expect(parseRepairGuideArgs(['release-grab', '--tvdb', '475718', '--episode', 'S01E11', '--key', '0123456789abcdef'])).toMatchObject({
      command: 'release-grab',
      key: '0123456789abcdef',
    });
    expect(() => parseRepairGuideArgs(['release-grab', '--tvdb', '475718', '--episode', 'S01E11'])).toThrow(/--key/);
    expect(() => parseRepairGuideArgs(['release-grab', '--tvdb', '475718', '--episode', 'S01E11', '--key', 'nope'])).toThrow(/16-character/);
    expect(() => parseRepairGuideArgs(['release-list', '--tmdb', '1', '--key', '0123456789abcdef'])).toThrow(/only it/);
  });

  it('prints the Release Pick preview: the counts, then each row with its reasons beside the *arr words', () => {
    const lines = formatReleaseList('Regular Show: The Lost Tapes', {
      status: 'list',
      kind: 'sonarr',
      targetLabel: 'S01E11 · Spice It Up',
      listId: null,
      searchedAt: '2026-10-13T11:00:00.000Z',
      download: null,
      reasonsVersion: 1,
      recommendedKey: 'aaaaaaaaaaaaaaaa',
      offers: 1,
      counts: { grab: 0, override: 1, notAllowed: 1, sources: 5, dropped: 3 },
      rows: [
        {
          key: 'aaaaaaaaaaaaaaaa', keys: ['aaaaaaaaaaaaaaaa'], title: 'Regular.Show.The.Lost.Tapes.S01E10.Spice.It.Up.1080p.HMAX.WEB-DL.DDP2.0.H.265-OldT',
          sizeBytes: 352_000_000, qualityName: 'WEBDL-1080p', qualityPlain: '1080p', languages: ['English'], customFormatScore: -9925,
          ageHours: 640, indexer: 'NZBgeek (Prowlarr)', protocol: 'usenet', releaseGroup: 'OldT', state: 'override', recommended: true,
          numberedAs: 'S01E10 · Stilt Walkers', evidence: { verdict: 'agrees', namedLabel: null }, holds: null,
          reasons: [
            { code: 'score_below_minimum', class: 'overridable', text: 'Lower quality than the library usually keeps', arrText: 'Custom Formats HMAX, x265 (HD) have score -9925 below Series profile minimum 0' },
          ],
        },
        {
          key: 'bbbbbbbbbbbbbbbb', keys: ['bbbbbbbbbbbbbbbb', 'cccccccccccccccc'], title: 'Regular.Show.The.Lost.Tapes.S01E11.1080p.AMZN.WEB-DL.DDP5.1.H.264.DUAL-BiOMA',
          sizeBytes: null, qualityName: 'WEBDL-1080p', qualityPlain: '1080p', languages: ['English'], customFormatScore: 75,
          ageHours: 369, indexer: 'DrunkenSlug (Prowlarr)', protocol: 'usenet', releaseGroup: 'BiOMA', state: 'not_allowed', recommended: false,
          numberedAs: null, evidence: { verdict: 'silent', namedLabel: null }, holds: null,
          reasons: [{ code: 'blocklisted', class: 'hard', text: 'Blocked after an earlier download of it failed or was removed', arrText: 'Release is blocklisted' }],
        },
        {
          key: 'dddddddddddddddd', keys: ['dddddddddddddddd'], title: 'Regular.Show.The.Lost.Tapes.S01E11E12.720p.WEB.H.264-JFF',
          sizeBytes: null, qualityName: 'WEBDL-720p', qualityPlain: '720p', languages: ['English'], customFormatScore: 0,
          ageHours: 10, indexer: 'NZBgeek (Prowlarr)', protocol: 'usenet', releaseGroup: 'JFF', state: 'override', recommended: false,
          numberedAs: null, evidence: { verdict: 'silent', namedLabel: null },
          holds: ['S01E11 · Spice It Up', 'S01E12 · Secret Menu Item'],
          reasons: [{ code: 'quality_not_wanted', class: 'overridable', text: 'Not a quality the library usually keeps (720p)', arrText: 'WEBDL-720p is not wanted in profile' }],
        },
      ],
    });
    expect(lines[0]).toBe('Regular Show: The Lost Tapes S01E11 · Spice It Up: list');
    expect(lines[1]).toMatch(/5 sources, 3 for other episodes or titles dropped; 0 grab, 1 override, 1 not allowed/);
    expect(lines[2]).toMatch(/^\* \[OVERRIDE\] Regular\.Show.*OldT \| WEBDL-1080p 0\.33 GB \| NZBgeek \(Prowlarr\) title:agrees \| key a{16}$/);
    expect(lines[3]).toBe(
      '      overridable: Lower quality than the library usually keeps  [Custom Formats HMAX, x265 (HD) have score -9925 below Series profile minimum 0]',
    );
    expect(lines[4]).toMatch(/^ {2}\[NOT ALLOWED\] .*BiOMA \| WEBDL-1080p \? \| DrunkenSlug \(Prowlarr\) \+1 more title:silent \| key b{16}$/);
    // P5 decision 17: a release that holds two missing episodes names both.
    expect(lines[7]).toBe('      holds: S01E11 · Spice It Up + S01E12 · Secret Menu Item');
  });

  it('copy-plan and copy-run name one episode, optionally the original, and need the digest and evidence (DESIGN-055 P4 decision 25)', () => {
    expect(parseRepairGuideArgs(['copy-plan', '--tvdb', '274453', '--episode', 'S20E03'])).toMatchObject({
      command: 'copy-plan',
      episode: { season: 20, episode: 3 },
    });
    expect(parseRepairGuideArgs(['copy-plan', '--tvdb', '1', '--episode', 'S06E10', '--copy-of', '13'])).toMatchObject({ copyOf: 13 });
    expect(
      parseRepairGuideArgs(['copy-run', '--tvdb', '1', '--episode', 'S06E10', '--digest', 'abcdef0123456789', '--evidence', 'subtitles match at 5:00']),
    ).toMatchObject({ command: 'copy-run', digest: 'abcdef0123456789', evidence: 'subtitles match at 5:00' });
    expect(() => parseRepairGuideArgs(['copy-run', '--tvdb', '1', '--episode', 'S06E10', '--digest', 'abcdef0123456789'])).toThrow(/--evidence/);
    expect(() => parseRepairGuideArgs(['copy-plan', '--tvdb', '1', '--season', '6'])).toThrow(/--episode/);
    expect(() => parseRepairGuideArgs(['copy-plan', '--tvdb', '1', '--episode', 'S06E10', '--evidence', 'subtitles match'])).toThrow(/copy-run/);
    expect(() => parseRepairGuideArgs(['season-plan', '--tvdb', '1', '--season', '6', '--copy-of', '3'])).toThrow(/copy-plan/);
  });

  it('audio-preference reads, and writes only with the digest it printed; language-plan and audio-scan read (DESIGN-055 P6)', () => {
    expect(parseRepairGuideArgs(['audio-preference', '--tvdb', '475718', '--episode', 'S01E12', '--language', 'ENG'])).toMatchObject({
      command: 'audio-preference',
      tvdb: 475718,
      episode: { season: 1, episode: 12 },
      language: 'eng',
    });
    expect(
      parseRepairGuideArgs(['audio-preference', '--tvdb', '1', '--season', '1', '--language', 'eng', '--digest', 'abcdef0123456789abcdef01']),
    ).toMatchObject({ season: 1, digest: 'abcdef0123456789abcdef01' });
    expect(parseRepairGuideArgs(['audio-preference', '--tmdb', '769', '--language', 'eng'])).toMatchObject({ tmdb: 769 });
    expect(() => parseRepairGuideArgs(['audio-preference', '--tvdb', '1', '--episode', 'S01E01'])).toThrow(/--language/);
    expect(() => parseRepairGuideArgs(['audio-preference', '--tvdb', '1', '--language', 'eng'])).toThrow(/--episode or --season/);
    expect(() => parseRepairGuideArgs(['audio-preference', '--tvdb', '1', '--episode', 'S01E01', '--language', 'english'])).toThrow(/three-letter/);
    expect(parseRepairGuideArgs(['language-plan', '--tvdb', '1', '--episode', 'S01E05', '--language', 'eng'])).toMatchObject({ command: 'language-plan' });
    expect(() => parseRepairGuideArgs(['language-plan', '--tvdb', '1', '--season', '1', '--language', 'eng'])).toThrow(/--episode/);
    expect(() => parseRepairGuideArgs(['language-plan', '--tvdb', '1', '--episode', 'S01E05', '--language', 'eng', '--digest', 'abcdef0123456789'])).toThrow(/--digest/);
    expect(parseRepairGuideArgs(['audio-scan'])).toMatchObject({ command: 'audio-scan' });
    expect(parseRepairGuideArgs(['audio-scan', '--json', '--apply-original', 'eng'])).toMatchObject({ json: true, applyOriginal: 'eng' });
    expect(() => parseRepairGuideArgs(['audio-scan', '--tvdb', '1'])).toThrow(/audio-scan takes only/);
    // DESIGN-055 P6 decision 14 (#955): the owner's household default, as staff.
    expect(parseRepairGuideArgs(['audio-scan', '--apply-household'])).toMatchObject({ command: 'audio-scan', household: true });
    expect(() => parseRepairGuideArgs(['audio-scan', '--apply-household', '--apply-original', 'eng'])).toThrow(/one of/);
    expect(
      parseRepairGuideArgs(['audio-preference', '--tvdb', '321285', '--episode', 'S01E01', '--language', 'eng', '--household']),
    ).toMatchObject({ household: true, language: 'eng' });
    expect(() => parseRepairGuideArgs(['language-plan', '--tvdb', '1', '--episode', 'S01E05', '--language', 'eng', '--household'])).toThrow(
      /--household is for audio-preference/,
    );
    expect(() => parseRepairGuideArgs(['preview', '--tmdb', '1', '--household'])).toThrow(/--apply-household is for audio-scan/);
    expect(() => parseRepairGuideArgs(['preview', '--tmdb', '1', '--language', 'eng'])).toThrow(/--language is for/);
    expect(() => parseRepairGuideArgs(['preview', '--tmdb', '1', '--apply-original', 'eng'])).toThrow(/--apply-original is for/);
  });

  it('prints the audio scan: one line per show, open ones first', () => {
    const lines = formatAudioScan({
      seriesScanned: 965,
      filesRead: 63647,
      findings: [
        {
          tvdbId: 74550, seriesId: 1, mediaItemId: null, title: 'Star Trek: Voyager', original: 'eng', filesWithOriginal: 154,
          filesFirstOther: 110, leadingLanguages: ['ger'], sample: { episodeId: 9, label: 'S02E01', fileName: 'x.mkv' }, plexDefault: 'ger',
          plex: [{ server: 'HaynesOps', current: '', unreachable: false }], preferenceSet: false,
          english: { files: 154, leadOther: 110, sample: { episodeId: 9, label: 'S02E01' } },
        },
        {
          tvdbId: 475718, seriesId: 1061, mediaItemId: null, title: 'Regular Show: The Lost Tapes', original: 'eng', filesWithOriginal: 20,
          filesFirstOther: 8, leadingLanguages: ['por'], sample: { episodeId: 2, label: 'S01E12', fileName: 'y.mkv' }, plexDefault: 'por',
          plex: [{ server: 'HaynesTower', current: 'en-US', unreachable: false }, { server: 'HaynesOps', current: 'en-US', unreachable: false }],
          preferenceSet: true,
          english: { files: 20, leadOther: 8, sample: { episodeId: 2, label: 'S01E12' } },
        },
      ],
    });
    expect(lines[0]).toBe('scanned 965 series with files (63647 files); 2 put another language ahead of the original one');
    expect(lines[1]).toBe(
      'OPEN tvdb 74550 Star Trek: Voyager | original eng | 110/154 files lead with ger | Plex starts S02E01 in ger | HaynesOps=account default',
    );
    expect(lines[2]).toMatch(/^set {2}tvdb 475718 .*HaynesTower=en-US HaynesOps=en-US$/);
  });

  it('ordering-plan and ordering-run name the show and Plex’s ordering, and the run needs the digest (ADR-114 C-08)', () => {
    expect(parseRepairGuideArgs(['ordering-plan', '--tvdb', '281414', '--ordering', 'tvdbAiring'])).toMatchObject({
      command: 'ordering-plan',
      tvdb: 281414,
      ordering: 'tvdbAiring',
    });
    expect(parseRepairGuideArgs(['ordering-run', '--tvdb', '281414', '--ordering', 'default', '--digest', 'abcdef0123456789'])).toMatchObject({
      ordering: '',
      digest: 'abcdef0123456789',
    });
    expect(() => parseRepairGuideArgs(['ordering-run', '--tvdb', '281414', '--ordering', 'tvdbAiring'])).toThrow(/--digest/);
    expect(() => parseRepairGuideArgs(['ordering-plan', '--tvdb', '281414', '--ordering', 'tvdb'])).toThrow(/--ordering needs/);
    expect(() => parseRepairGuideArgs(['ordering-plan', '--tvdb', '281414'])).toThrow(/--ordering/);
    expect(() => parseRepairGuideArgs(['season-plan', '--tvdb', '1', '--season', '1', '--ordering', 'tvdbAiring'])).toThrow(/--ordering is for/);
  });

  it('carry-status takes a carry or a show; carry-finish and carry-revert need the carry id (ADR-114 C-06, C-07)', () => {
    const id = '0f7c2a8e-1b2c-4d3e-8f9a-0b1c2d3e4f50';
    expect(parseRepairGuideArgs(['carry-status', '--carry', id])).toMatchObject({ command: 'carry-status', carry: id });
    expect(parseRepairGuideArgs(['carry-status', '--tvdb', '261511'])).toMatchObject({ command: 'carry-status', tvdb: 261511 });
    expect(parseRepairGuideArgs(['carry-finish', '--carry', id])).toMatchObject({ command: 'carry-finish', carry: id });
    expect(parseRepairGuideArgs(['carry-revert', '--carry', id])).toMatchObject({ command: 'carry-revert', carry: id });
    expect(() => parseRepairGuideArgs(['carry-finish', '--tvdb', '1'])).toThrow(/--carry/);
    expect(() => parseRepairGuideArgs(['carry-status'])).toThrow(/exactly one/);
    expect(() => parseRepairGuideArgs(['carry-revert', '--carry', 'nope'])).toThrow(/--carry needs/);
    expect(() => parseRepairGuideArgs(['season-run', '--tvdb', '1', '--season', '1', '--digest', 'abcdef01', '--carry', id])).toThrow(/--carry is for/);
  });

  it('prints a carry’s verification by account index, never a name', () => {
    const result: WatchCarryResult = {
      carryId: 'c-1',
      status: 'mismatch',
      accounts: {
        haynestower: {
          'account 1': { written: 3, failed: 0, watchedCarried: 2, resumesCarried: 1, cleanItems: 1, newViews: 0, lost: 0, mismatches: 0 },
          'account 2': { written: 1, failed: 1, watchedCarried: 0, resumesCarried: 0, cleanItems: 0, newViews: 1, lost: 0, mismatches: 1 },
        },
      },
      totals: { accounts: 2, written: 4, failed: 1, mismatches: 1, watchedCarried: 2, resumesCarried: 1, newViews: 1, lost: 0 },
      mismatchDetail: [
        { server: 'haynestower', account: 'account 2', ratingKey: '46420', episode: 'S1E7', want: { viewCount: 1, viewOffset: 0, lastViewedAt: null }, got: { viewCount: 0, viewOffset: 0, lastViewedAt: null } },
      ],
      droppedDetail: [],
    };
    const text = formatCarryResult(result);
    expect(text).toContain('Watch carry c-1: MISMATCH. 2 account(s) with state; 4 item(s) written (1 failed); 2 watched file(s) on their item');
    expect(text).toContain('  haynestower account 1: watched 2, resume 1, clean 1, written 3');
    expect(text).toContain('  haynestower account 2: watched 0, resume 0, clean 0, written 1, FAILED 1, new views 1, MISMATCH 1');
    expect(text).toContain('  mismatch haynestower account 2 S1E7 (item 46420): want plays 1 at 0 ms, got plays 0 at 0 ms');
    expect(text).toContain('carry-finish --carry c-1');
  });

  it('copy-plan takes a multi-episode copy-of as a range or a list (DESIGN-055 P4 decision 37)', () => {
    expect(parseRepairGuideArgs(['copy-plan', '--tvdb', '272472', '--episode', 'S06E48', '--copy-of', '46-47'])).toMatchObject({ copyOf: [46, 47] });
    expect(parseRepairGuideArgs(['copy-plan', '--tvdb', '272472', '--episode', 'S05E29', '--copy-of', '25+32'])).toMatchObject({ copyOf: [25, 32] });
    expect(parseRepairGuideArgs(['copy-plan', '--tvdb', '272472', '--episode', 'S05E11', '--copy-of', '20'])).toMatchObject({ copyOf: 20 });
    expect(() => parseRepairGuideArgs(['copy-plan', '--tvdb', '1', '--episode', 'S01E01', '--copy-of', 'x'])).toThrow(/--copy-of/);
  });

  it('replace-plan reads one slot; replace-run needs the key, the digest and the evidence (DESIGN-055 P4 decision 38)', () => {
    expect(parseRepairGuideArgs(['replace-plan', '--tvdb', '76703', '--episode', 'S03E01'])).toMatchObject({ command: 'replace-plan', episode: { season: 3, episode: 1 } });
    expect(
      parseRepairGuideArgs(['replace-run', '--tvdb', '320725', '--episode', 'S01E01', '--key', '0123456789abcdef', '--digest', 'abcdef0123456789', '--evidence', 'title card reads Motor Lab', '--same-as', 'S03E01,S03E02']),
    ).toMatchObject({ command: 'replace-run', key: '0123456789abcdef', sameAs: [{ season: 3, episode: 1 }, { season: 3, episode: 2 }] });
    expect(() => parseRepairGuideArgs(['replace-run', '--tvdb', '1', '--episode', 'S01E01', '--digest', 'abcdef01', '--evidence', 'a long enough note'])).toThrow(/--key/);
    expect(() => parseRepairGuideArgs(['replace-plan', '--tvdb', '1', '--episode', 'S01E01', '--same-as', 'S03E01'])).toThrow(/replace-run/);
    expect(() => parseRepairGuideArgs(['copy-plan', '--tvdb', '1', '--episode', 'S01E01', '--same-as', 'S03E01'])).toThrow(/--same-as is for replace-run/);
  });

  it('replace takes a slot of several files, parts, many slots from one plan, and a batch run (DESIGN-055 P4 decision 38)', () => {
    expect(
      parseRepairGuideArgs(['replace-run', '--tvdb', '320725', '--episode', 'S01E33', '--also', '34', '--key', '0123456789abcdef,fedcba9876543210', '--digest', 'abcdef0123456789', '--evidence', 'subtitles name two Season 3 stories', '--same-as', '33:S03E65,34:S03E67']),
    ).toMatchObject({
      also: [34],
      key: '0123456789abcdef,fedcba9876543210',
      sameAs: [{ season: 3, episode: 65, copyOf: 33 }, { season: 3, episode: 67, copyOf: 34 }],
    });
    expect(parseRepairGuideArgs(['replace-plan', '--tvdb', '1', '--season', '1', '--slots', '1,3,33+34'])).toMatchObject({
      slots: [{ episode: 1, also: [] }, { episode: 3, also: [] }, { episode: 33, also: [34] }],
    });
    expect(() => parseRepairGuideArgs(['replace-plan', '--tvdb', '1', '--season', '1'])).toThrow(/--slots/);
    expect(() => parseRepairGuideArgs(['release-grab', '--tvdb', '1', '--episode', 'S01E01', '--key', '0123456789abcdef,fedcba9876543210'])).toThrow(/only replace-run/);
    const batch = JSON.stringify([{ slot: '33+34', keys: ['0123456789abcdef'], digest: 'abcdef0123456789', evidence: 'subtitles name two Season 3 stories', sameAs: ['33:S03E65', '34:S03E67'] }]);
    expect(parseRepairGuideArgs(['replace-batch', '--tvdb', '1', '--season', '1', '--batch', batch, '--pause-ms', '0'])).toMatchObject({
      pauseMs: 0,
      batch: [{ episode: 33, also: [34], keys: ['0123456789abcdef'], sameAs: [{ season: 3, episode: 65, copyOf: 33 }, { season: 3, episode: 67, copyOf: 34 }] }],
    });
    expect(() => parseRepairGuideArgs(['replace-batch', '--tvdb', '1', '--season', '1', '--batch', '[{"slot":"1","keys":["x"]}]'])).toThrow(/keys/);
    expect(() => parseRepairGuideArgs(['copy-plan', '--tvdb', '1', '--episode', 'S01E01', '--also', '2'])).toThrow(/replace commands/);
  });

  it('refuses what it does not understand', () => {
    expect(parseRepairGuideArgs([])).toBe('help');
    expect(() => parseRepairGuideArgs(['delete'])).toThrow(/unknown command/);
    expect(() => parseRepairGuideArgs(['preview', '--tmdb', '1', '--tvdb', '2'])).toThrow(/exactly one/);
    expect(() => parseRepairGuideArgs(['preview', '--tvdb', '2'])).toThrow(/--episode or --season/);
    expect(() => parseRepairGuideArgs(['settings', '--set', 'everything=on'])).toThrow(/unknown remedy/);
    expect(() => parseRepairGuideArgs(['settings', '--set', 'season_guard=yes'])).toThrow(/=on or =off/);
    expect(() => parseRepairGuideArgs(['preview', '--tmdb', '1', '--episode', 'S1'])).toThrow(/S01E05/);
  });
  it('private multipart selectors derive scope and reject public target/actor flags', () => {
    const parent='fix:11111111-1111-4111-8111-111111111111',part='22222222-2222-4222-8222-222222222222';
    expect(parseRepairGuideArgs(['replace-part-plan','--parent',parent,'--part',part])).toMatchObject({ command:'replace-part-plan',part,parent:{kind:'fix'} });
    expect(parseRepairGuideArgs(['replace-part-run','--parent',parent,'--part',part,'--digest','abcdef0123456789','--evidence','Actual physical source proof'])).toMatchObject({command:'replace-part-run',part});
    expect(parseRepairGuideArgs(['replace-retry-plan','--parent',parent,'--failed-download','dl-actual'])).toMatchObject({failedDownload:'dl-actual'});
    expect(()=>parseRepairGuideArgs(['replace-part-plan','--parent',parent,'--part',part,'--tvdb','320725'])).toThrow();
    expect(()=>parseRepairGuideArgs(['replace-part-run','--parent',parent,'--part',part])).toThrow(/replace-part-run.*reviewed --digest/);
    expect(()=>parseRepairGuideArgs(['replace-part-plan','--parent',parent,'--part','invalid/id'])).toThrow('--part needs the stored part id');
    expect(()=>parseRepairGuideArgs(['replace-retry-plan','--parent',parent,'--failed-download','invalid/id'])).toThrow('--failed-download needs the failed download id');
    expect(()=>parseRepairGuideArgs(['preview','--tmdb','1','--part',part])).toThrow('--part belongs only to replace-part commands');
    expect(()=>parseRepairGuideArgs(['replace-retry-plan','--parent',parent,'--failed-download','dl-actual','--episode','S01E13'])).toThrow();
  });

});

describe('fix-plan and fix-census output (DESIGN-055 D-16 step 1)', () => {
  const settings = { propers: 'doNotPrefer', recycleBinSet: false, mediaInfoOn: true, unmonitorsDeleted: false, hardlinksOn: true, searchesAfterFailure: false };
  const SPARE = { episodeId: 620, seasonNumber: 6, label: 'S06E20', monitored: true, aired: true };
  const plan: EpisodeFixPlan = {
    seriesId: 700,
    title: 'Ghosts (US)',
    episodes: [{ id: 603, label: 'S06E03' }],
    file: { id: 9003, size: 2_429_379_257, runtimeSeconds: 1272, group: 'OLD', quality: 'WEBDL-1080p', names: [] },
    diagnosis: {
      cause: 'same_as_another_episode',
      remedy: 'replace',
      wrongContent: true,
      nameDisagrees: false,
      needsLanguages: ['eng', 'jpn'],
      repeat: false,
      before: [],
      evidence: [{ source: 'twin', finding: "same length and 2,408 bytes apart from S06E01's file", proves: 'the two are likely the same' }],
      twins: [{ fileId: 9001, episodes: 'S06E01', sizeDifference: 2408, runtimeSeconds: 1272 }],
    },
    releases: null,
    place: { kind: 'spare', episodes: [SPARE], alternatives: 1, usable: [SPARE] },
    sparesLeftOut: { would_complete_season: 2 },
    seerrRequests: null,
    settings,
    downloadClient: { id: 1, name: 'SABnzbd', at: 'sabnzbd.downloads:8080' },
    couldNotTell: ['Which release it would take: no search was run.'],
  };

  it('says what is wrong, why, where a copy is checked, and what it could not tell', () => {
    const text = formatFixPlan(plan);
    expect(text).toContain('nothing was changed');
    expect(text).toContain('What is wrong: the file is likely the same as another episode');
    expect(text).toContain("2,408 bytes apart from S06E01's file");
    expect(text).toContain('Checked on: S06E20');
    expect(text).toContain('must have sound in: English or Japanese');
    expect(text).not.toContain('cannot start');
    expect(formatFixPlan({ ...plan, settings: { ...settings, searchesAfterFailure: true } })).toContain('A Fix cannot start while Sonarr searches again by itself');
    expect(text).toContain('2 would complete season');
    expect(text).toContain("Downloads with: SABnzbd, Sonarr's own choice for this show, which this app reads\n");
    expect(formatFixPlan(plan, 'it answers and lists 3 job(s)')).toContain('which this app reads; it answers and lists 3 job(s)\n');
    const other = formatFixPlan({ ...plan, downloadClient: { why: 'Sonarr sends this show\'s downloads to "Fast", and this app cannot look into that client.' } });
    expect(other).toContain('A Fix cannot download for this show. Sonarr sends this show\'s downloads to "Fast"');
    expect(other).not.toContain('Downloads with');
    expect(text).toContain('Could not tell:\n  Which release');
    expect(text).not.toContain('Releases:');
  });

  it('lists the release it would take, the drops by reason, and no place to check a copy', () => {
    const dropped = [1, 2, 3, 4].map((n) => ({ title: `Old.${n}`, indexer: null, why: 'tried_before' as const, detail: null }));
    const text = formatFixPlan({
      ...plan,
      releases: {
        searched: 5,
        otherEpisodes: 0,
        dropped,
        ranked: [{ key: 'k', title: 'New.S06E03', group: 'NEW', quality: 'WEBDL-1080p', sizeBytes: 1_048_576, indexer: 'I', titleVerdict: 'agrees', override: false, offer: {} as never }],
      },
      place: { kind: 'none', why: 'this show has no spare episode a run may use', because: 'show' },
    });
    expect(text).toContain("would take: New.S06E03 (WEBDL-1080p, 1.0 MiB, I; the name has this episode's title)");
    expect(text).toContain('dropped 4: already tried in the last 30 days');
    expect(text).toContain('and 1 more');
    expect(text).toContain('This would go to staff before anything is downloaded');
  });

  it('says what a run on the staging show would do, and when one could not start now (D-16 decision 16)', () => {
    const on = (n: number) => ({ episodeId: 8800 + n, seasonNumber: 1, label: `S01E0${n}`, monitored: false, aired: true });
    const show = { kind: 'show' as const, seriesId: 88, title: 'Hot Show', episodes: [on(1)], safe: [on(2)], inUseBy: null };
    const text = formatFixPlan({ ...plan, place: show });
    expect(text).toContain('Every episode of this show has a file, so the copy would be checked on the staging show, Hot Show: S01E01 (episode 8801).');
    expect(text).toContain('The current file is copied to S01E02 (episode 8802) there first, before anything is searched or downloaded.');
    expect(text).toContain('once the new file is on the episode and no other download waits for the episode');
    expect(text).toContain('has no file for a moment, or for about two minutes if something stops just then');
    expect(text).not.toContain('would wait for it');
    expect(formatFixPlan({ ...plan, place: { ...show, inUseBy: 'run-1' } })).toContain('Fix run run-1 is using the staging show now, so this one would wait for it.');
    const none = formatFixPlan({ ...plan, place: { kind: 'none', because: 'staging', why: 'The staging show is not ready.' } });
    expect(none).toContain('No place to check a copy: The staging show is not ready. A press is answered with "Try again later", and nothing is downloaded.');
    expect(none).not.toContain('would go to staff');
  });

  it('prints the census with its failures', () => {
    const census: FixCensus = {
      seriesRead: 2,
      seriesFailed: ['Broken Show: timed out'],
      files: 7,
      spares: { seriesWithPlain: 2, seriesWithPlainUnmonitored: 1, seriesWithUsable: 1, usableOnlyByCompletingASeason: 1, seerrRead: true, seriesWithNone: 1, continuingWithNone: 0, filesInSeriesWithNone: 3, filesWithNoPlace: 4, multiEpisodeFilesWithNoPlace: 1, largestWithNone: [{ title: 'Full', files: 3 }] },
      runtimes: { unknown: 0, sameSecond: 4, lengthSaysNothing: 4 },
      twins: { ignored: 9, manyInShow: ['Cops'], sameLengthPairsWithin: [{ bytes: 0, pairs: 0 }, { bytes: 4_096, pairs: 1 }], closeSizeOtherLength: 0, pairs: [{ show: 'Ghosts (US)', seriesId: 700, a: 'S06E03', b: 'S06E01', sizeDifference: 2408, runtimeSeconds: 1272 }] },
      settings,
      clients: [{ client: 'SABnzbd', why: null, shows: 3, files: 9 }, { client: null, why: 'Because.', shows: 2, files: 7 }],
      connections: [{ name: 'Chat', implementation: 'Discord', tagged: false, events: ['onGrab'] }],
    };
    const text = formatFixCensus(census);
    expect(text).toContain('Ghosts (US): S06E03 and S06E01, 2408 bytes apart, 1272 seconds');
    expect(text).toContain('at most 4 KiB apart: 1 pair(s)');
    expect(text).toContain('9 more within 4 KiB are not believed');
    expect(text).toContain('1 only have a spare that would complete its season');
    expect(formatFixCensus({ ...census, spares: { ...census.spares, seerrRead: false } })).toContain('Seerr was not read');
    expect(text).toContain('files with no place to check a new copy: 4, of which 1 hold several episodes');
    expect(text).toContain('Chat (Discord): onGrab');
    expect(text).toContain('a Fix may download with SABnzbd: 3 show(s), 9 file(s)\n  no Fix for 2 show(s), 7 file(s): Because.');
    expect(text).toContain('Broken Show: timed out');
  });
});
