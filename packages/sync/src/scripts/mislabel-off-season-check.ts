import {
  ARR_CLUSTER_URL_DEFAULTS,
  ArrConfigError,
  ArrParseError,
  type SonarrParse,
} from '@hnet/arr';
import { SonarrClient } from '@hnet/arr/read';
import {
  evaluateOffSeasonCheck,
  MAX_OFF_SEASON_EPISODES,
  planOffSeasonCheck,
  termMatchesRaw,
} from '@hnet/domain/mislabel-off-season';

export interface OffSeasonArgs {
  command: 'off-season-check';
  seriesId: number;
  alias: string;
  postedSeasons: number[];
  observed: string[];
  controls: string[];
  homeS01?: string;
  homeScene?: string;
}

const VALUE_FLAGS = [
  '--series',
  '--alias',
  '--seasons',
  '--home-s01',
  '--home-scene',
  '--observed',
  '--control',
];

export function parseOffSeasonArgs(argv: readonly string[]): OffSeasonArgs {
  if (argv.some((arg) => /^--apply(?:=|$)/.test(arg))) {
    throw new Error('not available: storage and revalidation are a separate story');
  }
  const values = new Map<string, string>();
  const observed: string[] = [];
  const controls: string[] = [];
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]!;
    if (!VALUE_FLAGS.includes(flag))
      throw new Error('unknown off-season-check argument ' + JSON.stringify(flag));
    const value = argv[i + 1];
    if (
      !value ||
      value.startsWith('-') ||
      value.trim() !== value ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)
    ) {
      throw new Error(
        flag + ' needs one value without surrounding whitespace or control characters',
      );
    }
    if (flag === '--observed') observed.push(value);
    else if (flag === '--control') controls.push(value);
    else {
      if (values.has(flag)) throw new Error(flag + ' can be given only once');
      values.set(flag, value);
    }
  }

  const series = values.get('--series') ?? '';
  const seriesId = Number(series);
  if (!/^[0-9]+$/.test(series) || !Number.isSafeInteger(seriesId) || seriesId < 1) {
    throw new Error('--series needs a positive Sonarr series id');
  }
  const alias = values.get('--alias');
  if (!alias) throw new Error('--alias needs the alternate title, quoted');
  const seasons = values.get('--seasons') ?? '';
  if (!/^[0-9]{1,3}(?:,[0-9]{1,3})*$/.test(seasons)) {
    throw new Error('--seasons needs comma-separated posted seasons from 0 to 999');
  }
  const postedSeasons = seasons.split(',').map(Number);
  if (new Set(postedSeasons).size !== postedSeasons.length)
    throw new Error('--seasons cannot contain duplicates');
  if (observed.length === 0) throw new Error('--observed needs at least one exact release title');
  return {
    command: 'off-season-check',
    seriesId,
    alias,
    postedSeasons,
    observed,
    controls,
    homeS01: values.get('--home-s01'),
    homeScene: values.get('--home-scene'),
  };
}

export function offSeasonSonarrFromEnv(
  env: Record<string, string | undefined> = process.env,
): SonarrClient {
  const apiKey = env.SONARR_API_KEY?.trim();
  if (!apiKey) throw new ArrConfigError(['SONARR_API_KEY']);
  return new SonarrClient({
    apiKey,
    baseUrl: env.SONARR_URL?.trim() || ARR_CLUSTER_URL_DEFAULTS.sonarr,
    getRetries: 0,
  });
}

type OffSeasonReader = Pick<SonarrClient, 'getSeriesById' | 'listEpisodes' | 'parseReleaseTitle'>;

function slot(season: number, episode: number): string {
  return 'S' + String(season).padStart(2, '0') + 'E' + String(episode).padStart(2, '0');
}

export async function runOffSeasonCheck(args: OffSeasonArgs, sonarr: OffSeasonReader) {
  const series = await sonarr.getSeriesById(args.seriesId);
  const episodes = await sonarr.listEpisodes(args.seriesId);
  const plan = planOffSeasonCheck({ ...args, series, episodes });

  const answers = new Map<string, SonarrParse>();
  const errors = new Map<string, string>();
  if (plan.bindingFailure === null) {
    const titles = new Set(
      [...plan.homeProbes, ...plan.seasons.flatMap((season) => season.probes)].map(
        ({ title }) => title,
      ),
    );
    for (const title of titles) {
      try {
        answers.set(title, await sonarr.parseReleaseTitle(title));
      } catch (error) {
        answers.set(title, null);
        errors.set(
          title,
          error instanceof ArrParseError ? 'invalid parse response' : 'parse read failed',
        );
      }
    }
  }

  const report = evaluateOffSeasonCheck(plan, answers);
  const lines = [
    'Off-season check (dry run)',
    'Series\t' + args.seriesId,
    'Alias\t' + report.alias,
    'Scene season\t' + (report.sceneSeason ?? 'unproved'),
    'Home Season\t' + (report.homeSeason ?? 'unproved'),
    'Synthesized episode probe cap per season\t' + MAX_OFF_SEASON_EPISODES,
    '',
    'Posted season\tProbe\tTitle\tMapped series\tMapped slots\tHome relation\tReason',
  ];
  for (const probe of report.probes) {
    lines.push(
      [
        probe.postedSeason,
        probe.source,
        probe.title,
        probe.seriesId ?? '-',
        probe.episodes
          .map((episode) => slot(episode.seasonNumber, episode.episodeNumber))
          .join(', ') || '-',
        probe.relation,
        [probe.reason, errors.get(probe.title)].filter(Boolean).join(' / ') || '-',
      ].join('\t'),
    );
  }

  lines.push(
    '',
    'Sonarr mapping is known only for the resolved probe strings. ' +
      'Raw candidate matching was checked in JavaScript only. ' +
      'An observed name whose posted episode is absent from that library season can pass its mapping check. ' +
      'The candidate leaves that name unmatched. ' +
      "The digit limits follow Sonarr's standard parser pattern. " +
      'Native .NET evaluation (DESIGN-055 Q-14) and Sonarr parser behaviour with trailing text remain unresolved. ' +
      'Collision checks and native Sonarr evaluation are required before any apply.',
    'Posted season\tVerdict\tReason\tCANDIDATE',
  );
  const terms = new Map<number, string>();
  for (const season of report.seasons) {
    const term = season.verdict === 'block' ? season.term : null;
    if (term !== null) terms.set(season.postedSeason, term);
    lines.push(
      [
        season.postedSeason,
        season.verdict,
        [season.reason, season.coverageIssue].filter(Boolean).join(' / '),
        term ?? '-',
      ].join('\t'),
    );
  }

  lines.push('', 'Kind\tTitle\tMatching posted-season candidates (JavaScript)');
  const describeMatches = (kind: string, title: string) => {
    const matches = [...terms]
      .filter(([, term]) => termMatchesRaw(term, title))
      .map(([season]) => 'S' + season);
    lines.push(
      [
        kind,
        title,
        matches.join(', ') || (terms.size === 0 ? 'no candidate term' : 'no match'),
      ].join('\t'),
    );
  };
  for (const observed of new Set(args.observed)) describeMatches('observed', observed);
  const [s01, scene] = plan.homeProbes;
  const homeS01 = s01?.title ?? args.homeS01;
  const homeScene = scene?.title ?? args.homeScene;
  if (homeS01) describeMatches('home_s01', homeS01);
  if (homeScene) describeMatches('home_scene', homeScene);
  for (const control of new Set(args.controls)) describeMatches('control', control);

  for (const { source, postedSeason, title } of report.probes) {
    if (source !== 'observed') continue;
    const term = terms.get(postedSeason);
    if (term !== undefined && !termMatchesRaw(term, title)) {
      lines.push(
        `WARNING S${postedSeason} candidate leaves this observed title unmatched in JavaScript\t${title}`,
      );
    }
  }

  const exitCode =
    errors.size > 0 ? 2 : report.seasons.some((season) => season.verdict === 'no_action') ? 1 : 0;
  return { exitCode, output: lines.join('\n') };
}
