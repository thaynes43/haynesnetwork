'use client';

// ADR-109 / DESIGN-055 D-01, D-08, D-09 (PLAN-077 P1) — the Repair Guide behind Fix, with the P1 remedies:
//   • Won't play triage: did the person's play reach our servers (Playback Evidence, T-309)?
//   • Wrong language: is the wanted audio already in the file? Then nothing is removed.
//   • The season guard: pick the episodes that are wrong; a pack that also holds fine episodes is left alone.
//   • The Replacement Preview: before a delete, the release that would replace the file; the Same Release, or nothing
//     at all, is refused.
// It asks one question at a time, shows what it found and what it will do, and acts only after the person confirms,
// ticking every line that would be gone afterwards (never pre-ticked). Each remedy follows its kill switch
// (`repair_guide_remedies`): a remedy that is off is skipped, and with every remedy off the classic Fix dialog opens.
//
// ADR-109 C-02 / DESIGN-055 D-04 (PLAN-077 P4) — with the `episode_remap` remedy on, "What's wrong?" on an episode gains
// "It's a different episode of this show" and a season gains "They're all off by one"; both open the Episode Re-map
// (episode-remap.tsx), which moves the existing files onto the right episodes. A Title Check flag on the title page opens
// the guide straight at that step with the move chosen.
//
// ADR-109 C-07 / DESIGN-055 D-08 (PLAN-077 P6) — Wrong language, language-aware: when the file has the wanted audio, the
// guide names the track to pick and how, on each kind of player, and (the `audio_preference` remedy, owner ruling Q-03)
// offers to set the show's preferred audio language in Plex when that language is the show's original one. When the file
// lacks it, the preview is the Language Replace (`language_search`): the release with that audio that would replace it.
//
// Hard rule 8: the guide is a Modal (an explanatory multi-step confirm). Hard rule 9: the dialog has a fixed height
// (`modal--guide`) and only its body scrolls, so a step that replaces another never moves anything else. Copy follows
// the owner's rules: plain, friendly, no em-dashes, no names, links where there is somewhere to go.
import Link from 'next/link';
import { Fragment, useMemo, useRef, useState, type ReactNode } from 'react';
import { ConsumeLink, MEDIA_ACTIONS, MediaAction, type MediaActionType } from '@hnet/ui';
import { trpc, type RouterOutputs } from '@/lib/trpc-client';
import { ticketComposeHref } from '@/lib/ticket-compose-link';
import { appCodeOf, canTryAgain, copyInQueue, describeGuideError } from '@/lib/app-error';
import type { FoundDownload, SearchLeftOut } from '@/lib/force-search-guide';
import {
  FIX_REASON_LABELS,
  fixReasonsForKind,
  targetToInput,
  type ActionTarget,
  type FixReasonName,
} from '@/lib/media';
import {
  EPISODE_REPLACEMENT_FAILED,
  EPISODE_REPLACEMENT_REASON,
  GUIDE_REASON_LABELS,
  OTHER_AUDIO_LANGUAGES,
  confirmFieldsFor,
  andList,
  confirmLabelFor,
  describeRelease,
  episodeReplacementChoice,
  filesLacking,
  firstGuideStep,
  fixDoneLead,
  goneLinesFor,
  heldBackText,
  leftOutHeading,
  onlyMissingText,
  languageUnblockedText,
  packQueuedText,
  packStaysWith,
  packStuckLines,
  joinServerNames,
  languagePlans,
  orderPlayTargets,
  ordinal,
  refusalFor,
  remapChoiceOn,
  stepAfterChoice,
  stepAfterLanguage,
  stepAfterTriage,
  trackAdvice,
  type GuidePlan,
  type GuideRefusal,
  type GuideRemedies,
  type GuideStep,
  type LeftOutEpisode,
} from '@/lib/repair-guide';
import { REMAP_CHOICE_LABELS, remapKindFor, titleFlagText } from '@/lib/remap-guide';
import { Modal } from '@/components/modal';
import {
  ActionProgressBlock,
  grainOf,
  useActionProgress,
  type ProgressSource,
  type SearchProgressInput,
} from '@/components/action-progress';
import { EpisodeRemap } from './episode-remap';
import { AlsoSearched, AskStaffAboutDownload, FixRefusedOutcome, FoundInQueue, LeftOutEpisodes, SearchLeftOutEpisodes, SeasonLeftOut } from './queued-download';
import { useSeerrIssueLink } from '@/lib/seerr-issue-link-context';

export type { GuideRemedies };

/** DESIGN-055 D-05 — a Title Check flag: the file on `fromEpisodeId` belongs on `toEpisodeId` (its name says so). */
export interface GuideRemapStart {
  seasonNumber: number;
  fromEpisodeId: number;
  toEpisodeId: number;
}

/**
 * ADR-130 / DESIGN-055 D-16, "Where the old choices go" — with one-press Fix on, what this guide used to ask on an episode is
 * an action of its own in the row's "More" menu. Each opens the guide on its one step and never leads into the questions.
 */
export type GuideNamedAction = Extract<MediaActionType, 'playbackHelp' | 'audioLanguage' | 'findSubtitles' | 'moveEpisode'>;
const NAMED: Record<GuideNamedAction, { step: GuideStep; reason: FixReasonName }> = {
  playbackHelp: { step: 'playback', reason: 'wont_play_corrupt' },
  audioLanguage: { step: 'language', reason: 'wrong_language' },
  findSubtitles: { step: 'confirm', reason: 'missing_subtitles' },
  moveEpisode: { step: 'remap', reason: 'wrong_content' },
};

export interface GuidePlayTarget {
  label: string;
  url: string;
  serverSlug: string;
  serverName: string;
}

export interface RepairGuideProps {
  open: boolean;
  onClose: () => void;
  item: { id: string; arrKind: 'sonarr' | 'radarr'; title: string };
  /** The chosen episode or season (null: the movie, or a bare TV Fix that picks an episode first). */
  target: ActionTarget | null;
  /** The person's "Watch on Plex" links for this title (ADR-047), for Won't play triage. */
  play: readonly GuidePlayTarget[];
  remedies: GuideRemedies;
  knownIssueServers: readonly string[];
  onSubmitted: () => void;
  /** "Search again" started a search: the title page follows it too, and refreshes. */
  onSearched: (search: { input: SearchProgressInput }) => void;
  /** DESIGN-055 D-10 (PLAN-077 P3) — opened from a Seerr report: the reason its type points at, preselected. */
  initialReason?: FixReasonName | null;
  /** D-11 — a short note above the guide's steps when it opened from a Seerr report. */
  intro?: ReactNode;
  /** DESIGN-055 D-04 (PLAN-077 P4) — the `episode_remap` remedy: the guide offers moving files onto the right episodes. */
  remapOn?: boolean;
  /** D-05 — opened from a Title Check flag: start at the re-map preview with this move. */
  initialRemap?: GuideRemapStart | null;
  /** DESIGN-055 D-06 (PLAN-077 P5): the `release_pick` remedy, offered on each episode a re-map leaves empty. */
  releasePickOn?: boolean;
  /** Closes the guide and opens Force Search for one episode (the Release Pick's way to add a download). */
  onForceSearch?: (target: ActionTarget) => void;
  /** One of the "More" menu's actions (needs a target). */
  named?: GuideNamedAction | null;
  /** One-press Fix is on: starts it on an episode, in place of this dialog. */
  onFixEpisode?: (target: ActionTarget) => void;
  /** Whether Fix is offered on that episode now. */
  fixOffered?: (episodeId: number) => boolean;
}

interface DoneState {
  fixRequestId: string;
  pathTaken: string;
  targetLabel: string | null;
  searchInput: SearchProgressInput;
  /** DESIGN-055 D-08 rule 4 — the Language Replace's grab (null: it fell back to a search). */
  grabbedRelease?: string | null;
  /** What was done before the search. */
  grabBlocked?: boolean;
  fileRemoved?: boolean;
  mayFindOldRelease?: boolean;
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
}

type AudioPreview = RouterOutputs['fix']['audioPreference'];
type AudioResult = RouterOutputs['fix']['setAudioPreference'];

const ACCOUNT_SETTINGS_URL = 'https://app.plex.tv/desktop/#!/settings/account';

/** A language's name for the guide: from the file's own list, the common list, else the code in capitals. */
function languageName(code: string, found: ReadonlyArray<{ code: string; name: string }>): string {
  return (
    found.find((l) => l.code === code)?.name ??
    [{ code: 'eng', name: 'English' }, ...OTHER_AUDIO_LANGUAGES].find((l) => l.code === code)?.name ??
    code.toUpperCase()
  );
}

/**
 * DESIGN-055 D-08 rule 3 — which track to pick and how, on each kind of player. Plain and specific: the track as Plex
 * names it when it could be read, its place among the file's audio tracks, and where the audio menu is on a browser, a
 * phone and a TV.
 */
function TrackHelp({ name, wanted, preview }: { name: string; wanted: string; preview: AudioPreview | undefined }) {
  const advice = preview?.tracks ? trackAdvice(preview.tracks.tracks, wanted) : null;
  return (
    <>
      <h4 className="repair-guide__subhead">Which track to pick</h4>
      {advice ? (
        <p>
          Choose <strong>{advice.pick}</strong>, the {ordinal(advice.position)} of {advice.total} audio tracks
          {advice.playsFirst ? (
            <>
              . The file marks <strong>{advice.playsFirst}</strong> as its main track, which is why that one plays first
            </>
          ) : null}
          .
        </p>
      ) : (
        <p>
          Choose the audio track whose name starts with <strong>{name}</strong>.
        </p>
      )}
      <h4 className="repair-guide__subhead">How to switch it</h4>
      <ul className="repair-guide__how">
        <li>
          <strong>Web browser or the Plex desktop app:</strong>{' '}
          {'open the episode or movie, choose the track in the Audio menu under its summary, then press play. While it plays, the same choice is in the player’s audio and subtitle settings.'}
        </li>
        <li>
          <strong>Phone or tablet:</strong> while it plays, tap the screen, open the audio and subtitle settings, and
          choose it under Audio.
        </li>
        <li>
          <strong>TV or streaming box:</strong> while it plays, press Up or Down on the remote (on Apple TV, swipe down)
          to show the player options, then open Audio and choose it.
        </li>
      </ul>
      <p className="muted">
        Plex remembers the track you pick for that file. To have Plex pick {name}
        {' by itself everywhere, turn on “Automatically select audio and subtitle tracks” and set your preferred audio language in your '}
        <a href={ACCOUNT_SETTINGS_URL} target="_blank" rel="noopener noreferrer">
          Plex account settings
        </a>
        . The <Link href="/about#watching">Watching Movies &amp; TV</Link> guide lists the recommended settings.
      </p>
    </>
  );
}

export function RepairGuide({
  open,
  onClose,
  item,
  target,
  play,
  remedies,
  knownIssueServers,
  onSubmitted,
  onSearched,
  initialReason = null,
  intro,
  remapOn = false,
  initialRemap = null,
  releasePickOn = false,
  onForceSearch,
  named = null,
  onFixEpisode,
  fixOffered,
}: RepairGuideProps) {
  const seerrLink = useSeerrIssueLink();
  const isTv = item.arrKind === 'sonarr';
  const planning = remedies.replacement_preview || remedies.season_guard;
  const remapStart = remapOn && initialRemap !== null && target?.scope === 'episode';
  const firstStep = named
    ? NAMED[named].step
    : firstGuideStep({
        isTv,
        hasTarget: target !== null,
        isSeason: target?.scope === 'season',
        remedies,
        remapStart,
      });

  const [step, setStep] = useState<GuideStep>(firstStep);
  const [pickedChild, setPickedChild] = useState<number | ''>('');
  const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set());
  const [reason, setReason] = useState<FixReasonName>(
    named
      ? NAMED[named].reason
      : initialReason && fixReasonsForKind(item.arrKind).includes(initialReason)
        ? initialReason
        : 'wont_play_corrupt',
  );
  const [reasonText, setReasonText] = useState('');
  const [wanted, setWanted] = useState<string>('eng');
  const [packChoice, setPackChoice] = useState<'replace' | 'block'>('replace');
  const [acks, setAcks] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<DoneState | null>(null);
  const [retried, setRetried] = useState(false);
  /** "Search again" found a download that was already there. */
  const [onItsWay, setOnItsWay] = useState<FoundDownload | null>(null);
  const [audioDone, setAudioDone] = useState<AudioResult | null>(null);
  // DESIGN-055 D-04 — the re-map chosen on "What's wrong?", and the question its Back returns to.
  const [remapPicked, setRemapPicked] = useState(false);
  const [remapBack, setRemapBack] = useState<GuideStep>(firstStep);

  const children = trpc.ledger.children.useQuery(
    { mediaItemId: item.id },
    { enabled: open && step === 'pick' },
  );
  const picked = (children.data ?? []).find((c) => c.arrChildId === pickedChild);
  const effectiveTarget: ActionTarget | null =
    target ??
    (isTv && pickedChild !== '' ? { scope: 'episode', childId: pickedChild, label: picked?.label ?? '' } : null);
  const scopeInput = targetToInput(effectiveTarget);
  const isSeason = effectiveTarget?.scope === 'season';
  const isEpisode = effectiveTarget?.scope === 'episode';
  const titleFlags = trpc.fix.titleFlags.useQuery(
    { mediaItemId: item.id },
    { enabled: open && isEpisode, staleTime: 60_000, retry: false, refetchOnWindowFocus: true },
  );
  const episodeId = effectiveTarget?.scope === 'episode' ? effectiveTarget.childId : undefined;
  const episodeFlag = episodeId === undefined
    ? undefined
    : titleFlags.data?.flags.find((flag) => flag.episodeIds.includes(episodeId));
  const episodeTitleFlag = episodeFlag ? titleFlagText(episodeFlag) : null;
  const remapKind = remapKindFor({ remapOn, arrKind: item.arrKind, target: effectiveTarget });
  const reasonRemapKind = isEpisode ? 'single' : remapChoiceOn('reason', remapKind, remedies) ? remapKind : null;
  const canOfferMove = remapKind === 'single' && titleFlags.isSuccess && (episodeFlag?.movable ?? true);
  const episodeReplacement = episodeReplacementChoice(effectiveTarget?.scope, reason, episodeFlag !== undefined);
  const episodeIds = isSeason && remedies.season_guard && chosen.size > 0 ? [...chosen].sort((a, b) => a - b) : undefined;

  const seasonChoices = trpc.fix.seasonChoices.useQuery(
    { mediaItemId: item.id, seasonNumber: effectiveTarget?.seasonNumber ?? 0 },
    { enabled: open && step === 'episodes' && isSeason, staleTime: 60_000, retry: false },
  );
  const evidence = trpc.fix.playbackEvidence.useQuery(
    { mediaItemId: item.id },
    { enabled: open && step === 'playback', staleTime: 30_000, retry: false, refetchOnWindowFocus: false },
  );
  const audio = trpc.fix.audioLanguages.useQuery(
    { mediaItemId: item.id, ...scopeInput },
    {
      enabled: open && (step === 'language' || step === 'language-present'),
      staleTime: 60_000,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );
  const languagePlan = languagePlans(reason, remedies);
  const audioPref = trpc.fix.audioPreference.useQuery(
    { mediaItemId: item.id, ...scopeInput, wantedLanguage: wanted },
    {
      enabled: open && (step === 'language-present' || step === 'language-set'),
      staleTime: 60_000,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );
  const setPref = trpc.fix.setAudioPreference.useMutation({
    onError: (err) => setError(describeGuideError(err)),
    onSuccess: (result) => {
      setError(null);
      setAudioDone(result);
      setStep('language-set');
      // The stored preference changed: the next look at this title reads it again instead of the cached offer.
      void utils.fix.audioPreference.invalidate();
      onSubmitted();
    },
  });
  const previewInput = {
    mediaItemId: item.id,
    ...scopeInput,
    reason,
    ...(episodeIds ? { episodeIds } : {}),
    ...(packChoice === 'replace' && !isSeason ? { replaceFile: true } : {}),
    ...(languagePlan ? { wantedLanguage: wanted } : {}),
  };
  const preview = trpc.fix.preview.useQuery(previewInput, {
    enabled: open && step === 'preview' && (planning || languagePlan),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const utils = trpc.useUtils();
  const create = trpc.fix.create.useMutation({
    onError: (err) => {
      setError(copyInQueue(err) ? null : describeGuideError(err));
      if (appCodeOf(err) === 'FIX_PLAN_CHANGED') {
        setAcks(new Set());
        void utils.fix.preview.invalidate();
      }
    },
    onSuccess: (result, variables) => {
      setError(null);
      setDone({
        fixRequestId: result.id,
        pathTaken: result.pathTaken,
        targetLabel: result.targetLabel,
        grabbedRelease: result.grabbedRelease,
        grabBlocked: result.grabBlocked,
        fileRemoved: result.fileRemoved,
        mayFindOldRelease: result.mayFindOldRelease,
        leftOut: result.leftOut,
        packKept: result.packKept,
        packKeptForRepair: result.packKeptForRepair,
        alsoSearched: result.alsoSearched,
        notAlsoSearched: result.notAlsoSearched,
        packNotSearched: result.packNotSearched,
        searchInput: grainOf(variables),
      });
      setStep('done');
      onSubmitted();
    },
  });
  /** One per opening, as in the classic dialog: an answer that lands after a close changes only the title page. */
  const visit = useRef(0);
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
      void utils.fix.searchProgress.invalidate();
      onSearched({ input: grainOf(variables) });
    },
  });
  /** A copy was found but its download has stopped: the way on is staff (DESIGN-005 D-15). */
  const askStaffStopped = (
    <AskStaffAboutDownload
      input={{ mediaItemId: item.id, ...scopeInput }}
      label={effectiveTarget?.label ?? item.title}
      download={null}
    />
  );
  const isSubtitlePath = done?.pathTaken === 'bazarr_subtitle';
  const source: ProgressSource | null =
    open && done !== null && !isSubtitlePath
      ? retried
        ? { kind: 'search', input: done.searchInput }
        : { kind: 'fix', fixRequestId: done.fixRequestId }
      : null;
  const live = useActionProgress(source, { onTerminal: () => onSubmitted() });

  function close() {
    visit.current += 1;
    setStep(firstStep);
    setPickedChild('');
    setChosen(new Set());
    setReason('wont_play_corrupt');
    setReasonText('');
    setWanted('eng');
    setPackChoice('replace');
    setAcks(new Set());
    setError(null);
    setDone(null);
    setRetried(false);
    setOnItsWay(null);
    setAudioDone(null);
    setRemapPicked(false);
    setRemapBack(firstStep);
    onClose();
  }

  function go(next: GuideStep) {
    setError(null);
    setAcks(new Set());
    setStep(next);
  }

  /** After the triage steps: the preview when a planning remedy is on, else today's confirm. */
  function afterTriage() {
    go(stepAfterTriage(reason, remedies));
  }

  function afterReason() {
    if (isEpisode && (remapPicked || reason === 'other') && titleFlags.isPending) return;
    if (remapPicked) {
      if (isEpisode) {
        go(canOfferMove ? 'episode-repair-choice' : 'episode-replacement');
        return;
      }
      if (reasonRemapKind === 'shift') {
        setRemapBack('reason');
        go(stepAfterChoice('remap', remedies));
        return;
      }
    }
    if (episodeReplacement !== null) {
      go(episodeReplacement === 'replace' ? 'episode-replacement' : 'episode-repair-choice');
      return;
    }
    advanceReason();
  }

  function advanceReason() {
    if (reason === 'other' && reasonText.trim() === '') {
      setError('Tell us what is wrong. A few words are enough.');
      return;
    }
    go(stepAfterChoice(reason, remedies));
  }

  function submit(extra: Record<string, unknown> = {}) {
    setError(null);
    create.mutate({
      mediaItemId: item.id,
      ...scopeInput,
      reason,
      ...(reason === 'other' ? { reasonText: reasonText.trim() } : {}),
      ...(reason === 'wrong_language' && remedies.language_check ? { wantedLanguage: wanted } : {}),
      ...extra,
      ...seerrLink,
    });
  }

  // A copy is already in the queue, found by the preview or by the press itself: the outcome takes the step's place.
  const refused =
    [create.error, step === 'preview' && !preview.isFetching ? preview.error : null].find((e) => copyInQueue(e) !== null) ?? null;
  const plan: GuidePlan | null = preview.data?.plan ?? null;
  const goneLines = useMemo(() => goneLinesFor(plan), [plan]);
  const refusal = refusalFor(plan, remedies);
  const allAcked = goneLines.every((l) => acks.has(l.key));
  const confirmLabel = confirmLabelFor(plan);

  const reasons = fixReasonsForKind(item.arrKind);
  const targetLine = effectiveTarget ? (
    <p className="fix-target">
      {named ? null : 'Fixing '}
      <strong>{effectiveTarget.label}</strong>
    </p>
  ) : null;

  const sortedPlay = orderPlayTargets(play, knownIssueServers);
  const watchLinks =
    sortedPlay.length > 0 ? (
      <div className="repair-guide__links">
        {sortedPlay.map((t) => (
          <ConsumeLink key={t.url} label={`Watch on ${t.serverName}`} url={t.url} variant="outline" />
        ))}
      </div>
    ) : (
      <p className="muted">This title isn&rsquo;t on a Plex library you can open.</p>
    );

  /** Playback help's way on: Fix itself, where it is offered. Nothing for the guide of a movie or a season. */
  const fixInstead =
    named && effectiveTarget?.childId !== undefined && onFixEpisode && fixOffered?.(effectiveTarget.childId) ? (
      <MediaAction action="fix" onFire={() => onFixEpisode(effectiveTarget)} />
    ) : null;

  const ev = evidence.data;
  const reachedNames = ev ? joinServerNames(ev.servers, ev.serverNames) : '';

  const body = (() => {
    switch (step) {
      case 'pick':
        return (
          <div className="repair-guide__step">
            <h3 className="repair-guide__question">Which episode needs fixing?</h3>
            {children.isLoading ? (
              <p className="muted">Loading episodes…</p>
            ) : children.error ? (
              <p className="alert">Could not load the episode list. {describeGuideError(children.error)}</p>
            ) : (
              <label className="field">
                <span className="sr-only">Episode</span>
                <select
                  value={pickedChild}
                  onChange={(e) => setPickedChild(e.target.value === '' ? '' : Number(e.target.value))}
                >
                  <option value="">Select an episode…</option>
                  {(children.data ?? [])
                    .filter((c) => c.hasFile)
                    .map((c) => (
                      <option key={c.arrChildId} value={c.arrChildId}>
                        {c.label}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <div className="form-actions">
              {onFixEpisode ? (
                <MediaAction
                  action="fix"
                  disabled={effectiveTarget?.childId === undefined || fixOffered?.(effectiveTarget.childId) === false}
                  onFire={() => effectiveTarget && onFixEpisode(effectiveTarget)}
                />
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  disabled={pickedChild === ''}
                  onClick={() => go('reason')}
                >
                  Next
                </button>
              )}
            </div>
          </div>
        );

      case 'episodes':
        return (
          <div className="repair-guide__step">
            {targetLine}
            <h3 className="repair-guide__question">Which episodes are wrong?</h3>
            <p className="muted">Pick only the ones that are wrong. The rest stay as they are.</p>
            {seasonChoices.isLoading ? (
              <p className="muted">Loading the season…</p>
            ) : seasonChoices.error ? (
              <p className="alert">Could not load the season. {describeGuideError(seasonChoices.error)}</p>
            ) : (seasonChoices.data ?? []).length === 0 ? (
              <p className="muted">No episode of this season is on disk, so there is nothing to fix.</p>
            ) : (
              <ul className="check-list repair-guide__episodes">
                {(seasonChoices.data ?? []).map((ep) => (
                  <li key={ep.episodeId}>
                    <label className="check-row repair-guide__episode">
                      <input
                        type="checkbox"
                        checked={chosen.has(ep.episodeId)}
                        onChange={(e) => {
                          const next = new Set(chosen);
                          if (e.target.checked) next.add(ep.episodeId);
                          else next.delete(ep.episodeId);
                          setChosen(next);
                        }}
                      />
                      <span className="repair-guide__episode-text">
                        <span>{ep.label}</span>
                        <span className="muted repair-guide__release">
                          {ep.releaseName ?? 'No download record'}
                        </span>
                      </span>
                      {ep.downloadEpisodes > 1 ? (
                        <span className="badge badge--muted">Pack of {ep.downloadEpisodes}</span>
                      ) : null}
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {remapChoiceOn('episodes', remapKind, remedies) ? (
              <section className="repair-guide__group">
                <h4>Or are they all off by one?</h4>
                <p className="muted remap-guide__note">
                  When each file plays the episode next to it, nothing needs downloading: the files can be moved onto the
                  right episodes.
                </p>
              </section>
            ) : null}
            <div className="form-actions">
              {remapChoiceOn('episodes', remapKind, remedies) ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setRemapBack('episodes');
                    go('remap');
                  }}
                >
                  They&rsquo;re all off by one
                </button>
              ) : null}
              <button type="button" className="btn primary" disabled={chosen.size === 0} onClick={() => go('reason')}>
                Next
              </button>
            </div>
          </div>
        );

      case 'reason':
        return (
          <form
            className="admin-form fix-form repair-guide__step"
            onSubmit={(e) => {
              e.preventDefault();
              afterReason();
            }}
          >
            {targetLine}
            <fieldset className="field">
              <legend className="repair-guide__question">What&rsquo;s wrong?</legend>
              <ul className="check-list">
                {reasons.map((value) => (
                  <Fragment key={value}>
                    {/* DESIGN-055 D-04: the re-map choice sits just before "It's a different show or movie". */}
                    {value === 'wrong_content' && reasonRemapKind !== null ? (
                      <li>
                        <label className="check-row">
                          <input
                            type="radio"
                            name="guide-reason"
                            value="remap"
                            checked={remapPicked}
                            onChange={() => setRemapPicked(true)}
                          />
                          <span>{REMAP_CHOICE_LABELS[reasonRemapKind]}</span>
                        </label>
                      </li>
                    ) : null}
                    <li>
                      <label className="check-row">
                        <input
                          type="radio"
                          name="guide-reason"
                          value={value}
                          checked={!remapPicked && reason === value}
                          onChange={() => {
                            setRemapPicked(false);
                            setReason(value);
                          }}
                        />
                        <span>
                          {value === 'wrong_content' && isEpisode
                            ? 'It plays a different show'
                            : (GUIDE_REASON_LABELS[value] ?? FIX_REASON_LABELS[value])}
                        </span>
                      </label>
                    </li>
                  </Fragment>
                ))}
              </ul>
            </fieldset>
            {reason === 'other' && !remapPicked && !isEpisode ? (
              <label className="field">
                <span>Tell us more</span>
                <textarea
                  maxLength={500}
                  rows={3}
                  value={reasonText}
                  onChange={(e) => setReasonText(e.target.value)}
                  placeholder="What exactly is wrong?"
                />
              </label>
            ) : null}
            <div className="form-actions">
              <button
                type="submit"
                className="btn primary"
                disabled={isEpisode && (remapPicked || reason === 'other') && titleFlags.isPending}
              >
                Next
              </button>
            </div>
          </form>
        );

      case 'episode-repair-choice':
        return (
          <div className="repair-guide__step">
            {targetLine}
            <h3 className="repair-guide__question">What do you want to do?</h3>
            <div className="form-actions">
              <button type="button" className="btn primary" onClick={() => go('episode-replacement')}>
                Replace this episode&rsquo;s file
              </button>
              {remapPicked ? (
                <button
                  type="button"
                  className="btn"
                  disabled={!canOfferMove}
                  onClick={() => {
                    if (!canOfferMove) return;
                    setRemapBack('episode-repair-choice');
                    go('remap');
                  }}
                >
                  Move this file to the episode it plays
                </button>
              ) : (
                <button type="button" className="btn" onClick={() => go('episode-other-description')}>
                  Continue with a different issue
                </button>
              )}
            </div>
          </div>
        );

      case 'episode-other-description':
        return (
          <form
            className="admin-form fix-form repair-guide__step"
            onSubmit={(event) => {
              event.preventDefault();
              if (episodeReplacement === 'replace') go('episode-replacement');
              else advanceReason();
            }}
          >
            {targetLine}
            <label className="field">
              <span>Describe the different issue</span>
              <textarea
                maxLength={500}
                rows={3}
                value={reasonText}
                onChange={(event) => setReasonText(event.target.value)}
              />
            </label>
            <div className="form-actions">
              <button type="submit" className="btn primary">Next</button>
            </div>
          </form>
        );

      case 'episode-replacement':
        return (
          <div className="repair-guide__step">
            {targetLine}
            {episodeTitleFlag ? <p>{episodeTitleFlag}.</p> : null}
            <h3 className="repair-guide__question">{EPISODE_REPLACEMENT_FAILED}</h3>
            <p>{EPISODE_REPLACEMENT_REASON}</p>
            <div className="form-actions">
              <button type="button" className="btn primary" onClick={close}>
                Done
              </button>
            </div>
          </div>
        );

      case 'playback':
        return (
          <div className="repair-guide__step">
            {targetLine}
            {evidence.isLoading ? (
              <p className="muted" role="status">
                Checking whether your play reached our servers…
              </p>
            ) : evidence.error ? (
              <>
                <p className="status-note status-note--warn">
                  {named
                    ? 'We couldn’t check your plays just now. Try our copy from one of these links:'
                    : 'We couldn’t check your plays, so we’ll go straight to the fix.'}
                </p>
                {named ? (
                  <PlaybackHelpEnd links={watchLinks} fix={fixInstead} onDone={close} />
                ) : (
                  <div className="form-actions">
                    <button type="button" className="btn primary" onClick={afterTriage}>
                      Continue
                    </button>
                  </div>
                )}
              </>
            ) : evidence.data?.verdict === 'no_play' ? (
              <>
                <h3 className="repair-guide__question">Your play didn&rsquo;t reach our servers.</h3>
                <p>
                  Plex also lists its own free copies of some titles, and those don&rsquo;t come from us. Open our
                  copy from one of these links, then try again:
                </p>
                {named ? null : watchLinks}
                {named ? null : <p className="muted">The copy to pick is the one that names our server.</p>}
                {named ? (
                  <PlaybackHelpEnd links={watchLinks} note="The copy to pick is the one that names our server." fix={fixInstead} onDone={close} />
                ) : (
                  <div className="form-actions">
                    <button type="button" className="btn" onClick={afterTriage}>
                      I played our copy and it still won&rsquo;t play
                    </button>
                    <button type="button" className="btn primary" onClick={close}>
                      Done
                    </button>
                  </div>
                )}
              </>
            ) : evidence.data?.verdict === 'known_issue_server' ? (
              <>
                <h3 className="repair-guide__question">Try another server first.</h3>
                <p>
                  Your play reached {reachedNames}, which {ev && ev.servers.length > 1 ? 'have' : 'has'} a known
                  problem converting some videos for playback. The file itself is usually fine. Try it from
                  another server:
                </p>
                {named ? (
                  <PlaybackHelpEnd links={watchLinks} fix={fixInstead} onDone={close} />
                ) : (
                  <>
                    {watchLinks}
                    <div className="form-actions">
                      <button type="button" className="btn" onClick={afterTriage}>
                        It still won&rsquo;t play
                      </button>
                      <button type="button" className="btn primary" onClick={close}>
                        Done
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <>
                <h3 className="repair-guide__question">We can see your play.</h3>
                <p>
                  Your play reached {reachedNames !== '' ? reachedNames : 'our servers'}
                  {named ? '. If it stops or stutters, another device or another server may play it:' : ', so the next step is to look at the file.'}
                </p>
                {named ? (
                  <PlaybackHelpEnd links={watchLinks} fix={fixInstead} onDone={close} />
                ) : (
                  <div className="form-actions">
                    <button type="button" className="btn primary" onClick={afterTriage}>
                      Continue
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        );

      case 'language': {
        const found = audio.data?.languages ?? [];
        const options = [
          { code: 'eng', name: 'English' },
          ...found.filter((l) => l.code !== 'eng'),
        ];
        const others = OTHER_AUDIO_LANGUAGES.filter((l) => !options.some((o) => o.code === l.code));
        return (
          <div className="repair-guide__step">
            {targetLine}
            {audio.isLoading ? (
              <p className="muted" role="status">
                Reading the file&rsquo;s audio tracks…
              </p>
            ) : (
              <form
                className="admin-form fix-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  go(stepAfterLanguage({ files: audio.data?.files ?? [], wanted, isSeason, remedies }));
                }}
              >
                <fieldset className="field">
                  <legend className="repair-guide__question">Which language did you want?</legend>
                  <ul className="check-list">
                    {options.map((l) => (
                      <li key={l.code}>
                        <label className="check-row">
                          <input
                            type="radio"
                            name="guide-language"
                            checked={wanted === l.code}
                            onChange={() => setWanted(l.code)}
                          />
                          <span>
                            {l.name}
                            {found.some((f) => f.code === l.code) ? (
                              <span className="muted"> (in this file)</span>
                            ) : null}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
                <label className="field">
                  <span>Another language</span>
                  <select
                    value={options.some((o) => o.code === wanted) ? '' : wanted}
                    onChange={(e) => setWanted(e.target.value === '' ? 'eng' : e.target.value)}
                  >
                    <option value="">Choose…</option>
                    {others.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </label>
                {audio.error ? (
                  <p className="muted">We couldn&rsquo;t read this file&rsquo;s audio tracks, so we can&rsquo;t check it first.</p>
                ) : null}
                <div className="form-actions">
                  <button type="submit" className="btn primary">
                    Next
                  </button>
                </div>
              </form>
            )}
          </div>
        );
      }

      case 'language-present': {
        const name = languageName(wanted, audio.data?.languages ?? []);
        const ap = audioPref.data;
        const serverNames = ap ? ap.servers.filter((sv) => ap.toWrite.includes(sv.slug)).map((sv) => sv.name) : [];
        const setNames = ap
          ? ap.servers.filter((sv) => !sv.unreachable && sv.offered && sv.currentLanguage === ap.wanted.code).map((sv) => sv.name)
          : [];
        return (
          <div className="repair-guide__step">
            {targetLine}
            <h3 className="repair-guide__question">This file already has {name} audio.</h3>
            <p>Nothing needs replacing. Another track just plays first.</p>
            {audioPref.isLoading ? (
              <p className="muted" role="status">
                Checking this title&rsquo;s audio settings in Plex…
              </p>
            ) : ap && ap.action === 'set' && ap.remedyOn ? (
              <div className="repair-guide__callout repair-guide__callout--info">
                <p>
                  <strong>
                    {name} is this {ap.isShow ? 'show' : 'title'}&rsquo;s original language.
                  </strong>{' '}
                  We can set Plex to play {name} first on this show, for everyone, on {andList(serverNames)}. Nothing is
                  downloaded or removed.
                </p>
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={setPref.isPending}
                    onClick={() =>
                      setPref.mutate({
                        mediaItemId: item.id,
                        ...scopeInput,
                        wantedLanguage: wanted,
                        digest: ap.digest,
                        ...seerrLink,
                      })
                    }
                  >
                    {setPref.isPending ? 'Working…' : `Play ${name} first on this show`}
                  </button>
                </div>
              </div>
            ) : ap && ap.action === 'already_set' ? (
              <p>
                Plex is already set to play {name} first on this show{setNames.length > 0 ? ` on ${andList(setNames)}` : ''}. If
                you still hear another language, that track was picked by hand on your account. Pick {name} once, as
                below, and Plex keeps it.
              </p>
            ) : ap && ap.action === 'guidance' && ap.reason === 'not_original' && ap.original ? (
              <p>
                {name} isn&rsquo;t this {ap.isShow ? 'show' : 'movie'}&rsquo;s original language ({ap.original.name}), so
                Plex stays as it is for everyone else. Here is how to pick {name} for yourself.
              </p>
            ) : null}
            <TrackHelp name={name} wanted={wanted} preview={ap} />
            <div className="form-actions">
              {named ? null : (
                <button type="button" className="btn" onClick={() => go('reason')}>
                  Something else is wrong
                </button>
              )}
              <button type="button" className="btn primary" onClick={close}>
                Done
              </button>
            </div>
          </div>
        );
      }

      case 'language-set': {
        const name = languageName(wanted, audio.data?.languages ?? []);
        return (
          <div className="repair-guide__step">
            {targetLine}
            <h3 className="repair-guide__question">Done. Plex now plays {name} first on this show.</h3>
            <p>
              It&rsquo;s set for everyone on {andList(audioDone?.servers ?? [])}. Start the episode again to hear it.
              {audioDone && audioDone.unreachable.length > 0
                ? ` ${andList(audioDone.unreachable)} couldn’t be reached, so it was left as it was.`
                : ''}
            </p>
            <p>If it still starts in another language, that track was picked by hand on your account once. Pick {name}:</p>
            <TrackHelp name={name} wanted={wanted} preview={audioPref.data} />
            <div className="form-actions">
              <button type="button" className="btn primary" onClick={close}>
                Done
              </button>
            </div>
          </div>
        );
      }

      case 'language-episodes': {
        const name = languageName(wanted, audio.data?.languages ?? []);
        const lacking = filesLacking(audio.data?.files ?? [], wanted);
        const have = (audio.data?.files ?? []).length - lacking.length;
        return (
          <div className="repair-guide__step">
            {targetLine}
            <h3 className="repair-guide__question">
              {lacking.length === 1 ? 'One episode has' : 'Some episodes have'} no {name} audio.
            </h3>
            <ul className="repair-guide__facts">
              {lacking.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
            <p>
              Fix {lacking.length === 1 ? 'that episode' : 'each of those episodes'} on its own from the episode list.
              The guide then looks for a release with {name} audio to replace it.
            </p>
            {have > 0 ? (
              <p className="muted">
                The other {have === 1 ? 'episode already has' : `${have} episodes already have`} {name} audio.
              </p>
            ) : null}
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => go('language')}>
                Back
              </button>
              <button type="button" className="btn primary" onClick={close}>
                Done
              </button>
            </div>
          </div>
        );
      }

      case 'preview':
        return (
          <div className="repair-guide__step">
            {targetLine}
            {preview.isLoading || preview.isFetching ? (
              <p className="muted" role="status">
                Checking what this would do. Looking for a replacement can take up to a minute…
              </p>
            ) : preview.error && !canTryAgain(preview.error) ? (
              <>
                <p role="status">{describeGuideError(preview.error)}</p>
                <div className="form-actions">
                  <button type="button" className="btn primary" onClick={close}>
                    Done
                  </button>
                </div>
              </>
            ) : preview.error ? (
              <>
                <p className="alert">Couldn&rsquo;t check what this would do. {describeGuideError(preview.error)}</p>
                <p className="muted">Nothing was changed.</p>
                <div className="form-actions">
                  <button type="button" className="btn" onClick={() => void preview.refetch()}>
                    Try again
                  </button>
                </div>
              </>
            ) : plan ? (
              <PlanView
                mediaItemId={item.id}
                plan={plan}
                remedies={remedies}
                refusal={refusal}
                packChoice={packChoice}
                onPackChoice={(c) => {
                  setAcks(new Set());
                  setPackChoice(c);
                }}
                reason={reason}
                askStaffHref={(subject, note, category) =>
                  ticketComposeHref({
                    mediaItemId: item.id,
                    episodeId: effectiveTarget?.scope === 'episode' ? effectiveTarget.childId : null,
                    subject,
                    note,
                    category,
                  })
                }
              />
            ) : (
              <p className="muted">Nothing to preview.</p>
            )}
            {plan && !refusal && !preview.isFetching ? (
              <>
                {goneLines.length > 0 ? (
                  <fieldset className="field repair-guide__gone">
                    <legend>Gone afterwards (tick each to confirm)</legend>
                    <ul className="check-list">
                      {goneLines.map((l) => (
                        <li key={l.key}>
                          <label className="check-row">
                            <input
                              type="checkbox"
                              checked={acks.has(l.key)}
                              onChange={(e) => {
                                const next = new Set(acks);
                                if (e.target.checked) next.add(l.key);
                                else next.delete(l.key);
                                setAcks(next);
                              }}
                            />
                            <span>{l.text}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </fieldset>
                ) : null}
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!allAcked || create.isPending}
                    onClick={() => submit(confirmFieldsFor(plan, episodeIds))}
                  >
                    {create.isPending ? 'Working…' : confirmLabel}
                  </button>
                </div>
              </>
            ) : null}
            {refusal ? (
              <div className="form-actions">
                <button type="button" className="btn primary" onClick={close}>
                  Done
                </button>
              </div>
            ) : null}
          </div>
        );

      case 'confirm':
        return (
          <div className="repair-guide__step">
            {targetLine}
            <p>
              {reason === 'missing_subtitles'
                ? 'This searches for the missing subtitles. The video file is not touched.'
                : 'This searches for a replacement. The download this file came from is marked as failed when we can tell which one it was. With no download record at all, the file is removed first.'}
            </p>
            <div className="form-actions">
              <button type="button" className="btn primary" disabled={create.isPending} onClick={() => submit()}>
                {create.isPending ? 'Submitting…' : named ? MEDIA_ACTIONS[named].label : 'Submit fix'}
              </button>
            </div>
          </div>
        );

      case 'remap':
        return remapKind !== null && effectiveTarget !== null ? (
          <EpisodeRemap
            item={{ id: item.id, title: item.title }}
            kind={remapKind}
            seasonNumber={remapKind === 'shift' ? (effectiveTarget.seasonNumber ?? null) : (initialRemap?.seasonNumber ?? null)}
            fromEpisodeId={remapKind === 'single' ? effectiveTarget.childId : undefined}
            targetLabel={effectiveTarget.label}
            initialToEpisodeId={remapStart && remapBack === firstStep ? (initialRemap?.toEpisodeId ?? null) : null}
            alone={named !== null}
            onBack={named ? close : () => go(remapStart && remapBack === 'remap' ? 'reason' : remapBack)}
            onClose={close}
            onChanged={onSubmitted}
            setError={setError}
            releasePickOn={releasePickOn}
            onForceSearch={onForceSearch}
          />
        ) : null;

      case 'done':
        return done ? (
          <div className="fix-done repair-guide__step">
            <p className="fix-done__lead">
              {fixDoneLead({
                ...done,
                language: languageName(wanted, audio.data?.languages ?? []),
                foundInQueue: onItsWay !== null,
              })}
            </p>
            {done.targetLabel ? <p className="muted">Target: {done.targetLabel}</p> : null}
            <SeasonLeftOut mediaItemId={item.id} leftOut={retried || onItsWay ? undefined : done.leftOut} packKept={done.packKept} packKeptForRepair={done.packKeptForRepair} />
            <AlsoSearched done={done} />
            {isSubtitlePath ? (
              <p className="muted">Subtitle downloads finish on their own.</p>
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
                      kind={item.arrKind}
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
        ) : null;
    }
  })();

  return (
    <Modal
      open={open}
      title={named ? `${MEDIA_ACTIONS[named].label}: ${item.title}` : `Fix ${item.title}`}
      onClose={close}
      className="modal--guide"
      banner={
        error ? (
          <p className="alert">{error}</p>
        ) : null
      }
    >
      <div className="repair-guide">
        {intro && done === null && refused === null ? intro : null}
        <FixRefusedOutcome
          refusal={copyInQueue(refused)}
          message={describeGuideError(refused)}
          askStaff={askStaffStopped}
          onDone={close}
        />
        {refused === null ? body : null}
      </div>
    </Modal>
  );
}

/** How each answer of Playback help ends: the places to play it, then Fix for a file that really does not play. */
function PlaybackHelpEnd({ links, note, fix, onDone }: { links: ReactNode; note?: string; fix: ReactNode; onDone: () => void }) {
  return (
    <>
      {links}
      {note ? <p className="muted">{note}</p> : null}
      {fix ? <p>If our copy still won&rsquo;t play, press Fix and we look for a better one.</p> : null}
      <div className="form-actions">
        {fix}
        <button type="button" className={fix ? 'btn' : 'btn primary'} onClick={onDone}>
          Done
        </button>
      </div>
    </>
  );
}

function PlanView({
  mediaItemId,
  plan,
  remedies,
  refusal,
  packChoice,
  onPackChoice,
  reason,
  askStaffHref,
}: {
  mediaItemId: string;
  plan: GuidePlan;
  remedies: GuideRemedies;
  refusal: GuideRefusal | null;
  packChoice: 'replace' | 'block';
  onPackChoice: (choice: 'replace' | 'block') => void;
  reason: FixReasonName;
  askStaffHref: (subject: string, note: string, category: 'audio' | 'playback' | 'quality' | 'other') => string;
}) {
  const packChooser = (others: ReadonlyArray<{ label: string }>) => (
    <div className="repair-guide__callout">
      <p>
        <strong>This download is a pack.</strong> It also holds{' '}
        {others.length === 1 ? 'another episode' : `${others.length} other episodes`}:{' '}
        {others.map((e) => e.label).join(', ')}. Blocking it would block their copy too.
      </p>
      <fieldset className="field">
        <legend className="sr-only">What to do with the pack</legend>
        <ul className="check-list">
          <li>
            <label className="check-row">
              <input
                type="radio"
                name="guide-pack"
                checked={packChoice === 'replace'}
                onChange={() => onPackChoice('replace')}
              />
              <span>Replace just this episode (recommended)</span>
            </label>
          </li>
          <li>
            <label className="check-row">
              <input
                type="radio"
                name="guide-pack"
                checked={packChoice === 'block'}
                onChange={() => onPackChoice('block')}
              />
              <span>Block the whole pack</span>
            </label>
          </li>
        </ul>
      </fieldset>
    </div>
  );

  if (plan.kind === 'blocklist') {
    return (
      <div className="repair-guide__plan">
        {plan.packCost.length > 0 && remedies.season_guard ? packChooser(plan.packCost) : null}
        <h3 className="repair-guide__question">Here&rsquo;s what will happen</h3>
        <ul className="repair-guide__facts">
          {plan.grab ? (
            <>
              <li>
                The download it came from is marked as failed:{' '}
                <span className="repair-guide__release">{plan.grab.sourceTitle ?? 'the last download'}</span>
              </li>
              <li>A search for a replacement starts right after.</li>
              {packStuckLines(plan.packStuck).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </>
          ) : (
            <>
              <li>A search for a replacement starts.</li>
              <li>
                Nothing is blocked or removed.{' '}
                {plan.grabState === 'already_failed'
                  ? 'The download this file came from is already blocked.'
                  : plan.grabState === 'no_file'
                    ? 'There is no file on disk to replace.'
                    : 'We could not tell which download this file came from.'}
              </li>
            </>
          )}
        </ul>
      </div>
    );
  }

  if (plan.kind === 'delete') {
    const fileLine = plan.file ? (
      <div className="repair-guide__card">
        <span className="repair-guide__card-label">In the library</span>
        <span className="repair-guide__release">{plan.file.name ?? 'The current file'}</span>
        <span className="muted">{describeRelease(plan.file)}</span>
      </div>
    ) : null;
    const candidate = plan.replacement.candidate;
    const candidateLine = candidate ? (
      <div className="repair-guide__card">
        <span className="repair-guide__card-label">Would replace it</span>
        <span className="repair-guide__release">{candidate.title}</span>
        <span className="muted">{describeRelease(candidate)}</span>
      </div>
    ) : null;
    return (
      <div className="repair-guide__plan">
        {plan.packCost.length > 0 && remedies.season_guard ? packChooser(plan.packCost) : null}
        {refusal !== null && plan.packQueued ? (
          <>
            <h3 className="repair-guide__question">This one needs staff.</h3>
            <div className="repair-guide__cards">{fileLine}</div>
            <p>
              {packQueuedText(plan.packQueued)}{' '}
              <Link
                href={askStaffHref(
                  `Replace the file of ${plan.targetLabel ?? 'an episode'}`,
                  packQueuedText(plan.packQueued),
                  reason === 'wont_play_corrupt' ? 'playback' : reason === 'wrong_version_quality' ? 'quality' : 'other',
                )}
              >
                Ask staff
              </Link>{' '}
              to take a look.
            </p>
          </>
        ) : refusal === 'same_release' ? (
          <>
            <h3 className="repair-guide__question">That would download the same release again.</h3>
            <div className="repair-guide__cards">
              {fileLine}
              {candidateLine}
            </div>
            <p>
              The release that would replace this file is the same one you have, so deleting it would not change
              anything. Nothing was removed.
            </p>
            {reason === 'wont_play_corrupt' ? (
              <p>
                When the file is fine, the problem is usually the player or the server. Try playing it on another
                device or from another server, or open a <Link href="/bulletin">ticket</Link> and staff will take a
                look.
              </p>
            ) : (
              <p>
                If something is still wrong with it, open a <Link href="/bulletin">ticket</Link> and staff will take a
                look.
              </p>
            )}
          </>
        ) : refusal === 'no_replacement' ? (
          <>
            <h3 className="repair-guide__question">Deleting would leave nothing to replace it.</h3>
            <div className="repair-guide__cards">{fileLine}</div>
            <p>
              No release the library would accept is available, so the file stays. Nothing was removed. If it needs
              attention anyway, open a <Link href="/bulletin">ticket</Link>.
            </p>
          </>
        ) : (
          <>
            <h3 className="repair-guide__question">Here&rsquo;s what will happen</h3>
            {plan.file ? (
              <div className="repair-guide__cards">
                {fileLine}
                {candidateLine}
              </div>
            ) : (
              <p>Nothing is on disk for this one, so this only searches for it.</p>
            )}
            {plan.file ? (
              <p className="muted">
                {plan.insteadOfPack || plan.packQueued
                  ? 'Only this episode’s file is removed and searched again. The pack stays.'
                  : 'There is no download record to block, so the file is removed and searched again.'}
              </p>
            ) : null}
          </>
        )}
      </div>
    );
  }

  if (plan.kind === 'language') {
    // DESIGN-055 D-08 rule 4 (PLAN-077 P6): the Language Replace.
    const name = plan.wanted.name;
    const fileCard = plan.file ? (
      <div className="repair-guide__card">
        <span className="repair-guide__card-label">In the library</span>
        <span className="repair-guide__release">{plan.file.name ?? 'The current file'}</span>
        <span className="muted">{describeRelease(plan.file)}</span>
      </div>
    ) : null;
    if (refusal === 'no_language_release') {
      const what = plan.targetLabel ?? 'this movie';
      return (
        <div className="repair-guide__plan">
          <h3 className="repair-guide__question">
            {plan.queueKeepsOut ? 'This one needs staff.' : `No release with ${name} audio is available.`}
          </h3>
          {fileCard ? <div className="repair-guide__cards">{fileCard}</div> : null}
          <p>
            Nothing was removed.{' '}
            {plan.queueKeepsOut && plan.packQueued
              ? `A release with ${name} audio is there, but the download this file came from still has ${andList(plan.packQueued)} in the download queue, which keeps it out for now.`
              : plan.languageReleases > 0
              ? `${plan.languageReleases === 1 ? 'One release names' : `${plan.languageReleases} releases name`} ${name}, but the library’s rules turn ${plan.languageReleases === 1 ? 'it' : 'them'} down for ${what}.`
              : `None of the sites lists a release of ${what} with ${name} audio.`}{' '}
            Staff can look further:{' '}
            <Link
              href={askStaffHref(
                `${name} audio for ${plan.targetLabel ?? 'a movie'}`,
                `The file has no ${name} audio, and no release with ${name} audio could replace it from the app.`,
                'audio',
              )}
            >
              Ask staff
            </Link>
            .
          </p>
        </div>
      );
    }
    const candidate = plan.candidate;
    return (
      <div className="repair-guide__plan">
        <h3 className="repair-guide__question">Here&rsquo;s what will happen</h3>
        <div className="repair-guide__cards">
          {fileCard}
          {candidate ? (
            <div className="repair-guide__card">
              <span className="repair-guide__card-label">Replaces it, with {name} audio</span>
              <span className="repair-guide__release">{candidate.title}</span>
              <span className="muted">
                {[describeRelease(candidate), candidate.languages.length > 0 ? `Audio: ${candidate.languages.join(', ')}` : null]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
          ) : null}
        </div>
        {packStaysWith(plan) ? (
          <p className="muted">
            This file came in a pack that also holds {packStaysWith(plan)}, so the pack stays
            and only this file is replaced.
          </p>
        ) : plan.redownloadKept ? (
          <p className="muted">
            The download it came from is not blocked: blocking it would make the library search again by itself, beside
            this release. Only the file is replaced.
          </p>
        ) : !plan.grab ? (
          <p className="muted">{languageUnblockedText(plan)}</p>
        ) : null}
        {packStuckLines(plan.packStuck).map((line) => (
          <p key={line} className="muted">
            {line}
          </p>
        ))}
      </div>
    );
  }

  // season
  const list = (eps: ReadonlyArray<{ label: string }>) => eps.map((e) => e.label).join(', ');
  return (
    <div className="repair-guide__plan">
      {refusal === 'nothing_safe' ? (
        <h3 className="repair-guide__question">Nothing here can be fixed safely as a season.</h3>
      ) : (
        <h3 className="repair-guide__question">Here&rsquo;s what will happen</h3>
      )}
      {plan.marks.length > 0 ? (
        <section className="repair-guide__group">
          <h4>Blocked and searched again</h4>
          <ul className="repair-guide__facts">
            {plan.marks.map((m) => (
              <li key={m.grabId}>
                <span className="repair-guide__release">{m.sourceTitle ?? 'A download'}</span>
                <span className="muted"> ({list(m.episodes)})</span>
              </li>
            ))}
          </ul>
          {packStuckLines(plan.packStuck).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </section>
      ) : null}
      {plan.deletes.length > 0 ? (
        <section className="repair-guide__group">
          <h4>Deleted and searched again</h4>
          <ul className="repair-guide__facts">
            {plan.deletes.map((d) => (
              <li key={d.file.fileId}>
                {d.episode.label}
                {d.replacement.candidate ? (
                  <span className="muted"> · next: {describeRelease(d.replacement.candidate)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {plan.actionable && plan.marks.length + plan.deletes.length === 0 ? (
        <p>{onlyMissingText(plan.leftOut)}</p>
      ) : null}
      {plan.leftOut.length > 0 ? (
        <section className="repair-guide__group">
          <h4>{leftOutHeading(plan.leftOut)}</h4>
          <LeftOutEpisodes mediaItemId={mediaItemId} leftOut={plan.leftOut} />
        </section>
      ) : null}
      {plan.heldBack.length > 0 ? (
        <section className="repair-guide__group">
          <h4>Left alone: part of a pack</h4>
          <ul className="repair-guide__facts">
            {plan.heldBack.map((h, i) => (
              <li key={i}>{heldBackText(h)}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {plan.noRecord.length > 0 ? (
        <section className="repair-guide__group">
          <h4>Left alone: no download record</h4>
          <p>
            {list(plan.noRecord)} {plan.noRecord.length === 1 ? 'has' : 'have'} no download to block. Fix{' '}
            {plan.noRecord.length === 1 ? 'it' : 'each one'} on its own to see what would replace it.
          </p>
        </section>
      ) : null}
      {plan.refused.length > 0 ? (
        <section className="repair-guide__group">
          <h4>Left alone: nothing better to replace it</h4>
          <ul className="repair-guide__facts">
            {plan.refused.map((d) => (
              <li key={d.file.fileId}>
                {d.episode.label}:{' '}
                {d.replacement.verdict === 'same_release'
                  ? 'the replacement would be the same release'
                  : 'no release the library would accept is available'}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
