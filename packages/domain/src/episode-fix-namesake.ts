// DESIGN-055 D-16 "Another show of the same name" (OpenProject #1629), PURE: does a file of this show hold an episode of its Namesake (T-361),
// and do the show's own files say that they were put in the library as another show? Both are read from numbers and names; nothing here sees
// a picture. The numbers below were measured on the whole library of 2026-12-30 (66,754 files).
import { episodeCodeOf, median, NAMESAKE_LONG_RATIO, RUNTIME_NEAR_SECONDS, RUNTIME_VOID_NEIGHBOURS, SHORT_RUNTIME_MIN_FILES, type FixPlanEpisode, type FixPlanFile } from './episode-fix-plan';
import { normalizeTokens, titleSimilarity } from './title-evidence';

/** Another posting of the same episode can be a little longer. */
export const NAMESAKE_CLOSE_SHARE = 0.025;
/**
 * One file that both shows have can as well be this show's own long pilot, which the other entry has by mistake. So nothing is named before this
 * many files match to the second, and before they are this share of the files that could: two of eight double stories do so by chance.
 */
export const NAMESAKE_MIN_MATCHES = 2;
export const NAMESAKE_MIN_SHARE = 1 / 3;
/** From this share of the files on, it is the whole show and not an episode. */
export const WHOLE_SHOW_SHARE = 0.8;
export const WHOLE_SHOW_MIN_FILES = 3;
/** A year that is one off is a premiere that was dated anew. */
const OTHER_YEAR = 2;
/** Below this, two episode titles have nothing to do with each other. */
const OTHER_TITLE = 0.34;
/** Sonarr's own library name: `Bluey (2018) - S01E01 - Magic Xylophone [WEBDL-2160p]...`. The year is only ever read from the brackets. */
const LIBRARY_NAME = /^(.+?) \((\d{4})\) - S\d+(?:-?E\d+)+ - (.+?)(?: \[.*|\.\w+)?$/i;
/** `TBA`, `Episode 3`, `Aflevering 1`, `Season 1 Episode 2`: a number in place of a title. */
const NO_TITLE = /^(?:tb[acd]|(?:season \d+ )?\p{L}+ \d+)$/u;

type Measured = Pick<FixPlanFile, 'id' | 'runtimeSeconds'>;

/** Another show in Sonarr with the same title, but for a year, a country and the small words Sonarr skips as well. */
export interface Namesake {
  title: string;
  year: number | null;
  episodes: readonly FixPlanEpisode[];
  files: readonly Measured[];
}

/** A file that is as long as the Namesake's file with the same numbers. */
export interface NamesakeMatch {
  show: string;
  /** `S02E01`, in both shows. */
  episodes: string;
  /** The length of the Namesake's file, and how far this one is from it. */
  seconds: number;
  apart: number;
  /**
   * It is also far longer than this show's own files and than Sonarr's minutes, it has the other show's usual length, and enough other files are so.
   * Without that nothing says which of the two shows it belongs to.
   */
  sure: boolean;
  /** Sonarr's minutes fit the other show and are far off for this one, whatever the other files have. */
  minutesFitOnlyThere: boolean;
}

const SKIPPED = new Set(['a', 'an', 'the', 'and', 'or', 'of']);
const titleKey = (title: string) => {
  const words = normalizeTokens(title.replace(/\s*\((?:\d{4}|[A-Z]{2})\)\s*$/, ''));
  const left = words.filter((w) => !SKIPPED.has(w));
  return (left.length > 0 ? left : words).join(' ');
};
export const isNamesakeTitle = (a: string, b: string): boolean => titleKey(a) !== '' && titleKey(a) === titleKey(b);

const nameOf = (n: Namesake) => (n.year && !n.title.includes(`(${n.year})`) ? `${n.title} (${n.year})` : n.title);

/** The files with a length on regular episodes, by the numbers they hold. Specials have any length. */
function byNumbers(episodes: readonly FixPlanEpisode[], files: readonly Measured[]) {
  const held = new Map<number, FixPlanEpisode[]>();
  for (const e of episodes) if (e.episodeFileId !== null) held.set(e.episodeFileId, [...(held.get(e.episodeFileId) ?? []), e]);
  return files.flatMap((f) => {
    const on = [...(held.get(f.id) ?? [])].sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);
    if (f.runtimeSeconds === null || on.length === 0 || on.some((e) => e.seasonNumber === 0)) return [];
    return [{ id: f.id, seconds: f.runtimeSeconds, on, numbers: on.map(episodeCodeOf).join(' + ') }];
  });
}

type Numbered = ReturnType<typeof byNumbers>[number];

const near = (list: readonly Numbered[], but: number, seconds: number) => list.filter((x) => x.id !== but && Math.abs(x.seconds - seconds) <= RUNTIME_NEAR_SECONDS).length;
/** How many times Sonarr's minutes a file has; null when it has none for one of its episodes. */
const timesOfSonarr = ({ on, seconds }: Numbered) => (on.every((e) => e.runtimeMinutes) ? seconds / on.reduce((n, e) => n + e.runtimeMinutes! * 60, 0) : null);
/** The middle length of the files for each episode in them; null with too few. */
const middleOf = (files: readonly Numbered[]) => (files.length < SHORT_RUNTIME_MIN_FILES ? null : median(files.map((f) => f.seconds / f.on.length)));
const usual = (times: number) => Math.max(times, 1 / times) < NAMESAKE_LONG_RATIO;

/**
 * The files of a show that are as long, to the second, as its Namesake's file of the same season and episode. That is how such a file gets here:
 * a release says "Some Show S02E01", and Sonarr files it under both. A length that several files have says nothing, on either side.
 */
export function namesakeMatches(episodes: readonly FixPlanEpisode[], files: readonly Measured[], namesakes: readonly Namesake[]): Map<number, NamesakeMatch> {
  const own = byNumbers(episodes, files);
  const pairs = namesakes.flatMap((show) => {
    const theirs = byNumbers(show.episodes, show.files);
    const middle = middleOf(theirs);
    return own.flatMap((f) => {
      const same = theirs.find((t) => t.numbers === f.numbers);
      if (!same) return [];
      const telling = near(theirs, same.id, f.seconds) < RUNTIME_VOID_NEIGHBOURS && near(own, f.id, f.seconds) < RUNTIME_VOID_NEIGHBOURS;
      const there = timesOfSonarr(same) ?? (middle === null ? null : same.seconds / (middle * same.on.length));
      return [{ f, same, show, telling, apart: Math.abs(same.seconds - f.seconds), fitsThere: there !== null && usual(there) }];
    });
  });
  const exact = pairs.filter((x) => x.telling && x.apart <= RUNTIME_NEAR_SECONDS);
  // The show's own length, from the files that are not in question.
  const suspects = new Set(exact.map((x) => x.f.id));
  const middle = middleOf(own.filter((f) => !suspects.has(f.id)));
  const tooLong = (f: Numbered) => middle !== null && (timesOfSonarr(f) ?? 1) >= NAMESAKE_LONG_RATIO && f.seconds >= NAMESAKE_LONG_RATIO * middle * f.on.length;
  const out = new Map<number, NamesakeMatch>();
  const add = ({ f, same, show, apart, fitsThere }: (typeof pairs)[number], sure: boolean) => {
    if (out.get(f.id)?.sure || (out.has(f.id) && !sure)) return;
    const here = timesOfSonarr(f);
    out.set(f.id, { show: nameOf(show), episodes: f.numbers, seconds: same.seconds, apart, sure, minutesFitOnlyThere: fitsThere && here !== null && !usual(here) });
  };
  for (const show of namesakes) {
    // Every file here that is too long and has a counterpart there. The ones that match to the second say what the rest are.
    const long = pairs.filter((x) => x.show === show && tooLong(x.f));
    const match = long.filter((x) => exact.includes(x) && x.fitsThere);
    const enough = match.length >= NAMESAKE_MIN_MATCHES && match.length >= NAMESAKE_MIN_SHARE * long.length;
    for (const x of exact) if (x.show === show) add(x, enough && match.includes(x));
    // Some seconds away, it is the same episode in another posting only where most of them match.
    if (enough && match.length * 2 > long.length) for (const x of long) if (x.fitsThere && x.apart > RUNTIME_NEAR_SECONDS && x.apart <= x.same.seconds * NAMESAKE_CLOSE_SHARE) add(x, true);
  }
  return out;
}

export interface WrongShow {
  /** How it was seen: the files are as long as another show's, or their own names say another show. */
  by: 'lengths' | 'names';
  /** The other show: its title, or what the names say it is. */
  other: string;
  files: number;
  of: number;
}

/** Neither title is a part of the other: `Happy Valley` is not `Valley of the Boom`, but `Daredevil` may be `Marvel's Daredevil`. One in another script can be a translation. */
function isAnotherTitle(a: string, b: string): boolean {
  const [x, y] = [titleKey(a), titleKey(b)];
  if (![x, y].every((t) => /[a-z]/.test(t))) return false;
  const [p, q] = [new Set(x.split(' ')), new Set(y.split(' '))];
  return ![...p].every((w) => q.has(w)) && ![...q].every((w) => p.has(w));
}

/**
 * The other show that a library name says, `Bluey (2018)`, or null. Its year has to be another one, and not a part of this show's own title. Then the
 * episode titles decide, where both sides have one. Where one has only `TBA` or `Episode 3`, the show's name does, if it is none of this show's titles.
 */
function otherShowInName(name: string, show: { title: string; alternateTitles?: readonly string[]; year: number }, titles: readonly (string | null)[]): string | null {
  const [, said, year, title] = LIBRARY_NAME.exec(name) ?? [];
  if (!said || !year || Math.abs(Number(year) - show.year) < OTHER_YEAR || normalizeTokens(show.title).includes(year)) return null;
  const real = (t: string | null | undefined) => {
    const words = normalizeTokens(t ?? '');
    return words.length === 0 || NO_TITLE.test(words.join(' ')) ? [] : [words];
  };
  const [theirs] = real(title);
  const ours = titles.flatMap(real);
  const other =
    theirs && ours.length > 0
      ? [...ours, ours.flat()].every((t) => titleSimilarity(theirs, t) < OTHER_TITLE)
      : [show.title, ...(show.alternateTitles ?? [])].every((t) => isAnotherTitle(said, t));
  return other ? `${said} (${year})` : null;
}

/**
 * Nearly every file of this show belongs to another one. Then the entry in Sonarr is wrong, or everything in it, and one new episode would
 * only mix the two. Sonarr's own library names tell it: `Bluey (2018) - S01E01 - Magic Xylophone` under the Bluey of 1976, whose S01E01 is "The
 * First Bloody Day". The year alone is not enough, and neither is the title: shows are dated anew and renumbered. By lengths only where Sonarr's
 * minutes fit the other show and not this one: the right show has the same lengths as the wrong one.
 */
export function wholeShowIsAnother(
  show: { title: string; alternateTitles?: readonly string[]; year: number | null; episodes: readonly FixPlanEpisode[]; files: ReadonlyArray<Pick<FixPlanFile, 'id' | 'runtimeSeconds' | 'identity'>> },
  matches: ReadonlyMap<number, NamesakeMatch>,
): WrongShow | null {
  const { year } = show;
  const regular = show.files.filter((f) => show.episodes.some((e) => e.episodeFileId === f.id && e.seasonNumber !== 0));
  const most = (by: WrongShow['by'], others: ReadonlyArray<string | null | undefined>, together: boolean): WrongShow | null => {
    const count = new Map<string, number>();
    for (const o of others) if (o) count.set(o, (count.get(o) ?? 0) + 1);
    const [first] = [...count].sort((a, b) => b[1] - a[1]);
    const files = together ? [...count.values()].reduce((a, b) => a + b, 0) : (first?.[1] ?? 0);
    return first && files >= WHOLE_SHOW_MIN_FILES && files >= WHOLE_SHOW_SHARE * regular.length ? { by, other: first[0], files, of: regular.length } : null;
  };
  const named = year ? regular.map((f) => otherShowInName(f.identity.fileName ?? '', { ...show, year }, show.episodes.filter((e) => e.episodeFileId === f.id).map((e) => e.title))) : [];
  const lengths = regular.map((f) => {
    const m = matches.get(f.id);
    return m?.minutesFitOnlyThere ? m.show : null;
  });
  return most('names', named, true) ?? most('lengths', lengths, false);
}
