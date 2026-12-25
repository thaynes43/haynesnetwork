// ADR-055 / DESIGN-028 D-03 — read-only shelf client. Goodreads retired public RSS in October
// 2026. Only a complete feed can authorize a link or replace a previously synced shelf.
import { SaxesParser } from 'saxes';
import { GoodreadsError, GoodreadsHttpError } from './errors';
import { getText, type GetOptions } from './http';

/** One book read off a shelf RSS <item>. Fields the feed omits come back null (sparseness-tolerant). */
export interface GoodreadsShelfItem {
  /** The Goodreads book id (<book_id>) — the stable per-item key. */
  externalBookId: string;
  title: string;
  author: string | null;
  /** ISBN13 preferred, else ISBN10 (<isbn13>/<isbn>). Blank feed values → null. */
  isbn: string | null;
  /** The <book_image_url> — an external Goodreads CDN cover (fallback art). */
  coverUrl: string | null;
  /** When the user shelved it (<user_date_added>/<pubDate>). Null when unparseable. */
  shelvedAt: Date | null;
}

const toDate = (v: string | null): Date | null => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

function shelfItem(fields: Map<string, string>): GoodreadsShelfItem | null {
  const externalBookId = fields.get('book_id') ?? fields.get('guid');
  if (!externalBookId) return null;
  return {
    externalBookId,
    title: fields.get('title') ?? '(untitled)',
    author: fields.get('author_name') ?? null,
    isbn: normalizeIsbn(fields.get('isbn13')) ?? normalizeIsbn(fields.get('isbn')),
    coverUrl: fields.get('book_large_image_url') ?? fields.get('book_image_url') ?? null,
    shelvedAt: toDate(fields.get('user_date_added') ?? fields.get('pubDate') ?? null),
  };
}

function invalidFeed(): never {
  // Parser diagnostics can contain upstream text. Only this fixed message reaches sync history.
  throw new GoodreadsError('Goodreads did not return a valid shelf RSS feed.');
}

// RSS 2.0 channel metadata and namespaced extensions may accompany an empty shelf.
// An error page or misspelled item element inside a channel must not count as one.
const CHANNEL_METADATA = new Set([
  'title', 'link', 'description', 'language', 'copyright', 'managingEditor', 'webMaster',
  'pubDate', 'lastBuildDate', 'category', 'generator', 'docs', 'cloud', 'ttl', 'image',
  'rating', 'textInput', 'skipHours', 'skipDays',
]);

/** Validate through EOF, even after the last item. A partial snapshot could remove saved books. */
export function parseShelfRss(xml: string): GoodreadsShelfItem[] {
  const parser = new SaxesParser({ xmlns: true });
  const items: GoodreadsShelfItem[] = [];
  let depth = 0;
  let sawChannel = false;
  let sawItem = false;
  let fields: Map<string, string> | undefined;
  let text = '';

  parser.on('error', invalidFeed);
  parser.on('doctype', invalidFeed);
  parser.on('opentag', ({ name, local, uri }) => {
    depth += 1;
    if (depth === 1 && (name !== 'rss' || uri)) invalidFeed();
    if (depth === 2) {
      if (name !== 'channel' || uri || sawChannel) invalidFeed();
      sawChannel = true;
    }
    if (local === 'item') {
      if (depth !== 3 || uri || name !== 'item') invalidFeed();
      sawItem = true;
      fields = new Map();
    } else if (depth === 3 && !uri && !CHANNEL_METADATA.has(name)) {
      invalidFeed();
    }
    if (depth === 4 && fields) text = '';
  });
  const readText = (chunk: string) => {
    if (depth === 4 && fields) text += chunk;
    else if ((depth <= 2 || (depth === 3 && fields)) && chunk.trim()) invalidFeed();
  };
  parser.on('text', readText);
  parser.on('cdata', readText);
  parser.on('closetag', ({ name, uri }) => {
    if (depth === 4 && fields && !uri && text.trim()) fields.set(name, text.trim());
    if (depth === 3 && fields) {
      const item = shelfItem(fields);
      if (item) items.push(item);
      fields = undefined;
    }
    depth -= 1;
  });
  parser.write(xml).close();
  // Keep skipping sparse, keyless entries in a usable feed. Only a real zero-item channel is empty.
  if (!sawChannel || (sawItem && items.length === 0)) invalidFeed();
  return items;
}

/** Goodreads writes 'nan' / blank for missing ISBNs — normalize those to null. */
function normalizeIsbn(v: string | undefined): string | null {
  if (!v) return null;
  const t = v.trim();
  return t.length > 0 && t.toLowerCase() !== 'nan' ? t : null;
}

/**
 * Extract the numeric Goodreads user id from a reference WITHOUT a network call. Handles a bare id, a
 * `/user/show/12345-name` URL, or a `/review/list[_rss]/12345` URL. Returns null for a VANITY URL
 * (`.../haynesnetwork`) — those are resolved by following the redirect (resolveUserId).
 */
export function parseGoodreadsIdFromRef(ref: string): string | null {
  const t = (ref ?? '').trim();
  if (/^\d{1,20}$/.test(t)) return t;
  const m = /goodreads\.com\/(?:user\/show|review\/list(?:_rss)?)\/(\d{1,20})/i.exec(t);
  return m?.[1] ?? null;
}

/**
 * The numeric id out of a `/user/show/…` or `/review/list[_rss]/…` PATH, host-agnostic.
 *
 * Only for URLs WE built from the configured `baseUrl` (the redirect chain in `resolveUserId`) — the
 * host is ours by construction, so requiring `goodreads.com` there is wrong: it made the id
 * unextractable against any configured base, so a redirect could never resolve off goodreads.com.
 * User-supplied refs keep going through the strict, host-checked `parseGoodreadsIdFromRef`.
 */
function parseGoodreadsIdFromPath(url: string): string | null {
  const m = /\/(?:user\/show|review\/list(?:_rss)?)\/(\d{1,20})/i.exec(url);
  return m?.[1] ?? null;
}

/**
 * The URL a profile-reference resolve STARTS at, always anchored on the configured `baseUrl`:
 * a bare handle/path is appended to it, and an absolute **goodreads.com** URL keeps only its path so the
 * configured base stays authoritative (in production the base IS goodreads.com, so this is a no-op there;
 * under test it is what keeps the resolve on the stub instead of the public internet). A URL on any other
 * host is returned verbatim — rewriting someone else's host onto ours would be wrong.
 */
export function resolveStartUrl(ref: string, baseUrl: string): string {
  if (!/^https?:\/\//i.test(ref)) return `${baseUrl}/${ref.replace(/^\/+/, '')}`;
  try {
    const parsed = new URL(ref);
    if (!/(^|\.)goodreads\.com$/i.test(parsed.hostname)) return ref;
    return `${baseUrl}${parsed.pathname}${parsed.search}`;
  } catch {
    return ref;
  }
}

/**
 * The three BUILT-IN Goodreads exclusive shelves — they exist on every account (even empty), so a fetch
 * failure on one of them means the feed is unavailable, never that the shelf is empty.
 */
export const GOODREADS_BUILTIN_SHELVES = ['to-read', 'currently-reading', 'read'] as const;

/**
 * ADR-057 / PLAN-045 A3 — is this fetch failure "a CUSTOM shelf that simply doesn't exist"? Goodreads
 * 404s the shelf RSS for a slug the account never created (e.g. 'did-not-finish', which is a conventional
 * custom shelf, not a built-in). The sync treats that as an EMPTY shelf (zero items, still synced), NOT an
 * integration error. A built-in shelf 404 includes the retired endpoint and must preserve the mirror.
 */
export function isAbsentCustomShelfError(shelf: string, error: unknown): boolean {
  if ((GOODREADS_BUILTIN_SHELVES as readonly string[]).includes(shelf)) return false;
  return error instanceof GoodreadsHttpError && error.status === 404;
}

export interface GoodreadsRssClientOptions extends GetOptions {
  baseUrl: string;
}

export class GoodreadsRssClient {
  private readonly baseUrl: string;
  private readonly opts: GetOptions;

  constructor(options: GoodreadsRssClientOptions) {
    const { baseUrl, ...rest } = options;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.opts = rest;
  }

  /** The public shelf RSS URL for a (userId, shelf). */
  shelfUrl(userId: string, shelf: string): string {
    return `${this.baseUrl}/review/list_rss/${encodeURIComponent(userId)}?shelf=${encodeURIComponent(shelf)}`;
  }

  /**
   * Resolve a profile reference (a numeric id, a `/user/show/…` URL, OR a VANITY url like
   * `https://www.goodreads.com/haynesnetwork`) to the numeric Goodreads user id. A vanity URL is resolved
   * server-side by following its redirect (Goodreads 30x-redirects `/haynesnetwork` → `/user/show/202652880-…`)
   * and reading the id out of the redirect target. Throws GoodreadsHttpError if nothing yields an id.
   */
  async resolveUserId(ref: string): Promise<string> {
    const direct = parseGoodreadsIdFromRef(ref);
    if (direct) return direct;
    // An absolute goodreads.com URL is re-pointed at the CONFIGURED base rather than fetched literally.
    // The configured base is meant to be authoritative for every read this client makes; taking the
    // pasted host verbatim let one code path escape it, which silently reached the public internet
    // (harmless in production, where the base IS goodreads.com — but it made the e2e stub unreachable,
    // so the integrations specs only passed on a machine with internet access). Any OTHER host is left
    // untouched: it is not ours to rewrite, and the id parse below simply won't find an id.
    const start = resolveStartUrl(ref.trim(), this.baseUrl);
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    let url = start;
    for (let hop = 0; hop < 5; hop += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.opts.timeoutMs ?? 30_000);
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'text/html,*/*' },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        url = new URL(loc, url).toString();
        const id = parseGoodreadsIdFromPath(url);
        if (id) return id;
        continue;
      }
      const id = parseGoodreadsIdFromPath(res.url && res.url.length > 0 ? res.url : url);
      if (id) return id;
      break;
    }
    throw new GoodreadsHttpError(0, start, 'could not resolve a Goodreads user id');
  }

  /** Fetch + parse one shelf. A non-2xx / network failure throws (the caller records status 'error'). */
  async fetchShelf(userId: string, shelf: string): Promise<GoodreadsShelfItem[]> {
    const xml = await getText(this.shelfUrl(userId, shelf), {
      ...this.opts,
      accept: 'application/rss+xml, text/xml, application/xml, */*',
      omitErrorBody: true,
    });
    return parseShelfRss(xml);
  }
}

export function goodreadsRssClient(options: GoodreadsRssClientOptions): GoodreadsRssClient {
  return new GoodreadsRssClient(options);
}
