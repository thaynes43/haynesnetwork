// DESIGN-055 D-16 "Another show of the same name" (OpenProject #1629), PURE: does a file of this show hold an episode of its Namesake (T-361),
// and do the show's own files say that they were put in the library as another show? Both are read from numbers and names; nothing here sees
// a picture. The numbers below were measured on the whole library of 2026-12-30 (66,754 files).
import { episodeCodeOf, median, NAMESAKE_LONG_RATIO, RUNTIME_NEAR_SECONDS, RUNTIME_VOID_NEIGHBOURS, SHORT_RUNTIME_MIN_FILES, type FixPlanEpisode, type FixPlanFile } from './episode-fix-plan';
import { normalizeTokens, parseReleaseName, titleSimilarity } from './title-evidence';

/** Another posting of the same episode can be a little longer. That counts only for a file that is too long, where others of the show match to the second. */
export const NAMESAKE_CLOSE_SHARE = 0.025;
export const NAMESAKE_OTHER_MATCHES = 2;
/** From this share of the files on, it is the whole show and not an episode. */
export const WHOLE_SHOW_SHARE = 0.8;
export const WHOLE_SHOW_MIN_FILES = 3;
/** A year that is one off is a premiere that was dated anew. */
const OTHER_YEAR = 2;
/** Below this, two episode titles have nothing to do with each other. */
const OTHER_TITLE = 0.34;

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
  /** It is also far longer than this show's own files and than Sonarr's minutes. Without that nothing says which of the two shows it belongs to. */
  sure: boolean;
  /** Sonarr's minutes for this show are far from it, whatever the other files have. */
  offMinutes: boolean;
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

const near = (list: ReadonlyArray<{ id: number; seconds: number }>, but: number, seconds: number) =>
  list.filter((x) => x.id !== but && Math.abs(x.seconds - seconds) <= RUNTIME_NEAR_SECONDS).length;

/**
 * The files of a show that are as long, to the second, as its Namesake's file of the same season and episode. That is how such a file gets here:
 * a release says "Some Show S02E01", and Sonarr files it under both. A length that several files have says nothing, on either side.
 */
export function namesakeMatches(episodes: readonly FixPlanEpisode[], files: readonly Measured[], namesakes: readonly Namesake[]): Map<number, NamesakeMatch> {
  const own = byNumbers(episodes, files);
  const found = namesakes.flatMap((show) => {
    const theirs = byNumbers(show.episodes, show.files);
    return own.flatMap((f) => {
      const same = theirs.find((t) => t.numbers === f.numbers);
      if (!same) return [];
      const apart = Math.abs(same.seconds - f.seconds);
      const telling = near(theirs, same.id, f.seconds) < RUNTIME_VOID_NEIGHBOURS && near(own, f.id, f.seconds) < RUNTIME_VOID_NEIGHBOURS;
      return apart <= RUNTIME_NEAR_SECONDS ? (telling ? [{ f, same, show, apart }] : []) : apart <= same.seconds * NAMESAKE_CLOSE_SHARE ? [{ f, same, show, apart }] : [];
    });
  });
  const exact = found.filter((x) => x.apart <= RUNTIME_NEAR_SECONDS);
  // The show's own length, from the files that are not in question.
  const suspects = new Set(exact.map((x) => x.f.id));
  const rest = own.filter((f) => !suspects.has(f.id)).map((f) => f.seconds / f.on.length);
  const middle = rest.length < SHORT_RUNTIME_MIN_FILES ? null : median(rest);
  const times = ({ on, seconds }: (typeof own)[number]) => (on.every((e) => e.runtimeMinutes) ? seconds / on.reduce((n, e) => n + e.runtimeMinutes! * 60, 0) : 1);
  const tooLong = (f: (typeof own)[number]) => middle !== null && times(f) >= NAMESAKE_LONG_RATIO && f.seconds >= NAMESAKE_LONG_RATIO * middle * f.on.length;
  const close = found.filter((x) => x.apart > RUNTIME_NEAR_SECONDS && tooLong(x.f) && exact.filter((e) => e.show === x.show && tooLong(e.f)).length >= NAMESAKE_OTHER_MATCHES);
  const out = new Map<number, NamesakeMatch>();
  for (const x of [...exact, ...close]) {
    if (out.has(x.f.id)) continue;
    out.set(x.f.id, { show: nameOf(x.show), episodes: x.f.numbers, seconds: x.same.seconds, apart: x.apart, sure: tooLong(x.f), offMinutes: Math.max(times(x.f), 1 / times(x.f)) >= NAMESAKE_LONG_RATIO });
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

/**
 * Nearly every file of this show belongs to another one. Then the entry in Sonarr is wrong, or everything in it, and one new episode would
 * only mix the two. By lengths only where Sonarr's minutes do not fit either: the right show has the same lengths as the wrong one. Sonarr's own
 * library names tell it: `Bluey (2018) - S01E01 - Magic Xylophone` under the Bluey of 1976, whose S01E01 is "The First Bloody Day". The
 * year alone is not enough, and neither is the title: shows are dated anew and renumbered.
 */
export function wholeShowIsAnother(
  show: { year: number | null; episodes: readonly FixPlanEpisode[]; files: ReadonlyArray<Pick<FixPlanFile, 'id' | 'runtimeSeconds' | 'identity'>> },
  matches: ReadonlyMap<number, NamesakeMatch>,
): WrongShow | null {
  const enough = (n: number, of: number) => n >= WHOLE_SHOW_MIN_FILES && n >= WHOLE_SHOW_SHARE * of;
  const regular = show.files.filter((f) => show.episodes.some((e) => e.episodeFileId === f.id && e.seasonNumber !== 0));

  const said = new Map<string, number>();
  let named = 0;
  for (const f of regular) {
    const name = f.identity.fileName ?? '';
    const read = parseReleaseName(name);
    if (!show.year || read.year === null || read.titleTokens.length === 0 || Math.abs(read.year - show.year) < OTHER_YEAR) continue;
    const titles = show.episodes.filter((e) => e.episodeFileId === f.id).map((e) => normalizeTokens(e.title ?? ''));
    if ([...titles, titles.flat()].every((t) => t.length > 0 && titleSimilarity(read.titleTokens, t) < OTHER_TITLE)) {
      named += 1;
      const other = /^(.+?) - S\d/i.exec(name)?.[1] ?? String(read.year);
      said.set(other, (said.get(other) ?? 0) + 1);
    }
  }
  const mostOf = (all: ReadonlyMap<string, number>) => [...all].sort((a, b) => b[1] - a[1])[0];
  if (enough(named, regular.length)) return { by: 'names', other: mostOf(said)![0], files: named, of: regular.length };

  const byShow = new Map<string, number>();
  for (const f of regular) {
    const m = matches.get(f.id);
    if (m?.offMinutes) byShow.set(m.show, (byShow.get(m.show) ?? 0) + 1);
  }
  const most = mostOf(byShow);
  return most && enough(most[1], regular.length) ? { by: 'lengths', other: most[0], files: most[1], of: regular.length } : null;
}
