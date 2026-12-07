import type { SonarrParse } from '@hnet/arr';
import { describe, expect, it } from 'vitest';
import {
  evaluateOffSeasonCheck,
  MAX_OFF_SEASON_EPISODES,
  planOffSeasonCheck,
} from '../src/mislabel-off-season';
import {
  compileTerm,
  isMislabelNameTerm,
  renderOffSeasonTerm,
  termMatchesRaw,
} from '../src/release-terms';

const longAlias = 'Pokemon Horizons The Series';
const shortAlias = 'Pokemon Horizons';
const emmid32 = 'Pokemon.Horizons.The.Series.S03E32.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid';
const emmid33 = 'Pokemon.Horizons.The.Series.S03E33.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid';
const emmid34 = 'Pokemon.Horizons.The.Series.S03E34.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid';
const andremor = 'Pokemon.Horizons.S03E16.Riding.the.Waves.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor';
const longHomeS01 = 'Pokemon.Horizons.The.Series.S01E01.1080p.NF.WEB-DL.AAC2.0.H.264.MULTi-Emmid';
const shortHomeS01 =
  'Pokemon.Horizons.S01E16.Quaxly.We.Can.Do.It.1080p.iP.WEB-DL.AAC2.0.x264-AndreMor';
const longHomeS25 = 'Pokemon.Horizons.The.Series.S25E01.1080p.WEB-DL-GRP';
const shortHomeS25 = 'Pokemon.Horizons.S25E01.1080p.WEB-DL-GRP';
const original = 'Pokemon.S03E34.Hour.of.the.Houndour.DUBBED.480p.WEBRip.AAC.2.0.x264-SRS';

// Read by the coordinator on 2026-12-05 at 00:41 UTC. The probe episode list below is a fixture subset.
const series = {
  id: 549,
  title: 'Pokémon',
  tvdbId: 76703,
  useSceneNumbering: true,
  alternateTitles: [
    shortAlias,
    longAlias,
    'Pocket Monsters Horizons',
    'Pocket Monsters (2023)',
  ].map((title) => ({
    title,
    sceneSeasonNumber: 25,
  })),
};

function destination(
  id: number,
  seasonNumber: number,
  episodeNumber: number,
  sceneSeasonNumber: number,
) {
  return { id, seriesId: 549, seasonNumber, episodeNumber, sceneSeasonNumber };
}

function parse(
  episode: NonNullable<NonNullable<SonarrParse>['episodes']>[number],
  seriesId = 549,
): SonarrParse {
  return { series: { id: seriesId }, episodes: [episode] };
}

const e01 = destination(50301, 20, 1, 25);
const e16 = destination(50316, 20, 16, 25);
const original16 = destination(49214, 3, 16, 3);
const original32 = destination(49230, 3, 32, 3);
const original33 = destination(49231, 3, 33, 3);
const original34 = destination(49232, 3, 34, 3);
// IDs for imported E32/E33 and values of the episode scene season are fixture data.
const recorded = new Map<string, SonarrParse>([
  [emmid32, parse(original32)],
  [emmid33, parse(original33)],
  [emmid34, parse(original34)],
  [andremor, parse(original16)],
  [longHomeS01, parse(e01)],
  [shortHomeS01, parse(e16)],
  [longHomeS25, parse(e01)],
  [original, parse(original34)],
]);
const homeEpisodes = [e01, e16];
const libraryEpisodes = [
  ...homeEpisodes,
  destination(49199, 3, 1, 3),
  original16,
  original32,
  original33,
  original34,
];

function input(overrides: Partial<Parameters<typeof planOffSeasonCheck>[0]> = {}) {
  return {
    seriesId: 549,
    series,
    alias: longAlias,
    postedSeasons: [3],
    episodes: libraryEpisodes,
    observed: [emmid32, emmid33, emmid34],
    controls: [original],
    homeS01: longHomeS01,
    homeScene: longHomeS25,
    ...overrides,
  };
}

function allWrong(plan: ReturnType<typeof planOffSeasonCheck>) {
  const answers = new Map(recorded);
  answers.set(shortHomeS25, parse(e01)); // Synthesized short-alias home control, pending a live read.
  for (const season of plan.seasons) {
    for (const probe of season.probes) {
      if (!answers.has(probe.title)) {
        // This fixture models wrong mappings for the synthesized probes. Their real mapping can differ.
        answers.set(probe.title, parse(original34));
      }
    }
  }
  return answers;
}

function oneVerdict(
  overrides: Partial<Parameters<typeof planOffSeasonCheck>[0]> = {},
  alter: (answers: Map<string, SonarrParse>) => void = () => {},
) {
  const plan = planOffSeasonCheck(input(overrides));
  const answers = allWrong(plan);
  alter(answers);
  const report = evaluateOffSeasonCheck(plan, answers);
  return { report, verdict: report.seasons[0] };
}

describe('off-season term', () => {
  it('uses the terms from both dry runs and keeps the short and long aliases separate', () => {
    const long = oneVerdict().verdict;
    const short = oneVerdict({
      alias: shortAlias,
      observed: [andremor],
      homeS01: shortHomeS01,
      homeScene: shortHomeS25,
    }).verdict;
    if (long?.verdict !== 'block' || short?.verdict !== 'block')
      throw new Error('fixtures must prove both aliases');
    expect(compileTerm(long.term)).toBeInstanceOf(RegExp);
    expect(compileTerm(short.term)).toBeInstanceOf(RegExp);
    expect(isMislabelNameTerm(long.term)).toBe(false); // The existing writer grammar cannot accept preview terms.
    expect(isMislabelNameTerm(short.term)).toBe(false);
    for (const title of [emmid32, emmid33, emmid34]) {
      expect(termMatchesRaw(long.term, title)).toBe(true);
      expect(termMatchesRaw(short.term, title)).toBe(false);
    }
    expect(termMatchesRaw(short.term, andremor)).toBe(true);
    expect(termMatchesRaw(long.term, andremor)).toBe(false);

    for (const title of [
      longHomeS01,
      shortHomeS01,
      longHomeS25,
      shortHomeS25,
      original,
      emmid34.replace('S03', 'S30'),
      emmid34.replace('S03', 'S13'),
      emmid34.replace('S03', 'S20'),
      emmid34.replace('S03E34', 'S03'),
      emmid34.replace('S03E34', 'S03E34E35'),
      emmid34.replace('S03E34', 'S03E999999'),
      'Pokemon.Horizons.S03E999999',
      emmid34.replace('S03E34', 'S03E35'),
      'Pokemon.Horizons.S03E35',
      'Pokemon.Horizons.S03E35-E34',
      emmid34.replace('Horizons.', 'Horizons—'),
      andremor.replace('Horizons.', 'Horizonsé'),
      andremor.replace('S03E16.', 'S03E16—'),
      andremor.replace('Pokemon.', 'Pokemon\u00a0'),
      'Prefix.' + emmid34,
    ]) {
      expect(
        [short.term, long.term].some((term) => termMatchesRaw(term, title)),
        title,
      ).toBe(false);
    }
    for (const title of [
      emmid34.replace('E34', 'E34-E35'),
      emmid34.replace('E34', 'E34-35'),
      emmid34.toUpperCase().replaceAll('.', '_'),
    ]) {
      expect(termMatchesRaw(long.term, title), title).toBe(true);
    }
    // The suffix is still within the match set. Its mapping was never probed.
    expect(termMatchesRaw(short.term, 'Pokemon.Horizons.S03E34.Adventures.S01E01')).toBe(true);
  });

  it.each([
    ['S3E34', true],
    ['S03E034', true],
    ['S03E01', true],
    ['S3E001', true],
    ['S003E34', false],
    ['S3E00034', false],
    ['S3E1', false],
    ['S03E340', false],
  ] as const)('matches %s in JavaScript = %s', (token, matches) => {
    const verdict = oneVerdict().verdict;
    if (verdict?.verdict !== 'block') throw new Error('fixture must prove S03');
    expect(termMatchesRaw(verdict.term, 'Pokemon.Horizons.The.Series.' + token)).toBe(matches);
  });

  it('accepts only the explicit seasons with one or two digits', () => {
    const term = renderOffSeasonTerm(['Some', 'Alias'], [13, 0, 3], [2]);
    for (const posted of ['0', '00', '3', '03', '13']) {
      expect(termMatchesRaw(term, 'Some_Alias--S' + posted + 'E02')).toBe(true);
    }
    for (const posted of ['000', '003', '013', '1', '20', '25', '30', '130']) {
      expect(termMatchesRaw(term, 'Some.Alias.S' + posted + 'E02')).toBe(false);
    }
    expect(() => renderOffSeasonTerm(['Some', 'Alias'], [], [2])).toThrow(/explicit seasons/);
    expect(() => renderOffSeasonTerm(['Some', 'Alias'], [3, -1], [2])).toThrow(/explicit seasons/);
    expect(() => renderOffSeasonTerm(['Some', 'Alias'], [100], [2])).toThrow(/0 to 99$/);
    expect(() => renderOffSeasonTerm(['Some.*', 'Alias'], [3], [2])).toThrow(/alias words/);
    expect(() => renderOffSeasonTerm(['Some', 'Alias'], [3], [])).toThrow(/explicit episode/);
    expect(() => renderOffSeasonTerm(['Some', 'Alias'], [3], [1000])).toThrow(/0 to 999$/);

    const limitTerm = renderOffSeasonTerm(['Some', 'Alias'], [99], [999]);
    expect(termMatchesRaw(limitTerm, 'Some.Alias.S99E999')).toBe(true);
    expect(termMatchesRaw(limitTerm, 'Some.Alias.S099E999')).toBe(false);
    expect(termMatchesRaw(limitTerm, 'Some.Alias.S99E0999')).toBe(false);
  });

  it('keeps the digit boundary when E3 is proved and E34 is not', () => {
    const term = renderOffSeasonTerm(['Some', 'Alias'], [3], [3]);
    expect(termMatchesRaw(term, 'Some.Alias.S03E003')).toBe(true);
    expect(termMatchesRaw(term, 'Some.Alias.S03E034')).toBe(false);
  });
});

describe('off-season verdict', () => {
  it('proves both home controls and requires every exact and synthesized season title', () => {
    const { report, verdict } = oneVerdict();
    expect(report).toMatchObject({ alias: longAlias, sceneSeason: 25, homeSeason: 20 });
    expect(verdict).toMatchObject({
      postedSeason: 3,
      verdict: 'block',
      reason: 'all_outside_home',
    });
    expect(
      report.probes.filter((probe) => probe.source === 'synthesized').map((probe) => probe.title),
    ).toEqual(
      [1, 16, 32, 33, 34].map(
        (episode) =>
          'Pokemon.Horizons.The.Series.S03E' +
          String(episode).padStart(2, '0') +
          '.1080p.WEB-DL-GRP',
      ),
    );
    expect(report.probes.find((probe) => probe.title === emmid34)).toMatchObject({
      postedSeason: 3,
      seriesId: 549,
      relation: 'outside',
      episodes: [original34],
    });
  });

  it('generates two distinct home controls and probes identical rows once', () => {
    const plan = planOffSeasonCheck(
      input({
        homeS01: undefined,
        homeScene: undefined,
        episodes: [original34, original32, { ...original34 }],
      }),
    );
    expect(plan.homeProbes.map(({ title }) => title)).toEqual([
      'Pokemon.Horizons.The.Series.S01E01.1080p.WEB-DL-GRP',
      longHomeS25,
    ]);
    expect(
      plan.seasons[0]?.probes
        .filter((probe) => probe.source === 'synthesized')
        .map(({ title }) => title),
    ).toEqual([
      'Pokemon.Horizons.The.Series.S03E32.1080p.WEB-DL-GRP',
      'Pokemon.Horizons.The.Series.S03E34.1080p.WEB-DL-GRP',
    ]);
    expect(oneVerdict({ episodes: [...libraryEpisodes, { ...original34 }] })).toEqual(oneVerdict());
  });

  it('rejects distinct IDs for the same slot instead of proposing any term', () => {
    expect(() =>
      planOffSeasonCheck(input({ episodes: [...libraryEpisodes, destination(99999, 3, 34, 3)] })),
    ).toThrow('Sonarr episode inventory conflict for slot S3E34 with IDs 49232 and 99999');
  });

  it.each([
    ['an exact observed release moves home', emmid34],
    ['only synthesized E01 moves home', 'Pokemon.Horizons.The.Series.S03E01.1080p.WEB-DL-GRP'],
  ])('refuses partial correction when %s', (_label, title) => {
    const { verdict } = oneVerdict({}, (answers) => answers.set(title, parse(e01)));
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'partial_correction' });
    expect(verdict).not.toHaveProperty('term');
  });

  it('refuses a fully corrected season', () => {
    const { verdict } = oneVerdict({}, (answers) => {
      for (const title of answers.keys())
        if (title.includes('.S03E')) answers.set(title, parse(e01));
    });
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'fully_corrected' });
  });

  it('refuses a missing exact answer even with a result for the synthesized equivalent', () => {
    const { verdict } = oneVerdict({}, (answers) => answers.delete(emmid33));
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'missing_probe' });
  });

  it.each([{ series: null, episodes: [original34] }, { series: { id: 549 }, episodes: [] }, null])(
    'refuses an unknown mapping (%j)',
    (answer) => {
      const { verdict } = oneVerdict({}, (answers) => answers.set(emmid34, answer));
      expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'unknown_mapping' });
    },
  );

  it('refuses an observed title mapped to another series', () => {
    const { verdict } = oneVerdict({}, (answers) => answers.set(emmid34, parse(original34, 9000)));
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'different_series' });
  });

  it('refuses a foreign episode even when the parse envelope names the requested series', () => {
    const { report, verdict } = oneVerdict({}, (answers) =>
      answers.set(emmid34, parse({ ...original34, seriesId: 9000 })),
    );
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'different_series' });
    expect(verdict).not.toHaveProperty('term');
    expect(report.probes.find(({ title }) => title === emmid34)).toMatchObject({
      seriesId: 549,
      episodes: [{ seriesId: 9000 }],
      relation: 'unproved',
      reason: 'different_series',
    });
  });

  it.each([
    ['missing ID', { ...original34, id: undefined }],
    ['unknown ID', { ...original34, id: 99999 }],
    ['mismatched season', { ...original34, seasonNumber: 4 }],
    ['mismatched episode number', { ...original34, episodeNumber: 33 }],
  ] as const)('refuses a parsed episode with a %s', (_label, episode) => {
    const { verdict } = oneVerdict({}, (answers) => answers.set(emmid34, parse(episode)));
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'unknown_mapping' });
    expect(verdict).not.toHaveProperty('term');
  });

  it('refuses a title with contradictory destinations', () => {
    const { report, verdict } = oneVerdict({}, (answers) =>
      answers.set(emmid34, { series: { id: 549 }, episodes: [original34, e01] }),
    );
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'contradictory' });
    expect(report.probes.find((probe) => probe.title === emmid34)).toMatchObject({
      relation: 'mixed',
    });
  });

  it('refuses an alias removed from the series', () => {
    const { verdict } = oneVerdict({
      series: { ...series, alternateTitles: series.alternateTitles.slice(0, 1) },
    });
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'alias_not_listed' });
  });

  it('refuses an alias that has a library season but no scene season', () => {
    const { verdict } = oneVerdict({
      series: {
        ...series,
        alternateTitles: [{ title: longAlias, sceneSeasonNumber: null, seasonNumber: 20 }],
      },
    });
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'alias_without_scene_season' });
  });

  it.each([
    ['disagrees with S01', parse(original34)],
    ['has several episode destinations', { series: { id: 549 }, episodes: [e01, e16] }],
    ['has no series', { series: null, episodes: [e01] }],
    ['has a foreign episode', parse({ ...e01, seriesId: 9000 })],
    ['has an unlisted episode ID', parse({ ...e01, id: 99999 })],
    ['has a slot that disagrees with the inventory', parse({ ...e01, episodeNumber: 2 })],
  ] satisfies [string, SonarrParse][])('refuses home proof when S25 %s', (_label, answer) => {
    const { report, verdict } = oneVerdict({}, (answers) => answers.set(longHomeS25, answer));
    expect(report.homeSeason).toBeNull();
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'home_season_unproved' });
  });

  it('requires two distinct posted home seasons', () => {
    const { verdict } = oneVerdict({
      series: { ...series, alternateTitles: [{ title: longAlias, sceneSeasonNumber: 1 }] },
    });
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'home_season_unproved' });
  });

  it('omits any season that lacks full episode-list coverage', () => {
    const episodes = Array.from({ length: MAX_OFF_SEASON_EPISODES + 1 }, (_, i) =>
      destination(70000 + i, 3, i + 1, 3),
    );
    const capped = oneVerdict({ episodes: [...homeEpisodes, ...episodes] });
    expect(capped.verdict).toMatchObject({
      verdict: 'no_action',
      reason: 'missing_probe',
      coverageIssue: expect.stringContaining('100-probe cap'),
    });
    expect(capped.report.probes.some((probe) => probe.source === 'synthesized')).toBe(false);
    const empty = oneVerdict({ episodes: homeEpisodes });
    expect(empty.verdict).toMatchObject({ verdict: 'no_action', reason: 'missing_probe' });
  });

  it.each([
    [100, 34, 'posted season 100 exceeds the candidate limit of 99'],
    [3, 1000, 'library episode 1000 exceeds the candidate limit of 999'],
  ] as const)('omits a candidate for library slot S%sE%s outside the numeric limits', (season, episode, issue) => {
    const observed = emmid34.replace('S03', 'S' + String(season).padStart(2, '0'));
    const { report, verdict } = oneVerdict({
      postedSeasons: [season],
      episodes: [...libraryEpisodes, destination(60000, season, episode, season)],
      observed: [observed],
    });
    expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'missing_probe', coverageIssue: issue });
    expect(verdict).not.toHaveProperty('term');
    expect(report.probes.find(({ title }) => title === observed)?.relation).toBe('outside');
    expect(report.probes.some(({ source }) => source === 'synthesized')).toBe(false);
  });

  it('judges listed seasons independently and renders only the proved season', () => {
    const correctedTitle = 'Pokemon.Horizons.The.Series.S30E01.1080p.WEB-DL-GRP';
    const correctedObserved = correctedTitle.replace('-GRP', '-Emmid');
    const { report } = oneVerdict(
      {
        postedSeasons: [3, 30],
        episodes: [...libraryEpisodes, destination(60000, 30, 1, 30)],
        observed: [emmid34, correctedObserved],
      },
      (answers) => {
        answers.set(correctedTitle, parse(e01));
        answers.set(correctedObserved, parse(e01));
      },
    );
    expect(report.seasons).toMatchObject([
      { postedSeason: 3, verdict: 'block', reason: 'all_outside_home' },
      { postedSeason: 30, verdict: 'no_action', reason: 'fully_corrected' },
    ]);
    const [block, corrected] = report.seasons;
    expect(corrected).not.toHaveProperty('term');
    expect(block?.verdict === 'block' && termMatchesRaw(block.term, correctedTitle)).toBe(false);
  });

  it.each([
    [1, 'home_s01', longHomeS01],
    [25, 'home_scene', longHomeS25],
  ] as const)(
    'includes the inside home control even when the listed S%s probes map outside',
    (postedSeason, source, home) => {
      const observed = emmid34.replace('S03', 'S' + String(postedSeason).padStart(2, '0'));
      const { report, verdict } = oneVerdict({
        postedSeasons: [postedSeason],
        episodes: [...libraryEpisodes, destination(60001, postedSeason, 34, postedSeason)],
        observed: [observed],
      });
      expect(report.probes.filter((probe) => probe.postedSeason === postedSeason)).toMatchObject([
        { source, title: home, relation: 'inside' },
        { source: 'observed', title: observed, relation: 'outside' },
        { source: 'synthesized', relation: 'outside' },
      ]);
      expect(verdict).toMatchObject({ verdict: 'no_action', reason: 'partial_correction' });
      expect(verdict).not.toHaveProperty('term');
    },
  );

  it('refuses observed names outside the exact alias and season scope', () => {
    expect(() => planOffSeasonCheck(input({ observed: [andremor] }))).toThrow(
      /this alias and a listed season/,
    );
    expect(() => planOffSeasonCheck(input({ observed: [emmid34.replace('S03', 'S30')] }))).toThrow(
      /listed season/,
    );
  });
});
