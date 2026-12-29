'use client';

// DESIGN-010 D-04 — the Maintainerr safety banner, shared by /trash (the user-facing
// deletion surfaces) and /settings/trash (rules + operational settings — ADR-032 moved
// them out of the Trash tabs).
//
// Two levels of detail (D-09 amended 2026-12-29). FULL, for admins on /trash and for everybody who can open
// /settings/trash (section Edit), is always there with reserved height in every state (ADR-015): it recolors between
// loading/safe/warn/down and never appears or disappears under the page. PROBLEMS, for everybody else on /trash, shows
// only when something is wrong, in plain words: "Maintainerr connected" answers no question a viewer has. Checking
// draws nothing either, so on a good day the page never moves. It can appear later only when a fresh read finds a
// problem, which is the one time a viewer should be interrupted.
import type { ReactNode } from 'react';
import { SWEEP_PAUSED_COPY, type TrashSweepBannerName } from '@/lib/trash';

/** Structural mirror of the trash.status wire shape (DESIGN-010 D-08) — the client
 *  never imports server packages. */
export interface SafetyStatus {
  safe: boolean;
  reachable: boolean;
  version: string | null;
  integrations: Record<string, boolean>;
  armedRules: number;
  activeCollections: number;
  /** DESIGN-010 errata (2026-07-09) — human reasons Maintainerr could self-delete a pool outside
   *  the app pipeline (short delete-after horizon / wrong arrAction). Non-empty ⇒ unsafe. */
  agingViolations?: string[];
  /** ADR-093 / DESIGN-052 D-10 — set only when no scheduled sweep of a due batch has succeeded for 6 hours: why
   *  deletions are paused. Absent / null ⇒ no banner (a shorter pause is routine). */
  sweepPause?: TrashSweepBannerName | null;
}

const INTEGRATION_LABELS: Record<string, string> = {
  plex: 'Plex',
  radarr: 'Radarr',
  sonarr: 'Sonarr',
  tautulli: 'Tautulli',
  seerr: 'Seerr',
};

/** What a viewer is told, or null when nothing is wrong (or not known yet). */
function viewerProblem(
  status: SafetyStatus | undefined,
  failed: boolean,
): { state: 'warn' | 'down'; text: string } | null {
  if (failed || (status !== undefined && !status.reachable)) {
    return {
      state: 'down',
      text: 'Trash is paused right now. You can look around, but nothing can be saved or deleted until it’s back.',
    };
  }
  if (status === undefined) return null;
  if (!status.safe) {
    return {
      state: 'warn',
      text: 'Deletions are paused while a problem is fixed. You can still save titles.',
    };
  }
  return status.sweepPause ? { state: 'warn', text: SWEEP_PAUSED_COPY[status.sweepPause] } : null;
}

/** DESIGN-010 D-04 — the safety banner: always there with the detail, or problems only. */
export function SafetyBanner({
  detail,
  status,
  loading,
  failed,
}: {
  detail: 'full' | 'problems';
  status: SafetyStatus | undefined;
  loading: boolean;
  failed: boolean;
}) {
  if (detail === 'problems') {
    const problem = loading ? null : viewerProblem(status, failed);
    if (problem === null) return null;
    return (
      <div
        className="trash-safety"
        data-state={problem.state}
        data-testid="trash-safety"
        role="status"
      >
        <span className="trash-safety__dot" aria-hidden="true" />
        <span>{problem.text}</span>
      </div>
    );
  }
  let state: 'loading' | 'safe' | 'warn' | 'down';
  let body: ReactNode;
  if (loading) {
    state = 'loading';
    body = <span className="muted">Checking Maintainerr…</span>;
  } else if (failed || status === undefined || !status.reachable) {
    state = 'down';
    body = (
      <span>
        <strong>Maintainerr is unreachable.</strong> Trash is read-only until it’s back — nothing
        can be saved, expedited, or edited.
      </span>
    );
  } else if (!status.safe) {
    state = 'warn';
    const aging = status.agingViolations ?? [];
    if (aging.length > 0) {
      // The auto-delete safeguard tripped: Maintainerr's own worker could mass-delete a pool
      // outside the batch/guardian pipeline. Surface the specific pool + reason (DESIGN-010 errata).
      body = (
        <span>
          <strong>Maintainerr auto-delete safeguard tripped</strong> — {aging.join('; ')}. Deletion
          actions are disabled until this is corrected.
        </span>
      );
    } else {
      const down = Object.entries(status.integrations)
        .filter(([, ok]) => !ok)
        .map(([k]) => INTEGRATION_LABELS[k] ?? k);
      body = (
        <span>
          <strong>Maintainerr safety check failed</strong> — {down.join(', ')} not connected.
          Deletion actions are disabled until every integration is back (the watch/keep signal chain
          can’t be trusted without them).
        </span>
      );
    }
  } else if (status.sweepPause) {
    // ADR-093 / DESIGN-052 D-10 — deletions have been paused for 6 hours or more. Shown in the banner's own reserved
    // row (a recolor, never a new row under the page — ADR-015); Maintainerr trouble above takes precedence.
    state = 'warn';
    body = (
      <span data-testid="trash-sweep-paused" data-reason={status.sweepPause}>
        <strong>{SWEEP_PAUSED_COPY[status.sweepPause]}</strong>
      </span>
    );
  } else {
    state = 'safe';
    body = (
      <span>
        <strong>Maintainerr connected</strong>
        {status.version !== null ? ` · v${status.version}` : ''} · {status.armedRules} rule
        {status.armedRules === 1 ? '' : 's'} armed · {status.activeCollections} active collection
        {status.activeCollections === 1 ? '' : 's'}
      </span>
    );
  }
  return (
    <div className="trash-safety" data-state={state} data-testid="trash-safety" role="status">
      <span className="trash-safety__dot" aria-hidden="true" />
      {body}
    </div>
  );
}
