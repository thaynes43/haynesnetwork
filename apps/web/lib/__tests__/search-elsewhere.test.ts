import { describe, expect, it } from 'vitest';
import { libraryTabHref, requestOffers, tabsWithMatches } from '../search-elsewhere';

const TABS = [
  { key: 'movies', label: 'Movies' },
  { key: 'tv', label: 'TV' },
  { key: 'peloton', label: 'Peloton' },
  { key: 'books', label: 'Books' },
] as const;

describe('tabsWithMatches (DESIGN-026 D-12)', () => {
  it('lists the other tabs that have matches, in tab order, and skips the empty ones', () => {
    expect(
      tabsWithMatches({
        tabs: TABS,
        open: 'movies',
        query: 'dune',
        counts: { movies: 0, tv: 1, books: 3 },
      }),
    ).toEqual([
      { key: 'tv', label: 'TV', count: 1 },
      { key: 'books', label: 'Books', count: 3 },
    ]);
  });

  it('names the whole open tab when filters or a grouped view were hiding its own matches', () => {
    const hidden = (open: 'movies' | 'books', counts: { movies?: number; books?: number }) =>
      tabsWithMatches({ tabs: TABS, open, query: 'dune', counts });
    expect(hidden('movies', { movies: 2 })).toEqual([
      { key: 'movies', label: 'All movies', count: 2 },
    ]);
    expect(hidden('books', { books: 1 })).toEqual([{ key: 'books', label: 'All books', count: 1 }]);
  });

  it('never lists a tab the caller does not have, whatever the counts say', () => {
    expect(
      tabsWithMatches({
        tabs: [TABS[0]],
        open: 'movies',
        query: 'dune',
        counts: { tv: 4, books: 2 },
      }),
    ).toEqual([]);
  });

  it('counts Peloton and YouTube by show title, the way those tabs search', () => {
    expect(
      tabsWithMatches({
        tabs: TABS,
        open: 'movies',
        query: ' Yoga ',
        counts: {},
        shows: { peloton: ['Yoga', 'Power Yoga', 'Cycling'], youtube: ['Yoga at home'] },
      }),
    ).toEqual([{ key: 'peloton', label: 'Peloton', count: 2 }]);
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
