// DESIGN-055 D-16 (OP1625) — three reports the plan could not name on 2026-12-30, with the names, sizes, lengths and Sonarr's own words
// as they were read that day: Harry Potter S01E01 (Dolby Vision only), Franklin S01 (Apple's drama of 2024 in the cartoon of 1997) and
// Daniel Tiger's Neighborhood S01E01-02 (another show under the right name).
import { describe, expect, it } from 'vitest';
import { arrReleaseSchema } from '@hnet/arr';
import {
  checkCopy,
  chooseReplacement,
  diagnoseEpisode,
  lengthOfShow,
  GROUP_SAYS_NOTHING,
  mayBeDolbyVisionOnly,
  minutesForSize,
  parseRuntimeSeconds,
  saysDolbyVisionOnly,
  timesTooLong,
  type FixPlanEpisode,
  type FixPlanFile,
} from '../src/index';

const NO_IDENTITY: FixPlanFile['identity'] = { fileName: null, sceneName: null, releaseName: null, releaseGroup: null, qualityName: null, resolution: null, revision: null, edition: null, size: null, customFormatScore: null };
const episode = (seasonNumber: number, episodeNumber: number, title: string, runtimeMinutes: number | null, episodeFileId: number | null, finale = false): FixPlanEpisode => ({
  id: seasonNumber * 100 + episodeNumber, seasonNumber, episodeNumber, title, monitored: true, airDateUtc: '2020-01-01T00:00:00Z', episodeFileId, runtimeMinutes, finale,
});
const file = (id: number, size: number, runTime: string, o: Partial<FixPlanFile> = {}): FixPlanFile => ({
  id, size, runtimeSeconds: parseRuntimeSeconds(runTime), audioStreamCount: 1, resolution: '1920x1080', dynamicRange: '', audioLanguages: 'eng', subtitles: 'eng', names: [], identity: NO_IDENTITY, ...o,
});
const QUALITY: Record<string, object> = {
  'WEBDL-2160p': { id: 18, name: 'WEBDL-2160p', source: 'web', resolution: 2160 },
  'WEBDL-1080p': { id: 3, name: 'WEBDL-1080p', source: 'web', resolution: 1080 },
  'WEBRip-1080p': { id: 15, name: 'WEBRip-1080p', source: 'webRip', resolution: 1080 },
  'WEBDL-480p': { id: 8, name: 'WEBDL-480p', source: 'web', resolution: 480 },
  'Bluray-2160p': { id: 19, name: 'Bluray-2160p', source: 'bluray', resolution: 2160 },
};
const release = (title: string, size: number, quality: string, numbers: number[], rejections: string[] = [], seasonNumber = 1) =>
  arrReleaseSchema.parse({
    guid: title, indexerId: 1, indexer: 'I', title, size, quality: { quality: QUALITY[quality], revision: { version: 1 } }, releaseGroup: title.split('-').at(-1), approved: rejections.length === 0,
    downloadAllowed: true, rejections, languages: [{ id: 1, name: 'English' }], protocol: 'usenet', seasonNumber, episodeNumbers: numbers,
  });
interface Show { year: number; episodes: FixPlanEpisode[]; files: FixPlanFile[] }
const diagnose = (show: Show, episodeId: number, queue: Parameters<typeof diagnoseEpisode>[0]['queue'] = []) =>
  diagnoseEpisode({ episodes: show.episodes, files: show.files, episodeId, queue, runningSearches: [], recentFixes: [], originalLanguage: 'eng', playbackErrors: 0 });
function choose(show: Show, ids: number[], releases: ReturnType<typeof release>[], o: Partial<Parameters<typeof chooseReplacement>[0]> = {}) {
  const slot = show.episodes.filter((e) => ids.includes(e.id));
  return chooseReplacement({
    releases, slot, tried: [], wrongContent: false, needsLanguages: [], originalLanguage: 'eng',
    current: show.files.find((f) => f.id === slot[0]!.episodeFileId)?.identity ?? null,
    target: {
      kind: 'sonarr', seriesId: 1, seriesYear: show.year, episodeId: slot[0]!.id, seasonNumber: 1, episodeNumber: slot[0]!.episodeNumber, label: 'S01',
      seasonEpisodes: show.episodes.filter((e) => e.seasonNumber === 1).map((e) => ({ id: e.id, seasonNumber: 1, episodeNumber: e.episodeNumber, title: e.title, hasFile: e.episodeFileId !== null })),
    },
    ...o,
  });
}
const titles = (c: ReturnType<typeof choose>) => c.ranked.map((r) => r.title);
const why = (c: ReturnType<typeof choose>) => Object.fromEntries(c.dropped.map((d) => [d.title, d.why]));
const check = (show: Show, ids: number[], copy: FixPlanFile, o: Partial<Parameters<typeof checkCopy>[0]> = {}) =>
  checkCopy({
    copy, downloadSize: copy.size!, current: show.files.find((f) => f.id === show.episodes.find((e) => e.id === ids[0])!.episodeFileId)!, files: show.files, episodes: show.episodes, episodeIds: ids,
    releaseTitle: 'Some.Show.S01E01-NEW', innerName: null, nameDisagrees: false, repeat: false, needsLanguages: [], twinFileIds: [], ...o,
  });
const failed = (r: ReturnType<typeof check>) => r.failed.map((f) => f.check);

const KITSUNE = 'Harry.Potter.S01E01.The.Boy.Who.Lived.2160p.AMZN.WEB-DL.DDP5.1.Atmos.DV.H.265-Kitsune';
const FAILED = 'Harry.Potter.S01E01.2160p.HMAX.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX';
const HARRY_POTTER: Show = {
  year: 2026,
  episodes: [episode(1, 1, 'The Boy Who Lived', 61, 85706), episode(1, 2, 'The Sorting Hat', 63, 85704), episode(1, 3, 'Diagon Alley', 60, null)],
  files: [
    file(85706, 9_624_960_573, '1:01:29', { dynamicRange: 'DV', names: [KITSUNE], identity: { ...NO_IDENTITY, sceneName: KITSUNE, releaseGroup: 'Kitsune', qualityName: 'WEBDL-2160p', resolution: 2160, size: 9_624_960_573 } }),
    file(85704, 7_354_134_482, '1:02:45', { names: ['Harry.Potter.S01E02.2160p.AMZN.WEB-DL.DDP5.1.Atmos.H.265-FLUX'] }),
  ],
};

describe('Harry Potter S01E01: a picture with nothing but Dolby Vision', () => {
  it("is named from Sonarr's own word, and only when nothing else is in the picture", () => {
    const d = diagnose(HARRY_POTTER, 101);
    expect(d).toMatchObject({ cause: 'dolby_vision_only', remedy: 'replace', wrongContent: false });
    expect(d.evidence.find((e) => e.source === 'picture')!.proves).toContain('green and purple');
    for (const dynamicRange of ['DV HDR10', 'DV HDR10Plus', 'DV HLG', 'HDR10', 'HDR10Plus', 'HLG', 'PQ', '', null]) {
      const [first, ...rest] = HARRY_POTTER.files;
      expect(diagnose({ ...HARRY_POTTER, files: [{ ...first!, dynamicRange }, ...rest] }, 101).cause).toBe('nothing_found');
    }
  });

  it('comes before a guess about the sound, and after missing sound, which the new copy needs too', () => {
    const [first, ...rest] = HARRY_POTTER.files;
    const audio = (audioLanguages: string) => diagnose({ ...HARRY_POTTER, files: [{ ...first!, audioLanguages }, ...rest] }, 101);
    expect(audio('ger/eng').cause).toBe('dolby_vision_only');
    expect(audio('ger')).toMatchObject({ cause: 'audio_missing', needsLanguages: ['eng'] });
  });

  it.each([
    [KITSUNE, true],
    ['Harry.Potter.and.the.Philosophers.Stone.S01E01.The.Boy.Who.Lived.2160p.HMAX.WEB-DL.DDP5.1.DV.H.265-NTb', true],
    ['Some.Show.S01E01.2160p.WEB.DoVi.H265-GRP', true],
    ['Harry.Potter.and.the.Philosophers.Stone.S01E01.The.Boy.Who.Lived.2160p.HMAX.WEB-DL.DDP5.1.DV.HDR.H.265-NTb', false],
    ['Harry.Potter.S01E01.2160p.HDR10Plus.DV.WEBRip.DDP5.1.Atmos.x265.HEVC-PSA', false],
    ['Franklin.2024.S01E01.2160p.ATVP.WEB-DL.Hybrid.H265.DV.HDR10+.DDP.Atmos.5.1.English-HONE', false],
    // Hulu's always have HDR10+ (90 of 90 in the library), and so does a disc have HDR10.
    ['Some.Show.S01E01.2160p.HULU.WEB-DL.DDP5.1.DV.H.265-NTb', false],
    ['Some.Show.S01E01.2160p.UHD.BluRay.DV.x265-GRP', false],
    ['Harry.Potter.S01E01.The.Boy.Who.Lived.2160p.REPACK.AMZN.WEB-DL.DDP5.1.H.265-NTb', false],
    // The show's own name is not a tag.
    ['DV.Diaries.S01E01.1080p.WEB-DL-GRP', false],
  ])('reads the name %s', (name, says) => expect(saysDolbyVisionOnly(name)).toBe(says));

  const NTB = 'Harry.Potter.and.the.Philosophers.Stone.S01E01.The.Boy.Who.Lived.2160p.HMAX.WEB-DL.DDP5.1.DV.HDR.H.265-NTb';
  const NTB_DV = 'Harry.Potter.and.the.Philosophers.Stone.S01E01.The.Boy.Who.Lived.2160p.HMAX.WEB-DL.DDP5.1.DV.H.265-NTb';
  const IN_QUEUE = 'Release in queue has an equal or higher Custom Format score: 2350';
  const list = (rejections: string[]) => [
    release(NTB_DV, 4_500_000_000, 'WEBDL-2160p', [1], rejections),
    release(FAILED, 9_000_000_000, 'WEBDL-2160p', [1], ['Release in queue is of equal or higher preference']),
    release(NTB, 4_571_855_753, 'WEBDL-2160p', [1], rejections),
  ];

  it('takes a copy with HDR beside it, also while the failed download that it removes first is in the queue', () => {
    const queue = [{ episodeId: 101, downloadId: 'x', title: FAILED, state: 'failed' as const }];
    const d = diagnose(HARRY_POTTER, 101, queue);
    expect(d).toMatchObject({ cause: 'dolby_vision_only', before: [expect.stringContaining(FAILED)] });
    const c = choose(HARRY_POTTER, [101], list([IN_QUEUE]), { tried: [FAILED], clearsQueue: true });
    expect(titles(c)).toEqual([NTB]);
    expect(why(c)).toEqual({ [NTB_DV]: 'dolby_vision_only', [FAILED]: 'tried_before' });
    // Without that, Sonarr's word about its queue stands against every release.
    expect(titles(choose(HARRY_POTTER, [101], list([IN_QUEUE])))).toEqual([]);
  });

  it('takes one that says Dolby Vision only last, and only for a file that is worse', () => {
    expect(titles(choose(HARRY_POTTER, [101], list([]), { tried: [FAILED], dolbyVisionLast: true }))).toEqual([NTB, NTB_DV]);
    const [bad, good] = HARRY_POTTER.files;
    const may = (cause: string, current: FixPlanFile, nameDisagrees = false) => mayBeDolbyVisionOnly({ cause, nameDisagrees }, current);
    expect(may('broken_file', good!)).toBe(true);
    expect(may('nothing_found', good!)).toBe(false);
    expect(may('broken_file', bad!)).toBe(false);
    // Looking like the file of another episode is a hint. With the file's own name against it, it is more.
    expect(may('same_as_another_episode', good!)).toBe(false);
    expect(may('same_as_another_episode', good!, true)).toBe(true);
  });

  it('gives its group no say in the choice: a copy of the same group with HDR is as good', () => {
    expect(GROUP_SAYS_NOTHING.has(diagnose(HARRY_POTTER, 101).cause)).toBe(true);
    const own = KITSUNE.replace('2160p.AMZN', '1080p.AMZN').replace('.DV', '.DV.HDR');
    const other = 'Harry.Potter.S01E01.1080p.AMZN.WEB-DL.H.264-FLUX';
    const listed = [release(other, 4_000_000_000, 'WEBDL-1080p', [1]), release(own, 4_000_000_000, 'WEBDL-1080p', [1])];
    expect(titles(choose(HARRY_POTTER, [101], listed, { anyGroup: true }))).toEqual([own, other]);
  });

  it('does not take a copy whose picture Sonarr could not read for this cause, and says so for any other', () => {
    const copy = file(9, 9_000_000_000, '1:01:29', { dynamicRange: null });
    expect(check(HARRY_POTTER, [101], copy, { cause: 'dolby_vision_only', releaseTitle: NTB })).toMatchObject({ failed: [{ check: 'picture', text: expect.stringContaining('could not read what kind of picture') as string }] });
    expect(check(HARRY_POTTER, [102], copy, { cause: 'broken_file' })).toMatchObject({ failed: [], notes: [expect.stringContaining('could not be told') as string] });
    expect(check(HARRY_POTTER, [102], { ...copy, dynamicRange: '' }, { cause: 'broken_file' }).notes).toEqual([]);
  });

  it('turns a copy away that is Dolby Vision only, unless it was asked for as such for a worse file', () => {
    const copy = file(9, 9_000_000_000, '1:01:29', { dynamicRange: 'DV' });
    expect(check(HARRY_POTTER, [101], copy, { cause: 'dolby_vision_only', releaseTitle: NTB })).toMatchObject({ failed: [{ check: 'picture', text: expect.stringContaining('the same as the current file') as string }] });
    expect(failed(check(HARRY_POTTER, [101], copy, { cause: 'dolby_vision_only', releaseTitle: NTB_DV }))).toEqual(['picture']);
    expect(failed(check(HARRY_POTTER, [101], { ...copy, dynamicRange: 'DV HDR10' }, { cause: 'dolby_vision_only', releaseTitle: NTB }))).toEqual([]);
    const other = 'Harry.Potter.S01E02.The.Sorting.Hat.2160p.AMZN.WEB-DL.DV.H.265-NTb';
    expect(failed(check(HARRY_POTTER, [102], copy, { cause: 'nothing_found', releaseTitle: other }))).toEqual(['picture']);
    expect(failed(check(HARRY_POTTER, [102], copy, { cause: 'broken_file', releaseTitle: 'Harry.Potter.S01E02.2160p.WEB-DL.DV.HDR.H.265-NTb' }))).toEqual(['picture']);
    expect(check(HARRY_POTTER, [102], copy, { cause: 'broken_file', releaseTitle: other })).toMatchObject({ failed: [], notes: [expect.stringContaining('Nothing else was left') as string] });
  });
});

const FRANKLIN_1: Array<[number, string, string | null, number]> = [
  [1, 'Franklin Plays the Game / Franklin Wants a Pet', '59:26', 11_172_983_790], [2, "Hurry Up, Franklin / Franklin's Bad Day", '48:31', 9_111_804_779],
  [3, 'Franklin Goes to School / Franklin Is Lost', '59:45', 11_328_007_155], [4, 'Franklin 4', null, 0], [5, 'Franklin 5', null, 0],
  [6, "Franklin Fibs / Franklin's Blanket", '12:13', 103_094_684], [7, "Franklin Is Bossy / Franklin's Fort", '55:29', 885_400_551],
  [8, "Finders Keepers for Franklin / Franklin's New Friend", '12:13', 103_199_948], [9, "Franklin's School Play / Franklin and the Secret Club", '12:15', 102_868_422],
  [10, 'Franklin and the Red Scooter / Franklin in the Dark', '12:14', 102_649_944], [11, 'Franklin and the Tooth Fairy / Franklin Takes the Blame', '12:12', 102_697_932],
  [12, "Franklin's Christmas Gift / Franklin's Granny", '12:13', 103_150_782], [13, 'Franklin and the Baby / Franklin Goes to Day Camp', '11:12', 95_662_324],
];
const LATER = ['22:53', '22:53', '22:53', '22:52', '22:45', '22:53', '22:53', '22:53', '22:53', '22:53', '22:53', '22:52', '24:06'];
const THIRD = ['21:58', '21:45', '21:57', '20:58', '21:58', '21:58', '21:58', '21:58', '21:57', '21:57', '21:57', '21:57', '22:53'];
const FRANKLIN: Show = {
  year: 1997,
  episodes: [
    ...FRANKLIN_1.map(([n, title, runTime]) => episode(1, n, title, 23, runTime ? 100 + n : null, n === 13)),
    ...[LATER, THIRD].flatMap((season, i) => season.map((_, n) => episode(i + 2, n + 1, `Later ${i}.${n}`, 23, (i + 2) * 100 + n + 1, n === 12))),
  ],
  files: [
    ...FRANKLIN_1.flatMap(([n, , runTime, size]) => (runTime ? [file(100 + n, size, runTime, n === 7 ? { identity: { ...NO_IDENTITY, releaseGroup: 'iVy', qualityName: 'WEBRip-1080p' } } : n < 4 ? { dynamicRange: 'DV HDR10Plus', identity: { ...NO_IDENTITY, releaseGroup: 'BYNDR', qualityName: 'WEBDL-2160p' } } : {})] : [])),
    ...[LATER, THIRD].flatMap((season, i) => season.map((runTime, n) => file((i + 2) * 100 + n + 1, 180_000_000 + i * 80_000_000 + n * 1_000_000, runTime))),
  ],
};

describe('Franklin S01: another show of the same name', () => {
  it('names exactly the four files that are the drama, and asks for a name that confirms the episode', () => {
    const named = FRANKLIN.episodes.filter((e) => e.episodeFileId !== null && diagnose(FRANKLIN, e.id).cause === 'much_longer_than_the_others').map((e) => e.id);
    expect(named).toEqual([101, 102, 103, 107]);
    expect(diagnose(FRANKLIN, 101)).toMatchObject({ remedy: 'replace', wrongContent: true, nameDisagrees: false });
  });

  it('takes no release of the drama, and of the cartoon only what Sonarr takes by itself', () => {
    const drama = [
      release('Franklin.2024.S01E01.Sauce.for.Prayers.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX', 12_700_000_000, 'WEBDL-2160p', [1]),
      release('Franklin.S01E01.Sauce.for.Prayers.1080p.ATVP.WEB-DL.DDP5.1.Atmos.H.264-FLUX', 5_000_000_000, 'WEBDL-1080p', [1]),
      release('Franklin.S01E01.1080p.WEBRip.x265-iVy', 1_000_000_000, 'WEBRip-1080p', [1]),
      release('Frankly.S01E01.1080p.Webrip.x264-TheSpectre', 982_000_000, 'WEBRip-1080p', [1]),
    ];
    const CARTOON = 'Franklin.S01E01.Franklin.Plays.the.Game.Franklin.Wants.a.Pet.576p.AMZN.WEB-DL.DDP2.0.AVC-AndreMor';
    const refused = release(CARTOON, 475_000_000, 'WEBDL-480p', [1], ['WEBDL-480p is not wanted in profile', 'Existing file on disk is of equal or higher preference: WEBDL-2160p v1']);
    const c = choose(FRANKLIN, [101], [...drama, refused], { wrongContent: true, minutes: 23 });
    expect(titles(c)).toEqual([]);
    expect(c.dropped.find((d) => d.title === CARTOON)).toMatchObject({ why: 'needs_override', named: true });
    // With 480p in the show's profile it is the one that is taken.
    expect(titles(choose(FRANKLIN, [101], [...drama, release(CARTOON, 475_000_000, 'WEBDL-480p', [1])], { wrongContent: true, minutes: 23 }))).toEqual([CARTOON]);
  });

  it('takes no release that is too big for an episode of this length, also when nothing is known to be wrong', () => {
    const big = release('Franklin.S01E08.2160p.WEB-DL-A', 10_900_000_000, 'WEBDL-2160p', [8]);
    const disc = release('Franklin.S01E08.2160p.BluRay-B', 12_000_000_000, 'Bluray-2160p', [8]);
    const fits = release('Franklin.S01E08.2160p.WEB-DL-C', 8_000_000_000, 'WEBDL-2160p', [8]);
    const c = choose(FRANKLIN, [108], [big, disc, fits], { minutes: 23 });
    expect(titles(c)).toEqual([disc.title, fits.title]);
    expect(why(c)).toEqual({ [big.title]: 'too_big_for_its_length' });
    expect(titles(choose(FRANKLIN, [108], [big], { minutes: null }))).toEqual([big.title]);
  });

  it('judges a size only where a long episode would be odd, and where the show can be measured', () => {
    const minutes = (show: Show, ...ids: number[]) => {
      const on = show.episodes.filter((e) => ids.includes(e.id));
      return minutesForSize(on, show.episodes, lengthOfShow(on, show.episodes, show.files.filter((f) => f.id !== on[0]!.episodeFileId)));
    };
    expect(minutes(FRANKLIN, 108)).toBe(23);
    // First, last but one, last and finale; then a finale in the middle, and a special.
    for (const id of [101, 112, 113, 201, 212]) expect(minutes(FRANKLIN, id)).toBeNull();
    const as = (o: Partial<FixPlanEpisode>) => ({ ...FRANKLIN, episodes: FRANKLIN.episodes.map((e) => (e.id === 108 ? { ...e, ...o } : e)) });
    expect(minutes(as({ finale: true }), 108)).toBeNull();
    expect(minutes(as({ seasonNumber: 0 }), 108)).toBeNull();
    // Sonarr says 5 minutes, the other files have 22:45 in the middle: that counts. With two files nobody can tell.
    expect(minutes(as({ runtimeMinutes: 5 }), 108)).toBe(22.75);
    expect(minutes({ ...as({ runtimeMinutes: 5 }), files: FRANKLIN.files.slice(5, 8) }, 108)).toBeNull();
  });

  it('turns the drama away as a copy, and lets a whole episode of the cartoon through', () => {
    const drama = check(FRANKLIN, [101], file(9, 1_900_000_000, '59:27'));
    expect(drama.failed).toMatchObject([{ check: 'length', text: expect.stringMatching(/3567 seconds.*about 13\d\d and Sonarr says 1380/) as string }]);
    expect(failed(check(FRANKLIN, [101], file(9, 475_000_000, '22:50')))).toEqual([]);
  });
});

describe('what "far too long" leaves alone', () => {
  const season = (minutes: number | null, runTimes: string[], finale = -1): Show => ({
    year: 2020,
    episodes: runTimes.map((_, i) => episode(1, i + 1, `Story ${i + 1}`, minutes, i + 1, i + 1 === finale)),
    files: runTimes.map((r, i) => file(i + 1, 1_000_000_000 + i * 50_000_000, r)),
  });
  const cause = (show: Show, n: number) => diagnose(show, 100 + n).cause;

  it('two episodes in one file, long first and last episodes, and a finale', () => {
    const usual = Array<string>(9).fill('22:00');
    const at = (n: number, runTime: string, finale?: number) => cause(season(22, usual.map((r, i) => (i + 1 === n ? runTime : r)), finale), n);
    expect(at(5, '45:00')).toBe('nothing_found');
    expect(at(5, '46:00')).toBe('much_longer_than_the_others');
    for (const n of [1, 8, 9]) expect(at(n, '54:00')).toBe('nothing_found');
    expect(at(5, '54:00', 5)).toBe('nothing_found');
    expect(at(1, '56:00')).toBe('much_longer_than_the_others');
  });

  it('a special, a show with too few files, and one where Sonarr gives no minutes or as many', () => {
    expect(cause(season(22, ['22:00', '22:00', '60:00', '22:00']), 3)).toBe('much_longer_than_the_others');
    expect(cause(season(22, ['22:00', '60:00', '22:00']), 2)).toBe('nothing_found');
    expect(cause(season(null, ['22:00', '22:00', '60:00', '22:00', '22:00']), 3)).toBe('nothing_found');
    expect(cause(season(60, ['22:00', '22:00', '60:00', '22:00', '22:00']), 3)).toBe('nothing_found');
    const specials = season(22, ['22:00', '22:00', '60:00', '22:00', '22:00']);
    expect(cause({ ...specials, episodes: specials.episodes.map((e) => ({ ...e, seasonNumber: 0 })) }, 3)).toBe('nothing_found');
  });

  it("a show whose files are nearly all that long: the plan says that it can't tell", () => {
    const show = season(11, Array<string>(8).fill('45:00'));
    expect(cause(show, 4)).toBe('nothing_found');
    expect(lengthOfShow([show.episodes[3]!], show.episodes, show.files.slice(4))).toMatchObject({ long: 4, of: 4 });
    // Exactly half: the longer half counts as the middle, so nothing is called too long.
    const half = season(12, ['50:00', '50:00', '50:00', '12:00', '12:00']);
    expect(lengthOfShow([half.episodes[2]!], half.episodes, half.files.filter((f) => f.id !== 3))).toMatchObject({ middle: 3000, long: 2, of: 4 });
    expect(cause(half, 3)).toBe('nothing_found');
  });

  it('counts the episodes in a file, on both sides', () => {
    const show = season(11, Array<string>(8).fill('22:00'));
    const pairs = { ...show, episodes: show.episodes.map((e) => ({ ...e, episodeFileId: Math.ceil(e.episodeNumber / 2) })), files: show.files.slice(0, 4) };
    const on = pairs.episodes.slice(2, 4);
    const others = pairs.files.filter((f) => f.id !== 2);
    expect(lengthOfShow(on, pairs.episodes, others)).toEqual({ expected: 1320, middle: 660, long: 0, of: 3 });
    expect(timesTooLong(1320, on, pairs.episodes, lengthOfShow(on, pairs.episodes, others))).toBeNull();
    expect(timesTooLong(3300, on, pairs.episodes, lengthOfShow(on, pairs.episodes, others))).toBe(2.5);
  });
});

describe("Daniel Tiger's Neighborhood S01E01-02: another show under the right name", () => {
  const ANDREMOR = 'Daniel.Tiger_s.Neighborhood.S01E01E02.Daniels.Birthday..Daniels.Picnic.1080p.AMZN.WEB-DL.DDP2.0.x264-AndreMor';
  const current = file(63267, 1_085_777_454, '26:30', { names: [ANDREMOR], identity: { ...NO_IDENTITY, sceneName: ANDREMOR, releaseGroup: 'AndreMor', qualityName: 'WEBDL-1080p', resolution: 1080, size: 1_085_777_454 } });
  const show: Show = {
    year: 2012,
    episodes: [episode(1, 1, "Daniel's Birthday", 13, 63267), episode(1, 2, "Daniel's Picnic", 13, 63267), ...[3, 4].map((n) => episode(1, n, `Daniel ${n}`, 13, 63268)), ...[5, 6].map((n) => episode(1, n, `Daniel ${n}`, 13, 63269)), ...[7, 8].map((n) => episode(1, n, `Daniel ${n}`, 13, 63270))],
    files: [current, file(63268, 1_927_460_907, '26:28'), file(63269, 1_902_432_163, '26:28'), file(63270, 1_920_100_504, '26:28')],
  };

  it('takes the confirmed name of another group first, then one of the same group, then a silent one, and never the same release', () => {
    const AJP = 'Daniel.Tigers.Neighborhood.S01E01E02.Daniels.Birthday.and.Daniels.Picnic.1080p.AMZN.WEB-DL.DD+2.0.x264-AJP69';
    const SILENT = 'Daniel.Tigers.Neighborhood.S01E01E02.1080p.AMZN.WEB-DL.DD2.0.x264-AJP69';
    const REPOST = 'Daniel.Tigers.Neighborhood.S01E01E02.Daniels.Birthday.Daniels.Picnic.1080p.AMZN.WEB-DL.DDP2.0.x264-AndreMor';
    const SMALLER = 'Daniel.Tigers.Neighborhood.S01E01E02.Daniels.Birthday.Daniels.Picnic.480p.AMZN.WEB-DL.DDP2.0.x264-AndreMor';
    expect(diagnose(show, 101)).toMatchObject({ cause: 'nothing_found', remedy: 'replace' });
    const c = choose(show, [101, 102], [
      release(ANDREMOR, 1_335_000_000, 'WEBDL-1080p', [1, 2]), release(REPOST, 1_335_000_000, 'WEBDL-1080p', [1, 2]), release(SMALLER, 400_000_000, 'WEBDL-480p', [1, 2]),
      release(SILENT, 2_068_000_000, 'WEBDL-1080p', [1, 2]), release(AJP, 2_146_000_000, 'WEBDL-1080p', [1, 2]),
    ], { minutes: 26 });
    expect(titles(c)).toEqual([AJP, SMALLER, SILENT]);
    expect(why(c)).toEqual({ [ANDREMOR]: 'same_release', [REPOST]: 'same_group_and_quality' });
  });
});
