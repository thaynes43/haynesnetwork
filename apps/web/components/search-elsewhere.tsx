'use client';

// DESIGN-026 D-12: the empty state of a Library search. It says which of the person's other tabs have a match, with a
// count and a link that keeps the search, and when none does it offers to request the title.
//
// Cost: nothing is asked while a tab still has results, and nothing on a keystroke. Once the open tab has come up empty
// and the typing has stopped, it makes one count call. Peloton and YouTube are matched in the browser against the same
// list those tabs load, read once and kept for five minutes.
//
// Access: `tabs` is the server's list of tabs for this account (library/page.tsx), and every call here applies the same
// gate again on the server. A tab the person cannot open is never named.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { trpc } from '@/lib/trpc-client';
import type { LibraryWallId } from '@/lib/library-views';
import {
  libraryTabHref,
  requestOffers,
  tabsWithMatches,
  type SearchTab,
} from '@/lib/search-elsewhere';

/** The search box already waits 250 ms before it searches; this waits for a real pause on top of that. */
const SETTLE_MS = 400;
/** The server refuses shorter queries: one letter matches half the library. */
const MIN_QUERY = 2;
const SHOWS_STALE_MS = 5 * 60_000;

/** What the Library page knows about the other tabs, handed to whichever wall is open. */
export interface SearchScope {
  tabs: readonly SearchTab[];
  canRequestBooks: boolean;
}

function useSettled(value: string): string {
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), SETTLE_MS);
    return () => clearTimeout(t);
  }, [value]);
  return settled;
}

export function SearchElsewhere({
  open,
  label,
  query: rawQuery,
  searching,
  scope,
}: {
  open: LibraryWallId;
  label: string;
  query: string;
  /** The open tab is still looking for this query, so "nothing" is not known yet. */
  searching: boolean;
  scope: SearchScope;
}) {
  const query = rawQuery.trim();
  const settled = useSettled(query);
  const ready = !searching && settled === query && query.length >= MIN_QUERY;
  const has = (key: LibraryWallId) => scope.tabs.some((t) => t.key === key);

  const counts = trpc.library.searchCounts.useQuery(
    { query },
    { enabled: ready, staleTime: 60_000, refetchOnWindowFocus: false },
  );
  const showsOptions = (key: 'peloton' | 'youtube') => ({
    enabled: ready && open !== key && has(key),
    staleTime: SHOWS_STALE_MS,
    refetchOnWindowFocus: false,
  });
  const peloton = trpc.ytdlsub.list.useQuery({ library: 'peloton' }, showsOptions('peloton'));
  const youtube = trpc.ytdlsub.list.useQuery({ library: 'youtube' }, showsOptions('youtube'));
  const shows = [
    { key: 'peloton' as const, list: peloton },
    { key: 'youtube' as const, list: youtube },
  ].filter(({ key }) => open !== key && has(key));

  const settledAll = ready && !counts.isLoading && shows.every(({ list }) => !list.isLoading);
  // A tab that could not be read is a "don't know", so the message must not claim that no tab has it.
  const unknown =
    counts.isError || shows.some(({ list }) => list.isError || list.data?.unavailable === true);
  const matches = settledAll
    ? tabsWithMatches({
        tabs: scope.tabs,
        open,
        query,
        counts: counts.data?.counts ?? {},
        shows: {
          peloton: peloton.data?.items.map((s) => s.title),
          youtube: youtube.data?.items.map((s) => s.title),
        },
      })
    : [];

  const noMatch = settledAll && matches.length === 0;
  const apps = trpc.catalog.myApps.useQuery(undefined, {
    enabled: noMatch,
    staleTime: SHOWS_STALE_MS,
    refetchOnWindowFocus: false,
  });
  const nothing = noMatch && !apps.isLoading;
  const offers = nothing
    ? requestOffers({
        open,
        query,
        seerrUrl: apps.data?.find((a) => a.slug === 'seerr')?.url ?? null,
        canRequestBooks: scope.canRequestBooks,
      })
    : [];

  return (
    <section className="card empty-state search-elsewhere" data-testid="search-empty">
      <p>{searching ? 'Searching…' : `Nothing in ${label} matches “${query}”.`}</p>
      {/* Reserved height, and nothing sits below this card, so the answer moves nothing (ADR-015). */}
      <div className="search-elsewhere__answer" role="status">
        {matches.length > 0 ? (
          <>
            <p>Look here instead:</p>
            <ul className="search-elsewhere__links" data-testid="search-elsewhere">
              {matches.map((m) => (
                <li key={m.key}>
                  <Link className="btn" href={libraryTabHref(m.key, query)} scroll={false}>
                    {m.label} ({m.count} {m.count === 1 ? 'match' : 'matches'})
                  </Link>
                </li>
              ))}
            </ul>
          </>
        ) : nothing ? (
          <>
            <p>
              {unknown ? '' : scope.tabs.length > 1 ? 'Your other tabs don’t have it either. ' : ''}
              {offers.length > 0
                ? 'Check the spelling, or ask for it:'
                : 'Check the spelling and try again.'}
            </p>
            {offers.length > 0 ? (
              <ul className="search-elsewhere__links" data-testid="search-request">
                {offers.map((o) => (
                  <li key={o.href}>
                    {o.external ? (
                      <a className="btn" href={o.href} target="_blank" rel="noopener noreferrer">
                        {o.label}
                      </a>
                    ) : (
                      <Link className="btn" href={o.href}>
                        {o.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : ready ? (
          <p>Checking your other tabs…</p>
        ) : null}
      </div>
    </section>
  );
}
