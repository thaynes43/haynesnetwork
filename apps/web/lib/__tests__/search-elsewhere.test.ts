import { describe, expect, it } from 'vitest';
import {
  collectionsLabel,
  emptyWallText,
  inGroup,
  libraryTabHref,
  requestOffers,
  searchAnswer,
} from '../search-elsewhere';

const TABS = [
  { key: 'movies', label: 'Movies' },
  { key: 'tv', label: 'TV' },
  { key: 'peloton', label: 'Peloton' },
  { key: 'books', label: 'Books' },
] as const;

/** One settled look at every tab, unless a test says otherwise. */
const answer = (over: Partial<Parameters<typeof searchAnswer>[0]>) =>
  searchAnswer({
    tabs: TABS,
    open: 'movies',
    query: 'dune',
    counts: { state: 'done', data: {} },
    shows: { peloton: { state: 'done', data: [] } },
    gaveUp: { counts: false, plex: false },
    ...over,
  });
const names = (list: { label: string; count: number }[]) =>
  list.map((m) => `${m.label} ${m.count}`);
const done = <T>(data: T) => ({ state: 'done' as const, data });

describe('searchAnswer (DESIGN-026 D-12)', () => {
  it('lists the tabs that have matches, in tab order, and skips the empty ones', () => {
    const a = answer({ counts: done({ movies: 0, tv: 1, books: 3 }) });
    expect(a.verdict).toBe('found');
    expect(names(a.matches)).toEqual(['TV 1', 'Books 3']);
  });

  it('names the whole open tab when filters or a grouped view were hiding its own matches', () => {
    expect(names(answer({ counts: done({ movies: 2 }) }).matches)).toEqual(['All movies 2']);
    expect(names(answer({ open: 'books', counts: done({ books: 1 }) }).matches)).toEqual([
      'All books 1',
    ]);
  });

  it('never lists a tab the caller does not have, whatever the counts say', () => {
    const a = answer({
      tabs: [TABS[0]],
      counts: done({ tv: 4, books: 2 }),
      shows: { youtube: done(['Dune']) },
    });
    expect(a).toEqual({ verdict: 'none', matches: [], late: [] });
  });

  it('counts Peloton and YouTube by show title, the way those tabs search', () => {
    const a = answer({
      query: ' Yoga ',
      shows: { peloton: done(['Yoga', 'Power Yoga', 'Cycling']) },
    });
    expect(names(a.matches)).toEqual(['Peloton 2']);
  });

  it('shows the count matches at once, while a Plex list still hangs', () => {
    const a = answer({ counts: done({ tv: 1 }), shows: { peloton: { state: 'pending' } } });
    expect(a.verdict).toBe('found');
    expect(names(a.matches)).toEqual(['TV 1']);
  });

  it('puts a late Plex match after what is already shown, never between', () => {
    const counts = done({ tv: 1, books: 3 });
    const before = names(answer({ counts, shows: { peloton: { state: 'pending' } } }).matches);
    const after = names(answer({ counts, shows: { peloton: done(['Dune']) } }).matches);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.at(-1)).toBe('Peloton 1');
  });

  it('two Plex lists arrive together, so the first cannot be pushed aside by the second', () => {
    const tabs = [...TABS, { key: 'youtube', label: 'YouTube' } as const];
    const a = answer({
      tabs,
      counts: done({ tv: 1 }),
      shows: { peloton: { state: 'pending' }, youtube: done(['Dune']) },
    });
    expect(names(a.matches)).toEqual(['TV 1']);
  });

  it('waits for the counts before it shows a Plex match, for the same reason', () => {
    const a = answer({ counts: { state: 'pending' }, shows: { peloton: done(['Dune']) } });
    expect(a).toEqual({ verdict: 'checking', matches: [], late: [] });
  });

  it('says "none of them" only when every tab has answered', () => {
    expect(answer({}).verdict).toBe('none');
    expect(answer({ shows: { peloton: { state: 'pending' } } }).verdict).toBe('checking');
    expect(answer({ shows: { peloton: { state: 'failed' } } }).verdict).toBe('unsure');
    expect(answer({ counts: { state: 'failed' } }).verdict).toBe('unsure');
  });

  it('stops waiting for a hung Plex list, and keeps a match that turns up later apart', () => {
    const hung = answer({
      shows: { peloton: { state: 'pending' } },
      gaveUp: { counts: false, plex: true },
    });
    expect(hung).toEqual({ verdict: 'unsure', matches: [], late: [] });
    const later = answer({
      shows: { peloton: done(['Dune']) },
      gaveUp: { counts: false, plex: true },
    });
    expect(later.verdict).toBe('unsure');
    expect(later.matches).toEqual([]);
    expect(names(later.late)).toEqual(['Peloton 1']);
  });

  it('stops waiting for a hung count too, and adds its late answer below', () => {
    const gaveUp = { counts: true, plex: true };
    const shows = { peloton: done(['Dune']) };
    expect(answer({ counts: { state: 'pending' }, shows, gaveUp })).toEqual({
      verdict: 'unsure',
      matches: [],
      late: [],
    });
    const later = answer({ counts: done({ tv: 1 }), shows, gaveUp });
    expect(later.verdict).toBe('unsure');
    expect(later.matches).toEqual([]);
    expect(names(later.late)).toEqual(['TV 1', 'Peloton 1']);
  });

  it('keeps count matches where they are when only Plex was given up on', () => {
    const a = answer({
      counts: done({ tv: 1 }),
      shows: { peloton: { state: 'pending' } },
      gaveUp: { counts: false, plex: true },
    });
    expect(a.verdict).toBe('found');
    expect(names(a.matches)).toEqual(['TV 1']);
  });

  it('puts a match a category chip was hiding first, without waiting for anything', () => {
    const hidden = { label: 'All collections', count: 1, href: '/library?tab=movies' };
    const a = answer({ counts: { state: 'pending' }, hidden });
    expect(a.verdict).toBe('found');
    expect(names(a.matches)).toEqual(['All collections 1']);
  });
});

describe('collectionsLabel', () => {
  it('names the category chip that is on, so the reason for an empty search is on the page', () => {
    expect(collectionsLabel('Collections', undefined)).toBe('Collections');
    expect(collectionsLabel('Collections', 'Holiday')).toBe('Holiday collections');
  });
});

describe('inGroup', () => {
  it('reads as English for every kind of group', () => {
    expect(inGroup('author')).toBe('by this author');
    expect(inGroup('genre')).toBe('in this genre');
    expect(inGroup('collection')).toBe('in this collection');
  });
});

describe('emptyWallText', () => {
  it('is about the open group, not the whole tab, once a group is open', () => {
    const drilled = (gone: boolean) =>
      emptyWallText({ label: 'Movies', group: { noun: 'collection', gone }, hasFilters: false });
    expect(drilled(false)).toBe('Nothing in this collection yet.');
    expect(drilled(true)).toBe('This collection isn’t here any more.');
    expect(
      emptyWallText({ label: 'Books', group: { noun: 'author', gone: false }, hasFilters: false }),
    ).toBe('Nothing by this author yet.');
  });

  it('blames the filters before it says the tab is empty', () => {
    expect(emptyWallText({ label: 'Movies', group: null, hasFilters: true })).toBe(
      'Nothing matches your filters.',
    );
    expect(emptyWallText({ label: 'Movies', group: null, hasFilters: false })).toBe(
      'Nothing in Movies yet.',
    );
  });
});

describe('libraryTabHref', () => {
  const params = (href: string) => Object.fromEntries(new URL(href, 'https://x.test').searchParams);

  it('keeps the search', () => {
    expect(params(libraryTabHref('music', 'R&B hits'))).toEqual({ tab: 'music', q: 'R&B hits' });
  });

  it('asks for the view that lists titles, so a saved Collections or Authors view cannot hide them', () => {
    expect(params(libraryTabHref('movies', 'dune'))).toEqual({
      tab: 'movies',
      view: 'flat',
      q: 'dune',
    });
    expect(params(libraryTabHref('tv', 'dune'))).toEqual({
      tab: 'tv',
      view: 'hierarchy',
      q: 'dune',
    });
    expect(params(libraryTabHref('books', 'dune'))).toEqual({
      tab: 'books',
      view: 'flat',
      q: 'dune',
    });
    expect(params(libraryTabHref('comics', 'dune'))).toEqual({
      tab: 'comics',
      view: 'grouped',
      by: 'series',
      q: 'dune',
    });
  });
});

describe('requestOffers', () => {
  const both = { seerrUrl: 'https://seerr.example.com/', canRequestBooks: true };

  it('offers Seerr with the search filled in, and Book lists', () => {
    expect(requestOffers({ ...both, open: 'movies', query: 'dune & co' })).toEqual([
      {
        label: 'Request a movie or show',
        href: 'https://seerr.example.com/search?query=dune%20%26%20co',
        external: true,
      },
      { label: 'Find and request a book', href: '/integrations/book-lists', external: false },
    ]);
  });

  it('puts books first on the book tabs', () => {
    for (const open of ['books', 'comics'] as const) {
      expect(requestOffers({ ...both, open, query: 'dune' })[0]?.href).toBe(
        '/integrations/book-lists',
      );
    }
  });

  it('offers only what the account has', () => {
    expect(
      requestOffers({ seerrUrl: null, canRequestBooks: false, open: 'movies', query: 'x' }),
    ).toEqual([]);
    expect(
      requestOffers({ seerrUrl: null, canRequestBooks: true, open: 'movies', query: 'x' }),
    ).toHaveLength(1);
  });
});
