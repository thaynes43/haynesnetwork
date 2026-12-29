'use client';

// DESIGN-055 D-07 (OP1559) — a download a Force Search press found already in the queue: what it is and how far along it
// is, or that it has stopped and staff can help. Shown by Force Search's own step, and by "Search again" on a finished
// Fix or Force Search, which then searches nothing and follows that download instead.
import { useEffect, useRef, type ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ProgressMeter } from '@hnet/ui';
import { trpc } from '@/lib/trpc-client';
import {
  downloadStatusText,
  followQueuedDownload,
  progressDetail,
  progressPercent,
  searchLeftOutLines,
  searchNotes,
  stoppedTicketText,
  type FoundDownload,
  type SearchLeftOut,
  type SearchPlanDownload,
  type StoppedDownload,
} from '@/lib/force-search-guide';
import { alsoSearchedLines, leftOutLines, packKeptText, type LeftOutEpisode } from '@/lib/repair-guide';
import type { copyInQueue } from '@/lib/app-error';
import { ticketComposeHref } from '@/lib/ticket-compose-link';
import { SLOW_POLL_MS, type SearchProgressInput } from '@/components/action-progress';

export function QueuedDownload({ download, label }: { download: SearchPlanDownload; label: string }) {
  return (
    <div className="repair-guide__card">
      <span className="repair-guide__card-label">In the download queue</span>
      <span className="repair-guide__release">{download.title ?? label}</span>
      <span>{downloadStatusText(download)}</span>
      <ProgressMeter
        pct={progressPercent(download.progress) ?? undefined}
        tone="progress"
        detail={progressDetail(download)}
        label={`How far along the download for ${label} is`}
      />
    </div>
  );
}

/** "Ask staff" about a download that has stopped: a Helpdesk ticket with the title and the download filled in. */
export function AskStaffAboutDownload({
  input,
  label,
  download,
}: {
  input: SearchProgressInput;
  label: string;
  download: StoppedDownload | null;
}) {
  const text = stoppedTicketText({ targetLabel: label, download });
  return (
    <Link
      href={ticketComposeHref({
        mediaItemId: input.mediaItemId,
        episodeId: input.scope === 'episode' ? (input.targetChildId ?? null) : null,
        subject: text.subject,
        note: text.note,
        category: 'missing',
      })}
    >
      Ask staff
    </Link>
  );
}

/** DESIGN-005 D-15 (OP1563) — the episodes a season Fix leaves out, each stopped one with its way to staff. */
export function LeftOutEpisodes({ mediaItemId, leftOut }: { mediaItemId: string; leftOut: LeftOutEpisode[] | undefined }) {
  return <LeftOutLines mediaItemId={mediaItemId} lines={leftOutLines(leftOut)} testId="fix-left-out" />;
}

/** The same for a Force Search on a season or a whole show (DESIGN-005 D-17, OP1563). */
export function SearchLeftOutEpisodes({ mediaItemId, found, label }: { mediaItemId: string; found: SearchLeftOut; label: string }) {
  return (
    <>
      <LeftOutLines mediaItemId={mediaItemId} lines={searchLeftOutLines(found, label)} testId="search-left-out" />
      {searchNotes(found).map((note) => (
        <p key={note} className="muted">
          {note}
        </p>
      ))}
    </>
  );
}

function LeftOutLines({
  mediaItemId,
  lines,
  testId,
}: {
  mediaItemId: string;
  lines: ReturnType<typeof searchLeftOutLines>;
  testId: string;
}) {
  if (lines.length === 0) return null;
  return (
    <ul className="repair-guide__facts" data-testid={testId}>
      {lines.map(({ text, stopped }) => (
        <li key={text}>
          {text}
          {stopped ? (
            <>
              {' '}
              <AskStaffAboutDownload
                input={{
                  mediaItemId,
                  ...(stopped.episodeId !== null ? { scope: 'episode' as const, targetChildId: stopped.episodeId } : {}),
                }}
                label={stopped.label}
                download={null}
              />
            </>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** What a finished season Fix did not touch, and why. Nothing for any other Fix. */
export function SeasonLeftOut({
  mediaItemId,
  leftOut,
  packKept,
  packKeptForRepair,
}: {
  mediaItemId: string;
  leftOut: LeftOutEpisode[] | undefined;
  packKept: string[] | undefined;
  packKeptForRepair: boolean | undefined;
}) {
  const kept = packKeptText(packKept, packKeptForRepair);
  return (
    <>
      <LeftOutEpisodes mediaItemId={mediaItemId} leftOut={leftOut} />
      {kept ? <p className="muted">{kept}</p> : null}
    </>
  );
}

/** DESIGN-005 D-15 (OP1572) — the other missing episodes of a blocked download that a finished Fix searched for too. */
export function AlsoSearched({ done }: { done: { alsoSearched?: string[]; notAlsoSearched?: string[]; packNotSearched?: string[] } }) {
  return (
    <>
      {alsoSearchedLines(done).map((line) => (
        <p key={line} className="muted" data-testid="fix-also-searched">
          {line}
        </p>
      ))}
    </>
  );
}

/**
 * DESIGN-005 D-15 — a Fix refused because a copy is already in the queue, or what it covers is being repaired: what is true, with "Done" in place of the form.
 * It is information, or a warning when that download has stopped, never an error. Rendered with the dialog and empty until
 * then, so the live region exists before its text does and a screen reader says it.
 */
export function FixRefusedOutcome({
  refusal,
  message,
  askStaff,
  onDone,
}: {
  refusal: ReturnType<typeof copyInQueue>;
  message: string;
  askStaff: ReactNode;
  onDone: () => void;
}) {
  const done = useRef<HTMLButtonElement>(null);
  // The pressed button is gone with its form, so focus moves to the one that is left.
  useEffect(() => {
    if (refusal !== null) done.current?.focus();
  }, [refusal]);
  return (
    <div className={refusal !== null ? 'fix-done' : undefined}>
      <div role="status" data-testid="fix-outcome">
        {refusal !== null ? (
          <p className={`status-note${refusal === 'download_stopped' ? ' status-note--warn' : ''}`}>
            {message}
            {refusal === 'download_stopped' ? <> {askStaff}.</> : null}
          </p>
        ) : null}
      </div>
      {refusal !== null ? (
        <div className="form-actions">
          <button ref={done} type="button" className="btn primary" onClick={onDone}>
            Done
          </button>
        </div>
      ) : null}
    </div>
  );
}

interface FoundInQueueProps {
  found: FoundDownload;
  label: string;
  input: SearchProgressInput;
  /** The download left the queue or its file is in, so the title may have changed. */
  onLeft: () => void;
}

/** A press found what it was for in the queue, so nothing was sent: one download to follow, or a season's or show's list. */
export function FoundInQueue(props: FoundInQueueProps) {
  const { found, label, input } = props;
  if (!found.searched) return <FollowedDownload {...props} />;
  return (
    <div>
      <p role="status">
        <strong>Nothing was searched.</strong>
      </p>
      <SearchLeftOutEpisodes mediaItemId={input.mediaItemId} found={found.searched} label={label} />
    </div>
  );
}

/** The download is read again like the other live lines. */
function FollowedDownload({ found, label, input, onLeft }: FoundInQueueProps) {
  const { client } = trpc.useUtils();
  // Each press reads under its own key, so an answer from before it (Force Search's own plan is cached for this target)
  // is never shown, not even while the next reading fails.
  const plan = useQuery({
    queryKey: ['found-in-queue', input, found.at],
    queryFn: ({ signal }) => client.fix.searchPlan.query(input, { signal }),
    // Anything but a download still in the queue ends the reading: it left, or it needs Force Search's own step.
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return state === undefined || state === 'on_its_way' || state === 'stopped' ? SLOW_POLL_MS : false;
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const now = followQueuedDownload(found, plan.data);
  const left = now.state === 'left' || now.state === 'landed';
  const onLeftRef = useRef(onLeft);
  useEffect(() => {
    onLeftRef.current = onLeft;
  });
  useEffect(() => {
    if (left) onLeftRef.current();
  }, [left]);

  switch (now.state) {
    case 'left':
      return (
        <p role="status">
          <strong>The download has left the queue.</strong> The title shows what is in the library now.
        </p>
      );
    case 'landed':
      return (
        <p role="status">
          <strong>{label} has its file now.</strong>
        </p>
      );
    case 'needs_look':
      return (
        <p role="status">
          <strong>That download needs a closer look.</strong> Use Force Search on {label} to see what can be done with it.
        </p>
      );
    case 'stopped':
      return (
        <div>
          <p role="status">
            <strong>A copy was found, but its download has stopped</strong>
          </p>
          {now.download ? <QueuedDownload download={now.download} label={label} /> : null}
          <p>
            Nothing was searched or changed. <AskStaffAboutDownload input={input} label={label} download={now.download} /> to
            get it going again.
          </p>
        </div>
      );
    case 'on_its_way':
      return (
        <div>
          <p role="status">
            <strong>Already on its way</strong>
          </p>
          {now.download ? <QueuedDownload download={now.download} label={label} /> : null}
          <p className="muted">
            Nothing new was searched for. You can close this. The new copy shows on the title once it is added.
          </p>
        </div>
      );
  }
}
