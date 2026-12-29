// ADR-109 C-05 / DESIGN-055 D-07 (PLAN-077 P2, issue #597 Part 1) — queue-aware Force Search. Before it searches for a
// missing episode or movie, Force Search reads the *arr's queue for that target:
//
//   | queue state for the target            | what Force Search does                                   |
//   |---------------------------------------|----------------------------------------------------------|
//   | nothing                               | searches, as today                                       |
//   | downloading, queued, held, importing  | nothing ("already on its way")                           |
//   | finished, import blocked or pending   | the Import Check (T-306): import it, offer "Import this  |
//   |                                       | download onto...", remove a defect and search, or staff  |
//   | download failed                       | removes it with blocklist (skipRedownload) and searches  |
//
// Behind the `import_check` remedy of `repair_guide_remedies` (off ⇒ today's search-only path). The plan is read-only
// (`planForceSearch`, no budget) and carries a digest; an import or a removal runs only with the digest of the plan the
// person saw, re-planned just before acting (FixPlanChangedError when it changed). A caller without a digest gets the
// search or "on its way"; anything else is refused with the guide's words. An import is one Repair Request
// (`import_download`), a removal one search event: each press costs one unit of the shared hourly budget.
import { createHash } from 'node:crypto';
import { mediaItems, type DbClient } from '@hnet/db';
import { ArrError, redactSecrets, type RadarrQueueRecord, type SonarrEpisode, type SonarrQueueRecord } from '@hnet/arr';
import { eq } from 'drizzle-orm';
import { type ArrClientBundle } from './arr-clients';
import { resolveDb } from './db-client';
import { ArrUpstreamError, FixPlanChangedError, FixRefusedError, LedgerItemTombstonedError, NotFoundError } from './errors';
import { resolveSearchTarget, type SearchScope } from './action-scope';
import { consoleDomainLogger } from './domain-logger';
import { episodeLabel, hasAired } from './media-children';
import { getRepairGuideRemedies } from './repair-guide-settings';
import { createRepairRequest, recordRepairTransition } from './repair-requests';
import { leadQueueState, queueRecordState, QUEUE_STATE_ORDER, type QueueRecordState } from './queue-state';
import {
  findOwnedSonarrImport,
  planOwnedSonarrImport,
  runOwnedSonarrImport,
  type OwnedSonarrImportInput,
  type OwnedSonarrImportPlan,
} from './owned-sonarr-import';
import { appendFixActions, fixesFreedByRemoval, openFixWaitsFor, type EpisodeSeasons } from './fix-requests';
import {
  checkRadarrImport,
  checkSonarrImport,
  checkSonarrImportOnto,
  queueTexts,
  type ImportCheckFileSummary,
  type ImportCheckReason,
  type ImportCheckTitle,
  type ImportCheckVerdict,
  type RadarrImportCheck,
  type SonarrImportCheck,
  type SonarrImportCheckInput,
} from './import-check';

export { queueRecordState };

/** What a Force Search press will do (D-07 table). */
export type ForceSearchPlanState =
  /** Nothing queued (or the remedy is off): search, as today. */
  | 'search'
  /** Something is downloading, queued, held by a delay profile or being imported: nothing to do. */
  | 'on_its_way'
  /** A copy was found, but its download is paused or stalled: nothing is written, staff can get it going (OP1559). */
  | 'stopped'
  /** A finished download passes the Import Check: import it. */
  | 'import'
  /** The download's title names another episode: the person may import it onto that one (or the grab's own target). */
  | 'import_onto'
  /** A failed download, or a release defect: remove it with blocklist and search once. */
  | 'remove_and_search'
  /** An open request's episode has its file now (Sonarr's queue may still list the finished download): nothing to do. */
  | 'has_file'
  /** Nothing the guide can do safely (a packed download, a title that does not match, anything else): staff. */
  | 'staff';

/** The queue's download for the target, as the guide shows it. */
export interface ForceSearchDownload {
  downloadId: string | null;
  title: string | null;
  /** The download client status (`queued`, `downloading`, `completed`, `delay`, ...). */
  status: string | null;
  /** The *arr's tracked state (`downloading`, `importBlocked`, `importPending`, `failed`, ...). */
  trackedState: string | null;
  /** 0..1 when the size is known. */
  progress: number | null;
  timeLeft: string | null;
  /** The *arr's own messages on the record (statusMessages and errorMessage). */
  messages: string[];
}

/** The Import Check as the guide shows it (no file paths, no command body). */
export interface ForceSearchCheck {
  verdict: ImportCheckVerdict;
  reason: ImportCheckReason;
  detail: string | null;
  file: ImportCheckFileSummary | null;
  title: ImportCheckTitle | null;
}

/** One episode "Import this download onto..." may choose (D-07 rule 4). */
export interface ForceSearchOntoChoice {
  episodeId: number;
  label: string;
  /** The episode Title Evidence names (preselected). */
  suggested: boolean;
  /** The grab's own target (the episode Force Search was pressed on). */
  grabTarget: boolean;
}

/**
 * DESIGN-055 D-01 preview contract — a file the import replaces. The *arr imports an upgrade over the file on disk and
 * deletes the old one (no recycle bin), so the guide shows it as gone afterwards, to be ticked.
 */
export interface ForceSearchReplacedFile {
  /** The episode (Sonarr) or movie (Radarr) whose file is replaced. */
  targetId: number;
  label: string;
  fileName: string | null;
  sizeBytes: number | null;
  qualityName: string | null;
}

export interface ForceSearchPlan {
  /** False when the remedy is off or the target is not one episode or one movie: today's search-only Force Search. */
  queueAware: boolean;
  state: ForceSearchPlanState;
  targetLabel: string | null;
  download: ForceSearchDownload | null;
  check: ForceSearchCheck | null;
  ontoChoices: ForceSearchOntoChoice[];
  /** `import`: the files on disk the import replaces (empty when the target is missing). */
  replaces: ForceSearchReplacedFile[];
  /** `remove_and_search`: `failed` or `defect`. */
  removeWhy: 'failed' | 'defect' | null;
  /** A stable digest of what the press will DO; the confirm sends it back. */
  digest: string;
  /** The owned download still needs Sonarr's authoritative check against its intended targets; not an approval. */
  needsTargetCheck?: boolean;
  /** Whole-file coverage from the existing request and exact grab history, separate from the raw Import Check. */
  intendedImportTargetIds?: number[];
  /** An open request is being observed; this plan grants no new import or search and reveals no parent identity. */
  activeRequest?: boolean;
  /** Staff only because an open Fix waits for another episode in this download; the asked one has none (OP1572). */
  otherRepair?: boolean;
}

export interface ForceSearchPlanInput {
  db?: DbClient;
  arr: ArrClientBundle;
  mediaItemId: string;
  scope?: SearchScope;
  targetChildId?: number;
  seasonNumber?: number;
  /** Read-only previews only (the in-cluster tool): plan as if the remedy were on, whatever the switch says. */
  importCheckOn?: boolean;
  /** Authenticated server context only. Omitted previews never infer staff authority. */
  requesterId?: string;
  requesterIsAdmin?: boolean;
}

/** The plan plus what executing it needs (never sent to a client). */
interface InternalPlan extends ForceSearchPlan {
  kind: 'sonarr' | 'radarr';
  mediaItemId: string;
  arrItemId: number;
  seasonNumber: number | null;
  targetChildId: number | null;
  /** The first queue record of the download (a removal goes through it). */
  queueItemId: number | null;
  sonarrCheck: SonarrImportCheck | null;
  sonarrCheckInput: SonarrImportCheckInput | null;
  radarrCheck: RadarrImportCheck | null;
  /** A removal: the other episodes the download holds in the queue. */
  alongside?: QueuedEpisode[];
  ownedImport: { input: OwnedSonarrImportInput; plan: OwnedSonarrImportPlan } | null;
}

type QueueRecord = SonarrQueueRecord | RadarrQueueRecord;

function planDigest(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

function downloadSummary(records: QueueRecord[]): ForceSearchDownload {
  const r = records[0]!;
  const size = r.size ?? null;
  const left = r.sizeleft ?? null;
  return {
    downloadId: r.downloadId ?? null,
    title: r.title ? redactSecrets(r.title) : null,
    status: r.status ?? null,
    trackedState: r.trackedDownloadState ?? null,
    progress: size !== null && size > 0 && left !== null ? Math.max(0, Math.min(1, (size - left) / size)) : null,
    timeLeft: r.timeleft ?? null,
    // Cleaned here, where people read them: the Import Check matches on the texts as they came.
    messages: queueTexts(records).filter((m, i, all) => all.indexOf(m) === i && m !== r.title).map((m) => redactSecrets(m)),
  };
}

/** Group a target's queue records by download, newest grab first; the D-07 priority picks one. */
function pickDownload(records: QueueRecord[]): { state: QueueRecordState; records: QueueRecord[] } | null {
  if (records.length === 0) return null;
  const byDownload = new Map<string, QueueRecord[]>();
  for (const r of records) {
    const key = r.downloadId ?? `queue-${r.id}`;
    byDownload.set(key, [...(byDownload.get(key) ?? []), r]);
  }
  const groups = [...byDownload.values()].map((rs) => ({
    records: rs,
    state: leadQueueState(rs)!,
    added: Math.max(...rs.map((r) => Date.parse(r.added ?? '') || 0)),
  }));
  // Within a state, the newest grab.
  groups.sort((a, b) => QUEUE_STATE_ORDER.indexOf(a.state) - QUEUE_STATE_ORDER.indexOf(b.state) || b.added - a.added);
  return groups[0]!;
}

const publicCheck = (c: SonarrImportCheck | RadarrImportCheck): ForceSearchCheck => ({
  verdict: c.verdict,
  reason: c.reason,
  detail: c.detail === null ? null : redactSecrets(c.detail),
  file: c.file,
  title: c.title,
});

/** What the person sees, with the internals dropped. */
export function publicPlan(plan: ForceSearchPlan): ForceSearchPlan {
  return {
    queueAware: plan.queueAware,
    state: plan.state,
    targetLabel: plan.targetLabel,
    download: plan.download,
    check: plan.check,
    ontoChoices: plan.ontoChoices,
    replaces: plan.replaces,
    removeWhy: plan.removeWhy,
    digest: plan.digest,
    ...(plan.needsTargetCheck !== undefined ? { needsTargetCheck: plan.needsTargetCheck } : {}),
    ...(plan.intendedImportTargetIds
      ? { intendedImportTargetIds: plan.intendedImportTargetIds }
      : {}),
    ...(plan.activeRequest ? { activeRequest: true } : {}),
    ...(plan.otherRepair ? { otherRepair: true } : {}),
  };
}

/**
 * What an owned download's plan shows. One still in the download client goes by the queue. A finished one is Sonarr's
 * to add when nothing is wrong with it and Sonarr has it on exactly the episodes it was grabbed for; otherwise the owned
 * import is offered, as when Sonarr has it on another episode.
 */
function ownedPlanState(
  plan: OwnedSonarrImportPlan,
  records: readonly SonarrQueueRecord[],
  lead: QueueRecordState | null,
): ForceSearchPlanState {
  if (plan.state === 'observe') return 'on_its_way';
  if (plan.state === 'waiting') return lead === 'on_its_way' || lead === 'stopped' ? lead : 'staff';
  const targets = new Set(plan.targetEpisodeIds);
  const queued = new Set(records.map((r) => r.episodeId));
  const onItsOwn = queued.size === targets.size && [...targets].every((id) => queued.has(id));
  return lead === 'on_its_way' && onItsOwn ? 'on_its_way' : 'import';
}

async function guarded<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ArrError) {
      throw new ArrUpstreamError(`${what}: ${err instanceof Error ? err.message : 'failed'}`, { cause: err });
    }
    throw err;
  }
}

async function buildPlan(input: ForceSearchPlanInput): Promise<InternalPlan> {
  const db = resolveDb(input.db);
  const [item] = await db
    .select({
      id: mediaItems.id,
      arrKind: mediaItems.arrKind,
      arrItemId: mediaItems.arrItemId,
      title: mediaItems.title,
      deletedFromArrAt: mediaItems.deletedFromArrAt,
    })
    .from(mediaItems)
    .where(eq(mediaItems.id, input.mediaItemId));
  if (!item) throw new NotFoundError(`Media item ${input.mediaItemId} not found`);
  if (item.deletedFromArrAt !== null) {
    throw new LedgerItemTombstonedError(`Media item ${input.mediaItemId} is tombstoned — nothing to search in the *arr`);
  }
  const { scope, targetChildId } = resolveSearchTarget(item.arrKind, {
    scope: input.scope,
    targetChildId: input.targetChildId,
    seasonNumber: input.seasonNumber,
  });
  const plain: InternalPlan = {
    queueAware: false,
    state: 'search',
    targetLabel: null,
    download: null,
    check: null,
    ontoChoices: [],
    replaces: [],
    removeWhy: null,
    digest: '',
    kind: item.arrKind === 'radarr' ? 'radarr' : 'sonarr',
    mediaItemId: item.id,
    arrItemId: item.arrItemId,
    seasonNumber: null,
    targetChildId,
    queueItemId: null,
    sonarrCheck: null,
    sonarrCheckInput: null,
    radarrCheck: null,
    ownedImport: null,
  };
  const remedies = await getRepairGuideRemedies(db);
  const importCheckOn = input.importCheckOn ?? remedies.import_check;
  if (!queueAwareEligible({ arrKind: item.arrKind, scope, targetChildId, importCheckOn })) {
    return finish(plain);
  }

  if (item.arrKind === 'radarr') {
    const queue = await guarded('queue read', () => input.arr.read.radarr.getQueue(item.arrItemId));
    const plan: InternalPlan = { ...plain, queueAware: true, targetLabel: item.title };
    const picked = pickDownload(queue.filter((r) => r.movieId === item.arrItemId));
    if (!picked) return finish(plan);
    plan.download = downloadSummary(picked.records);
    plan.queueItemId = picked.records[0]!.id;
    if (picked.state === 'on_its_way' || picked.state === 'stopped') return finish({ ...plan, state: picked.state });
    if (picked.state === 'failed') return finish({ ...plan, state: 'remove_and_search', removeWhy: 'failed' });
    const downloadId = picked.records[0]!.downloadId;
    if (!downloadId) return finish({ ...plan, state: 'staff' });
    const [candidates, movie] = await guarded('manual import read', () =>
      Promise.all([input.arr.read.radarr.getManualImport(downloadId), input.arr.read.radarr.getMovieById(item.arrItemId)]),
    );
    const check = checkRadarrImport({
      downloadId,
      movie: {
        id: movie.id,
        title: movie.title,
        originalTitle: movie.originalTitle ?? null,
        alternateTitles: movie.alternateTitles ?? [],
        year: movie.year ?? null,
      },
      releaseTitle: picked.records[0]!.title ?? null,
      queueMessages: queueTexts(picked.records),
      candidates,
    });
    plan.radarrCheck = check;
    plan.check = publicCheck(check);
    if (check.verdict === 'importable' && movie.hasFile) {
      const files = await guarded('movie file read', () => input.arr.read.radarr.listMovieFiles(item.arrItemId));
      plan.replaces = files.map((f) => ({
        targetId: movie.id,
        label: item.title,
        fileName: f.relativePath ?? null,
        sizeBytes: f.size ?? null,
        qualityName: f.quality?.quality?.name ?? null,
      }));
    }
    return finish({ ...plan, ...stateFor(check) });
  }

  // Sonarr: one episode.
  const seriesId = item.arrItemId;
  const [queue, episodes] = await guarded('queue read', () =>
    Promise.all([input.arr.read.sonarr.getQueue(seriesId), input.arr.read.sonarr.listEpisodes(seriesId)]),
  );
  const target = episodes.find((e) => e.id === targetChildId);
  if (!target) throw new NotFoundError(`sonarr episode ${targetChildId} not found on live item ${seriesId}`);
  const label = (id: number): string => {
    const e = episodes.find((x) => x.id === id);
    return e ? episodeLabel(e.seasonNumber, e.episodeNumber, e.title) : `Episode ${id}`;
  };
  const plan: InternalPlan = {
    ...plain,
    queueAware: true,
    targetLabel: label(target.id),
    seasonNumber: target.seasonNumber,
  };
  // A numbered override's native queue can point elsewhere. Discover its existing owner from server context and
  // exact grab history before filtering by the queue's parsed episode ID. No client chooses a parent or its targets.
  if (input.requesterId !== undefined) {
    const requesterId = input.requesterId;
    const ownedInput = await guarded('owned import read', () =>
      findOwnedSonarrImport({
        db: input.db,
        arr: input.arr,
        mediaItemId: item.id,
        targetEpisodeId: target.id,
        actor: { kind: 'user', userId: requesterId, isAdmin: input.requesterIsAdmin === true },
      }),
    );
    if (ownedInput) {
      if ('state' in ownedInput) {
        const records = ownedInput.downloadId !== null
          ? queue.filter((r) => r.downloadId === ownedInput.downloadId)
          : queue.filter((r) => r.episodeId === target.id);
        return finish({
          ...plan,
          state: ownedInput.state === 'waiting' ? 'on_its_way' : ownedInput.state,
          activeRequest: true,
          download: records.length ? downloadSummary(records) : null,
        });
      }
      const records = queue.filter((r) => r.downloadId === ownedInput.downloadId);
      const lead = leadQueueState(records);
      // Where the open request stands when its own download decides nothing: the episode has its file, or whatever else
      // the queue holds for it. Read-only: no check and no owned import go with it, so a press only answers (OP1559).
      const standing = (): InternalPlan => {
        if (target.hasFile) return finish({ ...plan, state: 'has_file', activeRequest: true });
        const best = pickDownload(
          queue.filter((r) => r.episodeId === target.id || r.downloadId === ownedInput.downloadId),
        );
        return finish({
          ...plan,
          state: best?.state === 'on_its_way' || best?.state === 'stopped' ? best.state : 'staff',
          activeRequest: true,
          download: best ? downloadSummary(best.records) : null,
        });
      };
      let ownedPlan: OwnedSonarrImportPlan;
      try {
        ownedPlan = await guarded('owned import plan', () => planOwnedSonarrImport(ownedInput));
      } catch (err) {
        // Not a failed read: the import is refused because the file is in, or its download moves on, left or failed. A
        // finished download that is stuck keeps the guard's own words.
        if (err instanceof FixRefusedError && (target.hasFile || lead !== 'stuck')) return standing();
        throw err;
      }
      const state = ownedPlanState(ownedPlan, records, lead);
      if (state === 'staff' || (ownedPlan.state === 'observe' && target.hasFile)) return standing();
      return finish({
        ...plan,
        state,
        download: records.length ? downloadSummary(records) : null,
        check: ownedPlan.check ? publicCheck(ownedPlan.check) : null,
        sonarrCheck: ownedPlan.check,
        needsTargetCheck: ownedPlan.state === 'reevaluate',
        intendedImportTargetIds: ownedPlan.targetEpisodeIds,
        ownedImport: { input: ownedInput, plan: ownedPlan },
      });
    }
  }
  const picked = pickDownload(queue.filter((r) => r.episodeId === target.id));
  if (!picked) return finish(plan);
  plan.download = downloadSummary(picked.records);
  plan.queueItemId = picked.records[0]!.id;
  if (picked.state === 'on_its_way' || picked.state === 'stopped') return finish({ ...plan, state: picked.state });
  const downloadId = picked.records[0]!.downloadId;
  // Every record of the download (a pack tracks other episodes too): the queue's own mapping.
  const downloadRecords = queue.filter((r) => (downloadId ? r.downloadId === downloadId : r.id === picked.records[0]!.id));
  // A removal takes the whole download, and the one search after it looks for the asked episode only. An import takes one
  // file and leaves the rest of the download where it is. When an open Fix still waits for an episode that either would
  // touch, staff decide (DESIGN-055 D-07, OP1571, OP1572).
  const seasons: EpisodeSeasons = new Map(episodes.map((e) => [e.id, e.seasonNumber]));
  const act = async (next: InternalPlan, fileEpisodeIds: readonly number[]): Promise<InternalPlan> => {
    const records = next.state === 'remove_and_search' ? downloadRecords : [];
    const waits = (episodes: Parameters<typeof openFixWaitsFor>[0]['episodes']) =>
      openFixWaitsFor({
        db: input.db, mediaItemId: item.id, askedEpisodeId: target.id, seasons, episodes,
        removing: next.state === 'remove_and_search' ? downloadId : null,
      });
    if (next.state === 'remove_and_search') next.alongside = queuedBeside(downloadRecords, episodes, target.id);
    const held = await waits([
      ...records.map((r) => ({ episodeId: r.episodeId ?? null, seasonNumber: seasons.get(r.episodeId ?? 0) ?? r.seasonNumber ?? null })),
      ...fileEpisodeIds.map((episodeId) => ({ episodeId, seasonNumber: seasons.get(episodeId) ?? null })),
    ]);
    if (!held) return finish(next);
    // A season Fix can cover the asked episode too: then the repair that is open is this one's.
    const own = await waits([{ episodeId: target.id, seasonNumber: target.seasonNumber }]);
    return finish({ ...next, state: 'staff', removeWhy: null, ontoChoices: [], replaces: [], ...(own ? { activeRequest: true } : { otherRepair: true }) });
  };
  if (picked.state === 'failed') return act({ ...plan, state: 'remove_and_search', removeWhy: 'failed' }, []);
  if (!downloadId) return finish({ ...plan, state: 'staff' });
  const [candidates, series] = await guarded('manual import read', () =>
    Promise.all([input.arr.read.sonarr.getManualImport(downloadId), input.arr.read.sonarr.getSeriesById(seriesId)]),
  );
  const checkInput: SonarrImportCheckInput = {
    downloadId,
    seriesId,
    seriesYear: series.year ?? null,
    targetEpisodeIds: [target.id],
    mode: 'target',
    recordEpisodeIds: [...new Set(downloadRecords.map((r) => r.episodeId).filter((id): id is number => id != null))],
    releaseTitle: picked.records[0]!.title ?? null,
    queueMessages: queueTexts(downloadRecords),
    candidates,
    episodes: episodes.map((e) => ({
      id: e.id,
      seasonNumber: e.seasonNumber,
      episodeNumber: e.episodeNumber,
      title: e.title,
    })),
  };
  const check = checkSonarrImport(checkInput);
  plan.sonarrCheck = check;
  plan.sonarrCheckInput = checkInput;
  plan.check = publicCheck(check);
  if (check.verdict === 'importable') {
    const landing = episodes.filter((e) => (check.file?.targetIds ?? []).includes(e.id) && e.hasFile);
    if (landing.length > 0) {
      const files = await guarded('episode file read', () => input.arr.read.sonarr.listEpisodeFileReleases(seriesId));
      plan.replaces = landing.map((e) => {
        const f = files.find((x) => x.id === e.episodeFileId);
        return {
          targetId: e.id,
          label: label(e.id),
          fileName: f?.relativePath ?? null,
          sizeBytes: f?.size ?? null,
          qualityName: f?.quality?.quality?.name ?? null,
        };
      });
    }
  }
  const next = stateFor(check);
  // The episodes the check settled on for the one file, and those of every file, as Sonarr maps them.
  const checkedIds = check.file?.targetIds ?? [];
  const everyFileIds = candidates.flatMap((c) => (c.episodes ?? []).map((e) => e.id));
  if (check.verdict === 'title_mismatch' && check.reason === 'title_disagrees') {
    // D-07 rule 4: "Import this download onto..." the episode the title names (when it has no file), or the grab's own
    // target. Anything else is for staff.
    const suggested = check.title?.bestEpisodeId ?? null;
    const choices: ForceSearchOntoChoice[] = [];
    const named = suggested !== null ? episodes.find((e) => e.id === suggested) : undefined;
    if (named && !named.hasFile) {
      choices.push({ episodeId: named.id, label: label(named.id), suggested: true, grabTarget: false });
    }
    if (!target.hasFile) choices.push({ episodeId: target.id, label: label(target.id), suggested: false, grabTarget: true });
    if (choices.length > 0) {
      return act({ ...plan, state: 'import_onto', ontoChoices: choices }, [...checkedIds, ...choices.map((c) => c.episodeId)]);
    }
  }
  return next.state === 'staff' ? finish({ ...plan, ...next }) : act({ ...plan, ...next }, next.state === 'import' ? checkedIds : [...checkedIds, ...everyFileIds]);
}

type QueuedEpisode = Parameters<typeof fixesFreedByRemoval>[0]['episodes'][number];

/** The other episodes a download's queue records name. `wanted`: monitored and aired, so a missing one can be searched for. */
function queuedBeside(records: readonly SonarrQueueRecord[], episodes: readonly SonarrEpisode[], askedId: number): QueuedEpisode[] {
  const ids = new Set(records.map((r) => r.episodeId));
  return episodes
    .filter((e) => e.id !== askedId && ids.has(e.id))
    .map((e) => ({ episodeId: e.id, seasonNumber: e.seasonNumber, hasFile: e.hasFile, wanted: e.monitored && hasAired({ airDateUtc: e.airDateUtc ?? null }) }));
}

/** The D-07 outcome for an Import Check verdict. */
function stateFor(check: SonarrImportCheck | RadarrImportCheck): Pick<ForceSearchPlan, 'state' | 'removeWhy'> {
  switch (check.verdict) {
    case 'importable':
      return { state: 'import', removeWhy: null };
    case 'release_defect':
      return { state: 'remove_and_search', removeWhy: 'defect' };
    default:
      return { state: 'staff', removeWhy: null };
  }
}

function finish(plan: InternalPlan): InternalPlan {
  const files = plan.sonarrCheck?.files ?? plan.radarrCheck?.files ?? [];
  return {
    ...plan,
    digest: planDigest({
      state: plan.state,
      downloadId: plan.download?.downloadId ?? null,
      queueItemId: plan.state === 'remove_and_search' ? plan.queueItemId : null,
      files: files.map((f) => ({ path: f.path, to: 'episodeIds' in f ? f.episodeIds : f.movieId })),
      onto: plan.ontoChoices.map((c) => c.episodeId),
      replaces: plan.replaces.map((r) => [r.targetId, r.fileName]),
      removeWhy: plan.removeWhy,
      reason: plan.check?.reason ?? null,
      ...(plan.ownedImport ? { ownedImport: plan.ownedImport.plan.digest } : {}),
      ...(plan.activeRequest ? { activeRequest: true } : {}),
      ...(plan.otherRepair ? { otherRepair: true } : {}),
    }),
  };
}

/** DESIGN-055 D-07 — the read-only plan a Force Search press would follow. Costs no budget. */
export async function planForceSearch(input: ForceSearchPlanInput): Promise<ForceSearchPlan> {
  return publicPlan(await buildPlan(input));
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/** What a Force Search press did. */
export type ForceSearchOutcome =
  | 'searched'
  | 'on_its_way'
  | 'stopped'
  /** The ManualImport landed and the target has its file. */
  | 'imported'
  /** The ManualImport was sent and is still running; the sync completes the Repair Request when it lands. */
  | 'importing'
  | 'removed_and_searched';

export interface QueueAwareSearchInput extends ForceSearchPlanInput {
  /** PLAN-077 P7 — the Seerr issue the guide was opened from (kept only when it is open and on this title). */
  seerrIssueId?: number | null;
  requesterId: string;
  requesterIsAdmin?: boolean;
  /** The plan the person confirmed; an import or a removal needs it. */
  confirm?: { digest: string; ontoEpisodeId?: number } | null;
  /** How long to wait for the ManualImport command before answering `importing` (tests shorten it). */
  commandWait?: { timeoutMs: number; intervalMs: number };
}

export interface QueueAwareSearchResult {
  outcome: ForceSearchOutcome;
  eventId: string | null;
  repairRequestId: string | null;
  /** An existing Fix owning this import; never substituted for a Repair Request ID. */
  fixRequestId: string | null;
  targetLabel: string | null;
  commandName: string | null;
  /** On its way or stopped: the download that is already there (OP1559), so a "Search again" can show it. */
  download?: ForceSearchDownload | null;
}

/** The episodes of open Fixes that a removal frees, and searches for again (DESIGN-055 D-07, OP1572). */
export type FreedFix = { fixRequestId: string; episodeIds: number[] };

/** The search half, supplied by search-flow.ts (it records the event and sends the *arr command). */
export type SearchOnce = (opts: {
  queueRemoval?: {
    downloadId: string | null;
    title: string | null;
    why: 'failed' | 'defect';
    alsoSearch?: FreedFix[];
  } | null;
  /** Runs once the search is on record, with that event's id. */
  beforeSearch?: (eventId: string) => Promise<void>;
}) => Promise<{ eventId: string; targetLabel: string | null; commandName: string }>;

/** Whether a press goes through the queue-aware path: the remedy is on and the target is one episode or one movie. */
export function queueAwareEligible(input: {
  arrKind: string;
  scope: SearchScope;
  targetChildId: number | null;
  importCheckOn: boolean;
}): boolean {
  if (!input.importCheckOn) return false;
  return (
    (input.arrKind === 'sonarr' && input.scope === 'episode' && input.targetChildId !== null) ||
    (input.arrKind === 'radarr' && input.scope === 'item')
  );
}

const DEFAULT_COMMAND_WAIT = { timeoutMs: 20_000, intervalMs: 1_000 };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * OP1572 — what the open Fixes that marked this download still wait for. An episode Sonarr has grabbed since its Fix was
 * opened has its new copy, unless that grab failed: a grab shows in the history before it shows in the queue.
 */
async function searchesFreed(input: QueueAwareSearchInput, plan: InternalPlan): Promise<FreedFix[]> {
  const downloadId = plan.download?.downloadId;
  if (plan.kind !== 'sonarr' || !downloadId || !plan.alongside) return [];
  const fixes = await fixesFreedByRemoval({ db: input.db, mediaItemId: plan.mediaItemId, downloadId, episodes: plan.alongside });
  if (fixes.length === 0) return [];
  const history = await guarded('history read', () => input.arr.read.sonarr.getSeriesReleaseHistory(plan.arrItemId));
  const failed = new Set(history.filter((h) => h.eventType === 'downloadFailed').map((h) => h.downloadId));
  return fixes.flatMap(({ fixRequestId, createdAt, episodeIds }) => {
    // Sonarr reports whole seconds.
    const since = Math.floor(createdAt.getTime() / 1000) * 1000;
    const left = episodeIds.filter(
      (id) =>
        !history.some(
          (h) => h.eventType === 'grabbed' && h.episodeId === id && h.downloadId !== downloadId && !(h.downloadId && failed.has(h.downloadId)) && Date.parse(h.date ?? '') >= since,
        ),
    );
    return left.length > 0 ? [{ fixRequestId, episodeIds: left }] : [];
  });
}

/** Sends those searches, one command for each Fix, and records each on its Fix. A failure never fails the press. */
async function searchForFreed(input: QueueAwareSearchInput, downloadId: string | null, eventId: string | null, freed: readonly FreedFix[]): Promise<void> {
  for (const { fixRequestId, episodeIds } of freed) {
    const about = {
      step: 'search_again', at: new Date().toISOString(), endpoint: 'POST /api/v3/command', episodeIds, downloadId, eventId,
      note: 'a Force Search on another episode removed the download this fix had blocked',
    };
    try {
      const outcome = await input.arr.write.sonarr.searchEpisodes(episodeIds).then(
        (command) => ({ ok: true, commandId: command.id, commandName: command.name }),
        (err: unknown) => ({ ok: false, error: errText(err) }),
      );
      await appendFixActions({ db: input.db, fixRequestId, actions: [{ ...about, ...outcome }] });
    } catch (err) {
      // The Fix closed in the meantime; the search is on record in the Force Search's own event.
      consoleDomainLogger.warn('[force-search] search_again_unrecorded', { fixRequestId, eventId, error: errText(err) });
    }
  }
}

const REFUSAL_COPY: Partial<Record<ForceSearchPlanState, string>> = {
  import: 'A finished download for this is waiting to be added. Open Force Search again to review it.',
  import_onto: 'A finished download for this is waiting to be added. Open Force Search again to review it.',
  remove_and_search: 'A download for this is stuck. Open Force Search again to review it.',
  staff: 'A download for this is stuck and needs staff to look at it.',
  has_file: 'This episode has its file now, so nothing was searched or changed.',
};

/**
 * DESIGN-055 D-07 — run a queue-aware Force Search press. Re-plans, refuses a plan that changed since the person saw it,
 * then follows the plan: search (the supplied `search`), nothing (on its way), import (one Repair Request), or remove
 * with blocklist and search once.
 */
export async function runQueueAwareForceSearch(
  input: QueueAwareSearchInput,
  search: SearchOnce,
): Promise<QueueAwareSearchResult> {
  const plan = await buildPlan({ ...input, importCheckOn: undefined });
  const label = plan.targetLabel;
  if (input.confirm && input.confirm.digest !== plan.digest) {
    throw new FixPlanChangedError('What Force Search found has changed. Here is what it sees now.');
  }
  if (plan.state === 'search') {
    const r = await search({});
    return {
      outcome: 'searched',
      eventId: r.eventId,
      repairRequestId: null,
      fixRequestId: null,
      targetLabel: r.targetLabel,
      commandName: r.commandName,
    };
  }
  if (plan.ownedImport && input.confirm?.ontoEpisodeId !== undefined) {
    throw new FixRefusedError(
      'needs_guide',
      'This download must cover all the episodes in its original request.',
    );
  }
  if (plan.state === 'on_its_way' || plan.state === 'stopped') {
    return {
      outcome: plan.state,
      eventId: null,
      repairRequestId:
        plan.ownedImport?.plan.parent.kind === 'release_pick'
          ? plan.ownedImport.plan.parent.id
          : null,
      fixRequestId:
        plan.ownedImport?.plan.parent.kind === 'fix' ? plan.ownedImport.plan.parent.id : null,
      targetLabel: label,
      commandName: null,
      download: plan.download,
    };
  }
  if (!input.confirm || plan.state === 'staff' || plan.state === 'has_file') {
    throw new FixRefusedError(
      'needs_guide',
      plan.state === 'staff' && plan.activeRequest && plan.download === null
        ? 'A repair of this is still open, and no download for it is in the queue. Staff can check what happened to it.'
        : plan.otherRepair
          ? 'This download also holds an episode that is being repaired, so staff need to look at it.'
          : (REFUSAL_COPY[plan.state] ?? 'Open Force Search again to review it.'),
    );
  }

  if (plan.ownedImport) {
    const owned = plan.ownedImport;
    const result = await runOwnedSonarrImport({
      ...owned.input,
      digest: owned.plan.digest,
      evidence: `Authenticated user ${input.requesterId} confirmed the shown Import Check and whole intended coverage: ${owned.plan.targetEpisodeIds.join(', ')}.`,
    });
    return {
      outcome: result.outcome,
      eventId: null,
      repairRequestId: result.parent.kind === 'release_pick' ? result.parent.id : null,
      fixRequestId: result.parent.kind === 'fix' ? result.parent.id : null,
      targetLabel: label,
      commandName: 'ManualImport',
    };
  }

  if (plan.state === 'remove_and_search') {
    const freed = await searchesFreed(input, plan);
    const removal = {
      downloadId: plan.download?.downloadId ?? null,
      title: plan.download?.title ?? null,
      why: plan.removeWhy ?? 'failed',
      ...(freed.length > 0 ? { alsoSearch: freed } : {}),
    };
    let removed = false;
    let eventId: string | null = null;
    const sent = search({
      queueRemoval: removal,
      beforeSearch: async (recorded) => {
        eventId = recorded;
        const id = plan.queueItemId!;
        const opts = { removeFromClient: true, blocklist: true, skipRedownload: true };
        await guarded('queue removal', () =>
          plan.kind === 'sonarr'
            ? input.arr.write.sonarr.deleteQueueItem(id, opts)
            : input.arr.write.radarr.deleteQueueItem(id, opts),
        );
        removed = true;
      },
    });
    // Whatever became of the asked episode's search: the removal is behind both.
    await sent.catch(() => undefined);
    if (removed) await searchForFreed(input, removal.downloadId, eventId, freed);
    const r = await sent;
    return {
      outcome: 'removed_and_searched',
      eventId: r.eventId,
      repairRequestId: null,
      fixRequestId: null,
      targetLabel: r.targetLabel,
      commandName: r.commandName,
    };
  }

  // import / import_onto
  let check: SonarrImportCheck | RadarrImportCheck;
  if (plan.state === 'import_onto') {
    const onto = input.confirm.ontoEpisodeId;
    if (onto === undefined || !plan.ontoChoices.some((c) => c.episodeId === onto)) {
      throw new FixRefusedError('needs_guide', 'Choose one of the episodes offered, or ask staff for help.');
    }
    check = checkSonarrImportOnto(plan.sonarrCheckInput!, onto);
    if (check.verdict !== 'importable') {
      throw new FixRefusedError('needs_guide', 'That download cannot be added to that episode. Ask staff for help.');
    }
  } else {
    check = (plan.sonarrCheck ?? plan.radarrCheck)!;
  }
  const targetIds = check.file?.targetIds ?? [];
  const { repairRequestId } = await createRepairRequest({
    db: input.db,
    seerrIssueId: input.seerrIssueId ?? null,
    requesterId: input.requesterId,
    requesterIsAdmin: input.requesterIsAdmin,
    mediaItemId: plan.mediaItemId,
    kind: 'import_download',
    scope: plan.kind === 'radarr' ? 'item' : 'episode',
    seasonNumber: plan.kind === 'radarr' ? null : plan.seasonNumber,
    targetChildIds: plan.kind === 'radarr' ? [] : targetIds,
    // An import onto one episode meets a season Fix on its season and a Fix on the episodes it lands on, not a Fix on
    // another episode of the season (DESIGN-055 D-02, as built in P2): the two touch different files.
    targetLabel: label,
    reason: null,
    preview: {
      state: plan.state,
      digest: plan.digest,
      download: plan.download,
      check: plan.check,
      ontoEpisodeId: input.confirm.ontoEpisodeId ?? null,
      replaces: plan.replaces,
      files: check.files.map((f) => ({ path: f.path, to: 'episodeIds' in f ? f.episodeIds : f.movieId })),
    },
  });

  let commandId: number;
  let commandName: string;
  try {
    const command =
      check.kind === 'sonarr'
        ? await input.arr.write.sonarr.manualImport(check.files, 'auto')
        : await input.arr.write.radarr.manualImport(check.files, 'auto');
    commandId = command.id;
    commandName = command.name;
  } catch (err) {
    await recordRepairTransition({
      db: input.db,
      repairRequestId,
      transition: 'failed',
      actions: [{ step: 'manual_import', at: new Date().toISOString(), ok: false, error: errText(err) }],
    });
    if (err instanceof ArrError) throw new ArrUpstreamError(`manual import: ${errText(err)}`, { cause: err, recorded: true });
    throw err;
  }
  await recordRepairTransition({
    db: input.db,
    repairRequestId,
    transition: 'actioned',
    actions: [{ step: 'manual_import', at: new Date().toISOString(), ok: true, commandId, files: check.files.length }],
  });

  // Read the command back, then the target (completion is read, never assumed — D-02).
  const wait = input.commandWait ?? DEFAULT_COMMAND_WAIT;
  const read = plan.kind === 'sonarr' ? input.arr.read.sonarr : input.arr.read.radarr;
  const deadline = Date.now() + wait.timeoutMs;
  let status: string | null = null;
  let message: string | null = null;
  for (;;) {
    try {
      const c = await read.getCommand(commandId);
      status = c.status.toLowerCase();
      message = c.message ?? null;
    } catch {
      status = null; // a failed read is not a failed import; keep waiting
    }
    if (status === 'completed' || status === 'failed' || status === 'aborted' || status === 'cancelled' || status === 'orphaned') break;
    if (Date.now() >= deadline) break;
    await sleep(wait.intervalMs);
  }
  if (status === 'completed') {
    const landed = await targetHasFile(input.arr, plan, targetIds).catch(() => null);
    if (landed === true) {
      await recordRepairTransition({
        db: input.db,
        repairRequestId,
        transition: 'completed',
        actions: [{ step: 'read_back', at: new Date().toISOString(), ok: true, commandId }],
      });
      return {
        outcome: 'imported',
        eventId: null,
        repairRequestId,
        fixRequestId: null,
        targetLabel: label,
        commandName,
      };
    }
    if (landed === false) {
      await recordRepairTransition({
        db: input.db,
        repairRequestId,
        transition: 'failed',
        actions: [{ step: 'read_back', at: new Date().toISOString(), ok: false, commandId, note: 'command completed, no file on the target' }],
      });
      throw new FixRefusedError('needs_guide', 'The download could not be added. Ask staff for help.');
    }
  } else if (status !== null && status !== 'queued' && status !== 'started') {
    await recordRepairTransition({
      db: input.db,
      repairRequestId,
      transition: 'failed',
      actions: [{ step: 'read_back', at: new Date().toISOString(), ok: false, commandId, status, message }],
    });
    throw new FixRefusedError('needs_guide', 'The download could not be added. Ask staff for help.');
  }
  return {
    outcome: 'importing',
    eventId: null,
    repairRequestId,
    fixRequestId: null,
    targetLabel: label,
    commandName,
  };
}

async function targetHasFile(arr: ArrClientBundle, plan: InternalPlan, targetIds: number[]): Promise<boolean> {
  if (plan.kind === 'radarr') return (await arr.read.radarr.getMovieById(plan.arrItemId)).hasFile;
  const episodes = await arr.read.sonarr.listEpisodes(plan.arrItemId);
  return (
    targetIds.length > 0 &&
    targetIds.every((id) => episodes.find((e) => e.id === id)?.hasFile === true)
  );
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
