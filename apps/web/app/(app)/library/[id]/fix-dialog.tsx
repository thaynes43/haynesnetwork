'use client';

// DESIGN-005 D-15 / R-43..R-45 — the Fix dialog: episode/album target picker (live
// children via ledger.children, D-06), the mandatory reason taxonomy (free text only
// on Other), submit → fix.create → then the ADR-028 / D-20 LIVE progress view: the
// dialog polls fix.progress and walks the user through
// searching → queued → downloading% → importing → completed (or an honest
// nothing_found / stalled / failed terminal with a retry) instead of a static
// "a search is running" line. Closing the dialog is safe — the same state lives on
// the item's action slot (D-21).
import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { trpc } from '@/lib/trpc-client';
import { copyInQueue, describeGuideError } from '@/lib/app-error';
import type { FoundDownload, SearchLeftOut } from '@/lib/force-search-guide';
import {
  EPISODE_REPLACEMENT_FAILED,
  EPISODE_REPLACEMENT_REASON,
  episodeReplacementChoice,
  fixDoneLead,
  type LeftOutEpisode,
} from '@/lib/repair-guide';
import {
  FIX_REASON_LABELS,
  fixReasonsForKind,
  targetToInput,
  type ActionTarget,
  type ArrKindName,
  type FixReasonName,
} from '@/lib/media';
import { Modal } from '@/components/modal';
import {
  ActionProgressBlock,
  grainOf,
  useActionProgress,
  type ProgressSource,
  type SearchProgressInput,
} from '@/components/action-progress';
import { AlsoSearched, AskStaffAboutDownload, FixRefusedOutcome, FoundInQueue, SearchLeftOutEpisodes, SeasonLeftOut } from './queued-download';
import { RepairGuide, type GuideNamedAction, type GuidePlayTarget, type GuideRemapStart } from './repair-guide';
import { titleFlagText } from '@/lib/remap-guide';
import { useSeerrIssueLink } from '@/lib/seerr-issue-link-context';

export interface FixDialogProps {
  open: boolean;
  onClose: () => void;
  item: { id: string; arrKind: string; title: string };
  /**
   * The scoped target already chosen (per-episode / per-album / whole-season Fix from
   * the detail list). When present the picker is skipped and the scope is carried into
   * fix.create. null ⇒ the radarr movie (item scope).
   */
  target?: ActionTarget | null;
  /** Invalidate/refresh hooks after a successful submit. */
  onSubmitted: () => void;
  /** "Search again" started a search: the title page follows it too, and refreshes. */
  onSearched: (search: { input: SearchProgressInput }) => void;
  /** ADR-109 / DESIGN-055 D-09 — the title's "Watch on Plex" links, for the Repair Guide's Won't play triage. */
  play?: readonly GuidePlayTarget[];
  /**
   * DESIGN-055 D-10 / D-11 (PLAN-077 P3) — opened from a Seerr report: the reason the report's type points at
   * (Audio is Wrong language, Subtitles is Missing subtitles), preselected on "What's wrong?". The person still confirms.
   */
  initialReason?: FixReasonName | null;
  /** D-11 — a short note above the first question ("You reported this in Seerr. Here's what you can try first."). */
  intro?: ReactNode;
  /**
   * DESIGN-055 D-05 (PLAN-077 P4) — opened from a Title Check flag: the guide starts at the Episode Re-map preview with
   * this move (the file on one episode belongs on the one its name says). Ignored while the remedy is off.
   */
  initialRemap?: GuideRemapStart | null;
  /**
   * DESIGN-055 D-06 (PLAN-077 P5): open Force Search for one episode in place of the guide (the Release Pick sends a
   * download that needs a hand to Force Search, whose Import Check adds it).
   */
  onForceSearch?: (target: ActionTarget) => void;
  /** ADR-130 / DESIGN-055 D-16 — one of the "More" menu's actions, alone. */
  named?: GuideNamedAction | null;
  /** One-press Fix is on: Fix on one episode is this, and no longer a question of the guide. */
  onFixEpisode?: (target: ActionTarget) => void;
  fixOffered?: (episodeId: number) => boolean;
}

/**
 * ADR-109 / DESIGN-055 D-01 (PLAN-077 P1) — Fix opens the Repair Guide for a movie or a TV episode or season once any
 * of its remedies is on (`repair_guide_remedies`, read through `fix.guideConfig`); otherwise, and always for Music,
 * today's dialog. The guide mounts only while open, so each Fix starts from its first question.
 */
export function FixDialog(props: FixDialogProps) {
  const guide = trpc.fix.guideConfig.useQuery(undefined, { staleTime: 60_000 });
  const kind = props.item.arrKind;
  // With one-press Fix on, "More" and the episode picker are the guide's also while every one of its checks is off.
  const alone = props.onFixEpisode !== undefined && kind === 'sonarr' && (props.named != null || props.target == null);
  if (guide.data && (guide.data.guideOn || alone) && (kind === 'sonarr' || kind === 'radarr')) {
    return props.open ? (
      <RepairGuide
        open
        onClose={props.onClose}
        item={{ id: props.item.id, arrKind: kind, title: props.item.title }}
        target={props.target ?? null}
        play={props.play ?? []}
        remedies={guide.data.remedies}
        knownIssueServers={guide.data.knownIssueServers}
        onSubmitted={props.onSubmitted}
        onSearched={props.onSearched}
        initialReason={props.initialReason ?? null}
        intro={props.intro}
        remapOn={guide.data.remapOn}
        initialRemap={props.initialRemap ?? null}
        releasePickOn={guide.data.releasePickOn}
        onForceSearch={props.onForceSearch}
        named={props.named ?? null}
        onFixEpisode={props.onFixEpisode}
        fixOffered={props.fixOffered}
      />
    ) : null;
  }
  return <ClassicFixDialog {...props} />;
}

interface DoneState {
  fixRequestId: string;
  pathTaken: string;
  targetLabel: string | null;
  /** What was done before the search. */
  grabBlocked?: boolean;
  fileRemoved?: boolean;
  /** DESIGN-005 D-15 (OP1563) — a season Fix's episodes with a new copy already found or being repaired, and any pack left unblocked. */
  leftOut?: LeftOutEpisode[];
  packKept?: string[];
  packKeptForRepair?: boolean;
  /** OP1572 — the other missing episodes of a blocked download, searched for too (or not, when that failed). */
  alsoSearched?: string[];
  notAlsoSearched?: string[];
  packNotSearched?: string[];
  /** What "Search again" on a season left out (DESIGN-005 D-17, OP1563). */
  searchedAgain?: SearchLeftOut;
  /** The grain submitted — the "Search again" retry re-issues a search on it. */
  searchInput: SearchProgressInput;
}

function ClassicFixDialog({ open, onClose, item, target, onSubmitted, onSearched, initialReason, intro }: FixDialogProps) {
  const seerrLink = useSeerrIssueLink();
  const needsTarget = item.arrKind === 'sonarr' || item.arrKind === 'lidarr';
  const targetNoun = item.arrKind === 'sonarr' ? 'episode' : 'album';
  const preselected = target ?? null;
  // ADR-016 / D-19: the reason set is fixed by kind at dialog-open (Music excludes
  // 'missing_subtitles' — Bazarr covers movies/TV only). It never changes on interaction,
  // so no reflow-on-interaction (ADR-015 / hard rule 9).
  const reasons = fixReasonsForKind(item.arrKind as ArrKindName);

  const [targetChildId, setTargetChildId] = useState<number | ''>('');
  // DESIGN-055 D-10 — this dialog stays mounted and resets on close, so the reason is the person's pick, else the one a
  // Seerr report points at, else Won't play (derived, so a report's reason applies on every open).
  const [pickedReason, setReason] = useState<FixReasonName | null>(null);
  const reason: FixReasonName =
    pickedReason ?? (initialReason && reasons.includes(initialReason) ? initialReason : 'wont_play_corrupt');
  const scope = preselected?.scope ?? (item.arrKind === 'sonarr' ? 'episode' : undefined);
  const isEpisode = scope === 'episode';
  const episodeId = preselected?.childId ?? targetChildId;
  const titleFlags = trpc.fix.titleFlags.useQuery(
    { mediaItemId: item.id },
    { enabled: open && isEpisode && episodeId !== '', staleTime: 60_000, retry: false, refetchOnWindowFocus: true },
  );
  const episodeFlag = isEpisode && episodeId !== '' ? titleFlags.data?.flags.find((flag) => flag.episodeIds.includes(episodeId)) : undefined;
  const episodeTitleFlag = episodeFlag ? titleFlagText(episodeFlag) : null;
  const replacement = episodeReplacementChoice(scope, reason, episodeFlag !== undefined);
  const [describingOther, setDescribingOther] = useState(false);
  const replacementFailure = `${EPISODE_REPLACEMENT_FAILED}. ${EPISODE_REPLACEMENT_REASON}`;
  const [reasonText, setReasonText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<DoneState | null>(null);
  // After a retry the live anchor is the NEW search event, not the old fix row
  // (whose found-nothing window already elapsed) — so the poll source swaps.
  const [retried, setRetried] = useState(false);
  /** "Search again" found a download that was already there. */
  const [onItsWay, setOnItsWay] = useState<FoundDownload | null>(null);

  // Only fetch the live picker when we need a target AND one wasn't handed in.
  const children = trpc.ledger.children.useQuery(
    { mediaItemId: item.id },
    { enabled: open && needsTarget && preselected === null },
  );
  /** One per opening: an answer to something sent before the dialog was closed does not land in the next one. */
  const visit = useRef(0);
  const create = trpc.fix.create.useMutation({
    onMutate: () => visit.current,
    onError: (err, _variables, sentIn) => {
      if (sentIn === visit.current) setError(copyInQueue(err) ? null : describeGuideError(err));
    },
    onSuccess: (result, variables, sentIn) => {
      onSubmitted();
      if (sentIn !== visit.current) return;
      setError(null);
      setDone({
        fixRequestId: result.id,
        pathTaken: result.pathTaken,
        targetLabel: result.targetLabel,
        grabBlocked: result.grabBlocked,
        fileRemoved: result.fileRemoved,
        leftOut: result.leftOut,
        packKept: result.packKept,
        packKeptForRepair: result.packKeptForRepair,
        alsoSearched: result.alsoSearched,
        notAlsoSearched: result.notAlsoSearched,
        packNotSearched: result.packNotSearched,
        searchInput: grainOf(variables),
      });
    },
  });
  /** Named from what was sent, not from what the picker shows now. */
  const sentLabel =
    preselected?.label ??
    children.data?.find((c) => c.arrChildId === create.variables?.targetChildId)?.label ??
    item.title;
  const utils = trpc.useUtils();
  const retrySearch = trpc.fix.forceSearch.useMutation({
    onMutate: () => visit.current,
    onError: (err, _variables, sentIn) => {
      if (sentIn === visit.current) setError(describeGuideError(err));
    },
    onSuccess: (result, variables, sentIn) => {
      // The dialog may have been closed meanwhile: the page is still told, but the next Fix starts clean.
      const here = sentIn === visit.current;
      if (here) setError(null);
      if (result.outcome === 'on_its_way' || result.outcome === 'stopped') {
        // Nothing was searched, so there is no new search to follow: follow what is already there.
        if (here) {
          const searched = result.leftOut ? result : undefined;
          setOnItsWay({ state: result.outcome, download: result.download ?? null, at: Date.now(), searched });
        }
        onSubmitted();
        return;
      }
      if (here) {
        setRetried(true);
        setDone((d) => d && { ...d, searchedAgain: result });
      }
      // The retry may reuse a search query that already stopped on a terminal —
      // invalidate so the fresh anchor is fetched and polling re-arms.
      void utils.fix.searchProgress.invalidate();
      onSearched({ input: grainOf(variables) });
    },
  });

  // Bazarr subtitle fixes have no *arr queue/import to watch — they keep the
  // static fire-and-forget copy (mirrors the completeFixRequests exclusion).
  const isSubtitlePath = done?.pathTaken === 'bazarr_subtitle';
  const source: ProgressSource | null =
    open && done !== null && !isSubtitlePath
      ? retried
        ? { kind: 'search', input: done.searchInput }
        : { kind: 'fix', fixRequestId: done.fixRequestId }
      : null;
  const live = useActionProgress(source, { onTerminal: () => onSubmitted() });

  function reset() {
    visit.current += 1;
    create.reset();
    retrySearch.reset();
    setTargetChildId('');
    setReason(null);
    setReasonText('');
    setDescribingOther(false);
    setError(null);
    setDone(null);
    setRetried(false);
    setOnItsWay(null);
  }

  function close() {
    reset();
    onClose();
  }

  function submit() {
    setError(null);
    // The preselected scope (episode/album/season/item) drives the mutation; the picker
    // is the fallback for a bare sonarr/lidarr Fix and always resolves to a single child.
    let scopeInput: ReturnType<typeof targetToInput>;
    if (preselected !== null) {
      scopeInput = targetToInput(preselected);
    } else if (needsTarget) {
      if (targetChildId === '') {
        setError(`Pick the ${targetNoun} that needs fixing first.`);
        return;
      }
      scopeInput = {
        scope: item.arrKind === 'sonarr' ? 'episode' : 'album',
        targetChildId,
      };
    } else {
      scopeInput = {}; // radarr movie (item scope)
    }
    if (replacement === 'replace') {
      setError(replacementFailure);
      return;
    }
    if (replacement === 'choose' && !describingOther) {
      setDescribingOther(true);
      return;
    }
    if (reason === 'other' && reasonText.trim() === '') {
      setError('Tell us what is wrong. A few words are enough.');
      return;
    }
    create.mutate({
      mediaItemId: item.id,
      ...scopeInput,
      reason,
      ...(reason === 'other' ? { reasonText: reasonText.trim() } : {}),
      ...seerrLink,
    });
  }

  const refusal = copyInQueue(create.error);

  return (
    <Modal
      open={open}
      title={`Fix ${item.title}`}
      onClose={close}
      // Errors ride a pinned aria-live slot above the scrolling body so the alert never
      // squeezes the reason list into a cut-off scrollbox (owner UX nitpick).
      banner={
        error ? (
          <p className="alert">{error}</p>
        ) : null
      }
    >
      {intro && !done && refusal === null ? intro : null}
      <FixRefusedOutcome
        refusal={refusal}
        message={describeGuideError(create.error)}
        askStaff={
          <AskStaffAboutDownload
            input={create.variables ?? { mediaItemId: item.id }}
            label={sentLabel}
            download={null}
          />
        }
        onDone={close}
      />
      {refusal !== null ? null : done ? (
        <div className="fix-done">
          <p className="fix-done__lead">
            {fixDoneLead({ ...done, language: null, foundInQueue: onItsWay !== null })}
          </p>
          {done.targetLabel ? <p className="muted">Target: {done.targetLabel}</p> : null}
          <SeasonLeftOut mediaItemId={item.id} leftOut={retried || onItsWay ? undefined : done.leftOut} packKept={done.packKept} packKeptForRepair={done.packKeptForRepair} />
          <AlsoSearched done={done} />
          {isSubtitlePath ? (
            <p className="muted">
              Subtitle downloads finish on their own — nothing else to watch here.
            </p>
          ) : (
            <>
              {onItsWay ? (
                <FoundInQueue
                  found={onItsWay}
                  label={done.targetLabel ?? item.title}
                  input={done.searchInput}
                  onLeft={() => onSubmitted()}
                />
              ) : (
                <>
                  <SearchLeftOutEpisodes mediaItemId={item.id} found={done.searchedAgain ?? {}} label={done.targetLabel ?? item.title} />
                  <ActionProgressBlock
                    progress={live.progress}
                    pending={live.pending}
                    checkFailed={live.checkFailed}
                    kind={item.arrKind as ArrKindName}
                    onRetry={() => retrySearch.mutate({ ...done.searchInput })}
                    retryLabel="Search again"
                    retryPending={retrySearch.isPending}
                    staffAbout={{
                      mediaItemId: item.id,
                      episodeId: item.arrKind === 'sonarr' ? (done.searchInput.targetChildId ?? null) : null,
                      label: done.targetLabel ?? item.title,
                    }}
                  />
                  <p className="muted">
                    You can close this. The live status stays on the title and under{' '}
                    <Link href="/my-fixes">My Fixes</Link>.
                  </p>
                </>
              )}
            </>
          )}
          <div className="form-actions">
            <button type="button" className="btn primary" onClick={close}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          className="admin-form fix-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {needsTarget && preselected !== null ? (
            <p className="fix-target">
              Fixing <strong>{preselected.label}</strong>
            </p>
          ) : null}

          {needsTarget && preselected === null ? (
            <label className="field">
              <span>Which {targetNoun}?</span>
              {children.isLoading ? (
                <span className="muted">Loading {targetNoun}s…</span>
              ) : children.error ? (
                <span className="field-error">
                  Could not load the {targetNoun} list. {describeGuideError(children.error)}
                </span>
              ) : (
                <select
                  required
                  disabled={create.isPending}
                  value={targetChildId}
                  onChange={(e) => {
                    setTargetChildId(e.target.value === '' ? '' : Number(e.target.value));
                    if (isEpisode) {
                      setDescribingOther(false);
                      setReasonText('');
                    }
                  }}
                >
                  <option value="">Select a {targetNoun}…</option>
                  {(children.data ?? []).map((child) => (
                    <option key={child.arrChildId} value={child.arrChildId}>
                      {child.label}
                      {child.hasFile ? '' : ' (not on disk)'}
                    </option>
                  ))}
                </select>
              )}
            </label>
          ) : null}

          {episodeTitleFlag ? <p>{episodeTitleFlag}.</p> : null}
          <fieldset className="field">
            <legend>What is wrong? (required)</legend>
            <ul className="check-list">
              {reasons.map((value) => (
                <li key={value}>
                  <label className="check-row">
                    <input
                      type="radio"
                      name="fix-reason"
                      value={value}
                      checked={reason === value}
                      onChange={() => {
                        setReason(value);
                        if (describingOther) {
                          setDescribingOther(false);
                          setReasonText('');
                        }
                      }}
                    />
                    <span>
                      {value === 'wrong_content' && scope === 'episode'
                        ? 'This file plays the wrong episode or show'
                        : value === 'other' && isEpisode ? 'Something else' : FIX_REASON_LABELS[value]}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>


          {reason === 'other' && (!isEpisode || (replacement === 'choose' && describingOther)) ? (
            <label className="field">
              <span>{isEpisode ? 'Describe the different issue' : 'Tell us more'}</span>
              <textarea
                required
                maxLength={500}
                rows={3}
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
                placeholder="What exactly is broken?"
              />
            </label>
          ) : null}

          <div className="form-actions">
            {replacement === 'choose' && !describingOther ? (
              <button
                type="button"
                className="btn"
                disabled={create.isPending || (preselected === null && targetChildId === '')}
                onClick={() => setError(replacementFailure)}
              >
                Replace this episode&rsquo;s file
              </button>
            ) : null}
            <button type="submit" className="btn primary" disabled={create.isPending}>
              {create.isPending ? 'Submitting…' : replacement === 'choose' && !describingOther ? 'Continue with a different issue' : 'Submit fix'}
            </button>
            <button type="button" className="btn" disabled={create.isPending} onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
