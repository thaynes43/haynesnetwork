// DESIGN-026 D-12: what to say when a Library search finds nothing in the open tab. Pure rules; the component that asks
// for the counts is components/search-elsewhere.tsx.
import type { LibrarySearchCounts } from '@hnet/api';
import { WALL_VIEWS } from './library-view-registry';
import { WALL_VIEW_DEFAULTS, type LibraryWallId } from './library-views';

export interface SearchTab {
  key: LibraryWallId;
  label: string;
}

export interface TabMatch extends SearchTab {
  count: number;
}

/** The two tabs that are read live from Plex. Their lists are small, so they are matched in the browser. */
export type PlexShowTab = 'peloton' | 'youtube';

/** The Peloton and YouTube tabs match on the show's title only. One rule for the tab and for its count. */
export function showTitleMatches(title: string, query: string): boolean {
  return title.toLowerCase().includes(query.trim().toLowerCase());
}

/**
 * The tabs that would find this search, in tab order. Only tabs in `tabs` (the ones this account can open) are ever
 * listed. The open tab is listed too when its own filters or grouped view hid a match, under the name of its full list.
 */
export function tabsWithMatches(input: {
  tabs: readonly SearchTab[];
  open: LibraryWallId;
  query: string;
  counts: LibrarySearchCounts;
  shows?: Partial<Record<PlexShowTab, readonly string[]>>;
}): TabMatch[] {
  return input.tabs.flatMap((tab) => {
    const count =
      tab.key === 'peloton' || tab.key === 'youtube'
        ? (input.shows?.[tab.key] ?? []).filter((title) => showTitleMatches(title, input.query))
            .length
        : (input.counts[tab.key] ?? 0);
    if (count === 0) return [];
    const label =
      tab.key === input.open
        ? (WALL_VIEWS[tab.key].flatLabel ?? `All ${tab.label.toLowerCase()}`)
        : tab.label;
    return [{ key: tab.key, label, count }];
  });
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
