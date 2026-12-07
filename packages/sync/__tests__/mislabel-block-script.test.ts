// ADR-110 C-04, C-05, ADR-113 / DESIGN-055 D-05, P4 decision 17, Q-10 ruling (PLAN-077 P4) — the Mislabel Block's
// in-cluster tool. The ADR-126 dry run is tested with read stubs.
import { ArrParseError, type SonarrEpisode, type SonarrParse, type SonarrSeries } from '@hnet/arr';
import { describe, expect, it, vi } from 'vitest';
import { main as runMislabelBlock, parseMislabelBlockArgs } from '../src/scripts/mislabel-block';
import { runOffSeasonCheck } from '../src/scripts/mislabel-off-season-check';

describe('mislabel-block.ts arguments', () => {
  it('lists, adopts, reconciles, and accepts a staff re-map\'s offer', () => {
    expect(parseMislabelBlockArgs(['list'])).toEqual({ command: 'list', state: 'active' });
    expect(parseMislabelBlockArgs(['adopt', '--series', '1061', '--group', 'BiOMA', '--dry-run'])).toEqual({
      command: 'adopt',
      seriesId: 1061,
      group: 'BiOMA',
      dryRun: true,
    });
    expect(parseMislabelBlockArgs(['reconcile'])).toEqual({ command: 'reconcile', dryRun: false });
    expect(
      parseMislabelBlockArgs(['offer', '--repair', 'C6975011-B638-4EB9-8822-79DA4606BE84', '--group', 'ROWSDOWER']),
    ).toEqual({ command: 'offer', repairRequestId: 'c6975011-b638-4eb9-8822-79da4606be84', group: 'ROWSDOWER' });
    expect(() => parseMislabelBlockArgs(['offer', '--group', 'X'])).toThrow(/offer needs --repair and --group/);
    expect(() => parseMislabelBlockArgs(['offer', '--repair', 'nope', '--group', 'X'])).toThrow(/repair request id/);
    expect(() => parseMislabelBlockArgs(['reconcile', '--repair', 'c6975011-b638-4eb9-8822-79da4606be84'])).toThrow(/only --dry-run/);
  });

  it('adds a mislabelled name as staff, or adopts one from the hand profile (ADR-113)', () => {
    expect(parseMislabelBlockArgs(['add-name', '--series', '1061', '--pair', 'S01E11 Secret Menu', '--dry-run'])).toEqual({
      command: 'add-name',
      seriesId: 1061,
      kind: 'pair',
      name: 'S01E11 Secret Menu',
      origin: 'staff',
      dryRun: true,
    });
    expect(parseMislabelBlockArgs(['add-name', '--series', '1061', '--double', 'S01E13E14'])).toMatchObject({
      kind: 'double',
      name: 'S01E13E14',
      origin: 'staff',
      dryRun: false,
    });
    expect(parseMislabelBlockArgs(['adopt', '--series', '1061', '--alias', ' Regular Show Die verlorenen Videos '])).toEqual({
      command: 'add-name',
      seriesId: 1061,
      kind: 'alias',
      name: 'Regular Show Die verlorenen Videos',
      origin: 'adoption',
      dryRun: false,
    });
    // `adopt --group` is unchanged.
    expect(parseMislabelBlockArgs(['adopt', '--series', '1061', '--group', 'BiOMA'])).toMatchObject({ command: 'adopt', group: 'BiOMA' });
    expect(() => parseMislabelBlockArgs(['add-name', '--series', '1061'])).toThrow(/add-name needs one of --pair, --double or --alias/);
    expect(() => parseMislabelBlockArgs(['add-name', '--series', '1061', '--group', 'BiOMA'])).toThrow(/add-name needs one of/);
    expect(() => parseMislabelBlockArgs(['add-name', '--pair', 'S01E11 Secret Menu'])).toThrow(/add-name needs --series/);
    expect(() => parseMislabelBlockArgs(['adopt', '--series', '1061', '--group', 'BiOMA', '--pair', 'S01E11 X'])).toThrow(
      /adopt needs one of --group, --pair, --double or --alias/,
    );
    expect(() => parseMislabelBlockArgs(['add-name', '--series', '1061', '--pair', 'S01E11 X', '--alias', 'Y'])).toThrow(/give one of/);
    expect(() => parseMislabelBlockArgs(['add-name', '--series', '1061', '--pair', '--dry-run'])).toThrow(/--pair needs the name/);
    expect(() => parseMislabelBlockArgs(['list', '--alias', 'Y'])).toThrow(/list takes only --state/);
    expect(() => parseMislabelBlockArgs(['reconcile', '--double', 'S01E13E14'])).toThrow(/takes no --pair/);
  });
});

const offSeasonAlias = 'Pokemon Horizons The Series';
const offSeasonObserved =
  'Pokemon.Horizons.The.Series.S03E34.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid';
const offSeasonHome = 'Pokemon.Horizons.The.Series.S01E01.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid';
const offSeasonScene = 'Pokemon.Horizons.The.Series.S25E01.1080p.WEB-DL-GRP';
const offSeasonOriginal = 'Pokemon.S03E34.Hour.of.the.Houndour.DUBBED.480p.WEBRip.AAC.2.0.x264-SRS';
const generated34 = 'Pokemon.Horizons.The.Series.S03E34.1080p.WEB-DL-GRP';
const generated04 = 'Pokemon.Horizons.The.Series.S04E02.1080p.WEB-DL-GRP';
const generated30 = 'Pokemon.Horizons.The.Series.S30E01.1080p.WEB-DL-GRP';
const observed30 = generated30.replace('-GRP', '-Emmid');
const offSeasonArgs = [
  'off-season-check',
  '--series',
  '549',
  '--alias',
  offSeasonAlias,
  '--seasons',
  '3',
  '--observed',
  offSeasonObserved,
  '--home-s01',
  offSeasonHome,
  '--home-scene',
  offSeasonScene,
  '--control',
  offSeasonOriginal,
];

function offSeasonReaders(otherOutsideTitles: readonly string[] = []) {
  const series: SonarrSeries = {
    id: 549,
    title: 'Pokémon',
    sortTitle: 'Pokémon',
    tvdbId: 76703,
    year: 1997,
    monitored: true,
    monitorNewItems: 'all',
    qualityProfileId: 1,
    rootFolderPath: '/tv',
    path: '/tv/Pokemon',
    tags: [],
    statistics: { episodeCount: 0, episodeFileCount: 0, totalEpisodeCount: 0, sizeOnDisk: 0 },
    seriesType: 'standard',
    seasonFolder: true,
    status: 'continuing',
    ended: false,
    added: '2026-12-05T00:00:00Z',
    alternateTitles: [{ title: offSeasonAlias, sceneSeasonNumber: 25 }],
  };
  const episode = (id: number, seasonNumber: number, episodeNumber: number): SonarrEpisode => ({
    id,
    seriesId: 549,
    seasonNumber,
    episodeNumber,
    title: '',
    hasFile: true,
    monitored: true,
  });
  const home: SonarrParse = {
    series: { id: 549 },
    episodes: [{ id: 50301, seasonNumber: 20, episodeNumber: 1, sceneSeasonNumber: 25 }],
  };
  const outside: SonarrParse = {
    series: { id: 549 },
    episodes: [{ id: 49232, seasonNumber: 3, episodeNumber: 34, sceneSeasonNumber: 3 }],
  };
  const mappings = new Map<string, SonarrParse>([
    [offSeasonHome, home],
    [offSeasonScene, home],
    [offSeasonObserved, outside],
    [generated34, outside],
    [generated04, outside],
    [generated30, home],
    [observed30, home],
  ]);
  for (const title of otherOutsideTitles) mappings.set(title, outside);
  return {
    episode,
    home,
    reader: {
      getSeriesById: vi.fn(async () => series),
      listEpisodes: vi.fn(async () => [
        episode(49232, 3, 34),
        episode(49999, 4, 2),
        episode(50301, 20, 1),
        episode(60000, 30, 1),
      ]),
      parseReleaseTitle: vi.fn(async (title: string): Promise<SonarrParse> => {
        const mapping = mappings.get(title);
        if (mapping === undefined) throw new Error('unexpected parse ' + title);
        return mapping;
      }),
    },
  };
}

describe('mislabel-block.ts off-season-check', () => {
  it('parses exact repeated observed names and optional controls', () => {
    const emmid32 = offSeasonObserved.replace('S03E34', 'S03E32');
    expect(parseMislabelBlockArgs([...offSeasonArgs, '--observed', emmid32])).toEqual({
      command: 'off-season-check',
      seriesId: 549,
      alias: offSeasonAlias,
      postedSeasons: [3],
      observed: [offSeasonObserved, emmid32],
      homeS01: offSeasonHome,
      homeScene: offSeasonScene,
      controls: [offSeasonOriginal],
    });
  });

  it.each([
    ['--series', '1'],
    ['--alias', 'Other Alias'],
    ['--group', 'GRP'],
    ['--observed'],
    ['--control', '--seasons'],
    ['--control', 'one\ntwo'],
    ['extra'],
  ])('rejects duplicate, foreign or malformed flags (%s)', (...tail) => {
    expect(() => parseMislabelBlockArgs([...offSeasonArgs, ...tail])).toThrow();
  });

  it.each(['3,', '3,,5', '3,03', '3, 5', '3e1', '1000'])(
    'rejects malformed season input (%s)',
    (season) => {
      const argv = [...offSeasonArgs];
      argv[argv.indexOf('--seasons') + 1] = season;
      expect(() => parseMislabelBlockArgs(argv)).toThrow(/--seasons/);
    },
  );

  it.each(['--apply', '--apply=true'])('explicitly refuses %s', (flag) => {
    expect(() => parseMislabelBlockArgs([...offSeasonArgs, flag])).toThrow(
      'not available: storage and revalidation are a separate story',
    );
  });

  it('reads each required title verbatim and prints the block, destinations and control matches', async () => {
    const args = parseMislabelBlockArgs(offSeasonArgs);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader } = offSeasonReaders();
    const result = await runOffSeasonCheck(args, reader);
    expect(reader.getSeriesById.mock.calls).toEqual([[549]]);
    expect(reader.listEpisodes.mock.calls).toEqual([[549]]);
    expect(reader.parseReleaseTitle.mock.calls).toEqual([
      [offSeasonHome],
      [offSeasonScene],
      [offSeasonObserved],
      [generated34],
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('Alias\t' + offSeasonAlias);
    expect(result.output).toContain('Scene season\t25\nHome Season\t20');
    expect(result.output).toContain(offSeasonObserved + '\t549\tS03E34\toutside');
    expect(result.output).toContain(offSeasonScene + '\t549\tS20E01\tinside');
    expect(result.output).toContain('Posted season\tVerdict\tReason\tCANDIDATE');
    expect(result.output).toContain(
      'Sonarr mapping is known only for the resolved probe strings. ' +
        'Raw candidate matching was checked in JavaScript only.',
    );
    expect(result.output).toContain(
      'Native .NET evaluation (DESIGN-055 Q-14) and Sonarr parser behaviour with trailing text remain unresolved.',
    );
    expect(result.output).toMatch(/3\tblock\tall_outside_home\t\/\^Pokemon[^\n]+s0\?3e0\?34/);
    expect(result.output).toContain('observed\t' + offSeasonObserved + '\tS3');
    expect(result.output).toContain('home_s01\t' + offSeasonHome + '\tno match');
    expect(result.output).toContain('home_scene\t' + offSeasonScene + '\tno match');
    expect(result.output).toContain('control\t' + offSeasonOriginal + '\tno match');
    expect(result.output).not.toContain('WARNING');
  });

  it('exits 2 before parse reads or candidate output for conflicting episode IDs', async () => {
    const { episode, reader } = offSeasonReaders();
    const series = await reader.getSeriesById();
    const rows = [episode(10, 3, 35), episode(10, 3, 34), episode(20, 20, 1)];
    const observed = 'Alias.S03E34.Actual';
    const home = { series: { id: 549 }, episodes: [rows[2]] };
    const outside = { series: { id: 549 }, episodes: [rows[1]] };
    const parses = new Map([
      ['Alias.S01E01.1080p.WEB-DL-GRP', home],
      ['Alias.S25E01.1080p.WEB-DL-GRP', home],
      ['Alias.S03E35.1080p.WEB-DL-GRP', home],
      ['Alias.S03E34.1080p.WEB-DL-GRP', outside],
      [observed, outside],
    ]);
    const fetch = vi.fn(async (href: string) => {
      const url = new URL(href);
      if (url.pathname === '/api/v3/series/549') {
        return Response.json({
          ...series,
          alternateTitles: [{ title: 'Alias', sceneSeasonNumber: 25 }],
        });
      }
      if (url.pathname === '/api/v3/episode') return Response.json(rows);
      const parse = parses.get(url.searchParams.get('title') ?? '');
      if (url.pathname === '/api/v3/parse' && parse) return Response.json(parse);
      throw new Error('unexpected Sonarr read ' + url.pathname);
    });
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('SONARR_URL', 'http://sonarr.test');
    vi.stubEnv('SONARR_API_KEY', 'offline-fixture');
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(
        runMislabelBlock([
          'off-season-check',
          '--series', '549',
          '--alias', 'Alias',
          '--seasons', '3',
          '--observed', observed,
        ]),
      ).resolves.toBe(2);
      expect(stderr).toHaveBeenCalledExactlyOnceWith(
        'mislabel-block: Sonarr episode inventory conflict for episode ID 10 in S3E35 and S3E34',
      );
      expect(stdout).not.toHaveBeenCalled();
      expect(fetch.mock.calls.map(([href]) => new URL(href).pathname)).toEqual([
        '/api/v3/series/549',
        '/api/v3/episode',
      ]);
    } finally {
      stderr.mockRestore();
      stdout.mockRestore();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it('warns for every observed name the printed candidate leaves unmatched', async () => {
    const unlistedEpisode = offSeasonObserved.replace('S03E34', 'S03E999');
    const longPadding = offSeasonObserved.replace('S03E34', 'S003E34');
    const args = parseMislabelBlockArgs([
      ...offSeasonArgs,
      '--observed', unlistedEpisode,
      '--observed', longPadding,
    ]);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader } = offSeasonReaders([unlistedEpisode, longPadding]);
    const result = await runOffSeasonCheck(args, reader);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain('3\tblock\tall_outside_home\t/^Pokemon');
    expect(result.output).toContain(
      'An observed name whose posted episode is absent from that library season can pass its mapping check. ' +
        'The candidate leaves that name unmatched.',
    );
    const warnings = result.output.split('\n').filter((line) => line.startsWith('WARNING'));
    expect(warnings).toEqual(
      [unlistedEpisode, longPadding].map(
        (title) => 'WARNING S3 candidate leaves this observed title unmatched in JavaScript\t' + title,
      ),
    );
    for (const title of [unlistedEpisode, longPadding]) {
      expect(result.output).toContain(title + '\t549\tS03E34\toutside\t-');
      expect(result.output).toContain('observed\t' + title + '\tno match');
    }
  });

  it('omits a candidate that matches a supplied protected release name', async () => {
    const protectedTitle = 'Pokemon.Horizons.The.Series.S03E34.Adventures.S01E01.1080p.WEB-DL-GRP';
    const args = parseMislabelBlockArgs([...offSeasonArgs, '--control', protectedTitle]);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader } = offSeasonReaders();
    const result = await runOffSeasonCheck(args, reader);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('3\tno_action\tcontrol_matched\t-');
    expect(result.output).toContain('control\t' + protectedTitle + '\tno candidate term');
    expect(result.output).not.toContain('/^Pokemon');
    expect(reader.parseReleaseTitle).not.toHaveBeenCalledWith(protectedTitle);
  });

  it('omits S04 when only S03 has an exact observed release name', async () => {
    const argv = [...offSeasonArgs];
    argv[argv.indexOf('--seasons') + 1] = '3,4';
    const args = parseMislabelBlockArgs(argv);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader } = offSeasonReaders();
    const result = await runOffSeasonCheck(args, reader);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('3\tblock\tall_outside_home\t/^Pokemon');
    expect(result.output).toContain('4\tno_action\tmissing_probe / no observed release name for this season\t-');
    expect(result.output.match(/\/\^Pokemon/g)).toHaveLength(1);
    expect(reader.parseReleaseTitle).not.toHaveBeenCalledWith(generated04);
  });

  it('keeps the proved term while reporting no action for a corrected second season', async () => {
    const argv = [...offSeasonArgs, '--observed', observed30];
    argv[argv.indexOf('--seasons') + 1] = '3,30';
    const args = parseMislabelBlockArgs(argv);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader } = offSeasonReaders();
    const result = await runOffSeasonCheck(args, reader);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('3\tblock\tall_outside_home\t/^Pokemon');
    expect(result.output).toContain('30\tno_action\tfully_corrected\t-');
    expect(result.output.match(/\/\^Pokemon/g)).toHaveLength(1);
  });

  it('returns no action without a term if the exact observed title moves home', async () => {
    const args = parseMislabelBlockArgs(offSeasonArgs);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader, home } = offSeasonReaders();
    reader.parseReleaseTitle
      .mockResolvedValueOnce(home)
      .mockResolvedValueOnce(home)
      .mockResolvedValueOnce(home);
    const result = await runOffSeasonCheck(args, reader);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('3\tno_action\tpartial_correction\t-');
    expect(result.output).not.toContain('/^Pokemon');
  });

  it('shows the supplied controls when an alias was removed and skips all parse reads', async () => {
    const args = parseMislabelBlockArgs(offSeasonArgs);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader } = offSeasonReaders();
    const series = await reader.getSeriesById();
    reader.getSeriesById.mockResolvedValue({ ...series, alternateTitles: [] });
    const result = await runOffSeasonCheck(args, reader);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('3\tno_action\talias_not_listed\t-');
    expect(result.output).toContain('home_s01\t' + offSeasonHome + '\tno candidate term');
    expect(result.output).toContain('home_scene\t' + offSeasonScene + '\tno candidate term');
    expect(reader.parseReleaseTitle).not.toHaveBeenCalled();
  });

  it('treats an unmapped parse 404 as no action and exits 1', async () => {
    const args = parseMislabelBlockArgs(offSeasonArgs);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader, home } = offSeasonReaders();
    reader.parseReleaseTitle
      .mockResolvedValueOnce(home)
      .mockResolvedValueOnce(home)
      .mockResolvedValueOnce(null); // parseReleaseTitle translates a 404 into null.
    const result = await runOffSeasonCheck(args, reader);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain(offSeasonObserved + '\t-\t-\tunproved\tunknown_mapping');
    expect(result.output).toContain('3\tno_action\tunknown_mapping\t-');
    expect(result.output).not.toContain('/^Pokemon');
  });

  it('reports a malformed parse as unknown_mapping and exits with an error', async () => {
    const args = parseMislabelBlockArgs(offSeasonArgs);
    if (args === 'help' || args.command !== 'off-season-check')
      throw new Error('expected dry run args');
    const { reader, home } = offSeasonReaders();
    reader.parseReleaseTitle
      .mockResolvedValueOnce(home)
      .mockResolvedValueOnce(home)
      .mockRejectedValueOnce(
        new ArrParseError('GET', 'http://sonarr.test/api/v3/parse', ['episodes: expected array']),
      );
    const result = await runOffSeasonCheck(args, reader);
    expect(result.exitCode).toBe(2);
    expect(result.output).toContain(
      offSeasonObserved + '\t-\t-\tunproved\tunknown_mapping / invalid parse response',
    );
    expect(result.output).toContain('3\tno_action\tunknown_mapping\t-');
    expect(result.output).not.toContain('/^Pokemon');
  });
});
