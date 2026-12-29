'use client';

// DESIGN-026 D-12: the empty state of a Library search. It says which of the person's other tabs have a match, with a
// count and a link that keeps the search, and when none does it offers to request the title.
//
// Cost: nothing is asked while a tab still has results, and nothing on a keystroke. Once the open tab has come up empty
// and the typing has stopped, it makes one count call. Peloton and YouTube are matched in the browser against the same
// list those tabs load, read once and kept for five minutes. Those reads go to Plex, so each travels on its own: a Plex
// server that hangs never holds up the counts. After WAIT_MS the card stops waiting for whatever has not answered.
//
// Access: `tabs` is the server's list of tabs for this account (library/page.tsx), and every call here applies the same
// gate again on the server. A tab the person cannot open is never named.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { LibrarySearchCounts } from '@hnet/api';
import { trpc } from '@/lib/trpc-client';
import type { LibraryWallId } from '@/lib/library-views';
import {
  requestOffers,
  searchAnswer,
  type Check,
  type RequestOffer,
  type SearchAnswer,
  type SearchMatch,
  type SearchTab,
} from '@/lib/search-elsewhere';

/** The search box already waits 250 ms before it searches; this waits for a real pause on top of that. */
const SETTLE_MS = 400;
/** The server refuses shorter queries: one letter matches half the library. */
const MIN_QUERY = 2;
const SHOWS_STALE_MS = 5 * 60_000;
/** How long the card waits for an answer before it says so. A match that comes later is still added, below. */
const WAIT_MS = 8_000;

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
  where,
  query: rawQuery,
  searching,
  scope,
  hidden = null,
}: {
  open: LibraryWallId;
  /** What was searched, as it reads after "Nothing": "in Movies", "by this author". */
  where: string;
  query: string;
  /** The open tab is still looking for this query, so "nothing" is not known yet. */
  searching: boolean;
  scope: SearchScope;
  /** A match in the open tab that a category chip is hiding. */
  hidden?: SearchMatch | null;
}) {
  const query = rawQuery.trim();
  const settled = useSettled(query);
  const ready = !searching && settled === query && query.length >= MIN_QUERY;
  const asks = (key: LibraryWallId) => open !== key && scope.tabs.some((t) => t.key === key);

  const countsQuery = trpc.library.searchCounts.useQuery(
    { query },
    { enabled: ready, staleTime: 60_000, refetchOnWindowFocus: false },
  );
  const counts: Check<LibrarySearchCounts> =
    countsQuery.data !== undefined
      ? { state: 'done', data: countsQuery.data.counts }
      : { state: countsQuery.isError ? 'failed' : 'pending' };

  const peloton = usePlexShows('peloton', ready && asks('peloton'));
  const youtube = usePlexShows('youtube', ready && asks('youtube'));
  const shows = {
    ...(asks('peloton') ? { peloton } : {}),
    ...(asks('youtube') ? { youtube } : {}),
  };
  const gaveUp = {
    counts: useGaveUp(ready && counts.state === 'pending', query),
    plex: useGaveUp(ready && Object.values(shows).some((s) => s.state === 'pending'), query),
  };

  const answer: SearchAnswer | null = ready
    ? searchAnswer({
        tabs: scope.tabs,
        open,
        query,
        counts,
        shows,
        gaveUp,
        hidden,
      })
    : null;

  const offering = answer?.verdict === 'none' || answer?.verdict === 'unsure';
  const apps = trpc.catalog.myApps.useQuery(undefined, {
    enabled: offering,
    staleTime: SHOWS_STALE_MS,
    refetchOnWindowFocus: false,
  });

  // The list of apps says whether this account has Seerr. If it hangs too, the card goes on without that button, and
  // leaves it out for this search so that it cannot push the others aside.
  const appsGaveUp = useGaveUp(offering && apps.isLoading, query);

  return (
    <SearchElsewhereCard
      where={where}
      query={query}
      searching={searching}
      onlyTab={scope.tabs.length <= 1}
      answer={
        offering && apps.isLoading && !appsGaveUp
          ? { verdict: 'checking', matches: [], late: [] }
          : answer
      }
      offers={requestOffers({
        open,
        query,
        seerrUrl: appsGaveUp ? null : (apps.data?.find((a) => a.slug === 'seerr')?.url ?? null),
        canRequestBooks: scope.canRequestBooks,
      })}
    />
  );
}

/** True once `waiting` has lasted WAIT_MS for this search, and it stays true for this search. */
function useGaveUp(waiting: boolean, query: string): boolean {
  const [gaveUpOn, setGaveUpOn] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setGaveUpOn(query), WAIT_MS);
    return () => clearTimeout(t);
  }, [waiting, query]);
  return gaveUpOn === query;
}

/** The shows of a Plex tab, on a request of their own. A list the server could not read counts as failed. */
function usePlexShows(library: 'peloton' | 'youtube', enabled: boolean): Check<readonly string[]> {
  const list = trpc.ytdlsub.list.useQuery(
    { library },
    {
      enabled,
      staleTime: (q) => (q.state.data?.unavailable === true ? 0 : SHOWS_STALE_MS),
      refetchOnWindowFocus: false,
      trpc: { context: { skipBatch: true } },
    },
  );
  if (list.data !== undefined && !list.data.unavailable) {
    return { state: 'done', data: list.data.items.map((s) => s.title) };
  }
  const answered = list.isError || list.data !== undefined;
  return { state: answered && !list.isFetching ? 'failed' : 'pending' };
}

/** What the card looks like for an answer. Kept free of queries so each state can be tested as it reads. */
export function SearchElsewhereCard({
  where,
  query,
  searching,
  answer,
  offers,
  onlyTab,
}: {
  /** What was searched, as it reads after "Nothing": "in Movies", "by this author". */
  where: string;
  query: string;
  searching: boolean;
  /** null: nothing has been asked yet. */
  answer: SearchAnswer | null;
  offers: readonly RequestOffer[];
  onlyTab: boolean;
}) {
  const canRequest = offers.length > 0;
  return (
    <section className="card empty-state search-elsewhere" data-testid="search-empty">
      <p>{searching ? 'Searching…' : `Nothing ${where} matches “${query}”.`}</p>
      {/* Reserved height, and nothing sits below this card, so the answer moves nothing (ADR-015). */}
      <div className="search-elsewhere__answer" role="status">
        {answer?.verdict === 'checking' ? (
          <p>{onlyTab ? 'Checking…' : 'Checking your other tabs…'}</p>
        ) : null}
        {answer?.verdict === 'found' ? (
          <>
            <p>Look here instead:</p>
            <MatchLinks matches={answer.matches} />
          </>
        ) : null}
        {answer?.verdict === 'none' || answer?.verdict === 'unsure' ? (
          <>
            <p>
              {answer.verdict === 'unsure'
                ? onlyTab
                  ? 'We couldn’t check everything, so it may still be here. '
                  : 'Some of your other tabs couldn’t be checked, so it may be there. '
                : onlyTab
                  ? ''
                  : 'Your other tabs don’t have it either. '}
              {canRequest
                ? 'Check the spelling, or ask for it:'
                : 'Check the spelling and try again.'}
            </p>
            {canRequest ? (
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
            {answer.late.length > 0 ? (
              <>
                <p>It turned up after all:</p>
                <MatchLinks matches={answer.late} />
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}

function MatchLinks({ matches }: { matches: readonly SearchMatch[] }) {
  return (
    <ul className="search-elsewhere__links" data-testid="search-elsewhere">
      {matches.map((m) => (
        <li key={m.href}>
          <Link className="btn" href={m.href} scroll={false}>
            {`${m.label} (${m.count} ${m.count === 1 ? 'match' : 'matches'})`}
          </Link>
        </li>
      ))}
    </ul>
  );
}
