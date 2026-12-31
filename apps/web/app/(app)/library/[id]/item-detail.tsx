'use client';

// DESIGN-005 D-17 / D-15 — the /library/[id] client view: metadata card, the live
// per-episode / per-album list (D-06 ledger.children) with a per-child action —
// Fix when it is on disk (something to repair), Force Search when it is missing
// (nothing to blocklist, just search). Media-hierarchy actions add roll-ups: sonarr
// episodes group into collapsible SEASON sections (each with a season Force Search +
// Fix), and a whole-show / whole-artist Force Search sits in the section header.
// Radarr acts at the movie level in the header. Below: fix history for the item (R-46)
// and the ledger event timeline (R-41).
//
// ADR-028 / DESIGN-005 D-21 — the in-flight LOCK: while an open fix (or a
// just-submitted force search) targets a grain, its action slot renders the LIVE
// phase chip IN PLACE of the buttons — no more clicking Fix into a
// FixAlreadyOpenError toast; the buttons re-arm when the live phase lands a
// terminal. Every slot reserves width (hard rule 9), so button ↔ chip swaps and
// percent ticks never reflow the row.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { trpc } from '@/lib/trpc-client';
import {
  PhaseChip,
  MediaHero,
  MediaActionBar,
  MediaActionMenu,
  MediaAction,
  ConsumeLink,
  ReservedActionSlot,
  type MediaActionType,
  type MediaHeroBadge,
} from '@hnet/ui';
import { BackLink } from '@/components/back-link';
import {
  ARR_KIND_LABELS,
  EVENT_TYPE_LABELS,
  FIX_REASON_LABELS,
  FIX_STATUS_LABELS,
  OPEN_FIX_STATUSES,
  RESOLUTION_LABELS,
  fixStatusTone,
  formatBytes,
  formatRating,
  formatRuntime,
  formatWhen,
  groupBySeason,
  onDiskSummary,
  ratingOrNull,
  seasonName,
  type ActionScope,
  type ActionTarget,
  type ArrKindName,
  type FixReasonName,
  type SeasonEpisode,
} from '@/lib/media';
import { MediaPoster } from '@/components/cards';
import { NotOnDiskButton } from '@/components/not-on-disk-button';
import { TrashPendingNotice, type TrashAccess } from '@/components/trash-shield';
import { PROTECTED_TAG } from '@/lib/trash';
import {
  ActionLiveChip,
  AskStaffAboutHeld,
  useActionProgress,
  type ProgressSource,
  type SearchProgressInput,
  type StaffAbout,
} from '@/components/action-progress';
import { FixDialog } from './fix-dialog';
import type { GuideNamedAction, GuideRemapStart } from './repair-guide';
import {
  flagsByEpisode,
  titleFlagClaim,
  titleFlagText,
} from '@/lib/remap-guide';
import { ForceSearchDialog } from './force-search-dialog';
import { describeGuideError } from '@/lib/app-error';
import { SeerrReportBanner } from './seerr-report-banner';
import { chipRun, episodeMoreActions, fixIsOffered, namedForReport, reportFor, runKeepingBack } from '@/lib/one-press-fix';
import { KeptRoom, OnePressChip, OnePressFixDialog, OnePressNote, ReportProblemDialog, useOnePressFix, type OnePressTarget } from './one-press-fix';
import { guideIntroText, seerrGuideEntry, type SeerrGuideEntry } from '@/lib/seerr-issues';
import { SeerrIssueLinkContext } from '@/lib/seerr-issue-link-context';

/** The open dialog: repair (Fix) vs search-only (Force Search), and its scoped target. */
type PendingAction = {
  mode: 'fix' | 'search';
  target: ActionTarget | null;
  /** DESIGN-055 D-10 — a Seerr report's reason, preselected on "What's wrong?". */
  reason?: FixReasonName | null;
  /** D-11 — the note above the guide when a `/r/seerr/<id>` link opened it. */
  intro?: string | null;
  /** DESIGN-055 D-05 (PLAN-077 P4) — a Title Check flag's move: the guide opens at the Episode Re-map preview. */
  remap?: GuideRemapStart | null;
  /** PLAN-077 P7 — the Seerr report the guide was opened from; its remedies name it, so the bridge can resolve it. */
  seerrIssueId?: number | null;
  /** DESIGN-055 D-16 — one of the "More" menu's actions: the guide opens on that alone and asks nothing else. */
  named?: GuideNamedAction | null;
};

/** An open fix row as ledger.detail returns it (the lock's data source). */
interface OpenFixRow {
  id: string;
  status: string;
  reason: string;
  pathTaken: string | null;
  targetScope: string;
  targetArrChildId: number | null;
  targetSeason: number | null;
  watchable: boolean;
}

/**
 * One session-key per action grain — force searches leave no durable row (D-20),
 * so the lock tracks the grains this session submitted searches for.
 */
function grainKey(scope: ActionScope, childId?: number | null, seasonNumber?: number | null) {
  return `${scope}:${childId ?? ''}:${seasonNumber ?? ''}`;
}

/** Mirror of the server's default-scope resolution, for session-key normalization. */
function searchInputKey(kind: ArrKindName, input: SearchProgressInput): string {
  let scope = input.scope;
  if (scope === undefined) {
    if (kind === 'radarr') scope = 'item';
    else if (kind === 'sonarr') scope = input.targetChildId !== undefined ? 'episode' : 'show';
    else scope = input.targetChildId !== undefined ? 'album' : 'artist';
  }
  return grainKey(scope, input.targetChildId ?? null, input.seasonNumber ?? null);
}

interface LiveSearch {
  input: SearchProgressInput;
}

/**
 * The reserved action slot (D-21): renders the enabled button(s) by default, the live
 * phase chip while an open fix / in-flight search targets this grain, and — for a fix
 * that landed nothing_found/stalled (its row is still open server-side, so a fresh Fix
 * would only CONFLICT) — the chip plus the re-enabled Force Search button as the retry.
 * The slot's min-width is reserved in CSS for its widest state (hard rule 9).
 */
export function ActionSlot({
  fix,
  liveSearch,
  onSearchTerminal,
  onFixTerminal,
  fixButton,
  searchButton,
  staffAbout,
  className,
}: {
  fix: OpenFixRow | null;
  liveSearch: LiveSearch | null;
  onSearchTerminal: () => void;
  onFixTerminal: () => void;
  fixButton: ReactNode;
  searchButton: ReactNode;
  /** What an "Ask staff" ticket from this slot is about. */
  staffAbout: StaffAbout;
  className?: string;
}) {
  // A session search is the newest signal for the grain; else the caller's own open
  // fix polls live; someone else's open fix renders a static in-flight chip (the
  // progress query is own-or-admin — no leak, and the server lock protects anyway).
  const source: ProgressSource | null =
    liveSearch !== null
      ? { kind: 'search', input: liveSearch.input }
      : fix !== null && fix.watchable
        ? { kind: 'fix', fixRequestId: fix.id }
        : null;
  const live = useActionProgress(source, {
    // A search that ended while an open request still holds this keeps its row, which is where "Ask staff" is.
    onTerminal: (_phase, progress) => {
      if (liveSearch !== null && !progress.askStaff) onSearchTerminal();
      else onFixTerminal();
    },
  });
  const phase = live.progress?.phase ?? null;

  // The RESTING content (the button pair) and, when an action is in flight, the LIVE node shown in
  // its place. The reflow-safe container is the shared <ReservedActionSlot> (ADR-071 / DESIGN-004
  // D-24) — this surface owns only the per-grain polling/terminal logic (which needs trpc), the
  // audit's "the state machine stays in the app" split.
  const resting = (
    <>
      {fixButton}
      {searchButton}
    </>
  );
  let liveNode: ReactNode = null;
  if (source !== null) {
    if (live.progress?.askStaff) {
      // The request still holds the episode, so every button here could only be refused: staff take its place.
      liveNode = (
        <>
          <ActionLiveChip {...live} />
          <AskStaffAboutHeld about={staffAbout} progress={live.progress} />
        </>
      );
    } else if (liveSearch === null && (phase === 'completed' || (phase === 'failed' && !live.progress?.awaitingSync))) {
      // The fix reached a real terminal — the buttons re-arm (live === null ⇒ resting shows).
      liveNode = null;
    } else if (liveSearch === null && (phase === 'nothing_found' || phase === 'stalled')) {
      // Never-stuck terminals on an OPEN fix row: a fresh Fix would 409 against the
      // one-open-fix rule, so the retry affordance is the (lock-free) Force Search.
      liveNode = (
        <>
          <ActionLiveChip {...live} />
          {live.progress?.retryAllowed !== false ? searchButton : null}
        </>
      );
    } else {
      liveNode = <ActionLiveChip {...live} />;
    }
  } else if (fix !== null) {
    liveNode = (
      <PhaseChip
        phase="in_progress"
        label="Fix in progress"
        tone="info"
        pulse
        title="Someone already has a fix running for this"
      />
    );
  }

  return (
    <ReservedActionSlot className={className} live={liveNode}>
      {resting}
    </ReservedActionSlot>
  );
}

/**
 * PLAN-030 (ADR-048 / DESIGN-005 D-22) — one TV season's episode rows, with each episode's Plex STILL
 * lazily fetched when the season opens (mirrors the ytdl-sub drill-in's per-season episode load — a huge
 * season never pulls art up front). The still merges onto the *arr episode row by episode number; a row
 * whose number has no Plex art (or when the show is unmatched) keeps the tinted still box / no box. Rows
 * are static (ADR-015): the still fades in over its reserved box, never re-orienting neighbors.
 */
function TvSeasonEpisodes({
  mediaItemId,
  seasonNumber,
  episodes,
  open,
  plexArtAvailable,
  renderRow,
}: {
  mediaItemId: string;
  seasonNumber: number;
  episodes: SeasonEpisode[];
  open: boolean;
  plexArtAvailable: boolean;
  renderRow: (ep: SeasonEpisode, stillUrl: string | null) => ReactNode;
}) {
  const art = trpc.ledger.plexEpisodeArt.useQuery(
    { mediaItemId, seasonNumber },
    { enabled: open && plexArtAvailable, refetchOnWindowFocus: false },
  );
  const stillFor = useMemo(() => {
    const map = new Map<number, string | null>();
    for (const e of art.data?.episodes ?? []) map.set(e.episodeNumber, e.stillUrl);
    return map;
  }, [art.data]);
  return (
    <ul className="child-list">
      {episodes.map((ep) =>
        renderRow(ep, ep.episodeNumber !== null ? (stillFor.get(ep.episodeNumber) ?? null) : null),
      )}
    </ul>
  );
}

/** The report is about one episode that has a file: with one-press Fix there is no guide to open for it. */
const isEpisodeFix = (entry: SeerrGuideEntry) => entry.mode === 'fix' && entry.target?.scope === 'episode';
/** The same, or the dialog that asks which episode: what its button does is not known before one-press Fix is read. */
const needsOnePressAnswer = (entry: SeerrGuideEntry) => entry.mode === 'fix' && entry.target?.scope !== 'season';

/** DESIGN-010 D-09 — the caller's Trash access (null when the section is Disabled for them). */
export type ItemTrashAccess = TrashAccess | null;

/** DESIGN-055 D-11 — the note above a guide a Seerr report's link opened. */
function GuideIntro({ text }: { text: string }) {
  return (
    <p className="guide-intro" data-testid="seerr-guide-intro">
      {text}
    </p>
  );
}

export function ItemDetail({
  mediaItemId,
  trashAccess = null,
  from = null,
  arrivedSeerrIssueId = null,
}: {
  mediaItemId: string;
  trashAccess?: ItemTrashAccess;
  /** The `?from=` origin key (resolved server-side; DESIGN-005 D-17). */
  from?: string | null;
  /** DESIGN-055 D-11 — the `?seerr=` Seerr issue a `/r/seerr/<id>` link arrived with (resolved server-side). */
  arrivedSeerrIssueId?: number | null;
}) {
  const utils = trpc.useUtils();
  const [action, setAction] = useState<PendingAction | null>(null);
  // D-21 — force searches leave no durable row, so the grains THIS session searched
  // are tracked here; each keeps its slot locked behind the live chip until terminal.
  const [liveSearches, setLiveSearches] = useState<Record<string, LiveSearch>>({});
  // PLAN-030 — which season <details> are open (episode art loads lazily per open season).
  const [openSeasons, setOpenSeasons] = useState<Record<number, boolean>>({});

  const detail = trpc.ledger.detail.useQuery({ id: mediaItemId });
  const events = trpc.ledger.events.useInfiniteQuery(
    { mediaItemId, limit: 25 },
    { getNextPageParam: (last) => last.nextCursor ?? undefined },
  );

  // DESIGN-055 D-15 — an episode held by a Fix whose search end proved nothing shows why as text (a chip's tooltip never
  // opens on touch). Taken once from the page's own load, so the line comes with the row; when the hold ends during the
  // visit the line empties but keeps its space (hard rule 9).
  const [heldNotes, setHeldNotes] = useState<ReadonlyMap<string, string> | null>(null);
  if (heldNotes === null && detail.data && detail.isFetchedAfterMount) {
    setHeldNotes(
      new Map(
        detail.data.fixes.flatMap((f) =>
          OPEN_FIX_STATUSES.has(f.status) && f.targetScope === 'episode' && f.searchOutcome
            ? [[f.id, f.searchOutcome.message] as const]
            : [],
        ),
      ),
    );
  }

  const arrKind = detail.data?.item.arrKind;
  const tombstoned = detail.data?.item.tombstonedAt != null;
  const needsChildren = arrKind === 'sonarr' || arrKind === 'lidarr';
  const childNoun = arrKind === 'lidarr' ? 'album' : 'episode';
  const children = trpc.ledger.children.useQuery(
    { mediaItemId },
    { enabled: needsChildren && !tombstoned },
  );

  // Sonarr episodes group into collapsible season sections (media-hierarchy actions).
  const seasons = useMemo(
    () => (arrKind === 'sonarr' ? groupBySeason(children.data ?? []) : []),
    [arrKind, children.data],
  );

  // PLAN-030 (ADR-048) — the show's SEASON POSTERS from the matched Plex title (sonarr only). Keyed by
  // season number to merge onto each groupBySeason row; `available` also gates the per-season episode-still
  // fetches below. Unmatched / inaccessible / Plex-down ⇒ available:false ⇒ no icons (the pre-030 layout).
  const plexSeasons = trpc.ledger.plexSeasons.useQuery(
    { mediaItemId },
    { enabled: arrKind === 'sonarr' && !tombstoned, refetchOnWindowFocus: false },
  );
  const plexArtAvailable = plexSeasons.data?.available === true;
  const seasonPosterFor = useMemo(() => {
    const map = new Map<number, string | null>();
    for (const s of plexSeasons.data?.seasons ?? []) map.set(s.seasonNumber, s.posterUrl);
    return map;
  }, [plexSeasons.data]);

  // ADR-110 C-03 / DESIGN-055 D-05 (PLAN-077 P4) — the Title Check's open flags: an episode whose file's own name says it
  // is another episode of the season. Shown on the episode row (with the row, never inserted by a click: hard rule 9)
  // The Move it action is offered only when the Episode Re-map remedy is available.
  const titleFlags = trpc.fix.titleFlags.useQuery(
    { mediaItemId },
    { enabled: arrKind === 'sonarr' && !tombstoned, staleTime: 60_000, retry: false, refetchOnWindowFocus: true },
  );
  const flagByEpisode = useMemo(
    () => flagsByEpisode(titleFlags.data?.flags ?? []),
    [titleFlags.data],
  );

  // ADR-111 C-02 / DESIGN-055 D-10, D-11 (PLAN-077 P3) — the title's Seerr reports (the app's mirror; nothing calls
  // Seerr), and the one a `/r/seerr/<id>` link arrived with. The arrival is kept for the visit: the `?seerr=` param is
  // dropped from the address once the guide opened, so a reload does not open it again.
  const [arrivedId] = useState<number | null>(arrivedSeerrIssueId);
  const reports = trpc.seerrIssues.forItem.useQuery(
    { mediaItemId, ...(arrivedId !== null ? { arrivedIssueId: arrivedId } : {}) },
    { staleTime: 60_000, retry: false, refetchOnWindowFocus: false },
  );
  const routedChildren =
    arrKind === 'sonarr' ? (children.error ? [] : (children.data ?? null)) : arrKind === 'radarr' ? [] : null;
  const entryFor = (report: NonNullable<typeof reports.data>[number]): SeerrGuideEntry | null => {
    const it = detail.data?.item;
    if (!it) return null;
    return seerrGuideEntry(report, { arrKind: it.arrKind, title: it.title, onDiskFileCount: it.onDiskFileCount }, routedChildren);
  };
  // ADR-130 / DESIGN-055 D-16 step 3 — with `one_press_fix` on, Fix on an episode that has a file starts the repair itself
  // and asks nothing. Off, the page is as it was. Not read yet, or not readable: no Fix on an episode at all.
  const refresh = useCallback(() => {
    void utils.ledger.detail.invalidate({ id: mediaItemId });
    void utils.ledger.events.invalidate();
    void utils.ledger.children.invalidate({ mediaItemId });
    void utils.fix.myFixes.invalidate();
    // A row an open request held lets go once that request is closed.
    void utils.fix.searchProgress.invalidate({ mediaItemId });
    // DESIGN-055 D-05 — a re-map moves files, so the Title Check flags and the season's re-map view are re-read.
    void utils.fix.titleFlags.invalidate({ mediaItemId });
    void utils.fix.remapSeason.invalidate();
  }, [utils, mediaItemId]);
  const oneFix = useOnePressFix({ mediaItemId, enabled: arrKind === 'sonarr' && !tombstoned, onChanged: refresh });
  const onePress = oneFix.mode === 'on';
  const guide = trpc.fix.guideConfig.useQuery(undefined, { enabled: onePress, staleTime: 60_000 });
  const [reporting, setReporting] = useState<OnePressTarget | null>(null);

  // D-11 with one press — the link to a report about one episode lands on that episode's row; nothing opens by itself.
  const [landOn, setLandOn] = useState<number | null>(null);
  const listReady = oneFix.mode !== 'loading' && children.data !== undefined;
  useEffect(() => {
    if (landOn === null || !listReady) return;
    const row = document.querySelector<HTMLElement>(`[data-episode-row="${landOn}"]`);
    const season = row?.closest('details');
    if (season) season.open = true;
    row?.scrollIntoView({ block: 'center' });
  }, [landOn, listReady]);

  // D-11 — the first visit from the link opens the guide the report points at, once, with its note. Decided while
  // rendering (React's "adjust state while rendering" pattern, guarded so it runs once): no effect sets state.
  const [autoOpen, setAutoOpen] = useState<'pending' | 'done'>(arrivedSeerrIssueId !== null ? 'pending' : 'done');
  if (autoOpen === 'pending' && reports.data && detail.data && oneFix.mode !== 'loading') {
    const arrivedReport = reports.data.find((r) => r.seerrIssueId === arrivedId) ?? null;
    const arrivedEntry = arrivedReport !== null ? entryFor(arrivedReport) : null;
    if (arrivedReport === null || detail.data.item.tombstonedAt != null) {
      setAutoOpen('done');
    } else if (arrivedEntry !== null && ((onePress && isEpisodeFix(arrivedEntry)) || (oneFix.mode === 'unread' && needsOnePressAnswer(arrivedEntry)))) {
      setAutoOpen('done');
      setLandOn(arrivedEntry.target?.childId ?? null);
    } else if (arrivedEntry !== null) {
      setAutoOpen('done');
      setAction({
        mode: arrivedEntry.mode,
        target: arrivedEntry.target,
        reason: arrivedEntry.reason,
        intro: guideIntroText(arrivedReport.viewerIsReporter),
        seerrIssueId: arrivedReport.seerrIssueId,
      });
    }
  }
  // Drop `?seerr=` from the address once decided, so a reload does not open the guide again (no state set here).
  useEffect(() => {
    if (autoOpen !== 'done' || arrivedSeerrIssueId === null) return;
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has('seerr')) return;
      url.searchParams.delete('seerr');
      window.history.replaceState(window.history.state, '', url.toString());
    } catch {
      // A browser that refuses replaceState keeps the param; a reload then opens the guide again. Harmless.
    }
  }, [autoOpen, arrivedSeerrIssueId]);

  if (detail.isLoading) return <p className="muted">Loading item…</p>;
  if (detail.error) {
    return (
      <p className="alert" role="alert">
        Failed to load this item: {detail.error.message}
      </p>
    );
  }
  const { item, fixes } = detail.data!;
  const disk = onDiskSummary(item);
  // ledger.detail.metadata is now ALWAYS an object (all-null when unharvested — same shape as
  // search, DESIGN-008 D-09), so the old `metadata !== null` guards are dead. The About card
  // still renders only when it has something to show — gate it on real harvested content.
  const meta = item.metadata;
  const hasAbout =
    ratingOrNull(meta.imdbRating) !== null ||
    ratingOrNull(meta.tmdbRating) !== null ||
    ratingOrNull(meta.rtTomatometer) !== null ||
    ratingOrNull(meta.rtPopcorn) !== null ||
    meta.playCount !== null ||
    meta.lastViewedAt !== null ||
    meta.addedAt !== null ||
    meta.genres.length > 0 ||
    meta.requesters.length > 0 ||
    meta.sourceCollections.length > 0;
  const timeline = events.data?.pages.flatMap((p) => p.events) ?? [];

  // Plain closures (not hooks) — they sit below the loading/error early returns.
  const kindName = item.arrKind as ArrKindName;

  // D-21 lock plumbing — the open fix matching a grain (subtitle fixes excluded:
  // they rest open forever by design and never occupy the *arr pipeline), and the
  // session-search register/clear pair the slots + dialog share.
  const openFixFor = (
    scope: ActionScope,
    childId: number | null = null,
    seasonNumber: number | null = null,
  ): OpenFixRow | null =>
    fixes.find(
      (f) =>
        OPEN_FIX_STATUSES.has(f.status) &&
        f.pathTaken !== 'bazarr_subtitle' &&
        f.reason !== 'missing_subtitles' &&
        f.targetScope === scope &&
        (f.targetArrChildId ?? null) === childId &&
        (f.targetSeason ?? null) === seasonNumber &&
        // A one-press Fix is shown by its run (`onePressSlot`), which may have ended since this list was read.
        !(onePress && f.pathTaken === 'checked_swap'),
    ) ?? null;

  const registerSearch = ({ input }: LiveSearch) => {
    setLiveSearches((prev) => ({
      ...prev,
      [searchInputKey(kindName, input)]: { input },
    }));
    refresh();
  };
  const clearSearch = (key: string) => {
    setLiveSearches((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    refresh();
  };
  const liveSearchFor = (
    scope: ActionScope,
    childId: number | null = null,
    seasonNumber: number | null = null,
  ): { key: string; search: LiveSearch } | null => {
    const key = grainKey(scope, childId, seasonNumber);
    const search = liveSearches[key];
    return search !== undefined ? { key, search } : null;
  };

  /** The reserved slot for one grain — buttons by default, live chip while locked. */
  const actionSlot = (input: {
    scope: ActionScope;
    childId?: number | null;
    seasonNumber?: number | null;
    fixButton: ReactNode;
    searchButton: ReactNode;
    /** The episode's name, for an "Ask staff" ticket; the title when left out. */
    label?: string;
    className?: string;
  }) => {
    const childId = input.childId ?? null;
    const seasonNumber = input.seasonNumber ?? null;
    const search = liveSearchFor(input.scope, childId, seasonNumber);
    return (
      <ActionSlot
        fix={openFixFor(input.scope, childId, seasonNumber)}
        liveSearch={search?.search ?? null}
        onSearchTerminal={() => {
          if (search !== null) clearSearch(search.key);
        }}
        onFixTerminal={refresh}
        fixButton={input.fixButton}
        searchButton={input.searchButton}
        staffAbout={{
          mediaItemId,
          episodeId: input.scope === 'episode' ? childId : null,
          label: input.label ?? item.title,
        }}
        className={input.className}
      />
    );
  };

  // Shared "children not loaded yet" node (tombstoned / loading / error / empty) — null
  // when the live child list is ready to render.
  const childrenNotReady = tombstoned ? (
    <p className="muted">This item was removed from the manager — nothing to fix.</p>
  ) : children.isLoading || oneFix.mode === 'loading' ? (
    <p className="muted">Loading {childNoun}s…</p>
  ) : children.error ? (
    <p className="alert" role="alert">
      Could not load the {childNoun} list. {describeGuideError(children.error)}
    </p>
  ) : (children.data ?? []).length === 0 ? (
    <p className="muted">No {childNoun}s found on the manager.</p>
  ) : null;

  // One child row (owner availability rule 2026-07-04): ON DISK → BOTH Fix (repair the
  // grab) and Force Search (just re-grab); MISSING → Force Search only (nothing on disk
  // to blocklist/delete). Force Search is always available; Fix is gated on hasFile.
  // The action pair rides a reserved ActionSlot (D-21): a live fix/search on this
  // child swaps the buttons for its phase chip without moving anything else.
  const childRow = (
    child: { arrChildId: number; label: string; hasFile: boolean; seasonNumber?: number | null; episodeNumber?: number | null },
    scope: 'episode' | 'album',
    // PLAN-030 — when the season's Plex art is available (TV only), each episode reserves a 16:9 still box
    // (the shared `shape="still"` reveal, same as the Peloton drill-in). `url` null ⇒ a tinted box (no
    // icon), NOT rendered at all for albums (still === undefined). ADR-015 reflow-free.
    still?: { url: string | null },
  ) => (
    <li key={child.arrChildId} data-episode-row={scope === 'episode' ? child.arrChildId : undefined} className={`child-row${scope === 'episode' && child.hasFile && flagByEpisode.has(child.arrChildId) ? ' child-row--flagged' : ''}`}>
      {still !== undefined ? (
        <MediaPoster posterUrl={still.url} kind="show" alt="" shape="still" />
      ) : null}
      <span className="child-row__label">{child.label}</span>
      <span className={`badge badge--${child.hasFile ? 'ok' : 'warn'}`}>
        {child.hasFile ? 'On disk' : 'Missing'}
      </span>
      <span className="child-row__actions">
        {scope === 'episode' && (onePress || oneFix.mode === 'unread') ? onePressSlot(child) : actionSlot({
          scope,
          childId: child.arrChildId,
          label: child.label,
          fixButton: child.hasFile ? (
            <MediaAction
              action="fix"
              size="sm"
              onFire={() => {
                const flag = scope === 'episode' ? flagByEpisode.get(child.arrChildId) : undefined;
                setAction({
                  mode: 'fix',
                  target: { scope, childId: child.arrChildId, label: child.label },
                  reason: flag ? 'wrong_content' : null,
                });
              }}
            />
          ) : null,
          searchButton: (
            <>
              <MediaAction
                action="forceSearch"
                size="sm"
                onFire={() =>
                  setAction({
                    mode: 'search',
                    target: { scope, childId: child.arrChildId, label: child.label, hasFile: child.hasFile },
                  })
                }
              />
              {oneFix.drawnUnread && child.hasFile ? roomForMore(child.label) : null}
            </>
          ),
          className: oneFix.drawnUnread ? 'action-slot--episode' : undefined,
        })}
      </span>
      {scope === 'episode' && child.hasFile ? titleFlagLine(child) : null}
      {scope === 'episode' ? (fixNoteLine(child.arrChildId) ?? heldNoteLine(child.arrChildId)) : null}
    </li>
  );

  /** "More" is only there with one-press Fix on, so while that is not known it has its room and nothing else. */
  function roomForMore(label: string): ReactNode {
    return (
      <KeptRoom>
        <MediaActionMenu about={label} items={[{ action: 'reportProblem', onFire: () => undefined }]} />
      </KeptRoom>
    );
  }

  /** An episode's buttons with one-press Fix on: Fix (with a file), Force Search, and "More" for everything else. */
  function onePressSlot(child: { arrChildId: number; label: string; hasFile: boolean; seasonNumber?: number | null; episodeNumber?: number | null }): ReactNode {
    const id = child.arrChildId;
    const answers = (action: MediaActionType) =>
      reportFor(reports.data ?? [], arrivedId, { arrChildId: id, seasonNumber: child.seasonNumber ?? null, episodeNumber: child.episodeNumber ?? null }, action);
    const about: OnePressTarget = { episodeId: id, label: child.label, seerrIssueId: answers('fix') };
    const run = chipRun(oneFix.status, id, oneFix.quiet);
    if (run !== null) return <OnePressChip run={run} label={child.label} onOpen={() => oneFix.show(about, run.runId)} />;
    const back = child.hasFile ? null : runKeepingBack(oneFix.status, id);
    const flag = flagByEpisode.get(id);
    const target: ActionTarget = { scope: 'episode', childId: id, label: child.label };
    return actionSlot({
      scope: 'episode',
      childId: id,
      label: child.label,
      className: 'action-slot--episode',
      fixButton: !child.hasFile ? null : oneFix.mode === 'unread' ? (
        <KeptRoom>
          <MediaAction action="fix" size="sm" onFire={() => undefined} />
        </KeptRoom>
      ) : fixIsOffered(oneFix.status, id) ? (
        <MediaAction action="fix" size="sm" onFire={() => oneFix.press(about)} />
      ) : null,
      searchButton: (
        <>
          <MediaAction
            action="forceSearch"
            size="sm"
            onFire={() =>
              back !== null
                ? oneFix.show({ ...about, label: back.label, lead: `${child.label} isn’t searched while this one is being fixed.` }, back.runId)
                : setAction({ mode: 'search', target: { ...target, hasFile: child.hasFile }, seerrIssueId: answers('forceSearch') })
            }
          />
          {!child.hasFile ? null : oneFix.mode === 'unread' ? (
            roomForMore(child.label)
          ) : (
            <MediaActionMenu
              about={child.label}
              items={episodeMoreActions({ remedies: guide.data?.remedies, remapOn: guide.data?.remapOn === true, movable: flag?.movable ?? true }).map((named) => ({
                action: named,
                onFire: () =>
                  named === 'reportProblem'
                    ? setReporting(about)
                    : setAction({ mode: 'fix', target, named: named as GuideNamedAction, seerrIssueId: answers(named) }),
              }))}
            />
          )}
        </>
      ),
    });
  }

  // DESIGN-055 D-16 step 3 — how the episode's last Fix ended, from the page's own load; it goes invisible, not away, once a
  // newer one is there.
  function fixNoteLine(episodeId: number): ReactNode {
    const note = onePress ? oneFix.notes.get(episodeId) : undefined;
    if (!note) return null;
    const newest = oneFix.status?.runs.find((r) => r.episodeIds.includes(episodeId));
    const over = note.runId !== null && newest !== undefined && newest.runId !== note.runId;
    return (
      <span className={`child-row__note${over ? ' child-row__note--over' : ''}`} data-testid="one-press-note">
        {note.text}
        {note.again !== null ? <span className={fixIsOffered(oneFix.status, episodeId) ? undefined : 'child-row__note--over'}> {note.again}</span> : null}
      </span>
    );
  }

  /** What a report's button opens; null, "Checking the episodes", also while it is not known which Fix this page has. */
  function reportEntry(report: NonNullable<typeof reports.data>[number]): SeerrGuideEntry | null {
    const entry = entryFor(report);
    return entry !== null && oneFix.mode === 'loading' && needsOnePressAnswer(entry) ? null : entry;
  }

  /** A report about one episode with a file: how its Fix stands, else what its type asks for, else Fix itself. Undefined: the report opens a guide. */
  function onePressEntry({ seerrIssueId, issueType }: NonNullable<typeof reports.data>[number], entry: SeerrGuideEntry | null): ReactNode | undefined {
    if (entry === null || !isEpisodeFix(entry) || entry.target?.childId === undefined) return undefined;
    const about: OnePressTarget = { episodeId: entry.target.childId, label: entry.target.label, seerrIssueId };
    const run = chipRun(oneFix.status, about.episodeId, oneFix.quiet);
    if (run !== null) return <OnePressChip run={run} label={about.label} onOpen={() => oneFix.show(about, run.runId)} />;
    const named = namedForReport(issueType, guide.data?.remedies);
    if (named !== null) {
      return (
        <MediaAction
          action={named}
          scopeLabel={entry.scopeLabel}
          size="sm"
          disabled={tombstoned}
          testId="seerr-report-action"
          onFire={() => setAction({ mode: 'fix', target: { scope: 'episode', childId: about.episodeId, label: about.label }, named, seerrIssueId })}
        />
      );
    }
    return fixIsOffered(oneFix.status, about.episodeId) ? (
      <MediaAction action="fix" scopeLabel={entry.scopeLabel} size="sm" disabled={tombstoned} testId="seerr-report-action" onFire={() => oneFix.press(about)} />
    ) : (
      <MediaAction action="reportProblem" size="sm" disabled={tombstoned} testId="seerr-report-action" onFire={() => setReporting(about)} />
    );
  }

  // DESIGN-055 D-15 — the held episode's sentence, on its own line under the row's chip.
  function heldNoteLine(episodeId: number): ReactNode {
    const held = fixes.find(
      (f) => f.targetScope === 'episode' && f.targetArrChildId === episodeId && heldNotes?.has(f.id),
    );
    if (!held) return null;
    const over = !OPEN_FIX_STATUSES.has(held.status);
    return (
      <span
        className={`child-row__note${over ? ' child-row__note--over' : ''}`}
        data-testid="held-fix-note"
      >
        {heldNotes!.get(held.id)}
      </span>
    );
  }

  // DESIGN-055 D-05 — the Title Check flag line under an episode row, rendered with the row (hard rule 9).
  function titleFlagLine(child: { arrChildId: number; label: string }): ReactNode {
    const flag = flagByEpisode.get(child.arrChildId);
    if (!flag || tombstoned) return null;
    const text = titleFlagText(flag);
    const claim = titleFlagClaim(flag);
    if (text === null || claim === null || claim.kind !== 'single') return null;
    if (!titleFlags.data?.remapOn || !flag.movable) {
      return (
        <span className="child-row__flag" data-testid="title-check-flag">
          <span className="child-row__flag-text">{text}</span>
        </span>
      );
    }
    return (
      <span className="child-row__flag" data-testid="title-check-flag">
        <span className="child-row__flag-text">{text}</span>
        <MediaAction
          action="moveFile"
          size="sm"
          onFire={() =>
            setAction({
              mode: 'fix',
              target: { scope: 'episode', childId: child.arrChildId, label: child.label },
              remap: { seasonNumber: flag.seasonNumber, fromEpisodeId: claim.fromEpisodeId, toEpisodeId: claim.toEpisodeId },
              // Its way back must not lead into the questions that one-press Fix has done away with.
              named: oneFix.mode === 'off' ? null : 'moveEpisode',
            })
          }
        />
      </span>
    );
  }

  // DESIGN-004 D-24 (ADR-071) — the hero is now the shared <MediaHero>: the poster, title/year,
  // typed badges, the consume/missing row and the radarr action bar are slots. It emits the exact
  // `.detail-head*` anatomy the page hand-rolled before (pixel-neutral), sourced from one component
  // so every detail surface agrees by construction.
  const heroBadges: MediaHeroBadge[] = [
    { label: ARR_KIND_LABELS[item.arrKind as ArrKindName], tone: 'muted' },
    { label: disk.label, tone: disk.tone },
    ...(!item.monitored ? [{ label: 'Not monitored', tone: 'muted' as const }] : []),
    ...(item.tombstonedAt !== null
      ? [{ label: 'Removed from the manager', tone: 'danger' as const }]
      : []),
    // DESIGN-010 D-09 — the Maintainerr-managed protective tag (display-only).
    ...(item.arrTags.includes(PROTECTED_TAG)
      ? [{ label: 'Protected from deletion', tone: 'shield' as const, testId: 'badge-protected' }]
      : []),
  ];
  const heroMeta =
    item.metadata.runtimeMinutes !== null || item.metadata.resolution !== null
      ? [
          formatRuntime(item.metadata.runtimeMinutes),
          item.metadata.resolution !== null
            ? (RESOLUTION_LABELS[item.metadata.resolution] ?? item.metadata.resolution)
            : null,
        ]
          .filter((part) => part !== null)
          .join(' · ')
      : undefined;
  // ADR-047 / DESIGN-025 — the "Watch on Plex — <library>" PRIMARY deep link(s) (present + matched
  // items only), now the shared <ConsumeLink> so the ↗ / target / rel are identical everywhere.
  const heroConsume =
    item.play.length > 0
      ? item.play.map((target) => (
          <ConsumeLink key={target.url} label={target.label} url={target.url} />
        ))
      : undefined;
  // The MISSING counterpart of the play row (DESIGN-025 D-07): a disabled, muted "Not on Disk" pill
  // in the body, with the Force-Search caption. Tombstoned items carry their own badge instead.
  const heroSecondary =
    item.play.length === 0 && !tombstoned && item.onDiskFileCount <= 0 ? (
      <NotOnDiskButton hint="Force Search can add this title to your library if a release is found." />
    ) : undefined;

  return (
    <>
      <BackLink from={from} />

      <MediaHero
        poster={<MediaPoster posterUrl={item.posterUrl} kind={item.arrKind} alt="" />}
        title={item.title}
        year={item.year}
        badges={heroBadges}
        meta={heroMeta}
        consume={heroConsume}
        secondary={heroSecondary}
        actions={
          /* Radarr acts at the movie level (the movie IS the unit — ADR-007). Owner rule
             (2026-07-04): ON DISK → Fix + Force Search; MISSING → Force Search only. Force Search is
             always the outline pill now (ADR-071 — no more primary-when-missing). */
          item.arrKind === 'radarr' ? (
            <MediaActionBar placement="head">
              {actionSlot({
                scope: 'item',
                className: 'action-slot--head',
                fixButton:
                  item.onDiskFileCount > 0 ? (
                    <MediaAction
                      action="fix"
                      onFire={() => setAction({ mode: 'fix', target: null })}
                      disabled={item.tombstonedAt !== null}
                    />
                  ) : null,
                searchButton: (
                  <MediaAction
                    action="forceSearch"
                    onFire={() => setAction({ mode: 'search', target: null })}
                    disabled={item.tombstonedAt !== null}
                  />
                ),
              })}
            </MediaActionBar>
          ) : undefined
        }
      />

      {/* ADR-111 C-02 / DESIGN-055 D-10 — the title's Seerr reports, above the episode list, each with the guide button
          its report points at. The arrived report comes first. */}
      {(reports.data ?? [])
        .slice()
        .sort((a, b) => Number(b.seerrIssueId === arrivedId) - Number(a.seerrIssueId === arrivedId))
        .map((report) => (
          <SeerrReportBanner
            key={report.seerrIssueId}
            report={report}
            arrived={report.seerrIssueId === arrivedId}
            entry={reportEntry(report)}
            unread={oneFix.mode === 'unread' && entryFor(report) !== null && needsOnePressAnswer(entryFor(report)!)}
            disabled={tombstoned}
            onePress={onePress ? onePressEntry(report, entryFor(report)) : undefined}
            onOpen={(entry) =>
              setAction({ mode: entry.mode, target: entry.target, reason: entry.reason, seerrIssueId: report.seerrIssueId })
            }
          />
        ))}

      {/* DESIGN-010 D-09 / Q-02 (protect-in-context) — the deletion-guard panel: renders ONLY
          when this Movie/TV item is actually in Maintainerr's pending set (the pending row is
          the only place its Maintainerr id exists — we never guess ratingKeys). Music (Lidarr)
          never mounts it (R-87); a Disabled-trash caller has null access. */}
      {trashAccess !== null &&
      (item.arrKind === 'radarr' || item.arrKind === 'sonarr') &&
      item.tombstonedAt === null ? (
        <TrashPendingNotice mediaItemId={item.id} arrKind={item.arrKind} access={trashAccess} />
      ) : null}

      {/* DESIGN-008 D-11 — the harvested metadata block: ratings row, watch stats, and the
          genre / requester / collection chips. Rendered only once the metadata-refresh harvest
          has run for this item; the layout is static — nothing here re-orients on interaction
          (ADR-015). NB: the facts <dl> is `about-facts`, NOT `.meta-grid` — the Details section
          below owns that class (and the e2e suite targets it singularly). */}
      {hasAbout ? (
        <section className="card admin-section">
          <h2>About</h2>
          <div className="ratings-row" role="group" aria-label="Ratings">
            {/* A 0 upstream rating means "unrated" — suppress the pill so no "IMDb 0.0" /
                "RT 0%" renders (DESIGN-008 live-validation fix). */}
            {ratingOrNull(item.metadata.imdbRating) !== null ? (
              <span
                className="rating-pill"
                title={
                  item.metadata.imdbVotes !== null
                    ? `IMDb — ${item.metadata.imdbVotes.toLocaleString()} votes`
                    : 'IMDb rating'
                }
              >
                <span className="rating-pill__src">IMDb</span>
                <span className="rating-pill__val">{formatRating(item.metadata.imdbRating)}</span>
              </span>
            ) : null}
            {ratingOrNull(item.metadata.tmdbRating) !== null ? (
              <span
                className="rating-pill"
                title={
                  item.metadata.tmdbVotes !== null
                    ? `TMDb — ${item.metadata.tmdbVotes.toLocaleString()} votes`
                    : 'TMDb rating'
                }
              >
                <span className="rating-pill__src">TMDb</span>
                <span className="rating-pill__val">{formatRating(item.metadata.tmdbRating)}</span>
              </span>
            ) : null}
            {ratingOrNull(item.metadata.rtTomatometer) !== null ? (
              <span className="rating-pill" title="Rotten Tomatoes tomatometer">
                <span className="rating-pill__src">RT</span>
                <span className="rating-pill__val">{item.metadata.rtTomatometer}%</span>
              </span>
            ) : null}
            {ratingOrNull(item.metadata.rtPopcorn) !== null ? (
              <span className="rating-pill" title="Rotten Tomatoes audience">
                <span className="rating-pill__src">RT Audience</span>
                <span className="rating-pill__val">{item.metadata.rtPopcorn}%</span>
              </span>
            ) : null}
            {ratingOrNull(item.metadata.imdbRating) === null &&
            ratingOrNull(item.metadata.tmdbRating) === null &&
            ratingOrNull(item.metadata.rtTomatometer) === null &&
            ratingOrNull(item.metadata.rtPopcorn) === null ? (
              <span className="muted">No ratings yet.</span>
            ) : null}
          </div>
          <dl className="about-facts">
            {item.metadata.playCount !== null ? (
              <div>
                <dt>Plays</dt>
                <dd>{item.metadata.playCount}</dd>
              </div>
            ) : null}
            {item.metadata.lastViewedAt !== null ? (
              <div>
                <dt>Last watched</dt>
                <dd>{formatWhen(item.metadata.lastViewedAt)}</dd>
              </div>
            ) : null}
            {item.metadata.addedAt !== null ? (
              <div>
                <dt>Added to the manager</dt>
                <dd>{formatWhen(item.metadata.addedAt)}</dd>
              </div>
            ) : null}
          </dl>
          {item.metadata.genres.length > 0 ? (
            <div className="meta-chips">
              <span className="meta-chips__label">Genres</span>
              <span className="chips">
                {item.metadata.genres.map((g) => (
                  <span key={g} className="chip">
                    {g}
                  </span>
                ))}
              </span>
            </div>
          ) : null}
          {item.metadata.requesters.length > 0 ? (
            <div className="meta-chips">
              <span className="meta-chips__label">Requested by</span>
              <span className="chips">
                {item.metadata.requesters.map((r) => (
                  <span key={r} className="chip chip--requester">
                    {r}
                  </span>
                ))}
              </span>
            </div>
          ) : null}
          {item.metadata.sourceCollections.length > 0 ? (
            <div className="meta-chips">
              <span className="meta-chips__label">Collections</span>
              <span className="chips">
                {item.metadata.sourceCollections.map((c) => (
                  <span key={c} className="chip">
                    {c}
                  </span>
                ))}
              </span>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Sonarr: episodes grouped into collapsible SEASON sections. Each season header
          is a touch target that expands the episode list, and carries a season-level
          Force Search (always) + Fix (when the season has something on disk). The whole
          SHOW gets a Force Search here too — but no whole-show Fix: blocklisting every
          grab of a series is too broad, so on-disk repair stays at season/episode grain
          (owner judgment call — Force Search covers the whole-show "just search" need). */}
      {item.arrKind === 'sonarr' ? (
        <section className="card admin-section">
          <div className="section-head">
            <h2>Episodes</h2>
            {!tombstoned
              ? actionSlot({
                  scope: 'show',
                  className: 'action-slot--roll',
                  fixButton: null,
                  searchButton: (
                    <MediaAction
                      action="forceSearch"
                      size="sm"
                      scopeLabel="Whole show"
                      onFire={() =>
                        setAction({ mode: 'search', target: { scope: 'show', label: item.title } })
                      }
                    />
                  ),
                })
              : null}
          </div>
          {childrenNotReady === null ? <OnePressNote fix={oneFix} /> : null}
          {childrenNotReady ?? (
            <div className="season-list">
              {seasons.map((s) => {
                const seasonPoster = seasonPosterFor.get(s.seasonNumber) ?? null;
                return (
                <details
                  key={s.seasonNumber}
                  className="season"
                  onToggle={(e) =>
                    setOpenSeasons((prev) => ({
                      ...prev,
                      [s.seasonNumber]: (e.target as HTMLDetailsElement).open,
                    }))
                  }
                >
                  <summary className="season__head">
                    {/* PLAN-030 — the season poster icon from the matched Plex title. Reserved box
                        (ADR-015 reflow-free); no icon when the season has no Plex art / the show is
                        unmatched (the pre-030 layout). */}
                    {seasonPoster !== null ? (
                      <span className="season__poster">
                        <MediaPoster posterUrl={seasonPoster} kind="show" alt="" />
                      </span>
                    ) : null}
                    <span className="season__title">{seasonName(s.seasonNumber)}</span>
                    <span
                      className={`badge badge--${s.onDiskCount >= s.total ? 'ok' : s.onDiskCount > 0 ? 'info' : 'warn'}`}
                    >
                      {s.onDiskCount}/{s.total} on disk
                    </span>
                    {(() => {
                      const flagged = s.episodes.filter((ep) => ep.hasFile && flagByEpisode.has(ep.arrChildId)).length;
                      return flagged > 0 ? (
                        <span className="badge badge--warn" title="A file's own name says it is another episode of this season">
                          {flagged === 1 ? '1 may be misplaced' : `${flagged} may be misplaced`}
                        </span>
                      ) : null;
                    })()}
                    <span className="season__actions">
                      {actionSlot({
                        scope: 'season',
                        seasonNumber: s.seasonNumber,
                        fixButton:
                          s.onDiskCount > 0 ? (
                            <MediaAction
                              action="fix"
                              size="sm"
                              // Inside the season <summary>: preventDefault stops the click from
                              // toggling the <details> open/closed.
                              onFire={(e) => {
                                e?.preventDefault();
                                setAction({
                                  mode: 'fix',
                                  target: {
                                    scope: 'season',
                                    seasonNumber: s.seasonNumber,
                                    label: seasonName(s.seasonNumber),
                                  },
                                });
                              }}
                            />
                          ) : null,
                        searchButton: (
                          <MediaAction
                            action="forceSearch"
                            size="sm"
                            onFire={(e) => {
                              e?.preventDefault();
                              setAction({
                                mode: 'search',
                                target: {
                                  scope: 'season',
                                  seasonNumber: s.seasonNumber,
                                  label: seasonName(s.seasonNumber),
                                },
                              });
                            }}
                          />
                        ),
                      })}
                    </span>
                  </summary>
                  <TvSeasonEpisodes
                    mediaItemId={mediaItemId}
                    seasonNumber={s.seasonNumber}
                    episodes={s.episodes}
                    open={openSeasons[s.seasonNumber] === true}
                    plexArtAvailable={plexArtAvailable}
                    renderRow={(ep, stillUrl) =>
                      childRow({ ...ep, seasonNumber: s.seasonNumber }, 'episode', plexArtAvailable ? { url: stillUrl } : undefined)
                    }
                  />
                </details>
                );
              })}
            </div>
          )}
        </section>
      ) : null}

      {/* Lidarr: albums as a flat list (albums are the fix unit — no per-track scope in
          our design; DESIGN-005 D-06). The whole ARTIST gets a Force Search roll-up. */}
      {item.arrKind === 'lidarr' ? (
        <section className="card admin-section">
          <div className="section-head">
            <h2>Albums</h2>
            {!tombstoned
              ? actionSlot({
                  scope: 'artist',
                  className: 'action-slot--roll',
                  fixButton: null,
                  searchButton: (
                    <MediaAction
                      action="forceSearch"
                      size="sm"
                      scopeLabel="All albums"
                      onFire={() =>
                        setAction({
                          mode: 'search',
                          target: { scope: 'artist', label: item.title },
                        })
                      }
                    />
                  ),
                })
              : null}
          </div>
          {childrenNotReady ?? (
            <ul className="child-list">
              {(children.data ?? []).map((child) => childRow(child, 'album'))}
            </ul>
          )}
        </section>
      ) : null}

      <section className="card admin-section">
        <h2>Details</h2>
        <dl className="meta-grid">
          <div>
            <dt>Quality profile</dt>
            <dd>{item.qualityProfileName}</dd>
          </div>
          {item.rootFolder !== null ? (
            <div>
              <dt>Root folder</dt>
              <dd className="url-cell">{item.rootFolder}</dd>
            </div>
          ) : null}
          <div>
            <dt>Size on disk</dt>
            <dd>{item.sizeOnDisk > 0 ? formatBytes(item.sizeOnDisk) : '—'}</dd>
          </div>
          <div>
            <dt>Files</dt>
            <dd>
              {item.onDiskFileCount}/{item.expectedFileCount}
            </dd>
          </div>
          <div>
            <dt>Tags</dt>
            <dd>
              {item.arrTags.length === 0 ? (
                '—'
              ) : (
                <span className="chips">
                  {item.arrTags.map((t) => (
                    <span key={t} className="chip">
                      {t}
                    </span>
                  ))}
                </span>
              )}
            </dd>
          </div>
          <div>
            <dt>Last synced</dt>
            <dd>{formatWhen(item.lastSeenAt)}</dd>
          </div>
        </dl>
      </section>

      {fixes.length > 0 ? (
        <section className="card admin-section">
          <h2>Fixes on this item</h2>
          <ul className="fix-list">
            {fixes.map((fix) => (
              <li key={fix.id} className="fix-list__row">
                <span className={`badge badge--${fixStatusTone(fix.status)}`} title={fix.searchOutcome?.message}>
                  {fix.runLabel ?? fix.searchOutcome?.label ?? FIX_STATUS_LABELS[fix.status] ?? fix.status}
                </span>
                <span className="fix-list__what">
                  {fix.targetLabel ?? 'Whole item'}
                  {fix.reason === 'auto' ? '' : ` — ${FIX_REASON_LABELS[fix.reason] ?? fix.reason}`}
                  {fix.reasonText ? `: ${fix.reasonText}` : ''}
                </span>
                <span className="muted fix-list__when">
                  {fix.requesterDisplayName ?? 'someone'} · {formatWhen(fix.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="card admin-section">
        <h2>History</h2>
        {timeline.length === 0 ? (
          <p className="muted">No recorded events yet.</p>
        ) : (
          <ol className="timeline">
            {timeline.map((event) => (
              <li key={event.id}>
                <span className="timeline__type">
                  {EVENT_TYPE_LABELS[event.eventType] ?? event.eventType}
                </span>
                <span className="timeline__detail">
                  {typeof event.payload.sourceTitle === 'string' ? event.payload.sourceTitle : null}
                  {event.eventType === 'fix_failed' && typeof event.payload.message === 'string'
                    ? event.payload.message
                    : null}
                  {event.eventType === 'requested' ? (
                    <> by {event.requestedByDisplayName ?? 'unattributed'}</>
                  ) : null}
                </span>
                <span className="muted timeline__when">
                  {formatWhen(event.occurredAt)} · {event.source}
                </span>
              </li>
            ))}
          </ol>
        )}
        {events.hasNextPage ? (
          <div className="load-more">
            <button
              type="button"
              className="btn sm"
              disabled={events.isFetchingNextPage}
              onClick={() => void events.fetchNextPage()}
            >
              {events.isFetchingNextPage ? 'Loading…' : 'Older events'}
            </button>
          </div>
        ) : null}
      </section>

      {/* PLAN-077 P7 — a report's guide names the report on every remedy it runs (the bridge resolves it on completion). */}
      <SeerrIssueLinkContext.Provider value={action?.seerrIssueId ?? null}>
      <FixDialog
        open={action?.mode === 'fix'}
        onClose={() => setAction(null)}
        item={{ id: item.id, arrKind: item.arrKind, title: item.title }}
        target={action?.mode === 'fix' ? action.target : null}
        onSubmitted={refresh}
        onSearched={registerSearch}
        play={item.play}
        initialReason={action?.mode === 'fix' ? (action.reason ?? null) : null}
        intro={action?.mode === 'fix' && action.intro ? <GuideIntro text={action.intro} /> : undefined}
        initialRemap={action?.mode === 'fix' ? (action.remap ?? null) : null}
        named={action?.mode === 'fix' ? (action.named ?? null) : null}
        onFixEpisode={
          onePress
            ? (episode) => {
                const seerrIssueId = action?.seerrIssueId ?? null;
                setAction(null);
                oneFix.press({ episodeId: episode.childId!, label: episode.label, seerrIssueId });
              }
            : undefined
        }
        fixOffered={(episodeId) => fixIsOffered(oneFix.status, episodeId)}
        onForceSearch={(t) => setAction({ mode: 'search', target: t, seerrIssueId: action?.seerrIssueId ?? null })}
      />
      <ForceSearchDialog
        open={action?.mode === 'search'}
        onClose={() => setAction(null)}
        item={{ id: item.id, arrKind: item.arrKind, title: item.title }}
        target={action?.mode === 'search' ? action.target : null}
        onSubmitted={registerSearch}
        intro={action?.mode === 'search' && action.intro ? <GuideIntro text={action.intro} /> : undefined}
      />
      </SeerrIssueLinkContext.Provider>
      <OnePressFixDialog
        mediaItemId={mediaItemId}
        title={item.title}
        fix={oneFix}
        onReport={(target) => {
          oneFix.close();
          setReporting(target);
        }}
      />
      {reporting !== null ? (
        <ReportProblemDialog mediaItemId={mediaItemId} title={item.title} target={reporting} onClose={() => setReporting(null)} />
      ) : null}
    </>
  );
}
