// ADR-130 (Proposed) / DESIGN-055 D-16 step 1 — the one-press Fix's read-only plan. Pure: the recorded Ghosts S06E01 and
// S06E03 facts, the diagnosis rows in order, the release drops and their order, the spare-episode rules. Then the reads
// over the embedded Postgres harness and a stub Sonarr that refuses everything but a GET: the plan, the opt-in search, the
// show with no spare episode, Seerr's open requests and the census.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { arrReleaseSchema, type ArrRelease, type SeerrRequest } from '@hnet/arr';
import { fixRequests, mediaItems, repairRequests } from '@hnet/db/schema';
import { eq, inArray } from 'drizzle-orm';
import {
  buildArrClientBundle,
  chooseReplacement,
  RELEASE_DROP_TEXT,
  diagnoseEpisode,
  isTwin,
  languagesNeeded,
  parseRuntimeSeconds,
  planEpisodeFix,
  runFixCensus,
  runtimeNeighbours,
  twinFiles,
  spareEpisodes,
  chooseStagingEpisodes,
  upsertMediaItemsBatch,
  whyNoPlace,
  type ArrClientBundle,
  type CurrentFileIdentity,
  type FixDiagnosisInput,
  type FixPlanEpisode,
  type FixPlanFile,
  type SeerrRequestReader,
} from '../src/index';
import { bootMigratedDb, type TestDb } from './helpers';

const NOW = new Date('2026-12-29T12:00:00Z');
const AIRED = '2026-10-01T00:00:00Z';

const episode = (id: number, seasonNumber: number, episodeNumber: number, over: Partial<FixPlanEpisode> = {}): FixPlanEpisode => ({
  id,
  seasonNumber,
  episodeNumber,
  title: `Title ${id}`,
  monitored: true,
  airDateUtc: AIRED,
  episodeFileId: null,
  ...over,
});
const NO_IDENTITY: CurrentFileIdentity = {
  fileName: null, sceneName: null, releaseName: null, releaseGroup: null, qualityName: null,
  resolution: null, revision: null, edition: null, size: null, customFormatScore: null,
};
const file = (id: number, over: Partial<FixPlanFile> = {}): FixPlanFile => ({
  id,
  size: 1_000_000_000 + id * 10_000_000,
  runtimeSeconds: 1300 + id * 7,
  audioStreamCount: 1,
  resolution: '1920x1080',
  audioLanguages: 'eng',
  subtitles: 'eng',
  names: [],
  identity: NO_IDENTITY,
  ...over,
});

// The four Ghosts (US) files as recorded on 2026-12-28: E01 and E03 had identical video (about 1272.4 s), E02 ran 1271.6 s
// and E04 1271.2 s. Sonarr reports whole seconds, cut, not rounded.
const GHOSTS = [
  { e: 1, size: 2_429_381_665, runTime: '21:12' },
  { e: 2, size: 2_431_057_875, runTime: '21:11' },
  { e: 3, size: 2_429_379_257, runTime: '21:12' },
  { e: 4, size: 2_425_237_903, runTime: '21:11' },
];
const ghostsEpisodes = GHOSTS.map((g) => episode(600 + g.e, 6, g.e, { episodeFileId: 9000 + g.e }));
const ghostsFiles = GHOSTS.map((g) => file(9000 + g.e, { size: g.size, runtimeSeconds: parseRuntimeSeconds(g.runTime) }));

const diagnosisInput = (over: Partial<FixDiagnosisInput> = {}): FixDiagnosisInput => ({
  episodes: [1, 2, 3, 4, 5].map((n) => episode(n, 1, n, { episodeFileId: 50 + n })),
  files: [1, 2, 3, 4, 5].map((n) => file(50 + n)),
  episodeId: 1,
  queue: [],
  runningSearches: [],
  recentFixes: [],
  originalLanguage: 'eng',
  playbackErrors: 0,
  ...over,
});
const withFile = (over: Partial<FixPlanFile>) => [file(51, over), ...[2, 3, 4, 5].map((n) => file(50 + n))];

describe('Twin Files: the recorded Ghosts facts', () => {
  it('flags E01 for E03, and neither E02 nor E04, which are within 5 MB', () => {
    const [e1, e2, e3, e4] = ghostsFiles as [FixPlanFile, FixPlanFile, FixPlanFile, FixPlanFile];
    expect(Math.abs(e3.size! - e2.size!)).toBeLessThan(5 * 1024 * 1024);
    expect(Math.abs(e3.size! - e4.size!)).toBeLessThan(5 * 1024 * 1024);
    expect([e1, e2, e4].filter((o) => isTwin(e3, o)).map((o) => o.id)).toEqual([9001]);
    expect(isTwin(e1, e3)).toBe(true);

    const d = diagnoseEpisode(diagnosisInput({ episodes: ghostsEpisodes, files: ghostsFiles, episodeId: 603 }));
    // The twin starts the replacement. Its own name says nothing, so no copy is turned away for its length alone.
    expect(d).toMatchObject({ cause: 'same_as_another_episode', remedy: 'replace', wrongContent: true, nameDisagrees: false });
    expect(d.twins).toEqual([{ fileId: 9001, episodes: 'S06E01', sizeDifference: 2_408, runtimeSeconds: 1272 }]);
  });

  it('needs both the size and the length, and never guesses from a missing one', () => {
    const a = file(1, { size: 5_000_000, runtimeSeconds: 100 });
    expect(isTwin(a, file(2, { size: 5_000_000, runtimeSeconds: 101 }))).toBe(false);
    expect(isTwin(a, file(2, { size: 5_000_000 + 4_096, runtimeSeconds: 100 }))).toBe(true);
    expect(isTwin(a, file(2, { size: 5_000_000 + 4_097, runtimeSeconds: 100 }))).toBe(false);
    expect(isTwin(a, file(2, { size: 5_000_000, runtimeSeconds: null }))).toBe(false);
    expect(isTwin({ ...a, runtimeSeconds: null }, file(2, { size: 5_000_000, runtimeSeconds: null }))).toBe(false);
    expect(isTwin(a, a)).toBe(false);
  });

  it('believes no pair of a file with two look-alikes, and none in a show with many', () => {
    const at = (id: number, size: number, runtimeSeconds = 1320) => file(id, { size, runtimeSeconds });
    const ids = (files: FixPlanFile[]) => twinFiles(files).pairs.map((p) => p.map((f) => f.id));
    expect(ids([at(1, 10_000_000), at(2, 10_001_000), at(3, 20_000_000)])).toEqual([[1, 2]]);
    // 2 looks like both 1 and 3, so none of the three counts; 4 and 5 still do.
    const three = [at(1, 10_000_000), at(2, 10_003_000), at(3, 10_006_000), at(4, 30_000_000), at(5, 30_000_010)];
    expect(ids(three)).toEqual([[4, 5]]);
    expect(twinFiles(three)).toMatchObject({ ignored: 2, manyInShow: false });
    const pairs = (n: number) => Array.from({ length: n }, (_, i) => [at(100 + i, 50_000_000 + i * 9_000), at(200 + i, 50_000_000 + i * 9_000)]).flat();
    expect(ids(pairs(5))).toHaveLength(5);
    expect(twinFiles(pairs(6))).toEqual({ pairs: [], ignored: 6, manyInShow: true });
    const d = diagnoseEpisode(diagnosisInput({ episodes: [1, 2, 3].map((n) => episode(n, 1, n, { episodeFileId: n })), files: three.slice(0, 3) }));
    expect(d).toMatchObject({ cause: 'nothing_found', twins: [] });
  });

  it('counts how many files of a season share a length', () => {
    expect(runtimeNeighbours(ghostsFiles[2]!, ghostsFiles)).toBe(3);
    expect(runtimeNeighbours(file(1), [2, 3, 4].map((n) => file(n)))).toBe(0);
  });

  it('reads a length the way Sonarr writes it', () => {
    expect(parseRuntimeSeconds('21:12')).toBe(1272);
    expect(parseRuntimeSeconds('1:02:03')).toBe(3723);
    for (const bad of [null, undefined, '', '0:00', 'soon', '21']) expect(parseRuntimeSeconds(bad)).toBeNull();
  });
});

describe('the diagnosis, in order', () => {
  it('waits for a copy that is coming or a search that is running, before anything about the file', () => {
    const files = withFile({ audioStreamCount: 0 });
    const queue = [{ episodeId: 1, title: 'Show.S01E01', state: 'on_its_way' as const }];
    expect(diagnoseEpisode(diagnosisInput({ files, queue, runningSearches: ['SeasonSearch'] }))).toMatchObject({ cause: 'on_its_way', remedy: 'wait' });
    expect(diagnoseEpisode(diagnosisInput({ files, runningSearches: ['SeasonSearch'] }))).toMatchObject({ cause: 'search_running', remedy: 'wait' });
    // A paused or stalled copy goes to staff; one that moves beside it wins, and it wins over one that is stuck.
    const stopped = [{ episodeId: 1, title: 'P', state: 'stopped' as const }, { episodeId: 1, title: 'S', state: 'stuck' as const }];
    expect(diagnoseEpisode(diagnosisInput({ files, queue: stopped }))).toMatchObject({ cause: 'download_stopped', remedy: 'staff', before: [] });
    expect(diagnoseEpisode(diagnosisInput({ files, queue: [...stopped, ...queue] })).cause).toBe('on_its_way');
    // Another episode's download says nothing about this one.
    expect(diagnoseEpisode(diagnosisInput({ queue: [{ ...queue[0]!, episodeId: 2 }] })).cause).toBe('nothing_found');
  });

  it('imports a stuck download for a missing episode, and clears one that sits behind a file', () => {
    const queue = [{ episodeId: 1, title: 'Show.S01E01', state: 'stuck' as const, downloadId: 'a' }];
    const missing = diagnosisInput().episodes.map((e) => (e.id === 1 ? { ...e, episodeFileId: null } : e));
    expect(diagnoseEpisode(diagnosisInput({ episodes: missing, queue }))).toMatchObject({ cause: 'stuck_download', remedy: 'import_check' });
    expect(diagnoseEpisode(diagnosisInput({ episodes: missing }))).toMatchObject({ cause: 'missing', remedy: 'get_a_copy' });
    const held = diagnoseEpisode(diagnosisInput({ queue }));
    expect(held.cause).toBe('nothing_found');
    expect(held.before).toHaveLength(1);
  });

  it.each([
    ['a pack that also holds another episode', [{ episodeId: 1, downloadId: 'a' }, { episodeId: 2, downloadId: 'a' }]],
    ['a record with no episode', [{ episodeId: null, mayBeThis: true, downloadId: 'a' }]],
    ['a pack with one record Sonarr could not match', [{ episodeId: 1, downloadId: 'a' }, { episodeId: null, downloadId: 'a' }]],
    ['a record with no download id', [{ episodeId: 1, downloadId: null }]],
  ])('sends a stuck download to staff, and does not offer to remove it, when it is %s', (_, records) => {
    const queue = records.map((r) => ({ ...r, title: 'Show.S01', state: 'stuck' as const }));
    const missing = diagnosisInput().episodes.map((e) => (e.id === 1 ? { ...e, episodeFileId: null } : e));
    for (const input of [diagnosisInput({ queue }), diagnosisInput({ queue, episodes: missing })]) {
      expect(diagnoseEpisode(input)).toMatchObject({ cause: 'download_not_only_ours', remedy: 'staff', before: [] });
    }
  });

  it('keeps this file when its own name is right and the twin is the one named for this episode', () => {
    const episodes = [
      episode(1, 1, 1, { title: 'Alpha Runner Returns', episodeFileId: 51 }),
      episode(2, 1, 2, { title: 'Bravo Night Falls', episodeFileId: 52 }),
    ];
    const pair = (mine: string, theirs: string) => [
      file(51, { size: 9_000_000, runtimeSeconds: 1300, names: [mine] }),
      file(52, { size: 9_000_100, runtimeSeconds: 1300, names: [theirs] }),
    ];
    const right = 'Show.S01E01.Alpha.Runner.Returns.1080p.WEB-DL-GRP';
    const misplaced = 'Show.S01E02.Alpha.Runner.Returns.1080p.WEB-DL-GRP';
    const kept = diagnoseEpisode(diagnosisInput({ episodes, files: pair(right, misplaced) }));
    expect(kept.cause).toBe('nothing_found');
    expect(kept.twins).toHaveLength(1);
    expect(kept.evidence.find((e) => e.source === 'twin')?.proves).toMatch(/tell staff about S01E02/);
    // Both names agree with their own episode: the press decides.
    expect(diagnoseEpisode(diagnosisInput({ episodes, files: pair(right, 'Show.S01E02.Bravo.Night.Falls.1080p.WEB-DL-GRP') }))).toMatchObject({ cause: 'same_as_another_episode', nameDisagrees: false });
    // Its own name says the twin's episode: both hints together are believed.
    expect(diagnoseEpisode(diagnosisInput({ episodes, files: pair('Show.S01E01.Bravo.Night.Falls.1080p.WEB-DL-GRP', 'Show.S01E02.Bravo.Night.Falls.1080p.WEB-DL-GRP') }))).toMatchObject({ cause: 'same_as_another_episode', nameDisagrees: true });
  });

  it('replaces a file named for another episode, unless it may be the only copy of that one', () => {
    const episodes = [
      episode(1, 1, 1, { title: 'Alpha Runner Returns', episodeFileId: 51 }),
      episode(2, 1, 2, { title: 'Bravo Night Falls', episodeFileId: 52 }),
    ];
    const files = [file(51, { names: ['Show.S01E01.Bravo.Night.Falls.1080p.WEB-DL-GRP'] }), file(52)];
    expect(diagnoseEpisode(diagnosisInput({ episodes, files }))).toMatchObject({ cause: 'named_for_another_episode', remedy: 'replace', wrongContent: true, nameDisagrees: true });
    const only = episodes.map((e) => (e.id === 2 ? { ...e, episodeFileId: null } : e));
    expect(diagnoseEpisode(diagnosisInput({ episodes: only, files }))).toMatchObject({ cause: 'named_for_another_episode', remedy: 'staff' });
  });

  it('calls a file broken with no sound or no picture, and says only that one far below the season is much shorter', () => {
    expect(diagnoseEpisode(diagnosisInput({ files: withFile({ audioStreamCount: 0 }) })).cause).toBe('broken_file');
    expect(diagnoseEpisode(diagnosisInput({ files: withFile({ resolution: '0x0' }) })).cause).toBe('broken_file');
    const short = diagnoseEpisode(diagnosisInput({ files: withFile({ runtimeSeconds: 300 }) }));
    expect(short).toMatchObject({ cause: 'much_shorter_than_the_others', remedy: 'replace' });
    expect(short.evidence.find((e) => e.source === 'media')).toEqual({ source: 'media', finding: "300 seconds; the season's middle length is 1678 seconds", proves: 'it is much shorter than the others' });
    // Specials have any length.
    const specials = [1, 2, 3, 4, 5].map((n) => episode(n, 0, n, { episodeFileId: 50 + n }));
    expect(diagnoseEpisode(diagnosisInput({ episodes: specials, files: withFile({ runtimeSeconds: 300 }) })).cause).toBe('nothing_found');
    // Unknown is not broken.
    expect(diagnoseEpisode(diagnosisInput({ files: withFile({ audioStreamCount: null, resolution: null, runtimeSeconds: null }) })).cause).toBe('nothing_found');
  });

  it('sets the language or looks for subtitles when that is enough, and replaces on a repeat press', () => {
    const dub = withFile({ audioLanguages: 'ita/eng' });
    expect(diagnoseEpisode(diagnosisInput({ files: dub }))).toMatchObject({ cause: 'audio_starts_in_another_language', remedy: 'audio_preference' });
    const recentFixes = [{ reason: 'wrong_language', status: 'completed', at: '2026-12-20T00:00:00Z' }];
    expect(diagnoseEpisode(diagnosisInput({ files: dub, recentFixes }))).toMatchObject({ cause: 'nothing_found', remedy: 'replace' });
    expect(diagnoseEpisode(diagnosisInput({ files: withFile({ audioLanguages: 'ita' }) }))).toMatchObject({
      cause: 'audio_missing',
      remedy: 'replace',
      needsLanguages: ['eng'],
    });
    // A foreign show in its own language: only the subtitles can be missing.
    const foreign = { originalLanguage: 'jpn', files: withFile({ audioLanguages: 'jpn', subtitles: '' }) };
    expect(diagnoseEpisode(diagnosisInput(foreign))).toMatchObject({ cause: 'no_english_subtitles', remedy: 'subtitle_search' });
    expect(diagnoseEpisode(diagnosisInput({ ...foreign, files: withFile({ audioLanguages: 'jpn', subtitles: 'eng' }) })).cause).toBe('nothing_found');
    // The show's own language is unknown: an unfamiliar track proves nothing.
    expect(diagnoseEpisode(diagnosisInput({ originalLanguage: null, files: withFile({ audioLanguages: 'ita' }) })).cause).not.toBe('audio_missing');
  });

  it('never says that a language is not there, or that the sound starts in one, when a track has no label', () => {
    for (const audioLanguages of ['und', 'ita/und', 'und/eng', 'ita/eng/und', 'ita//eng']) {
      const d = diagnoseEpisode(diagnosisInput({ files: withFile({ audioLanguages, subtitles: '' }) }));
      expect([audioLanguages, d.cause, d.needsLanguages]).toEqual([audioLanguages, 'nothing_found', ['eng']]);
      expect(d.evidence.find((e) => e.source === 'audio')!.finding).toMatch(/a sound track has no language label/);
    }
    // The same for subtitles.
    const foreign = { originalLanguage: 'jpn', files: withFile({ audioLanguages: 'jpn', subtitles: 'und' }) };
    expect(diagnoseEpisode(diagnosisInput(foreign)).cause).toBe('nothing_found');
  });

  it('takes an open Fix for what it is, and lists a Fix of the whole season without calling this a second try', () => {
    const at = '2026-12-20T00:00:00Z';
    const said = (recentFixes: FixDiagnosisInput['recentFixes']) => {
      const d = diagnoseEpisode(diagnosisInput({ recentFixes }));
      return { repeat: d.repeat, ...d.evidence.find((e) => e.source === 'earlier_fixes') };
    };
    expect(said([{ reason: 'wont_play_corrupt', status: 'actioned', at }])).toMatchObject({ repeat: false, finding: "2026-12-20, won't play: still open", proves: 'a Fix is at work here now' });
    expect(said([{ reason: 'wont_play_corrupt', status: 'failed', at }])).toMatchObject({ repeat: false, finding: "2026-12-20, won't play: did not work" });
    expect(said([{ reason: 'auto', status: 'completed', at }])).toMatchObject({ repeat: true, finding: '2026-12-20, no reason asked: finished' });
    expect(said([{ reason: 'wrong_language', status: 'completed', at, wholeSeason: true }])).toMatchObject({
      repeat: false,
      finding: '2026-12-20, wrong language, the whole season: finished',
      proves: 'a Fix of the whole season finished; whether it changed this file is not known',
    });
  });

  it('says it when the number in the name is another episode, and has a sentence for a name that says nothing', () => {
    const title = (name: string[]) => diagnoseEpisode(diagnosisInput({ files: withFile({ names: name }) }));
    const other = title(['Show.S01E04.1080p.WEB-DL-GRP']);
    expect(other.evidence.find((e) => e.source === 'title')).toMatchObject({
      finding: 'the number in the name is S01E04, not S01E01: Show.S01E04.1080p.WEB-DL-GRP',
      proves: 'it may be another episode, or only posted under another numbering',
    });
    expect(other).toMatchObject({ cause: 'nothing_found', nameDisagrees: false });
    expect(title(['Show.S01E01.1080p.WEB-DL-GRP']).evidence.find((e) => e.source === 'title')).toMatchObject({
      finding: 'the name has the right number and no episode title: Show.S01E01.1080p.WEB-DL-GRP',
      proves: 'nothing about the content',
    });
  });

  it('never decides from a failed play, and replaces when nothing is found', () => {
    const d = diagnoseEpisode(diagnosisInput({ playbackErrors: 3 }));
    expect(d).toMatchObject({ cause: 'nothing_found', remedy: 'replace', wrongContent: false });
    expect(d.evidence.find((e) => e.source === 'playback')?.finding).toMatch(/^3 failed/);
  });
});

const rawRelease = (title: string, over: Record<string, unknown> = {}) => {
  const numbers = [...title.matchAll(/E(\d{2})/g)].map((m) => Number(m[1]));
  return {
    guid: `guid-${title}`,
    indexerId: 1,
    indexer: 'Indexer',
    title,
    size: 2_400_000_000,
    quality: { quality: { id: 3, name: 'WEBDL-1080p', source: 'web', resolution: 1080 }, revision: { version: 1 } },
    releaseGroup: title.split('-').at(-1),
    approved: true,
    downloadAllowed: true,
    rejections: [],
    languages: [{ id: 1, name: 'English' }],
    protocol: 'usenet',
    seasonNumber: 6,
    episodeNumbers: numbers,
    ...over,
  };
};
const release = (title: string, over: Record<string, unknown> = {}): ArrRelease => arrReleaseSchema.parse(rawRelease(title, over));

describe('the languages a new copy needs', () => {
  const ENG_JPN = ['eng', 'jpn'];
  const need = (current: string | null, others: Array<string | null>, o: { wrongContent?: boolean; originalLanguage?: string | null } = {}) =>
    languagesNeeded({ current: file(50, { audioLanguages: current }), wrongContent: false, originalLanguage: 'jpn', files: [file(50, { audioLanguages: current }), ...others.map((audioLanguages, i) => file(51 + i, { audioLanguages }))], ...o });

  it('goes by the current file when it is this episode', () => {
    expect(need('eng/jpn', ['jpn', 'jpn'])).toEqual(['eng']);
    expect(need('jpn', ['eng', 'eng'])).toEqual(ENG_JPN);
    expect(need('jpn/und', ['eng', 'eng'])).toEqual(ENG_JPN);
  });
  it("goes by most of the show's other files when it is not, or when it says nothing", () => {
    for (const [current, wrongContent] of [['eng', true], ['jpn', true], ['ger', false], ['und', false], [null, false]] as const) {
      expect([current, need(current, ['eng/jpn', 'eng', 'jpn', 'und', null], { wrongContent })]).toEqual([current, ['eng']]);
      expect([current, need(current, ['eng/jpn', 'jpn'], { wrongContent })]).toEqual([current, ENG_JPN]);
      expect([current, need(current, [], { wrongContent })]).toEqual([current, ENG_JPN]);
    }
  });
  it('does not count the files of another show of the same name', () => {
    const files = [...Array.from({ length: 7 }, (_, i) => file(1 + i, { audioLanguages: 'eng' })), ...Array.from({ length: 5 }, (_, i) => file(8 + i, { audioLanguages: 'jpn' }))];
    const input = { current: files[0]!, wrongContent: true, files, originalLanguage: 'jpn' };
    expect(languagesNeeded(input)).toEqual(['eng']);
    expect(languagesNeeded({ ...input, namesakeFiles: new Set([1, 2, 3, 4, 5, 6, 7]) })).toEqual(ENG_JPN);
  });
  it('is English for an English show, and asks nothing where nothing is known', () => {
    expect(need('swe', ['swe', 'swe'], { originalLanguage: 'eng' })).toEqual(['eng']);
    expect(need('swe', ['swe', 'swe'], { originalLanguage: null })).toEqual([]);
    expect(need('swe', ['eng', 'eng'], { originalLanguage: null })).toEqual(['eng']);
    expect(languagesNeeded({ current: null, wrongContent: false, files: [file(51, { audioLanguages: 'eng' })], originalLanguage: 'jpn' })).toEqual(['eng']);
  });
  it('is asked for by every cause that replaces, and by no other', () => {
    expect(diagnoseEpisode(diagnosisInput({ files: withFile({ dynamicRange: 'DV' }) })).needsLanguages).toEqual(['eng']);
    expect(diagnoseEpisode(diagnosisInput({ files: withFile({ audioStreamCount: 0 }) })).needsLanguages).toEqual(['eng']);
    expect(diagnoseEpisode(diagnosisInput({ files: withFile({ audioLanguages: 'ita/eng' }) })).needsLanguages).toEqual([]);
  });
});

describe('choosing the release', () => {
  const titled = ghostsEpisodes.map((e) => ({ ...e, title: ['Alpha Runner Returns', 'Bravo Night Falls', 'Charlie Comes Home', 'Delta Force Five'][e.episodeNumber - 1]! }));
  const choose = (releases: ArrRelease[], over: Partial<Parameters<typeof chooseReplacement>[0]> = {}) =>
    chooseReplacement({
      releases,
      target: {
        kind: 'sonarr',
        seriesId: 1,
        seriesYear: 2021,
        episodeId: 603,
        seasonNumber: 6,
        episodeNumber: 3,
        label: 'S06E03',
        seasonEpisodes: titled.map((e) => ({ id: e.id, seasonNumber: 6, episodeNumber: e.episodeNumber, title: e.title, hasFile: true })),
      },
      slot: [titled[2]!],
      current: { ...NO_IDENTITY, sceneName: 'Ghosts.S06E03.1080p.WEB-DL-OLD', releaseName: null, releaseGroup: 'OLD', qualityName: 'WEBDL-1080p' },
      tried: [],
      wrongContent: false,
      needsLanguages: [],
      originalLanguage: 'eng',
      ...over,
    });
  const why = (c: ReturnType<typeof choose>) => Object.fromEntries(c.dropped.map((d) => [d.title, d.why]));
  const silent = 'Ghosts.S06E03.1080p.WEB-DL-NEW';
  const agrees = 'Ghosts.S06E03.Charlie.Comes.Home.1080p.WEB-DL-TWO';

  it('takes only Usenet releases, and says so', () => {
    const c = choose([release('Ghosts.S06E03.Charlie.Comes.Home.1080p-A', { protocol: 'torrent' }), release('Ghosts.S06E03.Charlie.Comes.Home.1080p-B', { protocol: undefined }), release('Ghosts.S06E03.Charlie.Comes.Home.1080p-C')]);
    expect(c.ranked.map((r) => r.group)).toEqual(['C']);
    expect(c.dropped.map((d) => RELEASE_DROP_TEXT[d.why])).toEqual(Array(2).fill('is a torrent, or Sonarr does not say; this Fix takes only Usenet releases for now'));
  });

  it('takes no release that says remux, at any resolution, nor one of the best quality of the profile: Sonarr could import it over the marked file', () => {
    const uhd = { quality: { id: 19, name: 'Bluray-2160p', source: 'bluray', resolution: 2160 }, revision: { version: 1 } };
    const best = release('Ghosts.S06E03.2160p.BluRay-TOP', { quality: uhd });
    const remuxes = ['Ghosts.S06E03.2160p.BluRay.REMUX-A', 'Ghosts S06E03 1080p BDRemux-B', 'Ghosts.S06E03.UHD-Remux.2160p-C'].map((x) => release(x));
    const c = choose([...remuxes, best, release(silent)], { bestQualityId: 19 });
    expect(c.ranked.map((r) => r.title)).toEqual([silent]);
    expect(c.dropped.map((d) => d.why)).toEqual(Array(4).fill('passes_the_mark'));
    expect(choose([best, release(silent)]).ranked).toHaveLength(2);
    // An episode without a file has nothing to protect.
    expect(choose(remuxes, { current: null, bestQualityId: 19 }).ranked).toHaveLength(3);
  });

  it('drops the current release, its group and quality, one already tried, a pack and another episode', () => {
    const c = choose(
      [
        release('Ghosts.S06E03.1080p.WEB-DL-OLD'),
        release('Ghosts.S06E03.Charlie.Comes.Home.1080p.AMZN.WEB-DL-OLD'),
        release('Ghosts.S06E03.1080p.WEB-DL-TRIED'),
        release('Ghosts.S06.1080p.WEB-DL-PACK', { fullSeason: true, episodeNumbers: [] }),
        release('Ghosts.S06E03.Delta.Force.Five.1080p.WEB-DL-LIE'),
        release('Ghosts.S06E04.1080p.WEB-DL-NEXT'),
        release(silent),
      ],
      { tried: ['ghosts s06e03 1080p web-dl-tried', 'Ghosts.S06E03.1080p.WEB-DL-TRIED'] },
    );
    expect(c.ranked.map((r) => r.title)).toEqual([silent]);
    expect(why(c)).toMatchObject({
      'Ghosts.S06E03.1080p.WEB-DL-OLD': 'same_release',
      'Ghosts.S06E03.Charlie.Comes.Home.1080p.AMZN.WEB-DL-OLD': 'same_group_and_quality',
      'Ghosts.S06E03.1080p.WEB-DL-TRIED': 'tried_before',
      'Ghosts.S06.1080p.WEB-DL-PACK': 'pack_or_other_episodes',
      'Ghosts.S06E03.Delta.Force.Five.1080p.WEB-DL-LIE': 'named_for_another_episode',
    });
  });

  it('puts a confirmed name first, then another group, then one without a group, then the order Sonarr gave', () => {
    const HD = { quality: { quality: { id: 5, name: 'WEBDL-720p', source: 'web', resolution: 720 }, revision: { version: 1 } } };
    const named = 'Ghosts.S06E03.Charlie.Comes.Home.720p.WEB-DL-OLD';
    const nameless = 'Ghosts.S06E03.Charlie.Comes.Home.720p.WEB-DL';
    const sameSilent = 'Ghosts.S06E03.720p.WEB-DL-OLD';
    const list = [release(sameSilent, HD), release(silent), release(named, HD), release(nameless, { ...HD, releaseGroup: undefined }), release(agrees)];
    expect(choose(list).ranked.map((r) => r.title)).toEqual([agrees, nameless, named, silent, sameSilent]);
    // A fault of the encode or the sound says nothing about the group.
    expect(choose(list, { anyGroup: true }).ranked.map((r) => r.title)).toEqual([named, nameless, agrees, sameSilent, silent]);
  });

  it('takes only a confirmed name for wrong content', () => {
    expect(why(choose([release(silent), release(agrees)], { wrongContent: true }))).toEqual({ [silent]: 'name_does_not_confirm' });
  });

  describe('the language', () => {
    const inLanguage = (title: string, ...languages: string[]) => release(title, { languages: languages.map((name, id) => ({ id, name })) });
    const swedish = inLanguage('Ghosts.S06E03.Charlie.Comes.Home.SWEDiSH.1080p.WEB-DL-A', 'Swedish');
    const order = (list: ArrRelease[], over: Parameters<typeof choose>[1]) => choose(list, over).ranked.map((r) => r.group);

    it('drops one that is only in another language, and ranks one that does not say after a clear one', () => {
      const multi = inLanguage('Ghosts.S06E03.Charlie.Comes.Home.MULTi.1080p.WEB-DL-B', 'Swedish');
      const unknown = inLanguage('Ghosts.S06E03.Charlie.Comes.Home.1080p.WEB-DL-C', 'Unknown');
      const none = inLanguage('Ghosts.S06E03.Charlie.Comes.Home.1080p.WEB-DL-D');
      const both = inLanguage('Ghosts.S06E03.Charlie.Comes.Home.SWEDiSH.1080p.WEB-DL-E', 'Swedish', 'English');
      const plain = inLanguage('Ghosts.S06E03.1080p.WEB-DL-F', 'English');
      const subs = inLanguage('Ghosts.S06E03.Charlie.Comes.Home.SWEDiSH.MULTi-SUBS.1080p.WEB-DL-G', 'Swedish');
      const c = choose([swedish, multi, unknown, none, both, plain, subs], { needsLanguages: ['eng'] });
      // After the name: a copy in another language is turned away, and one of another episode may not be.
      expect(c.ranked.map((r) => r.group)).toEqual(['E', 'B', 'C', 'D', 'F']);
      expect(why(c)).toEqual({ [swedish.title]: 'another_language', [subs.title]: 'another_language' });
      expect(choose([swedish], { needsLanguages: [] }).ranked).toHaveLength(1);
    });

    it('takes the English of a dubbed show first, then DUAL, and last a name that may say nothing', () => {
      const plain = inLanguage('Ghosts.S06E03.1080p.WEB-DL-SILENT', 'Japanese');
      const dual = inLanguage('Ghosts.S06E03.DUAL.1080p.WEB-DL-DUAL', 'Japanese');
      const dub = inLanguage('Ghosts.S06E03.1080p.WEB-DL.English.Dub-DUB', 'English');
      const original = inLanguage('Ghosts.S06E03.1080p.WEB-DL-ORIGINAL', 'Original');
      const show = { originalLanguage: 'jpn' };
      expect(order([plain, dual, swedish, dub], { ...show, needsLanguages: ['eng'] })).toEqual(['DUB', 'DUAL', 'SILENT']);
      // The show's own language will do as well: Sonarr's order stays.
      expect(order([plain, original, dual, swedish, dub], { ...show, needsLanguages: ['eng', 'jpn'] })).toEqual(['SILENT', 'ORIGINAL', 'DUAL', 'DUB']);
      // That last one comes after an upscale and after a silent name too: three of them would use up the downloads.
      const upscale = inLanguage('Ghosts.S06E03.1080p.UPSCALED.WEB-DL-UP', 'English');
      const named = inLanguage('Ghosts.S06E03.Charlie.Comes.Home.1080p.WEB-DL-NAMED', 'Japanese');
      expect(order([named, upscale, dub], { ...show, needsLanguages: ['eng'] })).toEqual(['DUB', 'UP', 'NAMED']);
      // Before the group.
      expect(order([inLanguage('Ghosts.S06E03.DUAL.1080p.WEB-DL-DUAL', 'Japanese'), inLanguage('Ghosts.S06E03.720p.WEB-DL-OLD', 'English')], { ...show, needsLanguages: ['eng'], current: { ...NO_IDENTITY, releaseGroup: 'OLD', qualityName: 'SDTV' } })).toEqual(['OLD', 'DUAL']);
      // The show's own language has no code here, so the name may only say nothing.
      expect(order([inLanguage('Ghosts.S06E03.1080p.WEB-DL-X', 'Malayalam'), swedish, dub], { originalLanguage: null, needsLanguages: ['eng'] })).toEqual(['DUB', 'X']);
    });
  });

  it('takes an upscale only after every genuine copy', () => {
    const titles = ['Ghosts.S06E03.Charlie.Comes.Home.1080p.UPSCALED.DVDRip-A', 'Ghosts.S06E03.Charlie.Comes.Home.1080p.AI-Upscale-B', 'Ghosts.S06E03.1080p.AIUpscaled.x265-C', 'Ghosts.S06E03.1080p.Up-Scaled.x265-F', 'Ghosts.S06E03.1080p.UPSCL.x265-G', 'Ghosts.S06E03.1080p.AI.Enhanced.x265-H', 'Ghosts.S06E03.480p.WEB-DL-D', 'Ghosts.S06E03.Charlie.Comes.Home.480p.WEB-DL-E'];
    expect(choose(titles.map((t) => release(t))).ranked.map((r) => r.group)).toEqual(['E', 'D', 'A', 'B', 'C', 'F', 'G', 'H']);
  });

  it('uses a release Sonarr turned down only because a file is there, and never an override for an episode with one', () => {
    const behindFile = release('Ghosts.S06E03.1080p.WEB-DL-SAMEQ', { approved: false, rejections: ['Existing file on disk is of equal or higher preference: WEBDL-1080p v1'] });
    const lowScore = release('Ghosts.S06E03.1080p.WEB-DL-LOW', { approved: false, rejections: ['Custom Formats x265 (HD) have score -9925 below Series profile minimum 0'] });
    const c = choose([behindFile, lowScore]);
    expect(c.ranked.map((r) => r.title)).toEqual([behindFile.title]);
    expect(why(c)).toEqual({ [lowScore.title]: 'needs_override' });
    const missing = choose([lowScore], { current: null });
    expect(missing.ranked).toMatchObject([{ title: lowScore.title, override: true }]);
  });
});

describe('spare episodes', () => {
  const rules = { now: NOW, slotIds: new Set([1]) };
  const full = episode(1, 2, 1, { episodeFileId: 51 });

  it('leaves out every episode a run could harm', () => {
    const { usable, excluded } = spareEpisodes(
      [
        full,
        episode(2, 2, 2, { airDateUtc: '2026-12-29T02:00:00Z' }),
        episode(3, 2, 3, { airDateUtc: '2027-01-03T00:00:00Z' }),
        episode(4, 2, 4),
        episode(5, 2, 5),
        episode(6, 2, 6),
        episode(7, 3, 1),
        episode(8, 2, 8),
      ],
      { ...rules, queuedEpisodeIds: new Set([4]), requestedEpisodeIds: new Set([5]), namedEpisodeIds: new Set([6]) },
    );
    expect(usable.map((e) => e.id)).toEqual([8]);
    expect(Object.fromEntries(excluded.map((x) => [x.episode.id, x.why]))).toEqual({
      2: 'aired_or_airing_soon',
      3: 'aired_or_airing_soon',
      4: 'in_queue',
      5: 'open_request',
      6: 'named_by_a_file',
      7: 'would_complete_season',
    });
  });

  it('takes one that is not monitored first, then this season, specials and other seasons, aired before undated', () => {
    const pairs = [
      episode(10, 3, 1), episode(11, 3, 2),
      episode(20, 0, 1), episode(21, 0, 2),
      episode(30, 2, 2, { airDateUtc: null }), episode(31, 2, 3),
      episode(40, 3, 9, { monitored: false }),
    ];
    const { usable } = spareEpisodes([full, ...pairs], rules);
    expect(usable.map((e) => e.id)).toEqual([40, 31, 30, 20, 21, 10, 11]);
    expect(spareEpisodes([full, ...pairs], { ...rules, unmonitoredOnly: true }).usable.map((e) => e.id)).toEqual([40]);
  });

  it('leaves out a season someone waits for in Seerr, and any completing episode only when Seerr was not read', () => {
    // Season 3 misses one episode, season 2 and the specials one each as well.
    const show = [full, episode(2, 2, 2), episode(3, 3, 1), episode(4, 0, 1)];
    const why = (awaitedSeasons?: ReadonlySet<number>) => {
      const r = spareEpisodes(show, { ...rules, awaitedSeasons });
      return { usable: r.usable.map((e) => e.id), excluded: Object.fromEntries(r.excluded.map((x) => [x.episode.id, x.why])) };
    };
    expect(why(new Set())).toEqual({ usable: [2, 4, 3], excluded: {} });
    expect(why(new Set([2]))).toEqual({ usable: [4, 3], excluded: { 2: 'season_awaited_in_seerr' } });
    expect(why()).toEqual({ usable: [], excluded: { 2: 'would_complete_season', 3: 'would_complete_season', 4: 'would_complete_season' } });
    // Read in part: what is known stays out, and so does any episode that would complete its season.
    const part = spareEpisodes([...show, episode(5, 2, 3), episode(6, 4, 1), episode(7, 4, 2)], { ...rules, awaitedSeasons: new Set([4]), seerrUnsure: true });
    expect(part.usable.map((e) => e.id)).toEqual([2, 5]);
  });

  it('knows a show without any from one whose spare is only taken, waits for something or does not fit the file', () => {
    const because = (episodes: FixPlanEpisode[], over: Partial<Parameters<typeof spareEpisodes>[1]> = {}, count = 1) => {
      const { usable, excluded } = spareEpisodes([full, ...episodes], { ...rules, awaitedSeasons: new Set(), ...over });
      return whyNoPlace(usable, excluded, count);
    };
    const spare = episode(8, 2, 8);
    // Another open Fix has its copy there. The other files of the show say nothing.
    const taken = episode(8, 2, 8, { episodeFileId: 88 });
    expect(because([taken], { heldEpisodeIds: new Set([8]) })).toBe('soon');
    expect(because([taken])).toBe('show');
    expect(because([spare], { queuedEpisodeIds: new Set([8]) })).toBe('soon');
    expect(because([spare], { requestedEpisodeIds: new Set([8]) })).toBe('soon');
    expect(because([episode(8, 2, 8, { airDateUtc: '2026-12-29T02:00:00Z' })])).toBe('later');
    expect(because([spare], { awaitedSeasons: new Set([2]) })).toBe('later');
    // It would complete its season, and Seerr is not clear or was not read: a request ends, so this is not the show's fault for ever.
    expect(because([spare], { awaitedSeasons: undefined })).toBe('later');
    expect(because([spare], { seerrUnsure: true })).toBe('later');
    expect(because([spare], { unmonitoredOnly: true })).toBe('setting');
    // Two in the way: free only when both are over, so it says the later of the two.
    expect(because([spare, episode(9, 2, 9, { airDateUtc: '2026-12-29T02:00:00Z' })], { queuedEpisodeIds: new Set([8]) }, 2)).toBe('later');
    // It is this file: two episodes and one spare, or a spare that has this file's name.
    expect(because([spare], {}, 2)).toBe('file');
    expect(because([spare], { namedEpisodeIds: new Set([8]) })).toBe('file');
    expect(because([])).toBe('show');
  });

  it('needs one for each episode of the file, all in one season', () => {
    const place = (id: number, seasonNumber: number) => ({ episodeId: id, seasonNumber, episodeNumber: id, label: '', monitored: true, aired: true });
    expect(chooseStagingEpisodes([place(1, 2), place(2, 3), place(3, 3)], 2)).toEqual([2, 3]);
    expect(chooseStagingEpisodes([place(1, 2), place(2, 3)], 2)).toBeNull();
    expect(chooseStagingEpisodes([place(1, 2)], 1)).toEqual([1]);
    // Numbers that follow each other: Sonarr reads "S00E03-E08" as six episodes.
    const at = (episodeId: number, episodeNumber: number) => ({ episodeId, seasonNumber: 0, episodeNumber });
    expect(chooseStagingEpisodes([at(1, 3), at(2, 8), at(3, 7)], 2)).toEqual([3, 2]);
    expect(chooseStagingEpisodes([at(1, 3), at(2, 8)], 2)).toBeNull();
    expect(chooseStagingEpisodes([at(1, 3), at(2, 8)], 1)).toEqual([1]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The reads
// ---------------------------------------------------------------------------------------------------------------------

interface StubShow {
  tags?: number[];
  id: number;
  title: string;
  rootFolderPath?: string;
  ended?: boolean;
  seriesType?: string;
  /** Sonarr's minutes for an episode. */
  minutes?: number;
  episodes: Array<{ id: number; s: number; e: number; monitored?: boolean; file?: { id: number; size: number; runTime: string } }>;
}

const GHOSTS_SHOW: StubShow = {
  id: 700,
  title: 'Ghosts (US)',
  episodes: [
    ...GHOSTS.map((g) => ({ id: 600 + g.e, s: 6, e: g.e, file: { id: 9000 + g.e, size: g.size, runTime: g.runTime } })),
    { id: 620, s: 6, e: 20 },
    { id: 621, s: 6, e: 21 },
  ],
};
/** Every episode on disk: no spare. */
const FULL_SHOW: StubShow = {
  id: 701,
  title: 'Full Show',
  episodes: [1, 2].map((n) => ({ id: 800 + n, s: 1, e: n, file: { id: 8800 + n, size: 1_000_000_000 * n, runTime: `4${n}:10` } })),
};
/** An old show with specials to spare: never borrowed for another show. */
const LENDER: StubShow = {
  id: 702,
  title: 'Old Lender',
  ended: true,
  episodes: [
    { id: 901, s: 1, e: 1, file: { id: 9901, size: 700_000_000, runTime: '22:00' } },
    ...[1, 2, 3].map((n) => ({ id: 910 + n, s: 0, e: n, monitored: false })),
  ],
};

/** The download client this app reads, by the name it uses for it. */
const SAB = { host: 'sab.downloads.svc.cluster.local', port: 8080 };
/** A Seerr with no request. */
const NOBODY: SeerrRequestReader = { getRequests: async () => ({ pageInfo: { pages: 0, pageSize: 100, page: 1, results: 0 }, results: [] }) };

/** A Sonarr that answers GETs only: any other method fails the test. */
function stubSonarr(shows: StubShow[], releases: unknown[] = [], queue: unknown[] = [], leftovers: Array<{ id: number; size: number; runTime: string }> = []) {
  const calls: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const quality = { quality: { id: 3, name: 'WEBDL-1080p', source: 'web', resolution: 1080 }, revision: { version: 1, real: 0 } };
  const seriesBody = (s: StubShow) => ({
    id: s.id, title: s.title, sortTitle: s.title.toLowerCase(), year: 2021, tvdbId: s.id * 10, tmdbId: s.id, monitored: true, monitorNewItems: 'all',
    qualityProfileId: 1, rootFolderPath: s.rootFolderPath ?? '/data/tv', path: `/data/tv/${s.title}`, tags: s.tags ?? [], seriesType: s.seriesType ?? 'standard', seasonFolder: true,
    status: s.ended ? 'ended' : 'continuing', ended: s.ended ?? false, added: '2024-01-01T00:00:00Z', originalLanguage: { id: 1, name: 'English' }, runtime: s.minutes,
    statistics: { episodeFileCount: s.episodes.filter((e) => e.file).length, episodeCount: s.episodes.length, totalEpisodeCount: s.episodes.length, sizeOnDisk: 1 },
  });
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const p = url.pathname.replace('/api/v3', '');
    calls.push(`${init.method ?? 'GET'} ${p}`);
    if ((init.method ?? 'GET') !== 'GET') return json({ message: 'read-only' }, 405);
    const show = shows.find((s) => s.id === Number(url.searchParams.get('seriesId')));
    if (p === '/series') return json(shows.map(seriesBody));
    if (p.startsWith('/series/')) return json(seriesBody(shows.find((s) => s.id === Number(p.split('/')[2]))!));
    if (p === '/episode') {
      return json(show!.episodes.map((e) => ({ id: e.id, seriesId: show!.id, seasonNumber: e.s, episodeNumber: e.e, title: `Title ${e.id}`, airDateUtc: AIRED, hasFile: !!e.file, monitored: e.monitored ?? true, episodeFileId: e.file?.id ?? 0 })));
    }
    if (p === '/episodefile') {
      const held = [...new Map(show!.episodes.filter((e) => e.file).map((e) => [e.file!.id, e])).values(), ...leftovers.map((file) => ({ s: 6, e: 99, file }))];
      return json(held.map((e) => ({ id: e.file!.id, seriesId: show!.id, seasonNumber: e.s, relativePath: `Season ${e.s}/x${e.e}.mkv`, sceneName: null, releaseGroup: 'OLD', size: e.file!.size, quality, mediaInfo: { audioLanguages: 'eng', subtitles: 'eng', runTime: e.file!.runTime, audioStreamCount: 1, resolution: '1920x1080' } })));
    }
    if (p === '/history/series' || p === '/command' || p === '/release') return json(p === '/release' ? releases : []);
    if (p === '/queue') return json({ page: 1, pageSize: 200, totalRecords: queue.length, records: queue });
    if (p === '/config/mediamanagement') return json({ recycleBin: '', enableMediaInfo: true, autoUnmonitorPreviouslyDownloadedEpisodes: false, copyUsingHardlinks: true });
    if (p === '/downloadclient') {
      const client = { implementation: 'Sabnzbd', enable: true, protocol: 'usenet', priority: 1 };
      const at = (host: string) => [{ name: 'host', value: host }, { name: 'port', value: 8080 }, { name: 'apiKey', value: 'secret' }];
      return json([{ ...client, id: 1, name: 'SABnzbd', tags: [], fields: at('sab.downloads') }, { ...client, id: 2, name: 'SABnzbd-Fast', tags: [5], fields: at('sab-fast.downloads') }]);
    }
    if (p === '/health') return json([]);
    if (p.startsWith('/indexer/')) return json({ downloadClientId: 0 });
    if (p === '/config/downloadclient') return json({ autoRedownloadFailed: false });
    if (p === '/notification') return json([{ name: 'Chat', implementation: 'Discord', tags: [], onGrab: true, onRename: false, fields: [{ name: 'webHookUrl', value: 'https://secret.test/hook' }] }]);
    return json({ message: `no stub for ${p}` }, 404);
  }) as typeof fetch;
  const o = { apiKey: 'k', retryDelayMs: 0, fetchImpl } as const;
  const arr: ArrClientBundle = buildArrClientBundle({
    sonarr: { baseUrl: 'http://sonarr.test:8989', ...o },
    radarr: { baseUrl: 'http://radarr.test:7878', ...o },
    lidarr: { baseUrl: 'http://lidarr.test:8686', ...o },
    bazarr: { baseUrl: 'http://bazarr.test:6767', ...o },
  });
  return { arr, calls, onlyReads: () => calls.every((c) => c.startsWith('GET ')) };
}

describe('planEpisodeFix and runFixCensus: reads only', () => {
  let t: TestDb;
  const itemIds = new Map<number, string>();

  beforeAll(async () => {
    t = await bootMigratedDb();
    await upsertMediaItemsBatch({
      db: t.db,
      arrKind: 'sonarr',
      items: [GHOSTS_SHOW, FULL_SHOW].map((s) => ({ arrItemId: s.id, tvdbId: s.id * 10, title: s.title, sortTitle: s.title.toLowerCase(), monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/data/tv' })),
    });
    for (const m of await t.db.query.mediaItems.findMany()) itemIds.set(m.arrItemId, m.id);
  }, 240_000);
  afterAll(async () => {
    await t.stop();
  });
  beforeEach(async () => {
    await t.db.delete(fixRequests);
  });

  it('plans Ghosts S06E03: the twin, a spare episode, no search unless asked, and nothing written', async () => {
    const s = stubSonarr([GHOSTS_SHOW], [rawRelease('Ghosts.S06E03.1080p.WEB-DL-NEW')]);
    const input = { db: t.db, arr: s.arr, mediaItemId: itemIds.get(700)!, episodeId: 603, now: NOW, clientAddresses: [SAB] };
    const plan = await planEpisodeFix(input);
    expect(plan.diagnosis).toMatchObject({ cause: 'same_as_another_episode', remedy: 'replace' });
    expect(plan.diagnosis.twins.map((x) => x.episodes)).toEqual(['S06E01']);
    expect(plan.place).toMatchObject({ kind: 'spare', episodes: [{ episodeId: 620 }], alternatives: 1 });
    expect(plan.releases).toBeNull();
    expect(s.calls).not.toContain('GET /release');
    expect(plan.couldNotTell.join(' ')).toMatch(/--search/);
    // E02 and E04 are within a second: the length cannot vouch for a new copy.
    expect(plan.couldNotTell.join(' ')).toMatch(/2 other file\(s\) of the season are within a second/);

    const searched = await planEpisodeFix({ ...input, search: true });
    expect(s.calls.filter((c) => c === 'GET /release')).toHaveLength(1);
    // Wrong content needs a name that confirms the episode; this one says nothing.
    expect(searched.releases).toMatchObject({ searched: 1, ranked: [], dropped: [{ why: 'name_does_not_confirm' }] });
    expect(s.onlyReads()).toBe(true);
    expect(await t.db.select().from(fixRequests)).toEqual([]);
  });

  it('chooses as if the failed download of this episode were gone from the queue already', async () => {
    const failed = { id: 1, seriesId: 700, episodeId: 603, seasonNumber: 6, downloadId: 'own', title: 'Ghosts.S06E03.720p.WEB-DL-BAD', status: 'failed', trackedDownloadState: 'downloading', trackedDownloadStatus: 'warning' };
    const listed = rawRelease('Ghosts.S06E03.Title.603.1080p.WEB-DL-NEW', { approved: false, rejections: ['Release in queue has an equal or higher Custom Format score: 2350', 'Release in queue is of equal or higher preference: WEBDL-2160p v1'] });
    const input = { db: t.db, mediaItemId: itemIds.get(700)!, episodeId: 603, now: NOW, clientAddresses: [SAB], search: true };
    const plan = await planEpisodeFix({ ...input, arr: stubSonarr([GHOSTS_SHOW], [listed], [failed]).arr });
    expect(plan).toMatchObject({ diagnosis: { before: [expect.stringContaining('-BAD') as string] }, releases: { ranked: [{ title: 'Ghosts.S06E03.Title.603.1080p.WEB-DL-NEW' }], dropped: [] } });
    expect((await planEpisodeFix({ ...input, arr: stubSonarr([GHOSTS_SHOW], [listed]).arr })).releases).toMatchObject({ ranked: [], dropped: [{ why: 'not_allowed' }] });
  });

  it("says that it can't tell a file that is too long in a show where most are", async () => {
    const input = { db: t.db, mediaItemId: itemIds.get(700)!, episodeId: 602, now: NOW, clientAddresses: [SAB] };
    const plan = await planEpisodeFix({ ...input, arr: stubSonarr([{ ...GHOSTS_SHOW, minutes: 10 }]).arr });
    expect(plan.diagnosis.cause).toBe('nothing_found');
    expect(plan.couldNotTell).toContain("Whether the file is too long: Sonarr says 10 minutes and it has 21, but 3 of the 3 other files are as far off. Either Sonarr's minutes are wrong, or many files of this show are.");
    expect((await planEpisodeFix({ ...input, arr: stubSonarr([{ ...GHOSTS_SHOW, minutes: 21 }]).arr })).couldNotTell.join(' ')).not.toContain('too long');
    // Exactly half of the others: that is no answer either.
    const half = { ...GHOSTS_SHOW, minutes: 12, episodes: ['50:00', '50:01', '50:02', '12:00', '12:01'].map((runTime, i) => ({ id: 601 + i, s: 6, e: i + 1, file: { id: 9001 + i, size: 500_000_000 + i * 50_000_000, runTime } })) };
    expect((await planEpisodeFix({ ...input, arr: stubSonarr([half]).arr })).couldNotTell.join(' ')).toContain('but 2 of the 4 other files are as far off');
  });

  it('reads the other show of the same name from Sonarr, and only when there is one with files', async () => {
    const at = (id: number, title: string, minutes: number, runTimes: string[]): StubShow => ({ id, title, minutes, episodes: [...runTimes.map((runTime, i) => ({ id: id * 100 + i, s: 1, e: i + 1, file: { id: id * 1000 + i, size: id * 1_000_000 + i * 50_000_000, runTime } })), { id: id * 100 + 50, s: 1, e: 50 }] });
    const old = at(710, 'Twice Told', 25, ['24:01', '44:16', '24:09', '45:03', '30:30', '24:33', '24:19']);
    const remake = at(711, 'Twice Told (2019)', 44, ['43:01', '44:16', '43:31', '45:03', '30:30']);
    const row = (x: StubShow, onDiskFileCount: number) => ({ arrItemId: x.id, tvdbId: x.id * 10, title: x.title, sortTitle: x.title.toLowerCase(), year: 2019, monitored: true, qualityProfileId: 1, qualityProfileName: 'Any', rootFolder: '/data/tv', onDiskFileCount });
    const save = (files: number) => upsertMediaItemsBatch({ db: t.db, arrKind: 'sonarr', items: [row(old, 6), row(remake, files)] });
    const plan = async (episodeId: number, of = old, queue: unknown[] = []) => {
      const s = stubSonarr([old, remake], [], queue);
      const [item] = await t.db.select().from(mediaItems).where(eq(mediaItems.arrItemId, of.id));
      const read = await planEpisodeFix({ db: t.db, arr: s.arr, mediaItemId: item!.id, episodeId, now: NOW, clientAddresses: [SAB] });
      expect(s.onlyReads()).toBe(true);
      return { ...read, lists: s.calls.filter((c) => c === 'GET /episodefile').length, note: read.couldNotTell.find((x) => x.startsWith('Whether the file is this show or')) };
    };
    try {
      await save(5);
      expect(await plan(71001)).toMatchObject({ diagnosis: { cause: 'another_show_of_the_same_name', remedy: 'replace', wrongContent: true }, lists: 2, note: undefined });
      expect(await plan(71002)).toMatchObject({ diagnosis: { cause: 'nothing_found' }, lists: 2, note: undefined });
      expect(await plan(71004)).toMatchObject({ diagnosis: { cause: 'nothing_found' }, note: 'Whether the file is this show or Twice Told (2019): S01E05 has the same length in both, to the second, so one of the two very likely has the wrong file. Play it.' });
      // The other show's own file, and an episode without one.
      expect(await plan(71101, remake)).toMatchObject({ diagnosis: { cause: 'nothing_found' }, note: expect.stringContaining('Twice Told (2019)') as string });
      expect(await plan(71050)).toMatchObject({ diagnosis: { cause: 'missing' }, lists: 1 });
      // A run that waits looks again every pass. What it waits for does not depend on the other show, so that is not read.
      const coming = { id: 1, seriesId: 710, episodeId: 71001, seasonNumber: 1, downloadId: 'x', title: 'Twice.Told.S01E02', status: 'downloading', trackedDownloadState: 'downloading', trackedDownloadStatus: 'ok' };
      expect(await plan(71001, old, [coming])).toMatchObject({ diagnosis: { cause: 'on_its_way', remedy: 'wait' }, lists: 1 });
      // One that only holds an earlier try back does not decide.
      expect(await plan(71001, old, [{ ...coming, status: 'completed', trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning' }])).toMatchObject({ diagnosis: { cause: 'another_show_of_the_same_name' }, lists: 2 });
      await save(0);
      expect(await plan(71001)).toMatchObject({ diagnosis: { cause: 'nothing_found' }, lists: 1 });
    } finally {
      await t.db.delete(mediaItems).where(inArray(mediaItems.arrItemId, [710, 711]));
    }
  });

  it('leaves a whole season alone when a queued download names only the season', async () => {
    const record = { id: 1, seriesId: 700, seasonNumber: 6, title: 'Ghosts.S06', status: 'downloading', trackedDownloadState: 'downloading', trackedDownloadStatus: 'ok' };
    const input = { db: t.db, mediaItemId: itemIds.get(700)!, episodeId: 603, now: NOW, clientAddresses: [SAB] };
    const coming = await planEpisodeFix({ ...input, arr: stubSonarr([GHOSTS_SHOW], [], [record]).arr });
    expect(coming).toMatchObject({ diagnosis: { cause: 'on_its_way', remedy: 'wait' }, place: { kind: 'not_needed' } });
    // A release Sonarr holds because the downloader is unreachable has no tracked download; its search said 0 downloaded.
    const pending = { id: 2, seriesId: 700, episodeId: 603, seasonNumber: 6, title: 'Ghosts.S06E03', status: 'downloadClientUnavailable' };
    const held = await planEpisodeFix({ ...input, search: true, arr: stubSonarr([GHOSTS_SHOW], [], [pending]).arr });
    expect(held).toMatchObject({ diagnosis: { cause: 'on_its_way', remedy: 'wait' }, releases: null });
    expect(held.diagnosis.evidence[0]!.finding).toBe('waiting in Sonarr until the downloader answers: Ghosts.S06E03');
    const stuck = { ...record, status: 'completed', trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning' };
    const plan = await planEpisodeFix({ ...input, arr: stubSonarr([GHOSTS_SHOW], [], [stuck]).arr });
    // Sonarr matched it to no episode: nobody can say whose it is, so it is not offered for removal.
    expect(plan).toMatchObject({ diagnosis: { cause: 'download_not_only_ours', remedy: 'staff', before: [] }, place: { kind: 'not_needed' } });
    // The same download beside this episode's own stuck one: the season's other episodes are no place for a copy.
    const own = { ...stuck, id: 5, episodeId: 603, downloadId: 'own', title: 'Ghosts.S06E03' };
    const beside = await planEpisodeFix({ ...input, arr: stubSonarr([GHOSTS_SHOW], [], [own, { ...record, id: 6, episodeId: 620, downloadId: 'other' }]).arr });
    expect(beside.diagnosis.before).toHaveLength(1);
    expect(beside).toMatchObject({ sparesLeftOut: { in_queue: 1 }, place: { kind: 'spare', episodes: [{ episodeId: 621 }] } });
  });

  it('plans nothing for a show whose tag sends its downloads to a client this app cannot read, and searches for nothing', async () => {
    const s = stubSonarr([{ ...GHOSTS_SHOW, tags: [5] }], [rawRelease('Ghosts.S06E03.1080p.WEB-DL-NEW')]);
    const input = { db: t.db, mediaItemId: itemIds.get(700)!, episodeId: 603, now: NOW, clientAddresses: [SAB], search: true };
    const plan = await planEpisodeFix({ ...input, arr: s.arr });
    expect(plan).toMatchObject({ downloadClient: { why: expect.stringContaining('"SABnzbd-Fast"') as string }, releases: null });
    expect(s.calls).not.toContain('GET /release');
    expect((await planEpisodeFix({ ...input, arr: stubSonarr([GHOSTS_SHOW]).arr })).downloadClient).toEqual({ id: 1, name: 'SABnzbd', at: 'sab.downloads:8080' });
    const census = await runFixCensus({ arr: stubSonarr([{ ...GHOSTS_SHOW, tags: [5] }, FULL_SHOW, LENDER]).arr, now: NOW, clientAddresses: [SAB] });
    expect(census.clients).toEqual([
      { client: 'SABnzbd', why: null, shows: 2, files: [...FULL_SHOW.episodes, ...LENDER.episodes].filter((e) => e.file).length },
      { client: null, why: expect.stringContaining('"SABnzbd-Fast"') as string, shows: 1, files: GHOSTS_SHOW.episodes.filter((e) => e.file).length },
    ]);
    expect(JSON.stringify([plan, census])).not.toContain('secret');
    // With the second client's key it plans as for any other show (OpenProject #1623).
    const both = { clientAddresses: [SAB, { host: 'sab-fast.downloads.svc.cluster.local', port: 8080 }] };
    const tagged = await planEpisodeFix({ ...input, ...both, arr: s.arr });
    expect(tagged.downloadClient).toEqual({ id: 2, name: 'SABnzbd-Fast', at: 'sab-fast.downloads:8080' });
    expect(tagged.releases).not.toBeNull();
    expect(s.calls).toContain('GET /release');
    const counted = await runFixCensus({ arr: stubSonarr([{ ...GHOSTS_SHOW, tags: [5] }, FULL_SHOW, LENDER]).arr, now: NOW, ...both });
    expect(counted.clients.map((c) => [c.client, c.shows])).toEqual([['SABnzbd', 2], ['SABnzbd-Fast', 1]]);
  });

  it('sends a show with no spare episode to staff, and never looks at another show', async () => {
    const s = stubSonarr([FULL_SHOW, LENDER]);
    const plan = await planEpisodeFix({ db: t.db, arr: s.arr, mediaItemId: itemIds.get(701)!, episodeId: 801, now: NOW, clientAddresses: [SAB] });
    expect(plan.place).toEqual({ kind: 'none', why: 'this show has no spare episode a run may use', because: 'show' });
    expect(s.calls).not.toContain('GET /series');
    expect(s.calls.filter((c) => c === 'GET /episode')).toHaveLength(1);
    expect(s.onlyReads()).toBe(true);
  });

  it('asks Seerr which seasons someone waits for: unfinished requests only, every page, and says when it could not', async () => {
    const input = { db: t.db, arr: stubSonarr([GHOSTS_SHOW]).arr, mediaItemId: itemIds.get(700)!, episodeId: 603, now: NOW, clientAddresses: [SAB] };
    const request = (status: number, seasons: number[], over: Partial<SeerrRequest> = {}): SeerrRequest => ({
      id: 1, type: 'tv', status, createdAt: AIRED, media: { tvdbId: 7000, mediaType: 'tv', status: 4 }, requestedBy: { id: 1 }, seasons: seasons.map((seasonNumber) => ({ seasonNumber })), ...over,
    });
    const seerr = (requests: SeerrRequest[], pageSize = 100): SeerrRequestReader => ({
      getRequests: async ({ skip = 0 } = {}) => ({
        pageInfo: { pages: 1, pageSize, page: 1, results: requests.length },
        results: requests.slice(skip, skip + pageSize),
      }),
    });
    // Completed, declined, another show and a movie do not count.
    const finished = [request(5, [6]), request(3, [6]), request(2, [6], { media: { tvdbId: 1, mediaType: 'tv', status: 4 } }), request(2, [], { type: 'movie' })];
    expect((await planEpisodeFix({ ...input, seerr: seerr(finished) })).place).toMatchObject({ kind: 'spare', episodes: [{ episodeId: 620 }] });
    const waiting = await planEpisodeFix({ ...input, seerr: seerr([...finished, request(2, [6])], 2) });
    expect(waiting).toMatchObject({ place: { kind: 'none' }, sparesLeftOut: { season_awaited_in_seerr: 2 } });
    const down = await planEpisodeFix({ ...input, seerr: { getRequests: async () => Promise.reject(new Error('down')) } });
    expect(down.place.kind).toBe('spare');
    expect(down.couldNotTell.join(' ')).toMatch(/waiting for in Seerr: it was not read/);
    // Staff can find the requests: each kind of doubt names its own, and not those of other shows.
    const says = async (...requests: SeerrRequest[]) => (await planEpisodeFix({ ...input, seerr: seerr([...finished, ...requests]) })).seerrRequests;
    expect(await says()).toBeNull();
    expect(down.seerrRequests).toBe('it was not read');
    expect(await says(request(2, [6], { id: 31 }), request(2, [6], { id: 30 }))).toBe('someone still waits for season 6 (Seerr request 30, 31)');
    expect(await says(request(2, [], { id: 32 }))).toBe('a request for this show does not say which seasons (Seerr request 32)');
    expect(await says(request(2, [6], { id: 33, media: { tvdbId: null, tmdbId: null, mediaType: 'tv', status: 4 } }))).toBe('a request there may be for this show and has no TVDB number to tell (Seerr request 33)');
    expect(await says(request(2, [99], { id: 34 }))).toMatch(/season 99, which Sonarr does not have, .* \(Seerr request 34\)$/);
  });

  it('leaves out every episode an open Fix or repair of the season or the show covers', async () => {
    const show: StubShow = { ...GHOSTS_SHOW, episodes: [...GHOSTS_SHOW.episodes, { id: 630, s: 0, e: 1, monitored: true }, { id: 631, s: 0, e: 2 }] };
    const mediaItemId = itemIds.get(700)!;
    const plan = async () => {
      const p = await planEpisodeFix({ db: t.db, arr: stubSonarr([show]).arr, mediaItemId, episodeId: 603, now: NOW, clientAddresses: [SAB] });
      return { on: p.place.kind === 'spare' ? p.place.episodes.map((e) => e.episodeId) : null, out: p.sparesLeftOut, last: p.diagnosis.evidence.find((e) => e.source === 'earlier_fixes')?.finding };
    };
    expect(await plan()).toEqual({ on: [620], out: {}, last: undefined });
    const [season] = await t.db.insert(fixRequests).values({ mediaItemId, reason: 'wont_play_corrupt', targetScope: 'season', targetSeason: 6, status: 'actioned', createdAt: NOW }).returning();
    expect(await plan()).toEqual({ on: [630], out: { open_request: 2 }, last: "2026-12-29, won't play, the whole season: still open" });
    await t.db.update(fixRequests).set({ targetScope: 'item', targetSeason: null });
    expect(await plan()).toMatchObject({ on: null, out: { open_request: 4 } });
    await t.db.delete(fixRequests).where(eq(fixRequests.id, season!.id));
    await t.db.insert(repairRequests).values({ mediaItemId, kind: 'release_pick', scope: 'season', seasonNumber: 6, targetChildIds: [], preview: {}, status: 'pending' });
    expect(await plan()).toMatchObject({ on: [630], out: { open_request: 2 } });
    await t.db.delete(repairRequests);
  });

  it('needs one spare for each episode of a two-episode file, in the plan and in the census', async () => {
    const f = { id: 9001, size: 1_000_000, runTime: '44:00' };
    const show = (spares: StubShow['episodes']): StubShow => ({ ...GHOSTS_SHOW, episodes: [{ id: 601, s: 6, e: 1, file: f }, { id: 602, s: 6, e: 2, file: f }, ...spares] });
    const place = async (spares: StubShow['episodes']) => {
      const arr = stubSonarr([show(spares)]).arr;
      const p = await planEpisodeFix({ db: t.db, arr, mediaItemId: itemIds.get(700)!, episodeId: 602, now: NOW, clientAddresses: [SAB], seerr: NOBODY });
      const { filesWithNoPlace, multiEpisodeFilesWithNoPlace } = (await runFixCensus({ arr, now: NOW, clientAddresses: [SAB], seerr: NOBODY })).spares;
      return [p.place.kind === 'spare' ? p.place.episodes.map((e) => e.episodeId) : p.place.kind === 'none' ? p.place.why : null, filesWithNoPlace, multiEpisodeFilesWithNoPlace];
    };
    expect(await place([{ id: 620, s: 6, e: 20 }, { id: 630, s: 0, e: 1 }])).toEqual(['this file holds 2 episodes, and no season of the show has 2 spare episodes with numbers that follow each other', 1, 1]);
    expect(await place([{ id: 620, s: 6, e: 20 }, { id: 630, s: 0, e: 1 }, { id: 631, s: 0, e: 2 }])).toEqual([[630, 631], 0, 0]);
  });

  it('counts Seerr as not read for a show when a request does not say enough, and says why', async () => {
    // Season 0 misses one episode, so a file there would complete it.
    const show: StubShow = { ...GHOSTS_SHOW, episodes: [...GHOSTS_SHOW.episodes.filter((e) => e.file), { id: 630, s: 0, e: 1 }] };
    const ask = async (over: Partial<SeerrRequest>, seriesType = 'standard') => {
      const request: SeerrRequest = { id: 1, type: 'tv', status: 2, createdAt: AIRED, media: { tvdbId: 7000, mediaType: 'tv', status: 4 }, requestedBy: { id: 1 }, seasons: [{ seasonNumber: 6 }], ...over };
      const seerr: SeerrRequestReader = { getRequests: async () => ({ pageInfo: { pages: 1, pageSize: 100, page: 1, results: 1 }, results: [request] }) };
      const p = await planEpisodeFix({ db: t.db, arr: stubSonarr([{ ...show, seriesType }]).arr, mediaItemId: itemIds.get(700)!, episodeId: 603, now: NOW, clientAddresses: [SAB], seerr });
      return [p.place.kind, p.couldNotTell.find((c) => c.includes('Seerr'))?.replace(/^.*in Seerr: (.*)\. So an.*$/, '$1')];
    };
    const media = (o: Partial<SeerrRequest['media']>) => ({ media: { mediaType: 'tv', status: 4, ...o } });
    expect(await ask({})).toEqual(['spare', undefined]);
    expect(await ask({ seasons: undefined })).toEqual(['none', 'a request for this show does not say which seasons (Seerr request 1)']);
    expect(await ask({ seasons: [] })).toEqual(['none', 'a request for this show does not say which seasons (Seerr request 1)']);
    expect(await ask(media({ tmdbId: 700 }))).toEqual(['none', 'a request there may be for this show and has no TVDB number to tell (Seerr request 1)']);
    expect(await ask(media({ tmdbId: 701 }))).toEqual(['spare', undefined]);
    expect(await ask(media({}))).toEqual(['none', 'a request there may be for this show and has no TVDB number to tell (Seerr request 1)']);
    expect(await ask({ seasons: [{ seasonNumber: 9 }] })).toEqual(['none', 'someone asked for season 9, which Sonarr does not have, so the two count seasons differently (Seerr request 1)']);
    expect(await ask({}, 'anime')).toEqual(['none', 'this is an anime show with an open request, and Seerr and Sonarr often number those seasons differently (Seerr request 1)']);
    // Finished requests, and other shows, change nothing.
    expect(await ask({ status: 5, seasons: undefined })).toEqual(['spare', undefined]);
  });

  it('ignores a file record that no episode has', async () => {
    const arr = stubSonarr([GHOSTS_SHOW], [], [], [{ id: 9900, size: GHOSTS[2]!.size + 10, runTime: '21:12' }]).arr;
    const plan = await planEpisodeFix({ db: t.db, arr, mediaItemId: itemIds.get(700)!, episodeId: 603, now: NOW, clientAddresses: [SAB] });
    // With the leftover counted, S06E03 would have two look-alikes and so none that is believed.
    expect(plan.diagnosis.twins.map((x) => x.episodes)).toEqual(['S06E01']);
  });

  it('counts the library: spares, equal lengths, twins, settings, and connections without their settings', async () => {
    // A show of nearly one size whose one spare would complete its season.
    const cops: StubShow = {
      id: 704,
      title: 'Cops',
      episodes: [...[1, 2, 3, 4].map((n) => ({ id: 950 + n, s: 1, e: n, file: { id: 9950 + n, size: 260_000_000 + n, runTime: '31:00' } })), { id: 959, s: 1, e: 9 }],
    };
    const s = stubSonarr([GHOSTS_SHOW, FULL_SHOW, LENDER, cops]);
    const census = await runFixCensus({ arr: s.arr, now: NOW, clientAddresses: [SAB], concurrency: 2, seerr: { getRequests: async () => ({ pageInfo: { pages: 0, pageSize: 100, page: 1, results: 0 }, results: [] }) } });
    expect(census).toMatchObject({
      seriesRead: 4,
      seriesFailed: [],
      files: 11,
      spares: { seriesWithPlain: 3, seriesWithPlainUnmonitored: 1, seriesWithUsable: 3, usableOnlyByCompletingASeason: 1, seerrRead: true, seriesWithNone: 1, continuingWithNone: 1, filesInSeriesWithNone: 2, filesWithNoPlace: 2, multiEpisodeFilesWithNoPlace: 0 },
      runtimes: { unknown: 0, sameSecond: 8, lengthSaysNothing: 8 },
      twins: { ignored: 6, manyInShow: ['Cops'], closeSizeOtherLength: 0 },
      settings: { recycleBinSet: false, mediaInfoOn: true, searchesAfterFailure: false },
    });
    expect(census.twins.pairs).toEqual([{ show: 'Ghosts (US)', seriesId: 700, a: 'S06E03', b: 'S06E01', sizeDifference: 2_408, runtimeSeconds: 1272 }]);
    // E02 and E04 have the same length and sit 5.8 MB apart: outside every bucket.
    expect(census.twins.sameLengthPairsWithin.map((b) => b.pairs)).toEqual([0, 7, 7, 7]);
    expect((await runFixCensus({ arr: s.arr, now: NOW, clientAddresses: [SAB] })).spares).toMatchObject({ seriesWithUsable: 2, seerrRead: false, usableOnlyByCompletingASeason: 0 });
    expect(census.connections).toEqual([{ name: 'Chat', implementation: 'Discord', tagged: false, events: ['onGrab'] }]);
    expect(JSON.stringify(census)).not.toContain('secret');
    expect(s.onlyReads()).toBe(true);
  });
});
