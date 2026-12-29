// ADR-109 C-02 / DESIGN-055 D-08 rule 4 (PLAN-077 P6) — the Language Replace: a Wrong language Fix on one episode or a
// movie whose file lacks the wanted audio replaces the file with a release in that language, instead of today's blind
// blocklist and search. READ-ONLY here: this is the plan (the preview), computed again just before acting
// (fix-flow.ts runGuardedFix), so a plan that changed since the person confirmed is refused rather than run.
//
// The plan: the file goes (deleted, after the person ticks it), the download it came from is blocked so it is never taken
// again (unless it is a pack that also holds other episodes on disk, the season guard, or the *arr's own Redownload
// Failed would then search by itself, DESIGN-005 D-25), and the replacement is the first
// release, in the *arr's own decision order, that
//   - the *arr would take once the file is gone (approved, or rejected only for the existing file, T-315),
//   - the *arr parsed as carrying the wanted language (its `languages`),
//   - is mapped onto this episode or movie alone (no pack: a pack would replace other episodes' files too),
//   - passes the Release Pick's hard refusals (a camera copy, an oversized file, another movie's or another episode's
//     name; DESIGN-055 D-06, P5 decision 15), and
//   - is not the Same Release as the file (T-308).
// With no such release nothing is removed (`no_language_release`): deleting would leave the person with nothing in
// their language, the harm P1's "nothing to replace it" refusal guards against. The season scope has no Language
// Replace: each episode whose file lacks the language is fixed on its own (P6 decision 7).
import { mediaItems, type FixReason } from '@hnet/db';
import type { ArrRelease } from '@hnet/arr';
import { eq } from 'drizzle-orm';
import { resolveDb } from './db-client';
import { FixRefusedError, LedgerItemTombstonedError, NotFoundError } from './errors';
import { assertFixAllowed, type EpisodeSeasons } from './fix-requests';
import { guardArrCall, listMediaChildren, type MediaChildTarget } from './media-children';
import { queuedLabels, readQueuedCopies, restOfDownload, type PackStuck, type QueuedCopies } from './queued-copies';
import { resolveFixTarget } from './action-scope';
import {
  assertNoCopyOnItsWay,
  fileIdentity,
  grabsBehindFiles,
  planDigest,
  planFile,
  planRelease,
  readReleaseListCached,
  previewFix,
  refuseStuckForOthers,
  stuckDigest,
  type FileRecord,
  type FixPlan,
  type PlanEpisode,
  type PlanFile,
  type PlanFixInput,
  type PlanGrab,
  type PlanRelease,
} from './fix-plan';
import {
  arrSearchesAfterMarkFailed,
  audioLanguageName,
  canonicalLanguageCode,
  fileGrab,
  isQueueRejection,
  latestGrabsByEpisode,
  packCost,
  releaseHasLanguage,
  sameReleaseBasis,
  wouldTakeWithoutFile,
  type CurrentFileIdentity,
  type FileGrab,
} from './fix-guards';
import { languageVerdict, readFileAudio } from './language-check';
import { classifyReleases, readReleasePickTarget, releaseKey, releaseListKey, type ReleasePickTarget } from './release-pick';
import type { RepairGuideRemedies } from './repair-guide-settings';

/** The replacement release as the guide shows it, with the languages the *arr parsed from its name. */
export interface LanguageCandidate extends PlanRelease {
  languages: string[];
}

export interface LanguagePlan {
  kind: 'language';
  scope: 'item' | 'episode';
  targetLabel: string | null;
  wanted: { code: string; name: string };
  /** The file the Fix deletes. */
  file: PlanFile | null;
  /** The download the file came from, blocked so it is not taken again; null when there is none, or it is a kept pack. */
  grab: PlanGrab | null;
  /** One episode only: how the download behind the file was found, so the guide says why none is blocked (OP1559). */
  grabState?: FileGrab['state'];
  /** The file came in a pack that also holds these on-disk episodes: the pack is not blocked, only this file goes. */
  packKept: PlanEpisode[];
  /**
   * DESIGN-005 D-25 — the *arr's own Redownload Failed would search by itself after the mark, racing the language grab
   * with a blind one (P6 decision 7): the download is then not marked, and only the file is replaced.
   */
  redownloadKept: boolean;
  /**
   * What the file's own download still holds in the queue besides this episode: the download is not marked then, and only
   * the file is replaced (DESIGN-005 D-15, OP1572). Absent when it holds nothing.
   */
  packQueued?: string[];
  /** Missing episodes with a stuck copy in the blocked download, searched for too (OP1572). Absent when none. */
  packStuck?: PackStuck[];
  /** With `packQueued` and no release: one in the language is there, and only the download queue keeps it out. */
  queueKeepsOut?: true;
  /** The release that replaces the file, or null (`no_language_release`). */
  candidate: LanguageCandidate | null;
  /** The candidate's opaque key (a hash of its indexer and guid; the guid never leaves the server). */
  candidateKey: string | null;
  verdict: 'ok' | 'no_language_release';
  /** How many releases name the wanted language at all, in any state (the guide says when only staff could pick one). */
  languageReleases: number;
  digest: string;
}

/** The Language Replace applies: a Wrong language Fix with a wanted language and both of its remedies on. */
export function languagePlanApplies(input: {
  reason?: string;
  wantedLanguage?: string;
  remedies: Pick<RepairGuideRemedies, 'language_check' | 'language_search'>;
}): boolean {
  return (
    (input.reason === undefined || input.reason === 'wrong_language') &&
    typeof input.wantedLanguage === 'string' &&
    input.wantedLanguage.trim() !== '' &&
    input.remedies.language_check &&
    input.remedies.language_search
  );
}

/**
 * D-08 rule 4, pure: the replacement in the wanted language, in the *arr's order. `allowed` holds the keys of the
 * Release Pick rows with no hard refusal (a row the classification dropped, or one with a hard reason, is never taken).
 */
export function pickLanguageRelease(input: {
  releases: readonly ArrRelease[];
  allowed: ReadonlySet<string>;
  wanted: string;
  current: CurrentFileIdentity | null;
  /** Sonarr: the release holds exactly this one episode. */
  single?: (release: ArrRelease) => boolean;
}): ArrRelease | null {
  for (const release of input.releases) {
    if (!input.allowed.has(releaseKey(release))) continue;
    if (input.single && !input.single(release)) continue;
    if (!release.downloadAllowed || release.indexerId === null) continue;
    if (!wouldTakeWithoutFile(release)) continue;
    if (!releaseHasLanguage(release, input.wanted)) continue;
    if (input.current && sameReleaseBasis(input.current, release) !== null) continue;
    if (input.current && sameGroupAndQuality(input.current, release)) continue;
    return release;
  }
  return null;
}

/** The release as the *arr would judge it with nothing in its download queue. */
function besideQueue(release: ArrRelease): ArrRelease {
  const rejections = release.rejections.filter((r) => !isQueueRejection(r));
  return { ...release, rejections, approved: release.approved || (release.rejections.length > 0 && rejections.length === 0) };
}

const sameText = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').trim() !== '' && (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();

/**
 * DESIGN-055 P6 decision 13 — another post of the file's own release: the same release group at the same quality. The
 * file lacks the language, so that group's release of this episode at this quality most likely does too, whatever its
 * name claims (live 2026-10-13: JUJUTSU KAISEN S02E06's file, OLYMPUS WEBDL-2160p with Portuguese and Japanese only, and
 * OLYMPUS's "MULTi" WEBDL-2160p post, which Sonarr reads as eight languages, English among them).
 */
export function sameGroupAndQuality(current: CurrentFileIdentity, release: ArrRelease): boolean {
  return sameText(current.releaseGroup, release.releaseGroup) && sameText(current.qualityName, release.qualityName);
}

/** The plan and, for the run only, the candidate's own release (with its guid). Never sent to a client. */
export interface LanguagePlanRead {
  plan: LanguagePlan;
  release: ArrRelease | null;
  /** The release cache key the list lives under (forgotten after a grab). */
  listKey: string;
  /** The episode's season, from Sonarr (empty for a movie). */
  episodeSeasons: EpisodeSeasons;
  /** The show's live episode list (empty for a movie). */
  children: MediaChildTarget[];
}

export interface PlanLanguageInput extends PlanFixInput {
  wantedLanguage: string;
  /** What an earlier reading of the queue for the same Fix saw. */
  known?: QueuedCopies;
}

/** Throws the guide's refusals: the language is in the file, or the scope is a season. */
async function refuseByAudio(input: PlanLanguageInput, kind: 'sonarr' | 'radarr', wanted: string): Promise<void> {
  const resolved = resolveFixTarget(kind, {
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });
  const audio = await readFileAudio({
    db: input.db,
    arr: input.arr,
    mediaItemId: input.mediaItemId,
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });
  if (languageVerdict(audio, wanted) === 'present') {
    throw new FixRefusedError(
      'language_present',
      `${audioLanguageName(wanted)} audio is already in this file, so nothing was removed. Pick that track in Plex instead.`,
    );
  }
  if (resolved.scope === 'season') {
    const lacking = audio.files.filter((f) => !f.codes.includes(wanted)).map((f) => f.label ?? 'one episode');
    throw new FixRefusedError(
      'language_by_episode',
      lacking.length > 0
        ? `${lacking.join(', ')} ${lacking.length === 1 ? 'has' : 'have'} no ${audioLanguageName(wanted)} audio. Fix ${lacking.length === 1 ? 'that episode' : 'each of those episodes'} on its own, so each one gets a release in ${audioLanguageName(wanted)}.`
        : `Fix the episodes one at a time, so each one gets a release in ${audioLanguageName(wanted)}.`,
    );
  }
}

/**
 * Read the Language Replace plan for one episode or one movie. Throws like the Fix (NotFound, tombstoned), the guide's
 * refusals (`language_present`, `language_by_episode`), and ArrUpstreamError when a read fails (a plan that cannot be
 * read never deletes).
 */
export async function readLanguagePlan(input: PlanLanguageInput): Promise<LanguagePlanRead> {
  const db = resolveDb(input.db);
  const [item] = await db
    .select({ id: mediaItems.id, arrKind: mediaItems.arrKind, arrItemId: mediaItems.arrItemId, deletedFromArrAt: mediaItems.deletedFromArrAt })
    .from(mediaItems)
    .where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (item.deletedFromArrAt !== null) {
    throw new LedgerItemTombstonedError(`Media item ${input.mediaItemId} is tombstoned — nothing to fix in the *arr`);
  }
  if (item.arrKind !== 'sonarr' && item.arrKind !== 'radarr') {
    throw new FixRefusedError('language_by_episode', 'A language replacement covers shows and movies only.');
  }
  const wanted = canonicalLanguageCode(input.wantedLanguage);
  await refuseByAudio(input, item.arrKind, wanted);

  const resolved = await readReleasePickTarget({
    db: input.db,
    arr: input.arr,
    mediaItemId: item.id,
    scope: input.scope,
    targetChildId: input.targetChildId,
  });
  const target: ReleasePickTarget = resolved.target;

  let file: FileRecord | null = null;
  let grab: PlanGrab | null = null;
  let grabState: FileGrab['state'] | undefined;
  let packKept: PlanEpisode[] = [];
  let packQueued: string[] = [];
  let packStuck: PackStuck[] = [];
  let current: CurrentFileIdentity | null = null;
  let children: MediaChildTarget[] = [];
  if (target.kind === 'sonarr') {
    const sonarr = input.arr.read.sonarr;
    const [episodes, history] = await Promise.all([
      listMediaChildren({ db: input.db, arr: input.arr, mediaItemId: item.id }),
      guardArrCall(`sonarr GET /history/series?seriesId=${target.seriesId}`, () => sonarr.getSeriesReleaseHistory(target.seriesId)),
    ]);
    children = episodes;
    const child = children.find((c) => c.arrChildId === target.episodeId);
    if (child?.episodeFileId) {
      const files = await guardArrCall(`sonarr GET /episodefile?seriesId=${target.seriesId}`, () =>
        sonarr.listEpisodeFileReleases(target.seriesId),
      );
      file = files.find((f) => f.id === child.episodeFileId) ?? null;
    }
    const latest = latestGrabsByEpisode(history);
    const onDisk = children.filter((c) => c.hasFile).map((c) => c.arrChildId);
    // DESIGN-005 D-15 (OP1559): only the download the current file came from, and not twice. With none to mark the file is
    // still replaced (rule 3's exception): it was measured to lack the language, and a named release takes its place.
    const own = fileGrab(history, { episodeId: target.episodeId, fileId: child?.episodeFileId ?? null });
    grabState = own.state;
    const cost = own.state === 'known' ? packCost(grabsBehindFiles(history, latest, children), onDisk, target.episodeId) : [];
    if (own.state === 'known' && cost.length === 0) {
      const { grabId, sourceTitle, releaseSource, downloadId } = own.grab;
      if (downloadId) {
        const { coming, stuck } = restOfDownload(await readQueuedCopies(input.arr, target.seriesId, input.known), downloadId, [target.episodeId], children);
        packQueued = queuedLabels(coming, children);
        packStuck = stuck;
      }
      if (packQueued.length === 0) grab = { grabId, sourceTitle, releaseSource, downloadId };
    } else if (cost.length > 0) {
      packKept = cost.map((id) => ({ episodeId: id, label: children.find((c) => c.arrChildId === id)?.label ?? `Episode ${id}` }));
    }
    if (file) current = fileIdentity(file, history);
  } else {
    const radarr = input.arr.read.radarr;
    const [grabs, files, history] = await Promise.all([
      guardArrCall(`radarr GET /history/movie?movieId=${target.movieId}&eventType=grabbed`, () => radarr.getMovieGrabHistory(target.movieId)),
      guardArrCall(`radarr GET /moviefile?movieId=${target.movieId}`, () => radarr.listMovieFiles(target.movieId)),
      guardArrCall(`radarr GET /history/movie?movieId=${target.movieId}`, () => radarr.getMovieReleaseHistory(target.movieId)),
    ]);
    const newest = grabs.slice().sort((a, b) => b.date.localeCompare(a.date))[0];
    if (newest) {
      grab = {
        grabId: newest.id,
        sourceTitle: newest.sourceTitle ?? null,
        releaseSource: typeof newest.data?.releaseSource === 'string' ? newest.data.releaseSource : null,
      };
    }
    file = files[0] ?? null;
    if (file) current = fileIdentity(file, history);
  }

  // D-25: with the *arr's own Redownload Failed on, a mark would start a blind search beside the language grab.
  let redownloadKept = false;
  if (grab) {
    const config = await guardArrCall(`${target.kind} GET /config/downloadclient`, () =>
      input.arr.read[target.kind].getDownloadClientConfig(),
    );
    if (arrSearchesAfterMarkFailed(config, { data: { releaseSource: grab.releaseSource } })) {
      grab = null;
      redownloadKept = true;
    }
  }
  // Nothing is blocked, so no other episode loses anything.
  if (!grab) packStuck = [];

  const read =
    target.kind === 'radarr'
      ? () => guardArrCall(`radarr GET /release?movieId=${target.movieId}`, () => input.arr.read.radarr.listMovieReleases(target.movieId))
      : () =>
          guardArrCall(`sonarr GET /release?seriesId=${target.seriesId}&seasonNumber=${target.seasonNumber}`, () =>
            input.arr.read.sonarr.listSeasonReleases(target.seriesId, target.seasonNumber),
          );
  const { releases } = await readReleaseListCached({
    key: releaseListKey(target),
    read,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    now: input.now,
  });
  const allowedIn = (list: readonly ArrRelease[]): ReadonlySet<string> => {
    const allowed = new Set<string>();
    for (const row of classifyReleases(list, target).rows) {
      if (row.reasons.some((r) => r.class === 'hard')) continue;
      // A person can inspect an ambiguous named TV release in the Release Pick, but this automatic replacement cannot
      // prove that story belongs to its episode (Ben 10's approved Lucky Girl post on the 2016 Animo Farm slot).
      // Silent names still use the existing parsed episode, language, quality and Same Release guards.
      if (target.kind === 'sonarr' && row.evidence?.verdict === 'ambiguous') continue;
      for (const key of row.keys) allowed.add(key);
    }
    return allowed;
  };
  const single =
    target.kind === 'sonarr'
      ? (r: ArrRelease) =>
          !r.fullSeason &&
          r.seasonNumber === target.seasonNumber &&
          r.episodeNumbers.length === 1 &&
          r.episodeNumbers[0] === target.episodeNumber
      : undefined;
  const pick = (list: readonly ArrRelease[]) => pickLanguageRelease({ releases: list, allowed: allowedIn(list), wanted, current, single });
  const release = pick(releases);
  if (release) await refuseStuckForOthers(input.db, item.id, packStuck);
  const queueKeepsOut = !release && packQueued.length > 0 && pick(releases.map(besideQueue)) !== null;
  const languageReleases = releases.filter(
    (r) =>
      releaseHasLanguage(r, wanted) &&
      (target.kind === 'radarr' ||
        (r.seasonNumber === target.seasonNumber && (r.fullSeason || r.episodeNumbers.includes(target.episodeNumber)))),
  ).length;

  const candidateKey = release ? releaseKey(release) : null;
  const plan: LanguagePlan = {
    kind: 'language',
    scope: target.kind === 'radarr' ? 'item' : 'episode',
    targetLabel: target.kind === 'radarr' ? null : target.label,
    wanted: { code: wanted, name: audioLanguageName(wanted) },
    file: file ? planFile(file) : null,
    grab,
    ...(grabState ? { grabState } : {}),
    packKept,
    redownloadKept,
    ...(packQueued.length > 0 ? { packQueued } : {}),
    ...(packStuck.length > 0 ? { packStuck } : {}),
    ...(queueKeepsOut ? { queueKeepsOut } : {}),
    candidate: release ? { ...planRelease(release), languages: release.languages } : null,
    candidateKey,
    verdict: release ? 'ok' : 'no_language_release',
    languageReleases,
    digest: planDigest({
      kind: 'language',
      wanted,
      fileId: file?.id ?? null,
      grabId: grab?.grabId ?? null,
      redownloadKept,
      candidateKey,
      ...stuckDigest(packStuck),
    }),
  };
  const episodeSeasons = new Map(target.kind === 'sonarr' ? [[target.episodeId, target.seasonNumber]] : []);
  return { plan, release, listKey: releaseListKey(target), episodeSeasons, children };
}

/**
 * DESIGN-055 D-01, D-08, D-09 — the guide's preview (`fix.preview`): the Language Replace for a Wrong language Fix with a
 * wanted language while its remedies are on (after the same early refusals as previewFix: the budget, an open Fix),
 * else the guarded Fix's own plan.
 */
export async function previewRepairPlan(
  input: Omit<PlanFixInput, 'requesterId'> & { requesterId: string; wantedLanguage?: string; reason?: FixReason },
): Promise<FixPlan | null> {
  if (
    (input.reason !== undefined && input.reason !== 'wrong_language') ||
    !languagePlanApplies({ wantedLanguage: input.wantedLanguage, remedies: input.remedies })
  ) return previewFix(input);
  const db = resolveDb(input.db);
  const [item] = await db.select({ id: mediaItems.id, arrKind: mediaItems.arrKind, arrItemId: mediaItems.arrItemId }).from(mediaItems).where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (item.arrKind !== 'sonarr' && item.arrKind !== 'radarr') return previewFix(input);
  const resolved = resolveFixTarget(item.arrKind, {
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });
  await assertNoCopyOnItsWay(input.arr, {
    arrKind: item.arrKind,
    arrItemId: item.arrItemId,
    scope: resolved.scope,
    episodeId: resolved.targetChildId,
  });
  await assertFixAllowed({
    db: input.db,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: item.id,
    scope: resolved.scope,
    targetArrChildId: resolved.targetChildId,
    seasonNumber: resolved.seasonNumber,
    arr: input.arr,
    arrItemId: item.arrItemId,
  });
  return (await readLanguagePlan({ ...input, wantedLanguage: input.wantedLanguage! })).plan;
}
