'use client';

// ADR-057 / DESIGN-029 (PLAN-045) — the Integrations HUB: one provider CARD per integration (the
// Trash-Overview card idiom — a whole-card button, token tones, reserved stat blocks), pushing into
// the provider's SUB-SECTION (D-19: sub-navigation PUSHES — /integrations/goodreads is a screen of
// its own; Back returns to the hub). The v0.49.0 flat page (link card + coverage + requests wall)
// moved INTO the Goodreads sub-section; this hub stays a stable directory as the saga's future
// providers (Hardcover / Trakt / …) slot in as sibling cards.
import { useRouter } from 'next/navigation';
import { KindIcon } from '@/components/kind-icon';
import { REQUEST_WORDS, currentRequests } from '@/lib/book-lists';
import { trpc } from '@/lib/trpc-client';
import { isFirstSyncPending } from '@/lib/integrations-coverage';

const PENDING_POLL_MS = 4000;

function GoodreadsCard() {
  const router = useRouter();
  // Poll while a just-linked integration awaits its first sync so the card's stats fill in live.
  const overviewQ = trpc.integrations.overview.useQuery(undefined, {
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && isFirstSyncPending(d.integration.linked, d.integration.lastSyncedAt)
        ? PENDING_POLL_MS
        : false;
    },
  });
  const data = overviewQ.data;
  const linked = data?.integration.linked ?? false;
  // Until the overview answers, the card claims neither state (it used to flash "Not linked" at a linked user).
  const checking = overviewQ.isPending;
  const pending = isFirstSyncPending(linked, data?.integration.lastSyncedAt ?? null);
  const shelvedTotal = data?.shelves.reduce((sum, s) => sum + s.total, 0) ?? 0;

  return (
    <button
      type="button"
      className="hub-card"
      data-testid="hub-card-goodreads"
      onClick={() => router.push('/integrations/goodreads')}
    >
      <span className="hub-card__head">
        <span className="integrations-provider">
          <span className="integrations-provider__glyph" aria-hidden="true">
            G
          </span>
          <span className="integrations-provider__name">Goodreads</span>
        </span>
        {checking ? (
          <span className="badge badge--muted">Checking…</span>
        ) : data?.integration.status === 'error' ? (
          <span className="badge badge--warn">Sync unavailable</span>
        ) : linked ? (
          <span className="badge badge--ok">Linked</span>
        ) : (
          <span className="badge badge--muted">Not linked</span>
        )}
      </span>
      {/* The stat block reserves its footprint either way (ADR-015) — the not-linked / pending /
          linked swaps recolor and re-copy, never reflow. */}
      <span className="hub-card__stats">
        {checking ? null : !linked ? (
          <span className="hub-card__hint">
            Goodreads retired the RSS feeds used to link and update shelves.
          </span>
        ) : pending ? (
          <span className="hub-card__hint" data-testid="hub-card-pending">
            First sync in progress…
          </span>
        ) : (
          <>
            <span className="hub-card__stat" data-testid="hub-card-coverage">
              <span className="hub-card__num">{data?.headline.pct ?? 0}%</span>
              <span className="hub-card__unit">of your want shelf</span>
            </span>
            <span className="hub-card__stat">
              <span className="hub-card__num">{shelvedTotal}</span>
              <span className="hub-card__unit">shelved books</span>
            </span>
          </>
        )}
      </span>
      <span className="hub-card__open" aria-hidden="true">
        Open ›
      </span>
    </button>
  );
}

// ADR-127 / DESIGN-056 D-08 (PLAN-092) — Book lists needs no connection, so it leads the hub.
function BookListsCard() {
  const router = useRouter();
  const listsQ = trpc.bookLists.lists.useQuery();
  const requestsQ = trpc.bookLists.requests.useQuery();
  const saved = new Set(listsQ.data?.flatMap((list) => list.workKeys)).size;
  // One entry per book, however many formats were asked for (DESIGN-056 D-08).
  const requested = currentRequests(requestsQ.data).length;
  return (
    <button
      type="button"
      className="hub-card"
      data-testid="hub-card-book-lists"
      onClick={() => router.push('/integrations/book-lists')}
    >
      <span className="hub-card__head">
        <span className="integrations-provider">
          <span className="integrations-provider__glyph" aria-hidden="true">
            <KindIcon kind="book" className="bl-glyph" />
          </span>
          <span className="integrations-provider__name">Book lists</span>
        </span>
      </span>
      <span className="hub-card__stats">
        {saved === 0 && requested === 0 ? (
          <span className="hub-card__hint">{REQUEST_WORDS.hub}</span>
        ) : (
          <>
            <span className="hub-card__stat">
              <span className="hub-card__num">{saved}</span>
              <span className="hub-card__unit">saved {saved === 1 ? 'book' : 'books'}</span>
            </span>
            <span className="hub-card__stat">
              <span className="hub-card__num">{requested}</span>
              <span className="hub-card__unit">requested {requested === 1 ? 'book' : 'books'}</span>
            </span>
          </>
        )}
      </span>
      <span className="hub-card__open" aria-hidden="true">
        Open ›
      </span>
    </button>
  );
}

// ADR-072 / DESIGN-043 D-01/D-15 (PLAN-052 PR4a) — the Collections manager is now a first-class
// top-level /collections page (its own nav entry), no longer an Integrations hub card. The card was
// removed in the move; the old /integrations/collections route redirects to /collections.

export function IntegrationsClient() {
  return (
    <div className="integrations-page">
      <h1 className="page-title">Integrations</h1>
      <p className="muted integrations-intro">
        Find and request books, check your connections and view previously synced items.
      </p>
      <div className="hub-cards" data-testid="integrations-hub">
        <BookListsCard />
        <GoodreadsCard />
        {/* The saga's future providers slot in here as sibling cards — an honest placeholder, not a
            dead control (no button semantics). */}
        <div className="hub-card hub-card--ghost" aria-hidden="true">
          <span className="hub-card__head">
            <span className="integrations-provider">
              <span className="integrations-provider__glyph integrations-provider__glyph--ghost">
                +
              </span>
              <span className="integrations-provider__name muted">More providers</span>
            </span>
          </span>
          <span className="hub-card__stats">
            <span className="hub-card__hint">
              Hardcover, Trakt and friends arrive with the saga.
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
