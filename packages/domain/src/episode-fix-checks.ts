// ADR-130 (Proposed) / DESIGN-055 D-16 decision 8 — THE COPY CHECK, PURE: what can be said about a new copy while it
// sits on the Staging Episode and the current file is still in place. It never proves the picture is the right episode.
import { audioLanguageName, fileHasLanguage, hasUnlabelledTrack, parseAudioLanguages } from './fix-guards';
import {
  episodeCodeOf,
  isDolbyVisionOnly,
  isTwin,
  lengthOfShow,
  mayBeDolbyVisionOnly,
  NAMESAKE_LONG_RATIO,
  RUNTIME_NEAR_SECONDS,
  RUNTIME_VOID_NEIGHBOURS,
  runtimeNeighbours,
  saysDolbyVisionOnly,
  SHORT_RUNTIME_MIN_FILES,
  SHORT_RUNTIME_RATIO,
  median,
  timesTooLong,
  twinFiles,
  type FixPlanEpisode,
  type FixPlanFile,
} from './episode-fix-plan';
import { episodeTitleEvidence, parseReleaseName } from './title-evidence';

export type CopyCheckName = 'whole' | 'same_file' | 'twin' | 'runtime' | 'media' | 'length' | 'picture' | 'language' | 'name';

export interface CopyCheckFinding {
  check: CopyCheckName;
  text: string;
}

export interface CopyCheckResult {
  /** Empty: the copy may be exchanged. */
  failed: CopyCheckFinding[];
  /** Seen, and not enough to reject the copy on its own. */
  notes: string[];
  /** The copy is the current file again, byte for byte as far as can be told. */
  sameAsCurrent: boolean;
}

export interface CopyCheckInput {
  copy: FixPlanFile;
  /** The download's exact size. */
  downloadSize: number;
  current: FixPlanFile;
  /** Every file of the show, the copy left out. */
  files: readonly FixPlanFile[];
  episodes: readonly FixPlanEpisode[];
  /** The episodes being fixed. */
  episodeIds: readonly number[];
  /** What the copy was posted as. */
  releaseTitle: string;
  /** The name of the file inside the download. */
  innerName: string | null;
  /** What the diagnosis said is wrong with the current file. */
  cause?: unknown;
  /** The current file's own name says that it is another episode. A Twin File alone is not enough to reject a copy. */
  nameDisagrees: boolean;
  repeat: boolean;
  needsLanguages: readonly string[];
  /** The Twin Files the diagnosis found. */
  twinFileIds: readonly number[];
}

/**
 * Checks that turn a copy away on a hint: how much it looks like a file we have, or that it is far too long, which about one right episode
 * in 4,000 is. Without the current file's own name saying so too, its release is not blocked in Sonarr.
 */
export const LIKENESS_CHECKS: ReadonlySet<CopyCheckName> = new Set(['same_file', 'twin', 'runtime', 'length']);

export function checkCopy(input: CopyCheckInput): CopyCheckResult {
  const { copy, current } = input;
  const failed: CopyCheckFinding[] = [];
  const notes: string[] = [];
  const fail = (check: CopyCheckName, text: string) => void failed.push({ check, text });
  const labelOf = (f: FixPlanFile) =>
    f.id === current.id ? 'the current file' : `the file of ${input.episodes.filter((e) => e.episodeFileId === f.id).map(episodeCodeOf).join(' + ') || 'no episode'}`;
  const others = input.files.filter((f) => f.id !== copy.id && f.id !== current.id);
  const twins = others.filter((f) => input.twinFileIds.includes(f.id));

  if (copy.size !== input.downloadSize) fail('whole', `It is ${copy.size} bytes and the download was ${input.downloadSize}: the copy is not complete.`);

  // The same length to the second and exactly the same size. Where many files of the show nearly match, chance is likelier.
  const same = (f: FixPlanFile) => copy.runtimeSeconds !== null && f.runtimeSeconds === copy.runtimeSeconds && f.size === copy.size;
  const manyInShow = twinFiles([current, ...others]).manyInShow;
  const sameAsCurrent = same(current);
  for (const f of [current, ...others].filter(same)) {
    const text = `It has exactly the length and size of ${labelOf(f)}, so it is very likely the same file.`;
    if (f.id === current.id || !manyInShow) fail('same_file', text);
    else notes.push(`${text} Not counted: many files of this show have nearly one size.`);
  }
  for (const f of [current, ...others].filter((x) => isTwin(copy, x) && !same(x))) {
    const text = `It has the length of ${labelOf(f)} and is ${Math.abs(copy.size! - f.size!).toLocaleString('en-US')} bytes apart from it`;
    if (input.nameDisagrees && (f.id === current.id || twins.includes(f))) fail('twin', `${text}: likely the same wrong episode again.`);
    else notes.push(`${text}. A look-alike only, so the copy was not rejected for it.`);
  }

  const season = new Set(input.episodes.filter((e) => input.episodeIds.includes(e.id)).map((e) => e.seasonNumber));
  if (input.nameDisagrees || input.repeat) {
    const seasonFiles = others.filter((f) => !twins.includes(f) && input.episodes.some((e) => e.episodeFileId === f.id && season.has(e.seasonNumber)));
    const neighbours = runtimeNeighbours(current, seasonFiles);
    if (neighbours >= RUNTIME_VOID_NEIGHBOURS) {
      notes.push(`Its length was not compared: ${neighbours} other files of the season have the length of the current one.`);
    } else {
      const near = [current, ...twins].find((f) => copy.runtimeSeconds !== null && f.runtimeSeconds !== null && Math.abs(f.runtimeSeconds - copy.runtimeSeconds) <= RUNTIME_NEAR_SECONDS);
      if (near) fail('runtime', `It is as long as ${labelOf(near)} (${copy.runtimeSeconds} seconds): very likely the same content under another name.`);
    }
  }

  // Specials have any length: they are not compared, and nothing is compared with them.
  const special = new Set(input.episodes.filter((e) => e.seasonNumber === 0).map((e) => e.episodeFileId));
  const lengths = season.has(0) ? [] : others.flatMap((f) => (f.runtimeSeconds === null || special.has(f.id) ? [] : [f.runtimeSeconds]));
  const on = input.episodes.filter((e) => input.episodeIds.includes(e.id));
  const show = lengthOfShow(on, input.episodes, others);
  // In place of another show of the same name. The other files may be mostly that show too, so Sonarr's minutes count where they are less.
  const least = input.cause === 'another_show_of_the_same_name' ? Math.min(show.middle === null ? Infinity : show.middle * on.length, show.expected ?? Infinity) : Infinity;
  const middle = median(lengths);
  if (copy.runtimeSeconds === null) fail('media', 'Sonarr could not read its length.');
  else if (copy.audioStreamCount === 0) fail('media', 'It has no sound.');
  else if (copy.resolution === '0x0') fail('media', 'It has no picture.');
  else if (middle !== null && lengths.length >= SHORT_RUNTIME_MIN_FILES && copy.runtimeSeconds < Math.min(middle, least) * SHORT_RUNTIME_RATIO) {
    fail('media', `It is much shorter than the others: ${copy.runtimeSeconds} seconds, where this show's middle length is ${middle}.`);
  }

  const theSameAgain = copy.runtimeSeconds !== null && copy.runtimeSeconds >= NAMESAKE_LONG_RATIO * least;
  if (theSameAgain || timesTooLong(copy.runtimeSeconds, on, input.episodes, show) !== null) {
    fail('length', `It is far too long: ${copy.runtimeSeconds} seconds, where ${show.middle === null ? '' : `the show's other files have about ${Math.round(show.middle * on.length)} and `}Sonarr says ${show.expected}. Another show may be in it, or several episodes.`);
  }

  if (isDolbyVisionOnly(copy)) {
    const text = 'Its picture is Dolby Vision with nothing to fall back on, which many screens show in green and purple or not at all';
    // One whose name says so was only asked for because nothing else was left.
    if (mayBeDolbyVisionOnly(input, current) && saysDolbyVisionOnly(input.releaseTitle)) notes.push(`${text}. Nothing else was left, and the current file is worse.`);
    else fail('picture', `${text}${isDolbyVisionOnly(current) ? ', the same as the current file' : ''}.`);
  } else if (copy.dynamicRange == null) {
    // Sonarr writes '' for a plain picture, so this one was not read. All but 1 of 66,754 files have it, so another release will too.
    if (input.cause === 'dolby_vision_only') fail('picture', 'Sonarr could not read what kind of picture it has, and that is what is wrong with the current file.');
    else notes.push('What kind of picture it has could not be told: Sonarr did not read it.');
  }

  if (input.needsLanguages.length > 0) {
    const audio = parseAudioLanguages(copy.audioLanguages);
    if (!input.needsLanguages.some((l) => fileHasLanguage(audio, l))) {
      const wanted = input.needsLanguages.map(audioLanguageName).join(' or ');
      if (audio.length === 0 || hasUnlabelledTrack(copy.audioLanguages)) notes.push(`Whether it has sound in ${wanted} could not be told: a sound track has no language label.`);
      else fail('language', `Its sound is in ${audio.map(audioLanguageName).join(' and ')}, not in ${wanted}.`);
    }
  }

  const posted = parseReleaseName(input.releaseTitle);
  const inner = input.innerName === null ? null : parseReleaseName(input.innerName);
  // Compared with the release, not with Sonarr's numbers: a show can be posted under another numbering.
  const otherNumber =
    inner !== null && inner.season !== null && posted.season !== null && (inner.season !== posted.season || inner.episodes.join() !== posted.episodes.join());
  const says = [input.releaseTitle, input.innerName].find(
    (name) => name !== null && episodeTitleEvidence({ name, episodes: input.episodes, againstEpisodeIds: input.episodeIds }).verdict === 'disagrees',
  );
  if (otherNumber || says) fail('name', `Its name says another episode: ${says ?? input.innerName}`);
  return { failed, notes, sameAsCurrent };
}
