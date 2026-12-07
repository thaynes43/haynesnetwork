// ADR-126 / DESIGN-055 D-05 — the staff dry run's probe plan and verdict.
import type { SonarrEpisode, SonarrParse, SonarrSeries } from '@hnet/arr';
import {
  MAX_OFF_SEASON_TERM_EPISODE,
  MAX_OFF_SEASON_TERM_SEASON,
  offSeasonProbePattern,
  renderOffSeasonTerm,
  termMatchesRaw,
} from './release-terms';

export { termMatchesRaw } from './release-terms';

export const MAX_OFF_SEASON_EPISODES = 100;

type Probe = {
  title: string;
  postedSeason: number;
  source: 'home_s01' | 'home_scene' | 'observed' | 'synthesized';
};

type SeasonPlan = {
  postedSeason: number;
  probes: Probe[];
  episodeNumbers: number[];
  coverageIssue: string | null;
};

type BindingFailure =
  'alias_not_listed' | 'alias_without_scene_season' | 'home_season_unproved' | 'different_series';

type ProbeFailure = 'unknown_mapping' | 'different_series' | 'missing_probe' | 'contradictory';
type NoActionReason =
  | BindingFailure
  | ProbeFailure
  | 'partial_correction'
  | 'fully_corrected'
  | 'control_matched';

type EpisodeSlot = Pick<SonarrEpisode, 'seasonNumber' | 'episodeNumber'>;
type EpisodeRow = Pick<SonarrEpisode, 'id' | 'seriesId' | 'seasonNumber' | 'episodeNumber'>;

interface OffSeasonPlan {
  seriesId: number;
  alias: string;
  aliasWords: string[];
  sceneSeason: number | null;
  bindingFailure: BindingFailure | null;
  episodeInventory: ReadonlyMap<number, EpisodeSlot>;
  controls: readonly string[];
  homeProbes: Probe[];
  seasons: SeasonPlan[];
}

interface OffSeasonInput {
  seriesId: number;
  alias: string;
  postedSeasons: readonly number[];
  series: Pick<SonarrSeries, 'id' | 'alternateTitles'>;
  episodes: readonly EpisodeRow[];
  observed: readonly string[];
  controls: readonly string[];
  homeS01?: string;
  homeScene?: string;
}

type Destination = NonNullable<NonNullable<SonarrParse>['episodes']>[number];
type ProbeResult = Probe & {
  seriesId: number | null;
  episodes: Destination[];
  relation: 'inside' | 'outside' | 'mixed' | 'unproved';
  reason: ProbeFailure | null;
};
type SeasonVerdict = { postedSeason: number; coverageIssue: string | null } & (
  | { verdict: 'block'; reason: 'all_outside_home'; term: string }
  | { verdict: 'no_action'; reason: NoActionReason }
);

function sceneSeasonFor(input: OffSeasonInput): {
  sceneSeason: number | null;
  bindingFailure: BindingFailure | null;
} {
  if (input.series.id !== input.seriesId)
    return { sceneSeason: null, bindingFailure: 'different_series' };
  const alias = input.alias.toLowerCase();
  const matches =
    input.series.alternateTitles?.filter((title) => title.title.toLowerCase() === alias) ?? [];
  if (matches.length === 0) return { sceneSeason: null, bindingFailure: 'alias_not_listed' };
  const sceneSeasons = new Set(
    matches.map(({ sceneSeasonNumber }) =>
      sceneSeasonNumber != null &&
      Number.isInteger(sceneSeasonNumber) &&
      sceneSeasonNumber >= 0 &&
      sceneSeasonNumber <= 999
        ? sceneSeasonNumber
        : null,
    ),
  );
  if (sceneSeasons.size !== 1) return { sceneSeason: null, bindingFailure: 'home_season_unproved' };
  const sceneSeason = sceneSeasons.values().next().value ?? null;
  if (sceneSeason === null) return { sceneSeason, bindingFailure: 'alias_without_scene_season' };
  if (sceneSeason === 1) return { sceneSeason, bindingFailure: 'home_season_unproved' };
  return { sceneSeason, bindingFailure: null };
}

function syntheticTitle(aliasWords: readonly string[], season: number, episode: number): string {
  const s = String(season).padStart(2, '0');
  const e = String(episode).padStart(2, '0');
  return aliasWords.join('.') + '.S' + s + 'E' + e + '.1080p.WEB-DL-GRP';
}

function validateEpisodeInventory(rows: readonly EpisodeRow[], seriesId: number) {
  const byId = new Map<number, EpisodeSlot>();
  const idBySlot = new Map<string, number>();
  for (const { id, seriesId: episodeSeriesId, seasonNumber, episodeNumber } of rows) {
    if (episodeSeriesId !== seriesId) {
      throw new Error('Sonarr episode list contains a different series');
    }
    const slot = `S${seasonNumber}E${episodeNumber}`;
    const previous = byId.get(id);
    if (previous) {
      if (previous.seasonNumber !== seasonNumber || previous.episodeNumber !== episodeNumber) {
        throw new Error(
          `Sonarr episode inventory conflict for episode ID ${id} in S${previous.seasonNumber}E${previous.episodeNumber} and ${slot}`,
        );
      }
      continue;
    }
    const previousId = idBySlot.get(slot);
    if (previousId !== undefined) {
      throw new Error(
        `Sonarr episode inventory conflict for slot ${slot} with IDs ${previousId} and ${id}`,
      );
    }
    byId.set(id, { seasonNumber, episodeNumber });
    idBySlot.set(slot, id);
  }
  return byId;
}

export function planOffSeasonCheck(input: OffSeasonInput): OffSeasonPlan {
  const episodeInventory = validateEpisodeInventory(input.episodes, input.seriesId);
  const aliasWords = input.alias.split(/[\x20-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]+/).filter(Boolean);
  // Validate the alias and the non-empty list even when the series metadata precludes a verdict.
  offSeasonProbePattern(aliasWords, input.postedSeasons);
  const postedSeasons = [...new Set(input.postedSeasons)];
  const { sceneSeason, bindingFailure } = sceneSeasonFor(input);
  const seasonPlans = postedSeasons.map((postedSeason): SeasonPlan => ({
    postedSeason,
    probes: [],
    episodeNumbers: [],
    coverageIssue: null,
  }));
  const plan: OffSeasonPlan = {
    seriesId: input.seriesId,
    alias: input.alias,
    aliasWords,
    sceneSeason,
    bindingFailure,
    episodeInventory,
    controls: input.controls,
    homeProbes: [],
    seasons: seasonPlans,
  };
  const probePatterns = seasonPlans.map((season) => ({
    season,
    pattern: offSeasonProbePattern(aliasWords, [season.postedSeason]),
  }));

  for (const title of new Set(input.observed)) {
    const match = probePatterns.find(({ pattern }) => pattern.test(title));
    if (!match)
      throw new Error(
        'each --observed title must start with this alias and a listed season episode token',
      );
    match.season.probes.push({
      title,
      postedSeason: match.season.postedSeason,
      source: 'observed',
    });
  }
  if (bindingFailure !== null || sceneSeason === null) return plan;

  plan.homeProbes = [
    {
      title: input.homeS01 ?? syntheticTitle(aliasWords, 1, 1),
      postedSeason: 1,
      source: 'home_s01',
    },
    {
      title: input.homeScene ?? syntheticTitle(aliasWords, sceneSeason, 1),
      postedSeason: sceneSeason,
      source: 'home_scene',
    },
  ];
  for (const probe of plan.homeProbes) {
    if (!offSeasonProbePattern(aliasWords, [probe.postedSeason]).test(probe.title)) {
      const flag = probe.source === 'home_s01' ? '--home-s01' : '--home-scene';
      throw new Error(
        flag + ' must start with this alias and posted S' + probe.postedSeason + ' episode token',
      );
    }
  }

  const episodeSlots = [...episodeInventory.values()];
  for (const season of seasonPlans) {
    if (season.probes.length === 0) continue;
    if (season.postedSeason > MAX_OFF_SEASON_TERM_SEASON) {
      season.coverageIssue =
        `posted season ${season.postedSeason} exceeds the candidate limit of ${MAX_OFF_SEASON_TERM_SEASON}`;
      continue;
    }
    const episodes = episodeSlots
      .filter(({ seasonNumber }) => seasonNumber === season.postedSeason)
      .map(({ episodeNumber }) => episodeNumber)
      .sort((a, b) => a - b);
    const unrenderableEpisode = episodes.find((episode) => episode > MAX_OFF_SEASON_TERM_EPISODE);
    if (
      episodes.length === 0 ||
      episodes.some((episode) => !Number.isSafeInteger(episode) || episode < 0)
    ) {
      season.coverageIssue = 'library episode numbers are missing or invalid';
    } else if (unrenderableEpisode !== undefined) {
      season.coverageIssue =
        `library episode ${unrenderableEpisode} exceeds the candidate limit of ${MAX_OFF_SEASON_TERM_EPISODE}`;
    } else if (episodes.length > MAX_OFF_SEASON_EPISODES) {
      season.coverageIssue =
        String(episodes.length) +
        ' library episodes exceed the ' +
        MAX_OFF_SEASON_EPISODES +
        '-probe cap';
    } else {
      season.episodeNumbers = episodes;
      for (const episode of episodes) {
        season.probes.push({
          title: syntheticTitle(aliasWords, season.postedSeason, episode),
          postedSeason: season.postedSeason,
          source: 'synthesized',
        });
      }
    }
  }
  return plan;
}

function provedHomeSeason(homeProbes: readonly ProbeResult[]): number | null {
  const [first, second] = homeProbes;
  if (
    !first ||
    !second ||
    first.title === second.title ||
    first.reason !== null ||
    second.reason !== null ||
    first.episodes.length !== 1 ||
    second.episodes.length !== 1
  ) {
    return null;
  }
  const firstSeason = first.episodes[0]?.seasonNumber;
  const secondSeason = second.episodes[0]?.seasonNumber;
  return firstSeason === secondSeason ? (firstSeason ?? null) : null;
}

function judgeProbe(
  probe: Probe,
  answer: SonarrParse | undefined,
  plan: OffSeasonPlan,
  homeSeason: number | null,
): ProbeResult {
  const result: ProbeResult = {
    ...probe,
    seriesId: answer?.series?.id ?? null,
    episodes: answer?.episodes ?? [],
    relation: 'unproved',
    reason: null,
  };
  if (answer === undefined) result.reason = 'missing_probe';
  else if (
    (result.seriesId !== null && result.seriesId !== plan.seriesId) ||
    result.episodes.some(({ seriesId }) => seriesId !== undefined && seriesId !== plan.seriesId)
  ) {
    result.reason = 'different_series';
  } else if (
    result.seriesId === null ||
    result.episodes.length === 0 ||
    result.episodes.some(({ id, seasonNumber, episodeNumber }) => {
      const slot = id == null ? undefined : plan.episodeInventory.get(id);
      return !slot || slot.seasonNumber !== seasonNumber || slot.episodeNumber !== episodeNumber;
    })
  ) {
    result.reason = 'unknown_mapping';
  } else if (homeSeason !== null) {
    const inside = result.episodes.filter((episode) => episode.seasonNumber === homeSeason).length;
    if (inside === 0) result.relation = 'outside';
    else if (inside === result.episodes.length) result.relation = 'inside';
    else {
      result.relation = 'mixed';
      result.reason = 'contradictory';
    }
  }
  return result;
}

export function evaluateOffSeasonCheck(
  plan: OffSeasonPlan,
  answers: ReadonlyMap<string, SonarrParse>,
) {
  const homeProbes = plan.homeProbes.map((probe) =>
    judgeProbe(probe, answers.get(probe.title), plan, null),
  );
  const homeSeason = provedHomeSeason(homeProbes);
  if (homeSeason !== null) {
    for (const probe of homeProbes) probe.relation = 'inside';
  }
  const protectedTitles = [...homeProbes.map(({ title }) => title), ...plan.controls];
  const probes = plan.seasons.flatMap((season) =>
    season.probes.map((probe) => judgeProbe(probe, answers.get(probe.title), plan, homeSeason)),
  );
  const seasons = plan.seasons.map((season): SeasonVerdict => {
    const { postedSeason, coverageIssue } = season;
    const base = { postedSeason, coverageIssue };
    const noAction = (reason: NoActionReason): SeasonVerdict => ({
      ...base,
      verdict: 'no_action',
      reason,
    });
    if (!season.probes.some(({ source }) => source === 'observed')) {
      return {
        ...noAction('missing_probe'),
        coverageIssue: 'no observed release name for this season',
      };
    }
    if (plan.bindingFailure !== null) return noAction(plan.bindingFailure);
    if (homeSeason === null) return noAction('home_season_unproved');
    if (coverageIssue !== null) return noAction('missing_probe');

    // If staff explicitly asks about either posted home season, its positive control also counts against a block.
    const applicable = [...probes, ...homeProbes].filter(
      (probe) => probe.postedSeason === postedSeason,
    );
    const failure = applicable.find((probe) => probe.reason !== null)?.reason;
    if (failure) return noAction(failure);

    const inside = applicable.filter((probe) => probe.relation === 'inside').length;
    if (inside === applicable.length) return noAction('fully_corrected');
    if (inside > 0) return noAction('partial_correction');
    const term = renderOffSeasonTerm(plan.aliasWords, [postedSeason], season.episodeNumbers);
    if (protectedTitles.some((title) => termMatchesRaw(term, title))) {
      return noAction('control_matched');
    }
    return {
      ...base,
      verdict: 'block',
      reason: 'all_outside_home',
      term,
    };
  });
  return {
    alias: plan.alias,
    sceneSeason: plan.sceneSeason,
    homeSeason,
    probes: [...homeProbes, ...probes],
    seasons,
  };
}
