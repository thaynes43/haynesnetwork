'use client';

// ADR-130 / DESIGN-055 D-16 step 3 (OpenProject #1615) — Fix on one episode that has a file, with `one_press_fix` on. One
// press starts the repair. This file only shows what the server says about it: the dialog with the live progress and Stop,
// and the chip that stands in the row's button slot meanwhile. The run lives on the server, so closing the dialog, a reload
// or another person's page all show the same.
//
// Hard rule 8: the dialog explains, it does not ask. Hard rule 9: its text, its meter and its Stop each keep their place in
// every state, and the row's slot is reserved for its widest content.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MediaAction, PhaseChip, ProgressMeter, ReservedActionSlot } from '@hnet/ui';
import { trpc } from '@/lib/trpc-client';
import { describeGuideError } from '@/lib/app-error';
import { actionPhaseTone } from '@/lib/media';
import { onePressPollMs, rowNotes, type OnePressResult, type OnePressRowNote, type OnePressRun, type OnePressStatus } from '@/lib/one-press-fix';
import { Modal } from '@/components/modal';

const DOUBLE_PRESS_MS = 500;

/** The episode whose Fix is on show. `lead`: said above the progress when it is not the row that was pressed. */
export interface OnePressTarget {
  episodeId: number;
  label: string;
  seerrIssueId: number | null;
  lead?: string;
}

export interface OnePressFix {
  status: OnePressStatus | undefined;
  /**
   * Whether the page has one-press Fix. `loading` and `unread` are both "not known": Fix on an episode is then not shown at
   * all, because the old one would ask what this one must not (ADR-130 C-01).
   */
  mode: 'loading' | 'unread' | 'on' | 'off';
  /** The rows were drawn before the answer came. They keep that size on this page, whatever it says (hard rule 9). */
  drawnUnread: boolean;
  retry: () => void;
  retrying: boolean;
  /** The runs that show no chip: ended when the page came, or read since. */
  quiet: ReadonlySet<string>;
  /** As the page came. */
  notes: ReadonlyMap<number, OnePressRowNote>;
  showNote: string | null;
  open: OnePressTarget | null;
  answer: OnePressResult | null;
  starting: boolean;
  failed: unknown;
  press: (target: OnePressTarget) => void;
  /** Open the progress of a run that is there. Nothing is sent. */
  show: (target: OnePressTarget, runId: string) => void;
  close: () => void;
}

/** One title's Fix runs. `onChanged`: one has started or ended, so what the page knows about the title is old. */
export function useOnePressFix(o: { mediaItemId: string; enabled: boolean; onChanged: () => void }): OnePressFix {
  const { mediaItemId } = o;
  const utils = trpc.useUtils();
  const [open, setOpen] = useState<OnePressTarget | null>(null);
  const [answer, setAnswer] = useState<OnePressResult | null>(null);
  // A refusal has its own words, so only a run that goes on is waited for.
  const waitsFor = open !== null && answer !== null && answer.outcome !== 'refused' ? answer.runId : null;
  const query = trpc.fix.onePressStatus.useQuery(
    { mediaItemId },
    {
      enabled: o.enabled,
      staleTime: 0,
      // The rows wait for the first answer. When it fails they are drawn without it, and the page has its own retry.
      retry: 1,
      // It can wait for Sonarr's queue, and must not hold up what the page asks at the same time.
      trpc: { context: { skipBatch: true } },
      refetchOnWindowFocus: true,
      refetchInterval: (q) => onePressPollMs(q.state.data as OnePressStatus | undefined, waitsFor),
    },
  );
  const status = query.data;
  const [quiet, setQuiet] = useState<ReadonlySet<string>>(() => new Set());
  const [came, setCame] = useState<{ notes: OnePressFix['notes']; showNote: string | null } | null>(null);
  const [drawnUnread, setDrawnUnread] = useState(false);
  if (o.enabled && !drawnUnread && status === undefined && query.isError) setDrawnUnread(true);
  // Taken once, from the first answer this page itself read: a line that came later would push the rows down.
  if (came === null && status && query.isFetchedAfterMount) {
    setCame({ notes: drawnUnread ? new Map() : rowNotes(status), showNote: status.blocked?.text ?? null });
    setQuiet(new Set(status.runs.filter((r) => !r.open).map((r) => r.runId)));
  }

  // A run has ended since the last answer: the file, the history and the open request are other ones now.
  const { onChanged } = o;
  const openRuns = status?.runs.filter((r) => r.open).map((r) => r.runId).join() ?? null;
  const before = useRef<string | null>(null);
  useEffect(() => {
    if (openRuns === null) return;
    const ended = before.current !== null && before.current.split(',').some((id) => id !== '' && !openRuns.includes(id));
    before.current = openRuns;
    if (ended) onChanged();
  }, [openRuns, onChanged]);

  /** One per opening: an answer to an earlier press does not land in the dialog of the next one. */
  const visit = useRef(0);
  const pressedAt = useRef(0);
  const start = trpc.fix.onePressStart.useMutation({
    onMutate: () => visit.current,
    onSuccess: async (result, _sent, sentIn) => {
      if (sentIn === visit.current) setAnswer(result);
      await utils.fix.onePressStatus.invalidate({ mediaItemId });
      onChanged();
    },
  });
  const run = answer?.runId ? (status?.runs.find((r) => r.runId === answer.runId) ?? null) : null;

  // The browser takes a double press for a double click on the dialog's text, and marks it.
  useEffect(() => {
    if (open === null) return;
    const unmark = () => window.getSelection()?.removeAllRanges();
    window.addEventListener('dblclick', unmark);
    const over = setTimeout(() => window.removeEventListener('dblclick', unmark), DOUBLE_PRESS_MS);
    return () => {
      clearTimeout(over);
      window.removeEventListener('dblclick', unmark);
    };
  }, [open]);

  return {
    status,
    mode: !o.enabled ? 'off' : status !== undefined ? (status.on ? 'on' : 'off') : drawnUnread ? 'unread' : 'loading',
    drawnUnread,
    retry: () => void query.refetch(),
    retrying: query.isFetching,
    quiet,
    notes: came?.notes ?? new Map(),
    showNote: came?.showNote ?? null,
    open,
    answer,
    starting: start.isPending,
    failed: start.error,
    press: (target) => {
      visit.current += 1;
      pressedAt.current = performance.now();
      setAnswer(null);
      setOpen(target);
      start.mutate({ mediaItemId, episodeId: target.episodeId, ...(target.seerrIssueId !== null ? { seerrIssueId: target.seerrIssueId } : {}) });
    },
    show: (target, runId) => {
      visit.current += 1;
      start.reset();
      setAnswer({ outcome: 'started', runId });
      setOpen(target);
    },
    close: () => {
      // The second click of a double press lands beside the dialog that the first one brought.
      if (performance.now() - pressedAt.current < DOUBLE_PRESS_MS) return;
      setOpen(null);
      // Read to the end: the row has its buttons back.
      if (run && !run.open) setQuiet((q) => new Set([...q, run.runId]));
    },
  };
}

/**
 * The line above the seasons: why Fix is not offered, or that this could not be read, with the way to ask again. A line that
 * was drawn unread keeps its place after that, empty or not, so the rows below it stay where they are.
 */
export function OnePressNote({ fix }: { fix: OnePressFix }) {
  if (!fix.drawnUnread) {
    return fix.mode === 'on' && fix.showNote !== null ? (
      <p className="muted one-press-note" data-testid="one-press-blocked">
        {fix.showNote}
      </p>
    ) : null;
  }
  return (
    <div className="one-press-note one-press-note--kept" data-testid="one-press-unread">
      <span role="status">{fix.mode === 'unread' ? 'Fix for single episodes can’t be loaded right now.' : fix.mode === 'on' ? fix.showNote : null}</span>
      {fix.mode === 'unread' ? (
        <button type="button" className="btn sm" disabled={fix.retrying} onClick={fix.retry}>
          Try again
        </button>
      ) : null}
    </div>
  );
}

/** Buttons that are not known to be there yet: their room, and nothing to see, press or read out. */
export function KeptRoom({ children }: { children: ReactNode }) {
  return (
    <span className="kept-room" aria-hidden="true">
      {children}
    </span>
  );
}

/** The row's slot while an episode's Fix is at work, or has just ended: how it stands, and the way back to its dialog. */
export function OnePressChip({ run, label, onOpen }: { run: OnePressRun; label: string; onOpen: () => void }) {
  return (
    <ReservedActionSlot
      className="action-slot--episode"
      live={
        <button type="button" className="fix-chip" data-testid="fix-chip" aria-label={`Fix on ${label}: ${run.chip}. Show how it goes.`} onClick={onOpen}>
          <PhaseChip phase={run.phase} label={run.chip} tone={actionPhaseTone(run.look)} progressPct={run.percent ?? undefined} pulse={run.open && !run.still} />
          <span className="fix-chip__more">Show</span>
        </button>
      }
    >
      {null}
    </ReservedActionSlot>
  );
}

/** The dialog of one Fix. */
export function OnePressFixDialog({
  mediaItemId,
  title,
  fix,
  onReport,
}: {
  mediaItemId: string;
  title: string;
  fix: OnePressFix;
  /** "Report a problem", where only a person can help. */
  onReport: (target: OnePressTarget) => void;
}) {
  const utils = trpc.useUtils();
  const stop = trpc.fix.onePressStop.useMutation({ onSettled: () => utils.fix.onePressStatus.invalidate({ mediaItemId }) });
  const target = fix.open;
  if (target === null) return null;

  const run = fix.answer?.runId ? (fix.status?.runs.find((r) => r.runId === fix.answer!.runId) ?? null) : null;
  const refused = fix.answer?.outcome === 'refused' ? fix.answer : null;
  const failed = fix.failed !== null && fix.failed !== undefined;
  // What was refused and saved for staff is told in the words of its run, which know whether staff have it.
  const text = run
    ? `${run.text}${run.again ? ` ${run.again}` : ''}`
    : refused
      ? refused.text
      : failed
        ? describeGuideError(fix.failed)
        : fix.answer !== null && fix.status?.on === false
          ? // Staff have switched one-press Fix off meanwhile. The run goes on.
            'This goes on by itself. My Fixes shows how it stands.'
          : 'Starting…';
  const canStop = run?.canStop === true;
  const tone = run ? actionPhaseTone(run.look) : refused || failed ? 'danger' : 'neutral';
  const close = () => {
    stop.reset();
    fix.close();
  };

  return (
    <Modal open title={`Fix ${title}`} onClose={close} className="modal--fix">
      <div className="one-press" data-testid="one-press-fix" data-phase={run?.phase ?? (refused ? `refused:${refused.why}` : failed ? 'failed' : 'starting')}>
        <p className="fix-target">
          <strong>{target.label}</strong>
        </p>
        {target.lead ? <p className="one-press__lead">{target.lead}</p> : null}
        <div className="action-progress one-press__progress">
          <div className="action-progress__head">
            {run ? <PhaseChip phase={run.phase} label={run.chip} tone={tone} pulse={run.open && !run.still} /> : <PhaseChip phase="starting" label={refused || failed ? 'Not started' : 'Starting'} tone={tone} pulse={!refused && !failed} />}
          </div>
          <ProgressMeter
            pct={run?.open ? (run.percent ?? undefined) : run ? (run.phase === 'completed' || run.phase === 'superseded' ? 100 : 0) : refused || failed ? 0 : undefined}
            still={run?.still}
            tone={tone}
            detail={run?.percent != null ? `${run.percent}%` : ''}
            label="How far along the new copy is"
          />
          <p className="action-progress__copy one-press__text" aria-live="polite">
            {text}
          </p>
          <div className="action-progress__retry">
            {canStop ? (
              <button type="button" className="btn sm" disabled={stop.isPending} onClick={() => stop.mutate({ runId: run.runId })}>
                {stop.isPending ? 'Stopping…' : 'Stop'}
              </button>
            ) : refused?.why === 'for_staff' ? (
              <MediaAction action="reportProblem" size="sm" onFire={() => onReport(target)} />
            ) : failed && !fix.starting ? (
              <button type="button" className="btn sm" onClick={() => fix.press(target)}>
                Try again
              </button>
            ) : null}
            {stop.isError && canStop ? <span className="muted">That didn&rsquo;t work. Try again.</span> : null}
          </div>
        </div>
        <p className={`muted one-press__close${run?.open ? '' : ' one-press__close--over'}`} aria-hidden={run?.open ? undefined : true}>
          {fix.answer?.outcome === 'joined' ? 'This episode was already being fixed, so nothing was started twice. ' : ''}
          You can close this. It goes on by itself, and the list shows how it stands.
        </p>
        <div className="form-actions">
          <button type="button" className="btn primary" onClick={close}>
            {run?.open || fix.starting ? 'Close' : 'Done'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** "Report a problem" on an episode: the person's own words to staff. It searches and changes nothing. */
export function ReportProblemDialog({ mediaItemId, title, target, onClose }: { mediaItemId: string; title: string; target: { episodeId: number; label: string }; onClose: () => void }) {
  const [text, setText] = useState('');
  const send = trpc.fix.reportProblem.useMutation();
  return (
    <Modal open title={`Report a problem: ${title}`} onClose={onClose} className="modal--fix" banner={send.error ? <p className="alert">{describeGuideError(send.error)}</p> : null}>
      {send.data ? (
        <div className="one-press" data-testid="report-problem-done">
          <p className="fix-target">
            <strong>{target.label}</strong>
          </p>
          <p role="status">
            {send.data.added
              ? 'The staff already had a ticket about this episode. What you wrote is on it now.'
              : 'The staff have it. They answer on the Helpdesk.'}
          </p>
          <div className="form-actions">
            <button type="button" className="btn primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          className="admin-form one-press"
          data-testid="report-problem"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim() !== '') send.mutate({ mediaItemId, episodeId: target.episodeId, text: text.trim() });
          }}
        >
          <p className="fix-target">
            <strong>{target.label}</strong>
          </p>
          <label className="field">
            <span>What is wrong?</span>
            <textarea rows={4} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="What happens, and where in the episode?" />
          </label>
          <p className="muted">This goes to the staff as a ticket on the Helpdesk, where other people can read it too. It changes nothing about the episode.</p>
          <div className="form-actions">
            <button type="submit" className="btn primary" disabled={text.trim() === '' || send.isPending}>
              {send.isPending ? 'Sending…' : 'Send to the staff'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
