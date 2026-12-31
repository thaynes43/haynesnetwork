// DESIGN-055 D-16 (OP1629) — a file of another show of the same name, and a show that is itself filed wrong. Lengths, minutes, numbers and names
// are the library's of 2026-12-30.
import { describe, expect, it } from 'vitest';
import { checkCopy, diagnoseEpisode, isNamesakeTitle, namesakeMatches, parseRuntimeSeconds, wholeShowIsAnother, type FixPlanEpisode, type FixPlanFile, type Namesake } from '../src/index';

const NO_IDENTITY: FixPlanFile['identity'] = { fileName: null, sceneName: null, releaseName: null, releaseGroup: null, qualityName: null, resolution: null, revision: null, edition: null, size: null, customFormatScore: null };
/** A file: the episodes it is on, its length, and Sonarr's minutes when not the show's. */
interface Row { s: number; e: number[]; runTime: string; minutes?: number; title?: string; name?: string; o?: Partial<FixPlanFile>; finale?: boolean }
interface Show { title: string; year: number; episodes: FixPlanEpisode[]; files: FixPlanFile[] }
function show(title: string, year: number, minutes: number, rows: Row[]): Show {
  return {
    title, year,
    episodes: rows.flatMap((r, i) => r.e.map((n) => ({ id: r.s * 100 + n, seasonNumber: r.s, episodeNumber: n, title: r.title ?? `Story ${r.s}.${n}`, monitored: true, airDateUtc: '2020-01-01T00:00:00Z', episodeFileId: i + 1, runtimeMinutes: r.minutes ?? minutes, finale: r.finale ?? false }))),
    files: rows.map((r, i) => ({ id: i + 1, size: 500_000_000 + i * 7_000_000, runtimeSeconds: parseRuntimeSeconds(r.runTime), audioStreamCount: 1, resolution: '1920x1080', dynamicRange: '', audioLanguages: 'eng', subtitles: 'eng', names: [], identity: { ...NO_IDENTITY, fileName: r.name ?? null }, ...r.o })),
  };
}
const rows = (s: number, from: number, runTimes: string[], o: Partial<Row> = {}): Row[] => runTimes.map((runTime, i) => ({ s, e: [from + i], runTime, ...o }));
const as = (s: Show): Namesake => s;
/** What the plan reads of `id`, with the other show in Sonarr. */
function diagnose(of: Show, id: number, others: Show[] = []) {
  const matches = namesakeMatches(of.episodes, of.files, others.map(as));
  const file = of.episodes.find((e) => e.id === id)!.episodeFileId!;
  return diagnoseEpisode({ episodes: of.episodes, files: of.files, episodeId: id, queue: [], runningSearches: [], recentFixes: [], originalLanguage: 'eng', playbackErrors: 0, wrongShow: wholeShowIsAnother(of, matches), namesake: matches.get(file) ?? null });
}
const causes = (of: Show, others: Show[]) => Object.fromEntries(of.episodes.map((e) => [e.id, diagnose(of, e.id, others).cause]));
const named = (of: Show, others: Show[]) => Object.entries(causes(of, others)).filter(([, c]) => c === 'another_show_of_the_same_name').map(([id]) => Number(id));

const AFRAID_2019 = show('Are You Afraid of the Dark? (2019)', 2019, 44, [
  ...rows(1, 1, ['44:21', '43:31', '43:55']),
  ...rows(2, 1, ['44:16', '45:03', '44:28', '44:22', '44:53', '44:50']),
  { s: 3, e: [1, 2], runTime: '1:30:01' }, ...rows(3, 3, ['43:50', '44:46']),
]);
const S01E01 = 'Are.You.Afraid.of.the.Dark.S01E01.The.Tale.of.the.Phantom.Cab.MULTI.1080p.SKST.WEB-DL.AAC2.0.x264-AndreMor';
const AFRAID = show('Are You Afraid of the Dark?', 1992, 25, [
  { s: 1, e: [1], runTime: '44:10', title: 'The Tale of the Phantom Cab', o: { names: [S01E01], audioLanguages: 'fre/eng' } },
  { s: 1, e: [4], runTime: '23:35' }, ...rows(1, 6, ['24:35', '24:35']), { s: 1, e: [12], runTime: '24:15' },
  ...rows(2, 1, ['44:16', '45:07', '44:28', '44:22', '44:53', '44:50', '24:19', '24:20', '24:19', '24:21', '24:23', '24:19', '24:19']),
  { s: 3, e: [1, 2], runTime: '1:30:01' }, ...rows(3, 3, ['43:50', '44:46', '24:19']), ...rows(3, 7, ['24:22', '24:20', '24:20', '24:20', '24:18', '24:21']),
]);

describe('Are You Afraid of the Dark? (1992): the series of 2019 is in eleven episodes', () => {
  it('names exactly those, two in one file, first episodes and a different posting included', () => {
    expect(named(AFRAID, [AFRAID_2019])).toEqual([101, 201, 202, 203, 204, 205, 206, 301, 302, 303, 304]);
    expect(diagnose(AFRAID, 202, [AFRAID_2019])).toMatchObject({ remedy: 'replace', wrongContent: true, nameDisagrees: false });
    expect(diagnose(AFRAID, 201, [AFRAID_2019]).evidence.find((e) => e.source === 'namesake')).toEqual({
      source: 'namesake', finding: 'S02E01 of Are You Afraid of the Dark? (2019) has the same length, to the second', proves: 'it is very likely that show: it is far too long for this one',
    });
    expect(diagnose(AFRAID, 201, [AFRAID_2019]).evidence.find((e) => e.source === 'media')!.proves).toBe('it is longer than this show usually is');
    expect(diagnose(AFRAID, 202, [AFRAID_2019]).evidence.find((e) => e.source === 'namesake')!.finding).toContain('nearly the same length (2703 seconds)');
  });

  it('found nothing without the other show, and that is still so: 1.8 times is not far too long by itself', () => {
    expect(new Set(Object.values(causes(AFRAID, [])))).toEqual(new Set(['nothing_found', 'audio_starts_in_another_language']));
    expect(named(AFRAID, [show('Are You Afraid of the Dark? (2019)', 2019, 44, rows(9, 1, ['44:16', '44:28', '44:22']))])).toEqual([]);
  });

  it('comes before the sound: in what language another show starts does not matter', () => {
    expect(diagnose(AFRAID, 101).cause).toBe('audio_starts_in_another_language');
    expect(diagnose(AFRAID, 101, [AFRAID_2019])).toMatchObject({ cause: 'another_show_of_the_same_name', remedy: 'replace' });
  });

  it('believes a length some seconds away only with two others to the second', () => {
    const without = (...ids: number[]) => ({ ...AFRAID, files: AFRAID.files.filter((f) => !ids.includes(AFRAID.episodes.find((e) => e.episodeFileId === f.id)!.id)) });
    // Left: S01E01 and S02E02, which are 11 and 4 seconds away, and S02E01, and then S02E03 as well.
    expect(namesakeMatches(AFRAID.episodes, without(203, 204, 205, 206, 301, 303, 304).files, [AFRAID_2019]).size).toBe(1);
    expect(namesakeMatches(AFRAID.episodes, without(204, 205, 206, 301, 303, 304).files, [AFRAID_2019]).size).toBe(4);
  });

  it("leaves the other show's own files alone, and has only a note for them", () => {
    expect(named(AFRAID_2019, [AFRAID])).toEqual([]);
    const d = diagnose(AFRAID_2019, 201, [AFRAID]);
    expect(d.cause).toBe('nothing_found');
    expect(d.evidence.find((e) => e.source === 'namesake')!.proves).toBe('one of the two shows very likely has the wrong file; not which one');
  });

  it('turns a copy away that is the other show again, wherever it is in its season, and takes one of the right length', () => {
    const check = (runTime: string, cause: string) =>
      checkCopy({
        copy: { ...AFRAID.files[0]!, id: 99, size: 9, runtimeSeconds: parseRuntimeSeconds(runTime) }, downloadSize: 9, current: AFRAID.files[0]!, files: AFRAID.files, episodes: AFRAID.episodes, episodeIds: [101],
        releaseTitle: S01E01, innerName: null, cause, nameDisagrees: false, repeat: false, needsLanguages: [], twinFileIds: [],
      }).failed.map((f) => f.check);
    expect(check('44:21', 'another_show_of_the_same_name')).toEqual(['length']);
    expect(check('24:30', 'another_show_of_the_same_name')).toEqual([]);
    expect(check('44:21', 'nothing_found')).toEqual([]);
  });
});

describe('what it leaves alone', () => {
  const usual = (n: number, runTime = '22:00') => Array.from({ length: n }, (_, i) => runTime.replace('00', String(i * 3).padStart(2, '0')));

  it('long episodes of The Office (US), which are as long as The Office (UK) usually is', () => {
    const uk = show('The Office (UK)', 2001, 30, rows(1, 1, ['29:07', '29:12', '29:24', '28:55', '29:38', '29:44']));
    const us = show('The Office (US)', 2005, 22, [...rows(1, 1, usual(9)), ...rows(1, 10, ['42:20', '43:01'], { minutes: 22 })]);
    us.files[2]!.runtimeSeconds = parseRuntimeSeconds('33:30');
    expect(new Set(Object.values(causes(us, [uk])))).toEqual(new Set(['nothing_found']));
  });

  it('a double episode, a long pilot and a long finale: the other show has no such length at those numbers', () => {
    const other = show('Some Show (2021)', 2021, 44, rows(1, 1, ['43:10', '44:20', '42:50', '43:33', '44:02', '43:48', '44:41', '43:05']));
    const here = show('Some Show', 1990, 22, [{ s: 1, e: [1], runTime: '44:20' }, ...rows(1, 2, usual(3)), { s: 1, e: [5, 6], runTime: '44:02' }, { s: 1, e: [7], runTime: '43:48' }, { s: 1, e: [8], runTime: '44:20', finale: true }, ...rows(2, 1, usual(5))]);
    expect(new Set(Object.values(causes(here, [other])))).toEqual(new Set(['nothing_found']));
    expect(namesakeMatches(here.episodes, here.files, [other]).size).toBe(0);
  });

  it('a pilot that both shows happen to have at one length, but for the note: it is not far too long', () => {
    const other = show('Some Show (2021)', 2021, 30, rows(1, 1, ['31:12', '28:00', '29:30', '28:40']));
    const here = show('Some Show', 1990, 22, rows(1, 1, ['31:12', ...usual(6)]));
    expect(namesakeMatches(here.episodes, here.files, [other]).get(1)).toMatchObject({ sure: false, apart: 0 });
    expect(diagnose(here, 101, [other]).cause).toBe('nothing_found');
  });

  it("a file that is too long by only one of the two measures: Sonarr's minutes, or the show's other files", () => {
    const other = show('Some Show (2021)', 2021, 44, rows(1, 1, ['43:10', '44:20', '42:50']));
    // Sonarr says 22 minutes and is wrong: every file has 44. Then it says 44 for the one long episode, and is right.
    for (const here of [show('Some Show', 1990, 22, [...rows(1, 1, ['43:10']), ...rows(1, 4, usual(6, '44:00'))]), show('Some Show', 1990, 22, [...rows(1, 1, ['43:10'], { minutes: 44 }), ...rows(1, 4, usual(6))])]) {
      expect(namesakeMatches(here.episodes, here.files, [other]).get(1)).toMatchObject({ sure: false, apart: 0 });
      expect(diagnose(here, 101, [other]).cause).toBe('nothing_found');
    }
  });

  it('Wallander: both shows have an hour and a half, and nothing says whose file it is', () => {
    const uk = show('Wallander (UK)', 2008, 90, rows(1, 1, ['1:29:01', '1:28:14', '1:27:40']));
    const se = show('Wallander', 2005, 90, rows(1, 1, ['1:29:01', '1:28:13', '1:27:40', '1:29:55', '1:30:20']));
    expect(new Set(Object.values(causes(se, [uk])))).toEqual(new Set(['nothing_found']));
    expect(namesakeMatches(se.episodes, se.files, [uk]).size).toBe(3);
  });

  it('Muppet Babies: every file of the old show, and every double story of the new one, has one length', () => {
    const old = show('Muppet Babies', 1984, 24, rows(2, 1, Array<string>(13).fill('23:32')));
    const now = show('Muppet Babies (2018)', 2018, 12, [...rows(1, 1, Array.from({ length: 9 }, (_, i) => `11:0${i}`)), ...rows(2, 7, ['23:32', '23:32', '23:32'])]);
    expect(namesakeMatches(now.episodes, now.files, [old]).size).toBe(0);
    expect(new Set(Object.values(causes(now, [old])))).toEqual(new Set(['nothing_found']));
  });

  it('a special, a file without a length, and a show too small to be measured', () => {
    const other = show('Some Show (2021)', 2021, 44, rows(1, 1, ['43:10', '44:20', '42:50']));
    const special = show('Some Show', 1990, 22, [{ s: 0, e: [1], runTime: '43:10' }, ...rows(1, 4, usual(5))]);
    expect(named(special, [{ ...other, episodes: other.episodes.map((e) => ({ ...e, seasonNumber: 0 })) }])).toEqual([]);
    const small = show('Some Show', 1990, 22, [...rows(1, 1, ['43:10']), ...rows(1, 4, usual(2))]);
    expect(diagnose(small, 101, [other]).cause).toBe('nothing_found');
    expect(diagnose({ ...small, files: small.files.map((f) => ({ ...f, runtimeSeconds: null })) }, 101, [other]).cause).toBe('nothing_found');
  });

  it('takes only the same title for a Namesake', () => {
    for (const [a, b] of [['Avatar: The Last Airbender', 'Avatar: The Last Airbender (2024)'], ['One Piece', 'ONE PIECE (2023)'], ['Wallander', 'Wallander (UK)'], ['The Office (US)', 'The Office (UK)'], ['The Tick', 'Tick (2016)']]) expect(isNamesakeTitle(a!, b!), a).toBe(true);
    for (const [a, b] of [['Franklin', 'Franklin & Bash'], ['Bluey', 'Bluey Minisodes'], ['Happy Valley', 'Valley of the Boom'], ['Star Trek', 'Star Trek: Picard'], ['!!', '??']]) expect(isNamesakeTitle(a!, b!), a).toBe(false);
  });
});

describe('a show that is itself filed wrong', () => {
  const STORIES: Array<[string, string]> = [['The First Bloody Day', 'Magic Xylophone'], ['Unplaced Favourite', 'Hospital'], ['The Final Dividend', 'Keepy Uppy'], ['A Man of Habit', 'Daddy Robot'], ['Son of Bluey', 'Shadowlands']];
  const bluey = (year: number, name: (n: number, title: string) => string, titles = STORIES) =>
    show('Bluey', year, 60, titles.map(([here, theirs], i) => ({ s: 1, e: [i + 1], runTime: '7:18', title: here, name: name(i + 1, theirs) })));
  const library = (year: number) => (n: number, title: string) => `Bluey (${year}) - S01E0${n} - ${title} [WEBDL-2160p][EAC3 5.1][x264]-PoF.mkv`;

  it("Bluey (1976): staff put the show right, and no episode of it is replaced, whatever else is wrong", () => {
    const d = diagnose(bluey(1976, library(2018)), 103);
    expect(d).toMatchObject({ cause: 'show_filed_wrong', remedy: 'staff', wrongContent: false });
    expect(d.evidence).toEqual([{ source: 'show', finding: "5 of the show's 5 files are named for another show and its episodes: Bluey (2018)", proves: 'the files and the show in Sonarr do not belong together; one new episode would only mix the two' }]);
  });

  it('needs both the year and the titles, in nearly every file, and a year in Sonarr', () => {
    const whole = (s: Show) => wholeShowIsAnother(s, new Map());
    expect(whole(bluey(2018, library(2018)))).toBeNull();
    // Dated anew: DCI Banks is of 2010 or 2011. And another year with this show's own titles.
    expect(whole(bluey(2017, library(2018)))).toBeNull();
    expect(whole(bluey(1976, library(2018), STORIES.map(([, theirs]) => [theirs, theirs])))).toBeNull();
    // Renumbered: other titles, the same year.
    expect(whole(bluey(1976, library(1976)))).toBeNull();
    expect(whole(bluey(0, library(2018)))).toBeNull();
    // After a rename in Sonarr the names say nothing.
    expect(whole(bluey(1976, (n) => `Bluey (1976) - S01E0${n} - ${STORIES[n - 1]![0]}.mkv`))).toBeNull();
    // Four of five are nearly all, three are not. Two files are too few.
    const some = (n: number, of = 5) => bluey(1976, (i, title) => (i <= n ? library(2018)(i, title) : library(1976)(i, STORIES[i - 1]![0])), STORIES.slice(0, of));
    expect(whole(some(4))).toMatchObject({ files: 4, of: 5 });
    expect(whole(some(3))).toBeNull();
    expect(whole(some(2, 2))).toBeNull();
  });

  it('tells it from the lengths of the Namesake too, and never of the show that they fit', () => {
    const runTimes = ['50:11', '48:32', '53:03', '49:49', '55:55'];
    const right = show('Some Show (2024)', 2024, 52, rows(1, 1, runTimes));
    const wrong = show('Some Show', 2005, 23, rows(1, 1, runTimes));
    expect(diagnose(wrong, 103, [right])).toMatchObject({ cause: 'show_filed_wrong', remedy: 'staff', evidence: [{ finding: expect.stringContaining('5 of the show\'s 5 files are as long, to the second, as the same episodes of Some Show (2024)') as string }] });
    expect(diagnose(right, 103, [wrong]).cause).toBe('nothing_found');
    // With enough files of its own, each wrong one is replaced instead.
    const mixed = show('Some Show', 2005, 23, [...rows(1, 1, runTimes), ...rows(2, 1, usualCartoon)]);
    expect(named(mixed, [right])).toEqual([101, 102, 103, 104, 105]);
  });
  const usualCartoon = ['23:01', '23:07', '23:13', '23:19'];
});
