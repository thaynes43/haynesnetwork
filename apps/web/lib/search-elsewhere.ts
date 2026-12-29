// DESIGN-026 D-12: what to say when a Library search finds nothing in the open tab. Pure rules; the component that asks
// for the counts is components/search-elsewhere.tsx.
import type { LibrarySearchCounts } from '@hnet/api';
import { WALL_VIEWS } from './library-view-registry';
import { WALL_VIEW_DEFAULTS, type LibraryWallId } from './library-views';

export interface SearchTab {
  key: LibraryWallId;
  label: string;
}

/** One link in the empty search card. */
export interface SearchMatch {
  label: string;
  count: number;
  href: string;
}

/** The two tabs that are read live from Plex. Their lists are small, so they are matched in the browser. */
export type PlexShowTab = 'peloton' | 'youtube';

/** The Peloton and YouTube tabs match on the show's title only. One rule for the tab and for its count. */
export function showTitleMatches(title: string, query: string): boolean {
  return title.toLowerCase().includes(query.trim().toLowerCase());
}

/** One source of answers: still asking, could not be read, or read. */
export type Check<T> = { state: 'pending' } | { state: 'failed' } | { state: 'done'; data: T };

export interface SearchAnswer {
  /**
   * `found`: there is somewhere to go. `none`: every tab answered and none has it. `unsure`: none has it so far, but a
   * tab could not be read. `checking`: too early to say anything.
   */
  verdict: 'checking' | 'found' | 'none' | 'unsure';
  matches: SearchMatch[];
  /** Matches that arrived after the card had already given up on them. They go below what is on screen. */
  late: SearchMatch[];
}

/**
 * What the card says, from whatever has answered so far. Only tabs in `tabs` (the ones this account can open) are ever
 * listed. The open tab is listed too when its own filters or grouped view hid a match, under the name of its full list.
 *
 * Hard rule 9: answers arrive at different times, so each group of links only ever goes AFTER the ones already shown:
 * a match hidden by a category chip (known at once), then the counts in tab order, then Peloton and YouTube together.
 */
export function searchAnswer(input: {
  tabs: readonly SearchTab[];
  open: LibraryWallId;
  query: string;
  counts: Check<LibrarySearchCounts>;
  /** Only the Plex tabs that were asked. */
  shows: Partial<Record<PlexShowTab, Check<readonly string[]>>>;
  /** What the card stopped waiting for. It stays true for this search, so a late answer is known to be late. */
  gaveUp: { counts: boolean; plex: boolean };
  /** The open tab's own match behind a category chip. */
  hidden?: SearchMatch | null;
}): SearchAnswer {
  const { tabs, open, query, counts, gaveUp } = input;
  const first = input.hidden ? [input.hidden] : [];
  if (counts.state === 'pending') {
    const verdict = first.length > 0 ? 'found' : gaveUp.counts ? 'unsure' : 'checking';
    return { verdict, matches: first, late: [] };
  }

  const link = (tab: SearchTab, count: number): SearchMatch[] =>
    count === 0
      ? []
      : [
          {
            label:
              tab.key === open
                ? (WALL_VIEWS[tab.key].flatLabel ?? `All ${tab.label.toLowerCase()}`)
                : tab.label,
            count,
            href: libraryTabHref(tab.key, query),
          },
        ];
  const isPlexTab = (key: LibraryWallId): key is PlexShowTab =>
    key === 'peloton' || key === 'youtube';
  const counted = tabs.flatMap((tab) =>
    isPlexTab(tab.key) || counts.state !== 'done' ? [] : link(tab, counts.data[tab.key] ?? 0),
  );
  const shows = Object.values(input.shows);
  const plexPending = shows.some((s) => s.state === 'pending');
  const plex = plexPending
    ? []
    : tabs.flatMap((tab) => {
        const list = isPlexTab(tab.key) ? input.shows[tab.key] : undefined;
        if (list?.state !== 'done') return [];
        return link(tab, list.data.filter((title) => showTitleMatches(title, query)).length);
      });

  if (first.length > 0) {
    return { verdict: 'found', matches: [...first, ...counted, ...plex], late: [] };
  }
  // The request suggestion is already on screen: what comes now goes below it.
  if (gaveUp.counts) return { verdict: 'unsure', matches: [], late: [...counted, ...plex] };
  if (counted.length > 0) return { verdict: 'found', matches: [...counted, ...plex], late: [] };
  if (gaveUp.plex) return { verdict: 'unsure', matches: [], late: plex };
  if (plexPending) return { verdict: 'checking', matches: [], late: [] };
  if (plex.length > 0) return { verdict: 'found', matches: plex, late: [] };
  const failed = counts.state === 'failed' || shows.some((s) => s.state === 'failed');
  return { verdict: failed ? 'unsure' : 'none', matches: [], late: [] };
}

/** The collection cards on screen, named with the category chip that narrows them ("Holiday collections"). */
export function collectionsLabel(label: string, category: string | undefined): string {
  return category === undefined ? label : `${category} ${label.toLowerCase()}`;
}

/** "by this author", "in this collection": an open group inside "Nothing ... matches" and "Nothing ... yet". */
export function inGroup(noun: string): string {
  return `${noun === 'author' ? 'by' : 'in'} this ${noun}`;
}

/** An empty wall with no search text. An open group is about the group, never about the whole tab. */
export function emptyWallText(input: {
  label: string;
  /** The open group: what to call it, and whether it is known to be gone (a stale or mistyped link). */
  group: { noun: string; gone: boolean } | null;
  hasFilters: boolean;
}): string {
  if (input.group?.gone) return `This ${input.group.noun} isn’t here any more.`;
  if (input.hasFilters) return 'Nothing matches your filters.';
  return input.group === null
    ? `Nothing in ${input.label} yet.`
    : `Nothing ${inGroup(input.group.noun)} yet.`;
}

/**
 * A tab with the search carried over and nothing else. It names the view that lists titles: a bare link would open the
 * view the person last saved there, and a wall of authors or collections cannot show a matching title.
 */
export function libraryTabHref(tab: LibraryWallId, query: string): string {
  const params = new URLSearchParams({ tab });
  const { offers, groupings = [] } = WALL_VIEWS[tab];
  if (offers.includes('flat') && offers.length > 1) {
    params.set('view', 'flat');
  } else if (offers.length > 1 || groupings.length > 1) {
    const { view, groupBy } = WALL_VIEW_DEFAULTS[tab];
    params.set('view', view);
    if (groupBy !== null) params.set('by', groupBy);
  }
  params.set('q', query);
  return `/library?${params.toString()}`;
}

export interface RequestOffer {
  label: string;
  href: string;
  external: boolean;
}

/** Where to ask for something we do not have. Only what this account can open, the open tab's own kind first. */
export function requestOffers(input: {
  open: LibraryWallId;
  query: string;
  /** The Seerr card's URL, or null when this account has no Seerr card. */
  seerrUrl: string | null;
  canRequestBooks: boolean;
}): RequestOffer[] {
  const video: RequestOffer[] =
    input.seerrUrl === null
      ? []
      : [
          {
            label: 'Request a movie or show',
            href: `${input.seerrUrl.replace(/\/+$/, '')}/search?query=${encodeURIComponent(input.query)}`,
            external: true,
          },
        ];
  const books: RequestOffer[] = input.canRequestBooks
    ? [{ label: 'Find and request a book', href: '/integrations/book-lists', external: false }]
    : [];
  return input.open === 'books' || input.open === 'comics'
    ? [...books, ...video]
    : [...video, ...books];
}
