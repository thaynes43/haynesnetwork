// ADR-071 / DESIGN-004 D-24 — the MEDIA-ACTION REGISTRY: the single source of truth for
// every per-item media action's canonical label + look, the action analog of
// LIBRARY_VIEW_REGISTRY (ADR-051 C-01 "config, not components"). NO call site ever types a
// media-action label or a `btn` class again — a surface names an action TYPE and the registry
// supplies the ONE canonical string + variant. Adding or changing an action is a registry-row
// edit; the `action-anatomy` lint guard (DESIGN-004 D-24) fails CI the moment anyone hand-rolls
// a Fix/Force-Search button instead.
//
// React-free on purpose (mirrors icons/registry.ts) so non-React consumers — @hnet/api, guards —
// can import it without pulling React types.
import type { IconKey } from '../icons/registry';

/** Every per-item media action the estate exposes. One entry per verb, keyed here. */
export type MediaActionType =
  | 'fix'
  | 'forceSearch'
  | 'consume'
  | 'retryImport'
  | 'notOnDisk'
  | 'importDownload'
  | 'checkImportDownload'
  | 'moveFile'
  | 'pickRelease'
  | 'grabRelease'
  | 'playbackHelp'
  | 'audioLanguage'
  | 'findSubtitles'
  | 'moveEpisode'
  | 'reportProblem';

/** The two canonical looks: `primary` = green accent pill (`.btn.primary`); `outline` = neutral
 *  surface pill (`.btn`). Owner rule (ADR-071): Fix is ALWAYS the green pill; Force Search is
 *  ALWAYS the outline pill — even when Force Search is a missing item's only action. */
export type MediaActionVariant = 'primary' | 'outline';

export interface MediaActionSpec {
  type: MediaActionType;
  /** The ONE canonical label for this verb (per-app only for `consume`; see MEDIA_ACTIONS). */
  label: string;
  variant: MediaActionVariant;
  /** true ⇒ the fire path is an inline two-step ConfirmButton (ADR-014, hard rule 8); false ⇒ a
   *  plain button (the action opens its own explanatory Modal/dialog, or is inert). */
  destructive: boolean;
  /** consume only — renders the external ↗ jump (target=_blank, rel=noopener). */
  external?: boolean;
  /** Optional leading glyph (unused today; reserved so an action can gain an icon by registry edit). */
  icon?: IconKey;
}

/**
 * The registry. This is the WHOLE vocabulary of media-action looks/labels:
 * - `fix` — the green primary "repair this grab" pill. On-disk items only.
 * - `forceSearch` — the outline "re-grab / go find it" pill. On-disk AND missing items.
 * - `consume` — the primary external ↗ pill (Watch on Plex / Read in Kavita / Listen on ABS). Its
 *   label is the ONLY per-app label (correct — it names the serving app), so it is passed at the
 *   call site through <ConsumeLink label=…>; the entry here fixes the look, not the string.
 * - `retryImport` — the activity-failure "retry the stuck import" outline pill.
 * - `notOnDisk` — the inert, disabled "Not on Disk" pill shown where a missing item has no consume.
 * - `importDownload` — ADR-109 / DESIGN-055 D-01, D-07: the Repair Guide's "Import it" confirm, which adds a finished
 *   download that passed the Import Check to its missing episode or movie. Shown only inside the guide's Modal (the
 *   explanatory confirm, hard rule 8), so it is not destructive here: nothing is deleted or blocked.
 * - `checkImportDownload` — DESIGN-055 D-05 owned-import amendment: "Check and import" evaluates a finished
 *   download against the request's entire intended episode set before importing. Its raw Import Check remains visible
 *   in the explanatory Modal; an existing file is never replaced by this continuation.
 * - `moveFile` — ADR-109 / DESIGN-055 D-04, D-05 (PLAN-077 P4): "Move it", the Title Check flag's action on an episode
 *   whose file's own name says it is another episode. It opens the Repair Guide at the Episode Re-map preview (the
 *   explanatory Modal), where the counted confirm ("Move 1 file") runs it; a re-map never deletes a file, so it is not
 *   destructive. An outline pill, so it never competes with the row's green Fix.
 * - `pickRelease`: ADR-109 C-06 / DESIGN-055 D-06 (PLAN-077 P5): "See every release", the Release Pick's entry beside
 *   Force Search (a missing episode or movie) and on an episode a re-map left empty. It opens the release list inside the
 *   guide's Modal (one hourly media action); nothing is grabbed until the person confirms there, so it is not destructive.
 *   An outline pill, like the Force Search it sits beside.
 * - `grabRelease`: DESIGN-055 D-01, D-06: "Grab this release", the Release Pick's confirm. Shown only on the guide's
 *   explanatory confirm step (hard rule 8), which says what it found and what it will do; it downloads one release and
 *   deletes or blocks nothing, so it is not destructive. A green primary, like "Import it".
 * - `playbackHelp`, `audioLanguage`, `findSubtitles`, `moveEpisode`, `reportProblem`: ADR-130 / DESIGN-055 D-16, "Where
 *   the old choices go". What the Fix dialog used to ask on an episode, each under its own name in the row's "More" menu
 *   (`MediaActionMenu`), because Fix itself asks nothing. Each opens its own Modal, and none is started by Fix.
 */
export const MEDIA_ACTIONS: Record<MediaActionType, MediaActionSpec> = {
  fix: { type: 'fix', label: 'Fix', variant: 'primary', destructive: false },
  forceSearch: { type: 'forceSearch', label: 'Force Search', variant: 'outline', destructive: false },
  // consume's label is supplied per-app at the call site (Watch on Plex / Read in Kavita …).
  consume: { type: 'consume', label: '', variant: 'primary', external: true, destructive: false },
  retryImport: { type: 'retryImport', label: 'Retry import', variant: 'outline', destructive: false },
  notOnDisk: { type: 'notOnDisk', label: 'Not on Disk', variant: 'outline', destructive: false },
  importDownload: {
    type: 'importDownload',
    label: 'Import it',
    variant: 'primary',
    destructive: false,
  },
  checkImportDownload: {
    type: 'checkImportDownload',
    label: 'Check and import',
    variant: 'primary',
    destructive: false,
  },
  moveFile: { type: 'moveFile', label: 'Move it', variant: 'outline', destructive: false },
  pickRelease: { type: 'pickRelease', label: 'See every release', variant: 'outline', destructive: false },
  grabRelease: { type: 'grabRelease', label: 'Grab this release', variant: 'primary', destructive: false },
  playbackHelp: { type: 'playbackHelp', label: 'Playback help', variant: 'outline', destructive: false },
  audioLanguage: { type: 'audioLanguage', label: 'Audio language', variant: 'outline', destructive: false },
  findSubtitles: { type: 'findSubtitles', label: 'Find subtitles', variant: 'outline', destructive: false },
  moveEpisode: { type: 'moveEpisode', label: 'Move to another episode', variant: 'outline', destructive: false },
  reportProblem: { type: 'reportProblem', label: 'Report a problem', variant: 'outline', destructive: false },
};

/** The action types (registry keys) — for exhaustive iteration in guards/tests. */
export const MEDIA_ACTION_TYPES = Object.keys(MEDIA_ACTIONS) as MediaActionType[];

/** Compose the on-button label: the canonical verb, plus an optional grain qualifier appended as
 *  " · {scopeLabel}" (e.g. "Force Search · Season 2", "Fix · Whole show"). Scope is a qualifier,
 *  never a fork of the label string (ADR-071 — "Force Search show"/"Fix season" are retired). */
export function composeActionLabel(spec: MediaActionSpec, scopeLabel?: string | null): string {
  const base = spec.label;
  return scopeLabel ? `${base} · ${scopeLabel}` : base;
}
